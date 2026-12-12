import { hashSeed } from './rng.js';
import { TALENTS, TALENT_IDS } from '../data/talents.js';
// プレイヤーの操作。ブラウザの UI と CLI は必ずここを通す。
// どの関数も { ok: true, ... } か { ok: false, error } を返す。
import { GOODS, igniteEnabled } from '../data/goods.js';
import { cityWants } from './market.js';
import { TRANSPORTS, ROUTE_KINDS, transportDef } from '../data/transports.js';
import { BUILDINGS } from '../data/buildings.js';
import { BALANCE as B } from '../data/balance.js';
import { tick, addMerchant, drainEvents } from './world.js';
import { cityTier } from './city.js';
import { executeTrade, previewTrade, moveWarehouse, sellValue } from './trade.js';
import { fairRoom, noteShiftSale } from './shifts.js';
import { portRoom, notePortSale } from './markets.js';
import { departWithExpectation, validateOrder, runOrder, switchAlt, noteFirePassOrder, warnFirePass, firstOrderStop } from './orders.js';
import { cargoUsed, cargoCap, findPath, canDepart, tripDays } from './caravan.js';
import { buildingInputs, recipeList } from './production.js';
import { landPathCut } from './paths.js';
import { placeCheck, placeableTiles, addBuilding, cityRadius, coordName, civicWants, civicsIn } from './district.js';
import { PRODUCERS, CIVICS } from '../data/district.js';
import { emit } from './events.js';
import { checkGoals } from './scoring.js';
import { gainRep as gainRepFromAction } from './trade.js';
import { postGrade, gradeName, postDailyUpkeep } from './posts.js';
import { absorbAround } from './pioneer.js';
import { gridKey, P } from './grid.js';
import { buildingUsable, producerUsable, neededTech } from './techs.js';

const fail = (error) => ({ ok: false, error });

// その町に自分の手がかりがあるか（商人が滞在している、または定期便がその町を回っている）
export function hasPresence(world, cityId) {
  if (world.cities[cityId]?.founded || world.player.branches?.includes(cityId)) return true;
  return world.player.merchants.some((m) => m.city === cityId || m.order?.stops.some((s) => s.city === cityId));
}

export function getMerchant(world, id) {
  return world.player.merchants.find((m) => m.id === Number(id) || m.name === id);
}

function idle(world, id) {
  const m = getMerchant(world, id);
  if (!m) return [null, fail('その商人はいない')];
  if (m.travel) return [null, fail(`${m.name}は移動中`)];
  return [m, null];
}

export function preview(world, mid, lines, options) {
  const [m, err] = idle(world, mid);
  return err || previewTrade(world, m, lines, options);
}

export function trade(world, mid, lines, { ignite = false } = {}) {
  const [m, err] = idle(world, mid);
  if (err) return err;
  if (lines.some((l) => !Number.isInteger(l.qty))) return fail('数量は整数で指定する');
  const r = executeTrade(world, m, lines, { ignite });
  if (r.ok) checkGoals(world);
  return r.ok ? r : fail(r.errors.join(' / '));
}

export function travel(world, mid, to, { guards = 0, freight } = {}) {
  const [m, err] = idle(world, mid);
  if (err) return err;
  if (!world.cities[to]) return fail(`不明な町: ${to}（町: ${Object.values(world.cities).map((c) => `${c.name}=${c.id}`).join('、')}。日本語の名前でもよい）`);
  if (to === m.city) return fail('すでにその町にいる');
  if (!Number.isInteger(guards) || guards < 0 || guards > 12) return fail('護衛は0〜12人の整数');
  m.guards = guards;
  const r = departWithExpectation(world, m, to, { freight: freight ?? 'on-time' });
  if (!r.ok) { m.guards = 0; return fail(r.error); }
  return { ok: true, days: r.days };
}

export function routeInfo(world, mid, to) {
  const m = getMerchant(world, mid);
  const from = m.travel ? m.travel.to : m.city;
  const r = findPath(world, from, to, m.transport);
  if (!r) return null;
  return { ...r, days: tripDays(r, m), danger: r.danger || 0, desertDays: r.desertDays || 0 };
}

export const transportBuyAt = (world, type) => type === 'carrack' && world.scenario.carrackMinTier
  ? { ...TRANSPORTS[type].buyAt, tier: world.scenario.carrackMinTier }
  : TRANSPORTS[type].buyAt;

export function canBuyTransportAt(world, city, type) {
  if (!world.allowedTransports.includes(type)) return false;
  const { tier, tags } = transportBuyAt(world, type);
  if (tier !== undefined && cityTier(city) < tier) return false;
  if (tags && !tags.every((tag) => city.tags.includes(tag))) return false;
  return true;
}

// 商人に暇を出す（最後の1人は残す）。輸送手段は半額で下取りし、積荷は今いる町で売り払う
export function dismissMerchant(world, mid) {
  const [m, err] = idle(world, mid);
  if (err) return err;
  if (world.player.merchants.length <= 1) return fail('最後の1人には暇を出せない');
  if (m.settlers) return fail(`${m.name}は開拓団を連れている（交易所に住みつかせてから）`);
  let gain = transportDef(world, m.transport).cost * 0.5;
  const city = world.cities[m.city];
  for (const [g, q] of Object.entries(m.cargo)) {
    if (!cityWants(city, g)) continue;
    const n = Math.min(q, fairRoom(world, city, g), portRoom(world, m, city, g));
    if (n <= 0) continue;
    const value = sellValue(world, m, city, g, n);
    gain += value;
    notePortSale(world, m, city, g, n);
    noteShiftSale(world, city, g, n, value);
    city.stock[g] = (city.stock[g] || 0) + n;
  }
  world.player.silver += gain;
  world.player.merchants = world.player.merchants.filter((x) => x !== m);
  emit(world, { type: 'dismiss', text: `${m.name}に暇を出した（輸送手段の下取りと積荷で +${Math.round(gain)}銀）` });
  return { ok: true, gain: Math.round(gain) };
}

