// s5 の比較用ボット。ふだんの路線は呼び出し側の「読む手」と共通。
export function festivalHoldPolicy(game, { manual }) {
  const installed = new WeakMap();
  let festivalId;
  let needsSupplies = false;

  return function plan(world, routes, pending, reserve) {
    const city = world.cities[world.scenario.festivals.city];
    const festival = game.knownFestivals(world).find((f) => f.city === city.id && world.day < f.end);
    if (festival?.id !== festivalId) {
      festivalId = festival?.id;
      needsSupplies = false;
    }
    if (festival && world.day < festival.start) {
      const target = city.glucoseTarget ?? city.glucose;
      const forecast = target + (city.glucose - target) *
        Math.pow(1 - game.BALANCE.glucoseFollow, festival.start - world.day);
      needsSupplies ||= forecast < game.rushRipeLine(world, city, festival.start);
    }
    const supply = needsSupplies && festival && world.day < festival.start;
    const fire = festival && world.day >= festival.start - 10;
    const phase = `${!!supply}/${!!fire}`;

    for (const merchant of world.player.merchants) {
      const base = routes.get(merchant.id);
      if (!base || pending.has(merchant.id) || merchant.order?.holding) continue;

      if (manual && merchant.order?.paused && merchant.city === city.id && !merchant.travel) {
        const cargo = sweetCargo(game, merchant);
        if (fire && world.day >= festival.start && !game.igniteWhy(world, city, cargo, merchant)) {
          game.trade(world, merchant.id, Object.entries(cargo).map(([good, amount]) => ({ good, qty: -amount })), { ignite: true });
        }
        game.resumeOrder(world, merchant.id);
      }

      if (installed.get(merchant.order) !== phase) {
        const [source, destination] = base;
        const sweet = (good) => game.GOODS[good].kind === 'sweet';
        const buys = supply ? source.buy.map((item) => ({ ...item, qty: Math.ceil(item.qty * 1.25) })) : source.buy;
        const sells = destination.sell.map((item) => ({
          ...item,
          ...(supply ? { min: 0, explicitMin: true } : {}),
          ...(fire && sweet(item.good) ? { fire: true } : {}),
        }));
        const stops = [{ ...source, buy: buys }, { ...destination, sell: sells, firePass: sells.some((item) => item.fire) }];
        if (game.setOrder(world, merchant.id, { stops, reserve }).ok) installed.set(merchant.order, phase);
      }

      // 開幕待ちに入った便は任せる。会期内に着く甘蔗浜の便だけ、熟していれば手でも火を入れる。
      if (manual && festival && world.day >= festival.start && base[0].city === 'satou' &&
          merchant.travel?.to === city.id && world.day + game.remainingTravelDays(merchant) < festival.end &&
          !game.igniteWhy(world, city, sweetCargo(game, merchant), merchant)) {
        game.pauseOrderAtNext(world, merchant.id, city.id, { hold: true });
      }
    }
  };
}

function sweetCargo(game, merchant) {
  return Object.fromEntries(Object.entries(merchant.cargo)
    .filter(([good, amount]) => game.GOODS[good].kind === 'sweet' && amount >= 1)
    .map(([good, amount]) => [good, Math.floor(amount)]));
}
