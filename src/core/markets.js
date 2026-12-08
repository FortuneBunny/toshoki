// 港の市の予告（29回目の相談。s6 で試作）: ふだんの港は、ある品を少しずつしか買い取らない（倉の空きが1日に少しずつ戻る）。
// 予告された市の数日間だけ、大口の商人が来て、高く買う。目標の数え方は変えない（1袋は1袋。29回目の Opus）
// 固定の便は、ふだんの空きの分しか売れない。読む人は、市に合わせて積荷を持って着く
// 市で上限なしに売れるのは、よそから運んできた積荷だけ。その港の倉庫から積み直した分は、ふだんの空きに数える（倉庫に貯めて、たまたま市に当たった便で全部売る手を塞ぐ）
// 予定は世界を作るときに、プレイヤーの行動と別の乱数で決める。予告したあとは変えない
import { GOODS } from '../data/goods.js';
import { noticeDay, noticeLeadText } from '../data/heirlooms.js';
import { hashSeed } from './rng.js';
import { emit } from './events.js';
import { BALANCE as B } from '../data/balance.js';
import { findPath, tripDays, seasonOf, SEASON_NAMES } from './caravan.js';
import { cityWants } from './market.js';
import { dailyDemand, growthPlan } from './city.js';

// シナリオの定義: portMarket: { city, good, first, gap（なければ1回だけ）, lead, days, rate: 空きの戻り（個/日）, max: 空きの上限, price: 市の値の倍率,
//   from: あれば、市で上限なしに売れるのは、その港から直に来て、市の期間に着いた船だけ（30回目の相談。積んだまま泊めておく手を塞ぐ）,
//   trial: あれば、最初の市だけ、まだその品を買い取らない港でも、直に来た船から合わせて trial 個まで買う（33回目の相談: 最初の市が都市化の前に来て、何もできずに終わった） }
export function planMarkets(world) {
  const sc = world.scenario.portMarket;
  if (!sc) return;
  let s = hashSeed(`market:${world.scenarioId}:${world.seed}`);
  const rnd = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const between = ([lo, hi]) => lo + Math.floor(rnd() * (hi - lo + 1));
  const list = [];
  let start = between(sc.first);
  while (start < (world.scenario.deadline || 600)) {
    list.push({ id: list.length + 1, city: sc.city, good: sc.good, announce: noticeDay(world, start - sc.lead), start, end: start + sc.days });
    if (!sc.gap) break;
    start += sc.days + between(sc.gap);
  }
  world.markets = list;
}

export function knownMarkets(world) {
  return (world.markets || []).filter((x) => world.day >= x.announce && world.day < x.end);
}
export const marketActive = (world, x) => world.day >= x.start && world.day < x.end;
export const marketOn = (world, cityId, good) => (world.markets || []).some((x) => x.city === cityId && x.good === good && marketActive(world, x));
export const marketStateText = (world, x) => (marketActive(world, x) ? `今（あと${x.end - world.day}日、${x.end - 1}日目まで）` : `${x.start - world.day}日後から（${x.start}〜${x.end - 1}日目）`);

const limited = (world, city, good) => {
  const sc = world.scenario.portMarket;
  return sc && sc.city === city.id && sc.good === good;
};
// 試しの市（最初の市の間、まだ買い取らない港が少しだけ買う）。残りの数。試しでなければ null
function baseWants(city, good) {
  const t = city.trialWants;
  city.trialWants = null;
  try { return cityWants(city, good); } finally { city.trialWants = t; }
}
export function trialLeft(world) {
  const sc = world.scenario.portMarket;
  const x = world.markets?.[0];
  const c = sc && world.cities[sc.city];
  if (!sc?.trial || !x || !c || baseWants(c, sc.good)) return null;
  return Math.max(0, sc.trial - Math.floor(x.sold || 0));
}

// その市で売れる見込みがあるか（都市になっているか、最初の試しの市か）
const marketOpenFor = (world, x, sc) => baseWants(world.cities[sc.city], sc.good) || (sc.trial && x.id === 1);

