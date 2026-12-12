// 売買の確定。交易画面、CLI、定期便はすべてここを通る。
import { GOODS } from '../data/goods.js';
import { BALANCE as B } from '../data/balance.js';
import { hasTrial } from '../data/trials.js';
import { quote, midPrice, spreadFor, sellBonus } from './market.js';
import { cargoUsed, cargoCap } from './caravan.js';
import { emit } from './events.js';
import { igniteCheck, igniteWhy } from './city.js';
import { observe } from './knowledge.js';
import { noteShiftSale, fairRoom } from './shifts.js';
import { portRoom, notePortSale, portMarketQty, marketPrice, portWants, portWhy } from './markets.js';
import { recordFestivalOffer } from './festival-metrics.js';

// lines: [{ good, qty }]  qty > 0 は買い、qty < 0 は売り
// 甘党は甘味を高く売れる
export function talentPrice(m, good, buying) {
  return !buying && m.talent === 'sweettooth' && GOODS[good]?.kind === 'sweet' ? 1.08 : 1;
}

// 同じ品の行はまとめる（同じ売りの行を何度も書くと、1個を何個にも数えられたため。12回目の Sol の指摘）
// 数量は整数に切り捨てる（定期便の小数の「残す数」で 0.001個を1個分の値で売れたため。13回目の Sol の指摘）
function mergeLines(lines) {
  const by = new Map();
  for (const { good, qty } of lines) { const q = Number.isFinite(qty) ? Math.trunc(qty) : qty; if (q) by.set(good, (by.get(good) || 0) + q); }
  return [...by].map(([good, qty]) => ({ good, qty })).filter((l) => l.qty);
}

// 最近この町で自分が買った量（30日かけて忘れる）。同じ町で買った品を売り戻すときは、才能やラッシュの上乗せを付けない
const RECENT_DAYS = 30;
function recentBought(world, city, good) {
  const r = city.playerBought?.[good];
  if (!r) return 0;
  return r.q * Math.max(0, 1 - (world.day - r.day) / RECENT_DAYS);
}
function noteBought(world, city, good, q) {
  city.playerBought = city.playerBought || {};
  city.playerBought[good] = { q: recentBought(world, city, good) + q, day: world.day };
}

// 売りの受け取り額。同じ町で最近買った分は、買値より必ず安くなるように上乗せを外す
// （評判で手数料が下がると、甘党・ラッシュの上乗せで、同じ町の売り買いだけで儲かったため。12回目の Sol の指摘）
export function sellValue(world, m, city, good, n, ignite = false) {
  if (n <= 0) return 0;
  const marketQty = portMarketQty(world, m, city, good, n);
  const atPortMarket = marketQty === n;
  const quoted = quote(world, city, good, -n, true, atPortMarket);
  // 市の枠から先に売り、倉庫の荷にはふだんの値を使う。
  const marketExtra = marketQty > 0 && !atPortMarket
    ? quote(world, city, good, -marketQty, true, true) * marketPrice(world, m, city, good, true) - quote(world, city, good, -marketQty)
    : 0;
  const talent = talentPrice(m, good, false);
  let full = quoted * talent * marketPrice(world, m, city, good, atPortMarket) + marketExtra * talent;
  // 火入れの取引だけ。町で買った分の売り戻しには、ほかの上乗せと同じく付けない。
  if (ignite && GOODS[good].kind === 'sweet' && hasTrial(world, 'rushBoost')) full *= B.trials.rushBoost.igniteSweetSell;
  const k = Math.min(n, recentBought(world, city, good));
  if (k <= 0) return full;
  const s = spreadFor(world, city);
  const mids = quoted / ((1 - s) * sellBonus(world, city, good, true, atPortMarket));
  const plain = mids * Math.min(1 - s, 0.94 * (1 + spreadFor(world)));
  return full * ((n - k) / n) + Math.min(full, plain) * (k / n);
}

