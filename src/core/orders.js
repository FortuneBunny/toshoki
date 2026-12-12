import { dailyDemand, rushRipe, igniteNeed, igniteSweetKinds, rushLineOf, rushRipeLine, rushDays, crashDays, igniteWhy } from './city.js';
import { canBuyTransportAt, buyTransport } from './actions.js';
// 到着時の処理と定期便（自動化）
// order = { stops: [{ city, sell: [{ good, min }], buy: [{ good, qty, max }], unload: [good], load: [good] }], next: 0, paused: false }
// 期間予約: order.alts = [{ id, stops, from, until, shift }]。from〜until日目のあいだに町に着いたら（または町を出るとき）臨時の便へ切り替え、過ぎたら元へ戻す（19回目の相談）
import { GOODS, igniteEnabled } from '../data/goods.js';
import { emit } from './events.js';
import { observe } from './knowledge.js';
import { executeTrade, moveWarehouse, sellValue, talentPrice } from './trade.js';
import { quote, cityWants } from './market.js';
import { cargoUsed, cargoCap, startTravel, findPath, edgeDays, foodNeeded, tripDays, remainingTravelDays } from './caravan.js';
import { gangCrossings, safeDepartDay } from './gangs.js';
import { PROVISIONS } from '../data/goods.js';
import { BALANCE as B } from '../data/balance.js';
import { knownShifts, fairRoom, fairEnd, fairActive, altEntry, noteAltMiss } from './shifts.js';
import { portRoom, portWants } from './markets.js';
import { festivalOn, festivalOnDay, knownFestivals, festGluForecast } from './festivals.js';
import { endFestivalHold, recordFestivalArrival, recordFestivalHold, recordFestivalHoldFire } from './festival-metrics.js';

export function orderUnhandledGoods(m, stops) {
  const handled = new Set(stops.flatMap((st) => [...(st.sell || []).map((x) => x.good), ...(st.unload || []), ...(st.buy || []).map((x) => x.good), ...(st.load || []).map((x) => String(x).split('*')[0])]));
  return Object.keys(m.cargo).filter((g) => !handled.has(g) && !PROVISIONS.includes(g));
}

export function arriveAt(world, m) {
  observe(world, m.city);
  recordFestivalArrival(world, world.cities[m.city]);
  world.stats.trips += 1;
  // 予約した輸送手段の買い替え（買える町に着いたら）。止める指示で着いた町でも買い替える（前は止める処理が先で、次の便まで遅れた。27回目の Sol）
  if (m.pendingTransport && canBuyTransportAt(world, world.cities[m.city], m.pendingTransport)) {
    const t = m.pendingTransport;
    const r = buyTransport(world, m.id, t);
    m.pendingTransport = null;
    emit(world, { type: 'transportBought', merchant: m.id, text: r.ok ? `${m.name}が予約どおり輸送手段を買い替えた` : `${m.name}の輸送手段の買い替えは見送った: ${r.error}` });
  }
  if (m.order?.pauseNext && (m.order.pauseNext === true || m.order.pauseNext === m.city)) {
    m.order.pauseNext = false;
    const keepCargo = m.order.pauseWithCargo;
    delete m.order.pauseWithCargo;
    if (!keepCargo) runOrder(world, m, { depart: false, arrived: true });
    m.order.paused = true;
    emit(world, { type: 'arrive', merchant: m.id, city: m.city, text: `${m.name}が${world.cities[m.city].name}に到着し、定期便を止めた（${keepCargo ? '荷を積んだまま' : '売買は済ませた'}）` });
    return;
  }
  if (m.order && !m.order.paused) {
    m.order.runs = (m.order.runs || 0) + 1;
    // 定期便が2つの町の間を走った回数（目標「結ぶ」用）。途中で別の町に寄っても、a と b を行き来すれば1回。
    // 商人ごとに覚えるので、定期便を設定し直しても数は消えない
    world.stats.legs = world.stats.legs || {};
    for (const g of world.scenario.goals || []) {
      if (g.type !== 'link') continue;
      // a が 'post' なら、自分の交易所のどれでも（交易所ごとに数える）
      const here = world.cities[m.city];
      const pairs = g.a !== 'post' ? [[g.a, g.b]]
        : m.city === g.b ? Object.keys(m.linkSeen || {}).map((k) => k.split('|')).filter((ids) => ids.includes(g.b)).map((ids) => [ids.find((x) => x !== g.b), g.b])
          : here?.founded && !here.rivalPost ? [[m.city, g.b]] : [];
      for (const [a, b] of pairs) {
        if (m.city !== a && m.city !== b) continue;
        const k = [a, b].sort().join('|');
        m.linkSeen = m.linkSeen || {};
        const other = m.city === a ? b : a;
        // 荷を積んで着いた片道だけを数える（空荷の便を空き地の交易所と往復させて、16日で3往復を済ませられた。18回目の Sol）
        if (m.linkSeen[k] === other && Object.values(m.cargo).some((n) => n >= 1)) world.stats.legs[k] = (world.stats.legs[k] || 0) + 1;
        m.linkSeen[k] = m.city;
      }
    }
    emit(world, { type: 'orderArrive', merchant: m.id, city: m.city, quiet: true, text: `${m.name}（定期便）が${world.cities[m.city].name}に着いた` });
    runOrder(world, m, { arrived: true });
    return;
  }
  emit(world, { type: 'arrive', merchant: m.id, city: m.city, text: `${m.name}が${world.cities[m.city].name}に到着した` });
}

export const firePassCity = (world, city) => world.scenarioId === 's5' && city === world.scenario.festivals?.city;

const FIRE_PASS_DAYS = 10;
function firePassFestival(world, city, day, window = FIRE_PASS_DAYS) {
  if (!firePassCity(world, city) || day >= 365 || festivalOnDay(world, city, day)) return;
  return knownFestivals(world).find((x) => x.city === city && x.start > day && x.start - day <= window);
}

function glucoseAfter(city, days) {
  const target = city.glucoseTarget ?? city.glucose;
  return target + (city.glucose - target) * Math.pow(1 - B.glucoseFollow, days);
}

function ripeThrough(world, city, days) {
  return glucoseAfter(city, days) >= rushLineOf(world) - B.rushRipeGap - B.rushRipeKeep;
}

function cycleDays(world, m, stops, start, nextVisit = false) {
  let days = 0;
  for (let i = 0; i < stops.length; i++) {
    const from = stops[(start + i) % stops.length].city;
    const to = stops[(start + i + 1) % stops.length].city;
    const route = findPath(world, from, to, m.transport);
    if (!route) return Infinity;
    days += tripDays(route, m);
    if (nextVisit && to === stops[start].city) break;
  }
  return days;
}

