// 港の市の予告（29回目の相談。s6 で試作）: ふだんの港は、ある品を少しずつしか買い取らない（倉の空きが1日に少しずつ戻る）。
// 予告された市の数日間だけ、大口の商人が来て、高く買う。目標の数え方は変えない（1袋は1袋。29回目の Opus）
// 固定の便は、ふだんの空きの分しか売れない。読む人は、市に合わせて積荷を持って着く
// 市の枠で売れるのは、よそから運んできた積荷だけ。その港の倉庫から積み直した分は、ふだんの空きに数える（倉庫に貯めて、たまたま市に当たった便で全部売る手を塞ぐ）
// 予定は世界を作るときに、プレイヤーの行動と別の乱数で決める。予告したあとは変えない
import { GOODS } from '../data/goods.js';
import { noticeDay, noticeLeadText } from '../data/heirlooms.js';
import { hashSeed } from './rng.js';
import { emit } from './events.js';
import { BALANCE as B } from '../data/balance.js';
import { findPath, tripDays, seasonOf, winterStart, nextSeasonDay, SEASON_NAMES } from './caravan.js';
import { cityWants } from './market.js';
import { cityTier, dailyDemand, growthPlan } from './city.js';

// シナリオの定義: portMarket: { city, good, first, gap（なければ1回だけ）, lead, days, rate: 空きの戻り（個/日）, max: 空きの上限, price: 市の値の倍率,
//   cap: 2回目からの市で、全船を合わせて買う上限。
//   from: あれば、市の枠で売れるのは、その港から直に来て、市の期間に着いた船だけ（30回目の相談。積んだまま泊めておく手を塞ぐ）,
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
  if (!x || !c) return null;
  const { trial, left } = marketTerms(world, c, sc.good, null, x);
  return trial ? left : null;
}

// その市で売れる見込みがあるか（都市になっているか、最初の試しの市か）
const marketOpenFor = (world, x) => marketTerms(world, world.cities[x.city], x.good, null, x).open;

// 売れない理由（取引の画面に出す。画面だけのテスト5回目の Sol: 市の1日前に着いた船で、理由のないまま0銀と出た）
export function portWhy(world, m, city, good) {
  const sc = world.scenario.portMarket;
  if (!limited(world, city, good) || !(m.cargo[good] > 0)) return '';
  const g = GOODS[good].name;
  const { x, open, eligible, left, room, here, carried } = marketTerms(world, city, good, m);
  if (!x) {
    if (!open) return `${city.name}は、まだ${g}を買い取らない（都市に育ててから）`;
    if (room >= 1) return '';
    const next = knownMarkets(world)[0];
    if (next) return `市は${next.start}日目から（${next.end - 1}日目まで）`;
    return `${city.name}のふだんの買い取りの空きがない（1日に約${sc.rate}個戻る）`;
  }
  if (!open) return `${city.name}は、まだ${g}を買い取らない（都市に育ててから。市でも同じ）`;
  if (!eligible && sc.from) {
    const nm = (id) => world.cities[id]?.name || id;
    if (m.lastFrom !== sc.from) return `市の扱いになるのは、${nm(sc.from)}から直に来た船だけ（この船は${nm(m.lastFrom) || 'ほかの町'}から来た）`;
    return `市は${x.start}日目から（${x.end - 1}日目まで）。${m.arriveDay < x.start ? `この船は${m.arriveDay}日目、市の前に着いた` : '市の間に着いた船が市で売れる'}`;
  }
  if (left === 0) return `市の買い取りは終了（${marketCapacityText(world, x)}）`;
  if (room < 1 && here > 0 && carried === 0) return 'この港の倉庫から積んだ分は、市の買い取り枠を使えない';
  return '';
}

