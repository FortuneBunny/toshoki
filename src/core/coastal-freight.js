import { GOODS } from '../data/goods.js';
import { cargoCap, cargoUsed, findPath, isShip, remainingTravelDays, tripDays } from './caravan.js';
import { emit } from './events.js';
import { hashSeed, randInt } from './rng.js';
import { BALANCE as B } from '../data/balance.js';
import { transportDef } from '../data/transports.js';

const QUANTITY = 150;
const RATE = 18;
const BONUS = 450;
const SINGLE_TRIP_BONUS = 700;
const MAX_SHIPS = 2;

function restoreFreightProfit(world, saved) {
  if (world.stats.freightProfit != null) return;
  for (const f of saved) {
    if (!f.delivered) continue;
    const ships = Object.keys(f.trips || {});
    const done = f.delivered === QUANTITY;
    const singleTrip = ships.length === 1 && f.trips[ships[0]] === 1;
    const reward = f.delivered * RATE + (done ? BONUS + (singleTrip ? SINGLE_TRIP_BONUS : 0) : 0);
    world.stats.freightProfit = (world.stats.freightProfit || 0) + reward;
    // 旧セーブでは、複数の船が積んだ場合に受け渡した数量を船別に復元できない。
    const m = ships.length === 1 && world.player.merchants.find((ship) => ship.id === Number(ships[0]));
    if (m) m.lifetime = (m.lifetime ?? 0) + reward;
  }
}

export function planCoastalFreight(world, saved = []) {
  if (world.scenarioId !== 's8') return;
  const rng = { rngState: hashSeed(`coastal-freight:${world.seed}`) };
  const orders = [
    { id: 1, from: 'minami', to: 'seikai', good: 'rawsugar', announce: randInt(rng, 180, 192) },
    { id: 2, from: 'seikai', to: 'minami', good: 'rice', announce: randInt(rng, 252, 264) },
    { id: 3, from: 'minami', to: 'seikai', good: 'rawsugar', announce: randInt(rng, 320, 332) },
  ];
  world.coastalFreight = orders.map((f) => saved.find((x) => x.id === f.id) ?? {
    ...f, loadFrom: f.announce + 8, start: f.announce + 12, end: f.announce + 20,
    ships: [], trips: {}, reserved: QUANTITY, waiting: 0, delivered: 0,
  });
  restoreFreightProfit(world, saved);
}

export function activeCoastalFreight(world) {
  return (world.coastalFreight || []).filter((f) =>
    world.day >= f.announce && world.day < f.end && f.delivered < QUANTITY);
}

export function coastalFreightText(world, f) {
  return `海上輸送 #${f.id} ${world.cities[f.from].name}→${world.cities[f.to].name} ${GOODS[f.good].name}${QUANTITY}個。積み込みは${f.loadFrom}日目から、受け渡しは${f.start}〜${f.end - 1}日目。1個${RATE}銀、完納で+${BONUS}銀（${QUANTITY * RATE + BONUS}銀）。1隻1便で完納ならさらに+${SINGLE_TRIP_BONUS}銀（${QUANTITY * RATE + BONUS + SINGLE_TRIP_BONUS}銀）。残り${QUANTITY - f.delivered}個（積み込み可能 ${f.reserved}個${f.waiting ? `、受け渡し待ち${f.waiting}個` : ''}）`;
}

export function coastalShipsAtPortText(world, f) {
  const ships = world.player.merchants.filter((m) => !m.travel && m.city === f.from && isShip(m.transport));
  return `今${world.cities[f.from].name}にいる船: ${ships.map((m) => m.name).join('、') || 'なし'}`;
}

export function assignCoastalFreight(world, id, ships) {
  const f = activeCoastalFreight(world).find((x) => x.id === id);
  if (!f) return { ok: false, error: 'その海上輸送の依頼は受付中ではない' };
  const ids = [...new Set(ships)];
  if (ids.length > MAX_SHIPS) return { ok: false, error: '1件につき船は2隻まで' };
  const merchants = world.player.merchants;
  if (ids.some((id) => !merchants.some((m) => m.id === id && isShip(m.transport)))) {
    return { ok: false, error: '指定できるのは自分の船だけ' };
  }
  if (merchants.some((m) => m.travel?.freight?.id === f.id && !ids.includes(m.id))) {
    return { ok: false, error: '依頼の荷を運んでいる船は外せない' };
  }
  f.ships = ids;
  return { ok: true };
}