const FIRE_PASS_HOLD_DAYS = 6;
function firePassHold(world, m, stops, index, day) {
  const city = stops[index].city;
  if (!firePassCity(world, city) || festivalOnDay(world, city, day)) return;
  const fest = knownFestivals(world).find((x) => x.city === city && x.start > day && x.start - day <= FIRE_PASS_HOLD_DAYS);
  if (!fest) return;
  const next = day + cycleDays(world, m, stops, index, true);
  if (next >= fest.end) return { start: fest.start, next: Number.isFinite(next) ? next : null, day, city: fest.city };
}

function firePassHoldText(hold, today = hold.day) {
  const delay = hold.start - hold.day;
  const days = hold.start - Math.max(hold.day, today);
  const next = hold.next == null ? '次の寄港日は見込めない' : `次は${hold.next}日目で会期の後`;
  return `通常${hold.day}日目着、待ったあとの火入れは開幕の${hold.start}日目以降（熟して甘味がそろえば）。${next}。開幕まで${days}日待つ（後の停泊地は${delay}日遅れる）。着く日の見込みは積み待ちを含まない`;
}

export function firstOrderStop(world, m, stops) {
  const here = m.travel?.to || m.city;
  const local = stops.findIndex((s) => s.city === here);
  if (local >= 0) return local;
  const sale = stops.findIndex((s) => s.sell?.some((x) => m.cargo[x.good] > 0));
  if (sale >= 0) return sale;
  let index = 0;
  let best = Infinity;
  stops.forEach((s, i) => {
    const route = findPath(world, here, s.city, m.transport);
    if (route && route.days < best) { best = route.days; index = i; }
  });
  return index;
}

export function noteFirePassOrder(world, m, stops, options) {
  const start = stops.findIndex((s) => firePassCity(world, s.city) && (s.firePass || fireGoods(s, world.cities[s.city]).length));
  if (start < 0) return;
  const days = cycleDays(world, m, stops, start);
  const length = world.scenario.festivals.days;
  const longer = Number.isFinite(days) && days > length;
  const fest = knownFestivals(world).find((x) => x.city === stops[start].city);
  const single = stops.filter((s) => s.city === stops[start].city && fireGoods(s, world.cities[s.city]).length).length === 1;
  const visits = fest ? fireOrderOutlook(world, m, stops, options) : single ? '会期中に寄れるのは0〜1回（いつ着くかは大祭の予告後に分かる）' : '会期中の寄港回数は大祭の予告後に分かる';
  const text = longer ? `この便が祭都へ戻るまで約${days}日。大祭の会期（${length}日）より${days - length}日長い。${visits}。` : visits;
  emit(world, { type: 'orderStartNote', merchant: m.id, text });
  return text;
}

export function fireOrderOutlook(world, m, stops = m.order?.stops || [], { fromDay = world.day } = {}) {
  const o = m.order;
  const city = world.scenario.festivals?.city;
  if (!city || !stops.some((s) => s.city === city && fireGoods(s, world.cities[city]).length)) return '';
  const loop = cycleDays(world, m, stops, 0);
  const fest = knownFestivals(world).find((x) => x.city === city);
  const visits = new Set();
  let day = Math.max(fromDay, world.day + (m.travel ? remainingTravelDays(m) : 0));
  let from = m.travel?.to || m.city;
  const current = o?.stops === stops;
  const activeHold = current && o.passHolding?.start > world.day ? o.passHolding : null;
  let hold = activeHold;
  const festivalRoute = world.scenarioId === 's5';
  const first = current ? o.next || 0 : festivalRoute ? firstOrderStop(world, m, stops) : 0;
  // 開幕直前の寄港が何周も先でも、待った日数を後続の停泊地へ引き継ぐ。
  const legs = festivalRoute && Number.isFinite(loop) && loop > 0 && fest
    ? stops.length * (1 + Math.ceil(Math.max(0, fest.end - day) / loop)) : stops.length;
  for (let i = 0; fest && i < legs && day < fest.end; i++) {
    const index = (first + i) % stops.length;
    const stop = stops[index];
    const arriving = i > 0 || from !== stop.city || !!m.travel;
    if (from !== stop.city) {
      const route = findPath(world, from, stop.city, m.transport);
      if (!route) break;
      day += tripDays(route, m);
    }
    from = stop.city;
    if (from !== city || !fireGoods(stop, world.cities[city]).length) continue;
    if (stop.firePass) {
      const wait = i === 0 && activeHold ? activeHold : arriving && firePassHold(world, m, stops, index, day);
      if (wait) { hold ??= wait; day = wait.start; }
    }
    for (let at = day; at < fest.end; at += !festivalRoute && loop > 0 ? loop : Infinity) if (at >= fest.start) visits.add(at);
  }
  const when = !fest ? '大祭の予告待ち' : visits.size ? [...visits].sort((a, b) => a - b).map((d) => `${d}日目ごろ`).join('・') : 'なし';
  const count = fest ? `（${visits.size}回、${fest.start}〜${fest.end - 1}日目、積み待ちなどを除く${o?.paused ? '。再開した場合' : ''}）` : '';
  return `火入れの便 一巡${Number.isFinite(loop) ? `約${loop}日` : 'できない'}・会期中の寄港見込み ${when}${count}${hold ? `。${firePassHoldText(hold, world.day)}` : ''}`;
}

export function rushSupplyText(world, city) {
  if (!igniteEnabled(world) || !rushRipe(world, city)) return '';
  const first = world.day + 1;
  const last = world.day + rushDays(world);
  const arrivals = [];
  for (const m of world.player.merchants) {
    const stops = m.order && !m.order.paused ? m.order.stops : [];
    let day = world.day + (m.travel ? remainingTravelDays(m) : 0);
    let from = m.travel?.to || m.city;
    const sweet = (g) => GOODS[g]?.kind === 'sweet';
    if (m.travel && from === city.id && day >= first && day <= last &&
        Object.keys(m.cargo).some(sweet) && (!stops.length || !stops.some((s) => s.city === city.id && s.sell?.some((x) => sweet(x.good))))) {
      arrivals.push(`${m.name}（${day}日目ごろ）`);
    }
    const loop = stops.length ? cycleDays(world, m, stops, 0) : 0;
    if (!loop || !Number.isFinite(loop)) continue;
    for (let i = 0; i < stops.length * (1 + Math.ceil(rushDays(world) / loop)) && day <= last; i++) {
      const index = ((m.order.next || 0) + i) % stops.length;
      const stop = stops[index];
      const path = findPath(world, from, stop.city, m.transport);
      if (!path) break;
      day += tripDays(path, m);
      from = stop.city;
      if (from !== city.id || !stop.sell?.some((x) => sweet(x.good))) continue;
      const hold = stop.firePass && firePassHold(world, m, stops, index, day);
      if (hold) day = hold.start;
      if (day >= first && day <= last) arrivals.push(`${m.name}（${day}日目ごろ）`);
    }
  }
  return `。${city.ignite == null ? '今火を入れると、' : ''}ラッシュは${first}〜${last}日目。期間中に${city.name}へ着く甘味の便の見込み：${arrivals.join('、') || 'なし'}`;
}

