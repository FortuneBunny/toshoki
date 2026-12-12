// 価格の計算。価格は「在庫 ÷ 目標在庫」で決まり、1個売り買いするごとに動く。
import { BUILDINGS } from '../data/buildings.js';
import { GOODS } from '../data/goods.js';
import { BALANCE as B } from '../data/balance.js';
import { rushRules } from '../data/trials.js';
import { cityTier, dailyDemand } from './city.js';
import { CIVICS } from '../data/district.js';
import { fairActive } from './shifts.js';
import { festivalOn } from './festivals.js';
import { portMarketSale } from './markets.js';
import { weddingSale } from './events.js';
import { HAYAMIMI_EVENT_BONUS } from '../data/heirlooms.js';

export const goodBase = (city, id) => city?.goodBases?.[id] ?? GOODS[id].base;

export function targetStock(city, id) {
  const d = dailyDemand(city, id, false);
  if (d <= 0) return B.unwantedTarget;
  return Math.max(B.minTargetStock, d * B.targetStockDays);
}

// 在庫が stock のときの中値（手数料抜き）
export function midPrice(city, id, stock = city.stock[id] || 0) {
  const target = targetStock(city, id);
  const r = Math.max(0, stock) / target;
  let mult = Math.pow(2 / (1 + r), B.priceElasticity);
  mult *= city.priceMods?.[id] ?? 1;
  // 需要施設の求める品は高く売れる（宮殿 +15%、寺院・学問所 +10%）
  for (const b of city.district?.buildings || []) { const cv = CIVICS[b.type]; if (cv?.priceUp && cv.wants[id]) mult *= 1 + cv.priceUp; }
  mult = Math.min(city.fairPriceMax?.[id] ?? B.priceMax, Math.max(B.priceMin, mult));
  return goodBase(city, id) * mult;
}

// 町がその品を買い取るか（需要がない品は売れない）
export function cityWants(city, id) {
  if (city.trialWants?.[id]) return true; // s6 の試しの市（まだ買い取らない港が、最初の市の間だけ少し買う）
  if (dailyDemand(city, id, false) > 0) return true;
  if (cityTier(city) >= 3) return true;
  if ((city.produces?.[id] || 0) > 0) return true;
  if (city.buildings?.some((b) => b.inputs?.includes(id))) return true;
  return false;
}

const workshopInputs = new Set(Object.values(BUILDINGS).flatMap((b) => (b.recipes || []).flatMap((r) => Object.keys(r.in))));
const workshopOutputs = new Set(Object.values(BUILDINGS).flatMap((b) => (b.recipes || []).flatMap((r) => Object.keys(r.out))));
export const isRawWorkshopInput = (id) => workshopInputs.has(id) && !workshopOutputs.has(id);
export const outsideSellSpread = (world, city) => city && (!city.founded || city.rivalPost) ? (world.player.mods?.outsideSellSpread ?? 1) : 1;
export const isRushSweet = (city, id) => city.rush > 0 && GOODS[id].kind === 'sweet';
const festivalOrFairSale = (world, city, id) =>
  festivalOn(world, city.id) ||
  (world.shifts || []).some((x) => x.fair === city.id && x.good === id && fairActive(world, x));
export const eventSaleAt = (world, city, id) => festivalOrFairSale(world, city, id) || weddingSale(world, city, id);
export const hayamimiEventSale = (world, city, id, atPortMarket) =>
  world.player.heirloom === 'hayamimi' &&
  (atPortMarket || festivalOrFairSale(world, city, id));

export function spreadFor(world, sellCity) {
  const lv = world.player.repLevel || 0;
  const cut = Math.min(0.8, lv * B.repSpreadCut);
  return B.spread * (1 - cut) * (world.player.mods?.spread ?? 1) * outsideSellSpread(world, sellCity);
}

// qty > 0 は町から買う、qty < 0 は町へ売る。合計額（買いは支払い、売りは受け取り）を返す。
export function quote(world, city, id, qty, player = true, eventSale = false) {
  const s = spreadFor(world, qty < 0 && player ? city : null);
  const stock = city.stock[id] || 0;
  let total = 0;
  if (qty > 0) {
    for (let i = 0; i < qty; i++) total += midPrice(city, id, stock - i - 0.5) * (1 + s);
  } else {
    const bonus = sellBonus(world, city, id, player, eventSale);
    for (let i = 0; i < -qty; i++) total += midPrice(city, id, stock + i + 0.5) * (1 - s) * bonus;
  }
  return total;
}

// 1個目の価格（表示用）
export function unitBuy(world, city, id) {
  return quote(world, city, id, 1);
}
export function unitSell(world, city, id, merchant) {
  return quote(world, city, id, -1, true, !!merchant && portMarketSale(world, merchant, city, id));
}

// 大口注文や祭りなどで売値に掛かる倍率
export function sellBonus(world, city, id, player = true, eventSale = false) {
  const mods = player ? world.player.mods : null;
  let m = 1;
  if (isRushSweet(city, id)) m *= rushRules(world).rushSweetSell * (mods?.rushSweetSell ?? 1);
  if (mods?.rawInputSell && isRawWorkshopInput(id)) m *= mods.rawInputSell;
  if (player && hayamimiEventSale(world, city, id, eventSale)) m *= 1 + HAYAMIMI_EVENT_BONUS / 100;
  else if (mods?.sell && !eventSale && !eventSaleAt(world, city, id)) m *= 1 + mods.sell;
  return m;
}