// 出発の画面: 仕入れ先から市の港へ行く便の、着く日と市の扱い（5回目の Sol: 1日早く着いて市の扱いにならず、日付まで進める入口もなかった）
export function marketDepart(world, m, to, days) {
  const sc = world.scenario.portMarket;
  if (!sc?.from || m.city !== sc.from || to !== sc.city) return null;
  const x = knownMarkets(world)[0];
  if (!x) return null;
  const at = world.day + days;
  const { open: buys, left, carried } = marketTerms(world, world.cities[to], sc.good, m, x);
  const late = at >= x.end;
  const open = buys && left > 0 && !late;
  const early = at < x.start;
  const day = early && open ? marketSailDay(world, x, sc, m, world.day + 1) : null;
  const sell = open && !early ? Math.floor(Math.min(left, carried)) : 0;
  const g = GOODS[sc.good].name;
  const text = late ? `⚠ 今出ると、この市には間に合わない（${marketCapacityText(world, x)}）`
    : left === 0 ? `⚠ 市の買い取りは終了（${marketCapacityText(world, x)}）`
    : !open ? `⚠ ${at}日目ごろ着く。市（${x.start}〜${x.end - 1}日目）は開くが、今の${world.cities[sc.city].name}はまだ${g}を買い取らないので、着いても売れない（都市に育ててから）`
    : early ? `⚠ ${at}日目ごろ着く → 市（${x.start}〜${x.end - 1}日目）の前（${marketCapacityText(world, x)}）。市の扱いになるのは市の間に着いた船だけ。${day == null ? '今の船で市の間に着く出航日はない' : `${day}日目（あと${day - world.day}日）に出ると市の間に着く`}`
    : `⚓ ${at}日目ごろ着く → 市（${x.start}〜${x.end - 1}日目）の間。${g}は${marketCapacityText(world, x)}。市の値は約${Math.round(sc.price * 10) / 10}倍で売れる`;
  return { x, at, open, early, late, day, sell, text };
}

// ふだんの空き（最初は上限まで空いている）
export const portRoomLeft = (world) => Math.floor(world.portRoom ?? world.scenario.portMarket?.max ?? 0);

const activeMarket = (world, city, good) =>
  world.markets?.find((x) => x.city === city.id && x.good === good && marketActive(world, x));

// 取引と知らせで、同じ買い取りの決まりを使う。
function marketTerms(world, city, good, m, x = activeMarket(world, city, good)) {
  const sc = world.scenario.portMarket;
  const normal = baseWants(city, good);
  const firstCityLimit = x?.id === 1 ? sc.firstCityCap ?? null : null;
  const trial = x?.id === 1 && !!sc.trial && (firstCityLimit == null ? !normal : cityTier(city) < 3);
  const open = normal || trial;
  const limit = trial ? sc.trial : x?.id > 1 ? sc.cap ?? null : normal ? firstCityLimit : null;
  const left = Math.max(0, (limit ?? Infinity) - Math.floor(x?.sold || 0));
  const eligible = !!(m && x && open && (!sc.from ||
    (m.lastFrom === sc.from && m.city === city.id && m.arriveDay >= x.start && m.arriveDay < x.end)));
  const here = m?.whLoaded?.city === city.id ? m.whLoaded[good] || 0 : 0;
  const carried = Math.max(0, (m?.cargo[good] || 0) - here);
  const normalRoom = normal ? portRoomLeft(world) : 0;
  const marketOnly = eligible && (trial || (limit != null && carried > 0));
  const room = marketOnly ? Math.min(left, carried) + (firstCityLimit ? Math.min(normalRoom, here) : 0)
    : normalRoom + (eligible ? carried : 0);
  return { x, open, trial, limit, left, eligible, here, carried, room, normal, normalRoom, marketOnly, firstCityLimit };
}

const marketLeft = (world, x) => marketTerms(world, world.cities[x.city], x.good, null, x).left;

export function marketCapacityText(world, x) {
  const { open, limit, left, firstCityLimit } = marketTerms(world, world.cities[x.city], x.good, null, x);
  if (!open) return limit == null ? '港が都市になってから' : `都市に戻れば上限${limit}袋`;
  if (limit == null) return '上限なし';
  const town = world.scenario.portMarket.trial;
  const sold = Math.floor(x.sold || 0);
  const cityLeft = firstCityLimit && limit !== firstCityLimit ? `・都市の枠なら残り${Math.max(0, firstCityLimit - sold)}袋` : '';
  return `船を合わせて上限${limit}袋・残り${left}袋${firstCityLimit ? `（町${town}／都市${firstCityLimit}・売った数${sold}袋${cityLeft}）` : ''}`;
}

export function portMarketCapacityText(world, city, good) {
  const x = limited(world, city, good) && (activeMarket(world, city, good) || knownMarkets(world)[0]);
  return x ? marketCapacityText(world, x) : '';
}