export function warnFirePass(world, m) {
  const o = m.order;
  const t = m.travel;
  if (!t || !o || o.paused || !firePassCity(world, t.to)) return;
  if (o.pauseWithCargo && (o.pauseNext === true || o.pauseNext === t.to)) return;
  const stop = o.stops[o.next];
  if (stop?.city !== t.to) return;
  if (stop.firePass ? t.firePassWindowWarned : t.firePassWarned) return;
  const city = world.cities[t.to];
  const day = world.day + remainingTravelDays(m);
  const fest = firePassFestival(world, city.id, day, rushDays(world) + B.crashDays);
  if (!fest) return;
  const days = fest.start - day;
  if (stop.firePass && days <= FIRE_PASS_DAYS) return;
  // 到着日に熟すと、その日の警告より先に火が入る。道中も今日の食卓で着く日の糖度を見込む
  const ripe = rushRipe(world, city);
  if (!ripe && !stop.firePass) return;
  const forecast = ripe ? city : { ...city, glucose: glucoseAfter(city, day - world.day), igniteBuf: null };
  if (!ripe && !rushRipe(world, forecast, day)) return;
  if (days <= B.fireWaitDays && ripeThrough(world, city, fest.start - world.day)) return;
  const goods = fireGoods(stop, city).filter((g) => m.cargo[g] >= 1);
  const charge = Object.fromEntries(goods.map((g) => [g, Math.floor(m.cargo[g])]));
  for (const g of fireCompanions(world, m, city, city.stock, charge)) charge[g] = 1;
  if (!goods.length || igniteWhy(world, forecast, charge, m)) return;
  if (stop.firePass) {
    t.firePassWindowWarned = true;
    const edit = o.altOn ? 'order alt で臨時の便を組み直す' : `order edit ${o.next + 1} で祭都の停泊地を書き直す`;
    emit(world, { type: 'orderFireWarn', merchant: m.id, city: city.id, big: true, minor: true,
      text: `${ripe ? '' : '今日の食卓が続くと、着く日までに祭都が熟し、'}${m.name}の便は会期の外で火が入る見込み。大祭は${fest.start}日目から。見送りが効くのは開幕${FIRE_PASS_DAYS}日前から。この便は${day}日目着で効かない。荷を積んだまま停泊して出発日をずらす（CLI: order pause ${city.id} --hold -m ${m.id}）か、定期便の設定でその停泊地の火入れを一時外す（CLI: ${edit}）。` });
    return;
  }
  t.firePassWarned = true;
  const cli = o.altOn ? 'order alt で臨時の便を組み直し' : `order edit ${o.next + 1} で祭都の停泊地を書き直し`;
  const tab = o.altOn ? 'の「臨時の便」' : '';
  const next = day + cycleDays(world, m, o.stops, o.next, true);
  const hold = `停泊地で荷を積んだまま止めて出発日をずらす（CLI: order pause ${city.id} --hold -m ${m.id}）か、会期中に手で「🔥火を入れて売る」（CLI: trade sell 品 数 --fire）。`;
  const wait = firePassHold(world, m, o.stops, o.next, day);
  const how = wait
    ? `fire:品@pass にすれば開幕まで待つ。${firePassHoldText(wait)}。画面では「定期便」${tab}で祭都の「大祭前は見送る」を選ぶ。CLIでは ${cli}（-m ${m.id}）。`
    : next >= fest.end
    ? `${Number.isFinite(next) ? `見送ると次の寄港は${next}日目ごろで、今回の大祭に間に合わない` : '見送ると会期中の寄港は見込めない'}。${hold}`
    : days > FIRE_PASS_DAYS || next < fest.start
      ? `${days > FIRE_PASS_DAYS ? `大祭前の見送りが効くのは開幕${FIRE_PASS_DAYS}日前から。` : `次の寄港も${next}日目ごろで、開幕より早い。`}${hold}`
      : `見送ると次の寄港は${next}日目ごろで、会期中に間に合う見込み。画面では「定期便」${tab}で祭都の「大祭前は見送る」を選ぶ。CLIでは ${cli}、fire:品 を fire:品@pass に変える（-m ${m.id}）。`;
  emit(world, { type: 'orderFireWarn', merchant: m.id, city: city.id, big: true, text: `${m.name}の便は${day}日目に会期の外で火が入る見込み。大祭は${fest.start}日目から。${how}` });
}

const fireGoods = (stop, city) => [...new Set((stop.sell || [])
  .filter((s) => s.fire && GOODS[s.good].kind === 'sweet' && cityWants(city, s.good)).map((s) => s.good))];

function fireCompanions(world, m, city, stock, charge) {
  const kinds = igniteSweetKinds(world, stock, charge);
  const missing = Math.max(0, (B.rushIgniteKinds ?? 2) - kinds.length);
  return world.scenario.goods.filter((g) => GOODS[g].kind === 'sweet' && m.cargo[g] >= 1 && !kinds.includes(g) && cityWants(city, g)).slice(0, missing);
}

function fireShortage(world, m, city, goods, charge) {
  const already = city.igniteBuf?.day === world.day ? city.igniteBuf.q : {};
  const quantities = goods.map((g) => ({ g, lack: igniteNeed(city, g, m) - (charge[g] || 0) - (already[g] || 0) }))
    .filter(({ lack }) => lack > 0)
    .map(({ g, lack }) => `${GOODS[g].name}あと${lack}個`);
  const kinds = igniteSweetKinds(world, city.stock, charge);
  const missing = (B.rushIgniteKinds ?? 2) - kinds.length;
  const choices = world.scenario.goods.filter((g) => GOODS[g].kind === 'sweet' && !kinds.includes(g) && cityWants(city, g));
  const needs = [
    quantities.length === goods.length && `火入れ用に${quantities.join('か')}`,
    missing > 0 && `甘味の種類をそろえるため${choices.map((g) => GOODS[g].name).join('・')}から${missing}種類を各1個`,
  ].filter(Boolean);
  return needs.length ? needs.join('、') : '';
}

function purchaseSummary(world, order, goods) {
  return goods.map((good) => {
    const purchase = order.firePurchases?.[good];
    if (!purchase) return `${GOODS[good].name}の仕入れ記録なし`;
    const { city, day, qty, limits } = purchase;
    return `${world.cities[city].name}（${day}日目）で${GOODS[good].name}を${qty}個購入${limits.length ? `（${limits.join('・')}）` : ''}`;
  }).join('、');
}

