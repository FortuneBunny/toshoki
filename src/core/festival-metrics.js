import { BALANCE as B } from '../data/balance.js';
import { GOODS } from '../data/goods.js';
import { rushDays, crashDays, igniteNeed, igniteSweetKinds, rushRipe } from './city.js';

// 計測を始めた世界だけを記録し、セーブやゲーム内の判定には使わない。
const measurements = new WeakMap();

export function trackFestivalResults(world) {
  measurements.set(world, { visits: new Map(), fires: [], holds: [], activeHolds: new WeakMap() });
}

export function recordFestivalHold(world, order, hold) {
  const record = measurements.get(world);
  if (!record) return;
  const wait = { start: hold.start, fired: false };
  record.holds.push(wait);
  record.activeHolds.set(order, wait);
}

export function recordFestivalHoldFire(world, order) {
  const wait = measurements.get(world)?.activeHolds.get(order);
  if (wait && world.day >= wait.start) wait.fired = true;
}

export function endFestivalHold(world, order) {
  measurements.get(world)?.activeHolds.delete(order);
}

export function festivalHoldResults(world) {
  const holds = measurements.get(world)?.holds ?? [];
  const fired = holds.filter((hold) => hold.fired).length;
  return { fired, unfired: holds.length - fired };
}

function currentVisit(world, city) {
  const record = measurements.get(world);
  const festival = record && world.festivals?.find((f) => f.city === city.id && f.start <= world.day && world.day < f.end);
  if (!festival) return;
  if (!record.visits.has(festival.id)) record.visits.set(festival.id, { ripe: false, lackedKinds: false });
  return record.visits.get(festival.id);
}

export function recordFestivalArrival(world, city) {
  const visit = currentVisit(world, city);
  if (visit && rushRipe(world, city)) visit.ripe = true;
}

export function recordFestivalOffer(world, city, merchant, sold, returned = {}) {
  const visit = currentVisit(world, city);
  if (!visit || !rushRipe(world, city)) return;
  visit.ripe = true;
  const q = city.igniteBuf?.day === world.day ? city.igniteBuf.q : {};
  if (!world.scenario.goods.some((g) => GOODS[g].kind === 'sweet' &&
    (q[g] || 0) + (sold[g] || 0) - (returned[g] || 0) >= igniteNeed(city, g, merchant))) return;
  if (igniteSweetKinds(world, city.stock, sold).length < (B.rushIgniteKinds ?? 2)) visit.lackedKinds = true;
}

export function recordFestivalFire(world, city) {
  measurements.get(world)?.fires.push({ city: city.id, day: world.day });
}

export function festivalResults(world) {
  const record = measurements.get(world);
  if (!record) return [];
  return (world.festivals || []).flatMap(({ id, city, start, end }) => {
    if (world.day < start) return [];
    const fired = record.fires.some((f) => f.city === city && f.day >= start && f.day < end);
    const recoil = record.fires.some((f) => f.city === city && f.day < start && f.day + 1 + rushDays(world) + crashDays(world) > start);
    const visit = record.visits.get(id);
    const result = fired ? 'fired' : recoil ? 'recoil' : !visit ? 'noVisit' :
      !visit.ripe ? 'unripe' : visit.lackedKinds ? 'kinds' : 'quantity';
    return [{ id, start, end, result }];
  });
}
