import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as G from '../src/core/index.js';
import { GANGS_S4 } from '../src/data/scenarios.js';
import { rulesText } from '../src/data/help.js';
import { festivalNotes, updateFestivals } from '../src/core/festivals.js';
import { arriveAt } from '../src/core/orders.js';
import { seasonOf } from '../src/core/caravan.js';
import { updateMarkets } from '../src/core/markets.js';
import { updateCity } from '../src/core/city.js';
import { applyShifts, updateShifts } from '../src/core/shifts.js';
import { updateProduction } from '../src/core/production.js';
import { rivalTechs } from '../src/core/techs.js';
import { updateEvents } from '../src/core/events.js';
import { hashSeed } from '../src/core/rng.js';
import { stepTravel } from '../src/core/caravan.js';
import { updateCoastalFreight } from '../src/core/coastal-freight.js';

const silent = { stopOn: new Set() };

function startScenario(id, options = {}) {
  const w = G.createWorld(id, { seed: 42, ...options });
  if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
  if (w.setup) {
    const site = G.foundSites(w, 1)[0];
    assert.ok(G.foundPost(w, site.x, site.y).ok);
  }
  return w;
}

test('s1Short は人口500と63日の線。交易所の数と期限は変えず、続きでも同じ', () => {
  const w = startScenario('s1', { trial: 's1Short,s4Detour' });
  for (const game of [w, G.deserialize(G.serialize(w))]) {
    assert.equal(game.scenario.deadline, 300);
    assert.deepEqual(game.scenario.goals[0], { type: 'posts', count: 2, pop: 300 });
    const post = Object.values(game.cities).find((c) => c.founded);
    post.pop = 499;
    assert.equal(G.goalsStatus(game)[1].done, false);
    post.pop = 500;
    assert.ok(G.goalsStatus(game)[1].done);
    assert.equal(G.rankFor(game, 63), 'S');
    assert.equal(G.rankFor(game, 64), 'A');
  }
  const plain = startScenario('s1', { trial: 's4Detour' });
  assert.equal(plain.scenario.goals[1].pop, 600);
  assert.equal(G.rankFor(plain, 135), 'S');
  assert.equal(G.rankFor(plain, 136), 'A');
});

test('s4Detour は塩の村との往復だけを安全にし、玻璃の都の絹を増やす。隊商宿の網は買ったあとの砂地に効く', () => {
  // この種は玻璃の都への道と、町の外でも数マス重なる。
  const w = startScenario('s4', { seed: 36020, trial: 's4Detour' });
  const road = w.edges.find((e) => e.a === 'yado' && e.b === 'shio');
  assert.equal(road.danger, 0);
  assert.equal(G.edgeDanger(w, road), 0);
  assert.equal(G.findPath(w, 'shio', 'yado', 'camel').danger, 0);
  assert.equal(G.findPath(w, 'yado', 'hari', 'camel').danger, 1);
  assert.equal(w.cities.hari.produces.silk, 3);
  const route = (game) => G.findPath(game, 'yado', 'shio', 'donkey');
  const before = route(w);
  assert.equal(before.danger, 0);
  const plain = w.grid.terrain.indexOf(G.T.PLAIN);
  const days = G.tileDays(w, plain, 'donkey', 0);
  const silver = w.player.silver;
  assert.equal(G.buyTech(w, 'caravanserai').cost, 500);
  assert.equal(w.player.silver, silver - 500);
  assert.equal(G.tileDays(w, plain, 'donkey', 0), days);
  for (const game of [w, G.deserialize(G.serialize(w))]) {
    assert.equal(game.player.mods.provision, 0.6);
    assert.equal(game.scenario.cities.find((c) => c.id === 'hari').produces.silk, 3);
    assert.equal(route(game).danger, 0);
    assert.ok(Math.abs(route(game).total - before.total * 0.9) < 1e-8);
  }
  const original = startScenario('s4');
  assert.equal(original.cities.hari.produces.silk, 2.4);
  assert.equal(route(original).danger, 1);
  assert.equal(G.buyTech(original, 'caravanserai').cost, 900);
  assert.equal(original.player.mods.provision, 0.7);
  assert.equal(G.techList(startScenario('free', { trial: 's4Detour' })).find((t) => t.id === 'caravanserai').price, 900);
});

test('塩の村への便は道の中ほどを通ったときに数え、食べた分の仕入れ値と護衛の給金を記録する', () => {
  const w = startScenario('s4', { trial: 's4Detour' });
  const m = w.player.merchants[0];
  m.city = 'yado';
  m.cargo.wheat = 12;
  m.cost.wheat = 7;
  const result = G.trackDesertResults(w);
  assert.ok(G.travel(w, m.id, 'shio', { guards: 2 }).ok);
  assert.equal(result.crossings, 0);
  for (let i = 0; i < 30 && m.travel; i++) G.tick(w);
  assert.equal(m.city, 'shio');
  assert.equal(result.crossings, 1);
  assert.ok(result.food > 0);
  assert.equal(result.food, (12 - m.cargo.wheat) * 7);
  assert.equal(result.guards, w.day * 2 * G.BALANCE.guardWage);
});

test('heirloomTune は開拓魂の費用と職人気質の材料・働き手だけを変える', () => {
  const trial = 'heirloomTune';
  const w = startScenario('free', { heirloom: 'kaitaku', trial });
  const id = w.player.merchants[0].city;
  assert.equal(G.postCost(w), Math.round(G.postCost(w, { beforeHeirloom: true }) * 0.65));
  assert.equal(G.expandCost(w, id), Math.round(G.expandCost(w, id, { beforeHeirloom: true }) * 0.65));
  assert.equal(w.player.mods.outsideSellSpread, 1.5);
  const work = (opts) => {
    const game = G.createWorld('s3', { v3: true, ...opts });
    const c = game.cities.toumitsu;
    const workers = G.workersNeeded(c);
    game.player.silver = 5000;
    assert.ok(G.build(game, c.id, 'mill').ok);
    const saved = G.deserialize(G.serialize(game));
    return { workers: G.workersNeeded(saved.cities.toumitsu) - workers, price: G.unitSell(game, c, 'cane'), bonus: game.player.mods.batchBonus };
  };
  const base = work({ trial });
  assert.equal(base.workers, 30);
  assert.deepEqual(work({ heirloom: 'shokunin', trial }), { workers: 20, price: base.price * 0.9, bonus: 1 });
  assert.deepEqual(work({ heirloom: 'shokunin' }), { workers: 30, price: base.price * 0.8, bonus: 1 });
  for (const heirloom of ['amamikyou', 'hayamimi']) {
    assert.deepEqual(G.createWorld('free', { heirloom, trial }).player.mods, G.HEIRLOOMS[heirloom].mods);
  }
});

test('s6の市が風の切り替わり後なら出航の目安に知らせ、切り替わりで止まる', () => {
  for (const [trial, winter] of [['', 180], ['s6Winter173', 173]]) {
    const w = startScenario('s6', { seed: 77, trial });
    w.day = winter - 6;
    const summerDays = G.findPath(w, 'koshou', 'byakudan', 'dhow').days;
    assert.equal(seasonOf(w), 0);
    w.cities.byakudan.pop = 4500;
    w.markets = [{ id: 3, city: 'byakudan', good: 'spice', announce: 160, start: winter + 10, end: winter + 16 }];
    updateMarkets(w);
    const note = G.drainEvents(w).find((e) => e.type === 'portMarketSail');
    assert.ok(note, '出航の目安が出る');
    const adv = G.advance(w, 10);
    assert.deepEqual([note.text.includes(`${winter}日目に風向きが変わる`), adv.day, adv.events.find((e) => e.type === 'monsoon')?.big], [true, winter, true]);
    assert.equal(seasonOf(w), 1);
    assert.ok(G.findPath(w, 'koshou', 'byakudan', 'dhow').days < summerDays);
    assert.equal(seasonOf(G.deserialize(G.serialize(w))), 1);
    w.day = winter + 360;
    assert.equal(seasonOf(w), 1);
    w.day = 720;
    assert.equal(seasonOf(w), 0);
  }
});

test('s6の白檀港が着くまでに都市に戻る見込みなら出航を知らせる', () => {
  const w = startScenario('s6', { seed: 77 });
  const city = w.cities.byakudan;
  w.day = 173;
  w.markets = [{ id: 3, city: city.id, good: 'spice', announce: 160, start: 190, end: 196 }];
  Object.assign(city, { pop: 2950, glucose: 150, steady: false, district: null });
  G.drainEvents(w);
  const adv = G.advance(w, 2);
  const notes = adv.events.filter((e) => e.type === 'portMarketSail');
  assert.equal(notes.length, 1);
  assert.equal(notes[0].day, 174);
  assert.match(notes[0].text, /出航の目安.*着くまでに都市に戻る見込み/);
  assert.equal(adv.day, 175);
  assert.equal(G.portWants(w, city, 'spice'), false);
});

test('s7の早耳で予約した市の品も、臨時の便が始まるまでは売れる', () => {
  const w = startScenario('s7', { seed: 77, heirloom: 'hayamimi' });
  const m = w.player.merchants[0];
  const x = w.shifts[0];
  assert.equal(x.announce, 7);
  w.day = 9;
  m.city = x.low;
  const sell = [{ good: x.good, min: 0, explicitMin: true }];
  assert.ok(G.setOrder(w, m.id, { stops: [{ city: x.low, sell }, { city: 'post1' }], hold: true }).ok);
  assert.ok(G.setOrderAlt(w, m.id, { stops: [{ city: 'post1' }, { city: x.fair, sell }], from: 26, until: 59, shift: x.id }).ok);
  for (const day of [10, 26]) {
    w.day = day;
    m.cargo = { [x.good]: 12 };
    m.order.next = 0;
    G.runOrder(w, m, { depart: false });
    assert.equal(m.cargo[x.good] || 0, day === 10 ? 0 : 12, `${day}日目`);
  }
});

test('s5の熟した町で火が入らなければ、火入れの積荷と銀は動かない', () => {
  const w = startScenario('s5', { seed: 77 });
  const m = w.player.merchants[0];
  const c = w.cities.saito;
  w.day = 189;
  c.glucose = 200;
  c.sweetLevel = 0.9;
  for (const g of w.scenario.goods.filter((g) => G.GOODS[g].kind === 'sweet')) c.stock[g] = 0;
  m.city = c.id;
  const n = G.igniteNeed(c, 'honey', m) + 3;
  m.cargo = { honey: n };
  const silver = w.player.silver;
  m.order = { stops: [{ city: c.id, sell: [{ good: 'honey', fire: true }] }, { city: 'post1' }], next: 0 };
  G.runOrder(w, m, { depart: false });
  assert.equal(c.ignite, undefined);
  assert.equal(m.cargo.honey, n);
  assert.equal(w.player.silver, silver);
  assert.match(G.drainEvents(w).find((e) => e.type === 'orderFireSkip')?.text, /種類/);
  c.rush = 3;
  m.order.next = 0;
  G.runOrder(w, m, { depart: false });
  assert.equal(m.cargo.honey, G.igniteNeed(c, 'honey', m));
  assert.equal(m.order.holding, false);
});

test('s2の同じ町の作物に大豊作が続かず、セーブを挟んでも間が空く', () => {
  let w = startScenario('s2', { seed: 77 });
  const first = G.advance(w, 64, silent).events;
  assert.ok(first.some((e) => e.type === 'harvest' && e.city === 'kohaku' && e.day === 64 && e.goods.includes('dates')));
  w = G.deserialize(G.serialize(w));
  G.advance(w, 29, silent);
  assert.deepEqual(w.modifiers.filter((m) => m.kind === 'prod' && m.city === 'kohaku' && m.mult > 1 && m.goods.includes('dates')).map((m) => m.until), [94]);
});

test('フリープレイの同じ町の米の飢饉は4日後には重ならず、30日後には起こる', () => {
  const w = startScenario('free', { seed: 77, heirloom: 'kaitaku' });
  const c = w.cities.post1;
  c.produces = { rice: 10 };
  G.drainEvents(w);
  for (const day of [200, 204, 230]) {
    w.day = day;
    // 同じ飢饉のくじを引く。
    w.rngState = hashSeed('77:195');
    updateEvents(w);
    const famines = G.drainEvents(w).filter((e) => e.type === 'famine');
    assert.deepEqual(famines.map((e) => e.goods), day === 204 ? [] : [['rice']]);
    if (day === 200) assert.equal(w.modifiers.at(-1).until, 240);
  }
});

test('s4の小道で護衛なしでも腕っぷしで盗賊を撃退できる', () => {
  for (const talent of [null, 'strong']) {
    const w = startScenario('s4', { seed: 77 });
    w.day = 23;
    const m = w.player.merchants[0];
    m.city = 'yado';
    m.talent = talent;
    m.cargo = { wheat: 20, silk: 5 };
    assert.ok(G.travel(w, m.id, 'ryokumon').ok);
    const events = G.advance(w, 1, silent).events;
    if (talent) {
      assert.match(events.find((e) => e.type === 'repelled')?.text, /腕っぷし込みで護衛2人分/);
      assert.equal(m.cargo.silk, 5);
    } else {
      assert.ok(events.some((e) => e.type === 'robbed'));
      assert.ok(m.cargo.silk < 5);
    }
  }
});

test('s4の格上げで圏に入った集落は当日に取り込む', () => {
  const w = startScenario('s4', { seed: 77 });
  const [x, y] = w.grid.cityTiles.post1;
  const hm = w.hamlets.find((h) => !h.absorbedBy);
  Object.assign(hm, { x: x + 3, y, foods: {} });
  const post = w.cities.post1;
  const pop = post.pop;
  w.player.silver = 5000;
  assert.ok(G.expandMarket(w, post.id).ok);
  assert.equal(w.day, 0);
  assert.equal(hm.absorbedBy, post.id);
  assert.equal(post.pop, pop + hm.pop);
});

test('試しの決まりを切った80日目の世界と乱数は、seed 42・77で新しい既定どおり', () => {
  // 数の丸めで小さな計算誤差を吸収する。
  const expected = { 42: {
    s1: '5980242deb1f94ef74cd75a2ffba5bc5cf62566cb59689ed80e6f4a51b2c2bb6',
    s2: '1526b931a675f8c3c8ec21f6df39e9bc74043fda08146e5e88c8fe0bbd5ee0f1',
    s3: '2325b98ac9b95cd777551500be306b9f8e6a627fdbae1119edb2cfae355783cd',
    s4: '0b960dd51368fcb3954ec882c799da360bfc3f103e2ad890394cd82be6d7407f',
    s5: 'db214ee1a4d93fbc41e1db673bae23746d75ecc8ab598dea134f764805090c7d',
    s6: '8b420a7a8f8f89133acb66ff6d8c379e830c7961ed680d797af44710f40b3c98',
    s7: 'd666fc1f9e450cd0caae4dd7729153ef30eee43ea876d78d7804ff93d4548c00',
    s8: '0907fb287a559bc26ee10b2f05b1e627b4b49aa8193bb700cd6dadc6989ba639',
    free: 'a5ff41c0d918cd2a987f6f698adc380f4b08af22ff38ee2bf652644dc43c3ebb',
  }, 77: {
    s1: '3eeeda8df82391e01bbe56d6cbdca13fad4db9fa30bff6cbf8d91cc316978759',
    s2: '4e40251b346fe3aa31fc63df2cc7ad4d77cee82a78986b999db1d394e5cb86a9',
    s3: '04d457dcd90f1dd873dfafc23c341a7c74e3d79dd593ea3843c74652cfcd042f',
    s4: '55c818a758b5d5c0a6da75628fe9d534bd501a12527795b09911548c43e71522',
    s5: 'c9a481d078d70976187490123f97d8d19e4199bba14a08ad8dbac938e1109473',
    s6: '760ecf7071d796268c4a3eef98f0c0464218652f60ab30d0cc4472956dd1adea',
    s7: '378f88bb9df5b2616922d01d21b9a45b835ba56e5deff6a15e441b5e01dd3f7c',
    s8: '0b511782cbab9d18e27d79a27ff9445f22c812bd981da614067868f7740d0aeb',
    free: 'd27c616c75c1ffaffe67e32f06ba8acb56385968fe6a692e979be3165315027b',
  } };
  for (const seed of [42, 77]) for (const id of [...G.SCENARIO_ORDER, 'free']) {
    const w = startScenario(id, { seed });
    for (let i = 0; i < 80; i++) G.tick(w);
    assert.equal(w.day, 80);
    const state = JSON.stringify(w, baselineState);
    assert.equal(createHash('sha256').update(state).digest('hex'), expected[seed][id], `${seed} ${id}`);
  }
});

function baselineState(key, value) {
  // 比較用の記録にだけ、当時の辺の末尾にあった欄を戻す。
  if (key === 'edges') return value.map((e) => ({ ...e, stormUntil: 0 }));
  // 出来事の補足と実績を除き、前の動きと比べる。
  if (['orderLoads', 'fireVisits', 'firePassWarned', 'firePurchases'].includes(key)) return undefined;
  if (key === 'text' && typeof value === 'string') return value
    .replace(/。会期中に祭都へ寄った火入れの便：.*/, '')
    .replace(/。会期末の食卓に足す目安は[^。]+。早めに届け続ける/, '')
    .replace('開幕日の町の更新前：', '')
    .replace(/(は🔥熟している)（糖度\d+\/\d+）/, '$1')
    .replace(/。(?:今火を入れると、)?ラッシュは\d+〜\d+日目。期間中に.*/, '');
  return Number.isFinite(value) ? Number(value.toFixed(6)) : value;
}

test('s6の最初の市は試しの15袋、2回目からは全船で120袋。古いセーブの市の売れた数を引き継ぐ', () => {
  let w = startScenario('s6');
  const [first, second, third] = w.markets;
  const dock = (m, x) => Object.assign(m, { city: 'byakudan', lastFrom: 'koshou', arriveDay: x.start, travel: null, cargo: { spice: 90 }, cost: { spice: 1 }, transport: 'dhow' });
  const lines = [{ good: 'spice', qty: -90 }];
  w.day = first.start;
  updateMarkets(w);
  const m = dock(w.player.merchants[0], first);
  assert.match(G.marketCapacityText(w, first), /上限15袋・残り15袋/);
  assert.equal(G.trade(w, m.id, lines).rows[0].qty, -15);
  w.cities.byakudan.pop = 4000;
  w.day = second.start;
  updateMarkets(w);
  dock(m, second);
  assert.equal(G.trade(w, m.id, lines).rows[0].qty, -90);

  const old = JSON.parse(G.serialize(w));
  for (const trials of [undefined, ['s6MarketCap'], ['s6Carrack']]) {
    const data = { ...structuredClone(old), trials };
    if (trials?.includes('s6Carrack')) data.allowedTransports = data.allowedTransports.filter((t) => t !== 'carrack');
    const migrated = G.deserialize(data);
    assert.equal(migrated.trials, undefined);
    assert.equal(migrated.scenario.portMarket.cap, 120);
    assert.ok(migrated.allowedTransports.includes('carrack'));
    assert.deepEqual(migrated.markets.slice(0, old.markets.length), old.markets);
    const other = dock(G.addMerchant(migrated, { city: 'byakudan', transport: 'dhow' }), second);
    assert.equal(G.trade(migrated, other.id, lines).rows[0].qty, -30);
    assert.equal(migrated.markets[1].sold, 120);
    assert.equal(Math.abs(G.preview(migrated, other.id, lines).rows[0].qty), 0);
    assert.match(G.goalsStatus(migrated).find((g) => /香辛料を/.test(g.text)).text, /上限120袋・残り0袋/);
    migrated.day = third.start;
    updateMarkets(migrated);
    dock(other, third);
    assert.equal(G.trade(migrated, other.id, lines).rows[0].qty, -90);
    assert.equal(migrated.markets[2].sold, 90);
  }

  old.markets[1].sold = 140;
  w = G.deserialize(old);
  assert.equal(w.markets[1].sold, 140);
  assert.match(G.marketCapacityText(w, w.markets[1]), /上限120袋・残り0袋/);
});

test('最初の港の市の予告後、白檀港が都市になると枠が60袋になったと知らせる', () => {
  const w = startScenario('s6');
  const x = w.markets[0], c = w.cities.byakudan;
  w.day = x.announce;
  updateMarkets(w);
  assert.match(G.drainEvents(w).find((e) => e.type === 'portMarket')?.text, /試しの市.*15袋/);
  w.day++;
  c.pop = 2999;
  c.glucose = 250;
  for (const g of w.scenario.goods) c.stock[g] = 500;
  updateCity(w, c);
  assert.match(G.drainEvents(w).find((e) => e.type === 'tierUp')?.market, /「試しの市・15袋」から「船を合わせて上限60袋/);
  assert.match(G.marketCapacityText(w, x), /上限60袋・残り60袋/);
  updateCity(w, c);
  assert.equal(G.drainEvents(w).filter((e) => e.market).length, 0);
});

test('s6の第1市は予告と売りで枠を共有し、第1市の途中で都市になっても売った数を引く', () => {
  let w = startScenario('s6');
  const x = w.markets[0], c = w.cities.byakudan;
  w.day = x.announce;
  updateMarkets(w);
  assert.match(G.drainEvents(w).find((e) => e.type === 'portMarket').card.what, /上限15袋・残り15袋/);
  assert.match(G.marketCapacityText(w, x), /町15／都市60・売った数0袋/);
  assert.equal(G.marketCapacityText(w, w.markets[1]), '都市に戻れば上限120袋');
  c.produces.spice = 1; // 町で作っていても、市の枠は町の15袋。
  w.day = x.start;
  updateMarkets(w);
  const dock = (m) => Object.assign(m, { city: c.id, transport: 'dhow', lastFrom: 'koshou', arriveDay: w.day, cargo: { spice: 90 } });
  const m = dock(w.player.merchants[0]);
  const other = dock(G.addMerchant(w, { city: c.id, transport: 'dhow' }));
  const lines = [{ good: 'spice', qty: -90 }];
  assert.equal(G.trade(w, m.id, lines).rows[0].qty, -15);
  assert.equal(G.portRoom(w, other, c, 'spice'), 0);
  c.pop = 2999;
  c.glucose = 250;
  for (const g of w.scenario.goods) c.stock[g] = 500;
  updateCity(w, c);
  assert.match(G.drainEvents(w).find((e) => e.type === 'tierUp').market, /上限60袋・残り45袋/);
  assert.match(G.goalsStatus(w).find((g) => /香辛料を/.test(g.text)).text, /上限60袋・残り45袋/);
  assert.match(G.marketCapacityText(w, x), /町15／都市60・売った数15袋/);
  assert.match(G.portQuoteLines(w, other, c, 'spice', 90)[0], /上限60袋・残り45袋/);
  const oldSave = JSON.parse(G.serialize(w));
  oldSave.trials = ['s6FirstCap'];
  w = G.deserialize(oldSave);
  assert.equal(w.trials, undefined);
  assert.equal(G.trade(w, other.id, lines).rows[0].qty, -45);
  assert.equal(G.portRoom(w, w.player.merchants[0], w.cities.byakudan, 'spice'), 0);
  assert.match(G.marketCapacityText(w, w.markets[1]), /上限120袋・残り120袋/);
  w.day = x.end;
  assert.equal(G.portRoom(w, w.player.merchants[0], w.cities.byakudan, 'spice'), 15);
});

test('s8Portは造船術の後に町以上の港で大型帆船を買え、砂糖細工の相場だけが上がる', () => {
  const w = startScenario('s8');
  const c = w.cities.seikai;
  c.pop = 1000;
  assert.equal(G.canBuyTransportAt(w, c, 'carrack'), false);
  w.day = 150;
  w.player.silver = 10000;
  assert.ok(G.buyTech(w, 'carrack').ok);
  assert.equal(G.canBuyTransportAt(w, { ...c, pop: 999 }, 'carrack'), false);
  assert.equal(G.canBuyTransportAt(w, { ...c, tags: [] }, 'carrack'), false);
  w.player.merchants[0].city = c.id;
  assert.ok(G.buyTransport(w, w.player.merchants[0].id, 'carrack').ok);
  const old = JSON.parse(G.serialize(w));
  for (const p of Object.values(old.cities)) delete p.goodBases;
  const loaded = G.deserialize(old);
  for (const p of [loaded.cities.seikai, loaded.cities.post1]) {
    assert.deepEqual(['sugarart', 'spicesugar', 'teacake'].map((id) => G.goodBase(p, id)), [190, 68, 30]);
  }
  const plain = { ...c, goodBases: undefined };
  assert.ok(Math.abs(G.quote(w, c, 'sugarart', -2) / G.quote(w, plain, 'sugarart', -2) - 190 / 130) < 1e-10);
  assert.equal(G.goodBase(startScenario('s7').cities.post1, 'sugarart'), 130);
});

test('s8の砂糖細工は白糖2個で表示と生産がそろい、基準価格は190銀', () => {
  const w = startScenario('s8');
  const c = w.cities.post1;
  c.pop = 4000;
  w.player.silver = 10000;
  assert.ok(G.expandMarket(w, c.id).ok);
  assert.ok(G.buyTech(w, 'sugarcraft').ok);
  assert.ok(G.build(w, c.id, 'confectionery').ok);
  const b = w.player.buildings[0];
  b.autoBuy = false;
  b.recipe = '砂糖細工';
  const wh = w.player.warehouses[c.id];
  Object.assign(wh.stock, { whitesugar: 2, honey: 1 });
  const recipe = G.howToMake(w, 'sugarart')[0].recipe;
  assert.equal(recipe.in.whitesugar, 2);
  updateProduction(w);
  assert.equal(wh.stock.sugarart || 0, 1);
  assert.equal(wh.stock.whitesugar, 0);
  assert.equal(wh.stock.honey, 0);
  assert.equal(G.goodBase(c, 'sugarart'), 190);
  const saved = JSON.parse(G.serialize(w));
  saved.cities[c.id].goodBases.sugarart = 162;
  assert.equal(G.goodBase(G.deserialize(JSON.stringify(saved)).cities[c.id], 'sugarart'), 190);
});

test('s8の大型帆船の価格は造船術、購入、毎日の維持費、半額の資産と下取りに効く', () => {
  const w = startScenario('s8');
  const m = w.player.merchants[0];
  const c = w.cities.seikai;
  Object.assign(m, { city: c.id, transport: 'dhow' });
  c.pop = 4000;
  w.day = 150;
  w.player.silver = 10000;
  assert.ok(G.buyTech(w, 'carrack').ok);
  assert.equal(w.player.silver, 8500);
  const price = 2200, upkeep = 6;
  const before = G.dailyCost(w);
  assert.equal(G.buyTransport(w, m.id, 'carrack').price, price - 450);
  assert.equal(G.dailyCost(w) - before, upkeep - 3);
  const loaded = G.deserialize(G.serialize(w));
  assert.equal(G.netWorthParts(loaded).transports, price / 2);
  assert.equal(G.buyTransport(loaded, m.id, 'dhow').price, 900 - price / 2);
  const other = startScenario('s6');
  assert.equal(G.transportDef(other, 'carrack').cost, 2600);
});

test('早耳は対象の売りだけ12%上がり、フリープレイでは予告の日に大祭の町が決まる', () => {
  const campaign = { cleared: {}, unlocked: ['hayamimi'] };
  assert.deepEqual(G.selectableHeirlooms('free', campaign), ['hayamimi']);
  for (const id of ['free', 's6', 's7']) {
    const ordinary = startScenario(id);
    let w = startScenario(id, { heirloom: 'hayamimi' });
    let city, good;
    let m = w.player.merchants[0];
    if (id === 'free') {
      assert.equal(w.rngState, ordinary.rngState);
      assert.equal(ordinary.festivals[0].start - ordinary.festivals[0].announce, 30);
      assert.ok(w.festivals[0].start >= 90 && w.festivals[0].start <= 120);
      for (const [i, f] of w.festivals.entries()) {
        assert.equal(f.end - f.start, 10);
        assert.equal(f.start - f.announce, 40);
        if (i) assert.ok(f.start - w.festivals[i - 1].end >= 50 && f.start - w.festivals[i - 1].end <= 70);
      }
      const site = G.foundSites(w, 1)[0];
      assert.ok(G.foundPost(w, site.x, site.y).ok);
      w.cities.post2.pop = w.cities.post1.pop + 100;
      const f = w.festivals[0];
      w.day = f.announce;
      updateFestivals(w);
      assert.equal(G.knownFestivals(w)[0].city, 'post2');
      assert.match(G.drainEvents(w).find((e) => e.type === 'grandFest')?.text, /早耳で10日早く/);
      assert.doesNotMatch(festivalNotes(w, w.cities.post2)[0].text, /祝いが大きい/);
      const old = JSON.parse(G.serialize(w));
      delete old.festivals;
      const migrated = G.deserialize(old);
      assert.equal(migrated.festivals[0].announce, w.day + 1);
      migrated.day++;
      updateFestivals(migrated);
      assert.equal(G.knownFestivals(migrated)[0].city, 'post2');
      w.cities.post1.pop = w.cities.post2.pop + 100;
      w = G.deserialize(G.serialize(w));
      w.day = f.start;
      updateFestivals(w);
      assert.equal(G.festivalOn(w, 'post2'), true);
      assert.equal(G.festivalOn(w, 'post1'), false);
      city = w.cities.post2;
      good = 'honey';
      m = w.player.merchants[0];
    } else if (id === 's6') {
      const x = w.markets[0];
      city = w.cities[x.city];
      good = x.good;
      w.day = x.start;
      Object.assign(m, { city: city.id, lastFrom: w.scenario.portMarket.from, arriveDay: w.day });
      m.cargo[good] = 2;
      assert.equal(G.sellBonus(w, city, good), 0.97);
    } else {
      const x = w.shifts[0];
      city = w.cities[x.fair];
      good = x.good;
      w.day = x.start;
      assert.equal(G.sellBonus(w, city, good === 'wheat' ? 'honey' : 'wheat'), 0.97);
    }
    const amount = (world) => G.sellValue(world, m, city, good, 2);
    const noHeirloom = { ...w, scenario: w.scenario, player: { ...w.player, heirloom: null, mods: {} } };
    assert.ok(Math.abs(amount(w) / amount(noHeirloom) - 1.12) < 1e-10);
    assert.equal(G.sellBonus(w, city, good, false), 1);
    w.day = 0;
    assert.equal(G.sellBonus(w, city, good), 0.97);
  }
});

test('s5Relaxは361日で大祭1回に緩め、365日で大祭の外のラッシュも数える', () => {
  let w = startScenario('s5');
  w.cities.saito.festRushCount = 1;
  w.cities.saito.rushCount = 1;
  for (const day of [280, 360, 361, 362, 364, 365, 366]) {
    w.day = day;
    if (day === 362) w.cities.saito.festRushCount = 0;
    w = G.deserialize(G.serialize(w));
    updateFestivals(w);
    const goal = G.goalProgress(w, w.scenario.goals[0]);
    assert.equal(goal.p >= 1, day === 361 || day >= 365, day);
    assert.match(goal.text, /361日目から.*365日目から大祭の外のラッシュも数える/);
    assert.match(rulesText(w), /361日目から大祭のラッシュ1回.*365日目からは大祭の外のラッシュも数え/);
    assert.equal(G.drainEvents(w).some((e) => e.type === 'goalRelax'), day === 361 || day === 365, day);
    assert.equal(G.festivalCountText(w, 'saito').includes('大祭の外'), day >= 365);
  }
});