// 定期便の火入れ（35回目の相談: 熟した日と便の着く日が噛み合わず、流すだけの便では火が入らなかった）
// 返り値: keep = 売らずに残す数（火入れの分）、wait = 熟すのを待つか
function fireAtStop(world, m, city, stop, visit, passHold) {
  const out = { keep: {}, wait: false };
  if (!B.rushIgnite) return out;
  const planned = fireGoods(stop, city);
  const goods = planned.filter((g) => m.cargo[g] >= 1);
  for (const g of goods) out.keep[g] = igniteNeed(city, g, m);
  const pass = stop.firePass && firePassFestival(world, city.id, world.day);
  const during = planned.length && firePassCity(world, city.id) && festivalOn(world, city.id);
  if (!goods.length && !(pass || during || visit)) return out;
  const ready = city.ignite == null && !(city.rush > 0 || city.crash > 0);
  const charge = Object.fromEntries(goods.map((g) => [g, Math.floor(m.cargo[g])]));
  const companions = (stock) => fireCompanions(world, m, city, stock, charge);
  // 待つ間に町の在庫が切れてもよいよう、足りない種類を1個ずつ残す。
  const keepCompanions = () => { for (const g of companions({})) out.keep[g] = 1; };
  if (passHold) {
    for (const g of goods) out.keep[g] = m.cargo[g];
    keepCompanions();
    out.pass = { end: passHold.start };
    return out;
  }
  const goal = world.scenario.goals?.find((g) => g.type === 'rushes' && g.city === city.id && g.during === 'festival');
  const ripe = ready && rushRipe(world, city);
  if (visit || (ready && during && (ripe || !m.order.holding))) {
    const sold = { ...charge };
    for (const g of companions(city.stock)) sold[g] = 1;
    recordFestivalArrival(world, city);
    const shortage = fireShortage(world, m, city, planned, sold);
    if (visit) visit.result = shortage ? `火入れの分が不足（${shortage}）` : `火入れの分は足りた${ripe ? '' : ready ? 'が、寄港時は熟す前' : 'が、その日は火入れできる状態ではなかった'}`;
    if (shortage && ready && during && (ripe || !m.order.holding)) emit(world, { type: 'orderFireShortage', merchant: m.id, city: city.id, text: `${m.name}の便は${city.name}の大祭で甘味が足りない。${shortage}補う。直近の仕入れ：${purchaseSummary(world, m.order, planned)}。` });
  }
  if (!pass && !ready) return out;
  if (goods.length && ripe && goal && !(goal.anyAfter && world.day >= goal.anyAfter) && !festivalOn(world, city.id)) {
    const next = knownFestivals(world).find((x) => x.city === city.id && x.start > world.day);
    const days = next ? next.start - world.day : Infinity;
    if (days <= B.fireWaitDays) {
      // 今の食卓が続くとき、開幕まで熟したままか。
      if (ripeThrough(world, city, days)) {
        // 待つ間に火入れに要る数が増えることがある。
        for (const g of goods) out.keep[g] = m.cargo[g];
        keepCompanions();
        out.waitFestival = true;
        return out;
      }
    }
  }
  if (pass) {
    for (const g of planned) out.keep[g] = igniteNeed(city, g, m);
    keepCompanions();
    out.pass = pass;
    out.passedWhileRipe = ripe && goods.length > 0;
    return out;
  }
  if (!goods.length) return out;
  const names = goods.map((g) => GOODS[g].name).join('・');
  if (ripe) {
    const lines = [...goods.map((g) => ({ good: g, qty: -charge[g] })), ...companions(city.stock).map((g) => ({ good: g, qty: -1 }))];
    const sale = executeTrade(world, m, lines, { auto: true, ignite: true });
    if (sale.ok) {
      out.keep = {};
      out.ignited = city.ignite === world.day;
      if (visit) visit.result = '火入れの分は足りた（火入れ済み）';
    } else {
      if (visit && !visit.result.startsWith('火入れの分が不足')) visit.result = `火入れできなかった（${sale.errors.join('、')}）`;
      for (const g of goods) out.keep[g] = m.cargo[g];
      keepCompanions();
      emit(world, { type: 'orderFireSkip', merchant: m.id, city: city.id, text: `${m.name}（定期便）: ${city.name}で${names}を残した。${sale.errors.join('、')}` });
    }
    return out;
  }
  // 熟す手前（糖度が熟す目安の10手前から）なら待つ
  out.wait = city.glucose >= rushRipeLine(world, city) - 10;
  if (out.wait) keepCompanions();
  return out;
}