function daysTo(world, m, from, to) {
  if (from === to) return 0;
  const route = findPath(world, from, to, m.transport);
  return route ? tripDays(route, m) : Infinity;
}

function spaceFor(m, f) {
  return Math.max(0, Math.floor((cargoCap(m) - cargoUsed(m)) / GOODS[f.good].weight));
}

function arrivalAfter(world, m, from, to, day) {
  if (!Number.isFinite(day)) return Infinity;
  const departure = day === world.day ? world : Object.assign(Object.create(world), { day });
  return day + daysTo(departure, m, from, to);
}

export function coastalShipSchedule(world, f, m, here, there, aboard = 0) {
  const atPort = arrivalAfter(world, m, here, f.from, there);
  const first = aboard ? there : arrivalAfter(world, m, f.from, f.to, Math.max(f.loadFrom, atPort));
  const back = arrivalAfter(world, m, f.to, f.from, first);
  const second = arrivalAfter(world, m, f.from, f.to, back);
  return { atPort, first, back, second };
}

export function coastalArrivalText(f, day) {
  if (!Number.isFinite(day)) return '到着見込みなし';
  return `${day}日目着${day >= f.end ? '（窓の外・期限に間に合わない）' : day < f.start ? `（窓の外・受け渡しは${f.start}日目）` : ''}`;
}

function lastSailDay(world, f, m) {
  for (let day = f.end - 1; day >= f.loadFrom; day--) {
    if (arrivalAfter(world, m, f.from, f.to, day) < f.end) return day;
  }
  return null;
}

export function coastalShipAssignmentReason(world, f, m) {
  if (f.ships.includes(m.id)) return m.travel?.freight?.id === f.id ? '依頼の荷を運んでいるため解除できない' : '';
  if (f.ships.length >= MAX_SHIPS) return '指定済みの船が2隻';
  if (!isShip(m.transport)) return '船への買い替えが必要';
  if (activeCoastalFreight(world).some((other) => other !== f && other.ships.includes(m.id))) return 'ほかの依頼に指定済み';
  if (!spaceFor(m, f)) return '積荷あり・空きなし（荷を下ろすと指定できる）';
  const here = m.travel?.to || m.city;
  const there = world.day + (m.travel ? remainingTravelDays(m) : 0);
  if (here !== f.from) {
    const atPort = arrivalAfter(world, m, here, f.from, there);
    if (!Number.isFinite(atPort)) return '出発港まで回送できない';
    const last = lastSailDay(world, f, m);
    if (last == null || atPort > last) return '出発港が遠く、回送が最終出航日に間に合わない';
  }
  return '';
}