// 売れない理由（取引の画面に出す。画面だけのテスト5回目の Sol: 市の1日前に着いた船で、理由のないまま0銀と出た）
export function portWhy(world, m, city, good) {
  const sc = world.scenario.portMarket;
  if (!limited(world, city, good) || !(m.cargo[good] > 0)) return '';
  const g = GOODS[good].name;
  const x = activeMarket(world, city, good);
  const nm = (id) => world.cities[id]?.name || id;
  if (!x) {
    if (!baseWants(city, good)) return `${city.name}は、まだ${g}を買い取らない（都市に育ててから）`;
    return portRoomLeft(world) < 1 ? `${city.name}のふだんの買い取りの空きがない（1日に約${sc.rate}個戻る）` : '';
  }
  if (!baseWants(city, good) && !(sc.trial && x.id === 1)) return `${city.name}は、まだ${g}を買い取らない（都市に育ててから。市でも同じ）`;
  if (sc.from && m.lastFrom !== sc.from) return `市の扱いになるのは、${nm(sc.from)}から直に来た船だけ（この船は${nm(m.lastFrom) || 'ほかの町'}から来た）`;
  if (sc.from && (m.arriveDay ?? -1) < x.start) return `市の扱いになるのは、市の間（${x.start}〜${x.end - 1}日目）に着いた船だけ（この船は${m.arriveDay}日目、市の前に着いた）`;
  if (marketLimit(world, x) != null && marketLeft(world, x) === 0) return `市の買い取りは終了（${marketCapacityText(world, x)}）`;
  return '';
}

// 出発の画面: 仕入れ先から市の港へ行く便の、着く日と市の扱い（5回目の Sol: 1日早く着いて市の扱いにならず、日付まで進める入口もなかった）
export function marketDepart(world, m, to, days) {
  const sc = world.scenario.portMarket;
  if (!sc?.from || m.city !== sc.from || to !== sc.city) return null;
  const x = knownMarkets(world).find((y) => world.day + days < y.end);
  if (!x) return null;
  const at = world.day + days;
  const open = marketOpenFor(world, x, sc) && marketLeft(world, x) > 0;
  const early = at < x.start;
  const day = early && open ? marketSailDay(world, x, sc, m, world.day + 1) : null;
  const g = GOODS[sc.good].name;
  const text = marketLeft(world, x) === 0 ? `⚠ 市の買い取りは終了（${marketCapacityText(world, x)}）`
    : !open ? `⚠ ${at}日目ごろ着く。市（${x.start}〜${x.end - 1}日目）は開くが、今の${world.cities[sc.city].name}はまだ${g}を買い取らないので、着いても売れない（都市に育ててから）`
    : early ? `⚠ ${at}日目ごろ着く → 市（${x.start}〜${x.end - 1}日目）の前。市の扱いになるのは市の間に着いた船だけ。${day == null ? '今の船で市の間に着く出航日はない' : `${day}日目（あと${day - world.day}日）に出ると市の間に着く`}`
    : `⚓ ${at}日目ごろ着く → 市（${x.start}〜${x.end - 1}日目）の間。${g}は${marketCapacityText(world, x)}。市の値は約${Math.round(sc.price * 10) / 10}倍で売れる`;
  return { x, at, open, early, day, text };
}

// ふだんの空き（最初は上限まで空いている）
export const portRoomLeft = (world) => Math.floor(world.portRoom ?? world.scenario.portMarket?.max ?? 0);

const activeMarket = (world, city, good) =>
  world.markets?.find((x) => x.city === city.id && x.good === good && marketActive(world, x));

function marketLimit(world, x) {
  const sc = world.scenario.portMarket;
  return x.id === 1 ? (trialLeft(world) == null ? null : sc.trial) : sc.cap ?? null;
}

const marketLeft = (world, x) => Math.max(0, (marketLimit(world, x) ?? Infinity) - Math.floor(x.sold || 0));