export function runOrder(world, m, { depart = true, arrived = false } = {}) {
  const o = m.order;
  const festivalRoute = world.scenarioId === 's5';
  const opening = o.passHolding?.start === world.day && o.passHolding.city === m.city;
  if (o.passHolding && (m.city !== o.passHolding.city || !o.stops[o.next]?.firePass || world.day >= o.passHolding.start)) {
    if (world.day === o.passHolding.start) { o.holding = false; o.fireSince = null; }
    if (!opening) endFestivalHold(world, o);
    delete o.passHolding;
  }
  if (!o.passHolding && !opening) switchAlt(world, m, { arrive: true });
  const stop = o.stops[o.next];
  const city = world.cities[m.city];
  const notes = [];
  if (o.firePassCargo && (world.day >= 365 || world.day >= o.firePassCargo.end)) delete o.firePassCargo;
  if (world.day >= o.trialFireCargo?.end && o.fireSince == null) delete o.trialFireCargo;
  if (stop && stop.city === m.city) {
    const newHold = depart && arrived && stop.firePass && fireGoods(stop, city).length && firePassHold(world, m, o.stops, o.next, world.day);
    if (newHold) {
      o.passHolding = newHold;
      recordFestivalHold(world, o, newHold);
      emit(world, { type: 'orderFirePassHold', merchant: m.id, city: city.id, text: `${m.name}の便。${firePassHoldText(newHold)}。${festGluForecast(world, city, newHold)}` });
    }
    const fest = (arrived || stop.firePass || o.fireSince != null) && festivalRoute
      && knownFestivals(world).find((x) => x.city === city.id && world.day >= x.start);
    const planned = fest ? fireGoods(stop, city) : [];
    const visit = (arrived || opening) && planned.length ? { day: world.day, name: m.name } : null;
    const keep = {};
    const protectedGoods = o.passHolding ? fireGoods(stop, city) : planned;
    const protectWhileWaiting = festivalRoute && planned.length
      && (opening || o.fireSince != null || (!rushRipe(world, city) && city.glucose >= rushRipeLine(world, city) - 10));
    if (protectedGoods.length && (stop.firePass || protectWhileWaiting) && firePassCity(world, city.id)) {
      for (const g of protectedGoods) keep[g] = o.passHolding ? m.cargo[g] || 0 : igniteNeed(city, g, m);
      const charge = Object.fromEntries(protectedGoods.map((g) => [g, m.cargo[g] || 0]));
      for (const g of fireCompanions(world, m, city, o.passHolding || protectWhileWaiting ? {} : city.stock, charge)) keep[g] = 1;
    }
    for (const good of stop.unload || []) {
      const qty = (m.cargo[good] || 0) - Math.max(keep[good] || 0, o.firePassCargo?.keep[good] || 0, o.trialFireCargo?.keep[good] || 0);
      if (qty > 0) moveWarehouse(world, m, good, -qty);
    }
    for (const item of stop.load || []) {
      // load:品*上限 で、積む数に上限をつけられる（仕入れの分の荷台を空けておく）
      const [good, cap] = String(item).split('*');
      const wh = world.player.warehouses[m.city];
      const have = Math.floor(wh?.stock[good] || 0);
      const room = Math.floor((cargoCap(m) - cargoUsed(m)) / GOODS[good].weight);
      const limit = cap ? Math.max(0, Number(cap) - (m.cargo[good] || 0)) : Infinity;
      const n = Math.min(have, room, limit);
      if (n > 0) moveWarehouse(world, m, good, n);
    }
    // 隊商市を待つ日は火入れをせず、いつも通り扱わない荷を売る。
    const openFair = (good) => fairRoom(world, city, good) >= 1 && knownShifts(world).some((x) => x.fair === city.id && x.good === good && fairActive(world, x));
    const early = knownShifts(world).find((x) => x.fair === city.id && world.day < x.start && x.start - world.day <= 12 && (stop.sell || []).some((v) => v.good === x.good && (m.cargo[x.good] || 0) >= 1));
    const waitFair = early && !(stop.sell || []).some((s) => (m.cargo[s.good] || 0) > (s.keep || 0) && openFair(s.good));
    const fire = waitFair && !o.passHolding ? { keep: {} } : fireAtStop(world, m, city, stop, visit, o.passHolding);
    if (fire.ignited && festivalRoute) recordFestivalHoldFire(world, o);
    if (visit) (fest.fireVisits ??= []).push(visit);
    if (fire.pass) {
      o.firePassCargo = { end: fire.pass.end, keep: fire.keep };
      if (fire.passedWhileRipe && o.firePassNoted !== fire.pass.start) {
        o.firePassNoted = fire.pass.start;
        const days = cycleDays(world, m, o.stops, o.next, true);
        const next = Number.isFinite(days) ? `次の寄港は${world.day + days}日目ごろ` : '次の寄港日は見込めない';
        emit(world, { type: 'orderFirePass', merchant: m.id, city: city.id, text: `${m.name}の便は大祭（${fire.pass.start}日目から）まで火入れを見送る。${next}` });
      }
    } else if (stop.firePass && firePassCity(world, city.id) && !fire.waitFestival) {
      delete o.firePassCargo;
    }
    const festival = planned.length && festivalOn(world, city.id) && fest;
    const keepFireCargo = festival
      && (opening || fire.wait || o.fireSince != null || o.trialFireCargo?.city === city.id);
    if (fire.ignited && o.trialFireCargo?.city === city.id) {
      delete o.trialFireCargo;
    } else if (keepFireCargo && !fire.ignited) {
      const charge = Object.fromEntries(planned.map((g) => [g, m.cargo[g] || 0]));
      const reserved = Object.fromEntries(planned.map((g) => [g, Math.min(charge[g], igniteNeed(city, g, m))]));
      for (const g of fireCompanions(world, m, city, {}, charge)) reserved[g] = 1;
      o.trialFireCargo = { city: city.id, end: festival.end, keep: reserved };
    }
    const fireKeep = (g) => Math.max(fire.keep[g] || 0, o.firePassCargo?.keep[g] || 0, o.trialFireCargo?.keep[g] || 0);
    // どの停泊地でも扱わない積荷は、火入れの分と砂漠の食料を残して売る。
    for (const good of orderUnhandledGoods(m, o.stops)) {
      if (!portWants(world, city, good)) continue;
      const qty = m.cargo[good] - fireKeep(good);
      if (qty <= 0) continue;
      executeTrade(world, m, [{ good, qty: -qty }], { auto: true });
      notes.push(`便で扱わない${GOODS[good].name}を売り払った`);
    }
    if (waitFair) {
      if (!o.holding) emit(world, { type: 'orderNote', merchant: m.id, city: m.city, text: `${m.name}（定期便）: ${city.name}の隊商市が立つ${early.start}日目まで待つ` });
      o.holding = true;
      return;
    }
    // 売り: 最低価格を下回るなら売らずに持ち越す（赤字売りを防ぐ）
    for (const s of stop.sell || []) {
      const have = (m.cargo[s.good] || 0) - (s.keep || 0) - fireKeep(s.good);
      if (have <= 0 || !portWants(world, city, s.good)) continue;
      // 隊商市への臨時の便を予約していて、まだ切り替わっていないなら、その品は市のために残す
      // （予約してから切り替わるまでの間に、いつもの売り場で売り切って、空荷で市に着いた。32回目の Sol）
      const saved = (o.alts || []).find((a) => a.shift && a.id !== o.altOn && a.from <= world.day && a.until > world.day && (world.shifts || []).some((x) => x.id === a.shift && x.good === s.good && x.fair !== city.id && world.day < fairEnd(x)));
      if (saved && !openFair(s.good)) { notes.push(`${GOODS[s.good].name}は予約した隊商市のために売らずに残す（${saved.from}日目から臨時の便）`); continue; }
      // 最低売値を自分で決めたときは、その値で売る。
      // ただし、仕入れ値の縛りで60日売れないままなら、最低売値だけで売る（積荷が埋まって便が止まらないように）
      o.hold = o.hold || {};
      const held = o.hold[s.good] !== undefined && world.day - o.hold[s.good] >= B.orderHoldDays;
      const floor = held || s.explicitMin ? (s.min || 0) : Math.max(s.min || 0, m.cost[s.good] || 0);
      let n = Math.floor(Math.min(have, fairRoom(world, city, s.good), portRoom(world, m, city, s.good)));
      if (n <= 0) continue;
      while (n > 0 && sellValue(world, m, city, s.good, n) / n < floor) n = Math.floor(n * 0.7);
      if (n <= 0) {
        if (floor > (s.min || 0) && o.hold[s.good] === undefined) o.hold[s.good] = world.day;
        notes.push(`${GOODS[s.good].name}は売値 ${sellValue(world, m, city, s.good, 1).toFixed(2)} が${floor > (s.min || 0) ? `仕入れ値 ${floor.toFixed(2)}` : `最低売値 ${s.min}`} を下回るので売らずに持ち越し`);
        // 同じ町で2回続けて持ち越したら、町の買う量を添えて知らせる（細い町で最低売値を高くして売れず、その間に工房の仕入れで銀が尽きた。24回目の Opus）
        const k = `${city.id}:${s.good}`;
        o.carried = o.carried || {};
        o.carried[k] = (o.carried[k] || 0) + 1;
        if (o.carried[k] === 2) emit(world, { type: 'orderNote', merchant: m.id, city: m.city, bad: true, text: `${m.name}（定期便）: ${city.name}は${GOODS[s.good].name}を1日に約${dailyDemand(city, s.good, false).toFixed(1)}個しか買わない。2回続けて売れずに持ち越した。最低売値を下げるか、もっと多く買う町を売り先にする（売れないあいだも、工房の仕入れで銀は減る）` });
        continue;
      }
      if (o.carried) delete o.carried[`${city.id}:${s.good}`];
      executeTrade(world, m, [{ good: s.good, qty: -n }], { auto: true });
      if (!m.cargo[s.good]) delete o.hold[s.good];
    }
    // 次の区間で砂漠を渡るなら、食料の分の積載と銀を空けておく（品物で積荷が埋まって飢えないように）
    const nextCity = o.stops[(o.next + 1) % o.stops.length].city;
    const food = PROVISIONS.includes(stop.buy?.[0]?.good) ? 0 : foodNeed(world, m, nextCity);
    // 買い: 上限価格を超えない範囲で、指定数まで。
    // 残す銀を割るので何も買えず、空荷で出ることになるなら、残す銀も使って買う（35回目の Opus: 序盤に銀が残す額を割ると、空荷の便で収入が止まり、借金が続いた）
    const cargoGoods = () => Object.keys(m.cargo).some((g) => !PROVISIONS.includes(g) && m.cargo[g] >= 1);
    let poor = false;
    const priceBlocked = new Map();
    const mark0 = notes.length;
    for (const pass of [0, 1]) {
      if (pass === 1 && (!poor || cargoGoods())) break;
      const noteMark = notes.length;
      for (const b of stop.buy || []) {
        const reserve = PROVISIONS.includes(b.good) ? 0 : food;
        const room = Math.floor((cargoCap(m) - cargoUsed(m) - reserve) / GOODS[b.good].weight);
        const want = Math.max(0, b.qty - (m.cargo[b.good] || 0));
        // 食べ物は、その町が2日に食べる分を残して買う（定期便の買い占めで町が飢えないように）
        const keepForTown = GOODS[b.good].kind === 'food' ? Math.ceil(dailyDemand(city, b.good, false) * 2) : 0;
        const available = Math.max(0, Math.floor((city.stock[b.good] || 0) - keepForTown));
        let n = Math.min(room, want, available);
        // 手元に残す銀（定期便ごと。最初は50）。砂漠の食料だけは残す銀を割っても買う
        const budget = world.player.silver - (PROVISIONS.includes(b.good) || pass === 1 ? 0 : (o.reserve ?? 0));
        const price = talentPrice(m, b.good, true);
        if (world.scenarioId === 's5' && GOODS[b.good].kind === 'sweet' && want > 0) {
          const limits = [];
          if (available < want) limits.push('在庫不足');
          if (room < want) limits.push('積載不足');
          const cost = n > 0 ? quote(world, city, b.good, n) * price : 0;
          if (n > 0 && cost / n > (b.max || Infinity)) limits.push('買値の上限');
          if (n > 0 && cost > budget) limits.push('資金不足');
          (o.firePurchases ??= {})[b.good] = { city: city.id, day: world.day, qty: 0, limits };
        }
        while (n > 0) {
          const cost = quote(world, city, b.good, n) * price;
          if (cost / n <= (b.max || Infinity) && cost <= budget) break;
          n = Math.floor(n * 0.7);
        }
        if (n <= 0) {
          if (want > 0) {
            const unit = quote(world, city, b.good, 1) * price;
            if (GOODS[b.good].kind === 'food' && room > 0 && (city.stock[b.good] || 0) - keepForTown >= 1 && unit > (b.max || Infinity)) priceBlocked.set(b.good, { unit, max: b.max });
            notes.push(!(city.stock[b.good] >= 1) ? `${GOODS[b.good].name}は${city.name}に在庫がない` : unit > (b.max || Infinity) ? `${GOODS[b.good].name}は買値 ${unit.toFixed(2)} が上限 ${b.max} を超えるので買わない` : room <= 0 ? `${GOODS[b.good].name}は積載がいっぱい` : keepForTown > 0 && (city.stock[b.good] || 0) - keepForTown < 1 ? `${GOODS[b.good].name}は${city.name}が食べる2日分しかないので買わない` : `${GOODS[b.good].name}は銀が足りず買えない`);
            if (pass === 0 && unit <= world.player.silver && unit <= (b.max || Infinity) && room > 0) poor = true;
          }
          continue;
        }
        const purchase = executeTrade(world, m, [{ good: b.good, qty: n }], { auto: true });
        if (purchase.ok && world.scenarioId === 's5' && o.firePurchases?.[b.good]?.day === world.day && o.firePurchases[b.good].city === city.id && want > 0) {
          o.firePurchases[b.good].qty = purchase.rows.find((row) => row.good === b.good)?.qty || 0;
        }
        priceBlocked.delete(b.good);
      }
      if (pass === 1) { notes.splice(cargoGoods() ? mark0 : noteMark); if (cargoGoods()) notes.push(`空荷で出ないように、残す銀（${o.reserve ?? 0}）も使って買った`); }
    }
    for (const [good, { unit, max }] of priceBlocked) {
      const destinations = [...new Set(o.stops.filter((st) => st.sell?.some((s) => s.good === good)).map((st) => world.cities[st.city]))]
        .filter((c) => c.id !== city.id && (c.stock[good] || 0) + (m.cargo[good] || 0) < dailyDemand(c, good, false));
      if (!destinations.length) continue;
      const key = `${city.id}:${good}`;
      o.foodPriceNotice ??= {};
      if (o.holding && world.day - (o.foodPriceNotice[key] ?? -Infinity) < 10) continue;
      o.foodPriceNotice[key] = world.day;
      emit(world, { type: 'orderFoodPrice', merchant: m.id, city: city.id, bad: true, big: true, text: `${m.name}の定期便は${city.name}で${GOODS[good].name}を買えない（買値 ${unit.toFixed(2)} が上限 ${max} を超えた）。${destinations.map((c) => c.name).join('・')}の食卓で${GOODS[good].name}が不足する見込み` });
    }
    // 待つ指定（wait:品*数）: 積荷がその数になるまで、この町で待つ（最大30日。毎日、積む・買うをやり直す）
    // ただし、この町の工房が銀不足で止まっているなら待たない（待つ便と止まった工房で、売り上げも銀も戻らず全部止まった。21回目の Opus）
    const starved = world.player.buildings.some((b) => b.city === m.city && b.active && b.silverStall);
    if (!fire.pass && stop.waitFor && (m.cargo[stop.waitFor.good] || 0) < stop.waitFor.qty && !starved) {
      o.holdSince = o.holdSince ?? world.day;
      if (world.day - o.holdSince < 30) { o.holding = true; return; }
      notes.push(`${GOODS[stop.waitFor.good].name}が${stop.waitFor.qty}個そろわないまま30日たったので出発`);
    }
    if (depart && o.passHolding) { o.holding = true; return; }
    if (depart && fire.waitFestival) {
      if (o.festivalHolding !== city.id) emit(world, { type: 'orderNote', merchant: m.id, city: m.city, text: `${m.name}（定期便）: ${city.name}で大祭を待つ（火入れの分を残している）` });
      o.festivalHolding = city.id;
      o.holding = true;
      return;
    }
    delete o.festivalHolding;
    // 熟す手前の町なら、熟すまで待つ（最大 fireWaitDays 日。待つ間も、毎日売り買いをやり直す）
    if (fire.wait) {
      o.fireSince = o.fireSince ?? world.day;
      if (world.day - o.fireSince < B.fireWaitDays) {
        if (!o.holding && igniteEnabled(world)) emit(world, { type: 'orderNote', merchant: m.id, city: m.city, text: `${m.name}（定期便）: ${city.name}が熟すのを待つ（${B.fireWaitDays}日まで。火入れの分を残している）` });
        o.holding = true;
        return;
      }
    }
    if (opening && !fire.wait && !rushRipe(world, city)) {
      const line = rushRipeLine(world, city);
      const condition = `糖度${Math.round(city.glucose)}、熟す目安${line}。熟待ちは糖度${line - 10}以上で、火入れ用の荷があり、ラッシュ・反動中でなく火が入っていない場合（最大${B.fireWaitDays}日）`;
      const reason = city.glucose < line - 10 ? '未熟で熟待ちの開始条件に届かない' : '未熟で荷または町の状態が熟待ちの条件を満たさない';
      if (visit) visit.result += `。${reason}（${condition}）`;
      emit(world, { type: 'orderFirePassHold', merchant: m.id, city: city.id, text: `${m.name}の便は開幕日に出発。${reason}（${condition}）。火入れ分を持ち越す` });
    }
    o.fireSince = null;
    o.holding = false;
    o.holdSince = null;
    if (festivalRoute) endFestivalHold(world, o);
    o.next = (o.next + 1) % o.stops.length;
    // 今いる町が切り替わった便の停泊地なら、その停泊地の積み下ろし・売り買いをしてから出る
    // （次の停泊地へ進めていたので、臨時の便の「交易所: 白糖20積む」が飛ばされた。24回目の Opus）
    if (switchAlt(world, m) && o.stops[o.next]?.city === m.city) return runOrder(world, m, { depart });
  }
  if (notes.length) emit(world, { type: 'orderNote', merchant: m.id, city: m.city, text: `${m.name}（定期便）: ${notes.join('、')}` });
  if (!depart) return;
  const target = o.stops[o.next].city;
  if (target === m.city) return;
  // 予告された強盗団の間は、区域を通る便を手前の町で待たせる（予告の窓で便ごとに選ぶ。画面だけのテスト5回目の Opus: 定期便の商人は出発の画面を通らず、予告を読んでも手が打てなかった）
  // gangAvoid: 予告された強盗団は、いつも手前で待つ（画面だけのテスト6回目の Opus: 予告ごとに3人×「待つ」を押し直し、予告の後に組んだ便は選ぶ場もなく捕まった）
  if (o.gangWait?.length || o.gangAvoid) {
    const route = findPath(world, m.city, target, m.transport);
    const hs = route ? gangCrossings(world, m, route.tiles, route.steps).filter((x) => x.caught && (o.gangAvoid || o.gangWait?.includes(x.gang.id))) : [];
    if (hs.length) {
      const safe = safeDepartDay(world, m, route);
      // 去った日に「待って避けた」を返すため、待った商人を強盗団の側に覚える
      for (const x of hs) { x.gang.dodged ??= []; if (!x.gang.dodged.includes(m.id)) x.gang.dodged.push(m.id); }
      if (!o.gangHolding) emit(world, { type: 'orderNote', merchant: m.id, city: m.city, text: `${m.name}（定期便）: ${world.cities[target].name}への道が強盗団の区域を通るので、${safe}日目まで${world.cities[m.city].name}で待つ` });
      o.gangHolding = true;
      o.holding = true;
      return;
    }
    if (o.gangHolding) { o.gangHolding = false; o.holding = false; }
    o.gangWait = (o.gangWait || []).filter((id) => (world.gangs || []).some((x) => x.id === id && world.day < x.end));
  }
  autoProvision(world, m, target);
  m.guards = o.guards || 0;
  const from = m.city;
  const res = departWithExpectation(world, m, target);
  if (res.ok) {
    if (m.travel.freight) m.travel.freight.orderSince = o.since;
    const old = m.orderLoads || (o.lastLoad ? [o.lastLoad] : []);
    o.lastLoad = { day: world.day, from, to: target, qty: Object.values(m.cargo).reduce((sum, n) => sum + n, 0), used: cargoUsed(m), cap: cargoCap(m) };
    m.orderLoads = [...old, o.lastLoad].slice(-3);
    warnFirePass(world, m);
  } else {
    o.paused = true;
    emit(world, { type: 'orderStuck', merchant: m.id, bad: true, text: `${m.name}の定期便が止まった: ${res.error}` });
  }
}

