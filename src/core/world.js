// ゲーム状態の生成と、1日の進行
import { GOODS } from '../data/goods.js';
import { transportDef } from '../data/transports.js';
import { BALANCE as B } from '../data/balance.js';
import { SCENARIOS } from '../data/scenarios.js';
import { HEIRLOOMS, heirloomDetails } from '../data/heirlooms.js';
import { hasTrial, trialIds } from '../data/trials.js';
import { generateFreeplay } from '../data/freeplay.js';
import { generateFreeplayV3 } from '../data/freeplay-v3.js';
import { SCENARIOS_V3 } from '../data/scenarios-v3.js';
import { hashSeed } from './rng.js';
import { updateCity, dailyDemand, cityTier } from './city.js';
import { targetStock, midPrice } from './market.js';
import { applyModifiers, updateEvents, emit } from './events.js';
import { observe, observePresent } from './knowledge.js';
import { stepTravel, seasonOf, winterStart, SEASON_NAMES } from './caravan.js';
import { updateProduction } from './production.js';
import { updateRivals, rivalWorkshops } from './rival.js';
import { planShifts } from './shifts.js';
import { planBlights } from './blights.js';
import { planFestivals, festivalOrderOutlooks } from './festivals.js';
import { planCoastalFreight } from './coastal-freight.js';
import { planGangs } from './gangs.js';
import { planMarkets } from './markets.js';
import { checkGoals } from './scoring.js';
import { generateDistrict, districtProduction, updateHousing } from './district.js';
import { buildGrid, GRID_W, GRID_H, gridKey } from './grid.js';
import { rivalTechs } from './techs.js';
import { runOrder, warnFirePass } from './orders.js';
import { trySettle, trackPosts } from './settlers.js';
import { PRODUCERS } from '../data/district.js';
import { BUILDINGS } from '../data/buildings.js';
import { initPioneer, placeHamletTiles, absorbDaily, assignRivalFamilies } from './pioneer.js';
import { addMerchantRef, postsUpkeep } from './posts.js';
import { rivalFound } from './rival.js';
import { popTrack } from './advice.js';

export const SAVE_VERSION = 2;
export const FREE_FESTIVALS = { city: 'topPost', first: [90, 120], gap: [50, 70], lead: 30, days: 10 };
// 地図の1ピクセルが表す距離（ロバは1日に10進む）
export const MAP_SCALE = 0.2;

function hopTable(cities, edges) {
  const ids = Object.keys(cities);
  const table = {};
  for (const s of ids) {
    const d = { [s]: 0 };
    const q = [s];
    while (q.length) {
      const c = q.shift();
      for (const e of edges) {
        const n = e.a === c ? e.b : e.b === c ? e.a : null;
        if (n && d[n] === undefined) { d[n] = d[c] + 1; q.push(n); }
      }
    }
    table[s] = d;
  }
  return table;
}

// シナリオの定義を引く。フリープレイはシードから生成する
// v3: 版3までの定義（フリープレイは町のある地図、s2〜s8 は最初から町がある形）。古いセーブと、町のある形を確かめるテスト用
export function resolveScenario(id, seed, { v3 = false, trials } = {}) {
  const sc = id === 'free' ? (v3 ? generateFreeplayV3(seed) : generateFreeplay(seed)) : (v3 && SCENARIOS_V3[id]) || SCENARIOS[id];
  if (id === 's8') return { ...sc, goodBases: { sugarart: 190 }, carrackMinTier: 2 };
  if (id === 'free') return { ...sc, festivals: FREE_FESTIVALS };
  const rules = { scenarioId: id, trials };
  if (hasTrial(rules, 's1Short')) {
    return { ...sc, goals: sc.goals.map((g) => g.type === 'postTier' ? { ...g, pop: 500 } : g), rankS: 63 / sc.deadline };
  }
  if (hasTrial(rules, 's4Detour')) {
    return {
      ...sc,
      edges: sc.edges.map((e) => e.a === 'yado' && e.b === 'shio' ? { ...e, danger: 0 } : e),
      cities: sc.cities.map((c) => c.id === 'hari' ? { ...c, produces: { ...c.produces, silk: 3 } } : c),
    };
  }
  return sc;
}
// セーブがどちらの定義で作られたか（フリープレイは freeVersion、s2〜s8 は scenVersion）
export function savedAsV3(data) {
  return data.scenarioId === 'free' ? data.freeVersion !== 4 : data.scenVersion !== 5;
}