export function transportCosts(world, m, type) {
  const before = transportDef(world, m.transport);
  const after = transportDef(world, type);
  const refund = before.cost * 0.5;
  const price = after.cost - refund;
  return { refund, price, worthLoss: price - (after.cost - before.cost) * 0.5,
    upkeepDiff: (after.upkeep - before.upkeep) * (world.player.mods?.upkeep ?? 1) };
}

export function buyTransport(world, mid, type) {
  const [m, err] = idle(world, mid);
  if (err) return err;
  const t = transportDef(world, type);
  if (!t) return fail(`不明な輸送手段: ${type}`);
  if (m.transport === type) return fail('すでに持っている');
  const city = world.cities[m.city];
  if (!canBuyTransportAt(world, city, type)) return fail(`${city.name}では${t.name}を買えない`);
  if (cargoUsed(m) > Math.floor(t.cap * (m.capMult ?? 1))) return fail('今の積荷が載り切らない');
  // 今いる町から1本も通れる道がないなら買わせない（立ち往生の罠を防ぐ）
  if (!canDepart(world, m.city, type)) {
    return fail(`${city.name}からは${t.name}で通れる道がない（${t.modes.map((x) => ROUTE_KINDS[x].name).join('・')}が必要）`);
  }
  const { price } = transportCosts(world, m, type);
  if (world.player.silver < price) return fail(`銀が足りない（${Math.ceil(price)}必要）`);
  world.player.silver -= price;
  m.transport = type;
  emit(world, { type: 'transport', merchant: m.id, big: true, text: `${m.name}が${t.name}を手に入れた！積載量 ${cargoCap(m)}` });
  return { ok: true, price };
}

const NAMES = [['ライラ', 'merchant-2'], ['ユースフ', 'merchant-3'], ['ナシル', 'merchant-4'], ['ザフラ', 'merchant-2'], ['オマル', 'merchant-1'], ['ファリダ', 'merchant-2'],
  ['カリム', 'merchant-3'], ['サミーラ', 'merchant-2'], ['ハミド', 'merchant-4'], ['ヌール', 'merchant-2'], ['タリク', 'merchant-1'], ['アミナ', 'merchant-2'], ['ラシード', 'merchant-3'], ['ジャミラ', 'merchant-2']];

// 雇う候補: 3人。才能は種と雇った人数から決まる（選び直しで変わらない）
export function hireCandidates(world) {
  const n = world.player.merchants.length;
  let t = hashSeed(`hire:${world.seed}:${world.scenarioId}:${n}`);
  const rnd = () => { t = (t + 0x6d2b79f5) >>> 0; let r = Math.imul(t ^ (t >>> 15), t | 1); r ^= r + Math.imul(r ^ (r >>> 7), r | 61); return ((r ^ (r >>> 14)) >>> 0) / 4294967296; };
  // そのシナリオで意味のある才能だけ
  const ships = world.allowedTransports.some((x) => TRANSPORTS[x].modes.includes('sea'));
  const desert = world.edges.some((e) => e.kind === 'desert') || Object.values(world.cities).some((c) => c.tags.includes('desert'));
  const sweets = world.scenario.goods.filter((g) => GOODS[g].kind === 'sweet').length;
  const pool = TALENT_IDS.filter((id) => (id !== 'sailor' || ships) && (id !== 'desert' || desert)
    && (id !== 'strong' || world.scenario.bandits) && (id !== 'sweettooth' || sweets > 0)
    && (id !== 'igniter' || igniteEnabled(world)));
  const out = [];
  const used = new Set(world.player.merchants.map((m) => m.name));
  const names = NAMES.filter(([nm]) => !used.has(nm));
  while (out.length < 3) {
    const talent = pool.length ? pool.splice(Math.floor(rnd() * pool.length), 1)[0] : null;
    // 名前を使い切ったら「二世」を付ける（同じ名前が並ばないように）
    let [name, portrait] = names[(out.length + n) % names.length] || NAMES[(out.length + n) % NAMES.length];
    const base = name;
    for (let k = 2; used.has(name) || out.some((o) => o.name === name); k++) name = `${base}${'二三四五六七八九十'[k - 2] ?? k}世`;
    out.push({ name, portrait, talent });
  }
  return out;
}

// 費用（家訓の補正込み）
export function hireCost(world) {
  return Math.round(B.merchantHireCost * world.player.merchants.length * (world.player.mods?.hireCost ?? 1));
}
export function buildCost(world, type) {
  return Math.round(BUILDINGS[type].cost * (world.player.mods?.buildCost ?? 1));
}

// ---------- 区画 ----------
export function districtEnabled(world) {
  return world.scenario.district !== false;
}

// 生産施設の費用: 高い品を作る施設ほど高い（産出の値打ちの18日分が下限。すぐ元が取れないように）
export function producerCost(world, type) {
  const p = PRODUCERS[type];
  return Math.round(Math.max(p.cost, GOODS[p.good].base * p.rate * 18) * (world.player.mods?.buildCost ?? 1));
}