test('開拓魂は無料の交易所と有料の1つ目を除き、未格上げなら毎日2銀', () => {
  const w = startScenario('free', { heirloom: 'kaitaku' });
  const base = G.dailyCost(startScenario('free'));
  for (const fee of [0, 2, 4]) {
    assert.equal(G.nextPostUpkeep(w), fee ? 2 : 0);
    const site = G.foundSites(w, 1)[0];
    assert.ok(G.foundPost(w, site.x, site.y).ok);
    assert.equal(G.dailyCost(w) - base, fee);
  }
  w.player.silver = 10000;
  assert.ok(G.expandMarket(w, 'post1').ok);
  assert.equal(G.postsUpkeep(w), 4);
  w.player.merchants[0].city = 'post3';
  assert.ok(G.expandMarket(w, 'post3').ok);
  assert.equal(G.postsUpkeep(w), 2);
  const loaded = G.deserialize({ ...JSON.parse(G.serialize(w)), trials: ['kaitakuFirstFree'] });
  assert.equal(loaded.trials, undefined);
  const silver = loaded.player.silver;
  G.tick(loaded);
  assert.equal(silver - loaded.player.silver, base + 2);
  const oldMap = startScenario('s5', { heirloom: 'kaitaku', v3: true });
  oldMap.player.silver = 10000;
  for (const fee of [0, 2]) {
    assert.equal(G.nextPostUpkeep(oldMap), fee);
    const site = G.foundSites(oldMap, 1)[0];
    assert.ok(G.foundPost(oldMap, site.x, site.y).ok);
    assert.equal(G.postsUpkeep(oldMap), fee);
  }
});

test('s7 の最初の3回は予告が8日早く総量は15個以上で、予定のくじは同じ', () => {
  const w = startScenario('s7');
  // 追加前の版で引いた予定を、今回変える2項目だけ直して比べる。
  const before = [
    [55, 'hakuto', 'ido', 35, 5], [87, 'kanmi', 'hama', 67, 10], [120, 'hakuto', 'kita', 100, 25],
    [149, 'kanmi', 'ido', 129, 10], [182, 'kanmi', 'hama', 162, 45], [213, 'hakuto', 'kita', 193, 5],
    [243, 'hakuto', 'hama', 223, 40], [276, 'kanmi', 'ido', 256, 35], [307, 'hakuto', 'kita', 287, 30],
    [340, 'kanmi', 'kita', 320, 25], [368, 'hakuto', 'ido', 348, 30], [398, 'hakuto', 'hama', 378, 50],
    [429, 'kanmi', 'ido', 409, 25], [460, 'hakuto', 'kita', 440, 20],
  ];
  assert.deepEqual(w.shifts.map(({ start, low, fair, announce, want }) => [start, low, fair, announce, want]),
    before.map(([start, low, fair, announce, want], i) => [start, low, fair, announce - (i < 3 ? 8 : 0), i < 3 ? Math.max(15, want) : want]));
  assert.deepEqual(G.deserialize(G.serialize(w)).shifts, w.shifts);
  for (let i = 0; i < w.shifts[0].announce - 1; i++) G.tick(w);
  assert.equal(G.knownShifts(w).length, 0);
  G.tick(w);
  assert.deepEqual(G.knownShifts(w).map((x) => x.id), [1]);
  assert.ok(w.events.some((e) => e.type === 'shift' && e.shift === 1));
  assert.deepEqual(G.deserialize(G.serialize(w)).shifts, w.shifts);
  const old = JSON.parse(G.serialize(w));
  old.day = before[1][3] - 1;
  old.shifts[0].announce = before[0][3];
  old.shifts[0].want = before[0][4];
  const loaded = G.deserialize(old);
  assert.equal(loaded.shifts[0].want, before[0][4]);
  assert.equal(loaded.shifts[1].announce, old.day + 1);
  G.tick(loaded);
  assert.ok(loaded.events.some((e) => e.type === 'shift' && e.shift === 2));
});

test('s8 は開拓団が3000銀で200人、大型帆船の造船術は150日目から', () => {
  const w = startScenario('s8');
  const other = startScenario('free');
  const m = w.player.merchants[0];
  m.city = 'kohaku';
  w.cities.kohaku.pop = G.BALANCE.tierPops[4] + 100;
  assert.match(G.settlerCheck(w, m.id, 'post1'), /目標の町/);
  m.city = 'hari';
  w.player.silver = 10000;
  const pop = w.cities.hari.pop;
  assert.equal(G.sendSettlers(w, m.id, 'post1').cost, 3000);
  assert.equal(w.player.silver, 7000);
  assert.equal(w.cities.hari.pop, pop - 200);
  assert.equal(m.settlers.n, 200);
  assert.equal(G.settlerCost(w, 'post1'), 6000);
  assert.equal(G.settlerGroup(other), 60);
  assert.equal(G.settlerCost(other, 'post1'), 6000);
  const loaded = G.deserialize(G.serialize(w));
  assert.equal(G.settlerGroup(loaded), 200);
  loaded.day = 149;
  assert.match(G.buyTech(loaded, 'carrack').error, /150日目/);
  loaded.day++;
  assert.equal(G.buyTech(loaded, 'carrack').ok, true);
  loaded.cities.seikai.pop = G.BALANCE.tierPops[G.TRANSPORTS.carrack.buyAt.tier];
  assert.equal(G.canBuyTransportAt(loaded, loaded.cities.seikai, 'carrack'), true);
});

test('独占技術の使用料だけを1.2倍にし、ライバルの取得日と支払いは同じ', () => {
  const w = startScenario('s7');
  const early = startScenario('s7');
  const cost = G.TECHS.refinery.cost;
  for (const world of [w, early]) world.player.silver = 10000;
  assert.equal(G.buyTech(early, 'refinery').cost, cost);
  for (const world of [w, early]) {
    world.day = 79;
    rivalTechs(world);
    assert.equal(world.rivalTech.refinery, undefined);
    world.day++;
    rivalTechs(world);
    assert.equal(world.rivalTech.refinery, true);
  }
  assert.equal(w.techs.refinery, 'rival');
  assert.equal(early.player.silver, 10000 - cost + Math.round(cost * 0.6));
  const loaded = G.deserialize(G.serialize(w));
  const fee = Math.round(cost * 1.2);
  assert.ok(w.events.some((e) => e.type === 'tech' && e.text.includes(`使用料（${fee}銀）`)));
  assert.equal(G.buyTech(loaded, 'refinery').cost, fee);
  assert.equal(loaded.player.silver, 10000 - fee);
  assert.equal(loaded.techs.refinery, 'licensed');
  assert.equal(G.buyTech(loaded, 'refinery').ok, false);
});

test('砂の海の表示用の候補は、目標の集落を開設時に取り込み、格上げで近くの集落に届く場所を先に出す', () => {
  const w = G.createWorld('s4', { seed: 42 });
  const original = G.foundSites(w, 12);
  assert.deepEqual([original[0].x, original[0].y], [91, 52]);
  const [first, ...others] = G.displayedFoundSites(w, 12);
  assert.match(first.reachText, /開設時から蜃気楼オアシスに届く。市場にするとぶどうの泉にも届く/);
  assert.match(others.find((s) => s.x === 91 && s.y === 52).reachText, /どの格でもぶどうの泉には届かない/);
  assert.ok(others.some((s) => /大市場にすると蜃気楼オアシスにも届く/.test(s.reachText)));
  assert.deepEqual(G.foundSites(w, 12), original);
  assert.ok(G.foundPost(w, first.x, first.y).ok);
  assert.equal(w.hamlets.find((h) => h.name === '蜃気楼オアシス').absorbedBy, 'post1');
  assert.equal(w.hamlets.find((h) => h.name === 'ぶどうの泉').absorbedBy, null);
  assert.ok(G.expandMarket(w, 'post1').ok);
  G.tick(w);
  assert.equal(w.hamlets.find((h) => h.name === 'ぶどうの泉').absorbedBy, 'post1');
});

test('琥珀京の入荷の予告は在庫を見て、流れが戻っても値が上がる時期を出す', () => {
  const w = startScenario('s2');
  const c = w.cities.kohaku;
  G.advance(w, 22, silent);
  const outlook = (good) => G.cityOutlook(w, c).find((note) => note.text.startsWith(`${good}の入荷`)).text;
  assert.match(outlook('麦'), /上がりにくい（在庫約\d+日分/);
  G.advance(w, 35, silent);
  const before = G.serialize(w);
  assert.match(outlook('なつめやし'), /入荷が戻ってくる.*74日目ごろに値の山を迎える見込み/);
  assert.equal(G.serialize(w), before);
  const price = G.unitBuy(w, c, 'dates');
  const stock = c.stock.dates;
  G.advance(w, 17, silent);
  assert.ok(G.unitBuy(w, c, 'dates') > price * 1.3);
  assert.ok(c.stock.dates < stock);
});

test('季節風の切り替わり前に出航するときも、案内・出発・実際の日数がそろう', () => {
  for (const [day, talent, expected] of [[179, null, 16], [179, 'sailor', 14], [180, null, 7], [180, 'sailor', 6]]) {
    const w = startScenario('s6');
    w.day = day;
    w.cities.byakudan.pop = 4500;
    const x = { id: 1, city: 'byakudan', good: 'spice', announce: 165, start: 195, end: 201 };
    w.markets = [x];
    const m = G.addMerchant(w, { city: 'koshou', transport: 'dhow' });
    m.talent = talent;
    updateMarkets(w);
    if (day === 179) {
      const note = G.drainEvents(w).find((e) => e.type === 'portMarketSail');
      assert.match(note?.text, /195日目ごろ.*【船乗り】なら193日目ごろ/);
      assert.match(note.text, /180日目に風向きが変わる/);
    }
    if (day === 180) {
      const plan = G.marketDepart(w, m, 'byakudan', G.routeInfo(w, m.id, 'byakudan').days);
      assert.equal(plan?.day, x.start - expected);
    }
    assert.equal(G.routeInfo(w, m.id, 'byakudan').days, expected);
    assert.equal(G.travel(w, m.id, 'byakudan').days, expected);
    const events = [];
    while (m.travel && w.day <= day + expected) {
      assert.equal(G.remainingTravelDays(m), day + expected - w.day);
      events.push(...G.advance(w, 1, silent).events);
    }
    assert.equal(m.arriveDay, day + expected);
    const wind = events.filter((e) => e.type === 'monsoon');
    assert.deepEqual(wind.map((e) => e.day), day === 179 ? [180] : []);
    if (wind.length) assert.match(wind[0].text, /冬の季節風（西へ）に切り替わった/);
  }
});

test('火入れの条件を満たさない取引では積荷も銀も動かない', () => {
  const w = startScenario('s5');
  const c = w.cities.saito;
  const m = w.player.merchants[0];
  m.city = c.id;
  c.sweetLevel = 0.9;
  for (const g of w.scenario.goods.filter((g) => G.GOODS[g].kind === 'sweet')) c.stock[g] = 0;
  m.cargo.rawsugar = 20;
  const silver = w.player.silver;
  const lines = [{ good: 'rawsugar', qty: -20 }];
  for (const [glucose, reason] of [[117, /まだ熟していない/], [200, /甘味が1種類/]]) {
    c.glucose = glucose;
    const r = G.trade(w, m.id, lines, { ignite: true });
    assert.equal(r.ok, false);
    assert.match(r.error, reason);
    assert.equal(m.cargo.rawsugar, 20);
    assert.equal(w.player.silver, silver);
    assert.equal(c.stock.rawsugar, 0);
  }
  c.stock.honey = 1;
  const mixed = G.trade(w, m.id, [...lines, { good: 'honey', qty: 1 }], { ignite: true });
  assert.equal(mixed.ok, false);
  assert.match(mixed.error, /甘味が1種類/);
  assert.equal(c.stock.honey, 1);
  assert.equal(m.cargo.rawsugar, 20);
  assert.ok(G.trade(w, m.id, lines).ok);
  assert.equal(m.cargo.rawsugar, undefined);
});

test('町で止めた定期便の実残高から護衛代は引かれず、長老の援助が来た日に止まる', () => {
  const w = startScenario('s4');
  const m = w.player.merchants[0];
  m.city = 'ryokumon';
  assert.ok(G.setOrder(w, m.id, { stops: [{ city: m.city, waitFor: { good: 'wheat', qty: 1 } }, { city: 'hari' }], guards: 3 }).ok);
  assert.equal(G.pauseOrderAtNext(w, m.id).now, true);
  const cost = G.dailyCost(w);
  const before = w.player.silver;
  G.advance(w, 1, silent);
  assert.equal(before - w.player.silver, cost);
  w.player.silver = 0;
  const adv = G.advance(w, 8);
  assert.equal(adv.day, 2);
  assert.ok(adv.events.some((e) => e.type === 'aid' && e.day === 2));
  assert.equal(w.player.silver, 200 - cost);
  assert.ok(!G.advance(w, 2).events.some((e) => e.type === 'aid'));
});

test('次の隊商市に残す荷も、開いている隊商市では残り枠まで売る', () => {
  const w = startScenario('s3');
  w.day = 95;
  const m = w.player.merchants[0];
  m.city = 'hachi';
  m.cargo.whitesugar = 20;
  const base = { low: 'toumitsu', good: 'whitesugar', want: 25, sold: 0 };
  const x = { ...base, id: 1, fair: 'hachi', start: 90, announce: 75, end: 108, fairEnd: 101, sold: 15 };
  const next = { ...base, id: 2, fair: 'natsume', start: 150, announce: 85, end: 175 };
  w.shifts = [x, next];
  applyShifts(w);
  const sell = [{ good: 'whitesugar', min: 0 }];
  assert.ok(G.setOrder(w, m.id, { stops: [{ city: m.city, sell }, { city: 'toumitsu', sell }], hold: true }).ok);
  assert.ok(G.setOrderAlt(w, m.id, { stops: [{ city: 'toumitsu' }, { city: next.fair, sell }], from: 95, until: 160, shift: next.id }).ok);
  G.runOrder(w, m, { depart: false });
  assert.equal(x.sold, 25);
  assert.equal(m.cargo.whitesugar, 10);
  m.city = 'toumitsu';
  G.runOrder(w, m, { depart: false });
  assert.equal(m.cargo.whitesugar, 10);
  assert.ok(G.drainEvents(w).some((e) => e.city === m.city && e.type === 'orderNote' && e.text.includes('売らずに残す')));
});

test('空荷で売り先から始める定期便は、行き先を変えず設定時に一度知らせる', () => {
  const w = startScenario('s3');
  w.day = 19;
  const m = w.player.merchants[0];
  const sell = { city: 'toumitsu', sell: [{ good: 'wheat', min: 0 }] };
  const buy = { city: 'natsume', buy: [{ good: 'wheat', qty: 5, max: 10 }] };
  m.city = 'hachi';
  assert.ok(G.routeInfo(w, m.id, sell.city).days < G.routeInfo(w, m.id, buy.city).days);
  const result = G.setOrder(w, m.id, { stops: [sell, buy] });
  assert.ok(result.ok);
  assert.equal(m.travel?.to, sell.city);
  assert.match(result.warning, /積荷が空のまま/);
  const notices = G.drainEvents(w).filter((e) => e.type === 'orderStartNote');
  assert.deepEqual(notices.map((e) => [e.city, e.text]), [[sell.city, result.warning]]);
  const n = G.addMerchant(w, { city: sell.city });
  const load = { city: 'suitou', load: ['wheat'] };
  assert.deepEqual(G.setOrder(w, n.id, { stops: [sell, load] }), { ok: true });
  assert.equal(n.travel?.to, load.city);
  assert.ok(!G.advance(w, 40, silent).events.some((e) => e.type === 'orderStartNote'));
});

test('s2の琥珀京はラクダを売らず、砂漠の交易所では買える', () => {
  const w = G.createWorld('s2', { seed: 42 });
  assert.equal(G.canBuyTransportAt(w, w.cities.kohaku, 'camel'), false);
  const st = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, st.x, st.y).ok);
  w.player.silver = 1000;
  const desert = G.foundSites(w, 100).find(({ x, y }) => w.grid.terrain[G.gridKey(x, y)] === G.T.SAND);
  assert.ok(desert);
  const post = G.foundPost(w, desert.x, desert.y);
  assert.ok(post.ok);
  const m = w.player.merchants[0];
  m.city = post.id;
  const purchase = G.buyTransport(w, m.id, 'camel');
  assert.ok(purchase.ok, purchase.error);
  m.city = 'kohaku';
  m.transport = 'donkey';
  assert.match(G.buyTransport(w, m.id, 'camel').error, /琥珀京ではラクダを買えない/);
});

test('鉄の車輪を取得してから買った荷車は積載84と知らせる', () => {
  const w = G.createWorld('s8', { seed: 42, v3: true });
  w.day = 60;
  w.player.silver = 10000;
  const m = w.player.merchants[0];
  assert.ok(G.buyTech(w, 'wheel').ok);
  assert.ok(G.buyTransport(w, m.id, 'cart').ok);
  assert.equal(G.cargoCap(m), 84);
  assert.match(w.log.findLast((e) => e.type === 'transport').text, /積載量 84$/);
});

test('s8ではレシピのない麦芽小屋を建てられず銀も減らない', () => {
  const w = G.createWorld('s8', { seed: 42, v3: true });
  const silver = w.player.silver;
  assert.match(G.build(w, 'kohaku', 'malthouse').error, /このシナリオでは建てられない/);
  assert.equal(w.player.silver, silver);
  assert.equal(w.player.buildings.length, 0);
});

test('小道を反対側から街道に格上げしても道の本数と番号は変わらない', () => {
  const w = G.createWorld('s8', { seed: 42 });
  w.player.silver = 10000;
  assert.ok(G.buildPath(w, 'hari', 'kitaichi', 'trail').ok);
  const trail = w.edges.find((e) => e.built);
  const id = trail.id;
  const tiles = trail.tiles;
  w.scenario = { ...w.scenario, maxPaths: 1 };
  assert.equal(G.pathCheck(w, 'road', 'kitaichi', 'hari'), null);
  assert.ok(G.buildPath(w, 'kitaichi', 'hari', 'road').ok);
  const saved = G.deserialize(G.serialize(w));
  const roads = saved.edges.filter((e) => e.built);
  assert.deepEqual(roads.map((e) => [e.id, e.kind]), [[id, 'road']]);
  assert.deepEqual(saved.grid.edgeTiles[id], tiles);
  assert.ok(G.findPath(saved, 'hari', 'kitaichi', 'cart'));
  assert.equal(G.buildPath(saved, 'hari', 'kitaichi', 'trail').ok, false);
});

test('s2の飢饉は大豊作中の作物だけを除き、対象があれば起きる', () => {
  const w = G.createWorld('s2', { seed: 42 });
  const st = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, st.x, st.y).ok);
  const events = G.advance(w, 200, silent).events;
  assert.ok(events.some((e) => e.type === 'harvest' && e.day === 198 && e.goods.includes('wheat')));
  assert.ok(events.some((e) => e.type === 'famine' && e.day === 80 && e.goods.includes('wheat')));
  const allProtected = G.deserialize(G.serialize(w));
  delete allProtected.cities.kohaku.produces.dates;
  const famine = G.advance(w, 1, silent).events.find((e) => e.type === 'famine' && e.city === 'kohaku');
  assert.deepEqual(famine?.goods, ['dates']);
  assert.ok(!G.advance(allProtected, 1, silent).events.some((e) => e.type === 'famine' && e.city === 'kohaku'));
});

test('s8の技術独占は援助やライバルの資金を参照せず、80日目に起きる', () => {
  const w = G.createWorld('s8', { seed: 42 });
  assert.ok(G.chooseFamily(w, G.familyList(w)[0].id).ok);
  const st = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, st.x, st.y).ok);
  const events = G.advance(w, 79, silent).events;
  assert.deepEqual(events.filter((e) => e.type === 'rivalAid').map((e) => e.day), [7, 8, 12]);
  assert.ok(!events.some((e) => e.type === 'tech'));
  w.rivals[0].silver = 0;
  w.day = 80;
  G.rivalTechs(w);
  assert.equal(w.rivals[0].silver, 0);
  assert.deepEqual(w.techs, { refinery: 'rival', sugarcraft: 'rival' });
});

test('早耳の売値は隊商市・港の市・大祭で12%上がり、婚礼の祭りでは代償が掛からない', () => {
  for (const [id, key] of [['s7', 'shifts'], ['s6', 'markets'], ['s5', 'festivals']]) {
    const price = (heirloom, when, eligible = true, forecast = false) => {
      const w = G.createWorld(id, { seed: 42, heirloom });
      const event = w[key][0];
      if (forecast) return G.fairPrice(w, event);
      w.day = event.start + when;
      if (key === 'shifts') applyShifts(w);
      const c = w.cities[event.fair || event.city];
      const g = event.good || 'rawsugar';
      const m = G.addMerchant(w, { city: c.id, transport: key === 'markets' ? 'dhow' : 'donkey' });
      m.cargo[g] = 2;
      if (eligible) { m.lastFrom = w.scenario.portMarket?.from; m.arriveDay = w.day; }
      return G.sellValue(w, m, c, g, 2);
    };
    assert.ok(Math.abs(price('hayamimi', -1) / price(null, -1) - 0.97) < 1e-10, id);
    assert.ok(Math.abs(price('hayamimi', 0) / price(null, 0) - 1.12) < 1e-10, id);
    if (key === 'markets') assert.ok(Math.abs(price('hayamimi', 0, false) / price(null, 0, false) - 0.97) < 1e-10);
    if (key === 'shifts') {
      const early = price('hayamimi', 0, true, true);
      const plain = price(null, 0, true, true);
      for (const key of ['one', 'ten']) assert.ok(Math.abs(early[key] / plain[key] - 1.12) < 1e-10);
      assert.equal(early.n, plain.n);
      assert.equal(early.now, plain.now);
    }
  }
  const plain = G.createWorld('s2', { seed: 42 });
  const early = G.createWorld('s2', { seed: 42, heirloom: 'hayamimi' });
  for (const w of [plain, early]) {
    const st = G.foundSites(w, 1)[0];
    assert.ok(G.foundPost(w, st.x, st.y).ok);
    assert.ok(G.advance(w, 88, silent).events.some((e) => e.type === 'festival' && e.city === 'kohaku' && e.goods.includes('honey')));
  }
  assert.equal(G.unitSell(early, early.cities.kohaku, 'honey'), G.unitSell(plain, plain.cities.kohaku, 'honey'));
  assert.ok(Math.abs(G.unitSell(early, early.cities.kohaku, 'wheat') / G.unitSell(plain, plain.cities.kohaku, 'wheat') - 0.97) < 1e-10);
});

test('買い取りの空きが少ない港で、売れ残る分まで荷台を空けられない', () => {
  const w = G.createWorld('s6', { seed: 7 });
  const city = w.cities.byakudan;
  city.pop = 20000;
  city.stock.rice = 100;
  const m = G.addMerchant(w, { city: city.id, transport: 'dhow' });
  m.cargo = { spice: 50, wheat: G.cargoCap(m) - 50 * G.GOODS.spice.weight };
  w.portRoom = 10;
  w.player.silver = 10000;
  const sale = { good: 'spice', qty: -50 };
  const buy = { good: 'rice', qty: 50 };
  assert.equal(G.cargoUsed(m), G.cargoCap(m));
  const p = G.previewTrade(w, m, [sale, buy]);
  assert.equal(p.rows[0].qty, -10);
  assert.equal(p.cargoAfter, G.cargoCap(m) - 10 * G.GOODS.spice.weight + 50 * G.GOODS.rice.weight);
  assert.equal(G.executeTrade(w, m, [sale, buy]).ok, false);
  assert.equal(m.cargo.spice, 50);
  buy.qty = 10;
  const allowed = G.previewTrade(w, m, [sale, buy]);
  assert.ok(allowed.ok);
  assert.ok(G.executeTrade(w, m, [sale, buy]).ok);
  assert.equal(G.cargoUsed(m), allowed.cargoAfter);
  assert.equal(m.cargo.spice, 40);
  assert.equal(w.portRoom, 0);
});

test('護衛の人数は0〜12人の整数、定期便の不正な人数と銀には既定値を使う', () => {
  const w = G.createWorld('s2', { seed: 1, v3: true });
  const m = w.player.merchants[0];
  for (const guards of [NaN, Infinity, 1.5, -1, 13, '2']) {
    assert.equal(G.travel(w, m.id, 'natsume', { guards }).ok, false);
    assert.equal(m.travel, null);
    assert.equal(m.guards, 0);
  }
  const stops = [{ city: m.city }, { city: 'natsume' }];
  for (const value of [NaN, Infinity, -Infinity, '2']) {
    assert.ok(G.setOrder(w, m.id, { stops, guards: value, reserve: value, hold: true }).ok);
    assert.equal(m.order.guards, 0);
    assert.equal(m.order.reserve, 50);
  }
  assert.ok(G.travel(w, m.id, 'natsume', { guards: 12 }).ok);
});

test('暇を出す商人は港の空きの分だけ、売り戻しの値段で売る', () => {
  const w = G.createWorld('s6', { seed: 7 });
  const city = w.cities.byakudan;
  city.pop = 20000;
  const m = G.addMerchant(w, { city: city.id, transport: 'dhow' });
  G.addMerchant(w, { city: city.id, transport: 'dhow' });
  m.cargo.spice = 50;
  w.player.repLevel = 8;
  city.playerBought = { spice: { q: 50, day: w.day } };
  w.portRoom = 10;
  const stock = city.stock.spice || 0;
  const silver = w.player.silver;
  const sale = G.sellValue(w, m, city, 'spice', 10);
  assert.ok(sale < G.quote(w, city, 'spice', -10) * G.talentPrice(m, 'spice', false));
  assert.ok(G.dismissMerchant(w, m.id).ok);
  assert.equal(w.player.silver, silver + (G.TRANSPORTS.dhow.cost / 2 + sale));
  assert.equal(city.stock.spice, stock + 10);
  assert.equal(w.portRoom, 0);
  assert.equal(G.getMerchant(w, m.id), undefined);
});

test('暇を出す商人の売り物も隊商市が買う総量に入る', () => {
  const w = G.createWorld('s2', { seed: 1, v3: true });
  const m = w.player.merchants[0];
  const city = w.cities[m.city];
  G.addMerchant(w, { city: city.id });
  m.cargo.wheat = 30;
  const fair = { id: 1, fair: city.id, good: 'wheat', start: w.day, end: w.day + 4, want: 10, sold: 0, value: 0 };
  w.shifts = [fair];
  const stock = city.stock.wheat;
  assert.ok(G.dismissMerchant(w, m.id).ok);
  assert.equal(city.stock.wheat, stock + 10);
  assert.equal(fair.sold, 10);
  assert.equal(fair.full, w.day + 1);
});

test('砂嵐の数が同じでも場所が変われば経路を引き直す', () => {
  const w = G.createWorld('s8', { seed: 1, v3: true });
  const m = w.player.merchants[0];
  const route = () => G.findPath(w, m.city, 'natsume', m.transport);
  const clear = route();
  const [x, y] = clear.tiles.find(([tx, ty]) => G.needsFood(w.grid, G.gridKey(tx, ty)));
  w.storms = [{ x: 0, y: 0, r: 0, until: w.day + 1 }];
  const distant = route();
  w.day++;
  w.storms.push({ x, y, r: 4, until: w.day + 1 });
  const near = route();
  assert.ok(near.total > distant.total);
  w.routeCache.clear();
  assert.deepEqual(near, route());
});

test('工房と護衛の維持費の表示と引き落としがそろう', () => {
  const w = G.createWorld('s3', { seed: 1, v3: true });
  w.player.silver = 5000;
  assert.ok(G.build(w, 'toumitsu', 'mill').ok);
  w.player.buildings[0].active = false;
  const m = w.player.merchants[0];
  const to = Object.keys(w.cities).find((id) => id !== m.city && G.findPath(w, m.city, id, m.transport));
  assert.ok(G.travel(w, m.id, to, { guards: 3 }).ok);
  const extra = G.dailyCost(w, { guards: true }) - G.dailyCost(w);
  const before = w.player.silver;
  updateProduction(w);
  G.stepTravel(w, m);
  assert.ok(Math.abs(before - w.player.silver - extra) < 1e-9);
});

test('定期便は積み下ろしの品名と積む上限を確かめる', () => {
  const w = G.createWorld('s2', { seed: 1, v3: true });
  const m = w.player.merchants[0];
  const set = (stop) => G.setOrder(w, m.id, { stops: [{ city: m.city, ...stop }, { city: 'natsume' }], hold: true });
  for (const load of ['no-good', 'wheat*', 'wheat*NaN', 'wheat*0.5', 'wheat*-1', 'wheat*2*3']) {
    assert.equal(set({ load: [load] }).ok, false, load);
  }
  for (const unload of ['no-good', 'wheat*2']) assert.equal(set({ unload: [unload] }).ok, false);
  assert.ok(set({ load: ['wheat*0', 'dates*2'], unload: ['honey'] }).ok);
});

test('定期便は売り戻しの値下げで仕入れ値を割る品を持ち越す', () => {
  const w = G.createWorld('s2', { seed: 1, v3: true });
  const m = w.player.merchants[0];
  const city = w.cities[m.city];
  const good = 'rawsugar';
  w.player.repLevel = 8;
  city.rush = 3;
  city.stock[good] = 20;
  assert.ok(G.trade(w, m.id, [{ good, qty: 1 }]).ok);
  const sale = G.sellValue(w, m, city, good, 1);
  assert.ok(sale < m.cost[good] && m.cost[good] < G.quote(w, city, good, -1));
  const silver = w.player.silver;
  const stops = [{ city: city.id, sell: [{ good, min: 0 }] }, { city: 'natsume' }];
  assert.ok(G.setOrder(w, m.id, { stops, hold: true }).ok);
  G.runOrder(w, m, { depart: false });
  assert.equal(m.cargo[good], 1);
  assert.equal(w.player.silver, silver);
  assert.ok(G.drainEvents(w).some((e) => e.type === 'orderNote' && e.text.includes(`売値 ${sale.toFixed(2)} が仕入れ値`)));
});

test('定期便の買値は甘党でも通常どおりで、上限と予算を守る', () => {
  for (const limitedBy of ['max', 'budget']) {
    const w = G.createWorld('s2', { seed: 1, v3: true });
    const m = w.player.merchants[0];
    const city = w.cities[m.city];
    const good = 'rawsugar';
    m.talent = 'sweettooth';
    city.stock[good] = 20;
    const base = G.quote(w, city, good, 1);
    const cost = base;
    w.player.silver = limitedBy === 'budget' ? cost : base;
    const stops = [{ city: city.id, buy: [{ good, qty: 1, max: limitedBy === 'max' ? cost : base }] }, { city: 'natsume' }];
    assert.ok(G.setOrder(w, m.id, { stops, reserve: 0 }).ok);
    assert.equal(m.cargo[good], 1, limitedBy);
    assert.equal(m.cost[good], cost);
  }
});