// 今の船に効く枠を先に出す。
export function portQuoteLines(world, m, city, good, qty) {
  if (!limited(world, city, good)) return [];
  const sc = world.scenario.portMarket;
  const { x, eligible, carried, here, normal, normalRoom, marketOnly, firstCityLimit, room, left } = marketTerms(world, city, good, m);
  const inMarket = eligible && (marketOnly || carried > 0);
  const usesNormal = (!marketOnly || firstCityLimit) && here > 0 && normal && qty > Math.min(left, carried);
  const current = inMarket
    ? `市の枠 ${marketCapacityText(world, x)}${usesNormal ? `・倉庫から積んだ分はふつうの枠${normalRoom}袋` : ''}`
    : `ふつうの枠 ${normalRoom}袋`;
  const lines = [`今の売りに使う枠　${current}`];
  const afterMarket = marketOnly && qty > room;
  if (afterMarket) lines.push(`${firstCityLimit && here > 0 && normal ? '港の外から運んだ分を' : 'この船が'}ふつうの枠で売れるのは、市が閉じる${x.end}日目から${normal ? '' : '（港が都市になっていれば）'}`);
  const target = Math.min(sc.max, qty);
  if (normal && target > 0 && (afterMarket || (!marketOnly && target > normalRoom))) {
    const days = Math.max(0, Math.ceil((target - (world.portRoom ?? sc.max)) / sc.rate));
    const date = Math.max(world.day + days, marketOnly ? x.end : world.day);
    if (Number.isFinite(date)) lines.push(`ふつうの枠で${target}袋売れる見込みは${date}日目（ほかの売りがない場合）`);
  }
  const next = knownMarkets(world).find((y) => y.start > world.day);
  if (next) lines.push(`次の港の市　${next.start}〜${next.end - 1}日目（${marketCapacityText(world, next)}）`);
  return lines;
}

export function firstMarketUpgradeText(world, city, oldPop) {
  const sc = world.scenario.portMarket;
  const x = world.markets?.[0];
  if (!sc?.trial || sc.city !== city.id || !x || world.day < x.announce || world.day >= x.end) return '';
  const before = marketTerms(world, { ...city, pop: oldPop }, sc.good, null, x);
  const after = marketTerms(world, city, sc.good, null, x);
  if (!before.trial || after.trial || !after.open) return '';
  return `最初の港の市（${x.start}〜${x.end - 1}日目）は「試しの市・${sc.trial}袋」から「${marketCapacityText(world, x)}」に変わった。`;
}

// 今この商人が、この港でその品を売れる数
export function portRoom(world, m, city, good) {
  return limited(world, city, good) ? marketTerms(world, city, good, m).room : Infinity;
}

export function portWants(world, city, good) {
  return limited(world, city, good) ? marketTerms(world, city, good).open : cityWants(city, good);
}

// 売る直前に、市の分とふだんの分を数える。
export function notePortSale(world, m, city, good, n) {
  if (!limited(world, city, good)) return;
  const { x, eligible, carried, here, left } = marketTerms(world, city, good, m);
  const sold = eligible ? Math.min(n, carried, left) : 0;
  const rest = n - sold;
  if (m.whLoaded?.city === city.id && here) m.whLoaded[good] = Math.max(0, here - rest);
  if (sold > 0) {
    x.sold = (x.sold || 0) + sold;
    forecastHit(world, x, m);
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

// 港の市の値で売れる量。
export function portMarketQty(world, m, city, good, n) {
  if (!limited(world, city, good)) return 0;
  const { eligible, carried, left } = marketTerms(world, city, good, m);
  return eligible ? Math.min(n, carried, left) : 0;
}
export const portMarketSale = (world, m, city, good) => portMarketQty(world, m, city, good, 1) > 0;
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
  const days = [0, winterStart(world)].map((start) => {
    const day = Math.floor(d0 / 360) * 360 + start + 1;
    return sailArrival(world, sc, dhow, day) - day;
  });
  if (days.some((v) => !Number.isFinite(v))) return '';
  const next = nextSeasonDay(world);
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
const notYetText = (world, sc, x) => (baseWants(world.cities[sc.city], sc.good) ? '' : `今の${world.cities[sc.city].name}は、まだ${GOODS[sc.good].name}を買い取らない（都市に育ててから）。${marketTerms(world, world.cities[sc.city], sc.good, null, x).trial ? `ただし今回の最初の市だけは「試しの市」で、直に来た船の${GOODS[sc.good].name}を合わせて${sc.trial}袋まで買う。` : ''}`);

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
    you: `${ready ? '' : marketTerms(world, world.cities[sc.city], sc.good, null, x).trial ? `今の${nm(sc.city)}はまだ${g}を買い取らないが、この最初の市だけは試しに合わせて${sc.trial}袋まで買う。` : `⚠ 今の${nm(sc.city)}は、まだ${g}を買い取らない（都市に育ててから）。`}${day != null ? `ダウ船は${day}日目に${nm(sc.from)}を出ると市の間に着く。【船乗り】は早く着く` : ''}`,
  };
}