export function placeProducer(world, cityId, type, x, y) {
  const city = world.cities[cityId];
  const p = PRODUCERS[type];
  if (!city || !p) return fail('置けない');
  if (!districtEnabled(world)) return fail('このシナリオでは区画に建物を置けない');
  if (!world.scenario.goods.includes(p.good)) return fail(`${p.name}はこのシナリオでは建てられない（${GOODS[p.good].name}を扱わない）`);
  // 食べ物と甘味は、その町が元から作っている品の増産だけ（町の中で食卓をそろえると、交易で町を育てる意味が消えるため）
  if (['food', 'sweet'].includes(GOODS[p.good].kind) && !(city.district.native || []).includes(p.good)) return fail(`${city.name}の土地では${GOODS[p.good].name}は育たない（食べ物と甘味は、元から作っている品だけ増産できる。ほかの町から運ぼう）`);
  if (!producerUsable(world, type)) return fail(`${p.name}を置くには技術「${neededTech(world, 'producers', type)}」が要る`);
  if (!hasPresence(world, cityId)) return fail('置くには、その町に自分の商人がいるか、定期便がその町を回っている必要がある');
  // 古い町に自分で置ける生産施設は4つまで（琥珀京に畑を32並べると、食卓の多様さを飛ばして都が育った。18回目の Opus）
  const placedHere = city.district.buildings.filter((b) => b.placed && PRODUCERS[b.type]).length;
  if (city.oldTown && placedHere >= B.oldTownProducers) return fail(`${city.name}は古い町なので、自分で置ける生産施設は${B.oldTownProducers}つまで（自分の交易所なら制限なし）`);
  const why = placeCheck(city, cityTier(city), type, x, y);
  if (why) return fail(why);
  const cost = producerCost(world, type);
  if (world.player.silver < cost) return fail(`銀が足りない（${cost}必要）`);
  world.player.silver -= cost;
  addBuilding(city, { type, x, y, owner: 'town', rate: p.rate, placed: true, readyDay: world.day + B.producerBuildDays });
  world.stats.placed = (world.stats.placed || 0) + 1;
  emit(world, { type: 'place', city: cityId, big: true, text: `${city.name}で${p.name}の建設が始まった（${coordName(x, y)}）。${B.producerBuildDays}日後から${GOODS[p.good].name}が毎日 ${p.rate} 増える。維持費 ${B.producerUpkeep}銀/日` });
  return { ok: true, cost };
}

export function civicCost(world, type) {
  return Math.round(CIVICS[type].cost * (world.player.mods?.buildCost ?? 1));
}

// 需要施設が建てられるか（理由を返す。建てられるなら null）
export function civicCheck(world, cityId, type) {
  const city = world.cities[cityId];
  const c = CIVICS[type];
  if (!city || !c || c.wild) return '建てられない';
  if (!districtEnabled(world)) return 'このシナリオでは区画に建物を置けない';
  if (!civicWants(type, world.scenario.goods).length) return `${c.name}が求める品を、このシナリオでは扱わない`;
  if (cityTier(city) < c.minTier) return `${c.name}は「${['集落', '村', '町', '都市', '大都市'][c.minTier]}」以上の町に建てられる`;
  if (civicsIn(city).some((b) => b.type === type)) return 'すでにある';
  // 交易所の格: 需要施設は「市場」から、宮殿は「大市場」から
  const need = type === 'palace' ? 2 : 1;
  if (type === 'palace' && city.oldTown) return '宮殿はこの既存の町には建てられない。自分で開いた交易所を大市場に格上げする';
  if (postGrade(city) < need) return `${c.name}は「${gradeName(need)}」に格上げした交易所に建てられる`;
  return null;
}

export function buildCivic(world, cityId, type, at = null) {
  const why = civicCheck(world, cityId, type);
  if (why) return fail(why);
  const city = world.cities[cityId];
  if (!hasPresence(world, cityId)) return fail('建てるには、その町に自分の商人がいるか、定期便がその町を回っている必要がある');
  let spot = at;
  if (spot) { const w2 = placeCheck(city, cityTier(city), null, spot[0], spot[1]); if (w2) return fail(w2); }
  else spot = placeableTiles(city, cityTier(city), null)[0];
  if (!spot) return fail('市場の圏に空きマスがない');
  const cost = civicCost(world, type);
  if (world.player.silver < cost) return fail(`銀が足りない（${cost}必要）`);
  world.player.silver -= cost;
  addBuilding(city, { type, x: spot[0], y: spot[1], owner: 'town', civic: true, placed: true });
  const c = CIVICS[type];
  emit(world, { type: 'civic', city: cityId, big: true, text: `${city.name}に${c.name}を建てた！${civicWants(type, world.scenario.goods).map((g) => GOODS[g].name).join('・')}が届くと町が育つ（${c.effect}）` });
  return { ok: true, cost };
}

export function demolish(world, cityId, x, y) {
  const city = world.cities[cityId];
  if (!city) return fail('不明な町');
  if (!hasPresence(world, cityId)) return fail('取り壊すには、その町に自分の商人がいるか、定期便がその町を回っている必要がある');
  const d = city.district;
  const b = d.buildings.find((v) => v.x === x && v.y === y && !v.virtual);
  if (!b) return fail('そこに建物はない');
  if (!b.placed) return fail('取り壊せるのは、自分が建てた施設だけ');
  d.buildings = d.buildings.filter((v) => v !== b);
  emit(world, { type: 'demolish', city: cityId, text: `${city.name}の${PRODUCERS[b.type]?.name || b.type}を取り壊した（${coordName(x, y)}）` });
  return { ok: true };
}