export function marketCapacityText(world, x) {
  const limit = marketLimit(world, x);
  return limit == null ? '上限なし' : `船を合わせて上限${limit}袋・残り${marketLeft(world, x)}袋`;
}

export function portMarketCapacityText(world, city, good) {
  const x = limited(world, city, good) && (activeMarket(world, city, good) || knownMarkets(world)[0]);
  return x && marketLimit(world, x) != null ? marketCapacityText(world, x) : '';
}

// 市の間に、仕入れ先から直に着いた船が売れる。
function marketShip(world, m, city, good, x = activeMarket(world, city, good)) {
  if (!x) return false;
  const from = world.scenario.portMarket.from;
  return !from || (m.lastFrom === from && m.city === city.id && (m.arriveDay ?? -1) >= x.start);
}

// 今この商人が、この港でその品を売れる数
export function portRoom(world, m, city, good) {
  if (!limited(world, city, good)) return Infinity;
  const trial = city.trialWants?.[good] ? trialLeft(world) : null;
  if (trial != null) return marketShip(world, m, city, good) ? Math.min(trial, Math.max(0, (m.cargo[good] || 0) - (m.whLoaded?.city === city.id ? m.whLoaded[good] || 0 : 0))) : 0;
  const normal = portRoomLeft(world);
  const x = activeMarket(world, city, good);
  if (!marketShip(world, m, city, good, x)) return normal;
  const here = m.whLoaded?.city === city.id ? m.whLoaded[good] || 0 : 0;
  const carried = Math.max(0, (m.cargo[good] || 0) - here);
  if (x.id > 1 && world.scenario.portMarket.cap != null && carried > 0) return Math.min(carried, marketLeft(world, x));
  return carried + normal;
}

// 売る直前（積荷を減らす前）: 市の分を先に使い、残りでふだんの空きを減らす
export function notePortSale(world, m, city, good, n) {
  if (!limited(world, city, good)) return;
  if (city.trialWants?.[good] && trialLeft(world) != null) { const x = world.markets[0]; x.sold = (x.sold || 0) + n; forecastHit(world, x, m); return; }
  let rest = n;
  const x = activeMarket(world, city, good);
  if (marketShip(world, m, city, good, x)) {
    const here = m.whLoaded?.city === city.id ? m.whLoaded[good] || 0 : 0;
    const free = Math.max(0, (m.cargo[good] || 0) - here);
    rest = Math.max(0, n - free);
    if (m.whLoaded?.city === city.id && m.whLoaded[good]) m.whLoaded[good] = Math.max(0, here - rest);
    const sold = Math.min(n, free, marketLeft(world, x));
    x.sold = (x.sold || 0) + sold;
    if (sold > 0) forecastHit(world, x, m);
  }
  world.portRoom = Math.max(0, (world.portRoom ?? world.scenario.portMarket.max) - rest);
}

// 予告を読んで当てた回数（結果の画面。画面だけのテスト6回目の Sol: 市に合わせて売っても「読み的中0回」で、何を数えるのか分からなかった）
function forecastHit(world, x, m) {
  x.hitBy ??= [];
  if (x.hitBy.includes(m.id)) return;
  x.hitBy.push(m.id);
  world.stats.forecastHits = (world.stats.forecastHits || 0) + 1;
}

// 港の市の値で売れるか。
export function portMarketSale(world, m, city, good) {
  if (!limited(world, city, good)) return false;
  const x = activeMarket(world, city, good);
  if (!marketShip(world, m, city, good, x)) return false;
  if (x.id > 1 && world.scenario.portMarket.cap != null) {
    const here = m.whLoaded?.city === city.id ? m.whLoaded[good] || 0 : 0;
    return (m.cargo[good] || 0) > here && marketLeft(world, x) > 0;
  }
  return true;
}
export const marketPrice = (world, m, city, good, atMarket = portMarketSale(world, m, city, good)) =>
  atMarket ? world.scenario.portMarket.price || 1 : 1;