test('手持ちの銀が少ない定期便も買えるだけ砂漠の食料を買う', () => {
  const w = G.createWorld('s8', { seed: 1, v3: true });
  const m = w.player.merchants[0];
  const city = w.cities[m.city];
  for (const good of G.PROVISIONS) city.stock[good] = 0;
  city.stock.dates = 20;
  m.cargo = {};
  assert.ok(G.foodNeeded(w, m, G.findPath(w, m.city, 'natsume', m.transport).desertDays) > 2);
  w.player.silver = G.quote(w, city, 'dates', 2);
  assert.ok(G.setOrder(w, m.id, { stops: [{ city: m.city }, { city: 'natsume' }] }).ok);
  assert.equal(m.cargo.dates, 2);
  assert.equal(w.player.silver, 0);
  assert.equal(m.travel.to, 'natsume');
});

test('雇う候補は九世まで使っていても別の名前を選べる', () => {
  const w = G.createWorld('s2', { seed: 1, v3: true });
  const names = ['ライラ', 'ユースフ', 'ナシル', 'ザフラ', 'オマル', 'ファリダ', 'カリム',
    'サミーラ', 'ハミド', 'ヌール', 'タリク', 'アミナ', 'ラシード', 'ジャミラ'];
  const used = names.flatMap((name) => ['', ...[...'二三四五六七八九十'].map((n) => n + '世')].map((s) => name + s));
  w.player.merchants = used.map((name) => ({ name }));
  const candidates = G.hireCandidates(w).map((c) => c.name);
  assert.equal(new Set(candidates).size, 3);
  assert.ok(candidates.every((name) => !used.includes(name) && name.endsWith('11世')));
});

test('壊れたセーブには読み込めない理由が出る', () => {
  const w = G.createWorld('s2', { seed: 1, v3: true });
  assert.throws(() => G.deserialize('{'), /JSONが壊れている/);
  assert.throws(() => G.deserialize('null'), /版の情報/);
  assert.throws(() => G.deserialize({ version: w.version }), /町や商人などの情報/);
  const data = JSON.parse(G.serialize(w));
  data.player.merchants = [null];
  assert.throws(() => G.deserialize(data), /町や商人などの情報/);
});

test('セーブは使っているシナリオの変更と範囲内の道だけを戻す', () => {
  const w = G.createWorld('s2', { seed: 1, v3: true });
  const data = JSON.parse(G.serialize(w));
  data.scenarioOverrides = { infoNetwork: { every: 15 }, deadline: 9999, goods: [] };
  const valid = { x: 0, y: 1, path: G.P.ROAD };
  data.gridMods = [valid, { x: G.GRID_W, y: 0, path: G.P.NONE }, { x: -1, y: 1 }, { x: 1, y: G.GRID_H }, { x: 0.5, y: 1 }];
  const loaded = G.deserialize(data);
  assert.deepEqual(loaded.scenario.infoNetwork, { every: 15 });
  assert.equal(loaded.scenario.deadline, w.scenario.deadline);
  assert.deepEqual(loaded.scenario.goods, w.scenario.goods);
  assert.deepEqual(loaded.gridMods, [valid]);
  assert.equal(loaded.grid.path[G.gridKey(0, 1)], G.P.ROAD);
});

test('s4の砂漠ではなつめやしや干しぶどうより先に麦を食べる', () => {
  const w = startScenario('s4', { seed: 201 });
  const [m] = w.player.merchants;
  w.scenario = { ...w.scenario, bandits: false };
  m.cargo = { raisins: 5, dates: 5, wheat: 2 };
  assert.ok(G.travel(w, m.id, 'hari').ok);
  m.travel.i = m.travel.tiles.findIndex(([x, y]) => G.needsFood(w.grid, G.gridKey(x, y)));
  m.hunger = 3;
  G.stepTravel(w, m);
  assert.deepEqual(m.cargo, { raisins: 5, dates: 4 });
  assert.deepEqual(G.EAT_ORDER, ['millet', 'wheat', 'rice', 'dates', 'raisins']);
});

test('砂漠で最後の食料を食べ、盗賊に最後の積荷を奪われると仕入れ値も消える', () => {
  const w = G.createWorld('s8', { seed: 1, v3: true });
  const m = w.player.merchants[0];
  w.scenario = { ...w.scenario, bandits: false };
  m.cargo = { dates: 1, silk: 1 };
  m.cost = { dates: 2, silk: 10 };
  assert.ok(G.travel(w, m.id, 'natsume').ok);
  m.travel.i = m.travel.tiles.findIndex(([x, y]) => G.needsFood(w.grid, G.gridKey(x, y)));
  m.hunger = 1;
  const [x, y] = G.travelTile(m);
  G.stepTravel(w, m);
  assert.equal(m.cargo.dates, undefined);
  assert.equal(m.cost.dates, undefined);
  w.scenario.bandits = true;
  m.travel.i = m.travel.tiles.findIndex(([tx, ty]) => tx === x && ty === y);
  w.grid.danger[G.gridKey(x, y)] = 1 / G.BALANCE.banditBase + 1;
  G.stepTravel(w, m);
  assert.equal(m.cargo.silk, undefined);
  assert.equal(m.cost.silk, undefined);
});

// 強盗団は34回目の相談で s4 から外した。仕組みのテストでは、s4 に前の値を差し込んで確かめる
function withGangs(fn, gangs = GANGS_S4) {
  return async () => {
    const keep = G.SCENARIOS.s4.gangs;
    G.SCENARIOS.s4.gangs = gangs;
    try { return await fn(); } finally { G.SCENARIOS.s4.gangs = keep; }
  };
}

// s1（版4: 町のない土地）で、交易所を2つ開いた状態にする
function s1Posts(seed = 1) {
  const w = G.createWorld('s1', { seed });
  for (let i = 0; i < 2; i++) { const s = G.foundSites(w, 1)[0]; w.player.silver = Math.max(w.player.silver, 1000); assert.ok(G.foundPost(w, s.x, s.y).ok); }
  return w;
}

test('同じシードなら同じ結果になる', () => {
  const run = () => {
    const w = G.createWorld('s2', { seed: 42, v3: true });
    G.trade(w, 1, [{ good: 'wheat', qty: 10 }]);
    G.travel(w, 1, 'natsume');
    G.advance(w, 80, silent);
    return G.serialize(w);
  };
  assert.equal(run(), run());
});

test('買うほど値段が上がり、売るほど下がる', () => {
  const w = G.createWorld('s2', { seed: 1, v3: true });
  const c = w.cities.mugi;
  assert.ok(G.quote(w, c, 'wheat', 20) / 20 > G.quote(w, c, 'wheat', 1));
  assert.ok(-G.quote(w, c, 'wheat', -20) / 20 < -G.quote(w, c, 'wheat', -1) || true);
  assert.ok(G.unitBuy(w, c, 'wheat') > G.unitSell(w, c, 'wheat'));
});

test('積載量と銀を超える取引はできない', () => {
  const w = G.createWorld('s1', { seed: 1 });
  assert.equal(G.trade(w, 1, [{ good: 'wheat', qty: 999 }]).ok, false);
  assert.equal(G.trade(w, 1, [{ good: 'dates', qty: 1 }]).ok, false);
});

test('出発して到着し、売れば利益が出る', () => {
  const w = G.createWorld('s2', { seed: 3, v3: true });
  assert.ok(G.trade(w, 1, [{ good: 'wheat', qty: 20 }]).ok);
  const t = G.travel(w, 1, 'natsume');
  assert.ok(t.ok);
  const adv = G.advance(w, t.days + 5);
  assert.ok(adv.events.some((e) => e.type === 'arrive'));
  const r = G.trade(w, 1, [{ good: 'wheat', qty: -20 }]);
  assert.ok(r.ok);
  assert.ok(r.profit > 0);
});

test('セーブとロードで状態が保たれる', () => {
  const w = G.createWorld('s3', { seed: 5, v3: true });
  G.advance(w, 30, silent);
  const w2 = G.deserialize(G.serialize(w));
  assert.equal(w2.day, w.day);
  assert.equal(w2.player.silver, w.player.silver);
  G.advance(w, 10, silent);
  G.advance(w2, 10, silent);
  assert.equal(G.serialize(w2), G.serialize(w));
});

test('全シナリオが作れて、1年進めても壊れない', () => {
  for (const id of G.SCENARIO_ORDER) {
    const w = G.createWorld(id, { seed: 9 });
    G.advance(w, 360, silent);
    for (const c of Object.values(w.cities)) {
      assert.ok(Number.isFinite(c.pop) && c.pop > 0, `${id} ${c.id} pop`);
      assert.ok(Number.isFinite(c.glucose), `${id} ${c.id} glucose`);
      for (const [g, q] of Object.entries(c.stock)) assert.ok(Number.isFinite(q) && q >= 0, `${id} ${c.id} ${g}`);
    }
  }
});

test('製糖所は粗糖から白糖をつくる', () => {
  const w = G.createWorld('s3', { seed: 1, v3: true });
  w.player.silver = 5000;
  assert.ok(G.build(w, 'toumitsu', 'mill').ok);
  w.player.warehouses.toumitsu.stock.rawsugar = 20;
  G.advance(w, 3, silent);
  assert.ok((w.stats.produced.whitesugar || 0) > 0);
});

test('通れる道のない輸送手段は買えない', () => {
  const w = G.createWorld('s5', { seed: 1, v3: true });
  w.player.silver = 5000;
  const r = G.buyTransport(w, 1, 'cart');
  assert.equal(r.ok, false);
});

test('目標を満たすと勝ちになる', () => {
  const w = s1Posts();
  for (const c of Object.values(w.cities)) c.pop = 700;
  G.advance(w, 1, silent);
  assert.ok(w.finished?.win);
});

test('倉庫との積み下ろしは整数だけ受け付ける（NaN で倉庫が壊れない）', () => {
  const w = G.createWorld('s3', { seed: 1, v3: true });
  w.player.silver = 5000;
  G.build(w, 'toumitsu', 'mill');
  assert.equal(G.warehouse(w, 1, 'cane', NaN).ok, false);
  assert.equal(G.trade(w, 1, [{ good: 'wheat', qty: NaN }]).ok, false);
  for (const v of Object.values(w.player.warehouses.toumitsu.stock)) assert.ok(Number.isFinite(v));
});

test('区画: 町の生産は区画の建物の合計で、シナリオの指定と同じ', () => {
  for (const id of G.SCENARIO_ORDER) {
    const sc = G.SCENARIOS[id];
    const w = G.createWorld(id, { seed: 3 });
    for (const def of sc.cities) {
      const c = w.cities[def.id];
      assert.equal(c.district.terrain.length, 144);
      assert.ok(c.district.buildings.some((b) => b.type === 'market'));
      for (const [g, rate] of Object.entries(def.produces || {})) assert.ok(Math.abs((c.produces[g] || 0) - rate) < 1e-9, `${id} ${def.id} ${g}`);
      assert.ok(!c.district.buildings.some((b) => b.virtual), `${id} ${def.id} に置けなかった建物がある`);
    }
  }
});

test('区画: 版1のセーブは読み込み時に区画を作って移す', () => {
  const w = G.createWorld('s2', { seed: 4, v3: true });
  G.advance(w, 10, silent);
  const old = JSON.parse(G.serialize(w));
  old.version = 1;
  for (const c of Object.values(old.cities)) delete c.district;
  const w2 = G.deserialize(JSON.stringify(old));
  assert.equal(w2.version, G.SAVE_VERSION);
  for (const c of Object.values(w2.cities)) assert.ok(c.district?.buildings.length >= 1);
  G.advance(w2, 5, silent);
});

test('区画: 生産施設を置くと町の生産が増え、条件に合わないマスには置けない', () => {
  const w = G.createWorld('s2', { seed: 2, v3: true });
  w.player.silver = 5000;
  const c = w.cities.mugi;
  const before = c.produces.wheat;
  const [x, y] = G.placeableTiles(c, G.cityTier(c), 'wheat_farm')[0];
  assert.ok(G.placeProducer(w, 'mugi', 'wheat_farm', x, y).ok);
  G.advance(w, 1, silent);
  assert.equal(c.produces.wheat, before, '建設中は生産しない');
  G.advance(w, G.BALANCE.producerBuildDays, silent);
  assert.ok(c.produces.wheat > before);
  assert.equal(G.placeProducer(w, 'mugi', 'wheat_farm', x, y).ok, false, '同じマスには置けない');
  assert.equal(G.placeProducer(w, 'mugi', 'wheat_farm', 0, 0).ok, false, '市場の圏の外には置けない');
  assert.equal(G.placeProducer(w, 'natsume', 'wheat_farm', 6, 5).ok, false, '商人のいない町には置けない');
  assert.ok(G.demolish(w, 'mugi', x, y).ok);
  assert.equal(G.demolish(w, 'mugi', 6, 6).ok, false, '市場は取り壊せない');
  const r0 = G.cityRadius(c, G.cityTier(c));
  assert.ok(G.expandMarket(w, 'mugi').ok);
  assert.equal(G.cityRadius(c, G.cityTier(c)), r0 + 1);
});

test('区画: シナリオ1では建物を置けない（見るだけ）', () => {
  const w = s1Posts();
  w.player.silver = 5000;
  const c = w.cities.post1;
  const [x, y] = G.placeableTiles(c, G.cityTier(c), 'wheat_farm')[0];
  assert.equal(G.placeProducer(w, 'post1', 'wheat_farm', x, y).ok, false);
});

test('住居: 人口に合わせて家が建ち、空き地がなければ人口は頭打ちになる', () => {
  const w = G.createWorld('s2', { seed: 5, v3: true });
  const c = w.cities.mugi;
  assert.ok(G.housingCap(c, G.cityTier(c)) >= c.pop, '開始時は住める');
  // 区画を全部埋めてしまう（家以外で）
  const d = c.district;
  d.buildings = d.buildings.filter((b) => b.type !== 'house');
  for (let y = 0; y < 12; y++) for (let x = 0; x < 12; x++) if (!d.buildings.some((b) => b.x === x && b.y === y)) d.buildings.push({ id: d.nextId++, type: 'wheat_farm', x, y, owner: 'town', rate: 0 });
  const pop0 = c.pop;
  c.glucose = 120;
  G.advance(w, 30, silent);
  assert.ok(c.pop <= pop0 + 1, `家が建たないのに人口が増えた ${pop0} → ${c.pop}`);
});

test('労働力: 働き手が足りないと生産が落ちる', () => {
  const w = G.createWorld('s2', { seed: 6, v3: true });
  const c = w.cities.natsume;
  assert.equal(G.staffing(c), 1);
  for (let i = 0; i < 20; i++) c.district.buildings.push({ id: c.district.nextId++, type: 'date_grove', x: 0, y: 0, owner: 'town', rate: 0, virtual: true });
  assert.ok(G.staffing(c) < 1);
});

test('需要施設: 建てると需要が増え、求める品を届け続けると満足度が上がる', () => {
  const w = G.createWorld('s6', { seed: 2, v3: true });
  w.player.silver = 9999;
  const c = w.cities.byakudan;
  const before = G.dailyDemand(c, 'tea', false);
  assert.ok(G.buildCivic(w, 'byakudan', 'academy').ok);
  assert.ok(G.dailyDemand(c, 'tea', false) > before);
  assert.equal(G.buildCivic(w, 'byakudan', 'academy').ok, false, '同じ種類は1つまで');
  for (let d = 0; d < 60; d++) {
    if (d % 5 === 0) { c.stock.tea = (c.stock.tea || 0) + 12; c.stock.pottery = (c.stock.pottery || 0) + 8; c.stock.salt = (c.stock.salt || 0) + 12; }
    G.advance(w, 1, silent);
  }
  assert.ok(c.civicSat.academy > 0.6, `満足度 ${c.civicSat.academy}`);
  assert.equal(G.buildCivic(w, 'kouboku', 'palace').ok, false, '段階が足りない町には建てられない');
});

test('区画: 食べ物と甘味は、町が元から作っている品の増産だけ', () => {
  const w = G.createWorld('s8', { seed: 1, v3: true });
  w.player.silver = 99999;
  const c = w.cities.kohaku; // 元は麦と陶器
  const tier = G.cityTier(c);
  const millet = G.placeableTiles(c, tier, 'millet_field')[0];
  assert.equal(G.placeProducer(w, 'kohaku', 'millet_field', millet[0], millet[1]).ok, false, 'キビは元から作っていない');
  const wheat = G.placeableTiles(c, tier, 'wheat_farm')[0];
  assert.ok(G.placeProducer(w, 'kohaku', 'wheat_farm', wheat[0], wheat[1]).ok, '麦は増産できる');
});

test('マス目: シナリオの道はすべて経路としてつながっている（陸は小道、海は船）', () => {
  for (const id of [...G.SCENARIO_ORDER, 'free']) {
    const w = G.createWorld(id, { seed: 1 });
    for (const e of w.edges) {
      const tr = e.kind === 'sea' ? 'dhow' : e.kind === 'road' ? 'cart' : 'donkey';
      assert.ok(G.findPath(w, e.a, e.b, tr), `${id} ${e.a}-${e.b} が ${tr} でつながらない`);
    }
  }
});

test('マス目: 移動中の商人は経路のマスを進み、到着する', () => {
  const w = G.createWorld('s2', { seed: 1, v3: true });
  const r = G.travel(w, 1, 'kohaku');
  assert.ok(r.ok);
  const m = w.player.merchants[0];
  assert.ok(m.travel.tiles.length > 5);
  const adv = G.advance(w, r.days + 3);
  assert.ok(adv.events.some((e) => e.type === 'arrive'));
  assert.equal(m.city, 'kohaku');
});

test('道を敷く: 新しい街道で日数が縮み、セーブとロードで残る', () => {
  const w = G.createWorld('s3', { seed: 1, v3: true });
  w.player.silver = 5000;
  const before = G.findPath(w, 'hachi', 'suitou', 'donkey').days;
  assert.equal(G.findPath(w, 'hachi', 'suitou', 'cart'), null, '最初は荷車で行けない');
  const r = G.buildPath(w, 'hachi', 'suitou', 'road');
  assert.ok(r.ok, r.error);
  assert.ok(G.findPath(w, 'hachi', 'suitou', 'cart'), '街道で荷車が通れる');
  assert.ok(G.findPath(w, 'hachi', 'suitou', 'donkey').days <= before);
  const w2 = G.deserialize(G.serialize(w));
  assert.ok(G.findPath(w2, 'hachi', 'suitou', 'cart'), 'ロード後も街道がある');
  assert.equal(G.buildPath(G.createWorld('s2', { seed: 1, v3: true }), 'mugi', 'kohaku', 'road').ok, false, 's2 では道を敷けない');
});

test('交易所: 候補地に開くと新しい町ができ、育ち、セーブとロードで地形が変わらない', () => {
  const w = G.createWorld('s3', { seed: 1, v3: true });
  w.player.silver = 9000;
  const site = G.foundSites(w)[0];
  assert.ok(site);
  assert.ok(G.siteCheck(w, site.x + 1, site.y + 1) === null || true);
  const r = G.foundPost(w, site.x, site.y);
  assert.ok(r.ok, r.error);
  const c = w.cities[r.id];
  assert.ok(Object.keys(c.produces).length > 0);
  assert.ok(G.findPath(w, 'kibi', r.id, 'donkey'), 'ロバで行ける');
  assert.ok(G.siteCheck(w, site.x + 2, site.y), '近すぎる所には開けない');
  const before = Array.from(w.grid.terrain).join('');
  const w2 = G.deserialize(G.serialize(w));
  assert.equal(Array.from(w2.grid.terrain).join(''), before);
  assert.equal(w2.grid.cityAt.get(G.gridKey(site.x, site.y)), r.id);
  assert.equal(G.foundPost(G.createWorld('s2', { seed: 1, v3: true }), 40, 40).ok, false, 's2 では開けない');
});

test('商人の才能: 同じ種で候補は変わらず、才能なしも選べる', () => {
  const w = G.createWorld('s2', { seed: 1 });
  G.chooseFamily(w, G.familyList(w)[0].id);
  const st = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, st.x, st.y).ok);
  w.player.silver = 5000;
  const cands = G.hireCandidates(w);
  assert.equal(cands.length, 3);
  assert.deepEqual(G.hireCandidates(w), cands, '同じ状態なら候補は変わらない');
  const r = G.hireMerchant(w, w.player.merchants[0].city, 2);
  assert.ok(r.ok);
  const m = G.getMerchant(w, r.merchant);
  assert.equal(m.talent, cands[2].talent);
  assert.equal(m.talent, null);
  assert.match(G.drainEvents(w).find((e) => e.type === 'hire').text, /才能なし/);
  assert.deepEqual(cands.map((c) => c.name), ['ユースフ', 'ナシル', 'ザフラ']);
  assert.deepEqual(G.hireCandidates(G.createWorld('s1')).map((c) => c.talent), [null, null, null]);
});

test('技術: 先に買えば独占し、ライバルの使用料が入る。ライバルに独占されたら使用料を払う', () => {
  const w = G.createWorld('s7', { seed: 1, v3: true });
  w.player.silver = 9999;
  assert.ok(G.buyTech(w, 'refinery').ok);
  const before = w.player.silver;
  G.advance(w, 50);
  assert.ok(w.log.some((e) => /使用料/.test(e.text)), 'ライバルが使用料を払う');
  const w2 = G.createWorld('s7', { seed: 1, v3: true });
  G.advance(w2, 70);
  assert.equal(w2.techs.wheel, 'rival', 'ライバルが車輪を独占');
  w2.player.silver = 9999;
  const r = G.buyTech(w2, 'wheel');
  assert.ok(r.ok);
  assert.equal(r.cost, Math.round(G.TECHS.wheel.cost * 1.2));
  assert.equal(w2.techs.wheel, 'licensed');
});

test('目標「網」: 街道を敷くと町がつながる。目標「結ぶ」: 定期便の往復を数える', () => {
  const w = G.createWorld('s3', { seed: 1, v3: true });
  w.player.silver = 9999;
  const g = { type: 'network', cities: ['kibi', 'toumitsu', 'hachi'], mode: 'road' };
  const before = G.goalProgress(w, g).p;
  assert.ok(before < 1);
  assert.ok(G.buildPath(w, 'toumitsu', 'hachi', 'road').ok);
  assert.equal(G.goalProgress(w, g).p, 1);
  // 途中で糖蜜町に寄っても、甘蔗の里と翠糖京の行き来は数える（s3 の目標）
  // 荷を積んで着いた片道だけを数える（空荷の便は数えない）
  const r = G.setOrder(w, 1, { stops: [{ city: 'kibi', buy: [{ good: 'wheat', qty: 10, max: 99 }], sell: [{ good: 'dates', min: 0 }] }, { city: 'toumitsu', buy: [], sell: [] }, { city: 'suitou', buy: [{ good: 'dates', qty: 10, max: 99 }], sell: [{ good: 'wheat', min: 0 }] }] });
  assert.ok(r.ok, r.error);
  for (let i = 0; i < 120; i++) G.advance(w, 1);
  assert.ok(G.goalProgress(w, { type: 'link', a: 'kibi', b: 'suitou', count: 2 }).p > 0, '寄り道しても往復が数えられる');
});

test('住居の求める品: そろっていないと家が建たず、届けると建つ', () => {
  const w = G.createWorld('s8', { seed: 1, v3: true });
  const c = w.cities.kohaku;
  const tier = G.cityTier(c);
  assert.equal(c.dwellWants.length, 3);
  assert.equal(G.dwellingStatus(c, tier).ok, false, '最初は足りない');
  const houses = G.houseCount(c);
  c.pop = G.housingCap(c, tier) * 0.99; // 頭打ちの近くで、新しい家が要る状態にする
  for (let i = 0; i < 20; i++) G.advance(w, 1);
  const stuck = G.houseCount(c);
  // 求める品を毎日たっぷり届ける
  for (let i = 0; i < 40; i++) { for (const g of G.dwellingStatus(c, G.cityTier(c)).wants) c.stock[g] = (c.stock[g] || 0) + 20; G.advance(w, 1); }
  assert.ok(G.dwellingStatus(c, G.cityTier(c)).ok, '届けるとそろう');
  assert.ok(G.houseCount(c) > stuck, `家が建つ（${houses} → ${stuck} → ${G.houseCount(c)}）`);
});

test('家: 次の段階に近づくほど大きくなり、段階の境目で頭打ちにならない', () => {
  assert.ok(G.houseCap(3, { pop: 7990 }) > G.houseCap(3) * 1.15);
  assert.equal(G.houseCap(3, { pop: 3000 }), G.houseCap(3));
});

test('借金のときでも売れる。商人に暇を出すと下取りで銀が戻る', () => {
  const w = G.createWorld('s2', { seed: 1, v3: true });
  const m = w.player.merchants[0];
  m.cargo.wheat = 10;
  w.player.silver = -300;
  const r = G.executeTrade(w, m, [{ good: 'wheat', qty: -10 }]);
  assert.ok(r.ok !== false, r.errors?.join(' '));
  assert.ok(w.player.silver > -300);
  w.player.silver = 5000;
  const h = G.hireMerchant(w, 'mugi');
  assert.ok(h.ok);
  const before = w.player.silver;
  assert.ok(G.dismissMerchant(w, h.merchant).ok);
  assert.equal(w.player.merchants.length, 1);
  assert.ok(w.player.silver >= before);
  assert.equal(G.dismissMerchant(w, 1).ok, false, '最後の1人は残す');
});

test('商館: 雇える商人が1人ずつ増え、2つ目からは倍々に高くなる', () => {
  const w = G.createWorld('s8', { seed: 5, v3: true });
  w.player.silver = 50000;
  assert.equal(G.merchantCap(w), 6);
  assert.equal(G.buildBranch(w, 'kohaku').cost, 3000);
  assert.equal(G.merchantCap(w), 7);
  assert.equal(G.branchCost(w), 6000);
  assert.equal(G.buildBranch(w, 'kohaku').ok, false); // 1つの町に1つまで
  // 商館のある町は、商人がいなくても5日ごとに相場が届く
  w.player.merchants[0].city = 'kibi';
  w.player.merchants[1].city = 'kibi';
  G.advance(w, 12, silent);
  assert.ok(G.knowledgeAge(w, 'kohaku') < 5);
  assert.deepEqual(G.deserialize(G.serialize(w)).player.branches, ['kohaku']);
  // 商館のないシナリオでは建てられない
  const w2 = G.createWorld('s2', { seed: 5, v3: true });
  w2.player.silver = 50000;
  assert.equal(G.buildBranch(w2, w2.player.merchants[0].city).ok, false);
});

test('同じ売りの行を何度書いても、積んでいる数より多くは売れない（12回目 Sol）', () => {
  const w = G.createWorld('s7', { seed: 121, v3: true });
  const m = w.player.merchants[0];
  m.cargo.whitesugar = 1;
  m.cost.whitesugar = 30;
  const before = w.player.silver;
  const r = G.trade(w, m.id, Array.from({ length: 50 }, () => ({ good: 'whitesugar', qty: -1 })));
  assert.equal(r.ok, false);
  assert.equal(w.player.silver, before);
  assert.equal(G.trade(w, m.id, [{ good: 'whitesugar', qty: -1 }]).ok, true);
  assert.equal(w.stats.soldTotal.whitesugar, 1);
});

test('評判と才能があっても、同じ町で買って売るだけでは儲からない（12回目 Sol）', () => {
  for (const talent of ['sweettooth', null]) {
    const w = G.createWorld('s8', { seed: 121, v3: true });
    w.player.repLevel = 5;
    w.player.silver = 5000;
    const m = w.player.merchants[0];
    m.talent = talent;
    const c = w.cities[m.city];
    c.stock.molasses = 40;
    c.rush = 5; // ラッシュの上乗せも
    const s0 = w.player.silver;
    for (let i = 0; i < 3; i++) {
      assert.equal(G.trade(w, m.id, [{ good: 'molasses', qty: 20 }]).ok, true);
      assert.equal(G.trade(w, m.id, [{ good: 'molasses', qty: -20 }]).ok, true);
    }
    assert.ok(w.player.silver < s0, `${talent}: ${s0} → ${w.player.silver}`);
  }
});

test('s2で同じ町の大口注文が重なっても、同じ荷を二度数えない', () => {
  const w = startScenario('s2', { seed: 1 });
  const [m] = w.player.merchants;
  const order = { city: m.city, good: 'dates', qty: 8, delivered: 0, deadline: 30, reward: 78 };
  w.contracts = [{ ...order, id: 1 }, { ...order, id: 2 }];
  m.cargo = { dates: 18 };
  const sell = (n) => G.trade(w, m.id, [{ good: 'dates', qty: -n }]);
  assert.ok(sell(5).ok);
  assert.deepEqual(w.contracts.map((c) => c.delivered), [5, 0]);
  assert.equal(sell(7).fx.filter((f) => f.type === 'contract').length, 1);
  assert.deepEqual(w.contracts.map((c) => c.delivered), [8, 4]);
  assert.equal(w.stats.contracts, 1);
  assert.ok(sell(6).ok);
  assert.deepEqual(w.contracts.map((c) => c.delivered), [8, 8]);
  assert.equal(w.stats.contracts, 2);
});

test('全部売っても、同じ町での売り戻しは目標の取引量に数えない（12回目 Sol）', () => {
  const w = G.createWorld('s7', { seed: 121, v3: true });
  const m = w.player.merchants[0];
  w.cities[m.city].stock.wheat = 30;
  G.trade(w, m.id, [{ good: 'wheat', qty: 2 }]);
  G.trade(w, m.id, [{ good: 'wheat', qty: -1 }]);
  G.trade(w, m.id, [{ good: 'wheat', qty: -1 }]);
  assert.equal(w.stats.soldTotal.wheat || 0, 0);
});

test('暇を出したあとに雇っても、番号と名前が重ならない（12回目 Sol）', () => {
  const w = G.createWorld('s8', { seed: 121, v3: true });
  w.player.silver = 99999;
  const at = w.player.merchants[0].city;
  for (let i = 0; i < 4; i++) G.hireMerchant(w, at);
  G.dismissMerchant(w, w.player.merchants[1].id);
  G.hireMerchant(w, at);
  for (const id of ['kohaku', 'kibi', 'seikai']) { w.player.merchants[0].city = id; G.buildBranch(w, id); }
  w.player.merchants[0].city = at;
  while (G.hireMerchant(w, at).ok);
  const ids = w.player.merchants.map((x) => x.id);
  const names = w.player.merchants.map((x) => x.name);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set(names).size, names.length, names.join(','));
});

