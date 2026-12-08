import * as G from '../core/index.js';

export function postUpgradeText(world, city) {
  const next = { ...city, grade: city.grade + 1 };
  const tier = G.cityTier(city);
  const radius = G.cityRadius(next, tier);
  const before = G.placeableTiles(city, tier, null).length;
  const after = G.placeableTiles(next, tier, null).length;
  const nextWorld = { scenario: world.scenario, cities: { [city.id]: next } };
  const workshops = next.grade === 1 ? (world.scenario.buildings || []).filter((id) =>
    G.BUILDINGS[id]?.recipes && G.recipeList(world, id).length && !G.neededTech(world, 'buildings', id) &&
    !world.player.buildings.some((b) => b.city === city.id && b.type === id)).map((id) => G.BUILDINGS[id].name) : [];
  const civics = after ? Object.entries(G.CIVICS).filter(([id]) =>
    !G.civicCheck(nextWorld, city.id, id) && (!before || G.civicCheck(world, city.id, id))).map(([, c]) => c.name) : [];
  const [x, y] = world.grid.cityTiles[city.id];
  const { hamlets, wilds } = G.coveredBy(world, x, y, radius);
  const gains = [...hamlets.map((hm) => `${hm.name}（人口+${hm.pop}）`), ...wilds.map((w) => G.CIVICS[w.type].name)];
  const upkeep = city.grade === 0 && G.postsUpkeep(world) > G.postsUpkeep(world, -1);
  return `圏 ${G.cityRadius(city, tier)}→${radius}マス。空きマス ${after > before ? `${before}→${after}（今ある建物で数えた場合）` : `${before}のまま（増えない）`}。工房 ${workshops.length ? `${workshops.join('・')}を建てられる` : '増えない'}。需要施設 ${civics.length ? `${civics.join('・')}を建てられる` : '建てられる種類は増えない'}。${gains.length ? `翌日、圏に入る: ${gains.join('、')}。` : ''}${upkeep ? '格上げすると開拓魂の維持費がなくなる。' : ''}`;
}