export function createWorld(scenarioId, { seed = 1, heirloom = null, heirlooms = [], v3 = false, trial = '' } = {}) {
  // 家訓は1つだけ（古い呼び出しの heirlooms 配列は先頭だけ使う）
  const key = heirloom || heirlooms[0] || null;
  const trials = trialIds(trial);
  const chosen = Object.hasOwn(HEIRLOOMS, key) ? heirloomDetails(key, { scenarioId, trials }) : null;
  const sc = resolveScenario(scenarioId, seed, { v3, trials });
  if (!sc) throw new Error(`不明なシナリオ: ${scenarioId}`);
  const world = {
    version: SAVE_VERSION,
    scenarioId,
    ...(trials.length ? { trials } : {}),
    seed: String(seed),
    rngState: hashSeed(`${scenarioId}:${seed}`),
    day: 0,
    cities: {},
    edges: [],
    player: {
      silver: sc.start.silver,
      merchants: [],
      branches: [],
      knowledge: {},
      buildings: [],
      warehouses: {},
      rep: 0, repLevel: 0, streak: 0, maxStreak: 0,
      heirloom: chosen ? key : null,
      mods: { ...(chosen?.mods || {}) },
    },
    allowedTransports: [...(sc.transports || ['donkey'])],
    rivals: [],
    contracts: [],
    modifiers: [],
    newsQueue: [],
    events: [],
    log: [],
    stats: { spent: 0, revenue: 0, profit: 0, sales: 0, lossSales: 0, hits: 0, trips: 0, contracts: 0, bought: {}, sold: {}, soldTotal: {}, produced: {}, rushes: 0, history: [] },
    nextId: 1,
    finished: null,
    freeVersion: 4, // フリープレイの地図の作り方の版（版4から町のない地図）
    ...(v3 ? {} : { scenVersion: 5 }), // s2〜s8 の定義の版（5 から町のない始まり方。なければ版3の定義）
  };
  Object.defineProperty(world, 'scenario', { value: sc, enumerable: false, writable: true });

  for (const c of sc.cities) {
    world.cities[c.id] = {
      id: c.id, name: c.name, x: c.x, y: c.y, tags: [...(c.tags || [])], // 複製する（港を開くと印が足され、シナリオの定義まで変わっていた）
      pop: c.pop, basePop: c.pop, glucose: c.glucose ?? 75, glucoseTarget: 75, luxury: 1,
      produces: { ...(c.produces || {}) }, stock: {}, rush: 0, crash: 0, rushCount: 0,
      prodMods: {}, demandMods: {}, priceMods: {}, growthMod: 1,
      ...(hasTrial(world, 'rushBoost') ? { rushSweetDemand: B.trials.rushBoost.rushSweetDemand } : {}),
      ...(sc.goodBases ? { goodBases: sc.goodBases } : {}),
      // 町のないシナリオの古い町: 格は「市場」扱い（宮殿は建てられない）。steady なら人口が動かない
      ...(sc.pioneer ? { oldTown: true } : {}), ...(c.steady ? { steady: true } : {}),
    };
  }
  // 町のないシナリオ（版4 H2）: 集落・野の需要施設・一族の館。マス目を作る前に（まわりの山を退かすため）
  if (sc.pioneer) initPioneer(world);
  sc.edges.forEach((e, i) => {
    const a = world.cities[e.a];
    const b = world.cities[e.b];
    const len = Math.round(Math.hypot(a.x - b.x, a.y - b.y) * MAP_SCALE * (e.lenMul ?? 1));
    world.edges.push({ id: i, a: e.a, b: e.b, kind: e.kind, len, danger: e.danger || 0, monsoon: !!e.monsoon });
  });
  world.hopDistance = hopTable(world.cities, world.edges);
  Object.defineProperty(world, 'hopDistance', { enumerable: false, writable: true, value: world.hopDistance });
  // 世界のマス目（地形・道）。シードから毎回作り直せるので保存しない
  world.gridMods = [];
  world.storms = [];
  Object.defineProperty(world, 'grid', { enumerable: false, writable: true, value: buildGrid(world) });
  Object.defineProperty(world, 'routeCache', { enumerable: false, writable: true, value: new Map() });
  if (sc.pioneer) placeHamletTiles(world);

  // 区画: 町の中のマス目。生産は区画の建物から集計する（開始時の合計は produces と同じ）
  for (const c of Object.values(world.cities)) {
    c.district = generateDistrict(c, { seed: world.seed, scenarioGoods: sc.goods, ...districtLand(world, c) });
    c.produces = districtProduction(c);
    updateHousing(c, cityTier(c), 999);
  }

  // 初期在庫: 産地は多め、需要だけある品は少なめ
  for (const c of Object.values(world.cities)) {
    for (const id of sc.goods) {
      const t = targetStock(c, id);
      if (c.produces[id]) c.stock[id] = t * 1.4;
      else if (dailyDemand(c, id, false) > 0) c.stock[id] = t * 0.35;
      else c.stock[id] = 0;
    }
    Object.assign(c.stock, sc.cities.find((x) => x.id === c.id).stock || {});
  }

  // 家訓（前のシナリオから受け継いだ特典）
  const mods = world.player.mods;
  world.player.silver = Math.round(world.player.silver * (mods.startSilver ?? 1) + (mods.startBonus || 0));

  // 町のないシナリオでは、商人は最初の交易所を開いたときに館から出てくる（pioneer.js の finishSetup）
  if (!sc.pioneer) for (const md of sc.start.merchants) addMerchant(world, md);
  for (const rd of sc.rivals || []) {
    world.rivals.push({
      // 工房は複製する（技術で処理量を増やすと、シナリオの定義まで変わり、次に遊ぶ世界のライバルが最初から強くなっていた）
      name: rd.name, silver: rd.silver, skill: rd.skill, goods: rd.goods, sold: {}, workshop: rd.workshop ? { ...rd.workshop } : null, store: {},
      // 町のないシナリオでは、古い町から始める商人のほかは、ライバルの交易所ができてから出てくる
      merchants: rd.merchants.map((rm) => ({ city: sc.pioneer && !sc.cities.some((c) => c.id === rm.city) ? null : rm.city, transport: rm.transport, cargo: {}, travelDays: 0, wait: rm.wait ?? 2, home: !!rm.home, ...(rm.reader ? { reader: true, readerCap: rm.readerCap, noHold: rm.noHold, ownRate: rm.ownRate } : {}) })),
    });
  }

  if (sc.pioneer) assignRivalFamilies(world);
  // 町の状態をなじませる（プレイヤーのいない20日間）
  for (let i = 0; i < 20; i++) {
    applyModifiers(world);
    for (const c of Object.values(world.cities)) updateCity(world, c);
  }
  // 準備期間の出来事は数えない
  // 熟した印も消す（初日から、糖度が目安に届かない町が「熟した」と出た。画面だけのテスト9回目の Sol）
  for (const c of Object.values(world.cities)) { c.rush = 0; c.crash = 0; c.rushCount = 0; c.peakPop = c.pop; delete c.ripeNoted; delete c.ignite; }
  world.stats.rushes = 0;
  world.events = [];
  world.log = [];
  for (const m of world.player.merchants) observe(world, m.city);
  for (const id of sc.knownAtStart || []) observe(world, id);
  planShifts(world); // 予告された売り場の交代の予定（行動と別の乱数）
  planBlights(world); // 予告された産地の不作の予定（同じく別の乱数）
  planFestivals(world); // 予告された大祭の予定（同じく別の乱数）
  planGangs(world); // 予告された強盗団の予定（同じく別の乱数）
  planMarkets(world); // 予告された港の市の予定（同じく別の乱数）
  planCoastalFreight(world);
  if (sc.pioneer) emit(world, { type: 'setup', text: world.setup.stage === 'family' ? 'まず一族を選ぶ。一族ごとに、館の立つ地域が違う' : '一族の館の近くに、最初の交易所を置こう（無料）。集落を圏に入れると、その人と畑が交易所のものになる' });
  else emit(world, { type: 'start', text: sc.intro });
  return world;
}