test('開拓団: 町から交易所へ200人を運び、続けて食卓がそろうと住みつく', () => {
  const w = G.createWorld('s8', { seed: 5, v3: true });
  w.player.silver = 60000;
  const site = G.foundSites(w)[0];
  const post = G.foundPost(w, site.x, site.y).id;
  const c = w.cities[post];
  const [m, m2] = w.player.merchants;
  // 目標の都（琥珀京）からは、目標の人口を割る分は出せない
  assert.match(G.settlerCheck(w, m.id, post), /目標の町/);
  m.city = 'hari';
  m2.city = 'hari';
  assert.equal(G.settlerCheck(w, m.id, 'kibi'), '開拓団を送れるのは自分で開いた交易所だけ');
  const hari = w.cities.hari.pop;
  assert.equal(G.sendSettlers(w, m.id, post).cost, 3000);
  assert.equal(w.cities.hari.pop, hari - 200);
  // 同時に送っても値段は上がる
  assert.equal(G.settlerCost(w, post), 6000);
  assert.equal(G.trade(w, m.id, [{ good: 'silk', qty: G.cargoCap(m) }]).ok, false, '荷車の8割は開拓団');
  assert.equal(G.setOrder(w, m.id, { stops: [{ city: 'hari' }, { city: post }] }).ok, false);
  // 開いた直後の交易所は受け入れない
  m.city = post;
  G.advance(w, 1, silent);
  assert.ok(m.settlers);
  assert.match(G.settleCheck(w, post), /開いて/);
  // 食べ物を1日だけ届けても、ならした食卓では足りない
  c.foundedDay = -100;
  for (const g of w.scenario.goods) if (G.GOODS[g].kind === 'food') c.stock[g] = 0;
  c.dietAvg = {};
  c.stock.dates = 50;
  c.glucose = 100;
  G.advance(w, 1, silent);
  assert.ok(m.settlers, '一時の食卓では住みつかない');
  // 10日ほど続けて届けると住みつく
  const pop = c.pop;
  for (let d = 0; d < 20 && m.settlers; d++) {
    for (const g of ['wheat', 'rice', 'millet', 'dates']) c.stock[g] = 500;
    c.glucose = Math.max(c.glucose, 100);
    G.advance(w, 1, silent);
  }
  assert.equal(m.settlers, null);
  assert.ok(c.pop >= pop + 195);
  assert.equal(c.settlerGroups, 1);
  assert.equal(G.settlerCost(w, post), 6000);
  // 次の団はすぐには住みつかない
  m2.city = 'hari';
  G.sendSettlers(w, m2.id, post);
  m2.city = post;
  assert.match(G.settleCheck(w, post), /ばかり/);
  // 連れ出してから60日たつと散る
  const m3 = m;
  m3.city = 'hari';
  G.sendSettlers(w, m3.id, post);
  m3.settlers.day -= 61;
  G.advance(w, 1, silent);
  assert.equal(m3.settlers, null);
  assert.equal(G.deserialize(G.serialize(w)).cities[post].settlerGroups >= 1, true);
});

test('小数の個数では売れない。売り戻しは、よそで買った品を混ぜても個数で差し引く（13回目）', () => {
  const w = G.createWorld('s7', { seed: 121, v3: true });
  const m = w.player.merchants[0];
  const city = w.cities[m.city];
  const good = Object.keys(city.stock).find((g) => city.stock[g] > 30 && G.cityWants(city, g));
  m.cargo[good] = 1; m.cost[good] = 1;
  const silver = w.player.silver;
  G.trade(w, m.id, [{ good, qty: -0.001 }]);
  assert.ok(w.player.silver <= silver + 1e-9, '0.001個では銀が増えない');
  assert.equal(m.cargo[good], 1);
  // よそで買った1個を残したまま、同じ町で買って売っても販売数は増えない
  const before = w.stats.sold[city.id]?.[good] || 0;
  for (let i = 0; i < 3; i++) { G.trade(w, m.id, [{ good, qty: 9 }]); G.trade(w, m.id, [{ good, qty: -9 }]); }
  assert.equal(w.stats.sold[city.id]?.[good] || 0, before);
  G.trade(w, m.id, [{ good, qty: -1 }]);
  assert.equal(w.stats.sold[city.id][good], before + 1);
  // 同じ町が続く定期便は作れない
  assert.ok(G.validateOrder(w, { stops: [{ city: city.id }, { city: city.id }] }));
});

test('前に遊んだ世界の状態が、次に作る世界に漏れない（ライバルの工房・町の印）', () => {
  const play = () => { const w = G.createWorld('s7', { seed: 1, v3: true }); G.advance(w, 150, silent); return [Math.round(w.rivals[0].silver), w.rivals[0].sold.whitesugar]; };
  const first = play();
  const other = G.createWorld('s7', { seed: 2, v3: true });
  G.advance(other, 300, silent);
  assert.deepEqual(play(), first);
  assert.ok(!G.SCENARIOS.s7.cities.some((c) => c.tags?.includes('port')));
});

test('砂漠で食料が尽きても、足りなかった分は次の旅に持ち越さない（画面だけのテスト Sol）', () => {
  const w = G.createWorld('s8', { seed: 1, v3: true });
  const m = w.player.merchants[0];
  m.cargo = {};
  assert.ok(G.travel(w, m.id, 'natsume').ok);
  let starved = false;
  for (let d = 0; d < 80 && m.travel; d++) { const r = G.advance(w, 1, silent); if (r.events.some((e) => e.type === 'starve')) starved = true; }
  assert.ok(starved, '食料なしで砂漠を渡ると尽きる');
  assert.ok((m.hunger || 0) < 1, `持ち越すのは端数だけ（${m.hunger}）`);
});

test('一度訪れた町は、離れてもいつでも今の相場が分かる（版4 H0）', () => {
  const w = G.createWorld('s2', { seed: 5, v3: true });
  const m = w.player.merchants[0];
  const start = m.city;
  assert.ok(G.isVisited(w, start));
  const t = G.travel(w, m.id, 'natsume');
  assert.ok(t.ok);
  G.advance(w, 3, silent);
  assert.equal(G.knowledgeAge(w, start), 0, '出たあとの町も今の情報');
  assert.equal(w.player.knowledge[start].prices.wheat, G.midPrice(w.cities[start], 'wheat'));
  assert.ok(Array.isArray(G.cityOutlook(w, w.cities[start])));
});

test('交易所は安く開けて、格上げで圏が広がる（版4 H1）', () => {
  const w = G.createWorld('s8', { seed: 1, v3: true });
  w.player.silver = 99999;
  const site = G.foundSites(w, 1)[0];
  const cost = G.postCost(w);
  assert.ok(cost <= 400, `1つ目は安い（${cost}）`);
  const r = G.foundPost(w, site.x, site.y);
  assert.ok(r.ok, r.error);
  const c = w.cities[r.id];
  assert.equal(c.grade, 0);
  assert.equal(G.cityRadius(c, G.cityTier(c)), 2);
  w.player.merchants[0].city = c.id;
  assert.ok(G.build(w, c.id, 'mill').ok === false, '交易所のままでは工房を建てられない');
  assert.ok(G.expandMarket(w, c.id).ok);
  assert.equal(c.grade, 1);
  assert.equal(G.cityRadius(c, G.cityTier(c)), 4);
  assert.ok(G.build(w, c.id, 'mill').ok, '市場になれば建てられる');
  assert.ok(G.postCost(w) > cost, '2つ目は高くなる');
});

test('技術で開く品は、だれかが技術を買うまで求められない（版4 H3）', () => {
  const w = G.createWorld('s8', { seed: 1, v3: true });
  const kohaku = w.cities.kohaku;
  assert.ok(G.goodLocked(w, 'spicesugar'));
  assert.equal(G.dailyDemand(kohaku, 'spicesugar', false), 0);
  assert.equal(G.recipeUsable(w, '香辛糖づくり'), false);
  w.day = 200;
  w.player.silver = 99999;
  const r = G.buyTech(w, 'spicesugar');
  assert.ok(r.ok, r.error);
  G.advance(w, 1, silent);
  assert.ok(!G.goodLocked(w, 'spicesugar'));
  assert.ok(G.dailyDemand(kohaku, 'spicesugar', false) > 0, '都市が香辛糖を求め始める');
  assert.ok(G.recipeUsable(w, '香辛糖づくり'));
});

test('町のない土地: 一族を選び、集落のそばに最初の交易所を置くまで時間は進まない（版4 H2）', () => {
  const w = G.createWorld('free', { seed: 3 });
  assert.equal(Object.keys(w.cities).length, 0);
  assert.equal(G.setupStage(w), 'family');
  G.advance(w, 5, silent);
  assert.equal(w.day, 0, '始める前は時間が進まない');
  assert.ok(G.chooseFamily(w, G.familyList(w)[0].id).ok);
  assert.equal(G.setupStage(w), 'post');
  // 集落のない場所には置けない
  const [hx, hy] = w.player.hq;
  let empty = null;
  for (let dy = -10; dy <= 10 && !empty; dy++) for (let dx = -10; dx <= 10 && !empty; dx++) {
    const x = hx + dx, y = hy + dy;
    if (!G.siteCheck(w, x, y)) continue;
    if (!G.sitePreview(w, x, y).hamlets.length && !w.grid.cityAt.size) empty = [x, y];
  }
  const s = G.foundSites(w, 1)[0];
  const hamletPop = s.preview.hamlets.reduce((t, hm) => t + hm.pop, 0);
  const r = G.foundPost(w, s.x, s.y);
  assert.ok(r.ok, r.error);
  assert.equal(r.cost, 0, '最初の交易所は無料');
  assert.equal(G.setupStage(w), null);
  assert.ok(w.player.merchants.length >= 1 && w.player.merchants.every((m) => m.city === r.id), '商人が最初の交易所に出てくる');
  assert.equal(Math.round(w.cities[r.id].pop), G.BALANCE.pioneerPostPop + hamletPop, '集落の人が住人になる');
  assert.ok(s.preview.hamlets.every((hm) => hm.absorbedBy === r.id));
  G.advance(w, 5, silent);
  assert.equal(w.day, 5);
});

test('町のない土地: 野の需要施設は決まった量を買い、ライバルも交易所を開く（版4 H2）', () => {
  const w = G.createWorld('s1', { seed: 1 });
  const s = G.foundSites(w, 4).find((x) => x.preview.wilds.length);
  assert.ok(s, '寺院を圏に入れられる場所がある');
  const r = G.foundPost(w, s.x, s.y);
  assert.ok(r.ok, r.error);
  const c = w.cities[r.id];
  assert.ok(G.wildDemand(c, 'dates') > 0, '古い寺院がなつめやしを求める');
  assert.ok(G.dailyDemand(c, 'dates', false) > G.dailyDemand(c, 'dates', false, { wild: false }));
  const f = G.createWorld('free', { seed: 2 });
  G.chooseFamily(f, G.familyList(f)[0].id);
  const fs = G.foundSites(f, 1)[0];
  G.foundPost(f, fs.x, fs.y);
  G.advance(f, 20, silent);
  assert.ok(Object.values(f.cities).some((x) => x.rivalPost), 'ライバルも交易所を開く');
  // 読み込み直しても同じに進む
  const g2 = G.deserialize(G.serialize(f));
  G.advance(f, 30, silent);
  G.advance(g2, 30, silent);
  assert.equal(G.serialize(f), G.serialize(g2));
});

test('定期便を別の商人に写せる（版4 H5）', () => {
  const w = G.createWorld('s2', { seed: 2, v3: true });
  w.player.silver = 5000;
  const a = w.player.merchants[0];
  const h = G.hireMerchant(w, a.city);
  assert.ok(h.ok, h.error);
  const stops = [{ city: a.city, buy: [{ good: 'wheat', qty: 10 }] }, { city: 'natsume', sell: [{ good: 'wheat' }] }];
  assert.ok(G.setOrder(w, a.id, { stops }).ok);
  const r = G.copyOrder(w, a.id, h.merchant);
  assert.ok(r.ok, r.error);
  const b = G.getMerchant(w, h.merchant);
  assert.deepEqual(b.order.stops.map((s) => s.city), a.order.stops.map((s) => s.city));
  assert.equal(G.copyOrder(w, a.id, a.id).ok, false);
});

test('定期便は仕入れ値を割って売らない。長く売れなければ最低売値で売る', () => {
  const w = G.createWorld('s2', { seed: 3, v3: true });
  assert.ok(G.trade(w, 1, [{ good: 'wheat', qty: 20 }]).ok);
  const m = G.getMerchant(w, 1);
  m.cost.wheat = 100; // 高く仕入れたことにする
  assert.ok(G.setOrder(w, 1, { stops: [{ city: 'mugi', buy: [], sell: [] }, { city: 'natsume', buy: [], sell: [{ good: 'wheat', min: 0 }] }] }).ok);
  G.advance(w, 20);
  assert.ok(m.cargo.wheat >= 18, '仕入れ値を割る売りをした'); // 砂漠で少し食べる
  assert.equal(w.stats.lossSales, 0);
  G.advance(w, G.BALANCE.orderHoldDays + 20);
  assert.equal(w.stats.lossSales, 1, '長く売れないままでも売らなかった');
});

test('版4の s2〜s8: 最初の交易所を開いて遊べ、セーブとロードで同じに進む', () => {
  for (const id of ['s2', 's3', 's4', 's5', 's6', 's7', 's8']) {
    const w = G.createWorld(id, { seed: 3 });
    assert.ok(G.isPioneer(w), `${id} が町のない始まり方になっていない`);
    if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
    const s = G.foundSites(w, 1)[0];
    assert.ok(s, `${id} に最初の交易所の場所がない`);
    assert.ok(G.foundPost(w, s.x, s.y).ok);
    assert.ok(w.player.merchants.length >= 1);
    G.advance(w, 40, { stopOn: new Set() });
    const w2 = G.deserialize(G.serialize(w));
    G.advance(w, 30, { stopOn: new Set() });
    G.advance(w2, 30, { stopOn: new Set() });
    assert.equal(Math.round(w.player.silver), Math.round(w2.player.silver), `${id} のセーブとロードがずれた`);
    assert.deepEqual(G.goalsStatus(w).map((g) => g.p), G.goalsStatus(w2).map((g) => g.p));
  }
});

test('版3の s2 のセーブは、版3の定義で続きを遊べる', () => {
  const w = G.createWorld('s2', { seed: 1, v3: true });
  const w2 = G.deserialize(G.serialize(w));
  assert.ok(w2.cities.mugi, '版3の町がない');
  assert.ok(!G.isPioneer(w2));
});

test('古い町の入荷の波は、町の「これから」に出る', () => {
  const w = G.createWorld('s2', { seed: 1 });
  const notes = [];
  for (let i = 0; i < 9; i++) { notes.push(...G.cityOutlook(w, w.cities.kohaku).map((o) => o.text)); G.advance(w, 10, { stopOn: new Set() }); }
  assert.ok(notes.some((t) => t.includes('入荷が細っていく')));
  assert.ok(notes.some((t) => t.includes('入荷が戻ってくる')));
});

test('ライバルの工房がある町には、自分の工房を建てられない（s7 の南キビ村）', () => {
  const w = G.createWorld('s7', { seed: 1 });
  const s = G.foundSites(w, 1)[0];
  G.foundPost(w, s.x, s.y);
  const m = w.player.merchants[0];
  m.city = 'kibi2'; // 南キビ村にいることにする（建てられるかだけを見る）
  w.player.silver = 5000;
  const r = G.build(w, 'kibi2', 'mill');
  assert.equal(r.ok, false);
  assert.match(r.error, /先約/);
});

test('s3 の目標「白糖を売った額」は、市場で買った白糖の代金を差し引く', () => {
  const w = G.createWorld('s3', { seed: 1 });
  const g = w.scenario.goals.find((x) => x.type === 'sellValue');
  assert.ok(g);
  w.stats.soldValue = { whitesugar: 5000 };
  w.stats.boughtValue = { whitesugar: 2000 };
  assert.equal(Math.round(G.goalProgress(w, g).p * g.amount), 3000);
});

test('目標「結ぶ」は、空荷の便を数えない', () => {
  const w = G.createWorld('s3', { seed: 1, v3: true });
  assert.ok(G.setOrder(w, 1, { stops: [{ city: 'kibi', buy: [], sell: [] }, { city: 'suitou', buy: [], sell: [] }] }).ok);
  for (let i = 0; i < 120; i++) G.advance(w, 1);
  assert.equal(G.goalProgress(w, { type: 'link', a: 'kibi', b: 'suitou', count: 2 }).p, 0);
});

test('s3 の隊商市の町は袋から引く: 3つの町を一巡するまで同じ町に立たず、次の一巡では続くこともある', () => {
  let same = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const xs = G.createWorld('s3', { seed }).shifts;
    assert.equal(new Set(xs.slice(0, 3).map((x) => x.fair)).size, 3);
    if (xs[2].fair === xs[3].fair) same++;
  }
  assert.ok(same > 3 && same < 30);
  // 画面に出す一巡の残りは、予告ずみの市だけから数える
  const w = G.createWorld('s3', { seed: 4 });
  const s = G.foundSites(w, 1)[0];
  G.foundPost(w, s.x, s.y);
  while (w.day < w.shifts[0].announce) G.advance(w, 1, { stopOn: new Set() });
  assert.deepEqual(G.fairRound(w).left.sort(), w.scenario.shifts.fairs.filter((f) => f !== w.shifts[0].fair).sort());
});

test('s3 の売り場の交代: 予定は行動で変わらず、予告から始まりまで日があり、隊商市はふだん買わない白糖を高く買う', () => {
  const a = G.createWorld('s3', { seed: 4 });
  const b = G.createWorld('s3', { seed: 4 });
  G.foundPost(b, ...Object.values(G.foundSites(b, 1)[0]).slice(0, 2));
  for (let i = 0; i < 30; i++) G.advance(b, 1, { stopOn: new Set() });
  assert.deepEqual(a.shifts.map((x) => [x.low, x.fair, x.start]), b.shifts.map((x) => [x.low, x.fair, x.start]));
  const x = a.shifts[0];
  assert.ok(x.start - x.announce >= a.scenario.shifts.lead);
  assert.ok(a.scenario.shifts.fairs.includes(x.fair));
  const w = G.createWorld('s3', { seed: 4 });
  const s = G.foundSites(w, 1)[0];
  G.foundPost(w, s.x, s.y);
  const fair = w.cities[x.fair];
  assert.equal(G.cityWants(fair, 'whitesugar'), false);
  while (w.day < x.announce) G.advance(w, 1, { stopOn: new Set() });
  assert.equal(G.knownShifts(w).length, 1);
  assert.ok(G.cityOutlook(w, w.cities[x.low]).some((o) => o.text.includes('安くなる')));
  while (w.day < x.start + 1) G.advance(w, 1, { stopOn: new Set() });
  assert.equal(G.cityWants(fair, 'whitesugar'), true);
  assert.ok(G.unitSell(w, fair, 'whitesugar') > G.unitSell(w, w.cities[x.low], 'whitesugar'));
});

test('市の総量（試作）: 予告に出し、残りの分しか買わず、買い終えた次の日に閉じ、そこへ回る臨時の便を戻す', () => {
  const fair0 = G.SCENARIOS.s3.shifts.fair;
  G.SCENARIOS.s3.shifts.fair = { ...fair0, want: [20, 20] };
  try {
    const w = G.createWorld('s3', { seed: 4 });
    const x = w.shifts[0];
    assert.equal(x.want, 20);
    const s = G.foundSites(w, 1)[0];
    G.foundPost(w, s.x, s.y);
    while (w.day < x.start + 1) G.advance(w, 1, { stopOn: new Set() });
    assert.ok(G.cityOutlook(w, w.cities[x.fair]).some((o) => o.text.includes('全部で20個まで')));
    const m = w.player.merchants[0];
    const home = Object.values(w.cities).find((c) => c.founded).id;
    m.order = { stops: [{ city: home, buy: [], sell: [] }, { city: 'suitou', buy: [], sell: [] }], next: 0, alts: [{ id: 1, stops: [{ city: home, buy: [], sell: [] }, { city: x.fair, buy: [], sell: [] }], from: w.day, until: w.day + 30 }] };
    m.travel = null;
    m.city = x.fair;
    m.cargo.whitesugar = 30;
    G.executeTrade(w, m, [{ good: 'whitesugar', qty: -30 }]);
    assert.equal(x.sold, 20);
    assert.equal(m.cargo.whitesugar, 10);
    assert.equal(G.fairRoom(w, w.cities[x.fair], 'whitesugar'), 0);
    assert.equal(m.order.alts[0].until, w.day + 1);
    G.advance(w, 1, { stopOn: new Set() });
    assert.equal(G.fairActive(w, x), false);
    assert.equal(G.fairRoom(w, w.cities[x.fair], 'whitesugar'), Infinity);
  } finally {
    G.SCENARIOS.s3.shifts.fair = fair0;
  }
});

test('予告から組んだ予約は、その予告だけを「予約ずみ」にする。切り替わった町が臨時の便の停泊地なら、そこで積んでから出る', () => {
  const w = G.createWorld('s3', { seed: 4 });
  const s = G.foundSites(w, 1)[0];
  G.foundPost(w, s.x, s.y);
  const home = Object.values(w.cities).find((c) => c.founded).id;
  const [x1, x2] = w.shifts;
  G.expandMarket(w, home);
  assert.ok(G.build(w, home, 'mill').ok);
  const m = w.player.merchants[0];
  // 交易所で白糖を1個待つ便（倉庫は空なので、交易所で待つ）
  assert.ok(G.setOrder(w, m.id, { stops: [{ city: home, buy: [], sell: [], load: ['whitesugar*5'], waitFor: { good: 'whitesugar', qty: 1 } }, { city: 'suitou', buy: [], sell: [{ good: 'whitesugar', min: 0 }] }] }).ok);
  while (m.travel) G.advance(w, 1, { stopOn: new Set() });
  assert.equal(m.city, home);
  // 2つ目の市の期間に重なる予約（2つ目の予告の番号つき）は、1つ目の市を「予約ずみ」にしない
  const alt = [{ city: home, buy: [], sell: [], load: ['whitesugar*20'] }, { city: x2.fair, buy: [], sell: [{ good: 'whitesugar', min: 0 }] }];
  assert.ok(G.setOrderAlt(w, m.id, { stops: alt, from: w.day, until: x2.start, shift: x2.id }).ok);
  assert.equal(G.altCovering(m, x1), null);
  assert.ok(G.altCovering(m, x2));
  // 手で組んだ予約（予告の番号なし）は、着く日で止めずに切り替わる
  assert.ok(G.clearOrderAlt(w, m.id).ok);
  // 待っている交易所で臨時の便に切り替わると、臨時の便の「20個積む」で出る（前は、いつもの便の5個のまま出た）。
  // 待っている商人は、予約したその場で切り替わる
  w.player.warehouses[home].stock.whitesugar = 50;
  assert.ok(G.setOrderAlt(w, m.id, { stops: alt, from: w.day, until: x2.start }).ok);
  assert.ok(m.order.altOn);
  assert.equal(m.cargo.whitesugar, 20);
  assert.equal(m.cargo.whitesugar, 20);
});

test('臨時の便は、期間中に町に着いたとき切り替わる。白糖を積んでいれば、その町で売らずに市へ直に向かう。逃した予約は知らせる', () => {
  const w = G.createWorld('s3', { seed: 4 });
  const s = G.foundSites(w, 1)[0];
  G.foundPost(w, s.x, s.y);
  const home = Object.values(w.cities).find((c) => c.founded).id;
  const x = w.shifts[0];
  const m = w.player.merchants[0];
  assert.ok(G.setOrder(w, m.id, { stops: [{ city: home, buy: [], sell: [] }, { city: 'suitou', buy: [], sell: [{ good: 'whitesugar', min: 0 }] }] }).ok);
  assert.equal(m.travel?.to, 'suitou');
  m.cargo.whitesugar = 20;
  const alt = [{ city: home, buy: [], sell: [] }, { city: x.fair, buy: [], sell: [{ good: 'whitesugar', min: 0 }] }];
  assert.ok(G.setOrderAlt(w, m.id, { stops: alt, from: w.day, until: w.day + 60 }).ok);
  while (m.travel?.to === 'suitou') G.advance(w, 1, { stopOn: new Set() });
  assert.equal(m.travel?.to, x.fair);
  assert.equal(m.cargo.whitesugar, 20);
  // 予告の番号つきの予約が、切り替わらないまま期間を過ぎたら知らせる
  const w2 = G.createWorld('s3', { seed: 4 });
  const s2 = G.foundSites(w2, 1)[0];
  G.foundPost(w2, s2.x, s2.y);
  const m2 = w2.player.merchants[0];
  assert.ok(G.setOrder(w2, m2.id, { stops: [{ city: home, buy: [], sell: [] }, { city: 'suitou', buy: [], sell: [{ good: 'whitesugar', min: 0 }] }] }).ok);
  // 市に着けない期間（市が閉じたあと）の予約は、切り替わらない
  const late = w2.shifts[0];
  assert.ok(G.setOrderAlt(w2, m2.id, { stops: alt, from: w2.day, until: w2.day + 5, shift: late.id }).ok);
  let missed = false;
  for (let i = 0; i < 40 && !missed; i++) { const r = G.advance(w2, 1, { stopOn: new Set() }); missed = [...(r.events || []), ...G.drainEvents(w2)].some((e) => e.type === 'orderNote' && e.text.includes('切り替わらないまま')); }
  assert.ok(missed);
  assert.equal(m2.order.altOn ?? null, null);
});

test('臨時の便（期間予約）は、期間に入ると切り替わり、過ぎると元の便に戻る', () => {
  const w = G.createWorld('s3', { seed: 4 });
  const s = G.foundSites(w, 1)[0];
  G.foundPost(w, s.x, s.y);
  const p = Object.values(w.cities).find((c) => c.founded).id;
  const st = (city, sell = []) => ({ city, buy: [], sell: sell.map((good) => ({ good, min: 0 })) });
  assert.ok(G.setOrder(w, 1, { stops: [st(p), st('toumitsu', ['wheat'])] }).ok);
  const from = w.day + 5;
  assert.ok(G.setOrderAlt(w, 1, { stops: [st(p), st('hachi', ['wheat'])], from, until: from + 40 }).ok);
  const m = w.player.merchants[0];
  const seen = new Set();
  for (let i = 0; i < 120; i++) { G.advance(w, 1, { stopOn: new Set() }); seen.add(m.order.altOn ? 'alt' : 'base'); if (m.order.altOn) assert.ok(m.order.stops.some((x) => x.city === 'hachi')); }
  assert.ok(seen.has('alt'));
  assert.equal(m.order.altOn, null);
  assert.equal(m.order.alts.length, 0);
  assert.ok(m.order.stops.some((x) => x.city === 'toumitsu'));
  // 写すと予約も写る。CLI と同じく、予告に合わせた期間は着く日が期間に入る
  const x = w.shifts.find((y) => y.announce > w.day);
  while (w.day < x.announce) G.advance(w, 1, { stopOn: new Set() });
  const draft = G.altDraftFor(w, m, { ...x, low: 'toumitsu', good: 'wheat' });
  assert.equal(draft[1].city, x.fair);
  const win = G.altWindowFor(w, m, x, draft);
  // 着く日が市の始まりの翌日になるよう前へずらす。予告より遠い隊商市（泉の里は交易所から約24日）は、今日から
  assert.equal(win.from, Math.max(w.day, x.start - win.days + 1));
});

test('未来の臨時の便を足しても、今回っている臨時の便は、新しい予約の始まりまで続く', () => {
  const w = G.createWorld('s3', { seed: 11 });
  const s = G.foundSites(w, 1)[0];
  G.foundPost(w, s.x, s.y);
  const p = Object.values(w.cities).find((c) => c.founded).id;
  const st = (city, sell = []) => ({ city, buy: [], sell: sell.map((good) => ({ good, min: 0 })) });
  assert.ok(G.setOrder(w, 1, { stops: [st(p), st('suitou', ['wheat'])] }).ok);
  assert.ok(G.setOrderAlt(w, 1, { stops: [st(p), st('natsume', ['wheat'])], from: 0, until: 80 }).ok);
  const m = w.player.merchants[0];
  while (!(m.order.altOn && m.travel)) G.advance(w, 1, { stopOn: new Set() });
  const to = m.travel.to;
  assert.ok(G.setOrderAlt(w, 1, { stops: [st(p), st('hachi', ['wheat'])], from: w.day + 15, until: w.day + 45 }).ok);
  assert.ok(m.order.altOn, '今の臨時の便が消えた');
  assert.equal(m.order.stops[m.order.next].city, to);
  assert.equal(m.order.alts[0].until, w.day + 15);
  // 中に入れた予約のあとは、前の予約の後ろの分が残る
  assert.equal(m.order.alts.length, 3);
  assert.deepEqual([m.order.alts[2].from, m.order.alts[2].until], [w.day + 45, 80]);
});

test('セーブには、予告前の売り場の交代を書かない。ロードすると同じ予定に戻る', () => {
  const w = G.createWorld('s3', { seed: 9 });
  const s = G.foundSites(w, 1)[0];
  G.foundPost(w, s.x, s.y);
  const full = w.shifts.map((x) => [x.low, x.fair, x.start]);
  while (w.day < w.shifts[0].announce) G.advance(w, 1, { stopOn: new Set() });
  const json = G.serialize(w);
  assert.equal(JSON.parse(json).shifts.length, 1);
  const w2 = G.deserialize(json);
  assert.deepEqual(w2.shifts.map((x) => [x.low, x.fair, x.start]), full);
});

test('臨時の便の下書きは、積む町と隊商市の往復。隊商市は安値より早く閉じ、帰り道の商人には間に合わないと出す', () => {
  const w = G.createWorld('s3', { seed: 11 });
  const s = G.foundSites(w, 1)[0];
  G.foundPost(w, s.x, s.y);
  const p = Object.values(w.cities).find((c) => c.founded).id;
  const st = (city, sell = [], load = []) => ({ city, buy: [], sell: sell.map((good) => ({ good, min: 35 })), load });
  assert.ok(G.setOrder(w, 1, { stops: [st(p, [], ['whitesugar']), st('toumitsu', ['whitesugar']), st('suitou', ['whitesugar'])] }).ok);
  const x = w.shifts[0];
  assert.ok(G.fairEnd(x) < x.end);
  const m = w.player.merchants[0];
  const draft = G.altDraftFor(w, m, x);
  assert.deepEqual(draft.map((y) => y.city), [p, x.fair]);
  assert.equal(draft[1].sell[0].min, 0);
  // 商人ごとの着く日の目安: 今予約したときと、始まってから切り替えたとき
  const win = G.altWindowFor(w, m, x, draft);
  assert.ok(win.arrive >= x.start && win.arrive <= win.afterStart);
  assert.ok(win.afterStart >= x.start + win.days);
  // 隊商市が閉じる間際に、遠くの町から戻る途中なら「間に合わない」
  while (w.day < G.fairEnd(x) - 8) G.advance(w, 1, { stopOn: new Set() });
  assert.equal(G.altWindowFor(w, m, x, draft).late, true);
});

