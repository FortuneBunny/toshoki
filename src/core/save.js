// セーブとロード（JSON）。シナリオの定義は保存せず、ID から引き直す。
import { planShifts } from './shifts.js';
import { planBlights } from './blights.js';
import { planFestivals } from './festivals.js';
import { planCoastalFreight } from './coastal-freight.js';
import { planGangs } from './gangs.js';
import { planMarkets } from './markets.js';
import { SCENARIOS } from '../data/scenarios.js';
import { SAVE_VERSION, resolveScenario, savedAsV3 } from './world.js';
import { generateDistrict, districtProduction, updateHousing } from './district.js';
import { buildGrid, GRID_W, GRID_H } from './grid.js';
import { restoreInitialRoads } from './paths.js';
import { linkPostHops } from './posts.js';
import { HEIRLOOMS } from '../data/heirlooms.js';
import { TALENTS } from '../data/talents.js';
import { BALANCE } from '../data/balance.js';
import { hasTrial, TRIALS } from '../data/trials.js';
const tierOf = (pop) => BALANCE.tierPops.reduce((t, p, i) => (pop >= p ? i : t), 0);

export function serialize(world) {
  const base = resolveScenario(world.scenarioId, world.seed, { v3: savedAsV3(world), trials: world.trials });
  // 売り場の交代は、予告ずみの分だけを書く（先の予定がセーブに平文で入っていた。20回目の Opus）。続きはロードのときに同じ乱数で作り直す
  const shifts = world.shifts ? world.shifts.filter((x) => x.announce <= world.day) : undefined;
  const blights = world.blights ? world.blights.filter((x) => x.announce <= world.day) : undefined;
  const festivals = world.festivals ? world.festivals.filter((x) => x.announce <= world.day) : undefined;
  const gangs = world.gangs ? world.gangs.filter((x) => x.announce <= world.day) : undefined;
  const markets = world.markets ? world.markets.filter((x) => x.announce <= world.day) : undefined;
  const coastalFreight = world.coastalFreight?.filter((x) => x.announce <= world.day);
  return JSON.stringify({ ...world, shifts, blights, festivals, gangs, markets, coastalFreight, scenarioOverrides: world.scenario.infoNetwork !== base.infoNetwork ? { infoNetwork: world.scenario.infoNetwork } : null });
}

function hopTable(world) {
  const table = {};
  // 交易所（あとから開いた町）は、開いた順に linkPostHops でつなぐ
  for (const s of Object.keys(world.cities).filter((id) => world.cities[id].grade === undefined)) {
    const d = { [s]: 0 };
    const q = [s];
    while (q.length) {
      const c = q.shift();
      for (const e of world.edges) {
        const n = e.a === c ? e.b : e.b === c ? e.a : null;
        if (n && d[n] === undefined) { d[n] = d[c] + 1; q.push(n); }
      }
    }
    table[s] = d;
  }
  return table;
}

// 版1 → 版2: 区画がないので、今の生産量から区画を作る
function migrateV1(data) {
  const sc = resolveScenario(data.scenarioId, data.seed, { v3: savedAsV3(data), trials: data.trials });
  for (const c of Object.values(data.cities)) {
    if (!c.district) {
      c.district = generateDistrict(c, { seed: data.seed, scenarioGoods: sc?.goods || [] });
      c.produces = districtProduction(c);
      updateHousing(c, tierOf(c.pop), 999);
    }
  }
  data.version = 2;
}

// 元から作っている品の記録がない区画には、今の生産から補う
function ensureNative(data) {
  for (const c of Object.values(data.cities)) if (c.district && !c.district.native) c.district.native = Object.keys(c.produces || {}).filter((g) => (c.produces[g] || 0) > 0);
}