export function expandCost(world, cityId, { beforeHeirloom = false } = {}) {
  const c = world.cities[cityId];
  // 交易所は、広げる代わりに格上げする（交易所 → 市場 → 大市場）
  if (c.founded && c.grade !== undefined) return c.grade >= 2 ? null : Math.round(B.postUpgradeCost[c.grade + 1] * (beforeHeirloom ? 1 : (world.player.mods?.postCost ?? 1)));
  return Math.round(600 * Math.pow(2, c.district.radiusBonus || 0) * (1 + cityTier(c) * 0.5));
}

export function expandMarket(world, cityId) {
  const city = world.cities[cityId];
  if (!city) return fail('不明な町');
  if (!districtEnabled(world)) return fail('このシナリオでは区画を広げられない');
  if (city.rivalPost) return fail(`${city.rivalPost}の交易所は広げられない`);
  if (!hasPresence(world, cityId)) return fail('広げるには、その町に自分の商人がいるか、定期便がその町を回っている必要がある');
  if (city.founded && city.grade !== undefined) {
    if (city.grade >= 2) return fail('もう大市場になっている（いちばん上の格）');
    const cost = expandCost(world, cityId);
    if (world.player.silver < cost) return fail(`銀が足りない（${cost}必要）`);
    world.player.silver -= cost;
    const upkeep = postDailyUpkeep(world, city);
    city.grade += 1;
    emit(world, { type: 'expand', city: cityId, big: true, text: `${city.name}を「${gradeName(city.grade)}」に格上げした！市場の圏は${cityRadius(city, cityTier(city))}マス${upkeep ? `。開拓魂の維持費（毎日${upkeep}銀）が消えた` : ''}` });
    absorbAround(world, city);
    return { ok: true, cost, grade: city.grade };
  }
  if ((city.district.radiusBonus || 0) >= 2) return fail('これ以上は広げられない（町が育つと自然に広がる）');
  if (cityRadius(city, cityTier(city)) >= 6) return fail('区画の端まで届いている');
  const cost = expandCost(world, cityId);
  if (world.player.silver < cost) return fail(`銀が足りない（${cost}必要）`);
  world.player.silver -= cost;
  city.district.radiusBonus = (city.district.radiusBonus || 0) + 1;
  emit(world, { type: 'expand', city: cityId, big: true, text: `${city.name}の市場の圏を広げた！建物を置ける場所が増えた` });
  return { ok: true, cost };
}

// ---------- 商館 ----------
// 商館: 町に一族の支店を置く。雇える商人の上限が1人増え、その町では倉庫が使え、相場がいつでも分かる。
// 2つ目からは倍々に高くなる（終盤の銀を、運ぶ量に換える手段。全員テスト11回目までの「銀が余る」への対策）
export function branchesAllowed(world) {
  return !!world.scenario.branches;
}
export function merchantCap(world) {
  return (world.scenario.maxMerchants ?? 4) + (world.player.branches?.length || 0);
}
export function branchCost(world) {
  return Math.round(B.branchCost * Math.pow(2, world.player.branches?.length || 0) * (world.player.mods?.buildCost ?? 1));
}
// 商館を建てられるか（理由を返す。建てられるなら null）
export function branchCheck(world, cityId) {
  const city = world.cities[cityId];
  if (!city) return '不明な町';
  if (!branchesAllowed(world)) return 'このシナリオでは商館を建てられない';
  if (world.player.branches?.includes(cityId)) return 'すでに商館がある';
  if (cityTier(city) < B.branchMinTier) return `商館は「${B.tierNames[B.branchMinTier]}」以上の町に建てられる`;
  return null;
}
export function buildBranch(world, cityId) {
  const why = branchCheck(world, cityId);
  if (why) return fail(why);
  const city = world.cities[cityId];
  if (!world.player.merchants.some((m) => m.city === cityId || m.order?.stops.some((s) => s.city === cityId))) return fail('建てるには、その町に自分の商人がいるか、定期便がその町を回っている必要がある');
  const cost = branchCost(world);
  if (world.player.silver < cost) return fail(`銀が足りない（${cost}必要）`);
  world.player.silver -= cost;
  world.player.branches = [...(world.player.branches || []), cityId];
  world.player.warehouses[cityId] = world.player.warehouses[cityId] || { stock: {}, basis: {} };
  emit(world, { type: 'branch', city: cityId, big: true, text: `${city.name}に商館を開いた！雇える商人が${merchantCap(world)}人に増えた。この町の倉庫が使え、相場がいつでも分かる（維持費 ${B.branchUpkeep}銀/日）` });
  return { ok: true, cost };
}

export function hireMerchant(world, cityId, pick = 0) {
  const city = world.cities[cityId];
  if (!city) return fail('不明な町');
  if (!hasPresence(world, cityId)) return fail('雇うには、その町に自分の商人がいるか、定期便がその町を回っている必要がある');
  const max = merchantCap(world);
  if (world.player.merchants.length >= max) return fail(`今雇える商人は${max}人まで${branchesAllowed(world) ? `（商館を建てると1人ずつ増える。次の商館は ${branchCost(world)}銀）` : ''}`);
  const cost = hireCost(world);
  if (world.player.silver < cost) return fail(`銀が足りない（${cost}必要）`);
  world.player.silver -= cost;
  const cand = hireCandidates(world)[Number(pick) || 0] || hireCandidates(world)[0];
  const { name, portrait, talent } = cand;
  const m = addMerchant(world, { name, portrait, city: cityId });
  m.talent = talent;
  emit(world, { type: 'hire', merchant: m.id, big: true, text: `${name}（${TALENTS[talent]?.name || '才能なし'}）が一族の商人に加わった！` });
  return { ok: true, merchant: m.id, cost };
}