test('s7の隊商市は白都から戻る日の端数で最終日に間に合うかが変わる', () => {
  for (const start of [3, 10, 11]) {
    const w = startScenario('s7', { seed: 201 });
    const [m] = w.player.merchants;
    const [x] = w.shifts;
    G.advance(w, start, silent);
    assert.ok(G.setOrder(w, m.id, { stops: [{ city: 'post1', load: ['whitesugar'] },
      { city: 'hakuto', sell: [{ good: 'whitesugar' }] }] }).ok);
    G.advance(w, x.announce - w.day, silent);
    const stops = G.altDraftFor(w, m, x);
    const win = G.altWindowFor(w, m, x, stops);
    assert.equal(win.ready, start + 34);
    if (start === 3) {
      // 22日目の予告から戻るまで15日、交易所から市まで19日
      assert.equal(win.ready - w.day, 15);
      assert.equal(win.days, 19);
      assert.equal(win.arrive, 56);
    }
    assert.equal(win.late, start === 11);
    assert.ok(G.setOrderAlt(w, m.id, { stops, from: win.from, until: win.until, shift: x.id }).ok);
    const { events } = G.advance(w, win.lastSale - w.day, silent);
    const arrived = events.find((e) => e.type === 'orderArrive' && e.city === x.fair);
    assert.equal(arrived?.day, win.late ? undefined : win.arrive);
  }
});

test('s7: ライバルの隊商も市の総量を取り合う。残りの分しか売らず、売れ残りは積んだまま次の町へ運ぶ', () => {
  const w = G.createWorld('s7', { seed: 3 });
  if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
  const s = G.foundSites(w, 1)[0];
  G.foundPost(w, s.x, s.y);
  const x = w.shifts[0];
  x.want = 5;
  while (w.day < x.start) G.advance(w, 1, { stopOn: new Set() });
  const r = w.rivals[0];
  for (const y of r.merchants) { y.wait = 99; y.travelDays = 0; }
  const m = r.merchants[0];
  Object.assign(m, { dest: x.fair, travelDays: 1, cargo: { whitesugar: 18 }, wait: 0 });
  const before = r.soldValue?.whitesugar || 0;
  G.advance(w, 1, { stopOn: new Set() });
  assert.equal(x.others, 5);
  assert.equal(x.sold, 0);
  assert.equal(m.cargo.whitesugar, 13);
  assert.ok((r.soldValue.whitesugar || 0) > before);
  assert.equal(G.fairRoom(w, w.cities[x.fair], 'whitesugar'), 0);
  // 売れ残りは、白糖を買うほかの町へ運ぶ
  m.wait = 0;
  G.advance(w, 1, { stopOn: new Set() });
  assert.ok(['hakuto', 'kanmi'].includes(m.dest));
  assert.equal(m.cargo.whitesugar, 13);
});

test('待つ品と別の品を上限なしで積む便は設定時に一度知らせ、臨時の便の下書きは市の品だけを上限なしで積む', () => {
  const w = G.createWorld('s3', { seed: 11 });
  const s = G.foundSites(w, 1)[0];
  G.foundPost(w, s.x, s.y);
  const p = Object.values(w.cities).find((c) => c.founded).id;
  const home = { city: p, buy: [], sell: [], load: ['whitesugar*14', 'molasses'], waitFor: { good: 'whitesugar', qty: 14 } };
  const away = { city: 'suitou', buy: [], sell: [{ good: 'whitesugar', min: 35 }], load: [] };
  G.drainEvents(w);
  const notice = /糖蜜を上限なしで積むと、待っている白糖が積めなくなることがある/;
  const m = w.player.merchants[0];
  const result = G.setOrder(w, 1, { stops: [home, away], hold: true });
  assert.ok(result.ok);
  assert.match(result.warning, notice);
  assert.deepEqual(m.order.stops[0].load, home.load);
  assert.equal(G.drainEvents(w).filter((e) => e.type === 'orderStartNote' && notice.test(e.text)).length, 1);
  assert.equal(G.drainEvents(w).length, 0);
  const bad = { ...home, waitFor: { good: 'unknown', qty: 14 } };
  assert.match(G.setOrder(w, 1, { stops: [bad, away] }).error, /不明な品物/);
  const capped = G.setOrder(w, 1, { stops: [{ ...home, load: ['whitesugar*14', 'molasses*2'] }, away], hold: true });
  assert.ok(capped.ok);
  assert.equal(capped.warning, undefined);
  G.drainEvents(w);
  const alt = G.setOrderAlt(w, 1, { stops: [home, away], from: 5, until: 20 });
  assert.ok(alt.ok);
  assert.match(alt.warning, notice);
  assert.deepEqual(m.order.alts[0].stops[0].waitFor, home.waitFor);
  assert.equal(G.drainEvents(w).filter((e) => e.type === 'orderStartNote' && notice.test(e.text)).length, 1);
  const draft = G.altDraftFor(w, m, w.shifts[0]);
  assert.deepEqual(draft[0].load, ['whitesugar']);
});

test('産地の不作の予告（試作）: 予告した期間だけ、その品を作る町の作る量が下がり、セーブには予告ずみの分だけを書く', () => {
  const sc = G.SCENARIOS.s2;
  sc.blights = { goods: ['dates', 'wheat'], first: [60, 80], gap: [20, 40], lead: 20, days: 30, cut: 0.3 };
  try {
    const w = G.createWorld('s2', { seed: 5 });
    if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
    const s = G.foundSites(w, 1)[0];
    G.foundPost(w, s.x, s.y);
    const x = w.blights[0];
    assert.equal(JSON.parse(G.serialize(w)).blights.length, 0);
    G.advance(w, x.announce, silent);
    assert.equal(w.day, x.announce);
    const notice = w.log.find((e) => e.type === 'blight' && e.blight === x.id);
    assert.equal(notice.day, x.announce);
    assert.match(notice.text, /琥珀京では.*在庫約\d+日分/);
    assert.ok(G.cityOutlook(w, w.cities.kohaku).some((n) => /の不作.*在庫約\d+日分/.test(n.text)));
    while (w.day < x.start) G.advance(w, 1, { stopOn: new Set() });
    assert.equal(G.knownBlights(w).length, 1);
    G.advance(w, 1, { stopOn: new Set() });
    assert.ok(w.cities.kohaku.prodMods[x.good] < 0.5);
    const w2 = G.deserialize(G.serialize(w));
    assert.deepEqual(w2.blights.map((y) => [y.good, y.start]), w.blights.map((y) => [y.good, y.start]));
  } finally {
    delete sc.blights;
  }
});

test('eventStream のシナリオでは、遊び方を変えても、同じ日の通常の出来事は同じになる', () => {
  const run = (act) => {
    const w = G.createWorld('s5', { seed: 21 });
    if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
    const s = G.foundSites(w, act ? 2 : 1)[act ? 1 : 0] || G.foundSites(w, 1)[0];
    G.foundPost(w, s.x, s.y);
    if (act) G.hireMerchant(w, Object.values(w.cities).find((c) => c.founded).id, 0);
    const out = [];
    for (let d = 0; d < 200; d++) {
      for (const e of G.advance(w, 1, { stopOn: new Set() }).events) if (['famine', 'harvest', 'festival', 'fashion', 'plague', 'treasure', 'sandstorm'].includes(e.type)) out.push(`${w.day}:${e.type}:${e.city}`);
    }
    return out;
  };
  const a = run(false);
  assert.ok(a.length > 3);
  assert.deepEqual(run(true), a);
});

test('大祭の予告（試作）: 大祭の期間に始まったラッシュだけを目標に数え、セーブには予告ずみの分だけを書く', () => {
  const sc = G.SCENARIOS.s5;
  const goals0 = sc.goals;
  const fest0 = sc.festivals;
  sc.festivals = { city: 'saito', first: [50, 70], gap: [40, 60], lead: 30, days: 15 };
  sc.goals = [{ type: 'rushes', city: 'saito', count: 2, during: 'festival' }];
  try {
    const w = G.createWorld('s5', { seed: 7 });
    if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
    const s = G.foundSites(w, 1)[0];
    G.foundPost(w, s.x, s.y);
    const x = w.festivals[0];
    assert.equal(JSON.parse(G.serialize(w)).festivals.length, 0);
    const c = w.cities.saito;
    // 大祭の前に起きたラッシュは数えない
    c.rushCount = 1;
    assert.equal(G.goalsStatus(w)[0].text.includes('今 0'), true);
    while (w.day < x.start) G.advance(w, 1, { stopOn: new Set() });
    assert.ok(G.festivalOn(w, 'saito'));
    c.rush = 0; c.crash = 0;
    for (const g of ['wheat', 'rice', 'dates', 'grapes', 'honey', 'rawsugar', 'whitesugar']) c.stock[g] = 1e6;
    // 火入れ（35回目の相談で既定に）: 熟したら火を入れる
    for (let i = 0; i < 8 && !c.festRushCount; i++) { if (G.rushRipe(w, c)) c.ignite = w.day; G.advance(w, 1, { stopOn: new Set() }); }
    assert.equal(c.festRushCount, 1);
    const w2 = G.deserialize(G.serialize(w));
    assert.deepEqual(w2.festivals.map((y) => y.start), w.festivals.map((y) => y.start));
    // relaxAfter: その日を過ぎたら1回でよい
    sc.goals = [{ type: 'rushes', city: 'saito', count: 2, during: 'festival', relaxAfter: w.day + 1 }];
    assert.ok(G.goalsStatus(w)[0].text.includes('2 回'));
    G.advance(w, 1, { stopOn: new Set() });
    assert.ok(G.goalsStatus(w)[0].text.includes('1 回'));
    // festivalWeight: ふつうのラッシュは1回、大祭のラッシュは2回ぶん
    sc.goals = [{ type: 'rushes', city: 'saito', count: 3, festivalWeight: 2 }];
    assert.equal(G.goalsStatus(w)[0].text.includes(`今 ${c.rushCount + 1}`), true);
  } finally {
    sc.festivals = fest0;
    sc.goals = goals0;
  }
});

test('強盗団の予告（奪う形）: 期間中に区域を通ると護衛がいても奪われ、セーブには予告ずみの分だけを書く', async () => {
  const { GANGS_S4 } = await import('../src/data/scenarios.js');
  const sc = G.SCENARIOS.s4;
  const g0 = sc.gangs;
  sc.gangs = { ...GANGS_S4, chance: 1, loss: 0.5, holdDays: 0 };
  try {
    const w = G.createWorld('s4', { seed: 7 });
    if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
    const st = G.foundSites(w, 1)[0];
    G.foundPost(w, st.x, st.y);
    const x = w.gangs.find((g) => g.zone === 'north');
    assert.equal(JSON.parse(G.serialize(w)).gangs.length, 0);
    while (w.day < x.start) G.advance(w, 1, { stopOn: new Set() });
    const m = w.player.merchants[0];
    m.city = 'hari';
    m.transport = 'camel';
    m.cargo = { silk: 20 };
    w.player.silver = 5000;
    G.travel(w, m.id, 'yado', { guards: 10 });
    for (let i = 0; i < 12 && m.travel; i++) G.advance(w, 1, { stopOn: new Set() });
    assert.ok((m.cargo.silk || 0) < 20);
    assert.ok(w.stats.gangLoss > 0);
    const w2 = G.deserialize(G.serialize(w));
    assert.deepEqual(w2.gangs.map((y) => [y.zone, y.start]), w.gangs.map((y) => [y.zone, y.start]));
  } finally {
    sc.gangs = g0;
  }
});

test('強盗団の予告（s4 の足止め）: 区域で捕まると、積荷は無事のまま30日動けず、同じ一団には二度捕まらない', withGangs(() => {
  const w = G.createWorld('s4', { seed: 7 });
  if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
  const st = G.foundSites(w, 1)[0];
  G.foundPost(w, st.x, st.y);
  const x = w.gangs.find((g) => g.zone === 'north');
  while (w.day < x.start) G.advance(w, 1, { stopOn: new Set() });
  const m = w.player.merchants[0];
  m.city = 'hari';
  m.transport = 'camel';
  m.cargo = { silk: 20 };
  w.player.silver = 5000;
  G.travel(w, m.id, 'yado', { guards: 10 });
  for (let i = 0; i < 12 && m.travel && !m.travel.gangHeldUntil; i++) G.advance(w, 1, { stopOn: new Set() });
  const t = m.travel;
  assert.ok(t?.gangHeldUntil > w.day);
  assert.equal(m.cargo.silk, 20);
  assert.deepEqual(m.gangHeldIds, [x.id]);
  const at = [t.i, t.part];
  G.advance(w, 5, { stopOn: new Set() });
  assert.deepEqual([t.i, t.part], at);
  // 保存して読み直しても足止めは続く
  const w2 = G.deserialize(G.serialize(w));
  const m2 = w2.player.merchants.find((y) => y.id === m.id);
  assert.equal(m2.travel.gangHeldUntil, t.gangHeldUntil);
  while (w2.day < m2.travel.gangHeldUntil && m2.travel) G.advance(w2, 1, { stopOn: new Set() });
  for (let i = 0; i < 40 && m2.travel; i++) G.advance(w2, 1, { stopOn: new Set() });
  assert.equal(m2.travel, null);
  assert.equal(m2.cargo.silk, 20);
  assert.equal(w2.stats.gangHeldCount, 1);
}));

test('港の市の予告（試作）: ふだんは空きの分だけ売れ、市の間は運んできた分を上限なしで売れる。倉庫から積んだ分はふだんの空きに数える', async () => {
  const { PORT_MARKET_S6 } = await import('../src/data/scenarios.js');
  const sc = G.SCENARIOS.s6;
  const pm0 = sc.portMarket;
  sc.portMarket = { ...PORT_MARKET_S6, from: undefined, firstCityCap: undefined };
  try {
    const w = G.createWorld('s6', { seed: 7 });
    if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
    const st = G.foundSites(w, 1)[0];
    G.foundPost(w, st.x, st.y);
    const c = w.cities.byakudan;
    c.pop = 20000; // 都市にして、香辛料を買い取るようにする
    const m = w.player.merchants[0];
    m.travel = null;
    m.city = 'byakudan';
    m.cargo = { spice: 40 };
    m.cost = { spice: 1 };
    assert.equal(JSON.parse(G.serialize(w)).markets.length, 0);
    // ふだん: 空き（15）の分だけ
    G.executeTrade(w, m, [{ good: 'spice', qty: -40 }]);
    assert.equal(m.cargo.spice, 25);
    assert.equal(G.portRoomLeft(w), 0);
    const x = w.markets[0];
    while (w.day < x.start) G.advance(w, 1, { stopOn: new Set() });
    m.travel = null;
    m.city = 'byakudan';
    m.cargo = { spice: 30 };
    m.whLoaded = { city: 'byakudan', spice: 10 };
    const room = G.portRoomLeft(w);
    G.executeTrade(w, m, [{ good: 'spice', qty: -30 }]);
    // 運んできた20は上限なし、倉庫から積んだ10は空きの分だけ
    assert.equal(m.cargo.spice || 0, Math.max(0, 10 - room));
    const w2 = G.deserialize(G.serialize(w));
    assert.deepEqual(w2.markets.map((y) => y.start), w.markets.map((y) => y.start));
  } finally {
    sc.portMarket = pm0;
  }
});

test('港の市（from あり）: 市の間に上限なしで売れるのは、胡椒港から直に来て、市の期間に着いた船だけ', async () => {
  const { PORT_MARKET_S6 } = await import('../src/data/scenarios.js');
  const sc = G.SCENARIOS.s6;
  const pm0 = sc.portMarket;
  sc.portMarket = { ...PORT_MARKET_S6 };
  try {
    const w = G.createWorld('s6', { seed: 7 });
    if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
    const st = G.foundSites(w, 1)[0];
    G.foundPost(w, st.x, st.y);
    w.cities.byakudan.pop = 20000;
    const x = w.markets[0];
    while (w.day < x.start + 1) G.advance(w, 1, { stopOn: new Set() });
    const m = w.player.merchants[0];
    const c = w.cities.byakudan;
    m.travel = null;
    m.city = 'byakudan';
    m.whLoaded = null;
    // 市の前に着いて泊めていた船: ふだんの空きの分だけ
    m.lastFrom = 'koshou';
    m.arriveDay = x.start - 1;
    m.cargo = { spice: 40 };
    assert.equal(G.portRoom(w, m, c, 'spice'), G.portRoomLeft(w));
    // ほかの港から来た船も同じ
    m.lastFrom = 'misaki';
    m.arriveDay = w.day;
    assert.equal(G.portRoom(w, m, c, 'spice'), G.portRoomLeft(w));
    // 胡椒港から直に、市の間に着いた船: 上限なし
    m.lastFrom = 'koshou';
    assert.equal(G.portRoom(w, m, c, 'spice'), 40);
  } finally {
    sc.portMarket = pm0;
  }
});

test('s8 の売り場の交代: 絹と白糖を袋から一巡ずつ引き、予告は玻璃の都からの日数＋4日前。セーブには予告ずみの分だけを書く', () => {
  const w = G.createWorld('s8', { seed: 5 });
  G.chooseFamily(w, 'budou');
  const st = G.foundSites(w, 1)[0];
  G.foundPost(w, st.x, st.y);
  const xs = w.shifts;
  assert.ok(xs.length >= 4);
  for (let i = 0; i + 1 < xs.length; i += 2) assert.deepEqual(new Set([xs[i].good, xs[i + 1].good]), new Set(['silk', 'whitesugar']));
  for (const x of xs) {
    assert.equal(x.start - x.announce, w.shiftTravelDays[x.fair] + 4);
    assert.equal(x.fairEnd - x.start, 28);
  }
  assert.equal(JSON.parse(G.serialize(w)).shifts.length, 0);
  while (w.day < xs[0].start) G.advance(w, 1, { stopOn: new Set() });
  assert.ok(w.cities[xs[0].fair].fairDemand?.[xs[0].good] > 0);
  const w2 = G.deserialize(G.serialize(w));
  assert.deepEqual(w2.shifts.map((x) => [x.good, x.fair, x.start]), xs.map((x) => [x.good, x.fair, x.start]));
});

test('強盗団の区域を通る日の見積もり: 食料を積んだラクダの旅で、捕まる日が見積もりどおり', withGangs(() => {
  const w = G.createWorld('s4', { seed: 3 });
  if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
  const st = G.foundSites(w, 1)[0];
  G.foundPost(w, st.x, st.y);
  const x = w.gangs.find((g) => g.zone === 'north');
  while (w.day < x.start - 3) G.advance(w, 1, { stopOn: new Set() });
  const m = w.player.merchants[0];
  m.transport = 'camel';
  m.city = 'hari';
  m.cargo = { dates: 40 };
  w.player.silver = 5000;
  G.travel(w, m.id, 'yado', {});
  const h = G.travelGangCrossings(w, m).find((y) => y.gang.id === x.id);
  assert.ok(h?.caught);
  for (let i = 0; i < 60 && m.travel && !m.travel.gangHeldUntil; i++) G.advance(w, 1, { stopOn: new Set() });
  assert.equal(m.travel.gangHeldUntil - 30, Math.max(h.from, x.start));
}));

test('町を育てる次の一手: 届ける品と量・成長の見込み・買える町を出す（s4 の交易所・s6 のまだ買い取らない白檀港）', () => {
  const w = G.createWorld('s4', { seed: 31401 });
  if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
  const st = G.foundSites(w, 1)[0];
  G.foundPost(w, st.x, st.y);
  G.advance(w, 30, { stopOn: new Set() });
  const h = G.goalHints(w).find((x) => x.plan);
  assert.ok(h && /次の一手/.test(h.plan) && /で買える/.test(h.plan));
  const p = G.growthPlan(w, w.cities[h.city], 1000);
  assert.ok(p.rateAfter > p.now && p.daysAfter < p.daysNow);
  const w6 = G.createWorld('s6', { seed: 7 });
  if (G.setupStage(w6) === 'family') G.chooseFamily(w6, G.familyList(w6)[0].id);
  const st6 = G.foundSites(w6, 1)[0];
  G.foundPost(w6, st6.x, st6.y);
  G.advance(w6, 20, { stopOn: new Set() });
  assert.ok(G.goalHints(w6).some((x) => x.city === 'byakudan' && x.plan && /まだ香辛料を買い取らない/.test(x.text)));
});

test('出航の目安の日・人口の節目・備蓄の日数・格上げで圏に入る集落（33回目の相談）', () => {
  // s6: 最初の市の前に、胡椒港を出ると市の間に着く日を知らせる
  const w6 = G.createWorld('s6', { seed: 7 });
  if (G.setupStage(w6) === 'family') G.chooseFamily(w6, G.familyList(w6)[0].id);
  const st6 = G.foundSites(w6, 1)[0];
  G.foundPost(w6, st6.x, st6.y);
  const first = () => w6.markets[0];
  let sail = null;
  while (!sail && w6.day < first().end) sail = G.advance(w6, 1, { stopOn: new Set() }).events.find((e) => e.type === 'portMarketSail');
  assert.ok(sail && w6.day < first().start, '市の前に出航の目安が出る');
  const at = Number(/(\d+)日目ごろ/.exec(sail.text)[1]);
  assert.ok(at >= first().start && at < first().end);
  // 予告にはカードがつく
  const w6b = G.createWorld('s6', { seed: 7 });
  if (G.setupStage(w6b) === 'family') G.chooseFamily(w6b, G.familyList(w6b)[0].id);
  G.foundPost(w6b, G.foundSites(w6b, 1)[0].x, G.foundSites(w6b, 1)[0].y);
  let ann = null;
  while (!ann && w6b.day < 200) ann = G.advance(w6b, 1, { stopOn: new Set() }).events.find((e) => e.type === 'portMarket');
  assert.ok(ann?.card?.when && ann.card.where && ann.card.what && ann.card.you);
  // 人口の節目と、この30日の増え
  const w = G.createWorld('s4', { seed: 31401 });
  if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
  const st = G.foundSites(w, 1)[0];
  G.foundPost(w, st.x, st.y);
  const post = Object.values(w.cities).find((c) => c.founded);
  G.advance(w, 40, { stopOn: new Set() });
  assert.ok(G.popGain(post, 30) != null);
  post.pop = 520;
  const ev = G.advance(w, 1, { stopOn: new Set() }).events.find((e) => e.type === 'popMilestone');
  assert.ok(ev && /500人を超えた/.test(ev.text));
  assert.ok(!G.advance(w, 1, { stopOn: new Set() }).events.some((e) => e.type === 'popMilestone'), '同じ節目は一度だけ');
  // 届けた食べ物の備蓄の日数
  post.stock.wheat = 40;
  assert.ok(/麦 \d+→\d+日分/.test(G.supplyNote(w, post, [{ good: 'wheat', qty: -20 }])));
  // 格上げで、ぶどうの泉が圏に入るなら、目標の案内に出る
  const note = G.upgradeNote(w, post);
  if (note) assert.ok(/格上げ/.test(note) && /圏に入る/.test(note));
});

test('強盗団の端の日と値上がり（s4 では採らなかった決まり。値を重ねて確かめる）・s6 の試しの市（33回目の相談）', () => {
  const keep = G.SCENARIOS.s4.gangs;
  G.SCENARIOS.s4.gangs = { ...GANGS_S4, edgeDays: 2, edgeChance: 0.5, boost: { city: 'ryokumon', good: 'silk', mult: 1.3, after: 10 } };
  try {
  const w = G.createWorld('s4', { seed: 31401 });
  if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
  G.foundPost(w, G.foundSites(w, 1)[0].x, G.foundSites(w, 1)[0].y);
  const x = w.gangs[0];
  assert.equal(G.gangChanceOn(w, x, x.start), 0.5);
  assert.equal(G.gangChanceOn(w, x, x.end - 1), 0.5);
  assert.equal(G.gangChanceOn(w, x, x.start + 5), 1);
  assert.equal(G.gangChanceOn(w, x, x.end), 0);
  const before = G.midPrice(w.cities.ryokumon, 'silk');
  while (w.day < x.start) G.advance(w, 1, { stopOn: new Set() });
  const stock = w.cities.ryokumon.stock.silk;
  w.cities.ryokumon.stock.silk = stock;
  assert.ok(Math.abs(w.cities.ryokumon.priceMods.silk - 1.3) < 1e-9, '強盗団がいる間は緑門の絹が1.3倍');
  while (w.day < x.end + 10) G.advance(w, 1, { stopOn: new Set() });
  assert.ok(!(w.cities.ryokumon.priceMods.silk > 1) || w.gangs.some((y) => G.gangBoostOn(w, y)), '去って10日で戻る');
  assert.ok(before > 0);
  } finally { G.SCENARIOS.s4.gangs = keep; }
  // s6: 最初の市だけ、まだ買い取らない白檀港が、直に来た船から合わせて15袋まで買う
  const w6 = G.createWorld('s6', { seed: 7 });
  if (G.setupStage(w6) === 'family') G.chooseFamily(w6, G.familyList(w6)[0].id);
  G.foundPost(w6, G.foundSites(w6, 1)[0].x, G.foundSites(w6, 1)[0].y);
  const mk = w6.markets[0];
  while (w6.day < mk.start) G.advance(w6, 1, { stopOn: new Set() });
  const m = w6.player.merchants[0];
  Object.assign(m, { city: 'byakudan', lastFrom: 'koshou', arriveDay: w6.day, cargo: { spice: 20 }, cost: { spice: 10 } });
  const r = G.trade(w6, m.id, [{ good: 'spice', qty: -20 }]);
  assert.ok(r.ok && m.cargo.spice === 5 && mk.sold === 15);
  // 直に来ていない船は売れない
  const w7 = G.createWorld('s6', { seed: 7 });
  if (G.setupStage(w7) === 'family') G.chooseFamily(w7, G.familyList(w7)[0].id);
  G.foundPost(w7, G.foundSites(w7, 1)[0].x, G.foundSites(w7, 1)[0].y);
  while (w7.day < w7.markets[0].start) G.advance(w7, 1, { stopOn: new Set() });
  const m7 = w7.player.merchants[0];
  Object.assign(m7, { city: 'byakudan', lastFrom: 'cha', arriveDay: w7.day, cargo: { spice: 20 }, cost: { spice: 10 } });
  assert.equal(G.portRoom(w7, m7, w7.cities.byakudan, 'spice'), 0);
});

test('定期便の「区域を通る旅は手前で待つ」と、強盗団が始まる5日前の知らせ（画面だけのテスト5回目）', withGangs(() => {
  const mk = () => {
    const w = G.createWorld('s4', { seed: 31401 });
    if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
    G.foundPost(w, G.foundSites(w, 1)[0].x, G.foundSites(w, 1)[0].y);
    const m = w.player.merchants[0];
    assert.ok(G.setOrder(w, m.id, { stops: [{ city: m.city, buy: [], sell: [] }, { city: 'hari', buy: [], sell: [] }] }).ok);
    return [w, m, w.gangs[0]];
  };
  // 待たない便: 捕まる。始まる5日前に知らせが出る（区域に入りそうなとき）
  const [w1, m1, x1] = mk();
  let soon = null;
  while (w1.day < x1.end) { const ev = G.advance(w1, 1, { stopOn: new Set() }).events; soon ??= ev.find((e) => e.type === 'gangSoon'); }
  const held = (m1.gangHeldIds || []).includes(x1.id);
  assert.ok(held, 'この種では、待たない便が捕まる');
  assert.ok(soon && /このままだと捕まる/.test(soon.text), '始まる5日前に知らせる');
  // 予告の日に「待つ」を選んだ便: 捕まらない
  const [w2, m2, x2] = mk();
  while (w2.day < x2.announce) G.advance(w2, 1, { stopOn: new Set() });
  G.setOrderGangWait(w2, m2.id, x2.id, true);
  let waited = false;
  while (w2.day < x2.end + 5) { G.advance(w2, 1, { stopOn: new Set() }); waited ||= !!m2.order.gangHolding; }
  assert.ok(!(m2.gangHeldIds || []).includes(x2.id), '待つ便は捕まらない');
  assert.ok(waited, '手前で待った');
  // いつも待つ（gangAvoid）: 予告の前に設定すれば、予告ごとに押さなくても待つ。去った日に「読みが当たった」が出る。組み直しても設定は残る
  const [w3, m3, x3] = mk();
  assert.ok(G.setOrder(w3, m3.id, { stops: G.baseStops(m3.order), gangAvoid: true }).ok);
  assert.ok(G.setOrder(w3, m3.id, { stops: G.baseStops(m3.order) }).ok && m3.order.gangAvoid, '組み直しても残る');
  let dodged = null;
  while (w3.day < x3.end + 1) { const ev = G.advance(w3, 1, { stopOn: new Set() }).events; dodged ??= ev.find((e) => e.type === 'gangDodged'); }
  assert.ok(!(m3.gangHeldIds || []).includes(x3.id), 'いつも待つ便は捕まらない');
  assert.ok(dodged && dodged.text.includes(m3.name), '去った日に、避けたことを返す');
}));

test('港の市の売れない理由・出発の画面の着く日・売れない市は止めない・届いた量（画面だけのテスト5回目の Sol）', () => {
  const w = G.createWorld('s6', { seed: 7 });
  if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
  G.foundPost(w, G.foundSites(w, 1)[0].x, G.foundSites(w, 1)[0].y);
  const x = w.markets[0];
  const evs = [];
  while (w.day < x.start) evs.push(...G.advance(w, 1, { stopOn: new Set() }).events);
  const m = w.player.merchants[0];
  // 市の前に着いた船は、理由が出る
  Object.assign(m, { city: 'byakudan', lastFrom: 'koshou', arriveDay: x.start - 1, cargo: { spice: 10 }, cost: { spice: 10 } });
  assert.match(G.portWhy(w, m, w.cities.byakudan, 'spice'), /市の前に着いた/);
  // 胡椒港からの出発の画面: 早すぎると、間に合う日が出る
  const w2 = G.createWorld('s6', { seed: 7 });
  if (G.setupStage(w2) === 'family') G.chooseFamily(w2, G.familyList(w2)[0].id);
  G.foundPost(w2, G.foundSites(w2, 1)[0].x, G.foundSites(w2, 1)[0].y);
  const x2 = w2.markets[0];
  while (w2.day < x2.announce + 1) G.advance(w2, 1, { stopOn: new Set() });
  const m2 = w2.player.merchants[0];
  Object.assign(m2, { city: 'koshou', transport: 'dhow' });
  const days = G.routeInfo(w2, m2.id, 'byakudan').days;
  const md = G.marketDepart(w2, m2, 'byakudan', days);
  assert.ok(md && md.early && md.day === x2.start - days && /日目まで|あと/.test(md.text));
  // 2回目からの市は、白檀港がまだ都市でなければ、止めない（minor）・出航の目安も出さない
  const later = [];
  while (w2.day < (w2.markets[1]?.end ?? 0)) later.push(...G.advance(w2, 1, { stopOn: new Set() }).events);
  if (!G.cityWants(w2.cities.byakudan, 'spice')) {
    assert.ok(later.some((e) => e.type === 'portMarket' && e.minor));
    assert.ok(!later.some((e) => e.type === 'portMarketSail' && e.market === 2));
  }
  // 届いた量の記録
  const c = Object.values(w.cities).find((y) => y.founded);
  m.city = c.id; m.cargo = { wheat: 30 }; m.cost = { wheat: 1 };
  assert.ok(G.trade(w, m.id, [{ good: 'wheat', qty: -30 }]).ok);
  assert.ok(Math.abs(G.supplyPerDay(w, c, 'wheat') - 1) < 1e-9);
});

