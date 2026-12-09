// 工房: 倉庫の材料を加工する。足りない材料は、許可されていれば町の市場から買う。
import { BUILDINGS } from '../data/buildings.js';
import { GOODS } from '../data/goods.js';
import { quote, cityWants } from './market.js';
import { cityTier, sourceText } from './city.js';
import { emit } from './events.js';
import { goodLocked, recipeUsable, neededTech } from './techs.js';
import { BALANCE as B } from '../data/balance.js';

function recipesFor(world, type) {
  const recipes = BUILDINGS[type].recipes || [];
  if (world?.scenarioId !== 's8') return recipes;
  return recipes.map((r) => r.out.sugarart ? { ...r, in: { ...r.in, whitesugar: 2 } } : r);
}

// world があれば、そのシナリオで使える作り方の材料だけ
export function buildingInputs(type, world = null, building = null) {
  const ids = new Set();
  const recipes = building ? usableRecipes(world, building) : world ? recipeList(world, type) : BUILDINGS[type].recipes || [];
  for (const r of recipes) for (const id of Object.keys(r.in)) ids.add(id);
  return [...ids];
}

// そのシナリオで使える作り方（材料も産物もシナリオにあるもの）。技術が要るものは、要る技術の名前を lock に入れる
export function recipeList(world, type) {
  return recipesFor(world, type)
    .filter((r) => [...Object.keys(r.in), ...Object.keys(r.out)].every((g) => world.scenario.goods.includes(g)))
    .map((r) => ({ ...r, lock: neededTech(world, 'recipes', r.name) }));
}
// その品の作り方（工房・作り方・要る技術）。町の欄と技術の画面に「どこで何から作れるか」を出す（技術を買っても作り方が辿れなかった。第15回テスト）
export function howToMake(world, good) {
  const out = [];
  for (const type of world.scenario.buildings || []) {
    if (!BUILDINGS[type]?.recipes) continue;
    for (const r of recipeList(world, type)) {
      if (!r.out[good]) continue;
      out.push({ type, building: BUILDINGS[type].name, recipe: r, lock: neededTech(world, 'buildings', type) || r.lock });
    }
  }
  return out;
}
export const recipeLine = (r) => `${Object.entries(r.in).map(([g, n]) => `${GOODS[g].name}${n}`).join('+')}→${Object.entries(r.out).map(([g, n]) => `${GOODS[g].name}${n}`).join('+')}${r.lock ? `（要: ${r.lock}）` : ''}`;

export function workshopRecipeText(world, b, r) {
  const city = world.cities[b.city];
  const stock = world.player.warehouses[b.city]?.stock || {};
  const missing = Object.entries(r.in).flatMap(([g, n]) => {
    const lack = n - Math.floor(stock[g] || 0);
    if (lack <= 0) return [];
    const shops = Object.values(world.cities).filter((c) =>
      (c.id === city.id ? c.stock : world.player.knowledge[c.id]?.stock)?.[g] >= lack).slice(0, 3);
    const mill = g === 'whitesugar' && world.player.buildings.find((x) => x.city === b.city && x.type === 'mill' && x.id !== b.id);
    const where = mill ? `同じ町の製糖所 #${mill.id}（できた白糖は倉庫に入る）`
      : shops.length ? `買える町 ${shops.map((c) => c.name).join('・')}（把握している在庫）`
      : sourceText(world, g) || '仕入れ先の情報なし';
    return [`${GOODS[g].name}${lack}個（${where}）`];
  });
  const output = Object.entries(r.out);
  const materials = `${r.name} ${recipeLine(r)}。倉庫の不足 ${missing.join('・') || 'なし'}`;
  const locked = output.filter(([g]) => goodLocked(world, g));
  if (locked.length) return `${materials}。${locked.map(([g]) => `${GOODS[g].name}は需要がまだない（${neededTech(world, 'goods', g)}の後）`).join('、')}`;
  const revenue = output.reduce((sum, [g, n]) => sum + (cityWants(city, g) ? quote(world, city, g, -n) : 0), 0);
  const inputs = Object.entries(r.in).reduce((sum, [g, n]) => sum + quote(world, city, g, n), 0);
  const profit = revenue - inputs;
  const unsold = output.filter(([g]) => !cityWants(city, g)).map(([g]) => GOODS[g].name);
  const sign = profit >= 0 ? '+' : '';
  const perSugar = r.in.whitesugar ? `／白糖1個あたり ${sign}${(profit / r.in.whitesugar).toFixed(1)}銀` : '';
  return `${materials}。1回あたりの見込み ${sign}${profit.toFixed(1)}銀${perSugar}（この町の相場、維持費別${unsold.length ? `、${unsold.join('・')}はこの町で買取なし` : ''}）`;
}

function usableRecipes(world, b) {
  return recipesFor(world, b.type).filter((r) => (r.minTier ?? 0) <= cityTier(world.cities[b.city]) &&
    (!b.recipe || b.recipe === r.name) && recipeUsable(world, r.name) &&
    [...Object.keys(r.in), ...Object.keys(r.out)].every((g) => world.scenario.goods.includes(g)));
}