// 市で売れる船の言い方
export function shipText(world) {
  const from = world.scenario.portMarket.from;
  return from ? `${world.cities[from]?.name || from}から直に来て、市の間に着いた船の` : 'よそから運んできた';
}

const dhow = { transport: 'dhow' };

function sailArrival(world, sc, merchant, day = world.day) {
  const today = world.day;
  world.day = day;
  try {
    const route = findPath(world, sc.from, sc.city, merchant.transport);
    return route ? day + tripDays(route, merchant) : Infinity;
  } finally { world.day = today; }
}

function marketSailDay(world, x, sc, merchant, firstDay) {
  for (let day = firstDay; day < x.end; day++) {
    const arrival = sailArrival(world, sc, merchant, day);
    if (arrival >= x.start && arrival < x.end) return day;
  }
  return null;
}

// 季節ごとの航海の日数
function sailText(world) {
  const sc = world.scenario.portMarket;
  if (!sc.from) return '';
  const d0 = world.day;
  const days = [0, 1].map((k) => {
    const day = Math.floor(d0 / 360) * 360 + k * 180 + 1;
    return sailArrival(world, sc, dhow, day) - day;
  });
  if (days.some((v) => !Number.isFinite(v))) return '';
  const next = (Math.floor(d0 / 180) + 1) * 180;
  const nm = (id) => world.cities[id]?.name || id;
  return `ダウ船で${nm(sc.from)}から${nm(sc.city)}まで、出航日の風で${SEASON_NAMES[0]}なら約${days[0]}日、${SEASON_NAMES[1]}なら約${days[1]}日（今は${SEASON_NAMES[seasonOf(world)].replace(/（.*/, '')}、${next}日目から${SEASON_NAMES[1 - seasonOf(world)].replace(/（.*/, '')}）。【船乗り】は早く着く`;
}
// 仕入れ先の量（32回目の相談: 差は1回の市に売れる量で決まるのに、量が予告から読めなかった）
function supplyText(world) {
  const sc = world.scenario.portMarket;
  const c = sc.from && world.cities[sc.from];
  const rate = c?.produces?.[sc.good];
  if (!rate) return '';
  const spare = rate - dailyDemand(c, sc.good, false);
  const cap = Math.max(20, dailyDemand(c, sc.good, false) * B.stockCapDays, rate * 15);
  return `${c.name}の${GOODS[sc.good].name}は、1日に約${Math.round(spare * 10) / 10}袋の余りがたまり、約${Math.round(cap)}袋で頭打ちになる（1隻が1回に積めるのはそこまで。2隻目は在庫が戻るのを待つ。早くから買い集めて、${c.name}の商館の倉庫に貯めておくと多く運べる。倉庫から積んだ分も「直に来た船」に数える）。`;
}
// まだ買い取らない町への一言（31回目の Opus: 町のうちに予告が出て、売れないのに気づかなかった）
const notYetText = (world, sc, x) => (baseWants(world.cities[sc.city], sc.good) ? '' : `今の${world.cities[sc.city].name}は、まだ${GOODS[sc.good].name}を買い取らない（都市に育ててから）。${sc.trial && x?.id === 1 ? `ただし今回の最初の市だけは「試しの市」で、直に来た船の${GOODS[sc.good].name}を合わせて${sc.trial}袋まで買う。` : ''}`);