export function previewTrade(world, m, lines, { ignite = false } = {}) {
  lines = mergeLines(lines);
  const city = world.cities[m.city];
  const errors = [];
  let silverDelta = 0;
  let cargoDelta = 0;
  const rows = [];
  for (const { good, qty } of lines) {
    if (!qty) continue;
    const g = GOODS[good];
    if (!g) { errors.push(`不明な品物: ${good}`); continue; }
    if (!world.scenario.goods.includes(good)) { errors.push(`${g.name}はこのシナリオでは扱えない`); continue; }
    if (qty > 0) {
      const avail = Math.floor(city.stock[good] || 0);
      if (qty > avail) errors.push(`${city.name}の${g.name}は${avail}個しかない`);
      const cost = quote(world, city, good, Math.min(qty, avail)) * talentPrice(m, good, true);
      silverDelta -= cost;
      cargoDelta += qty * g.weight;
      rows.push({ good, qty, total: -cost });
    } else {
      const have = m.cargo[good] || 0;
      if (-qty > have) errors.push(`${g.name}は${have}個しか積んでいない`);
      const wants = portWants(world, city, good);
      if (!wants) {
        const why = portWhy(world, m, city, good);
        errors.push(`${city.name}では${g.name}を買い取ってもらえない${why ? `。${why}` : ''}`);
      }
      // 隊商市の総量・港の買い取りの空きで、売れる数が減る（頼んだ数と見積もりがそのまま出ていた。31回目の Opus）
      const want = Math.min(-qty, have);
      const n = wants ? Math.min(want, fairRoom(world, city, good), portRoom(world, m, city, good)) : 0;
      const gain = sellValue(world, m, city, good, n, ignite);
      silverDelta += gain;
      cargoDelta -= n * g.weight;
      rows.push({ good, qty: -n, total: gain, ...(n < want ? { capped: want } : {}) });
    }
  }
  const used = cargoUsed(m) + cargoDelta;
  // 積みすぎた荷を減らすだけなら売れる。
  if (used > cargoCap(m) && (cargoDelta >= 0 || rows.some((r) => r.qty > 0))) errors.push(`積載量を超える（${used}/${cargoCap(m)}）`);
  // 銀が減る取引だけ確かめる（借金のときでも、売って銀を増やすことはできる）
  if (silverDelta < 0 && world.player.silver + silverDelta < 0) errors.push(`銀が足りない（必要 ${Math.ceil(-silverDelta)}、所持 ${Math.floor(world.player.silver)}）`);
  return { ok: errors.length === 0, errors, silverDelta, rows, cargoAfter: used };
}

export function previewIgnite(world, merchant, rows, { measure = false } = {}) {
  const city = world.cities[merchant.city];
  const sold = Object.fromEntries(rows.filter((r) => r.qty < 0 && GOODS[r.good].kind === 'sweet').map((r) => [r.good, -r.qty]));
  const returned = Object.fromEntries(Object.entries(sold).map(([good, n]) => [good, Math.min(n, Math.floor(recentBought(world, city, good)))]));
  const stock = { ...city.stock };
  for (const { good, qty } of rows) if (qty > 0) stock[good] -= qty;
  const after = { ...city, stock };
  if (measure) recordFestivalOffer(world, after, merchant, sold, returned);
  const why = igniteWhy(world, after, sold, merchant, returned)
    ?? (Object.entries(sold).some(([good, n]) => n > returned[good]) ? null : '火入れに使える甘味を売っていない');
  return why && Object.values(returned).some((n) => n > 0) ? `${why}。この町で買った分は火入れに数えない` : why;
}

export function tradeMargin(merchant, rows) {
  const sales = rows.filter((r) => r.qty < 0 && merchant.cost[r.good] > 0);
  if (!sales.length) return null;
  const profit = sales.reduce((sum, r) => sum + r.total + merchant.cost[r.good] * r.qty, 0);
  return { profit, text: `仕入れとの差（仕入れ値が分かる荷） ${profit < 0 ? '-' : '+'}${profitText(Math.abs(profit))} 銀${profit < 0 ? '（赤字）' : ''}` };
}

export const profitText = (amount) => amount < 0.5 ? String(Number(amount.toPrecision(2))) : String(Math.round(amount));

