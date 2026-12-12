import * as G from '../../src/core/index.js';

// 操作と計測はボットの側だけで行い、セーブには残さない。
const runs = new WeakMap();

export function trackRush(world, fire = false) {
  runs.set(world, { fire, fires: 0, crashDays: 0, takes: new Set() });
}

// いつもの売りを、火が入るときだけ火入れに替える。
export function sellCargo(world, merchant, lines) {
  if (runs.get(world)?.fire && lines.some((l) => l.qty < 0 && G.GOODS[l.good].kind === 'sweet')) {
    const sale = G.previewTrade(world, merchant, lines);
    if (sale.ok && !G.previewIgnite(world, merchant, sale.rows)) {
      return G.trade(world, merchant.id, lines, { ignite: true });
    }
  }
  return G.trade(world, merchant.id, lines);
}

export function fireStops(world, stops) {
  if (!runs.get(world)?.fire) return stops;
  return stops.map((stop) => ({
    ...stop,
    sell: (stop.sell || []).map((s) => G.GOODS[s.good].kind === 'sweet' ? { ...s, fire: true } : s),
  }));
}

export function advanceBot(world, options) {
  const before = world.day;
  const step = G.advance(world, 1, options);
  const run = runs.get(world);
  if (run && world.day > before) {
    for (const e of step.events) if (e.type === 'ignite') run.fires++;
    for (const city of Object.values(world.cities)) {
      if (!city.steady && city.crash > 0) run.crashDays++;
      // 決算前に達成したときも、最後に売った分まで数える。
      if (city.rushTake) run.takes.add(city.rushTake);
    }
  }
  return step;
}

export function rushResults(world) {
  const { fires, crashDays, takes } = runs.get(world);
  let qty = 0, silver = 0;
  for (const take of takes) { qty += take.qty; silver += take.silver; }
  // 手の売りでそのまま達成すると翌日へ進まない。
  return { fires: fires + world.events.filter((e) => e.type === 'ignite').length, qty, silver, crashDays };
}