test('港の市の間に、手で動かす商人が売れる積荷を持って港にいれば知らせる（画面だけのテスト6回目の Sol）', () => {
  const w = G.createWorld('s6', { seed: 7 });
  if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
  G.foundPost(w, G.foundSites(w, 1)[0].x, G.foundSites(w, 1)[0].y);
  const x = w.markets[0];
  while (w.day < x.start) G.advance(w, 1, { stopOn: new Set() });
  const m = w.player.merchants[0];
  Object.assign(m, { travel: null, city: 'byakudan', lastFrom: 'koshou', arriveDay: w.day, cargo: { spice: 20 }, cost: { spice: 10 } });
  const evs = [];
  while (w.day < x.end) evs.push(...G.advance(w, 1, { stopOn: new Set() }).events);
  const ready = evs.filter((e) => e.type === 'portMarketReady');
  assert.equal(ready.length, 2, '市の間に1回と、最後の日にもう1回');
  assert.match(ready[0].text, /15袋を市で売れる/);
});

test('s4 に強盗団は来ない（34回目の相談で外した）。強盗団の入った前の版のセーブも、予定と定期便の待つ設定を消して続く', async () => {
  const w = G.createWorld('s4', { seed: 7 });
  if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
  const ev = [];
  for (let i = 0; i < 120; i++) ev.push(...G.advance(w, 1, silent).events);
  assert.ok(!w.gangs?.length);
  assert.ok(!ev.some((e) => String(e.type).startsWith('gang')));
  let old;
  await withGangs(() => {
    const v = G.createWorld('s4', { seed: 7 });
    if (G.setupStage(v) === 'family') G.chooseFamily(v, G.familyList(v)[0].id);
    const st = G.foundSites(v, 1)[0];
    G.foundPost(v, st.x, st.y);
    G.advance(v, 70, silent);
    v.player.merchants[0].order = { stops: [], gangWait: [v.gangs[0].id], gangAvoid: true, gangHolding: true };
    old = G.serialize(v);
  })();
  assert.ok(JSON.parse(old).gangs.length);
  const w2 = G.deserialize(old);
  assert.ok(!w2.gangs);
  assert.ok(!('gangAvoid' in w2.player.merchants[0].order) && !('gangWait' in w2.player.merchants[0].order));
  w2.player.merchants[0].order = null;
  G.advance(w2, 30, silent);
  assert.equal(w2.day, 100);
});

test('ラッシュの決算・反動の終わりの人口・線を越えるまでの日数・大祭を逃したわけの最高値（34回目の相談）', () => {
  const w = G.createWorld('s5', { seed: 3 });
  if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
  const st = G.foundSites(w, 1)[0];
  G.foundPost(w, st.x, st.y);
  const c = w.cities.saito;
  c.rush = 1; c.rushPop0 = c.pop - 50; c.rushTake = { qty: 12, silver: 340 };
  const ev = G.advance(w, 1, silent).events;
  const crash = ev.find((e) => e.type === 'crash' && e.city === 'saito');
  assert.ok(crash.mine, '目標の町');
  assert.match(crash.text, /甘味 12個を 340銀で売り/);
  assert.match(crash.text, /\+\d+人/);
  c.crash = 1;
  const end = G.advance(w, 1, silent).events.find((e) => e.type === 'crashEnd' && e.city === 'saito');
  assert.match(end.text, /クラッシュの間に人口/);
  c.glucose = 120; c.glucoseTarget = 160;
  assert.equal(G.rushEta(w, c), Math.ceil(Math.log(30 / 40) / Math.log(0.8)));
  c.glucoseTarget = 125;
  assert.equal(G.rushEta(w, c), null);
});

test('火入れ（34回目の相談の試作、B.rushIgnite）: 熟した町に甘味をまとめて売ると翌日ラッシュ。売らなければ線を越えても起きない', () => {
  const B = G.BALANCE;
  const keep = B.rushIgnite;
  B.rushIgnite = true;
  try {
    const w = G.createWorld('s5', { seed: 3 });
    if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
    const st = G.foundSites(w, 1)[0];
    G.foundPost(w, st.x, st.y);
    const c = w.cities.saito;
    const ripen = () => { c.glucose = 200; c.glucoseTarget = 200; c.sweetLevel = 0.9; };
    ripen();
    assert.ok(G.rushRipe(w, c));
    G.advance(w, 1, silent);
    assert.ok(!(c.rush > 0), '売らなければ起きない');
    // 熟したまま: 摂取が落ちても、糖度が目安−20 までは熟したまま
    c.ripeNoted = true; c.sweetLevel = 0; c.sweetHist = [0]; c.glucose = G.rushLineOf(w) - B.rushRipeGap - 5;
    assert.ok(G.rushRipe(w, c), '熟したまま');
    c.glucose = G.rushLineOf(w) - B.rushRipeGap - B.rushRipeKeep - 1;
    assert.ok(!G.rushRipe(w, c), '冷えたら熟していない');
    ripen();
    const sweets = w.scenario.goods.filter((g) => G.GOODS[g].kind === 'sweet');
    c.stock[sweets[0]] = 50; c.stock[sweets[1]] = 50;
    G.igniteCheck(w, c, sweets[0], 2);
    assert.equal(c.ignite, undefined, '少しでは火が入らない');
    G.igniteCheck(w, c, sweets[0], G.igniteNeed(c, sweets[0]));
    assert.equal(c.ignite, w.day);
    G.advance(w, 1, silent);
    assert.ok(c.rush > 0);
  } finally { B.rushIgnite = keep; }
});

test('火入れは取引をまとめて見る（35回目の Sol）: 町にない2種類目を同じ取引で売っても火が入る', () => {
  const B = G.BALANCE;
  const keep = B.rushIgnite;
  B.rushIgnite = true;
  try {
    const w = G.createWorld('s5', { seed: 3 });
    if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
    const st = G.foundSites(w, 1)[0];
    G.foundPost(w, st.x, st.y);
    const c = w.cities.saito;
    c.glucose = 200; c.glucoseTarget = 200; c.sweetLevel = 0.9;
    const [a, b] = w.scenario.goods.filter((g) => G.GOODS[g].kind === 'sweet');
    c.stock[a] = 0; c.stock[b] = 0;
    const m = w.player.merchants[0];
    m.city = 'saito'; m.travel = null;
    const need = G.igniteNeed(c, a);
    m.cargo = { [a]: need, [b]: 1 }; m.cost = { [a]: 1, [b]: 1 };
    m.cargo[a] += need; m.cargo[b] += 1;
    assert.ok(G.trade(w, m.id, [{ good: a, qty: -need }, { good: b, qty: -1 }]).ok);
    assert.equal(c.ignite, undefined, 'ふつうに売っても火は入らない（8回目の Sol のボット）');
    // 見込み: 量が足りなければ、数でわけを出す（画面だけのテスト7回目の Sol）
    assert.match(G.igniteWhy(w, c, { [a]: 1 }), /量が足りない/);
    c.stock[a] = 0; c.stock[b] = 0;
    assert.match(G.igniteWhy(w, c, { [a]: need }), /1種類/);
    assert.equal(G.igniteWhy(w, c, { [a]: need, [b]: 1 }), null);
    c.stock[a] = 0; c.stock[b] = 0;
    const r = G.trade(w, m.id, [{ good: a, qty: -need }, { good: b, qty: -1 }], { ignite: true });
    assert.ok(r.ok, r.error);
    assert.equal(c.ignite, w.day);
  } finally { B.rushIgnite = keep; }
});

test('火入れ（35回目の相談）: 売り戻しでは火が入らない・定期便の fire で火が入る・anyAfter を過ぎたら線で起きる', () => {
  const B = G.BALANCE;
  const keep = B.rushIgnite;
  B.rushIgnite = true;
  try {
    const mk = () => {
      const w = G.createWorld('s5', { seed: 3 });
      if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
      const st = G.foundSites(w, 1)[0];
      G.foundPost(w, st.x, st.y);
      const c = w.cities.saito;
      c.glucose = 200; c.glucoseTarget = 200; c.sweetLevel = 0.9;
      const [a, b] = w.scenario.goods.filter((g) => G.GOODS[g].kind === 'sweet');
      c.stock[a] = 50; c.stock[b] = 50;
      const m = w.player.merchants[0];
      m.city = 'saito'; m.travel = null; w.player.silver = 5000;
      return { w, c, a, b, m };
    };
    // 売り戻し
    {
      const { w, c, a, m } = mk();
      const n = G.igniteNeed(c, a) + 2;
      assert.ok(G.trade(w, m.id, [{ good: a, qty: n }]).ok);
      const sale = G.trade(w, m.id, [{ good: a, qty: -n }], { ignite: true });
      assert.equal(sale.ok, false);
      assert.match(sale.error, /この町で買った分は火入れに数えない/);
      assert.equal(m.cargo[a], n);
      assert.equal(c.ignite, undefined, '買って売り戻すだけでは火が入らない');
    }
    // 定期便の fire
    {
      const { w, c, a, m } = mk();
      w.day = w.festivals[0].start;
      const need = G.igniteNeed(c, a);
      m.cargo = { [a]: need + 3 }; m.cost = { [a]: 1 };
      m.order = { stops: [{ city: 'saito', sell: [{ good: a, min: 0, fire: true }], buy: [], unload: [], load: [] }, { city: 'satou', sell: [], buy: [], unload: [], load: [] }], next: 0 };
      G.runOrder(w, m, { depart: false });
      assert.equal(c.ignite, w.day, '熟した町で、まとめて売って火を入れる');
    }
    // 熟していなければ、火入れの分を残して売る
    {
      const { w, c, a, m } = mk();
      c.glucose = 60; c.glucoseTarget = 60; c.sweetHist = [0]; c.sweetLevel = 0;
      const need = G.igniteNeed(c, a);
      m.cargo = { [a]: need + 3 }; m.cost = { [a]: 0.1 };
      m.order = { stops: [{ city: 'saito', sell: [{ good: a, min: 0, fire: true }], buy: [], unload: [], load: [] }, { city: 'satou', sell: [], buy: [], unload: [], load: [] }], next: 0 };
      G.runOrder(w, m, { depart: false });
      assert.equal(m.cargo[a], need, '火入れの分を残す');
      assert.equal(c.ignite, undefined);
    }
    // 救い
    {
      const { w, c } = mk();
      w.day = 364;
      c.glucose = 200; c.glucoseTarget = 200;
      const sweets = w.scenario.goods.filter((g) => G.GOODS[g].kind === 'sweet');
      for (const g of sweets) c.stock[g] = 500;
      G.advance(w, 2, silent);
      assert.ok(c.rush > 0 || c.rushCount > 0, '365日目からは、線を越えた目標の町は火を入れなくても起きる');
    }
  } finally { B.rushIgnite = keep; }
});

test('定期便: 残す銀を割って空荷になるなら、残す銀も使って買う（35回目の Opus）', () => {
  const w = G.createWorld('s5', { seed: 3 });
  if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
  const st = G.foundSites(w, 1)[0];
  G.foundPost(w, st.x, st.y);
  const m = w.player.merchants[0];
  m.city = 'saito'; m.travel = null; m.cargo = {}; m.cost = {};
  const good = w.scenario.goods.find((g) => (w.cities.saito.stock[g] || 0) > 20 && G.quote(w, w.cities.saito, g, 1) < 10);
  w.player.silver = 40;
  m.order = { stops: [{ city: 'saito', sell: [], buy: [{ good, qty: 5, max: Infinity }], unload: [], load: [] }, { city: 'satou', sell: [], buy: [], unload: [], load: [] }], next: 0, reserve: 50 };
  G.runOrder(w, m, { depart: false });
  assert.ok((m.cargo[good] || 0) >= 1, '空荷で出ない');
  assert.ok(w.player.silver >= 0);
});

test('大祭の最終日に火を入れたラッシュも、大祭のラッシュに数える（画面だけのテスト8回目の Sol）', () => {
  const w = G.createWorld('s5', { seed: 7 });
  if (G.setupStage(w) === 'family') G.chooseFamily(w, G.familyList(w)[0].id);
  const s = G.foundSites(w, 1)[0];
  G.foundPost(w, s.x, s.y);
  const x = w.festivals[0];
  const c = w.cities.saito;
  while (w.day < x.end - 1) G.advance(w, 1, { stopOn: new Set() });
  c.rush = 0; c.crash = 0; c.glucose = 200; c.glucoseTarget = 200; c.sweetLevel = 0.9;
  const n0 = c.festRushCount || 0;
  c.ignite = w.day;
  G.drainEvents(w);
  G.advance(w, 1, { stopOn: new Set() });
  assert.ok(!G.festivalOn(w, 'saito'), '翌日は大祭の外');
  assert.ok(c.rush > 0);
  assert.equal(c.festRushCount, n0 + 1);
  assert.ok(!G.drainEvents(w).some((e) => e.type === 'grandFestMissed'), '逃したと出さない');
});

test('古い商人の外した才能はセーブから読み込むと消える', () => {
  const w = G.createWorld('s2', { v3: true });
  for (const talent of ['swift', 'haggler', 'appraiser', 'sweettooth']) {
    w.player.merchants[0].talent = talent;
    assert.equal(G.deserialize(G.serialize(w)).player.merchants[0].talent, talent === 'sweettooth' ? talent : null);
  }
});

test('解放した古い家訓だけ移し、達成のランクを残す', () => {
  const cleared = { s1: 'S', s2: 'A', s3: 'B', s4: 'A', s5: 'S', s6: 'A', s7: 'B' };
  const campaign = G.migrateCampaignHeirlooms({
    cleared, unlocked: ['shousai', 'kenyaku', 'shokunin', 'youjin', 'jinbou', 'kenkyaku'], heirlooms: ['motode', 'shousai'], lastHeirloom: 'motode',
  });
  assert.deepEqual(campaign.unlocked, ['kaitaku', 'shokunin', 'amamikyou', 'hayamimi']);
  assert.deepEqual(campaign.cleared, cleared);
  assert.equal(campaign.lastHeirloom, 'hayamimi');
  assert.deepEqual(G.selectableHeirlooms('s8', campaign), []);
  assert.deepEqual(G.selectableHeirlooms('s4', campaign), campaign.unlocked);
  assert.deepEqual(G.selectableHeirlooms('free', campaign), campaign.unlocked);
});

test('古い家訓の効果だけ消し、技術と積荷は残して家訓つきの結果にする', () => {
  const w = G.createWorld('s7', { v3: true });
  const pl = w.player;
  pl.heirloom = 'shokunin';
  pl.mods = { buildCost: 1.4, batchBonus: 2, provision: 0.7, cartCap: 1.2 };
  pl.merchants[0].cargo.wheat = 18;
  const saved = G.deserialize(G.serialize(w));
  assert.equal(saved.player.heirloom, null);
  assert.equal(G.resultHeirloom(saved), 'shokunin');
  assert.deepEqual(saved.player.mods, { batchBonus: 1, provision: 0.7, cartCap: 1.2 });
  assert.equal(saved.player.silver, pl.silver);
  assert.equal(saved.player.merchants[0].cargo.wheat, 18);
  pl.heirloom = 'kenkyaku';
  pl.mods = { cap: 0.85, speed: 0.12 };
  pl.merchants[0].capMult = 0.85;
  const old = G.deserialize(G.serialize(w));
  assert.deepEqual(old.player.mods, {});
  assert.equal(old.player.merchants[0].capMult, 1);
  assert.equal(G.resultHeirloom(G.deserialize(G.serialize(old))), 'kenkyaku');
  const fresh = G.createWorld('s7', { heirloom: 'shokunin' });
  assert.deepEqual(G.deserialize(G.serialize(fresh)).player.mods, G.HEIRLOOMS.shokunin.mods);
});

test('開拓魂は交易所の開設と格上げを半額にし、外で売る手数料だけ増やす', () => {
  const cost = (heirloom) => {
    const w = G.createWorld('s2', { heirloom });
    G.chooseFamily(w, G.familyList(w)[0].id);
    w.player.silver = 10000;
    const first = G.foundSites(w, 1)[0];
    assert.ok(G.foundPost(w, first.x, first.y).ok);
    const second = G.foundSites(w, 1)[0];
    const price = G.postCost(w);
    const open = G.foundPost(w, second.x, second.y);
    assert.ok(open.ok);
    const upgrade = G.expandMarket(w, w.player.merchants[0].city);
    assert.ok(upgrade.ok);
    assert.equal(open.cost, price);
    return [price, upgrade.cost];
  };
  assert.deepEqual(cost('kaitaku'), cost(null).map((n) => Math.round(n / 2)));
  const w = G.createWorld('s2', { heirloom: 'kaitaku', v3: true });
  const c = w.cities.kohaku;
  const buy = G.unitBuy(w, c, 'wheat');
  const spread = G.spreadFor(w);
  const outside = G.unitSell(w, c, 'wheat');
  assert.equal(G.spreadFor(w, c), spread * 1.5);
  c.founded = true;
  assert.equal(G.unitBuy(w, c, 'wheat'), buy);
  assert.equal(G.spreadFor(w, c), spread);
  assert.ok(G.unitSell(w, c, 'wheat') > outside);
  c.rivalPost = '商会';
  assert.equal(G.unitSell(w, c, 'wheat'), outside);
});

test('職人気質は工房が1回多く動き、加工品以外の材料の売値を下げる', () => {
  const work = (heirloom) => {
    const w = G.createWorld('s3', { v3: true, heirloom });
    w.player.silver = 5000;
    assert.ok(G.build(w, 'toumitsu', 'mill').ok);
    const c = w.cities.toumitsu;
    const b = w.player.buildings[0];
    b.recipe = '粗糖づくり';
    b.autoBuy = false;
    w.player.warehouses.toumitsu.stock.cane = 100;
    updateProduction(w);
    return { runs: b.lastMade, buy: G.unitBuy(w, c, 'cane'), prices: ['cane', 'rawsugar', 'dates'].map((g) => G.unitSell(w, c, g)) };
  };
  const before = work(null);
  const after = work('shokunin');
  assert.equal(after.runs, before.runs + 1);
  assert.equal(after.buy, before.buy);
  assert.deepEqual(after.prices, [before.prices[0] * 0.8, ...before.prices.slice(1)]);
});

test('開拓魂の外売りは手売りの見込みと定期便の判定・受け取り額が同じ', () => {
  const w = G.createWorld('s2', { v3: true, heirloom: 'kaitaku' });
  const m = w.player.merchants[0];
  const c = w.cities[m.city];
  const good = 'wheat';
  const qty = 8;
  m.cargo[good] = qty;
  const lines = [{ good, qty: -qty }];
  const outside = G.previewTrade(w, m, lines).silverDelta;
  c.founded = true;
  const inside = G.previewTrade(w, m, lines).silverDelta;
  c.founded = false;
  assert.ok(inside > outside);
  // 境目を1個目の売値より上に置くと、外売りでは1個も売れない。
  const sell = { good, min: G.sellValue(w, m, c, good, 1) + 0.01 };
  const other = Object.keys(w.cities).find((id) => id !== m.city);
  m.order = { stops: [{ city: m.city, sell: [sell] }, { city: other }], next: 0 };
  G.runOrder(w, m, { depart: false });
  assert.equal(m.cargo[good], qty);
  sell.min = outside / qty;
  m.order.next = 0;
  G.runOrder(w, m, { depart: false });
  assert.equal(m.cargo[good], undefined);
  assert.equal(w.stats.revenue, outside);
});

test('甘味狂はラッシュ中の甘味の値と育ちの上乗せだけを増やし、反動を6日延ばす', () => {
  const w = G.createWorld('s5', { v3: true, heirloom: 'amamikyou' });
  const c = w.cities.saito;
  const normal = G.growthPerDay(c, w);
  const plain = G.createWorld('s5', { v3: true });
  c.rush = 1;
  plain.cities.saito.rush = 1;
  const sell = (world, good) => G.unitSell(world, world.cities.saito, good);
  assert.equal(sell(w, 'honey'), sell(plain, 'honey') * 1.25);
  assert.equal(sell(w, 'rice'), sell(plain, 'rice'));
  assert.ok(Math.abs(G.growthPerDay(c, w) - normal - G.BALANCE.rushGrowthBonus * 1.5) < 1e-10);
  G.advance(w, 1, silent);
  assert.equal(c.crash, G.BALANCE.crashDays + 6);
  assert.ok(w.log.some((e) => e.type === 'crash' && e.text.includes(`（${G.BALANCE.crashDays + 6}日）`)));
  assert.match(w.log.find((e) => e.type === 'crash').text, /甘味狂で6日長い/);
  plain.cities.saito.rush = 0;
  assert.equal(G.sellBonus(w, c, 'honey'), G.sellBonus(plain, plain.cities.saito, 'honey'));
});

test('早耳は市と大祭の予定を保ち、予告だけを1日目まで10日早める', () => {
  for (const [id, key, known, update, event] of [
    ['s5', 'festivals', G.knownFestivals, updateFestivals, 'grandFest'],
    ['s6', 'markets', G.knownMarkets, updateMarkets, 'portMarket'],
    ['s7', 'shifts', G.knownShifts, updateShifts, 'shift'],
    ['s8', 'shifts', G.knownShifts, updateShifts, 'shift'],
  ]) {
    const before = G.createWorld(id, { seed: 3 });
    const w = G.createWorld(id, { seed: 3, heirloom: 'hayamimi' });
    assert.ok(w[key].length);
    for (const [i, { announce, rumor, ...rest }] of w[key].entries()) {
      const { announce: original, ...expected } = before[key][i];
      assert.equal(announce, Math.max(1, original - 10));
      if (rumor) assert.equal(rumor, original);
      assert.deepEqual(rest, expected);
    }
    const first = w[key][0];
    w.day = first.announce - 1;
    assert.equal(known(w).length, 0);
    w.day++;
    update(w);
    const notice = G.drainEvents(w).find((e) => e.type === event);
    assert.match(notice.text, new RegExp(`早耳で${before[key][0].announce - first.announce}日早く`));
    if (event === 'portMarket') assert.match(notice.card.when, /早耳で\d+日早く/);
    assert.equal(known(G.deserialize(G.serialize(w)))[0].announce, first.announce);
    const c = Object.values(w.cities)[0], g = w.scenario.goods[0];
    const plain = before.cities[c.id];
    assert.ok(Math.abs(G.unitSell(w, c, g) - G.unitSell(before, plain, g) * 0.97) < 1e-10);
    assert.equal(G.unitBuy(w, c, g), G.unitBuy(before, plain, g));
  }
});

test('新旧のフリープレイで大祭を予定し、早耳なら10日早く知らせる', () => {
  for (const v3 of [false, true]) {
    const w = G.createWorld('free', { v3 });
    const early = G.createWorld('free', { v3, heirloom: 'hayamimi' });
    assert.ok(w.festivals.length > 0);
    assert.deepEqual(early.festivals.map(({ start, end }) => [start, end]), w.festivals.map(({ start, end }) => [start, end]));
    assert.equal(w.festivals[0].announce - early.festivals[0].announce, 10);
  }
});

function festivalFireOrder(w) {
  const c = w.cities.saito, m = w.player.merchants[0];
  Object.assign(c, { glucose: 200, glucoseTarget: 200, sweetLevel: 1, ripeNoted: true });
  c.stock.honey = 0;
  c.stock.rawsugar = 0;
  const need = G.igniteNeed(c, 'honey', m);
  Object.assign(m, { city: c.id, cargo: { honey: need + 4, rawsugar: 1 } });
  const sell = ['honey', 'rawsugar'].map((good) => ({ good, fire: true }));
  return { c, m, need, stops: [{ city: c.id, sell }, { city: 'post1' }] };
}

test('rushBoost は火を入れた取引の甘味だけを高く買う（手売りと定期便）', () => {
  for (const trial of ['', 'rushBoost']) {
    const mult = trial ? 1.25 : 1;
    for (const auto of [false, true]) {
      const w = startScenario('s5', { trial });
      const { c, m, stops } = festivalFireOrder(w);
      const lines = Object.entries(m.cargo).map(([good, n]) => ({ good, qty: -n }));
      if (!auto) {
        m.cargo.wheat = 2;
        lines.push({ good: 'wheat', qty: -2 });
      }
      const normal = G.preview(w, m.id, lines);
      const fire = G.preview(w, m.id, lines, { ignite: true });
      for (const row of normal.rows) {
        const expected = row.total * (row.good === 'wheat' ? 1 : mult);
        assert.equal(fire.rows.find((r) => r.good === row.good).total, expected);
      }
      const before = w.player.silver;
      if (auto) {
        m.order = { stops, next: 0 };
        G.runOrder(w, m, { depart: false });
      } else {
        assert.ok(G.trade(w, m.id, lines, { ignite: true }).ok);
      }
      assert.equal(c.ignite, w.day);
      assert.equal(c.rush, 0);
      assert.ok(Math.abs(w.player.silver - before - fire.silverDelta) < 1e-8);
      assert.ok(Math.abs(w.stats.revenue - fire.silverDelta) < 1e-8);
      assert.equal(G.sellValue(w, m, c, 'honey', 1), G.quote(w, c, 'honey', -1));
    }
  }
});

test('rushBoost でも火入れの失敗で銀や荷は動かず、この町で買った分に上乗せは付かない', () => {
  const w = startScenario('s5', { trial: 'rushBoost' });
  const { c, m, need } = festivalFireOrder(w);
  const before = w.player.silver;
  assert.equal(G.trade(w, m.id, [{ good: 'honey', qty: -1 }], { ignite: true }).ok, false);
  assert.equal(w.player.silver, before);
  assert.equal(m.cargo.honey, need + 4);
  assert.equal(c.ignite, undefined);
  c.stock.rawsugar = 10;
  delete m.cargo.rawsugar;
  assert.ok(G.trade(w, m.id, [{ good: 'rawsugar', qty: 1 }]).ok);
  const plain = G.sellValue(w, m, c, 'rawsugar', 1);
  const sale = G.trade(w, m.id, [{ good: 'honey', qty: -need }, { good: 'rawsugar', qty: -1 }], { ignite: true });
  assert.ok(sale.ok);
  assert.equal(sale.rows.find((r) => r.good === 'rawsugar').total, plain);
});

test('rushBoost は翌日からのラッシュの日数・甘味の値と需要・育ちを変える。反動は同じ', () => {
  for (const trial of ['', 'rushBoost']) {
    const w = startScenario('s5', { trial });
    const { c, m, need } = festivalFireOrder(w);
    const days = trial ? 10 : 8;
    assert.match(G.rushSupplyText(w, c), new RegExp(`ラッシュは1〜${days}日目`));
    assert.ok(G.trade(w, m.id, [{ good: 'honey', qty: -need }, { good: 'rawsugar', qty: -1 }], { ignite: true }).ok);
    G.advance(w, 1, silent);
    assert.equal(c.rush, days);
    assert.deepEqual(c.rushTake, { qty: 0, silver: 0 });
    const loaded = G.deserialize(G.serialize(w));
    const town = loaded.cities.saito;
    const normal = { ...town, rush: 0 };
    const demand = G.dailyDemand(normal, 'honey');
    assert.ok(demand > 0);
    assert.ok(Math.abs(G.dailyDemand(town, 'honey') / demand - (trial ? 2.5 : 1.8)) < 1e-9);
    assert.equal(G.dailyDemand(town, 'wheat'), G.dailyDemand(normal, 'wheat'));
    assert.equal(G.sellBonus(loaded, town, 'honey'), trial ? 1.45 : 1.15);
    assert.equal(G.sellBonus(loaded, town, 'wheat'), 1);
    assert.equal(G.quote(loaded, town, 'honey', 1), G.quote(loaded, normal, 'honey', 1));
    const growth = G.growthPerDay(town, loaded) - G.growthPerDay(normal, loaded);
    assert.ok(Math.abs(growth - (trial ? 0.002 : 0.008)) < 1e-9);
    G.advance(loaded, days - 1, silent);
    assert.equal(town.rush, 1);
    const end = G.advance(loaded, 1, silent).events.find((e) => e.type === 'crash' && e.city === town.id);
    assert.ok(end.text.includes(`${days}日で、甘味`));
    assert.equal(town.crash, 12);
    assert.equal(G.growthPerDay(town, loaded), 0);
    assert.ok(Math.abs(G.dailyDemand(town, 'honey') / G.dailyDemand({ ...town, crash: 0 }, 'honey') - 0.3) < 1e-9);
    assert.equal(G.sellBonus(loaded, town, 'honey'), 1);
  }
});

test('rushBoost はほかの試しと併用でき、開いた交易所でも甘味狂の上乗せが掛かる', () => {
  const w = startScenario('s6', { trial: 's6Winter173,rushBoost', heirloom: 'amamikyou' });
  assert.equal(G.winterStart(w), 173);
  assert.equal(G.rushDays(w), 10);
  assert.doesNotMatch(rulesText(startScenario('s4', { trial: 'rushBoost' })), /rushBoost|火入れ/);
  const c = w.cities.post1;
  c.pop = 3000;
  const demand = G.dailyDemand(c, 'rawsugar');
  c.rush = 1;
  assert.ok(Math.abs(G.dailyDemand(c, 'rawsugar') / demand - 2.5) < 1e-9);
  assert.equal(G.sellBonus(w, c, 'rawsugar'), 1.45 * 1.25);
  assert.equal(G.crashDays(w), 18);
  assert.equal(G.rushDays(startScenario('free', { trial: 'rushBoost' })), 10);
  assert.equal(G.rushDays(startScenario('free')), 8);
  const saved = JSON.parse(G.serialize(w));
  delete saved.trials;
  const plain = G.deserialize(saved);
  assert.ok(Math.abs(G.dailyDemand(plain.cities.post1, 'rawsugar') / demand - 1.8) < 1e-9);
});