// 区画の地形を世界のマス目から引く（町のマスを中心に N×N）
const TERRAIN_CODE = ['.', 'f', 's', 'h', 'm', 'w'];
export function districtLand(world, c) {
  const grid = world.grid;
  const [ox, oy] = grid.cityTiles[c.id];
  const landAt = (dx, dy) => {
    const x = ox + dx;
    const y = oy + dy;
    if (x < 0 || y < 0 || x >= GRID_W || y >= GRID_H) return 'w';
    const k = gridKey(x, y);
    if (grid.cityAt.has(k)) return 'r';
    if (grid.path[k]) return 'r';
    return TERRAIN_CODE[grid.terrain[k]];
  };
  return { landAt, origin: [ox, oy] };
}

export function addMerchant(world, { name, portrait, city, transport = 'donkey' }) {
  const m = {
    capMult: world.player.mods?.cap ?? 1,
    cartCap: world.player.mods?.cartCap ?? 1,
    // 番号は使ったことのない番号（暇を出した商人の番号を使い回すと、同じ番号が2人になったため）
    id: Math.max(0, world.player.lastMerchantId || 0, ...world.player.merchants.map((x) => x.id)) + 1, name, portrait: portrait || 'merchant-1', city, transport,
    cargo: {}, cost: {}, guards: 0, travel: null, order: null, lifetime: 0, expected: null,
  };
  world.player.merchants.push(m);
  world.player.lastMerchantId = m.id;
  return m;
}

