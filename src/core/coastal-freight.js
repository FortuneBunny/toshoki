import { GOODS } from '../data/goods.js';
import { hasTrial } from '../data/trials.js';
import { cargoCap, cargoUsed, findPath, isShip, remainingTravelDays, tripDays } from './caravan.js';
import { emit } from './events.js';
import { hashSeed, randInt } from './rng.js';

const QUANTITY = 150;
const RATE = 18;
const BONUS = 450;
const MAX_SHIPS = 2;

export function planCoastalFreight(world, saved = []) {
  if (!hasTrial(world, 's8CoastalFreight150')) return;
  const rng = { rngState: hashSeed(`coastal-freight:${world.seed}`) };
  world.coastalFreight = [
    { id: 1, from: 'minami', to: 'seikai', good: 'rawsugar', announce: randInt(rng, 180, 192) },
    { id: 2, from: 'seikai', to: 'minami', good: 'rice', announce: randInt(rng, 252, 264) },
  ].map((f) => saved.find((x) => x.id === f.id) ?? {
    ...f, loadFrom: f.announce + 8, start: f.announce + 12, end: f.announce + 20,
    ships: [], trips: {}, reserved: QUANTITY, waiting: 0, delivered: 0,
  });
}

export function activeCoastalFreight(world) {
  return (world.coastalFreight || []).filter((f) =>
    world.day >= f.announce && world.day < f.end && f.delivered < QUANTITY);
}

export function coastalFreightText(world, f) {
  return `海上輸送 #${f.id} ${world.cities[f.from].name}→${world.cities[f.to].name} ${GOODS[f.good].name}${QUANTITY}個。積み込みは${f.loadFrom}日目から、受け渡しは${f.start}〜${f.end - 1}日目。1個${RATE}銀、完納で+${BONUS}銀（最大${QUANTITY * RATE + BONUS}銀）。残り${QUANTITY - f.delivered}個（積み込み可能 ${f.reserved}個${f.waiting ? `、受け渡し待ち${f.waiting}個` : ''}）`;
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

export function coastalShipText(world, f, m) {
  const t = m.travel;
  const aboard = t?.freight?.id === f.id ? t.freight.qty : 0;
  const space = spaceFor(m, f) + aboard;
  const here = t?.to || m.city;
  const there = world.day + (t ? remainingTravelDays(m) : 0);
  const out = [`#${m.id} ${m.name}（依頼の積荷${aboard}個・次の積載の空き約${space}個）`];
  if (!isShip(m.transport)) return `${out[0]}：船への買い替えが必要`;
  if (!space) return `${out[0]}：荷台を空けると運べる`;
  const sailing = daysTo(world, m, f.from, f.to);
  const first = aboard ? there : Math.max(f.loadFrom, there + daysTo(world, m, here, f.from)) + sailing;
  if (!Number.isFinite(first)) return `${out[0]}：港間の着く日は見込めない`;
  const date = (day) => `${day}日目着${day >= f.end ? '（期限に間に合わない）' : day < f.start ? `（受け渡しは${f.start}日目）` : ''}`;
  // 他の船や寄港時の売買を含めず、今の空きでこの船が往復する場合。
  const qty = aboard || Math.min(space, f.reserved);
  if (!qty) return `${out[0]}：取り置きの空きなし`;
  const trip = (f.trips?.[m.id] || 0) + (aboard ? 0 : 1);
  out.push(`${trip}便目 約${qty}個・${date(first)}`);
  if (f.reserved > (aboard ? 0 : qty) && first < f.end) {
    const second = first + daysTo(world, m, f.to, f.from) + sailing;
    if (Number.isFinite(second)) out.push(`${trip + 1}便目 約${Math.min(space, f.reserved - (aboard ? 0 : qty))}個・${date(second)}`);
  }
  return out.join('／');
}

function deliver(world, f, qty) {
  if (!qty) return;
  f.delivered += qty;
  const done = f.delivered === QUANTITY;
  const reward = qty * RATE + (done ? BONUS : 0);
  world.player.silver += reward;
  emit(world, { type: 'coastalFreightDelivered', city: f.to, big: true,
    text: `海上輸送 #${f.id} ${GOODS[f.good].name}${qty}個を受け渡した。報酬+${reward}銀。${done ? '完納' : `残り${QUANTITY - f.delivered}個、期限は${f.end - 1}日目`}` });
}

export function updateCoastalFreight(world) {
  for (const f of world.coastalFreight || []) {
    if (world.day === f.announce) {
      emit(world, { type: 'coastalFreight', city: f.from, big: true, text: `【予告】${coastalFreightText(world, f)}` });
    }
    if (world.day === f.start) {
      deliver(world, f, f.waiting);
      f.waiting = 0;
    }
    if (world.day !== f.end || f.delivered === QUANTITY) continue;
    for (const m of world.player.merchants) {
      if (m.travel?.freight?.id === f.id) delete m.travel.freight;
    }
    f.returned = QUANTITY - f.delivered;
    f.reserved = 0;
    emit(world, { type: 'coastalFreightExpired', city: f.from, bad: true, big: true,
      text: `海上輸送 #${f.id} の期限。${GOODS[f.good].name}の残り${f.returned}個を依頼主に返した` });
  }
}

export function loadCoastalFreight(world, m, to, days) {
  if (!world.coastalFreight || !isShip(m.transport)) return;
  const f = activeCoastalFreight(world).find((x) => x.from === m.city && x.to === to &&
    world.day >= x.loadFrom && x.ships.includes(m.id));
  if (!f) return;
  const qty = Math.min(f.reserved, spaceFor(m, f));
  if (qty <= 0) return;
  f.reserved -= qty;
  f.trips ??= {};
  f.trips[m.id] = (f.trips[m.id] || 0) + 1;
  const arrival = world.day + days;
  emit(world, { type: 'coastalFreightLoaded', merchant: m.id, city: f.from,
    text: `海上輸送 #${f.id} ${m.name}が${GOODS[f.good].name}${qty}個を積んだ。${world.cities[to].name}に${arrival}日目着の見込み${arrival >= f.end ? '（期限後）' : ''}。残り${QUANTITY - f.delivered}個、期限は${f.end - 1}日目` });
  return { id: f.id, good: f.good, qty };
}

export function unloadCoastalFreight(world, t) {
  if (!t.freight) return;
  const f = activeCoastalFreight(world).find((x) => x.id === t.freight.id && x.from === t.from && x.to === t.to);
  if (!f) return;
  if (world.day < f.start) {
    f.waiting += t.freight.qty;
    emit(world, { type: 'coastalFreightUnloaded', city: f.to,
      text: `海上輸送 #${f.id} ${GOODS[f.good].name}${t.freight.qty}個が着いた。${f.start}日目まで受け渡し待ち` });
  } else deliver(world, f, t.freight.qty);
}