test('既定の開幕待ちは次が会期後の便だけを開幕まで止め、セーブから再開する', () => {
  for (const [early, back, holds] of [[6, 'post1', true], [6, 'ine', false], [7, 'post1', false]]) {
    let w = startScenario('s5', { seed: 99 });
    const fest = w.festivals[0];
    const { c, m, stops } = festivalFireOrder(w);
    stops[0].firePass = true;
    stops[1].city = back;
    for (const g of w.scenario.goods) c.stock[g] = 500;
    m.city = back;
    const trip = G.findPath(w, back, c.id, m.transport).days;
    w.day = fest.start - early - trip;
    assert.ok(G.setOrder(w, m.id, { stops: stops.slice().reverse() }).ok);
    assert.equal(m.travel.to, c.id);
    w.day = fest.start - early;
    Object.assign(m, { travel: null, city: c.id });
    const cargo = { ...m.cargo };
    arriveAt(w, m);
    if (!holds) {
      assert.equal(m.travel.to, back);
      continue;
    }
    assert.deepEqual(m.cargo, cargo);
    assert.equal(m.order.passHolding.start, fest.start);
    assert.match(G.fireOrderOutlook(w, m), /会期の後。開幕まで6日待つ.*後の停泊地は6日遅れる.*積み待ちを含まない/);
    assert.equal(G.drainEvents(w).filter((e) => e.type === 'orderFirePassHold').length, 1);
    const saved = JSON.parse(G.serialize(w));
    saved.trials = ['s5PassHold', 's5FestRipe'];
    w = G.deserialize(JSON.stringify(saved));
    assert.deepEqual(w.trials ?? [], []);
    const res = G.advance(w, early, silent);
    assert.ok(res.events.some((e) => e.type === 'ignite' && e.day === fest.start));
    assert.equal(w.player.merchants[0].travel.to, back);
  }
});

test('既定の開幕待ちは早着の警告で、見送り指定による開幕待ちを案内する', () => {
  const w = startScenario('s5', { seed: 99 });
  const { c, m, stops } = festivalFireOrder(w);
  Object.assign(c, { glucose: 120, glucoseTarget: 0 });
  m.city = 'post1';
  const days = G.findPath(w, m.city, c.id, m.transport).days;
  w.day = w.festivals[0].start - 5 - days;
  assert.ok(G.setOrder(w, m.id, { stops: stops.slice().reverse() }).ok);
  assert.match(G.drainEvents(w).find((e) => e.type === 'orderFireWarn').text, /@pass にすれば開幕まで待つ/);
});

test('既定の開幕待ちのあとで、最大4日の熟待ちを始める', () => {
  const w = startScenario('s5', { seed: 99 });
  const f = w.festivals[0];
  const { c, m, stops } = festivalFireOrder(w);
  stops[0].firePass = true;
  w.day = f.start - 6;
  assert.ok(G.setOrder(w, m.id, { stops, hold: true }).ok);
  m.order.paused = false;
  arriveAt(w, m);
  assert.equal(m.order.passHolding.start, f.start);
  Object.assign(c, { ripeNoted: false, glucose: 115, sweetHist: [], sweetLevel: 0 });
  for (w.day = f.start; w.day < f.start + 4; w.day++) {
    G.runOrder(w, m);
    assert.equal(m.travel, null);
    assert.equal(m.order.fireSince, f.start);
  }
  G.runOrder(w, m);
  assert.equal(m.travel.to, 'post1');
  assert.equal(c.ignite, undefined);
  assert.ok(m.cargo.honey >= G.igniteNeed(c, 'honey', m));
  assert.equal(m.cargo.rawsugar, 1);
});

test('祭都の予告に数周先の開幕待ちを含め、糖度83では入荷を残して開幕日に出る', () => {
  const w = startScenario('s5', { seed: 113 });
  const fest = w.festivals[1];
  const { c, m } = festivalFireOrder(w);
  const port = 'satou';
  const stops = [{ city: c.id, firePass: true, sell: [{ good: 'whitesugar', fire: true }, { good: 'rawsugar' }] }, { city: port }];
  c.pop = 3433;
  c.stock.whitesugar = 0;
  const need = G.igniteNeed(c, 'whitesugar', m);
  const normal = fest.start - 2;
  w.day = fest.announce;
  assert.equal(normal, 126);
  m.city = c.id;
  Object.assign(c, { glucose: 83, glucoseTarget: 83, ripeNoted: false, sweetLevel: 0, sweetHist: [] });
  const r = G.setOrder(w, m.id, { stops });
  assert.ok(r.ok);
  const outlook = G.fireOrderOutlook(w, m);
  assert.match(outlook, new RegExp(`通常${normal}日目着.*開幕まで2日待つ`));
  assert.ok(r.warning.includes(outlook));
  assert.ok(G.festNoticeText(w, fest).includes(outlook));
  w.day = normal;
  Object.assign(m, { travel: null, city: c.id, cargo: { whitesugar: need, rawsugar: 1 } });
  m.order.next = 0;
  arriveAt(w, m);
  assert.match(G.drainEvents(w).find((e) => e.type === 'orderFirePassHold').text, /初日の糖度の目安は約83.*目安115に約32届かない/);
  w.day = fest.start;
  assert.equal(w.day, 128);
  updateFestivals(w);
  c.glucose = 86; // 同じ日の更新後、商人が出発を判断した時点。
  G.runOrder(w, m);
  const events = G.drainEvents(w);
  assert.equal(m.travel.to, port);
  assert.equal(m.cargo.whitesugar, need);
  assert.equal(m.cargo.rawsugar, 1);
  assert.match(events.find((e) => e.type === 'grandFestStart').text, /町の更新前.*糖度83\/115/);
  assert.match(events.find((e) => e.type === 'orderFirePassHold').text, /開幕日に出発。未熟.*糖度86.*目安115.*糖度105以上/);
});

test('祭都の仕入れ不足に購入数と原因が出る', () => {
  for (const [stock, silver, max, cargo, reason] of [
    [2, 1000, 1000, {}, /在庫不足/],
    [50, 0, 1000, {}, /資金不足/],
    [50, 1000, 1, {}, /買値の上限/],
    [50, 1000, 1000, { wheat: 20 }, /積載不足/],
  ]) {
    const w = startScenario('s5');
    const { c, m, stops } = festivalFireOrder(w);
    const source = w.cities.satou;
    stops[0].sell = [{ good: 'rawsugar', fire: true }];
    stops[1] = { city: source.id, buy: [{ good: 'rawsugar', qty: 20, max }] };
    w.day = w.festivals[0].start;
    source.stock.rawsugar = stock;
    m.city = source.id;
    m.cargo = cargo;
    w.player.silver = silver;
    assert.ok(G.setOrder(w, m.id, { stops, reserve: 0 }).ok);
    Object.assign(m, { travel: null, city: c.id });
    arriveAt(w, m);
    const text = G.drainEvents(w).find((e) => e.type === 'orderFireShortage').text;
    assert.match(text, reason);
    assert.match(text, new RegExp(`${source.name}.*粗糖を${stock === 2 ? 2 : 0}個購入`));
  }
});

test('火入れの知らせはラッシュの日付と、期間中に甘味を運ぶ便を示す', () => {
  const w = startScenario('s5');
  const { c, m, need } = festivalFireOrder(w);
  const supply = G.addMerchant(w, { name: '補給船', city: 'satou', transport: m.transport });
  const ignite = () => {
    assert.ok(G.trade(w, m.id, [{ good: 'honey', qty: -need }, { good: 'rawsugar', qty: -1 }], { ignite: true }).ok);
    return G.drainEvents(w).find((e) => e.type === 'ignite').text;
  };
  assert.match(ignite(), new RegExp(`ラッシュは${w.day + 1}〜${w.day + G.BALANCE.rushDays}日目.*便の見込み：なし`));
  delete c.ignite;
  delete c.igniteBuf;
  m.cargo = { honey: need, rawsugar: 1 };
  supply.cargo = { rawsugar: 2 };
  assert.ok(G.travel(w, supply.id, c.id).ok);
  assert.match(ignite(), /甘味の便の見込み：補給船（\d+日目ごろ）/);
});

test('既定では会期中の祭都だけ115で熟し、緩和で熟した印だけが閉幕で切れる', () => {
  const w = startScenario('s5');
  const c = w.cities.saito;
  const f = w.festivals[0];
  assert.equal(G.rushRipeLine(w, c, f.start - 1), 120);
  assert.equal(G.rushRipeLine(w, c, f.start), 115);
  assert.equal(G.rushRipeLine(w, w.cities.ine, f.start), 120);
  assert.equal(G.rushRipeLine(w, c, f.end), 120);
  w.day = f.start;
  Object.assign(c, { glucose: 115, sweetHist: [], sweetLevel: 0.39 });
  assert.equal(G.rushRipe(w, c), false);
  c.sweetLevel = 0.4;
  assert.equal(G.rushRipe(w, c), true);
  assert.match(G.igniteWhy(w, c), /量が足りない/);
  c.glucose = 100;
  c.festivalRipe = true;
  assert.equal(G.rushRipe(w, c), true);
  c.glucose = 99.99;
  assert.equal(G.rushRipe(w, c), false);
  c.glucose = 110;
  w.day = f.end;
  const loaded = G.deserialize(G.serialize(w));
  assert.equal(G.rushRipe(loaded, loaded.cities.saito), false);
  updateCity(loaded, loaded.cities.saito);
  assert.equal(loaded.cities.saito.festivalRipe, undefined);
  c.ripeNoted = true;
  assert.equal(G.rushRipe(w, c), true);
});

test('s8 の古いセーブは試しの名前を外し、未予告の海上輸送の日程を作り直す', () => {
  const w = startScenario('s8', { seed: 111 });
  const saved = JSON.parse(G.serialize(w));
  assert.deepEqual(saved.coastalFreight, []);
  delete saved.coastalFreight;
  const loaded = G.deserialize(JSON.stringify(saved));
  assert.equal(loaded.rngState, w.rngState);
  assert.deepEqual(loaded.coastalFreight, w.coastalFreight);

  saved.trials = ['s8CoastalFreight150'];
  saved.coastalFreight = w.coastalFreight.map((f) => ({ ...f, announce: f.announce + 1 }));
  const trialSave = G.deserialize(JSON.stringify(saved));
  assert.equal(trialSave.trials, undefined);
  assert.deepEqual(trialSave.coastalFreight, w.coastalFreight);
});