// 背景の交易: 価格差の大きい隣町へ、少しずつ品物が流れる
function diffuse(world) {
  const rate = (world.scenario.diffusion ?? 1) * B.diffusionRate;
  // 隣町どうしに加えて、間の町がその品を買わないときは、1つ先の町とも流れる（見えない商人は通り過ぎる町で売らない）
  // 砂漠の町が絹を買わないので、玻璃の都の絹が琥珀京へまったく流れず、絹の便がいつも同じ答えになっていた（12回目の Opus の指摘）
  const nb = {};
  for (const e of world.edges) { (nb[e.a] = nb[e.a] || []).push(e.b); (nb[e.b] = nb[e.b] || []).push(e.a); }
  const pairs = world.edges.map((e) => ({ a: e.a, b: e.b, via: null }));
  for (const [mid, ns] of Object.entries(nb)) for (let i = 0; i < ns.length; i++) for (let j = i + 1; j < ns.length; j++) {
    if (ns[i] !== ns[j] && !nb[ns[i]].includes(ns[j])) pairs.push({ a: ns[i], b: ns[j], via: mid });
  }
  for (const e of pairs) {
    const a = world.cities[e.a];
    const b = world.cities[e.b];
    for (const id of world.scenario.goods) {
      if (e.via && dailyDemand(world.cities[e.via], id, false) > 0) continue;
      const pa = midPrice(a, id);
      const pb = midPrice(b, id);
      let from = null, to = null;
      if (pb > pa * B.diffusionThreshold) { from = a; to = b; }
      else if (pa > pb * B.diffusionThreshold) { from = b; to = a; }
      if (!from) continue;
      // 流れるのは、送り出す町の余剰分だけ
      const surplus = (from.stock[id] || 0) - targetStock(from, id);
      if (surplus < 2 || dailyDemand(to, id, false) <= 0) continue;
      const q = surplus * rate;
      from.stock[id] -= q;
      to.stock[id] = (to.stock[id] || 0) + q;
    }
  }
}

// 毎日かかる出費（給金・輸送手段の維持費・自分の施設の維持費。護衛代は移動中だけ）
export function dailyCost(world, { guards = false } = {}) {
  const pl = world.player;
  let cost = 0;
  // 強盗団に足止めされている商人は、給金も乗り物の維持費もかからない（32回目の相談。足止めは時間だけを失う）
  for (const m of pl.merchants) if (!(m.travel && world.day < (m.travel.gangHeldUntil ?? -Infinity))) cost += B.merchantWage + transportDef(world, m.transport).upkeep;
  // 表示用: 工房の維持費（止めていてもかかる。13回目の Sol の指摘）と、移動中の護衛代（定期便は次も同じ人数を雇う）
  if (guards) for (const b of pl.buildings) cost += BUILDINGS[b.type]?.upkeep || 0;
  if (guards) for (const m of pl.merchants) cost += (m.travel ? m.guards : m.order && !m.order.paused ? m.order.guards || 0 : 0) * B.guardWage;
  // 自分が置いた生産施設の維持費
  for (const c of Object.values(world.cities)) for (const b of c.district?.buildings || []) if (b.placed && PRODUCERS[b.type]) cost += B.producerUpkeep;
  cost += (pl.branches?.length || 0) * B.branchUpkeep;
  cost += postsUpkeep(world);
  return cost * (pl.mods?.upkeep ?? 1) + (pl.mods?.dailyFee || 0);
}