export function executeTrade(world, m, lines, { auto = false, ignite = false } = {}) {
  // 売りを先に（売った銀で買えるように）
  lines = mergeLines(lines).sort((a, b) => a.qty - b.qty);
  const pv = previewTrade(world, m, lines, { ignite });
  if (!pv.ok) return pv;
  const city = world.cities[m.city];
  if (ignite) {
    const why = previewIgnite(world, m, pv.rows, { measure: true });
    if (why) {
      city.igniteFail = { day: world.day, why };
      return { ...pv, ok: false, errors: [`火入れを見送った（${why}）`] };
    }
  }
  const fx = [];
  let profit = 0;
  let sold = 0;
  let hit = null;
  const sweetSold = {};
  for (const { good, qty } of lines) {
    if (!qty) continue;
    const g = GOODS[good];
    if (qty > 0) {
      const cost = quote(world, city, good, qty) * talentPrice(m, good, true);
      const have = m.cargo[good] || 0;
      m.cost[good] = ((m.cost[good] || 0) * have + cost) / (have + qty);
      m.cargo[good] = have + qty;
      city.stock[good] -= qty;
      noteBought(world, city, good, qty);
      world.player.silver -= cost;
      world.stats.spent += cost;
      world.stats.bought[good] = (world.stats.bought[good] || 0) + qty;
      world.stats.boughtValue = world.stats.boughtValue || {};
      world.stats.boughtValue[good] = (world.stats.boughtValue[good] || 0) + cost;
    } else {
      // 総量のある隊商市は、残りの分しか買わない
      // 港の買い取りの残り
      const n = Math.min(-qty, fairRoom(world, city, good), portRoom(world, m, city, good));
      if (n <= 0) continue;
      // 読み的中: 出発時に知っていた相場より高く売れたか
      const expected = m.expected?.city === city.id ? m.expected.prices[good] : undefined;
      const actualMid = midPrice(city, good);
      const gain = sellValue(world, m, city, good, n, ignite);
      const basis = (m.cost[good] || 0) * n;
      // この町で最近自分が買った分の売り戻しは、目標の取引量と大口注文に数えない。
      // 個数で差し引く（よそで買った品を少し混ぜると、売り戻しが数えられたため。13回目の Opus の指摘）
      const back = Math.min(n, Math.floor(recentBought(world, city, good)));
      const counted = n - back;
      if (back > 0) city.playerBought[good] = { q: recentBought(world, city, good) - back, day: world.day };
      const p = gain - basis;
      profit += p;
      sold += n;
      notePortSale(world, m, city, good, n);
      // 町に届いた量の記録（町の画面で「届いた量と食べる量」を並べる。5回目の Sol）
      if (['food', 'sweet'].includes(g.kind)) { (city.supplyLog ??= []).push([world.day, good, n]); while (city.supplyLog.length && city.supplyLog[0][0] < world.day - 30) city.supplyLog.shift(); }
      // 売り戻しは火入れに数えない（35回目の Opus: その町の甘味を買って売り戻すだけで火が入った）
      if (g.kind === 'sweet' && counted > 0) sweetSold[good] = (sweetSold[good] || 0) + counted;
      // ラッシュの決算に数える（city.js の rushCycle）
      if (city.rush > 0 && city.rushTake && g.kind === 'sweet') { city.rushTake.qty += n; city.rushTake.silver += gain; }
      m.cargo[good] -= n;
      if (!m.cargo[good]) { delete m.cargo[good]; delete m.cost[good]; }
      city.stock[good] = (city.stock[good] || 0) + n;
      world.player.silver += gain;
      world.stats.revenue += gain;
      if (counted > 0) {
        world.stats.sold[city.id] = world.stats.sold[city.id] || {};
        world.stats.sold[city.id][good] = (world.stats.sold[city.id][good] || 0) + counted;
        world.stats.soldTotal[good] = (world.stats.soldTotal[good] || 0) + counted;
        world.stats.soldValue = world.stats.soldValue || {};
        world.stats.soldValue[good] = (world.stats.soldValue[good] || 0) + (gain * counted) / n;
        noteShiftSale(world, city, good, counted, (gain * counted) / n);
      }
      m.lifetime += p;
      if (!auto && expected !== undefined && actualMid > expected * 1.15 && p > 0) {
        const diff = (actualMid - expected) * n;
        hit = { good, diff };
      }
      fx.push({ type: 'sale', good, qty: n, gain, profit: p });
      if (auto && m.order) { m.order.profit = (m.order.profit || 0) + p; }
      if (counted > 0) contractProgress(world, city, good, counted, fx);
    }
  }
  // 火入れは「火を入れて売る」ときだけ（35回目の相談の8回目の Sol のボット: ふつうの売りでも火が入り、大祭の前に起きて反動が重なった）。
  // 取引をまとめて見る（35回目の Sol: 1行ずつ見ていて、同じ取引で売った2種類目が数えられなかった）
  if (ignite) {
    for (const [good, n] of Object.entries(sweetSold)) igniteCheck(world, city, good, n, m);
    // 入らなかった火入れを覚える（大祭を逃したわけに出す。画面だけのテスト7回目の Sol）
    if (city.ignite !== world.day) city.igniteFail = { day: world.day, why: igniteWhy(world, city, {}, m) || '甘味を売らなかった' };
  }
  if (sold > 0) {
    world.stats.profit += profit;
    world.stats.sales += 1;
    const pl = world.player;
    if (profit > 0) {
      pl.streak = Math.min(B.streakMax, pl.streak + 1);
      pl.maxStreak = Math.max(pl.maxStreak, pl.streak);
      const rep = Math.max(1, Math.round((profit / 25) * (1 + pl.streak * B.streakRepBonus)));
      gainRep(world, rep);
      fx.push({ type: 'profit', amount: profit, streak: pl.streak, rep });
      if (hit) {
        world.stats.hits += 1;
        gainRep(world, 15);
        fx.push({ type: 'hit', good: hit.good, diff: hit.diff });
        emit(world, { type: 'hit', merchant: m.id, city: city.id, big: true, text: `読み的中！${GOODS[hit.good].name}が、出発時に知っていた相場より高く売れた（相場の差 +${Math.round(hit.diff)} 銀ぶん）` });
      }
      emit(world, { type: 'profit', merchant: m.id, city: city.id, amount: profit, streak: pl.streak, auto, big: profit > 300, text: `${m.name}: ${city.name}で売却、利益 +${profitText(profit)} 銀${pl.streak > 1 ? `（${pl.streak}連続黒字！）` : ''}` });
    } else if (profit < 0) {
      world.stats.lossSales += 1;
      if (pl.streak > 1) fx.push({ type: 'streakBroken', was: pl.streak });
      pl.streak = 0;
      fx.push({ type: 'loss', amount: profit });
      emit(world, { type: 'loss', merchant: m.id, city: city.id, amount: profit, auto, bad: true, text: `${m.name}: ${city.name}で売却、損失 ${Math.round(profit)} 銀` });
    }
  }
  if (!auto) recordRecent(m, city.id, world.day, lines);
  observe(world, city.id);
  return { ...pv, ok: true, fx, profit };
}