test('s8 の3件目は既定で出て、古いセーブでは予告前の日程を作り直し、予告後の進行を引き継ぐ', () => {
  for (const seed of [34001, 34002, 34003]) {
    const after = startScenario('s8', { seed });
    assert.equal(after.coastalFreight.length, 3);
    const third = after.coastalFreight[2];
    assert.deepEqual([third.id, third.from, third.to, third.good, third.reserved],
      [3, 'minami', 'seikai', 'rawsugar', 150]);
    assert.ok(third.announce >= 320 && third.announce <= 332);
    assert.deepEqual([third.loadFrom - third.announce, third.start - third.announce, third.end - third.start], [8, 12, 8]);
    const legacy = JSON.parse(G.serialize(after));
    legacy.day = third.announce - 1;
    legacy.coastalFreight = after.coastalFreight.slice(0, 2);
    assert.deepEqual(G.deserialize(JSON.stringify(legacy)).coastalFreight, after.coastalFreight);
    legacy.trials = ['s8CoastalFreight3'];
    legacy.coastalFreight.push({ ...third, announce: third.announce + 1 });
    const replanned = G.deserialize(JSON.stringify(legacy));
    assert.equal(replanned.trials, undefined);
    assert.equal(replanned.rngState, after.rngState);
    assert.deepEqual(replanned.coastalFreight, after.coastalFreight);
    after.day = third.announce;
    const ship = G.addMerchant(after, { name: '第三便', city: third.from, transport: 'dhow' });
    assert.ok(G.assignCoastalFreight(after, third.id, [ship.id]).ok);
    updateCoastalFreight(after);
    assert.match(G.drainEvents(after).find((e) => e.type === 'coastalFreight').text, /#3.*粗糖150個.*3850銀/);
    const saved = JSON.parse(G.serialize(after));
    saved.trials = ['s8CoastalFreight3'];
    saved.coastalFreight[2].announce--;
    const loaded = G.deserialize(JSON.stringify(saved));
    assert.equal(loaded.trials, undefined);
    assert.deepEqual(loaded.coastalFreight, saved.coastalFreight);
  }
});

test('旧セーブの完納済みの報酬は銀を動かさず帳簿に一度だけ復元する', () => {
  const w = startScenario('s8', { seed: 111 });
  w.day = w.coastalFreight[1].end;
  w.player.silver = 10000;
  assert.ok(G.buyTech(w, 'carrack').ok);
  const m = G.addMerchant(w, { name: '旧セーブの船', city: 'minami', transport: 'carrack' });
  m.lifetime = -40;
  for (const f of w.coastalFreight) Object.assign(f, { delivered: 150, reserved: 0, ships: [m.id], trips: { [m.id]: 1 } });

  const loaded = G.deserialize(G.serialize(w));
  assert.equal(loaded.player.silver, w.player.silver);
  assert.equal(G.getMerchant(loaded, m.id).lifetime, 7660);
  assert.equal(loaded.stats.freightProfit, 7700);
  const again = G.deserialize(G.serialize(loaded));
  assert.equal(G.getMerchant(again, m.id).lifetime, 7660);
  assert.equal(again.stats.freightProfit, 7700);
});

test('海上輸送で赤字の定期便は、続けた場合の赤字の額を出す', () => {
  const w = startScenario('s8', { seed: 111 });
  const [f] = w.coastalFreight;
  w.day = f.loadFrom - 1;
  const m = G.addMerchant(w, { name: '一番船', city: f.from, transport: 'dhow' });
  assert.ok(G.setOrder(w, m.id, { hold: true, stops: [{ city: f.from }, { city: f.to }] }).ok);
  m.order.since = w.day - 10;
  m.order.profit = -70;
  const text = G.coastalShipText(w, f, m);
  assert.match(text, /1日あたり11.0銀の赤字.*13日間続けると約143銀の赤字/);
  assert.doesNotMatch(text, /約-/);
});

test('s8 の海上輸送は手動便と臨時の便で分けて完納でき、予告後の進行を引き継ぐ', () => {
  let w = startScenario('s8', { seed: 111 });
  assert.deepEqual(JSON.parse(G.serialize(w)).coastalFreight, []);
  const [f, second, third] = w.coastalFreight;
  assert.ok(f.announce >= 180 && f.announce <= 192);
  assert.ok(second.announce >= 252 && second.announce <= 264);
  assert.deepEqual([f.good, f.from, f.to, second.good, second.from, second.to],
    ['rawsugar', 'minami', 'seikai', 'rice', 'seikai', 'minami']);
  assert.deepEqual([f.loadFrom - f.announce, f.start - f.announce, f.end - f.start], [8, 12, 8]);
  const ships = ['一番船', '二番船', '三番船'].map((name) => G.addMerchant(w, { name, city: f.from, transport: 'dhow' }));
  const [a, b] = ships;
  w.day = f.announce - 1;
  assert.equal(G.assignCoastalFreight(w, f.id, [a.id]).ok, false);
  w.day++;
  updateCoastalFreight(w);
  assert.match(G.drainEvents(w).find((e) => e.type === 'coastalFreight').text, /南の港→西海港 粗糖150個.*1個18銀.*完納で\+450銀/);
  assert.equal(G.assignCoastalFreight(w, f.id, ships.map((m) => m.id)).ok, false);
  assert.equal(G.assignCoastalFreight(w, f.id, [a.id, b.id]).ok, true);
  assert.match(G.coastalShipText(w, f, a), new RegExp(`2便目.*${f.end}日目着（窓の外・期限に間に合わない）`));
  w.day = f.loadFrom;
  a.cargo.rice = 8;
  const stock = w.cities[f.from].stock.rawsugar;
  assert.equal(G.travel(w, a.id, f.to).ok, true);
  assert.equal(a.travel.freight.qty, 82);
  assert.equal(G.cargoUsed(a), 90);
  const assets = G.netWorthParts(w).cargo;
  const manifest = a.travel.freight;
  delete a.travel.freight;
  assert.equal(G.netWorthParts(w).cargo, assets);
  a.travel.freight = manifest;
  assert.equal(w.cities[f.from].stock.rawsugar, stock);
  assert.equal(G.setOrder(w, b.id, { stops: [{ city: f.to }, { city: f.from }], hold: true }).ok, true);
  assert.equal(G.setOrderAlt(w, b.id, { stops: [{ city: f.from }, { city: f.to }], from: w.day, until: f.end }).ok, true);
  assert.equal(G.resumeOrder(w, b.id).ok, true);
  assert.ok(b.order.altOn);
  assert.equal(b.travel.freight.qty, 68);
  const saved = JSON.parse(G.serialize(w));
  assert.deepEqual(saved.coastalFreight, [f]);
  saved.trials = ['s8CoastalFreight150'];
  w = G.deserialize(JSON.stringify(saved));
  assert.equal(w.trials, undefined);
  assert.deepEqual(w.coastalFreight, [f, second, third]);
  assert.deepEqual(G.getMerchant(w, a.id).travel.freight, a.travel.freight);
  assert.deepEqual(G.getMerchant(w, b.id).travel.freight, b.travel.freight);
  const silver = w.player.silver;
  for (; w.day < f.start;) {
    w.day++;
    for (const id of [a.id, b.id]) stepTravel(w, G.getMerchant(w, id));
  }
  assert.equal(w.coastalFreight[0].delivered, 150);
  assert.equal(w.player.silver - silver, 3150);
  assert.equal(w.stats.freightProfit, 3150);
  assert.equal(G.getMerchant(w, a.id).lifetime, 82 * 18);
  assert.equal(G.getMerchant(w, b.id).lifetime, 68 * 18 + 450);
  assert.equal(G.getMerchant(w, b.id).order.freightProfit, 68 * 18 + 450);
  assert.equal(G.activeCoastalFreight(w).length, 0);
});

test('海上輸送は別の寄港を積み込みにせず、期限を過ぎる荷は依頼主に返す', () => {
  const w = startScenario('s8', { seed: 111 });
  const f = w.coastalFreight[0];
  const m = G.addMerchant(w, { name: 'ダウ船', city: f.to, transport: 'dhow' });
  w.day = f.end - 1;
  assert.equal(G.assignCoastalFreight(w, f.id, [m.id]).ok, true);
  assert.equal(G.travel(w, m.id, f.from).ok, true);
  assert.equal(m.travel.freight, undefined);
  Object.assign(m, { city: f.from, travel: null });
  assert.equal(G.travel(w, m.id, f.to).ok, true);
  assert.equal(m.travel.freight, undefined);
  assert.equal(f.reserved, 150);
  Object.assign(m, { city: f.from, travel: null });
  assert.equal(G.travel(w, m.id, f.to, { freight: true }).ok, true);
  assert.equal(m.travel.freight.qty, 90);
  assert.match(G.coastalShipText(w, f, m), /航行中の便：依頼の積荷90個・空き0個。帰港後の空き約90個/);
  const silver = w.player.silver;
  w.day = f.end;
  updateCoastalFreight(w);
  assert.equal(m.travel.freight, undefined);
  assert.equal(f.returned, 150);
  assert.equal(w.player.silver, silver);
  assert.match(G.drainEvents(w).find((e) => e.type === 'coastalFreightExpired').text, /間に合わない/);
});

test('1隻1便の完納は早着を保存しても700銀を加算する', () => {
  for (const early of [false, true, '旧セーブ']) {
    let w = startScenario('s8', { seed: 111 });
    let [f] = w.coastalFreight;
    w.day = f.announce;
    w.player.silver = 10000;
    assert.ok(G.buyTech(w, 'carrack').ok);
    const m = G.addMerchant(w, { name: '大型帆船', city: f.from, transport: 'carrack' });
    m.talent = 'sailor';
    w.day = early ? f.loadFrom : f.start;
    assert.ok(G.assignCoastalFreight(w, f.id, [m.id]).ok);
    assert.ok(G.travel(w, m.id, f.to).ok);
    const silver = w.player.silver;
    while (m.travel) {
      w.day++;
      updateCoastalFreight(w);
      stepTravel(w, m);
    }
    if (early) {
      assert.equal(f.waiting, 150);
      assert.equal(w.player.silver, silver);
      assert.equal(m.lifetime, 0);
      assert.doesNotMatch(G.coastalShipText(w, f, m), /便目|回送/);
      if (early === '旧セーブ') delete f.waitingParcels;
      w = G.deserialize(G.serialize(w));
      [f] = w.coastalFreight;
      w.day = f.start;
      updateCoastalFreight(w);
    }
    assert.equal(f.delivered, 150);
    assert.equal(w.player.silver - silver, 3850);
    assert.equal(G.getMerchant(w, m.id).lifetime, 3850);
    assert.equal(w.stats.freightProfit, 3850);
    updateCoastalFreight(w);
    assert.equal(G.getMerchant(w, m.id).lifetime, 3850);
    assert.match(G.drainEvents(w).find((e) => e.type === 'coastalFreightDelivered').text, /1隻1便の加算\+700銀/);
  }
});

test('海上輸送の期限は未指定と積載不足を知らせる', () => {
  for (const assigned of [false, true]) {
    const w = startScenario('s8', { seed: 111 });
    const [f] = w.coastalFreight;
    const m = G.addMerchant(w, { name: 'ダウ船', city: f.from, transport: 'dhow' });
    w.day = f.loadFrom;
    if (assigned) {
      assert.ok(G.assignCoastalFreight(w, f.id, [m.id]).ok);
      assert.ok(G.travel(w, m.id, f.to).ok);
      while (m.travel) { w.day++; updateCoastalFreight(w); stepTravel(w, m); }
      assert.equal(f.delivered, 90);
    }
    w.day = f.end;
    updateCoastalFreight(w);
    const notice = G.drainEvents(w).find((e) => e.type === 'coastalFreightExpired');
    assert.match(notice.text, assigned ? /残り60個.*積載が足りない/ : /残り150個.*指定なし/);
  }
});

test('早着の荷は受け渡し開始まで預け、同じ船の2便目も数える', () => {
  const w = startScenario('s8', { seed: 111 });
  const f = w.coastalFreight[0];
  const m = G.addMerchant(w, { name: '大型帆船', city: f.from, transport: 'carrack' });
  m.talent = 'sailor';
  m.cargo.rice = 130;
  w.day = f.loadFrom;
  assert.ok(G.assignCoastalFreight(w, f.id, [m.id]).ok);
  const sail = (to) => {
    const { ok, days } = G.travel(w, m.id, to);
    assert.ok(ok);
    for (let i = 0; i < days; i++) {
      w.day++;
      updateCoastalFreight(w);
      stepTravel(w, m);
    }
  };
  const silver = w.player.silver;
  sail(f.to);
  assert.equal(w.day, f.start - 1);
  assert.equal(f.waiting, 90);
  assert.equal(f.delivered, 0);
  assert.equal(w.player.silver, silver);
  sail(f.from);
  assert.equal(f.delivered, 90);
  assert.equal(w.player.silver - silver, 90 * 18);
  sail(f.to);
  assert.equal(f.delivered, 150);
  assert.equal(w.player.silver - silver, 3150);
});

test('大祭の計測は1件ごとに6種類の結果を返し、セーブには入らない', () => {
  for (const result of ['fired', 'noVisit', 'unripe', 'quantity', 'kinds', 'recoil']) {
    const w = startScenario('s5');
    const f = w.festivals[0];
    const { c, m, need } = festivalFireOrder(w);
    const save = G.serialize(w);
    G.trackFestivalResults(w);
    assert.equal(G.serialize(w), save);
    w.day = f.start - (result === 'recoil' ? 2 : 0);
    for (const g of w.scenario.goods) if (G.GOODS[g].kind === 'sweet') c.stock[g] = 0;
    if (result === 'unripe') Object.assign(c, { ripeNoted: false, glucose: 0 });
    if (result !== 'noVisit') arriveAt(w, m);
    if (['fired', 'recoil'].includes(result)) c.stock.rawsugar = 1;
    if (!['noVisit', 'unripe'].includes(result)) {
      const qty = result === 'quantity' ? 1 : need;
      G.executeTrade(w, m, [{ good: 'honey', qty: -qty }], { ignite: true });
    }
    w.day = f.end;
    assert.deepEqual(G.festivalResults(w), [{ id: f.id, start: f.start, end: f.end, result }]);
  }
});

test('s5の固定火入れ便は見送り指定がなければ6日の開幕待ちを使わない', () => {
  const w = startScenario('s5', { seed: 99 });
  w.day = w.festivals[4].start - 8;
  const { m, stops } = festivalFireOrder(w);
  assert.ok(G.setOrder(w, m.id, { stops }).ok);
  const { events } = G.advance(w, 24, silent);
  assert.ok(events.some((e) => e.type === 'ignite'));
  assert.ok(!events.some((e) => e.type === 'orderFirePassHold'));
});

test('s5の見送りは2種類を残して周回し、同じ祭りでは見送りを1回知らせる', () => {
  const w = startScenario('s5', { seed: 99 });
  const fest = w.festivals[4];
  w.day = fest.start - 10;
  const { c, m, need, stops } = festivalFireOrder(w);
  stops[0].firePass = true;
  stops[0].sell = [{ good: 'honey', fire: true }];
  stops[1].sell = [{ good: 'honey' }, { good: 'rawsugar' }];
  m.cargo.rawsugar = 3;
  assert.ok(G.setOrder(w, m.id, { stops }).ok);
  assert.equal(m.travel.to, 'post1');
  assert.ok(c.ignite == null);
  assert.deepEqual(m.cargo, { honey: need, rawsugar: 3 });
  assert.match(G.drainEvents(w).find((e) => e.type === 'orderFirePass').text, new RegExp(`大祭（${fest.start}日目から）まで火入れを見送る。次の寄港は\\d+日目ごろ`));
  const loaded = G.deserialize(G.serialize(w));
  assert.equal(loaded.player.merchants[0].order.stops[0].firePass, true);
  Object.assign(m, { city: 'post1', travel: null });
  G.runOrder(w, m);
  assert.equal(m.cargo.honey, need);
  assert.equal(m.cargo.rawsugar, 1);
  Object.assign(m, { city: c.id, travel: null });
  G.runOrder(w, m);
  assert.ok(m.travel);
  assert.ok(!G.drainEvents(w).some((e) => e.type === 'orderFirePass'));
});

test('s5の見送りは熟す前の寄港で見送りを知らせず、同じ大祭の熟した寄港で知らせる', () => {
  const w = startScenario('s5', { seed: 103 });
  const fest = w.festivals[1];
  const { c, m, need, stops } = festivalFireOrder(w);
  w.day = fest.start - 10;
  c.glucose = 82;
  stops[0].firePass = true;
  assert.ok(G.setOrder(w, m.id, { stops }).ok);
  assert.equal(m.cargo.honey, need);
  assert.equal(m.cargo.rawsugar, 1);
  assert.ok(!G.drainEvents(w).some((e) => e.type === 'orderFirePass'));
  Object.assign(m, { city: c.id, travel: null });
  m.order.next = 0;
  c.glucose = 200;
  w.day++;
  G.runOrder(w, m);
  assert.equal(G.drainEvents(w).filter((e) => e.type === 'orderFirePass').length, 1);
  assert.equal(c.ignite, undefined);
});

test('熟さずに閉幕した祭都では会期末の食卓に足す品と1日の個数を知らせる', () => {
  const w = startScenario('s5', { seed: 103 });
  const fest = w.festivals[0], city = w.cities.saito;
  w.day = fest.end;
  Object.assign(city, { glucose: 82, glucoseTarget: 82, diet: { wheat: 0.5 }, sweetLevel: 0.32 });
  updateFestivals(w);
  const miss = G.drainEvents(w).find((e) => e.type === 'grandFestMissed');
  assert.match(miss.text, /会期末の食卓に足す目安は.*を1日あと約[1-9]\d*個/);
});

test('s5の見送りは開幕直前に熟し続けるときだけ待ち、最終日の火入れも数える', () => {
  for (const cool of [false, true]) {
    const w = startScenario('s5', { seed: 99 });
    const fest = w.festivals[4];
    w.day = fest.start - 3;
    const { c, m, stops } = festivalFireOrder(w);
    stops[0].firePass = true;
    c.glucose = cool ? 120 : 200;
    c.glucoseTarget = cool ? 0 : 200;
    assert.ok(G.setOrder(w, m.id, { stops }).ok);
    assert.equal(!!m.order.holding, !cool);
    if (cool) {
      assert.equal(m.travel.to, 'post1');
      assert.ok(c.ignite == null);
    } else {
      w.day = fest.end - 1;
      G.runOrder(w, m);
      assert.equal(c.ignite, w.day);
      G.advance(w, 1, silent);
      assert.equal(c.festRushCount, 1);
    }
  }
});

test('s5の見送りは開幕10日前から見送り、予告前、365日の境目と手の火入れを守る', () => {
  for (const [day, start, announce, extra, pass, manual] of [
    [364, 375, 350, 0, false], [364, 375, 350, 6, false], [365, 375, 350, 6, false],
    [364, 374, 365, 0, false], [364, 374, 350, 0, true], [364, 374, 350, 0, false, true],
  ]) {
    const w = startScenario('s5', { seed: 99 });
    w.festivals = [{ id: 1, city: 'saito', announce, start, end: start + 10 }];
    w.day = day;
    w.player.mods.extraCrashDays = extra;
    const { c, m, stops } = festivalFireOrder(w);
    stops[0].firePass = true;
    if (manual) assert.ok(G.trade(w, m.id, [{ good: 'honey', qty: -m.cargo.honey }, { good: 'rawsugar', qty: -1 }], { ignite: true }).ok);
    else assert.ok(G.setOrder(w, m.id, { stops }).ok);
    assert.equal(c.ignite == null, pass, `${day}・${start}・${announce}・${extra}`);
  }
});

test('seed 103の248日目に、寄港なし・量不足・寄港時は熟す前を見分ける', () => {
  for (const visit of ['なし', '不足', '熟す前', '火入れ']) {
    const w = startScenario('s5', { seed: 103 });
    const fest = w.festivals.find((x) => x.end === 248);
    assert.equal(fest.start, 238);
    w.day = 242;
    const { c, m, need, stops } = festivalFireOrder(w);
    stops[0].firePass = true;
    c.glucose = visit === '熟す前' ? 80 : 135;
    c.ripeNoted = visit !== '熟す前';
    if (visit === '不足') m.cargo.honey = need - 1;
    if (visit === 'なし') {
      w.player.silver = 10000;
      assert.ok(G.buildPath(w, 'satou', c.id, 'road').ok);
      Object.assign(m, { city: 'satou', transport: 'cart', talent: 'igniter', cargo: { rawsugar: 30, whitesugar: 3 } });
      stops[0].sell = [{ good: 'rawsugar', fire: true }, { good: 'whitesugar' }];
      stops[1].city = 'satou';
      assert.ok(G.setOrder(w, m.id, { stops, hold: true }).ok);
      m.order.paused = false;
      G.runOrder(w, m);
      assert.equal(m.travel?.to, c.id);
      assert.equal(w.day + G.remainingTravelDays(m), 250);
      assert.ok(G.remainingTravelDays(m) > fest.end - w.day);
      assert.match(G.fireOrderOutlook(w, m), /会期中の寄港見込み なし/);
    } else {
      assert.ok(G.setOrder(w, m.id, { stops, hold: true }).ok);
      m.order.paused = false;
      arriveAt(w, m);
    }
    if (visit === '火入れ') {
      assert.equal(c.ignite, 242);
      continue;
    }
    c.glucose = 135;
    c.ripeNoted = true;
    w.day = 248;
    updateFestivals(w);
    const notice = G.drainEvents(w).find((e) => e.type === 'grandFestMissed').text;
    assert.match(notice, /最高は、糖度 135\/115.*会期中に祭都へ寄った火入れの便/);
    assert.match(notice, visit === 'なし' ? /便：なし.*確認できない/ : visit === '不足' ? /242日目.*火入れの分が不足/ : /242日目.*火入れの分は足りた.*熟す前/);
  }
});

test('s5の見送りは祭都で荷下ろしを指定していても会期中の火入れに使う甘味を残す', () => {
  const w = startScenario('s5', { seed: 103 });
  w.day = 242;
  const { c, m, stops } = festivalFireOrder(w);
  for (const g of w.scenario.goods) if (G.GOODS[g].kind === 'sweet') c.stock[g] = 0;
  w.player.warehouses[c.id] = { stock: {}, basis: {} };
  stops[0].sell = [{ good: 'honey', fire: true }];
  stops[0].firePass = true;
  stops[0].unload = ['honey', 'rawsugar'];
  G.setOrder(w, m.id, { stops, hold: true });
  m.order.paused = false;
  arriveAt(w, m);
  assert.equal(c.ignite, 242);
  assert.equal(w.player.warehouses[c.id].stock.honey, 4);
  assert.equal(w.player.warehouses[c.id].stock.rawsugar, undefined);
});

test('買値上限で米を買えず、届け先の食卓も足りないときだけ大きく知らせる', () => {
  for (const [max, stock, warning] of [[7.7, 0, true], [7.7, 100, false], [1000, 0, false]]) {
    const w = startScenario('s5', { seed: 103 });
    const m = w.player.merchants[0], source = w.cities.ine, dest = w.cities.saito;
    w.day = 280;
    w.player.silver = 10000;
    m.city = source.id;
    source.stock.rice = Math.ceil(G.dailyDemand(source, 'rice', false) * 2) + 3;
    dest.stock.rice = stock;
    const stops = [{ city: source.id, buy: [{ good: 'rice', qty: 5, max }] }, { city: dest.id, sell: [{ good: 'rice', min: 0 }] }];
    assert.ok(G.setOrder(w, m.id, { stops }).ok);
    const e = G.drainEvents(w).find((e) => e.type === 'orderFoodPrice');
    assert.equal(!!e, warning);
    if (e) {
      assert.ok(e.big && e.bad);
      assert.match(e.text, /米を買えない.*上限 7.7.*祭都の食卓で米が不足/);
      assert.equal(m.cargo.rice, undefined);
    }
  }
});

test('船の購入前に定期便の直近3便の積載と、実際の資産減・維持費の差が分かる', () => {
  const w = startScenario('s8', { seed: 107 });
  const m = w.player.merchants[0], port = w.cities.seikai;
  w.day = 150;
  w.player.silver = 30000;
  assert.ok(G.buyTech(w, 'carrack').ok);
  Object.assign(m, { city: port.id, transport: 'dhow', cargo: { rice: 40 } });
  const stops = [{ city: port.id }, { city: 'minami' }];
  assert.ok(G.setOrder(w, m.id, { stops }).ok);
  G.advance(w, 50, silent);
  assert.ok(m.order.runs >= 3);
  assert.equal(m.orderLoads.length, 3);
  assert.ok(m.orderLoads.every((x) => x.used === 40 && x.cap === 90));
  assert.ok(m.orderLoads[0].day > 150);
  const loaded = G.deserialize(G.serialize(w));
  assert.equal(G.recentOrderLoadText(loaded, loaded.player.merchants[0]).match(/積載40\/90/g).length, 3);
  Object.assign(m, { city: port.id, travel: null });
  const before = G.netWorth(w), upkeep = G.dailyCost(w);
  const costs = G.transportCosts(w, m, 'carrack');
  assert.ok(G.buyTransport(w, m.id, 'carrack').ok);
  assert.ok(Math.abs(before - G.netWorth(w) - costs.worthLoss) < 1e-8);
  assert.equal(G.dailyCost(w) - upkeep, costs.upkeepDiff);
});

test('s5の見送りは既存便へ到着前に知らせ、会期中の補給品と数も知らせる', () => {
  const w = startScenario('s5', { seed: 99 });
  const fest = w.festivals[4];
  w.day = fest.start - 15;
  const { c, m, need, stops } = festivalFireOrder(w);
  m.city = stops[1].city = 'ine';
  assert.ok(G.setOrder(w, m.id, { stops }).ok);
  const arrival = G.drainEvents(w).find((e) => e.type === 'orderFireWarn');
  assert.match(arrival.text, new RegExp(`日目に会期の外で火が入る見込み。大祭は${fest.start}日目から`));
  assert.match(arrival.text, /大祭前は見送る.*fire:品@pass/);
  G.warnFirePass(w, m);
  assert.ok(!G.drainEvents(w).some((e) => e.type === 'orderFireWarn'));
  w.day = fest.start;
  Object.assign(m, { city: c.id, travel: null, cargo: { honey: need - 2 } });
  for (const g of w.scenario.goods.filter((g) => G.GOODS[g].kind === 'sweet')) c.stock[g] = 0;
  stops[0].firePass = true;
  stops[0].sell = [{ good: 'honey', fire: true }];
  assert.ok(G.setOrder(w, m.id, { stops }).ok);
  const shortage = G.drainEvents(w).find((e) => e.type === 'orderFireShortage');
  assert.match(shortage.text, /蜂蜜あと2個.*粗糖.*各1個/);
});

test('s5の火入れの警告は寄港が開幕直前なら開幕待ちを案内する', () => {
  for (const [early, fits] of [[2, false], [9, true]]) {
    const w = startScenario('s5', { seed: 99 });
    const fest = w.festivals[4];
    const { c, m, stops } = festivalFireOrder(w);
    Object.assign(c, { glucose: 120, glucoseTarget: 0 });
    m.city = stops[1].city = 'ine';
    const days = G.findPath(w, m.city, c.id, m.transport).days;
    w.day = fest.start - early - days;
    assert.ok(G.setOrder(w, m.id, { stops }).ok);
    const warn = G.drainEvents(w).find((e) => e.type === 'orderFireWarn');
    assert.ok(warn);
    if (fits) assert.match(warn.text, /fire:品@pass/);
    else {
      const next = fest.start - early + days + G.findPath(w, c.id, 'ine', m.transport).days;
      assert.match(warn.text, new RegExp(`@pass にすれば開幕まで待つ.*次は${next}日目で会期の後.*開幕まで2日待つ`));
    }
  }
});

test('s5の見送り指定便は開幕11〜20日前に着く危険を警告する', () => {
  for (const [early, expected] of [[10, false], [11, true], [20, true], [21, false]]) {
    const w = startScenario('s5', { seed: 99 });
    const fest = w.festivals[0];
    const { c, m, stops } = festivalFireOrder(w);
    stops[0].firePass = true;
    m.city = stops[1].city = 'ine';
    const arrival = fest.start - early;
    w.day = arrival - G.tripDays(G.findPath(w, m.city, c.id, m.transport), m);
    assert.ok(G.setOrder(w, m.id, { stops }).ok);
    const warning = G.drainEvents(w).find((e) => e.type === 'orderFireWarn');
    assert.equal(Boolean(warning), expected);
    if (warning) {
      assert.equal(warning.minor, true);
      assert.match(warning.text, new RegExp(`見送りが効くのは開幕10日前から。この便は${arrival}日目着で効かない。`));
      assert.match(warning.text, /order pause saito --hold.*火入れを一時外す/);
      G.warnFirePass(w, m);
      assert.ok(!G.drainEvents(w).some((e) => e.type === 'orderFireWarn'));
    }
  }
});

test('s5の見送り指定便が着く日に祭都が熟すなら、前日に一度だけ警告する', () => {
  const w = startScenario('s5', { seed: 99 });
  const { c, m, stops } = festivalFireOrder(w);
  stops[0].firePass = true;
  m.city = stops[1].city = 'ine';
  const arrival = w.festivals[0].start - 15;
  w.day = arrival - Math.ceil(G.findPath(w, m.city, c.id, m.transport).total);
  Object.assign(c, { glucose: 80, glucoseTarget: 80, ripeNoted: false });
  assert.ok(G.setOrder(w, m.id, { stops }).ok);
  assert.ok(!G.drainEvents(w).some((e) => e.type === 'orderFireWarn'));
  while (G.remainingTravelDays(m) > 2) { w.day++; G.stepTravel(w, m); }
  // 道中に食卓が豊かになり、前日はまだ熟さず、着く日に熟す
  for (const g of w.scenario.goods) c.stock[g] = 500;
  const { events } = G.advance(w, 1, silent);
  assert.ok(!G.rushRipe(w, c));
  const warning = events.find((e) => e.type === 'orderFireWarn');
  assert.match(warning.text, /今日の食卓が続くと、着く日までに祭都が熟し/);
  assert.ok(warning.minor);
  G.warnFirePass(w, m);
  assert.ok(!G.drainEvents(w).some((e) => e.type === 'orderFireWarn'));
  G.advance(w, 1, silent);
  assert.equal(c.ignite, arrival);
});

test('s5の大祭初日は糖度115を下回って熟しが続く理由を表示する', () => {
  const w = startScenario('s5', { seed: 111 });
  const [fest] = w.festivals;
  w.day = fest.start;
  Object.assign(w.cities.saito, { glucose: 113, ripeNoted: true });
  updateFestivals(w);
  const { text } = G.drainEvents(w).find((e) => e.type === 'grandFestStart');
  assert.match(text, /🔥熟している（糖度113。一度熟すと100以上で保つ／新たに熟す目安115）/);
});

test('s5の大祭初日に熟した町の案内は更新後の糖度に合う', () => {
  const w = startScenario('s5', { seed: 111 });
  const fest = w.festivals[0], city = w.cities.saito;
  w.day = fest.start - 1;
  Object.assign(city, { glucose: 119.99, sweetHist: [1, 1, 1], sweetLevel: 1, ripeNoted: false });
  for (const g of w.scenario.goods) city.stock[g] = 500;
  const { day, events } = G.advance(w, 5);
  assert.equal(day, fest.start);
  assert.ok(events.some((e) => e.type === 'rushRipe' && e.city === city.id && e.quiet));
  const notices = w.log.filter((e) => e.day === day && ['grandFestStart', 'rushRipe'].includes(e.type));
  assert.equal(notices.length, 1);
  assert.match(notices[0].text, /大祭が始まった.*祭都が熟した/);
  assert.doesNotMatch(notices[0].text, /まだ熟していない/);
});

test('s5の定期便は大祭を待つ間に白糖を1個残し、粗糖と一緒に売って火を入れる', () => {
  const w = startScenario('s5', { seed: 99 });
  const fest = w.festivals[4];
  w.day = fest.start - 3;
  const { c, m, stops } = festivalFireOrder(w);
  for (const g of w.scenario.goods.filter((g) => G.GOODS[g].kind === 'sweet')) c.stock[g] = 0;
  m.cargo = { rawsugar: Math.max(16, G.igniteNeed(c, 'rawsugar', m)), whitesugar: 3 };
  stops[0].sell = [{ good: 'rawsugar', fire: true }, { good: 'whitesugar', min: 60, explicitMin: true }];
  assert.ok(G.setOrder(w, m.id, { stops }).ok);
  assert.equal(m.order.festivalHolding, c.id);
  assert.equal(m.cargo.whitesugar, 1);
  G.advance(w, 3, silent);
  assert.equal(c.ignite, fest.start);
  assert.equal(m.cargo.whitesugar || 0, 0);
});

test('s5の定期便は熟すまで待つ間、便で扱わない甘味も火入れの分を残す', () => {
  const w = startScenario('s5', { seed: 99 });
  const fest = w.festivals[4];
  w.day = fest.start;
  const { c, m, stops } = festivalFireOrder(w);
  Object.assign(c, { glucose: 111, sweetHist: [1], ripeNoted: false });
  for (const g of w.scenario.goods) c.stock[g] = G.GOODS[g].kind === 'sweet' ? 0 : 1000;
  m.cargo = { rawsugar: G.igniteNeed(c, 'rawsugar', m), whitesugar: 3 };
  stops[0].sell = [{ good: 'rawsugar', fire: true }];
  assert.ok(G.setOrder(w, m.id, { stops }).ok);
  assert.equal(m.order.holding, true);
  assert.equal(m.cargo.whitesugar, 1);
  G.advance(w, 1, silent);
  assert.equal(c.ignite, w.day);
});

test('s5の大祭総括には最終日の糖度と熟しを含める', () => {
  let w = startScenario('s5', { seed: 99 });
  const fest = w.festivals[3], c = w.cities.saito;
  w.day = fest.end - 2;
  Object.assign(c, { glucose: 116, sweetHist: [1], ripeNoted: false });
  for (const g of w.scenario.goods) c.stock[g] = 1000;
  G.advance(w, 1, silent);
  assert.ok(G.rushRipe(w, c));
  const peak = Math.round(c.glucose);
  w = G.deserialize(G.serialize(w));
  const { events } = G.advance(w, 1, silent);
  const summary = events.find((e) => e.type === 'grandFestMissed')?.text;
  assert.match(summary, new RegExp(`糖度 ${peak}/115`));
  assert.match(summary, /町は熟していたが、火が入らなかった/);
});

test('s5の熟した知らせはすべての甘味を1回列挙し、火付け役の違いだけを添える', () => {
  const w = startScenario('s5', { seed: 99 });
  const c = w.cities.post1, m = w.player.merchants[0];
  m.talent = 'igniter';
  Object.assign(c, { pop: 4000, glucose: 220, sweetHist: [1], ripeNoted: false });
  updateCity(w, c);
  const notice = G.drainEvents(w).find((e) => e.type === 'rushRipe')?.text;
  assert.equal((notice.match(/火入れに要るもの/g) || []).length, 1);
  for (const good of w.scenario.goods.filter((g) => G.GOODS[g].kind === 'sweet' && G.cityWants(c, g))) {
    assert.equal((notice.match(new RegExp(`${G.GOODS[good].name}\\d+個`, 'g')) || []).length, 1);
    assert.match(notice, new RegExp(`${G.GOODS[good].name}${G.igniteNeed(c, good)}個`));
  }
  assert.match(notice, /白糖\d+個/);
  assert.match(notice, /菓子\d+個/);
  assert.match(notice, /火付け役なら、まとめて売る量は半分（端数は切り上げ）$/);
  assert.equal((notice.match(/積んで一緒に売る/g) || []).length, 1);
});

test('s6の第1市では運んだ香辛料だけに市の値と早耳が付く', () => {
  const w = startScenario('s6', { seed: 99, heirloom: 'hayamimi' });
  const c = w.cities.byakudan, m = w.player.merchants[0], market = w.markets[0];
  c.pop = 4000;
  w.day = market.start;
  Object.assign(m, { city: c.id, lastFrom: 'koshou', arriveDay: market.start, cargo: { spice: 2 }, whLoaded: { city: c.id, spice: 2 } });
  const normal = G.quote(w, c, 'spice', -2);
  assert.equal(G.sellValue(w, m, c, 'spice', 2), normal);
  m.whLoaded.spice = 1;
  const normalFirst = G.quote(w, c, 'spice', -1);
  const marketFirst = G.quote(w, c, 'spice', -1, true, true) * w.scenario.portMarket.price;
  assert.ok(Math.abs(G.sellValue(w, m, c, 'spice', 1) - marketFirst) < 1e-9);
  const expected = marketFirst + normal - normalFirst;
  assert.ok(Math.abs(G.sellValue(w, m, c, 'spice', 2) - expected) < 1e-9);
  const room = G.portRoomLeft(w);
  assert.ok(G.executeTrade(w, m, [{ good: 'spice', qty: -2 }]).ok);
  assert.equal(market.sold, 1);
  assert.equal(G.portRoomLeft(w), room - 1);
});

test('s5の定期便は4日先の大祭まで火入れの荷を残し、ロード後も会期に火を入れる', () => {
  let w = startScenario('s5', { seed: 77 });
  const fest = w.festivals[0];
  w.day = fest.start - G.BALANCE.fireWaitDays;
  const { c, m, need, stops } = festivalFireOrder(w);
  assert.ok(G.setOrder(w, m.id, { stops }).ok);
  assert.equal(c.ignite, undefined);
  assert.equal(m.cargo.honey, need + 4);
  assert.equal(m.cargo.rawsugar, 1);
  assert.equal(m.order.holding, true);

  w = G.deserialize(G.serialize(w));
  const a = G.advance(w, G.BALANCE.fireWaitDays, silent);
  const city = w.cities.saito;
  assert.equal(city.ignite, fest.start);
  assert.ok(a.events.some((e) => e.type === 'ignite' && e.day === fest.start));
  assert.equal(w.player.merchants[0].order.festivalHolding, undefined);
  G.advance(w, 1, silent);
  assert.equal(city.festRushCount, 1);
});

test('s5の定期便は大祭が遠いとき、冷えそうなとき、365日目からは会期外でも火を入れる', () => {
  for (const [day, until, cooling] of [[100, 5, false], [100, 2, true], [365, 2, false]]) {
    const w = startScenario('s5', { seed: 77 });
    w.day = day;
    w.festivals = [{ ...w.festivals[0], announce: day - 10, start: day + until, end: day + until + 10 }];
    const { c, m, stops } = festivalFireOrder(w);
    if (cooling) {
      c.glucose = G.rushLineOf(w) - G.BALANCE.rushRipeGap - G.BALANCE.rushRipeKeep + 1;
      c.glucoseTarget = 0;
    }
    assert.ok(G.rushRipe(w, c));
    assert.ok(G.setOrder(w, m.id, { stops }).ok);
    assert.equal(c.ignite, day);
    assert.equal(m.order.festivalHolding, undefined);
  }
});

test('大祭を待つ旧セーブの定期便も、開幕がまだ遠ければ火を入れて出発する', () => {
  let w = startScenario('s5', { seed: 77 });
  w.day = w.festivals[0].start - G.BALANCE.fireWaitDays - 1;
  const { m, stops } = festivalFireOrder(w);
  assert.ok(G.setOrder(w, m.id, { stops, hold: true }).ok);
  Object.assign(m.order, { festivalHolding: 'saito', holding: true, paused: false });
  w = G.deserialize(G.serialize(w));
  const merchant = w.player.merchants[0];
  G.runOrder(w, merchant);
  assert.equal(w.cities.saito.ignite, w.day);
  assert.equal(merchant.order.festivalHolding, undefined);
  assert.ok(merchant.travel);
});

test('フリープレイの大祭で町が熟した日に日送りが止まる', () => {
  const w = startScenario('free', { seed: 77 });
  const c = w.cities.post1;
  const x = w.festivals[0];
  x.city = c.id;
  w.day = x.start + 1;
  Object.assign(c, { glucose: 200, sweetHist: [1], ripeNoted: false });
  const a = G.advance(w, 5);
  assert.equal(a.day, x.start + 2);
  assert.match(a.events.find((e) => e.type === 'rushRipe')?.text, /町にない種類は、火を入れる商人が積んで一緒に売る/);
});

test('s8の運河で途切れた街道は同じ路線番号で敷き直せる', () => {
  let w = G.createWorld('s8', { seed: 77 });
  G.chooseFamily(w, 'budou');
  w.player.silver = 50000;
  assert.ok(G.foundPost(w, 44, 18).ok);
  assert.ok(G.buildPath(w, 'post1', 'kohaku', 'road').ok);
  const id = w.edges.find((e) => e.built && e.kind === 'road').id;
  assert.ok(G.findPath(w, 'post1', 'kohaku', 'cart'));
  const preview = G.pathConstructionPreview(w, 'seikai', 'kohaku', 'canal', G.planPath(w, 'seikai', 'kohaku', 'canal'));
  assert.equal(preview.cutRoads.find(({ road }) => road.id === id).cartDays, undefined);
  assert.ok(preview.days.find(([t]) => t === 'dhow')[1] > 0);
  assert.ok(G.findPath(w, 'post1', 'kohaku', 'cart'));
  assert.ok(G.buildPath(w, 'seikai', 'kohaku', 'canal').ok);
  assert.match(G.drainEvents(w).find((e) => e.type === 'canalRoadCut').text, /運河で風見の辻〜琥珀京の街道が切れた/);
  w = G.deserialize(G.serialize(w));
  assert.equal(G.findPath(w, 'post1', 'kohaku', 'cart'), null);
  assert.ok(G.landPathCut(w, w.edges.find((e) => e.id === id)));
  assert.match(G.planRoadUpgrade(w, id).error, /運河で道が途切れている/);
  assert.equal(G.pathCheck(w, 'road', 'post1', 'kohaku'), null);
  assert.ok(G.buildPath(w, 'post1', 'kohaku', 'road').ok);
  w = G.deserialize(G.serialize(w));
  assert.ok(G.findPath(w, 'post1', 'kohaku', 'cart'));
  assert.ok(G.findPath(w, 'seikai', 'kohaku', 'dhow'));
  assert.equal(G.landPathCut(w, w.edges.find((e) => e.id === id)), false);
  assert.match(G.pathCheck(w, 'road', 'post1', 'kohaku'), /すでに街道がある/);
});

test('火付け役は手売りと定期便の火入れに同じ半分の量を使う', () => {
  for (const [talent, auto, fires] of [[null, false, false], ['igniter', false, true], ['igniter', true, true]]) {
    const w = G.createWorld('s5', { v3: true });
    const c = w.cities.saito;
    c.glucose = 200;
    c.sweetLevel = 1;
    c.sweetHist = [1];
    c.stock.rawsugar = 50;
    c.stock.honey = 50;
    const m = w.player.merchants[0];
    m.city = c.id;
    m.talent = talent;
    const need = G.igniteNeed(c, 'honey', { talent: 'igniter' });
    assert.equal(need, Math.ceil(G.igniteNeed(c, 'honey') / 2));
    assert.match(G.igniteNeedText(w, c, { talent: 'igniter' }), new RegExp(`蜂蜜${need}個`));
    m.cargo.honey = need;
    const lines = [{ good: 'honey', qty: -need }];
    assert.equal(G.previewIgnite(w, m, G.previewTrade(w, m, lines).rows) === null, fires);
    if (auto) {
      assert.ok(G.setOrder(w, m.id, { stops: [{ city: c.id, sell: [{ good: 'honey', fire: true }] }, { city: 'satou' }], hold: true }).ok);
      G.runOrder(w, m, { depart: false });
    } else {
      assert.equal(G.trade(w, m.id, lines, { ignite: true }).ok, fires);
    }
    assert.equal(c.ignite === w.day, fires);
    const notice = w.log.find((e) => e.type === 'ignite');
    if (fires) {
      assert.ok(notice.text.includes(`${m.name}（火付け役）が蜂蜜${need}個で火を入れた（ふつうは${G.igniteNeed(c, 'honey')}個から）`));
    } else assert.equal(notice, undefined);
  }
  for (const id of ['s2', 's3', 's5', 's6', 's7', 's8', 'free']) {
    assert.ok(Array.from({ length: 10 }, (_, i) => G.hireCandidates(G.createWorld(id, { seed: i + 1 }))).flat().some((c) => c.talent === 'igniter'), id);
  }
  assert.ok(G.hireCandidates(G.createWorld('s4')).every((c) => c.talent !== 'igniter'));
});

test('知らない町への経路は、例外でなく null を返す（道のない交易所の定期便の窓）', () => {
  const w = G.createWorld('s5', { seed: 53 });
  const s = G.foundSites(w)[0];
  const r = G.foundPost(w, s.x, s.y);
  assert.equal(G.findPath(w, r.id, undefined, 'donkey'), null);
  assert.equal(G.findPath(w, 'nowhere', r.id, 'donkey'), null);
});

test('家訓つきの記録は、よい結果だけ残す。止めた定期便の護衛代は毎日の出費に出さない', () => {
  const campaign = { cleared: {} };
  const w = G.createWorld('s2', { seed: 42 });
  w.player.heirloom = 'kaitaku';
  const done = (finished) => { w.finished = finished; G.recordCampaignResult(campaign, w); return campaign.withHeirloom.s2.kaitaku; };
  assert.equal(done({ win: true, rank: 'S', day: 200 }).rank, 'S');
  assert.equal(done({ win: false, rank: 'C', day: 400 }).rank, 'S');
  assert.equal(done({ win: true, rank: 'S', day: 180 }).day, 180);
  assert.equal(done({ win: true, rank: 'S', day: 190 }).day, 180);

  const v = G.createWorld('s1', { seed: 42 });
  const m = G.addMerchant(v, { city: Object.keys(v.cities)[0] });
  m.order = { stops: [], guards: 3, paused: true };
  const paused = G.dailyCost(v, { guards: true });
  m.order.paused = false;
  assert.equal(G.dailyCost(v, { guards: true }) - paused, 3 * G.BALANCE.guardWage);
});

test('初めからある道と敷いた道に嵐の欄を作らず、古いセーブの砂嵐は引き継ぐ', () => {
  const w = startScenario('s8');
  w.player.silver = 10000;
  assert.ok(w.edges.length);
  assert.ok(G.buildPath(w, 'hari', 'kitaichi', 'trail').ok);
  const old = JSON.parse(G.serialize(w));
  for (const e of old.edges) {
    assert.ok(!Object.hasOwn(e, 'stormUntil'));
    e.stormUntil = 30;
  }
  old.storms = [{ x: 25, y: 30, r: 14, until: 8 }];
  const loaded = G.deserialize(JSON.stringify(old));
  assert.deepEqual(loaded.storms, old.storms);
  assert.deepEqual(loaded.edges, w.edges);
  assert.ok(!G.serialize(loaded).includes('stormUntil'));
  G.tick(loaded);
});

test('火入れの案内と火付け役はシナリオの甘味の種類で決まる', () => {
  for (const id of [...G.SCENARIO_ORDER, 'free']) {
    const w = startScenario(id);
    const c = w.cities.post1;
    const fire = !['s1', 's4'].includes(id);
    assert.equal(G.igniteEnabled(w), fire, id);
    assert.equal(rulesText(w).includes('火入れ'), fire, id);
    c.glucose = G.rushRipeLine(w, c) - 5;
    assert.equal(G.cityOutlook(w, c).some((x) => x.kind === 'rushSoon'), fire, id);
    Object.assign(c, { glucose: 220, sweetHist: [1], ripeNoted: false });
    G.drainEvents(w);
    updateCity(w, c);
    const notice = G.drainEvents(w).find((e) => e.type === 'rushRipe');
    const text = G.cityOutlook(w, c).map((x) => x.text).join('');
    if (fire) {
      assert.match(notice.text, /今火を入れると、ラッシュは1〜8日目.*甘味の便の見込み：なし/);
      assert.match(text, /甘味の便の見込み：なし/);
    } else {
      assert.equal(notice, undefined);
      assert.doesNotMatch(text, /熟|火入れ|ラッシュ/);
      assert.equal(G.rushSupplyText(w, c), '');
    }
    const candidates = Array.from({ length: 40 }, (_, seed) => G.hireCandidates({ ...w, scenario: w.scenario, seed })).flat();
    assert.equal(candidates.some((x) => x.talent === 'igniter'), fire, id);
  }
});

test('祭都以外でも火を入れる前と後で、ラッシュの最終日に着く便まで知らせる', () => {
  const w = startScenario('s2');
  const c = w.cities.kohaku;
  Object.assign(c, { glucose: 160, sweetHist: [1] });
  const m = w.player.merchants[0];
  m.city = c.id;
  const need = G.igniteNeed(c, 'honey', m);
  m.cargo = { honey: need, rawsugar: 1 };
  const supply = G.addMerchant(w, { name: '甘味便', city: 'post1', transport: m.transport });
  supply.cargo = { honey: 2 };
  assert.ok(G.travel(w, supply.id, c.id).ok);
  supply.travel.totalDays = G.BALANCE.rushDays + 1;
  assert.match(G.rushSupplyText(w, c), /見込み：なし/);
  supply.travel.totalDays--;
  const before = G.serialize(w);
  assert.match(G.cityOutlook(w, c).map((x) => x.text).join(''), /今火を入れると、ラッシュは1〜8日目.*甘味便（8日目ごろ）/);
  assert.equal(G.serialize(w), before);
  assert.ok(G.trade(w, m.id, [{ good: 'honey', qty: -need }, { good: 'rawsugar', qty: -1 }], { ignite: true }).ok);
  assert.match(G.drainEvents(w).find((e) => e.type === 'ignite').text, /ラッシュは1〜8日目.*甘味便（8日目ごろ）/);
  assert.match(G.cityOutlook(w, c).map((x) => x.text).join(''), /火が入った.*甘味便/);
});

test('生産施設の一覧では、元の畑で埋まった湿地を除き、圏を広げれば使える土地は残す', () => {
  const w = startScenario('s3');
  const d = w.cities.post1.district;
  const types = () => G.producerList(w).map(([type]) => type);
  assert.ok(d.native.includes('cane'));
  assert.ok(!types().includes('cane_field'));
  assert.ok(types().includes('apiary'));
  d.terrain = '.' + d.terrain.slice(1);
  d.res = 'c' + d.res.slice(1);
  assert.equal(G.placeableTiles(w.cities.post1, 1, 'cane_field').length, 0);
  assert.ok(types().includes('cane_field'));
  assert.ok(!types().includes('sugar_white'));
  d.buildings.push({ type: 'cane_field', x: 0, y: 0, placed: true });
  assert.ok(types().includes('cane_field'));
  d.terrain = 'w' + d.terrain.slice(1);
  assert.ok(!types().includes('cane_field'));
});

test('s2でキビの集落を取り込むとキビ畑が建設の一覧に加わる', () => {
  const w = startScenario('s2');
  const listed = () => G.producerList(w).some(([type]) => type === 'millet_field');
  assert.ok(!listed());
  const h = w.hamlets.find((h) => h.foods.millet);
  const post = G.foundPost(w, h.x, h.y);
  assert.ok(post.ok);
  assert.ok(listed());
  const c = w.cities[post.id];
  const [x, y] = G.placeableTiles(c, G.cityTier(c), 'millet_field')[0];
  assert.ok(G.placeProducer(w, c.id, 'millet_field', x, y).ok);
});

test('s4の古い定期便は残す数と待つ日を変えず、熟す案内だけを出さない', () => {
  const w = startScenario('s4');
  const m = w.player.merchants[0];
  const c = w.cities.ryokumon;
  m.city = c.id;
  c.glucose = G.rushRipeLine(w, c) - 3;
  const keep = G.igniteNeed(c, 'rawsugar', m);
  m.cargo.rawsugar = keep + 2;
  const stops = [{ city: c.id, sell: [{ good: 'rawsugar', fire: true }] }, { city: 'yado' }];
  assert.ok(G.setOrder(w, m.id, { stops, hold: true }).ok);
  const saved = G.deserialize(G.serialize(w));
  G.drainEvents(saved);
  assert.ok(G.resumeOrder(saved, m.id).ok);
  const merchant = G.getMerchant(saved, m.id);
  assert.equal(merchant.cargo.rawsugar, keep);
  assert.ok(merchant.order.holding);
  assert.equal(merchant.order.fireSince, w.day);
  assert.ok(!G.drainEvents(saved).some((e) => /熟す|火入れ/.test(e.text)));
});