export function build(world, cityId, type, at = null) {
  const city = world.cities[cityId];
  const def = BUILDINGS[type];
  if (!city || !def?.recipes) return fail('建てられない');
  if (!(world.scenario.buildings || []).includes(type) || !recipeList(world, type).length) return fail('このシナリオでは建てられない');
  if (!buildingUsable(world, type)) return fail(`${def.name}を建てるには技術「${neededTech(world, 'buildings', type)}」が要る`);
  if (!hasPresence(world, cityId)) return fail('建てるには、その町に自分の商人がいるか、定期便がその町を回っている必要がある');
  if (world.player.buildings.some((b) => b.city === cityId && b.type === type)) return fail('すでにある');
  // ライバルの工房がある町には建てられない（材料に先約がある。本拠地に製糖所を建てて原料を奪う手で、待つだけでSが取れた。17回目の Opus・Sol）
  const owner = world.rivals.find((r) => r.workshop?.city === cityId);
  if (owner) return fail(`${city.name}には${owner.name}の工房があり、材料に先約がある（ほかの町に建てる）`);
  if (postGrade(city) < 1) return fail(`工房は「${gradeName(1)}」に格上げした交易所に建てられる`);
  // 区画に置く場所（指定がなければ、市場に近い空きマス）。費用を払う前に確かめる
  let spot = at;
  if (spot) { const why = placeCheck(city, cityTier(city), null, spot[0], spot[1]); if (why) return fail(why); }
  if (!spot) spot = placeableTiles(city, cityTier(city), null)[0] || null;
  const cost = buildCost(world, type);
  if (world.player.silver < cost) return fail(`銀が足りない（${cost}必要）`);
  world.player.silver -= cost;
  const b = { id: world.player.buildings.length + 1, type, city: cityId, active: true, autoBuy: true, recipe: null, inputs: buildingInputs(type, world), made: {}, lastMade: 0 };
  if (spot) {
    [b.x, b.y] = spot;
    const workers = world.player.mods?.workshopWorkers;
    addBuilding(city, { type, x: b.x, y: b.y, owner: 'player', ref: b.id, ...(workers ? { workers } : {}) });
  }
  world.player.buildings.push(b);
  city.buildings = world.player.buildings.filter((x) => x.city === cityId);
  world.player.warehouses[cityId] = world.player.warehouses[cityId] || { stock: {}, basis: {} };
  emit(world, { type: 'build', city: cityId, big: true, text: `${city.name}に${def.name}を建てた！倉庫も使えるようになった` });
  return { ok: true, building: b.id };
}

// 寄進: 町に井戸と市場を寄付し、しばらくの間、成長を後押しする（食べ物が足りている町にだけ効く）
export function donateCost(world, cityId) {
  return Math.round(world.cities[cityId].pop * B.donateCostPerPop * (world.player.mods?.donateCost ?? 1));
}
export function donate(world, cityId) {
  const city = world.cities[cityId];
  if (!city) return fail('不明な町');
  if (!hasPresence(world, cityId)) return fail('寄進するには、その町に自分の商人がいるか、定期便がその町を回っている必要がある');
  if (city.donatedUntil > world.day) return fail(`${city.name}への寄進はまだ効いている（あと${city.donatedUntil - world.day}日）`);
  const cost = donateCost(world, cityId);
  if (world.player.silver < cost) return fail(`銀が足りない（${cost}必要）`);
  world.player.silver -= cost;
  city.donatedUntil = world.day + B.donateDays;
  gainRepFromAction(world, 40);
  emit(world, { type: 'donate', city: cityId, big: true, text: `${city.name}に井戸と市場を寄進した！${B.donateDays}日間、成長が${Math.round((B.donateGrowth - 1) * 100)}%早まる（糖度が足りているときだけ）。評判 +40` });
  return { ok: true, cost };
}

export function setBuilding(world, bid, opts) {
  const b = world.player.buildings.find((x) => x.id === Number(bid));
  if (!b) return fail('その工房はない');
  for (const k of ['active', 'autoBuy', 'recipe', 'priceCap']) if (k in opts) b[k] = opts[k];
  return { ok: true };
}

export function warehouse(world, mid, good, qty) {
  const [m, err] = idle(world, mid);
  if (err) return err;
  if (!GOODS[good]) return fail(`不明な品物: ${good}`);
  const r = moveWarehouse(world, m, good, qty);
  return r.ok ? r : fail(r.error);
}

// 停泊地をまとめて確かめる（setOrder と期間予約で共通）
function prepareStops(world, m, stops) {
  // 続く停泊地が同じ町（最後と最初が同じも）なら1つにまとめる。同じ町が続くと便が先へ進まないため
  const merged = [];
  for (const s of stops) {
    const prev = merged[merged.length - 1];
    if (prev && prev.city === s.city) { for (const k of ['sell', 'buy', 'unload', 'load']) prev[k] = [...(prev[k] || []), ...(s[k] || [])]; if (s.waitFor) prev.waitFor = s.waitFor; if (s.firePass) prev.firePass = true; continue; }
    merged.push({ ...s });
  }
  if (merged.length > 1 && merged[0].city === merged[merged.length - 1].city) {
    const last = merged.pop();
    for (const k of ['sell', 'buy', 'unload', 'load']) merged[0][k] = [...(last[k] || []), ...(merged[0][k] || [])];
    if (last.waitFor) merged[0].waitFor ??= last.waitFor;
    if (last.firePass) merged[0].firePass = true;
  }
  const problem = validateOrder(world, { stops: merged });
  if (problem) return { error: problem };
  for (const s of merged) if (!findPath(world, merged[0].city, s.city, m.transport)) return { error: `${world.cities[s.city].name}へは今の輸送手段で行けない` };
  return { stops: merged, merged: merged.length < stops.length };
}