// 直近の取引（町ごと）。定期便の下書きに使う
function recordRecent(m, cityId, day, lines) {
  m.recent = m.recent || [];
  let r = m.recent[m.recent.length - 1];
  if (!r || r.city !== cityId) {
    r = { city: cityId, day, buy: {}, sell: {} };
    m.recent.push(r);
    if (m.recent.length > 6) m.recent.shift();
  }
  for (const { good, qty } of lines) {
    if (qty > 0) r.buy[good] = (r.buy[good] || 0) + qty;
    else if (qty < 0) r.sell[good] = true;
  }
}

function contractProgress(world, city, good, n, fx) {
  for (const c of world.contracts) {
    if (c.done || c.failed || c.city !== city.id || c.good !== good) continue;
    // 同じ町の同じ品は、先に来た注文から数え、余った分だけ次に回す
    const used = Math.min(n, c.qty - c.delivered);
    c.delivered += used;
    n -= used;
    if (c.delivered >= c.qty) {
      c.done = true;
      world.player.silver += c.reward;
      world.stats.contracts += 1;
      gainRep(world, 25);
      fx.push({ type: 'contract', reward: c.reward });
      emit(world, { type: 'contractDone', city: city.id, big: true, text: `大口注文を達成！${city.name}から報酬 ${c.reward} 銀、評判 +25` });
    }
    if (!n) break;
  }
}

export function gainRep(world, amount) {
  const pl = world.player;
  pl.rep += amount;
  let lv = 0;
  B.repLevels.forEach((th, i) => { if (pl.rep >= th) lv = i; });
  if (lv > pl.repLevel) {
    pl.repLevel = lv;
    emit(world, { type: 'repUp', level: lv, big: true, text: `一族の評判がレベル${lv}に上がった！手数料が下がる` });
  }
}

// 倉庫との積み下ろし（qty > 0 は倉庫から積む、qty < 0 は倉庫へ下ろす）
export function moveWarehouse(world, m, good, qty) {
  if (!Number.isInteger(qty) || qty === 0) return { ok: false, error: '数量は1以上の整数で指定する' };
  const wh = world.player.warehouses[m.city];
  if (!wh) return { ok: false, error: 'この町に倉庫（工房）がない' };
  qty = Number.isFinite(qty) ? Math.trunc(qty) : 0;
  if (!qty) return { ok: false, error: '数量は1以上の整数' };
  const g = GOODS[good];
  if (qty > 0) {
    const have = Math.floor(wh.stock[good] || 0);
    if (qty > have) return { ok: false, error: `倉庫の${g.name}は${have}個` };
    if (cargoUsed(m) + qty * g.weight > cargoCap(m)) return { ok: false, error: '積載量を超える' };
    const cur = m.cargo[good] || 0;
    m.cost[good] = ((m.cost[good] || 0) * cur + (wh.basis[good] || 0) * qty) / (cur + qty);
    m.cargo[good] = cur + qty;
    wh.stock[good] -= qty;
    // この港の倉庫から積んだ分（港の市で上限なしに売れるのは、よそから運んできた分だけ。markets.js）
    if (m.whLoaded?.city !== m.city) m.whLoaded = { city: m.city };
    m.whLoaded[good] = (m.whLoaded[good] || 0) + qty;
  } else {
    const n = -qty;
    const have = m.cargo[good] || 0;
    if (n > have) return { ok: false, error: `${g.name}は${have}個しか積んでいない` };
    const cur = wh.stock[good] || 0;
    wh.basis[good] = ((wh.basis[good] || 0) * cur + (m.cost[good] || 0) * n) / (cur + n);
    wh.stock[good] = cur + n;
    m.cargo[good] -= n;
    if (m.whLoaded?.city === m.city && m.whLoaded[good]) m.whLoaded[good] = Math.min(m.whLoaded[good], m.cargo[good]);
    if (!m.cargo[good]) { delete m.cargo[good]; delete m.cost[good]; }
  }
  return { ok: true };
}