export function deserialize(json) {
  let data;
  try { data = typeof json === 'string' ? JSON.parse(json) : json; }
  catch { throw new Error('セーブデータのJSONが壊れている'); }
  const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (!record(data) || !Number.isInteger(data.version)) throw new Error('セーブデータに版の情報がない');
  if (data.version !== 1 && data.version !== SAVE_VERSION) throw new Error(`セーブデータの版が違う（${data.version}）`);
  const badShape = () => new Error('セーブデータに町や商人などの情報が足りないか、形が違う');
  if (data.trials !== undefined) {
    if (!Array.isArray(data.trials) || !data.trials.every((id) => typeof id === 'string')) throw badShape();
    data.trials = [...new Set(data.trials.filter((id) => TRIALS.includes(id)))];
    if (!data.trials.length) delete data.trials;
  }
  if (typeof data.scenarioId !== 'string' || !['string', 'number'].includes(typeof data.seed) || !Number.isFinite(data.day) ||
      !record(data.cities) || !Array.isArray(data.edges) || !record(data.player) || !record(data.stats) ||
      !Number.isFinite(data.player.silver) || !Array.isArray(data.player.merchants) || !Array.isArray(data.player.buildings) ||
      !record(data.player.warehouses) || !record(data.player.knowledge) ||
      !['rivals', 'contracts', 'modifiers', 'newsQueue', 'events', 'log', 'allowedTransports'].every((key) => Array.isArray(data[key]))) throw badShape();
  for (const key of ['shifts', 'blights', 'festivals', 'gangs', 'markets', 'storms', 'coastalFreight']) {
    if (data[key] != null && (!Array.isArray(data[key]) || !data[key].every(record))) throw badShape();
  }
  for (const [id, city] of Object.entries(data.cities)) {
    if (!record(city) || city.id !== id || !Number.isFinite(city.x) || !Number.isFinite(city.y) || !Number.isFinite(city.pop) ||
        !Array.isArray(city.tags) || !record(city.stock) || !record(city.produces)) throw badShape();
    if (city.district && (!record(city.district) || !Array.isArray(city.district.buildings))) throw badShape();
  }
  for (const e of data.edges) {
    if (!record(e) || !Object.hasOwn(data.cities, e.a) || !Object.hasOwn(data.cities, e.b)) throw badShape();
    delete e.stormUntil; // 古いセーブに残っている、使わなくなった欄
  }
  for (const m of data.player.merchants) {
    if (!record(m) || !record(m.cargo) || !record(m.cost) || !data.allowedTransports.includes(m.transport)) throw badShape();
    if (m.talent != null && !Object.hasOwn(TALENTS, m.talent)) m.talent = null;
    if (m.travel) {
      if (!Object.hasOwn(data.cities, m.travel.to) || !Array.isArray(m.travel.tiles) || !Array.isArray(m.travel.steps)) throw badShape();
    } else if (!Object.hasOwn(data.cities, m.city)) throw badShape();
  }
  const pl = data.player;
  if (pl.heirloom && (!Object.hasOwn(HEIRLOOMS, pl.heirloom) || (pl.heirloom === 'shokunin' && !pl.mods?.rawInputSell))) {
    data.retiredHeirloom = pl.heirloom;
    // 技術の補正は残す。銀・積荷・進行中の旅はそのまま。
    const mods = (pl.mods ??= {});
    for (const key of ['sell', 'hireCost', 'upkeep', 'startSilver', 'buildCost', 'safety', 'speed', 'spread', 'donateCost', 'cap', 'startBonus', 'dailyFee']) delete mods[key];
    if (pl.heirloom === 'shokunin') {
      mods.batchBonus = Math.max(0, (mods.batchBonus || 0) - 1);
      if (!mods.batchBonus) delete mods.batchBonus;
    }
    if (pl.heirloom === 'kenkyaku') for (const m of pl.merchants) m.capMult = 1;
    pl.heirloom = null;
  }
  const sc = resolveScenario(data.scenarioId, data.seed, { v3: savedAsV3(data), trials: data.trials });
  if (!sc?.cities) throw new Error(`不明なシナリオ: ${data.scenarioId}`);
  if (data.version === 1) migrateV1(data);
  ensureNative(data);
  // 版4で町のない始まり方に作り替えたシナリオ（s1）の、前の版のセーブ
  if (sc.pioneer && !data.hamlets) throw new Error(`このセーブは前の版の「${sc.title}」のもので、町のない土地から始める新しい版では続きを遊べない。最初から始め直してほしい（達成の記録と家訓は残っている）`);
  const infoNetwork = data.scenarioOverrides?.infoNetwork;
  delete data.scenarioOverrides;
  Object.defineProperty(data, 'scenario', { value: infoNetwork !== undefined ? { ...sc, infoNetwork } : sc, enumerable: false, writable: true });
  Object.defineProperty(data, 'hopDistance', { value: hopTable(data), enumerable: false, writable: true });
  data.gridMods = (Array.isArray(data.gridMods) ? data.gridMods : []).filter((m) => m &&
    Number.isInteger(m.x) && m.x >= 0 && m.x < GRID_W && Number.isInteger(m.y) && m.y >= 0 && m.y < GRID_H);
  data.storms = data.storms || [];
  Object.defineProperty(data, 'grid', { value: buildGrid(data), enumerable: false, writable: true });
  restoreInitialRoads(data);
  Object.defineProperty(data, 'routeCache', { value: new Map(), enumerable: false, writable: true });
  for (const c of Object.values(data.cities)) if (c.grade !== undefined || c.founded) linkPostHops(data, c.id);
  if (data.shifts) {
    const saved = data.shifts;
    planShifts(data);
    data.shifts = (data.shifts || []).map((x) => {
      const known = saved.find((y) => y.id === x.id);
      if (known) return known;
      // 予告日がすでに過ぎていたら、翌日に知らせる。
      if (data.scenarioId === 's7' && x.id <= 3 && x.announce <= data.day && data.day < x.start) {
        x.announce = data.day + 1;
        if (x.rumor <= x.announce) delete x.rumor;
      }
      return x;
    });
  }
  if (data.blights) {
    const saved = data.blights;
    planBlights(data);
    data.blights = (data.blights || []).map((x) => saved.find((y) => y.id === x.id) || x);
  }
  if (data.scenarioId === 's6' && sc.transports.includes('carrack') && !data.allowedTransports.includes('carrack')) {
    data.allowedTransports.push('carrack');
  }
  // 町だけで引く相場と需要の補正は、今の決まりに合わせる。
  for (const c of Object.values(data.cities)) {
    if (sc.goodBases) c.goodBases = sc.goodBases;
    if (hasTrial(data, 'rushBoost')) c.rushSweetDemand = BALANCE.trials.rushBoost.rushSweetDemand;
    else delete c.rushSweetDemand;
  }
  if (sc.festivals) {
    const saved = data.festivals || [];
    planFestivals(data);
    data.festivals = data.festivals.map((x) => {
      const known = saved.find((y) => y.id === x.id);
      if (known) return known;
      if (data.scenarioId === 'free' && x.announce <= data.day && data.day + 1 <= x.start) x.announce = data.day + 1;
      return x;
    });
  }
  const announcedFreight = data.coastalFreight?.filter((f) => f.announce <= data.day);
  planCoastalFreight(data, announcedFreight);
  if (data.gangs && !data.scenario.gangs) {
    // 強盗団を外したシナリオの古いセーブ（34回目の相談で s4 から外した）: 予定と定期便の待つ設定を消す。足止め中の便は、その日まで待って終わる
    delete data.gangs;
    for (const m of data.player.merchants) if (m.order) { delete m.order.gangWait; delete m.order.gangAvoid; delete m.order.gangHolding; }
  }
  if (data.gangs) {
    const saved = data.gangs;
    planGangs(data);
    data.gangs = (data.gangs || []).map((x) => saved.find((y) => y.id === x.id) || x);
  }
  if (data.markets) {
    const saved = data.markets;
    planMarkets(data);
    data.markets = (data.markets || []).map((x) => saved.find((y) => y.id === x.id) || x);
  }
  // 古い版で暇を出したあとに雇うと、同じ番号の商人が2人いることがある。後の方に新しい番号を付ける
  const seen = new Set();
  for (const m of data.player.merchants) {
    if (seen.has(m.id)) m.id = Math.max(...data.player.merchants.map((x) => x.id)) + 1;
    seen.add(m.id);
  }
  return data;
}