// 期間予約（臨時の便）: from〜until日目のあいだだけ、別の停泊地を回る。期間中に町に着いたとき（または町を出るとき）切り替わり、過ぎたら元に戻る
export function setOrderAlt(world, mid, { stops, from, until, shift }) {
  const m = getMerchant(world, mid);
  if (!m?.order) return fail('先に、いつもの定期便を組む');
  if (m.settlers) return fail(`${m.name}は開拓団を連れている（交易所に住みつかせてから）`);
  from = Math.floor(Number(from));
  until = Math.floor(Number(until));
  if (!(until > from)) return fail('期間の終わりは、始まりより後にする');
  if (until <= world.day) return fail('期間がもう過ぎている');
  const r = prepareStops(world, m, stops);
  if (r.error) return fail(r.error);
  // 期間が重なる予約: 先に始まるものは、新しい予約の始まりで終わりにする（今回っている便は、そこまでそのまま）。
  // あとから始まるものは置き換える（未来の予約を足すと、今の臨時の便まで消えていた。20回目の Sol）
  const o = m.order;
  const overlap = (a) => a.from < until && a.until > from;
  const cut = [];
  const tails = [];
  for (const a of o.alts || []) {
    if (!overlap(a)) continue;
    if (a.from < from && from > world.day) {
      // 中に短い予約を入れたときは、後ろに残る分も別の予約として残す（後半が消えていた。21回目の Opus）
      if (a.until > until) { o.altSeq = (o.altSeq || 0) + 1; tails.push({ id: o.altSeq, stops: JSON.parse(JSON.stringify(a.stops)), from: until, until: a.until, shift: a.shift }); }
      a.until = from;
      cut.push(`#${a.id}を${from}日目までに縮めた`);
    }
    else { a.gone = true; cut.push(`#${a.id}を置き換えた`); }
  }
  if (o.altOn && (o.alts || []).some((a) => a.id === o.altOn && a.gone)) { o.stops = o.base || o.stops; o.base = null; o.altOn = null; const i = o.stops.findIndex((s) => s.city === (m.travel ? m.travel.to : m.city)); o.next = Math.max(0, i); }
  o.altSeq = (o.altSeq || 0) + 1;
  o.alts = [...(o.alts || []).filter((a) => !a.gone), ...tails, { id: o.altSeq, stops: r.stops, from, until, ...(shift ? { shift } : {}) }].sort((a, b) => a.from - b.from);
  emit(world, { type: 'order', merchant: m.id, text: `${m.name}の臨時の便を予約した（${from}〜${until}日目: ${r.stops.map((s) => world.cities[s.city].name).join('→')}）。期間に入ってから町に着いたとき（または町を出るとき）切り替わり、過ぎたら元の便に戻る${cut.length ? `（重なる予約: ${cut.join('、')}）` : ''}` });
  // 待っている商人も、すぐ新しい予約へ（走っている予約を置き換えると、いつもの便に戻って待ち続けた。25回目の Opus）
  if (!m.travel && !o.paused && switchAlt(world, m) && o.stops[o.next]?.city === m.city) runOrder(world, m);
  const warning = [noteOrderLoad(world, m, r.stops), noteFirePassOrder(world, m, r.stops, (world.scenarioId === 's5') ? { fromDay: from } : undefined)].filter(Boolean).join('\n');
  return warning ? { ok: true, warning } : { ok: true };
}