function batchPlan(world, b, recipe, wh, city) {
  const missing = {};
  for (const [id, n] of Object.entries(recipe.in)) {
    const lack = n - Math.floor(wh.stock[id] || 0);
    if (lack > 0) missing[id] = lack;
  }
  // 足りない材料を市場から買う（基準価格の1.5倍まで）
  if (Object.keys(missing).length) {
    const names = Object.keys(missing).map((id) => GOODS[id].name).join('・');
    if (!b.autoBuy) return { why: `倉庫の${names}が1回分に足りない（自動仕入れは切ってある）` };
    let total = 0;
    for (const [id, n] of Object.entries(missing)) {
      if ((city.stock[id] || 0) < n) return { why: `倉庫にも${city.name}の市場にも${GOODS[id].name}が足りない` };
      const cost = quote(world, city, id, n);
      const cap = b.priceCap ?? 1.5; // 自動仕入れの上限（基準の何倍まで買うか。workshop <番号> maxprice で変えられる）
      if (cost / n > GOODS[id].base * cap) return { why: `${GOODS[id].name}の相場（${(cost / n).toFixed(1)}）が自動仕入れの上限（基準の${cap}倍 = ${(GOODS[id].base * cap).toFixed(1)}）を超えている。上げるには workshop ${b.id} maxprice <倍率>` };
      total += cost;
    }
    if (world.player.silver - total < B.autoBuyReserve) return { why: `手元の銀が少ないので自動仕入れを控えている（${B.autoBuyReserve}銀を残す）`, silverStall: true };
  }
  return { missing };
}

export function productionBlocker(world, b) {
  const wh = world.player.warehouses[b.city];
  if (!wh) return '倉庫がない';
  const recipes = usableRecipes(world, b);
  if (!recipes.length) return '今使えるレシピがない';
  const reasons = [];
  for (const r of recipes) {
    const { why } = batchPlan(world, b, r, wh, world.cities[b.city]);
    if (!why) return null;
    reasons.push(recipes.length > 1 ? `${r.name}: ${why}` : why);
  }
  return reasons.join('／');
}

function tryBatch(world, b, recipe, wh, city) {
  const { missing, why, silverStall } = batchPlan(world, b, recipe, wh, city);
  b.why = why ?? null;
  b.silverStall = !!silverStall;
  if (why) return false;
  if (Object.keys(missing).length) {
    for (const [id, n] of Object.entries(missing)) {
      const cost = quote(world, city, id, n);
      city.stock[id] -= n;
      world.player.silver -= cost;
      world.stats.spent += cost;
      // 工房が市場から買った分も、目標「売った額」から差し引く（自分の菓子工房へ白糖を売ると、売った額だけが積み上がった。20回目の Opus）
      world.stats.boughtValue = world.stats.boughtValue || {};
      world.stats.boughtValue[id] = (world.stats.boughtValue[id] || 0) + cost;
      wh.basis[id] = ((wh.basis[id] || 0) * (wh.stock[id] || 0) + cost) / ((wh.stock[id] || 0) + n);
      wh.stock[id] = (wh.stock[id] || 0) + n;
    }
  }
  let inCost = 0;
  for (const [id, n] of Object.entries(recipe.in)) {
    inCost += (wh.basis[id] || 0) * n;
    wh.stock[id] -= n;
  }
  const outCount = Object.values(recipe.out).reduce((s, n) => s + n, 0);
  for (const [id, n] of Object.entries(recipe.out)) {
    const cur = wh.stock[id] || 0;
    wh.basis[id] = ((wh.basis[id] || 0) * cur + (inCost / outCount) * n) / (cur + n);
    wh.stock[id] = cur + n;
    world.stats.produced[id] = (world.stats.produced[id] || 0) + n;
    b.made = b.made || {};
    b.made[id] = (b.made[id] || 0) + n;
  }
  return true;
}

export function updateProduction(world) {
  for (const b of world.player.buildings) {
    const def = BUILDINGS[b.type];
    const city = world.cities[b.city];
    const wh = world.player.warehouses[b.city];
    world.player.silver -= def.upkeep * (world.player.mods?.upkeep ?? 1);
    if (!b.active) continue;
    const recipes = usableRecipes(world, b);
    let made = 0;
    for (let i = 0; i < def.batches + (world.player.mods?.batchBonus || 0); i++) {
      let ok = false;
      // 止まった理由は、上から試したレシピごとに並べる（下のレシピも試したことが分かるように）
      const whys = [];
      for (const r of recipes) { if (tryBatch(world, b, r, wh, city)) { ok = true; made++; break; } if (b.why) whys.push(recipes.length > 1 ? `${r.name}: ${b.why}` : b.why); }
      if (!ok && whys.length) b.why = whys.join('／');
      if (!ok) break;
    }
    b.lastMade = made;
    b.lastChecked = world.day;
    // 止まった知らせは、理由が変わったときか、30日ぶりのときだけ
    if (made === 0 && world.day - (b.idleDay ?? -99) >= 30) {
      b.idleWarned = b.why || 'none';
      b.idleDay = world.day;
      const inputs = buildingInputs(b.type, world, b);
      emit(world, { type: 'idle', city: b.city, text: `${city.name}の${def.name}は${world.day}日目に稼働しなかった: ${b.why || '今使えるレシピがない'}${inputs.length ? `（材料: ${inputs.map((id) => GOODS[id].name).join('、')}）` : ''}` });
    } else if (made > 0 && world.day - (b.idleDay ?? -99) >= 30) b.idleWarned = null;
  }
}