// 予告の要点のカード（33回目の相談）。参加できる条件と、今足りない準備は隠さない（33回目の Sol）
function marketCard(world, x, sc) {
  const nm = (id) => world.cities[id]?.name || id;
  const g = GOODS[sc.good].name;
  const day = sc.from ? marketSailDay(world, x, sc, dhow, world.day) : null;
  const ready = baseWants(world.cities[sc.city], sc.good);
  return {
    when: `${x.start}〜${x.end - 1}日目（${x.start - world.day}日後から${sc.days}日間）${noticeLeadText(world, x.start - sc.lead, x.announce)}`,
    where: nm(sc.city),
    what: `${sc.from ? `${nm(sc.from)}から直に来た船の` : 'よそから運んだ'}${g}を約${Math.round(sc.price * 10) / 10}倍で買う（${marketCapacityText(world, x)}）`,
    you: `${ready ? '' : sc.trial && x.id === 1 ? `今の${nm(sc.city)}はまだ${g}を買い取らないが、この最初の市だけは試しに合わせて${sc.trial}袋まで買う。` : `⚠ 今の${nm(sc.city)}は、まだ${g}を買い取らない（都市に育ててから）。`}${day != null ? `ダウ船は${day}日目に${nm(sc.from)}を出ると市の間に着く。【船乗り】は早く着く` : ''}`,
  };
}

// 予告・始まり・終わりの知らせと、空きの戻り（毎日）
export function updateMarkets(world) {
  const sc = world.scenario.portMarket;
  if (!sc) return;
  if (!world.markets) planMarkets(world);
  world.portRoom = Math.min(sc.max, (world.portRoom ?? sc.max) + sc.rate);
  const pc = world.cities[sc.city];
  if (pc) { pc.trialWants = null; const x = world.markets?.[0]; if (sc.trial && x && marketActive(world, x) && trialLeft(world) > 0) pc.trialWants = { [sc.good]: true }; }
  const who = shipText(world);
  for (const x of world.markets || []) {
    const c = world.cities[x.city]?.name || x.city;
    const g = GOODS[x.good].name;
    // 売れない市（まだ都市でない港の2回目から）は、時間を止めずに知らせるだけ（5回目の Sol: 見送るしかない市の予告を閉じる作業が続いた）
    if (world.day === x.announce) emit(world, { type: 'portMarket', big: true, city: x.city, market: x.id, minor: !marketOpenFor(world, x, sc), text: `【予告】${noticeLeadText(world, x.start - sc.lead, x.announce)}${x.start - world.day}日後（${x.start}〜${x.end - 1}日目の${sc.days}日間）、${c}に${g}の大口の商人が来る。ふだんの${c}は${g}を少しずつしか買わない（倉の空きは1日に約${sc.rate}個戻る）が、市の間は、${who}${g}を約${Math.round(sc.price * 10) / 10}倍の値で買う（${marketCapacityText(world, x)}。ただし、たくさん売るほど値は下がる。2隻目は1隻目よりずっと安い）。市に合わせて、${g}を積んだ船を着かせよ。${notYetText(world, sc, x)}${supplyText(world)}${sailText(world)}`, card: marketCard(world, x, sc) });
    sailNote(world, x, sc);
    if (world.day === x.start) emit(world, { type: 'portMarketStart', city: x.city, text: `${c}に${g}の大口の商人が来た（${x.end - 1}日目まで）。${who}${g}は市の値で売れる（${marketCapacityText(world, x)}）` });
    readyNote(world, x);
    if (world.day === x.end) emit(world, { type: 'portMarketEnd', city: x.city, text: `${c}の${g}の市が終わった（あなたが市で売ったのは${Math.floor(x.sold || 0)}袋、${marketCapacityText(world, x)}）${endText(world, sc)}` });
  }
}

// 市の間に、手で動かす商人が市で売れる積荷を持って港にいる: 知らせて止める。終わる前の日にもう一度
// （画面だけのテスト6回目の Sol: 止めた定期便の船で市の初日に着いたが、自動では売らず、⏭で市を越えて90袋を持ち帰った）
function readyNote(world, x) {
  if (!marketActive(world, x)) return;
  const city = world.cities[x.city];
  const last = world.day === x.end - 1;
  x.ready ??= {};
  for (const m of world.player.merchants) {
    if (m.travel || m.city !== x.city || (m.order && !m.order.paused) || !(m.cargo[x.good] > 0)) continue;
    const n = Math.min(m.cargo[x.good], portRoom(world, m, city, x.good));
    if (n < 1 || !portMarketSale(world, m, city, x.good)) continue;
    const stage = last ? 2 : 1;
    if ((x.ready[m.id] || 0) >= stage) continue;
    x.ready[m.id] = stage;
    emit(world, { type: 'portMarketReady', big: true, city: x.city, merchant: m.id, text: `⚓ ${m.name}は${city.name}にいて、${GOODS[x.good].name}${Math.floor(n)}袋を市で売れる（${marketCapacityText(world, x)}、${last ? '市は今日まで' : `${x.end - 1}日目まで`}）。手で動かす商人は自動では売らない。交易の画面で売る` });
  }
}