export function recentOrderLoadText(world, m) {
  const last = m.order?.lastLoad;
  const loads = m.orderLoads || (last ? [last] : []);
  return loads.length ? `定期便の積載実績（直近${loads.length}便、出発時） ${loads.slice().reverse().map((x, i) =>
    `${i === 0 ? '直近の便 ' : ''}${x.day}日目 ${world.cities[x.from]?.name || x.from}→${world.cities[x.to]?.name || x.to}、${x.qty != null ? `荷${x.qty}個・` : ''}積載${x.used}/${x.cap}`).join('／')}` : '定期便の積載記録なし';
}

// 期間予約: 臨時の便といつもの便を切り替える。積荷と旅程はそのまま、次の行き先から変わる。
// 予約はいくつでも持てる（次の予告は、今の隊商市の期間中に出ることがある）。o.altOn は今回っている予約の id。
// 町に着いたとき（arrive）と町を出るときに呼ぶ。着いたときに切り替わると、その町の停泊地は新しい便のものをこなす
// （町を出るときだけ切り替えていたので、売り先の町で白糖を売ってから空荷で交易所へ戻り、市へ直に行けなかった。24回目の Opus・Sol）。
// 着いたときは、今回っている臨時の便の町なら戻さない（市の町に着いてから戻すと、売らずに帰った）
export function switchAlt(world, m, { arrive = false } = {}) {
  const o = m.order;
  if (!o?.alts?.length) return;
  const cur = o.altOn ? o.alts.find((a) => a.id === o.altOn) || null : null;
  let want = o.alts.find((a) => world.day >= a.from && world.day < a.until) || null;
  // 予告から組んだ予約は、この町から市が閉じる前に着けないとき・市が立つより2日以上早く着いてしまうときは、まだ切り替えない
  // （早く着くと、市の町で何もせずに待つ）
  if (want && want !== cur && want.shift) {
    const x = (world.shifts || []).find((s) => s.id === want.shift);
    const r = x && altEntry(world, m, want.stops, m.city, x);
    if (r && (r.arrive > fairEnd(x) - 1 || r.arrive < x.start - 2)) want = cur && cur.until > world.day ? cur : null;
  }
  // 期間が過ぎた予約は消す（今回っているものは、戻すまで残す）
  for (const a of o.alts) if (a.until <= world.day && a !== cur) noteAltMiss(world, m, a);
  o.alts = o.alts.filter((a) => a.until > world.day || a === cur);
  if (want === cur) return;
  if (arrive && !want && cur && cur.stops.some((s) => s.city === m.city)) return;
  if (!cur) o.base = o.stops;
  o.stops = want ? want.stops : o.base;
  if (!want) o.base = null;
  o.altOn = want ? want.id : null;
  if (want) want.used = true;
  if (cur && cur.until <= world.day) o.alts = o.alts.filter((a) => a !== cur);
  // 今いる町が新しい便にあれば、その停泊地から（呼んだ側で、その停泊地をこなしてから出る）。
  // なければ、市で売る品を積んでいれば市へ直に、積んでいなければ新しい便の最初の停泊地へ
  o.next = altEntry(world, m, o.stops, m.city).entry;
  const route = o.stops.map((s) => world.cities[s.city].name).join('→');
  emit(world, { type: 'orderAlt', merchant: m.id, city: m.city, text: want ? `${m.name}の定期便を、予約どおり臨時の便（${route}、${want.until}日目まで）に${o.stops[o.next].city !== m.city && o.next > 0 ? `切り替え、${world.cities[o.stops[o.next].city].name}へ直に向かう` : '切り替えた'}` : `${m.name}の定期便を、いつもの便（${route}）に戻した` });
  return true;
}