export function coastalShipText(world, f, m) {
  const t = m.travel;
  const aboard = t?.freight?.id === f.id ? t.freight.qty : 0;
  const currentSpace = spaceFor(m, f);
  const space = Math.max(0, Math.floor((cargoCap(m) - cargoUsed(m) + (t?.freight ? t.freight.qty * GOODS[t.freight.good].weight : 0)) / GOODS[f.good].weight));
  const here = t?.to || m.city;
  const there = world.day + (t ? remainingTravelDays(m) : 0);
  const out = [`#${m.id} ${m.name}（${t ? `航行中の便：依頼の積荷${aboard}個・空き${currentSpace}個。帰港後の空き約${space}個` : `積載の空き約${space}個`}）`];
  if (!isShip(m.transport)) return `${out[0]}：船への買い替えが必要`;
  if (aboard || f.reserved > 0) {
    const { atPort, first, back, second } = coastalShipSchedule(world, f, m, here, there, aboard);
    // 他の船や寄港時の売買を含めず、今の空きでこの船が往復する場合。
    const qty = aboard || Math.min(space, f.reserved);
    const trip = (f.trips?.[m.id] || 0) + (aboard ? 0 : 1);
    const atDeparture = !t && m.city === f.from;
    if (!aboard && !atDeparture) out.push(Number.isFinite(atPort) ? `出発港への回送：約${atPort - there}日` : '出発港へ回送できない');
    out.push(`${aboard ? '航行中' : '今から手配'}の${trip}便目（${trip === 1 ? '初便・' : ''}約${qty}個）：${coastalArrivalText(f, first)}`);
    if (f.reserved > 0 && Number.isFinite(second)) {
      out.push(`出発港へ${back}日目に戻る → ${trip + 1}便目 ${coastalArrivalText(f, second)}`);
    }
    const last = lastSailDay(world, f, m);
    if (last != null) {
      const missed = !aboard && atPort > last ? (atDeparture ? '（最終出航日を過ぎた）' : '（出発港への回送が間に合わない）') : '';
      out.push(`最終出航日 ${last}日目${missed}`);
    }
  }
  if (m.order) {
    const days = world.day - (m.order.since ?? world.day);
    const upkeep = (B.merchantWage + transportDef(world, m.transport).upkeep) * (world.player.mods?.upkeep ?? 1) + (m.order.guards || 0) * B.guardWage;
    const profit = (m.order.profit || 0) + (m.order.freightProfit || 0);
    const net = days > 0 ? profit / days - upkeep : null;
    const pause = Math.max(0, f.end - world.day);
    const period = `今日から締切日までの${pause}日間`;
    out.push(net == null ? '定期便の純益：集計前' : net < 0
      ? `定期便は1日あたり${(-net).toFixed(1)}銀の赤字（現行便${days}日間の実績。${period}続けると約${Math.round(-net * pause)}銀の赤字）`
      : `定期便の純益の目安 ${net.toFixed(1)}銀/日（現行便${days}日間の実績。${period}休める場合は約${Math.round(net * pause)}銀分）`);
  }
  return out.join('／');
}

function deliver(world, f, qty, singleTrip, parcels) {
  if (!qty) return;
  f.delivered += qty;
  const done = f.delivered === QUANTITY;
  const extra = done && singleTrip ? SINGLE_TRIP_BONUS : 0;
  const reward = qty * RATE + (done ? BONUS : 0) + extra;
  world.player.silver += reward;
  world.stats.freightProfit = (world.stats.freightProfit || 0) + reward;
  for (const [i, parcel] of parcels.entries()) {
    const m = world.player.merchants.find((ship) => ship.id === parcel.merchant);
    if (!m) continue;
    const share = parcel.qty * RATE + (done && i === parcels.length - 1 ? BONUS + extra : 0);
    m.lifetime = (m.lifetime ?? 0) + share;
    if (parcel.orderSince != null && m.order?.since === parcel.orderSince) {
      m.order.freightProfit = (m.order.freightProfit || 0) + share;
    }
  }
  emit(world, { type: 'coastalFreightDelivered', city: f.to, big: true,
    text: `海上輸送 #${f.id} ${GOODS[f.good].name}${qty}個を受け渡した。報酬+${reward}銀。${done ? `完納${extra ? `（1隻1便の加算+${extra}銀）` : ''}` : `残り${QUANTITY - f.delivered}個、期限は${f.end - 1}日目`}` });
}