// 予告・始まり・終わりの知らせと、空きの戻り（毎日）
export function updateMarkets(world) {
  const sc = world.scenario.portMarket;
  if (!sc) return;
  if (!world.markets) planMarkets(world);
  world.portRoom = Math.min(sc.max, (world.portRoom ?? sc.max) + sc.rate);
  const pc = world.cities[sc.city];
  if (pc) { pc.trialWants = null; const x = world.markets?.[0]; if (x && marketActive(world, x) && trialLeft(world) > 0) pc.trialWants = { [sc.good]: true }; }
  const who = shipText(world);
  for (const x of world.markets || []) {
    const c = world.cities[x.city]?.name || x.city;
    const g = GOODS[x.good].name;
    // 売れない市（まだ都市でない港の2回目から）は、時間を止めずに知らせるだけ（5回目の Sol: 見送るしかない市の予告を閉じる作業が続いた）
    if (world.day === x.announce) emit(world, { type: 'portMarket', big: true, city: x.city, market: x.id, minor: !marketOpenFor(world, x), text: `【予告】${noticeLeadText(world, x.start - sc.lead, x.announce)}${x.start - world.day}日後（${x.start}〜${x.end - 1}日目の${sc.days}日間）、${c}に${g}の大口の商人が来る。ふだんの${c}は${g}を少しずつしか買わない（倉の空きは1日に約${sc.rate}個戻る）が、市の間は、${who}${g}を約${Math.round(sc.price * 10) / 10}倍の値で買う（${marketCapacityText(world, x)}。ただし、たくさん売るほど値は下がる。2隻目は1隻目よりずっと安い）。市に合わせて、${g}を積んだ船を着かせよ。${notYetText(world, sc, x)}${supplyText(world)}${sailText(world)}`, card: marketCard(world, x, sc) });
    sailNote(world, x, sc);
    if (world.day === x.start) emit(world, { type: 'portMarketStart', city: x.city, text: `${c}に${g}の大口の商人が来た（${x.end - 1}日目まで）。${marketOpenFor(world, x) ? `${who}${g}は市の値で売れる（${marketCapacityText(world, x)}）` : notYetText(world, sc, x)}` });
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
  if (!sc.from || x.sailNoted || world.day <= x.announce || world.day >= x.end) return;
  const open = marketOpenFor(world, x);
  if (!open && x.sailForecastNoted) return;
  const at = sailArrival(world, sc, dhow);
  if (at < x.start || at >= x.end) return;
  if (open) x.sailNoted = true;
  else {
    const target = B.tierPops[3];
    const plan = growthPlan(world, world.cities[sc.city], target);
    if (!plan || plan.cap < target || !(world.day + plan.daysNow <= at)) return;
    // 都市に戻る見込みは案内だけに使い、売れる市で止まる条件は保つ。
    x.sailForecastNoted = true;
  }
  const sailorAt = sailArrival(world, sc, { ...dhow, talent: 'sailor' });
  const left = x.end - 1 - at;
  const nextWind = nextSeasonDay(world);
  const window = x.end - 1 >= nextWind ? `。${nextWind}日目に風向きが変わるので、出航日が変わるときは日数を確かめよう`
    : left > 0 ? `。あと${left}日のうちに出せば間に合う` : '';
  const nm = (id) => world.cities[id]?.name || id;
  emit(world, { type: 'portMarketSail', big: true, city: sc.from, market: x.id, ...(!open && { minor: true }), text: `⚓ 出航の目安: 今日${nm(sc.from)}を出たダウ船は、${at}日目ごろ${nm(sc.city)}に着く（市は${x.start}〜${x.end - 1}日目）。${open ? '' : `${nm(sc.city)}は今の成長が続けば着くまでに都市に戻る見込み。`}【船乗り】なら${sailorAt}日目ごろ${window}` });
}

// 町の「これから」に出す行
export function marketNotes(world, city) {
  const sc = world.scenario.portMarket;
  if (sc?.from === city.id && knownMarkets(world).length) return [{ kind: 'shift', text: `⚓${world.cities[sc.city].name}の${GOODS[sc.good].name}の市 ${knownMarkets(world).map((x) => `${marketStateText(world, x)}（${marketCapacityText(world, x)}）`).join('、')}。${supplyText(world)}${sailText(world)}` }];
  if (!sc || sc.city !== city.id) return [];
  const g = GOODS[sc.good].name;
  const out = knownMarkets(world).map((x) => ({ kind: marketActive(world, x) ? 'up' : 'shift', text: `⚓${g}の市 ${marketStateText(world, x)}。${shipText(world)}${g}は約${Math.round(sc.price * 10) / 10}倍（${marketCapacityText(world, x)}）` }));
  if (out.length && sc.from) out.push({ kind: 'shift', text: `${notYetText(world, sc, knownMarkets(world)[0])}${supplyText(world)}${sailText(world)}` });
  out.push({ kind: 'shift', text: `${g}のふだんの買い取りの空き ${portRoom(world, null, city, sc.good)}/${sc.max}個（買い取りがある町では1日に約${sc.rate}個戻る）` });
  return out;
}