function upkeep(world) {
  const pl = world.player;
  const cost = dailyCost(world);
  pl.silver -= cost;
  // 足止め中の積荷は売れないので数えない（32回目の相談）
  const noCargo = pl.merchants.every((m) => !Object.keys(m.cargo).length || (m.travel && world.day < (m.travel.gangHeldUntil ?? -Infinity)));
  if (pl.silver < 0 && noCargo && !pl.aidUsed) {
    pl.aidUsed = true;
    pl.silver += 200;
    pl.rep = Math.max(0, pl.rep - 30);
    emit(world, { type: 'aid', big: true, text: '一族の長老から援助が届いた（+200 銀、評判 -30）。援助は一度きり' });
  }
  // 借金のまま定期便が回っていると、何も買えずに給金だけがかかり続ける（18回目の Opus）。30日ごとに知らせる
  if (pl.silver < 0 && pl.debtWarned && world.day % 30 === 0 && pl.merchants.some((m) => m.order)) emit(world, { type: 'debt', bad: true, big: true, text: `銀が${Math.floor(pl.silver)}のまま。定期便は何も買えず、給金と維持費（1日${Math.round(dailyCost(world, { guards: true }))}銀）だけがかかっている。積荷や倉庫の品を売るか、商人に暇を出そう` });
  if (pl.silver < 0 && !pl.debtWarned) {
    pl.debtWarned = true;
    emit(world, { type: 'debt', bad: true, text: '銀が底をついた！借金の状態では仕入れができない' });
  } else if (pl.silver >= 0) pl.debtWarned = false;
}

function scriptedUnlocks(world) {
  for (const u of world.scenario.unlocks || []) {
    if (u.day !== world.day) continue;
    for (const t of u.transports || []) if (!world.allowedTransports.includes(t)) world.allowedTransports.push(t);
    if (u.infoNetwork) world.scenario = { ...world.scenario, infoNetwork: u.infoNetwork };
    emit(world, { type: 'unlock', big: true, text: u.text });
  }
}

export function tick(world) {
  if (world.finished && !world.continueAfterEnd) return;
  // 町のないシナリオで、まだ最初の交易所を置いていない間は、時間が進まない
  if (world.setup) return;
  world.day += 1;
  if (world.scenarioId === 's6' && (world.day % 360 === 0 || world.day % 360 === winterStart(world)) && world.edges.some((e) => e.monsoon)) {
    emit(world, { type: 'monsoon', big: true, text: `${SEASON_NAMES[seasonOf(world)]}に切り替わった` });
  }
  applyModifiers(world);
  scriptedUnlocks(world);
  rivalTechs(world);
  updateEvents(world);
  for (const c of Object.values(world.cities)) updateCity(world, c);
  absorbDaily(world);
  rivalFound(world);
  trackPosts(world);
  diffuse(world);
  rivalWorkshops(world);
  updateProduction(world);
  world.passing = [];
  for (const m of world.player.merchants) stepTravel(world, m);
  // 定期便で荷を待っている商人は、毎日もう一度積む・買うを試す
  for (const m of world.player.merchants) if (!m.travel && m.order?.holding && !m.order.paused) runOrder(world, m);
  if (world.scenarioId === 's5') {
    for (const m of world.player.merchants) warnFirePass(world, m);
    const notice = world.events.find((e) => e.type === 'grandFest' && e.day === world.day);
    if (notice) notice.text += festivalOrderOutlooks(world);
  }
  for (const m of world.player.merchants) if (m.settlers) trySettle(world, m);
  for (const id of world.passing) observe(world, id);
  updateRivals(world);
  observePresent(world);
  upkeep(world);
  if (world.day % 5 === 0) {
    world.stats.history.push([world.day, Math.round(world.player.silver)]);
    if (world.stats.history.length > 400) world.stats.history.shift();
  }
  popTrack(world);
  checkGoals(world);
}

export function drainEvents(world) {
  const ev = world.events;
  world.events = [];
  return ev;
}

export function dateString(day) {
  const y = Math.floor(day / 360) + 1;
  const m = Math.floor((day % 360) / 30) + 1;
  const d = (day % 30) + 1;
  return `${y}年目 ${m}月${d}日`;
}

export { GOODS };

// posts.js から商人を足すため（最初の交易所を開いたとき）
addMerchantRef.fn = addMerchant;