// 予約を消す（id を省くと全部）
export function clearOrderAlt(world, mid, id = null) {
  const m = getMerchant(world, mid);
  const o = m?.order;
  if (!o?.alts?.length) return fail('臨時の便の予約がない');
  const gone = o.alts.filter((a) => id === null || a.id === Number(id));
  if (!gone.length) return fail(`その予約はない（${o.alts.map((a) => `#${a.id} ${a.from}〜${a.until}日目`).join('、')}）`);
  if (o.altOn && gone.some((a) => a.id === o.altOn)) { o.stops = o.base || o.stops; o.base = null; o.altOn = null; o.next = 0; }
  o.alts = o.alts.filter((a) => !gone.includes(a));
  return { ok: true };
}

export function setOrder(world, mid, order) {
  const m = getMerchant(world, mid);
  if (!m) return fail('その商人はいない');
  if (m.settlers) return fail(`${m.name}は開拓団を連れている（交易所に住みつかせてから）`);
  const prep = prepareStops(world, m, order.stops);
  if (prep.error) return fail(prep.error);
  const mergedNote = prep.merged;
  order = { ...order, stops: prep.stops };
  const previousCargo = m.order && Object.entries(m.cargo).filter(([, n]) => n > 0)
    .map(([g, n]) => `${GOODS[g].name}${Math.floor(n)}個`).join('・');
  const cargoWarning = previousCargo ? `${m.name}には前の荷が残っている（${previousCargo}）` : '';
  // 臨時の便の予約は、いつもの便を組み直しても残す（keepAlt）
  const alts = order.keepAlt ? (m.order?.alts || []).filter((a) => a.until > world.day) : [];
  m.order = { stops: order.stops, next: 0, paused: false, since: world.day, profit: 0, runs: 0, guards: Number.isFinite(order.guards) ? Math.max(0, Math.min(12, Math.floor(order.guards))) : 0, reserve: Number.isFinite(order.reserve) ? Math.max(0, Math.floor(order.reserve)) : 50, alts, altSeq: m.order?.altSeq || 0,
    // 強盗団の「待つ」は、便を組み直しても残す（画面だけのテスト6回目の Opus: 押し直しのたびに戻った）
    gangWait: order.gangWait ?? m.order?.gangWait ?? [], gangAvoid: order.gangAvoid ?? m.order?.gangAvoid ?? false };
  emit(world, { type: 'order', merchant: m.id, big: true, text: `${m.name}の定期便を設定した。あとは自動で回る${mergedNote ? '（同じ町が続く停泊地は1つにまとめた。最後に出発地を書かなくても、最初の町へ戻って繰り返す）' : ''}` });
  if (cargoWarning) emit(world, { type: 'orderStartNote', merchant: m.id, text: cargoWarning });
  // 今いる町、積荷を売る町、一番近い町の順に始める停泊地を選ぶ。
  const here = m.travel ? m.travel.to : m.city;
  m.order.next = firstOrderStop(world, m, order.stops);
  const forecastAfterStart = world.scenarioId === 's5';
  const warnings = [cargoWarning, noteOrderLoad(world, m, order.stops), !forecastAfterStart && noteFirePassOrder(world, m, order.stops)].filter(Boolean);
  waitRoomNote(world, m);
  const empty = !cargoUsed(m);
  const traveling = !!m.travel;
  if (order.hold) m.order.paused = true;
  else if (!traveling) runOrder(world, m);
  else warnFirePass(world, m);
  if (forecastAfterStart) {
    const forecast = noteFirePassOrder(world, m, m.order.stops);
    if (forecast) warnings.push(forecast);
  }
  const next = m.order.stops[m.order.next];
  const headingThere = m.travel?.to === next.city || ((traveling || order.hold) && next.city !== here);
  if (empty && !cargoUsed(m) && headingThere && next.sell?.length && !next.buy?.length && !next.load?.length) {
    const warning = `積荷が空のまま${world.cities[next.city].name}へ向かう便です。先に仕入れる所から始めると早く荷を届けられます。`;
    emit(world, { type: 'orderStartNote', merchant: m.id, city: next.city, text: warning });
    warnings.push(warning);
  }
  return warnings.length ? { ok: true, warning: warnings.join('\n') } : { ok: true };
}

// 上限なしの積み込みに気づけるように、確定したときだけ知らせる。
export function noteOrderLoad(world, m, stops) {
  const warnings = [];
  for (const st of stops) {
    if (!st.waitFor) continue;
    const waiting = st.waitFor.good;
    const goods = [...new Set((st.load || []).map(String).filter((g) => g !== waiting && !g.includes('*')))];
    if (!goods.length) continue;
    warnings.push(`${world.cities[st.city].name}で${goods.map((g) => GOODS[g].name).join('・')}を上限なしで積むと、待っている${GOODS[waiting].name}が積めなくなることがある。積む数に上限を付けると確実`);
  }
  if (!warnings.length) return;
  const text = warnings.join('。');
  emit(world, { type: 'orderStartNote', merchant: m.id, text });
  return text;
}

// 待つ品の前に、ほかの品で荷台が埋まると、待つ数に永遠に届かない（26回目の Opus: 糖蜜で埋まり、白糖20個を待ち続けた）
function waitRoomNote(world, m) {
  for (const st of m.order.stops) {
    const w = st.waitFor;
    if (!w) continue;
    const others = (st.load || []).map((x) => String(x).split('*')).filter(([g]) => g !== w.good);
    if (!others.length || others.some(([, cap]) => cap === undefined)) continue;
    const used = others.reduce((a, [g, cap]) => a + Number(cap) * GOODS[g].weight, 0);
    if (w.qty * GOODS[w.good].weight + used <= cargoCap(m)) continue;
    emit(world, { type: 'orderNote', merchant: m.id, city: st.city, bad: true, text: `${m.name}: ${world.cities[st.city]?.name || st.city}で${GOODS[w.good].name}を${w.qty}個まで待つが、${others.map(([g, cap]) => `${GOODS[g].name}${cap ? `${cap}個` : '（上限なし）'}`).join('・')}も積むので、荷台が先に埋まると待つ数に届かない。ほかの品に「*個数」の上限をつけるか、待つ数を減らす` });
  }
}

// 定期便を別の商人に写す（版4 H5。原作の「路線の一覧」の良い所だけ取る。同じ往復に2人目を足すとき、一から組まなくてよい）
export function copyOrder(world, fromMid, toMid) {
  const from = getMerchant(world, fromMid);
  const to = getMerchant(world, toMid);
  if (!from?.order) return fail('写す元の商人に定期便がない');
  if (!to) return fail('写す先の商人がいない');
  if (from === to) return fail('同じ商人には写せない');
  const stops = JSON.parse(JSON.stringify(from.order.stops)).map(({ city, sell, buy, unload, load, waitFor, keep }) => ({ city, sell, buy, unload, load, waitFor, keep }));
  const r = setOrder(world, to.id, { stops: from.order.altOn ? JSON.parse(JSON.stringify(from.order.base)) : stops, guards: from.order.guards, reserve: from.order.reserve });
  // 臨時の便の予約も写す
  if (r.ok && from.order.alts?.length) { to.order.alts = JSON.parse(JSON.stringify(from.order.alts)); to.order.altSeq = from.order.altSeq; }
  if (r.ok) emit(world, { type: 'order', merchant: to.id, text: `${from.name}の定期便を${to.name}に写した` });
  return r;
}

export function resumeOrder(world, mid) {
  const m = getMerchant(world, mid);
  if (!m?.order) return fail('定期便がない');
  if (m.settlers) return fail(`${m.name}は開拓団を連れている（交易所に住みつかせてから）`);
  m.order.paused = false;
  m.order.pauseNext = false; // 止める予約も消す
  delete m.order.pauseWithCargo;
  if (!m.travel) runOrder(world, m);
  return { ok: true };
}

export function pauseOrderAtNext(world, mid, cityId = null, { hold = false } = {}) {
  const m = getMerchant(world, mid);
  if (!m?.order) return fail('定期便がない');
  if (cityId && !m.order.stops.some((s) => s.city === cityId)) return fail('その町は定期便の停泊地にない');
  if (!m.travel && (!cityId || m.city === cityId)) {
    m.order.paused = true;
    delete m.order.pauseNext;
    delete m.order.pauseWithCargo;
    return { ok: true, now: true };
  }
  m.order.pauseNext = cityId || true;
  m.order.pauseWithCargo = hold;
  return { ok: true, now: false };
}

export function clearOrder(world, mid) {
  const m = getMerchant(world, mid);
  if (!m) return fail('その商人はいない');
  m.order = null;
  return { ok: true };
}

export function planRoadUpgrade(world, edgeId) {
  const edge = world.edges.find((x) => x.id === Number(edgeId));
  if (!edge) return fail('その道はない');
  if (!(world.scenario.buildings || []).includes('road')) return fail('このシナリオでは道を整備できない');
  if (landPathCut(world, edge)) return fail(`運河で道が途切れている。path ${edge.a} ${edge.b} road で敷き直す`);
  if (edge.kind !== 'trail') return fail('整備できるのは小道だけ');
  const tiles = world.grid.edgeTiles[edge.id];
  if (!tiles?.length) return fail('その道の道筋がない');
  const cost = Math.round(edge.len * BUILDINGS.road.costPerLength);
  const newTiles = tiles.filter(([x, y]) => world.grid.path[gridKey(x, y)] < P.ROAD).length;
  return { ok: true, edge, tiles, cost, newTiles };
}

export function upgradeRoad(world, edgeId) {
  const plan = planRoadUpgrade(world, edgeId);
  if (!plan.ok) return plan;
  const { edge, tiles, cost } = plan;
  if (world.player.silver < cost) return fail(`銀が足りない（${cost}必要）`);
  world.player.silver -= cost;
  edge.kind = 'road';
  for (const [x, y] of tiles) {
    const k = gridKey(x, y);
    if (world.grid.path[k] >= P.ROAD) continue;
    world.grid.path[k] = P.ROAD;
    world.gridMods.push({ x, y, path: P.ROAD });
  }
  world.grid.version++;
  emit(world, { type: 'road', big: true, text: `${world.cities[edge.a].name}〜${world.cities[edge.b].name}の小道を街道に整備した！荷車が通れる` });
  return { ok: true, cost, tiles: plan.newTiles };
}

// 日を進める。重要な出来事が起きたら途中で止まる（CLI と自動進行の停止用）
// 銀が底をついたこと（debt）では止めない（status と記録で分かる。止まりすぎて操作が増えるため）
const STOP_TYPES = new Set(['coastalFreight', 'coastalFreightLoadDay', 'coastalFreightLastSail', 'coastalFreightDelivered', 'coastalFreightExpired', 'arrive', 'victory', 'defeat', 'robbed', 'starve', 'orderStuck', 'settled', 'settlersLost', 'shift', 'blight', 'grandFest', 'gang', 'gangSoon', 'gangHeld', 'portMarket', 'portMarketSail', 'portMarketReady', 'gangDodged', 'monsoon', 'aid', 'rushRipe', 'orderFireWarn']); // shift・blight: 売り場の交代・産地の不作の予告（便を組み替える判断の時）
export function advance(world, days, { stopOn = STOP_TYPES } = {}) {
  const collected = [];
  for (let i = 0; i < days; i++) {
    if (world.finished && !world.continueAfterEnd) break;
    tick(world);
    const ev = drainEvents(world);
    collected.push(...ev);
    // 定期便の商人が襲われたり、砂漠で飢えたりしても止めない（任せている便。損失は帳簿と記録に残る）
    if (ev.some((e) => stopOn.has(e.type) && !(['portMarketSail', 'orderFireWarn'].includes(e.type) && e.minor) && !(['robbed', 'starve'].includes(e.type) && getMerchant(world, e.merchant)?.order && !getMerchant(world, e.merchant).order.paused))) break;
    // 銀が底をついたら止める。ただし30日に1回まで（行ったり来たりで何度も止まらないように）
    if (ev.some((e) => e.type === 'debt') && stopOn === STOP_TYPES && world.day - (world.lastDebtStop ?? -99) >= 30) { world.lastDebtStop = world.day; break; }
  }
  return { ok: true, events: collected, day: world.day };
}

export function continueAfterEnd(world) {
  world.continueAfterEnd = true;
  return { ok: true };
}