// いつもの便（臨時の便を回っている間も）
export const baseStops = (o) => (o?.altOn ? o.base : o?.stops) || [];

// 出発時に「行き先の相場をどう読んでいたか」を記録する（読み的中の判定に使う）
export function departWithExpectation(world, m, to, options) {
  const k = world.player.knowledge[to];
  const prices = {};
  if (k) for (const id of Object.keys(m.cargo)) if (k.prices?.[id] !== undefined) prices[id] = k.prices[id];
  const res = startTravel(world, m, to, options);
  if (res.ok) m.expected = { city: to, prices, day: world.day };
  return res;
}

// 砂漠を渡るなら、足りない食料を今いる町で買い足す
// 次の行き先までに砂漠で食べる食料の数（足りている分は引かない）
function foodNeed(world, m, to) {
  if (!to || to === m.city) return 0;
  const route = findPath(world, m.city, to, m.transport);
  if (!route) return 0;
  const desertDays = route.edges.filter((e) => e.kind === 'desert').reduce((s, e) => s + edgeDays(world, e, m.transport, e.a), 0);
  if (!desertDays) return 0;
  const need = foodNeeded(world, m, desertDays);
  const have = PROVISIONS.reduce((s, g) => s + (m.cargo[g] || 0), 0);
  return Math.max(0, need - have);
}