// 市が閉じたとき、まだ買い取らない港なら、都市になる見込みを添える（33回目の Opus: 0個のまま終わる市は学びにならない）
function endText(world, sc) {
  const c = world.cities[sc.city];
  if (!c || baseWants(c, sc.good)) return '';
  const T = B.tierPops[3];
  const p = growthPlan(world, c, T);
  return `。次の市から売るには、${c.name}を都市（人口${T}）に育てる。今は${Math.round(c.pop)}人${p && Number.isFinite(p.daysNow) && world.day + p.daysNow < world.scenario.deadline ? `、今の育ち方なら約${p.daysNow}日で届く` : '。今の育ち方では期限までに届かない'}${p?.picks?.length ? `（${p.picks.map((a) => GOODS[a.good].name).join('・')}を届けると速まる）` : ''}`;
}

// 出航の目安の日: 今日仕入れ先を出ると、ダウ船で市の間に着く最初の日に知らせる（画面だけのテスト4回目の Sol: 市の始まりで止まっても、出航には遅い）
function sailNote(world, x, sc) {
  if (!sc.from || x.sailNoted || world.day <= x.announce || world.day >= x.end || !marketOpenFor(world, x, sc)) return;
  const at = sailArrival(world, sc, dhow);
  if (at < x.start || at >= x.end) return;
  x.sailNoted = true;
  const sailorAt = sailArrival(world, sc, { ...dhow, talent: 'sailor' });
  const left = x.end - 1 - at;
  const nextWind = world.day + 180 - world.day % 180;
  const window = x.end - 1 >= nextWind ? `。${nextWind}日目に風向きが変わるので、出航日が変わるときは日数を確かめよう`
    : left > 0 ? `。あと${left}日のうちに出せば間に合う` : '';
  const nm = (id) => world.cities[id]?.name || id;
  emit(world, { type: 'portMarketSail', big: true, city: sc.from, market: x.id, text: `⚓ 出航の目安: 今日${nm(sc.from)}を出たダウ船は、${at}日目ごろ${nm(sc.city)}に着く（市は${x.start}〜${x.end - 1}日目）。【船乗り】なら${sailorAt}日目ごろ${window}` });
}

// 町の「これから」に出す行
export function marketNotes(world, city) {
  const sc = world.scenario.portMarket;
  if (sc?.from === city.id && knownMarkets(world).length) return [{ kind: 'shift', text: `⚓${world.cities[sc.city].name}の${GOODS[sc.good].name}の市 ${knownMarkets(world).map((x) => `${marketStateText(world, x)}（${marketCapacityText(world, x)}）`).join('、')}。${supplyText(world)}${sailText(world)}` }];
  if (!sc || sc.city !== city.id) return [];
  const g = GOODS[sc.good].name;
  const out = knownMarkets(world).map((x) => ({ kind: marketActive(world, x) ? 'up' : 'shift', text: `⚓${g}の市 ${marketStateText(world, x)}。${shipText(world)}${g}は約${Math.round(sc.price * 10) / 10}倍（${marketCapacityText(world, x)}）` }));
  if (out.length && sc.from) out.push({ kind: 'shift', text: `${notYetText(world, sc, knownMarkets(world)[0])}${supplyText(world)}${sailText(world)}` });
  out.push({ kind: 'shift', text: `${g}の買い取りの空き ${portRoomLeft(world)}/${sc.max}個（1日に約${sc.rate}個戻る）` });
  return out;
}