export function updateCoastalFreight(world) {
  for (const f of world.coastalFreight || []) {
    if (world.day === f.announce) {
      emit(world, { type: 'coastalFreight', city: f.from, freight: f.id, big: true, text: `【予告】${coastalFreightText(world, f)}` });
    }
    if (world.day === f.loadFrom) {
      const assigned = world.player.merchants.some((m) => f.ships.includes(m.id) && isShip(m.transport));
      emit(world, { type: 'coastalFreightLoadDay', city: f.from, freight: f.id, big: true,
        unassigned: !assigned, text: `海上輸送 #${f.id} の積み込みを開始。締切は${f.end - 1}日目${assigned ? '' : `。まだ船を指定していない（${coastalShipsAtPortText(world, f)}）`}` });
    }
    if (world.day >= f.loadFrom && world.day < f.end && f.reserved > 0) {
      for (const m of world.player.merchants) {
        if (!f.ships.includes(m.id) || !isShip(m.transport) || lastSailDay(world, f, m) !== world.day) continue;
        emit(world, { type: 'coastalFreightLastSail', city: f.from, merchant: m.id,
          text: `海上輸送 #${f.id}：今日は${m.name}が締切に間に合う最終出航日（${world.cities[f.from].name}発）` });
      }
    }
    if (world.day === f.start && f.waiting > 0) {
      // 早着の150個が一便分かは、積み込み時から保存されている便数で判定する。
      const trips = Object.values(f.trips || {}).reduce((sum, n) => sum + n, 0);
      const parcels = f.waitingParcels || [];
      const untracked = f.waiting - parcels.reduce((sum, parcel) => sum + parcel.qty, 0);
      if (untracked > 0) {
        // 旧セーブの預け荷は、積んだ商人が1人なら帰属を復元できる。
        const ships = Object.keys(f.trips || {});
        parcels.unshift({ qty: untracked, merchant: ships.length === 1 ? Number(ships[0]) : null });
      }
      deliver(world, f, f.waiting, f.waiting === QUANTITY && trips === 1, parcels);
      f.waiting = 0;
      delete f.waitingParcels;
    }
    if (world.day !== f.end || f.delivered === QUANTITY) continue;
    const ships = world.player.merchants.filter((m) => f.ships.includes(m.id) && isShip(m.transport));
    const stillAtSea = ships.some((m) => m.travel?.freight?.id === f.id);
    const fullAtPort = ships.some((m) => !m.travel && m.city === f.from && !spaceFor(m, f));
    const reason = !ships.length ? '指定なし' : stillAtSea ? '間に合わない' :
      f.delivered > 0 || fullAtPort ? '積載が足りない' : '間に合わない';
    for (const m of world.player.merchants) {
      if (m.travel?.freight?.id === f.id) delete m.travel.freight;
    }
    f.returned = QUANTITY - f.delivered;
    f.reserved = 0;
    emit(world, { type: 'coastalFreightExpired', city: f.from, bad: true, big: true,
      text: `海上輸送 #${f.id} の期限。${GOODS[f.good].name}の残り${f.returned}個を依頼主に返した（${reason}）` });
  }
}

export function coastalDepartPlan(world, m, to, days) {
  if (!world.coastalFreight || !isShip(m.transport)) return;
  const f = activeCoastalFreight(world).find((x) => x.from === m.city && x.to === to &&
    x.ships.includes(m.id));
  if (!f) return;
  const qty = Math.min(f.reserved, spaceFor(m, f));
  const arrival = world.day + days;
  return { f, qty: world.day < f.loadFrom ? 0 : qty, arrival, late: arrival >= f.end };
}

export function loadCoastalFreight(world, m, to, days, takeFreight = true) {
  if (takeFreight === false) return;
  const plan = coastalDepartPlan(world, m, to, days);
  if (!plan || (plan.late && takeFreight !== true)) return;
  const { f, qty, arrival } = plan;
  if (qty <= 0) return;
  f.reserved -= qty;
  f.trips ??= {};
  f.trips[m.id] = (f.trips[m.id] || 0) + 1;
  emit(world, { type: 'coastalFreightLoaded', merchant: m.id, city: f.from,
    text: `海上輸送 #${f.id} ${m.name}が${GOODS[f.good].name}${qty}個を積んだ。${world.cities[to].name}に${arrival}日目着の見込み${arrival >= f.end ? '（期限後）' : ''}。残り${QUANTITY - f.delivered}個、期限は${f.end - 1}日目` });
  return { id: f.id, good: f.good, qty };
}

export function unloadCoastalFreight(world, m, t) {
  if (!t.freight) return;
  const f = activeCoastalFreight(world).find((x) => x.id === t.freight.id && x.from === t.from && x.to === t.to);
  if (!f) return;
  const parcel = { qty: t.freight.qty, merchant: m.id, orderSince: t.freight.orderSince };
  if (world.day < f.start) {
    f.waiting += t.freight.qty;
    (f.waitingParcels ??= []).push(parcel);
    emit(world, { type: 'coastalFreightUnloaded', city: f.to,
      text: `海上輸送 #${f.id} ${GOODS[f.good].name}${t.freight.qty}個が着いた。${f.start}日目まで受け渡し待ち` });
  } else deliver(world, f, t.freight.qty, t.freight.qty === QUANTITY, [parcel]);
}