function autoProvision(world, m, to) {
  if (!foodNeed(world, m, to)) return;
  const route = findPath(world, m.city, to, m.transport);
  const desertDays = route.edges.filter((e) => e.kind === 'desert').reduce((s, e) => s + edgeDays(world, e, m.transport, e.a), 0);
  const need = foodNeeded(world, m, desertDays);
  let have = PROVISIONS.reduce((s, g) => s + (m.cargo[g] || 0), 0);
  const city = world.cities[m.city];
  for (const g of PROVISIONS) {
    if (have >= need) break;
    if (!world.scenario.goods.includes(g)) continue;
    const room = cargoCap(m) - cargoUsed(m);
    let hi = Math.floor(Math.min(need - have, city.stock[g] || 0, room));
    let lo = 0;
    const price = talentPrice(m, g, true);
    while (lo < hi) {
      const n = Math.ceil((lo + hi) / 2);
      if (quote(world, city, g, n) * price <= world.player.silver) lo = n;
      else hi = n - 1;
    }
    if (lo > 0 && executeTrade(world, m, [{ good: g, qty: lo }], { auto: true }).ok) have += lo;
  }
}

export function validateOrder(world, order) {
  if (!order?.stops?.length || order.stops.length < 2) return '停泊地は2つ以上必要';
  for (const s of order.stops) {
    if (!world.cities[s.city]) return `不明な町: ${s.city}`;
    for (const x of [...(s.sell || []), ...(s.buy || [])]) if (!GOODS[x.good]) return `不明な品物: ${x.good}`;
    if (s.firePass && (!firePassCity(world, s.city) || !(s.sell || []).some((x) => x.fire && GOODS[x.good].kind === 'sweet'))) {
      return '「大祭前は見送る」は、s5 の祭都の甘味の火入れで使える';
    }
    for (const good of s.unload || []) if (!Object.hasOwn(GOODS, good)) return `不明な品物: ${good}`;
    for (const item of s.load || []) {
      const [good, cap, extra] = String(item).split('*');
      if (!Object.hasOwn(GOODS, good)) return `不明な品物: ${good}`;
      if (extra !== undefined || (cap !== undefined && (!cap.trim() || !Number.isSafeInteger(Number(cap)) || Number(cap) < 0))) return '積む上限は0以上の整数';
    }
    // 個数は整数にそろえる（小数の「残す数」で、ごくわずかずつ売れたため。13回目の Sol の指摘）
    for (const x of s.sell || []) {
      if (x.explicitMin && (!Number.isFinite(x.min) || x.min < 0)) return '最低売値は0以上の数で指定する';
      if (x.keep !== undefined) { if (!(x.keep >= 0)) return '残す数は0以上'; x.keep = Math.ceil(x.keep); }
    }
    for (const x of s.buy || []) { if (!(x.qty > 0)) return '買う数は1以上'; x.qty = Math.floor(x.qty) || 1; }
    if (s.waitFor) {
      if (!Object.hasOwn(GOODS, s.waitFor.good)) return `不明な品物: ${s.waitFor.good}`;
      if (!(s.waitFor.qty > 0)) return '待つ数は1以上';
      s.waitFor.qty = Math.ceil(s.waitFor.qty);
    }
  }
  // 同じ町が続くと便が先へ進まない（order edit で作れたため。13回目の Sol の指摘）
  const n = order.stops.length;
  for (let i = 0; i < n; i++) if (order.stops[i].city === order.stops[(i + 1) % n].city) return `停泊地${i + 1}と${((i + 1) % n) + 1}が同じ町（${world.cities[order.stops[i].city].name}）。続く停泊地は別の町にする`;
  return null;
}
