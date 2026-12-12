import { sellCargo } from './rush.mjs';
import * as G from '../../src/core/index.js';

export const freightTypes = [
  { label: 'freight-carrack', base: 'full-read-copy-sinks-canal', policy: 'carrack' },
  { label: 'freight-dhow2', base: 'full-read-copy-sinks-port', policy: 'dhow2' },
  { label: 'freight-any', base: 'full-read-copy-sinks', policy: 'any' },
];

const ownedTech = (tech) => ['player', 'licensed'].includes(tech.owner);
const space = (m, good) => Math.max(0, Math.floor((G.cargoCap(m) - G.cargoUsed(m)) / G.GOODS[good].weight));

export function coastalFreightPolicy(world, policy, reserve, resume) {
  const player = world.player;
  const reports = new Map();
  const purchases = [];
  let plan;

  function position(m) {
    return [m.travel?.to || m.city, world.day + (m.travel ? G.remainingTravelDays(m) : 0)];
  }

  function schedule(f, m) {
    return G.coastalShipSchedule(world, f, m, ...position(m));
  }

  function cashAfter(f, upkeep) {
    return player.silver - reserve - (f.end - world.day) * (G.dailyCost(world) + upkeep);
  }

  function buyPlan(f, m, type) {
    const tech = type === 'carrack' ? G.techList(world).find(t => t.id === type) : null;
    if (tech && !tech.available) return;
    const price = G.transportCosts(world, m, type).price + (tech && !ownedTech(tech) ? tech.price : 0);
    if (cashAfter(f, G.transportDef(world, type).upkeep) < price) return;
    const [here, when] = position(m);
    const future = { ...m, transport: type };
    const allowedTransports = tech && !ownedTech(tech) ? [...world.allowedTransports, type] : world.allowedTransports;
    const eligible = Object.assign(Object.create(world), { allowedTransports });
    return [f.from, f.to, here].filter((city, i, all) => all.indexOf(city) === i)
      .filter(city => G.canBuyTransportAt(eligible, world.cities[city], type) && G.canDepart(world, city, type))
      .map(city => {
        const route = G.findPath(world, here, city, m.transport);
        if (!route) return null;
        const ready = when + G.tripDays(route, m);
        const { first } = G.coastalShipSchedule(world, f, future, city, ready);
        return first < f.end ? { m, city, type, first } : null;
      }).filter(Boolean).sort((a, b) => a.first - b.first)[0];
  }

  function assign(f, ships) {
    const result = G.assignCoastalFreight(world, f.id, ships.map(m => m.id));
    if (!result.ok) throw Error(result.error);
    for (const m of ships) {
      if (m.order) G.pauseOrderAtNext(world, m.id, null, { hold: true });
    }
  }

  function hireDhow(f) {
    const type = 'dhow';
    if (player.merchants.length >= G.merchantCap(world)) return;
    const cost = G.hireCost(world) + G.transportDef(world, type).cost - G.TRANSPORTS.donkey.cost / 2;
    if (cashAfter(f, G.BALANCE.merchantWage + G.transportDef(world, type).upkeep) < cost) return;
    const port = [f.from, f.to].find(city => G.hasPresence(world, city) && G.canDepart(world, city, type));
    if (!port) return;
    const result = G.hireMerchant(world, port);
    if (!result.ok) throw Error(result.error);
    const m = G.getMerchant(world, result.merchant);
    const bought = G.buyTransport(world, m.id, type);
    if (!bought.ok) throw Error(bought.error);
    return m;
  }

  function start(f) {
    const ships = player.merchants.filter(m => G.isShip(m.transport) && schedule(f, m).first < f.end)
      .sort((a, b) => G.cargoCap(b) - G.cargoCap(a));
    const tea = player.merchants.find(m => m.job?.label === 'tea');
    const report = { id: f.id, delivered: 0, reward: 0, loaded: {} };
    reports.set(f.id, report);

    if (policy === 'any' || (policy === 'carrack' && ships[0]?.transport === 'carrack')) {
      const selected = policy === 'carrack' || (ships[0] && space(ships[0], f.good)) >= f.reserved
        ? ships.slice(0, 1) : ships.slice(0, 2);
      assign(f, selected);
      return { f, ships: selected };
    }
    if (policy === 'carrack') {
      const purchase = [...ships, tea].filter((m, i, all) => m && all.indexOf(m) === i)
        .map(m => buyPlan(f, m, 'carrack')).filter(Boolean).sort((a,b) => a.first - b.first)[0];
      if (purchase) {
        if (purchase.m.order) G.pauseOrderAtNext(world, purchase.m.id, null, { hold: true });
        return { f, ships: [], purchase };
      }
    }
    return startDhow(f, ships);
  }

  function startDhow(f, ships) {
    const selected = ships.filter(m => m.transport === 'dhow').slice(0, 2);
    if (selected.length < 2) {
      const hired = hireDhow(f);
      if (hired) selected.push(hired);
    }
    assign(f, selected);
    // 雇える人数が上限なら、陸便の商人を港で一時的に船へ替える。
    const purchase = selected.length < 2 ? player.merchants
      .filter(m => m.transport === 'donkey' && !m.settlers && !m.order?.altOn)
      .map(m => buyPlan(f, m, 'dhow')).filter(Boolean)
      .sort((a, b) => a.first - b.first)[0] : null;
    if (purchase?.m.order) G.pauseOrderAtNext(world, purchase.m.id, null, { hold: true });
    return { f, ships: selected, purchase };
  }

  function release(m, converted = false) {
    if (converted || m.order?.paused || m.order?.pauseNext) resume(m, converted);
  }

  function purchaseShip() {
    const { f, purchase } = plan;
    const { m, city, type } = purchase;
    if (m.travel) return;
    const affordable = buyPlan(f, m, type);
    if (m.city !== city && affordable?.city === city) {
      if (G.travel(world, m.id, city, { freight: false }).ok) return;
    }
    if (m.city === city && affordable?.city === city) {
      const tech = type === 'carrack' ? G.techList(world).find(t => t.id === type) : null;
      if ((!tech || ownedTech(tech) || G.buyTech(world, type).ok) && G.buyTransport(world, m.id, type).ok) {
        if (type === 'carrack') purchases.push({ id: f.id, day: world.day });
        plan.ships.push(m);
        plan.bought = m;
        if (type === 'dhow') plan.returnToDonkey = m;
        plan.purchase = null;
        assign(f, plan.ships);
        return;
      }
    }
    release(m);
    plan.purchase = null;
    if (type === 'carrack') {
      const ships = player.merchants.filter(m => G.isShip(m.transport) && schedule(f, m).first < f.end);
      plan = startDhow(f, ships);
    }
  }

  function sail(f, m) {
    if (m.travel || f.reserved === 0 || schedule(f, m).first >= f.end) return;
    if (m.city !== f.from) {
      G.travel(world, m.id, f.from, { freight: false });
      return;
    }
    if (world.day < f.loadFrom) return;
    const dock = world.cities[m.city];
    // 港で売れる商材を売って船倉を空ける。残りの商材は通常便に戻して運ぶ。
    const lines = Object.entries(m.cargo).filter(([good, qty]) => qty >= 1 && G.cityWants(dock, good))
      .map(([good, qty]) => ({ good, qty: -Math.floor(qty) }));
    if (lines.length && space(m, f.good) < Math.min(f.reserved, G.cargoCap(m))) sellCargo(world, m, lines);
    if (!space(m, f.good)) return;
    const result = G.travel(world, m.id, f.to);
    if (result.ok && m.travel.freight?.id === f.id) reports.get(f.id).loaded[m.id] = m.transport;
  }

  return {
    controls: m => plan?.ships.includes(m) || plan?.purchase?.m === m,
    step() {
      if (plan && ((world.day >= plan.f.end || plan.f.reserved === 0) &&
          !plan.ships.some(m => m.travel) && !plan.purchase?.m.travel)) {
        for (const m of plan.ships) {
          if (m === plan.returnToDonkey && !m.travel) {
            const result = G.buyTransport(world, m.id, 'donkey');
            if (!result.ok) throw Error(result.error);
          }
          release(m, plan.bought === m && m !== plan.returnToDonkey);
        }
        if (plan.purchase) release(plan.purchase.m);
        plan = null;
      }
      const notice = G.activeCoastalFreight(world).find(f => f.announce === world.day);
      if (notice) plan = start(notice);
      if (!plan) return;
      if (plan.purchase) purchaseShip();
      for (const m of plan.ships) sail(plan.f, m);
    },
    observe(events) {
      for (const event of events) {
        if (event.type !== 'coastalFreightDelivered') continue;
        const match = event.text.match(/#(\d+).*報酬\+(\d+)銀/);
        if (!match) throw Error(event.text);
        reports.get(Number(match[1])).reward += Number(match[2]);
      }
    },
    results() {
      for (const f of world.coastalFreight || []) {
        if (reports.has(f.id)) reports.get(f.id).delivered = f.delivered;
      }
      return { orders: [...reports.values()], purchases };
    },
  };
}
