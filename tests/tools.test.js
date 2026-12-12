import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as G from '../src/core/index.js';
import { advanceBot, fireStops, rushResults, sellCargo, trackRush } from '../tools/playtest/rush.mjs';
import { updateMarkets } from '../src/core/markets.js';
import { updateFestivals } from '../src/core/festivals.js';
import { updateProduction } from '../src/core/production.js';
import { once } from 'node:events';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { promisify } from 'node:util';

const run = promisify(execFile);

test('ボットの家訓を指定できる。名前を間違えたら家訓なしで走らせない', async () => {
  const args = ['tools/sim-bots.js', 's1', '--bots', 'pioneer', '--seeds', '1', '--trial', 'heirloomTune', '--heirloom'];
  assert.match((await run(process.execPath, [...args, 'kaitaku'])).stdout, /家訓 開拓魂/);
  await assert.rejects(run(process.execPath, [...args, 'unknown']), { stderr: /家訓は kaitaku/ });
});

test('火入れを任せたボットは、火入れの売りとラッシュ中の売りを分け、反動で成長が止まった日を数える', () => {
  const w = G.createWorld('s5', { seed: 42, trial: 'rushBoost' });
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  G.foundPost(w, site.x, site.y);
  const m = w.player.merchants[0], c = w.cities.saito;
  Object.assign(c, { glucose: 200, sweetLevel: 1 });
  c.stock.rawsugar = 5;
  const n = G.igniteNeed(c, 'honey', m);
  Object.assign(m, { city: c.id, cargo: { honey: n + 2 } });
  trackRush(w, true);
  const [stop] = fireStops(w, [{ sell: [{ good: 'honey' }, { good: 'wheat' }] }]);
  assert.deepEqual(stop.sell.map((s) => !!s.fire), [true, false]);
  assert.ok(sellCargo(w, m, [{ good: 'honey', qty: -n }]).ok);
  advanceBot(w);
  assert.deepEqual(rushResults(w), { fires: 1, qty: 0, silver: 0, crashDays: 0 });
  const { silverDelta } = sellCargo(w, m, [{ good: 'honey', qty: -2 }]);
  for (let i = 0; i < 11; i++) advanceBot(w);
  assert.deepEqual(rushResults(w), { fires: 1, qty: 2, silver: silverDelta, crashDays: 2 });
  for (let i = 0; i < 12; i++) advanceBot(w);
  assert.deepEqual(rushResults(w), { fires: 1, qty: 2, silver: silverDelta, crashDays: 12 });
});

test('CLIで s8 の海上輸送に船を指定し、期限と2便目の着く日を確認できる', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'toshoki-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const save = join(dir, 'run.json');
  const cli = async (...args) => (await run(process.execPath, ['cli/toshoki.js', ...args, '--save', save])).stdout;
  await cli('new', 's8', '--seed', '111');
  const w = G.deserialize(await readFile(save, 'utf8'));
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, site.x, site.y).ok);
  const f = w.coastalFreight[0];
  assert.match(await cli('help'), /1隻1便で150個を完納.*700銀.*3,850銀/);
  w.day = f.announce;
  const m = G.addMerchant(w, { name: 'ダウ船', city: f.from, transport: 'dhow' });
  await writeFile(save, G.serialize(w));
  assert.match(await cli('freight', 'assign', String(f.id), String(m.id)), /2便目.*期限に間に合わない/);
  const status = await cli('status');
  assert.match(status, /海上輸送 #1 南の港→西海港 粗糖150個/);
  assert.doesNotMatch(status, /大口注文:/);
  assert.deepEqual(G.deserialize(await readFile(save, 'utf8')).coastalFreight[0].ships, [m.id]);
  w.events = [];
  w.shifts = [];
  w.blights = [];
  w.day = f.loadFrom - 1;
  for (const args of [[], ['-m', String(m.id)]]) {
    await writeFile(save, G.serialize(w));
    const loading = await cli('wait', '2', ...args);
    assert.match(loading, /積み込みを開始.*まだ船を指定していない（今南の港にいる船: ダウ船）/);
    assert.ok(loading.includes(`（${f.loadFrom}日目`));
  }
  f.ships = [m.id];
  m.cargo.rice = 8;
  await writeFile(save, G.serialize(w));
  const sail = (flag) => cli('travel', f.to, '--nowait', '-m', String(m.id), flag);
  await assert.rejects(sail('--freight'), { stdout: new RegExp(`積み込みは${f.loadFrom}日目から。あと1日.*--no-freight`) });
  const saved = G.deserialize(await readFile(save, 'utf8'));
  assert.equal(G.getMerchant(saved, m.id).city, f.from);
  assert.equal(saved.coastalFreight[0].reserved, 150);
  await sail('--no-freight');
  assert.doesNotMatch(await cli('ships'), /依頼の粗糖/);
  w.day = f.loadFrom;
  await writeFile(save, G.serialize(w));
  await sail('--freight');
  assert.match(await cli('ships'), /今の積載90\/90.*積荷: 米8 依頼の粗糖82/);
  delete m.cargo.rice;
  w.day = f.end - 2 - G.routeInfo(w, m.id, f.to).days;
  await writeFile(save, G.serialize(w));
  assert.match(await cli('wait', '2', '-m', String(m.id)), /最終出航日/);

  w.player.silver = 10000;
  assert.ok(G.buyTech(w, 'carrack').ok);
  const large = G.addMerchant(w, { name: '大型の試験船', city: f.from, transport: 'carrack' });
  large.talent = 'sailor';
  f.ships = [large.id];
  w.day = f.end - 1;
  await writeFile(save, G.serialize(w));
  const lateStatus = await cli('freight');
  assert.match(lateStatus, /最終出航日を過ぎた/);
  assert.doesNotMatch(lateStatus, /回送：約0日|回送が間に合わない/);
  const depart = (...args) => cli('travel', f.to, '--nowait', '-m', String(large.id), ...args);
  assert.match(await depart(), /期限外。積み込むには --freight/);
  assert.match(await cli('merchants'), /大型の試験船.*0\/220.*積荷: 空/);
  await writeFile(save, G.serialize(w));
  const forced = await depart('--freight');
  assert.match(forced, /期限外だが積む/);
  assert.doesNotMatch(forced, /積み込むには --freight/);
  assert.match(await cli('merchants'), /大型の試験船.*150\/220.*積荷: 依頼の粗糖150/);

  w.day = f.start;
  await writeFile(save, G.serialize(w));
  await depart();
  assert.match(await cli('wait', '7', '-m', String(large.id)), /報酬\+3850銀/);
  const ledger = await cli('ledger');
  assert.match(ledger, /海上輸送の利益 3,?850/);
  assert.match(ledger, /大型の試験船: 累計損益 3850/);
});

test('CLIの開幕待ちは商人行で開幕日が分かる', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'toshoki-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const save = join(dir, 'run.json');
  const w = G.createWorld('s5', { seed: 99 });
  G.chooseFamily(w, G.familyList(w)[0].id);
  const { x, y } = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, x, y).ok);
  const [fest] = w.festivals;
  const [m] = w.player.merchants;
  const stops = [{ city: 'saito', firePass: true, sell: [{ good: 'honey', fire: true }] }, { city: 'post1' }];
  w.day = fest.start - 6;
  Object.assign(m, { city: 'saito', cargo: { honey: 20 } });
  assert.ok(G.setOrder(w, m.id, { stops, hold: true }).ok);
  m.order.paused = false;
  G.runOrder(w, m, { arrived: true });
  assert.equal(m.order.passHolding?.start, fest.start);
  await writeFile(save, G.serialize(w));
  const { stdout } = await run(process.execPath, ['cli/toshoki.js', 'status', '--save', save]);
  assert.match(stdout, new RegExp(`#${m.id} ${m.name}.*\\[定期便・開幕待ち〜${fest.start}日目\\]`));
});
test('CLIの定期便の見送りは最新の理由に合う案内だけを付ける', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'toshoki-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const save = join(dir, 'run.json');
  const w = G.createWorld('s5', { v3: true });
  const cap = { type: 'orderNote', text: 'ハサン（定期便）: 米の買値 8.0 が上限 7.7 を超えた' };
  const festival = { type: 'orderNote', text: 'ハサン（定期便）: 祭都で大祭を待つ（火入れの分を残している）' };
  for (const [notes, guide] of [[[cap, festival], false], [[festival, cap], true]]) {
    w.events = notes;
    await writeFile(save, G.serialize(w));
    const { stdout } = await run(process.execPath, ['cli/toshoki.js', 'wait', '1', '--save', save]);
    const line = stdout.split('\n').find((s) => s.includes('定期便の見送り 2件'));
    assert.ok(line?.includes(notes.at(-1).text));
    assert.equal(line.includes('買値の上限を上げるなら'), guide);
  }
});

test('CLIで祭都の停泊地の fire:品@pass を設定と編集で切り替える', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'toshoki-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const save = join(dir, 'run.json');
  const cli = async (...args) => (await run(process.execPath, ['cli/toshoki.js', ...args, '--save', save])).stdout;
  const load = () => readFile(save, 'utf8').then(G.deserialize);
  await cli('new', 's5', '--seed', '99');
  const w = await load();
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, site.x, site.y).ok);
  await writeFile(save, G.serialize(w));
  assert.match(await cli('order', 'add', 'saito fire:honey@pass', 'post1', '--hold', '-m', '1'), /大祭の会期（10日）より\d+日長い.*会期中に寄れるのは0〜1回/);
  assert.match(await cli('order', 'list'), /祭都\(saito\)（大祭前は見送る）/);
  assert.match(await cli('order', 'list'), /一巡約\d+日.*会期中の寄港見込み 大祭の予告待ち/);
  assert.equal((await load()).player.merchants[0].order.stops[0].firePass, true);
  await cli('order', 'edit', '1', 'saito fire:honey', '-m', '1');
  assert.doesNotMatch(await cli('order', 'list'), /大祭前は見送る/);
  assert.match(await cli('order', 'edit', '1', 'saito fire:蜂蜜@pass', '-m', '1'), /大祭の会期（10日）より\d+日長い/);
  await cli('new', 's8');
  assert.equal((await load()).trials, undefined);
  assert.match(await cli('help', 'rules'), /造船術（1,500銀）.*大型帆船（2,200銀、維持費は毎日6銀）/);
  assert.match(await cli('help'), /造船術は1,500銀、大型帆船は2,200銀（維持費は1日6銀）/);
});

test('CLIの定期便の開始と一覧に同じ開幕待ちの見込みが出る', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'toshoki-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const save = join(dir, 'run.json');
  const cli = async (...args) => (await run(process.execPath, ['cli/toshoki.js', ...args, '--save', save])).stdout;
  const w = G.createWorld('s5', { seed: 113 });
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, site.x, site.y).ok);
  const m = w.player.merchants[0];
  m.city = 'saito';
  w.day = w.festivals[1].announce;
  await writeFile(save, G.serialize(w));
  const start = await cli('order', 'add', 'saito fire:honey@pass', 'satou', '-m', String(m.id));
  const saved = G.deserialize(await readFile(save, 'utf8'));
  const outlook = G.fireOrderOutlook(saved, G.getMerchant(saved, m.id));
  assert.match(outlook, /通常126日目着.*開幕まで2日待つ/);
  assert.ok(start.includes(outlook));
  assert.ok((await cli('order', 'list')).includes(outlook));
  const merchant = G.getMerchant(saved, m.id);
  Object.assign(merchant, { city: 'saito', travel: null });
  saved.day = saved.festivals[1].start;
  await writeFile(save, G.serialize(saved));
  assert.match(await cli('city', 'saito', '-m', String(m.id)), /115以上で甘味を食べていると熟し/);
});

test('seed 77のCLIで交易所・工房・街道・商人の案内と注文を確かめる', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'toshoki-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const save = join(dir, 'run.json');
  const cli = async (...args) => (await run(process.execPath, ['cli/toshoki.js', ...args, '--save', save])).stdout;
  const load = () => readFile(save, 'utf8').then(G.deserialize);
  const put = (w) => writeFile(save, G.serialize(w));
  const setup = (id, options = {}) => {
    const w = G.createWorld(id, { seed: 77, ...options });
    if (G.setupStage(w) === 'family') assert.ok(G.chooseFamily(w, G.familyList(w)[0].id).ok);
    if (w.setup) {
      const site = G.foundSites(w, 1)[0];
      assert.ok(G.foundPost(w, site.x, site.y).ok);
    }
    w.player.silver = 50000;
    return w;
  };

  await t.test('甘味が足りないシナリオでは町や遊び方で火入れを勧めない', async () => {
    for (const id of ['s1', 's4']) {
      const w = setup(id);
      Object.assign(w.cities.post1, { glucose: 180, sweetHist: [1] });
      await put(w);
      const city = await cli('city', 'post1');
      assert.match(city, /糖度の目安/);
      assert.doesNotMatch(city, /熟|火入れ|火を入れ|ラッシュ/);
      assert.doesNotMatch(await cli('help'), /--fire|fire:品/);
      assert.doesNotMatch(await cli('help', 'rules'), /火入れ|火付け役/);
    }
    const estimate = await cli('quote', 'buy', 'dates', '1', '--fire', '-m', '1');
    assert.match(estimate, /このシナリオでは火を入れられない/);
    assert.doesNotMatch(estimate, /確定するには|熟|甘味の便/);
    await cli('order', 'add', 'post1 buy:rawsugar*9', 'yado fire:rawsugar', '--hold');
    assert.doesNotMatch(await cli('order', 'list'), /火入れ/);
  });

  await t.test('s3の建設の一覧から増やせない畑と糖小屋・白糖所だけを外し、工房を残す', async () => {
    await put(setup('s3'));
    const list = await cli('buildable', 'post1');
    assert.match(list, /麦畑/);
    assert.doesNotMatch(list, /サトウキビ畑|糖小屋|白糖所/);
    assert.match(await cli('shop'), /製糖所/);
  });

  await t.test('rushBoost の火入れの見積もりは確定した銀と合う', async () => {
    assert.match(await cli('new', 's2', '--trial', 'rushBoost'), /【試しの決まり】rushBoost/);
    const w = setup('s2', { trial: 'rushBoost' });
    const m = w.player.merchants[0], c = w.cities.kohaku;
    m.city = c.id;
    Object.assign(c, { glucose: 160, sweetHist: [1] });
    c.stock.rawsugar = 10;
    m.cargo.honey = G.igniteNeed(c, 'honey', m);
    await put(w);
    const args = ['sell', 'honey', 'all', '--fire', '-m', String(m.id)];
    const quote = await cli('quote', ...args);
    assert.match(quote, /火入れで甘味の売値 \+25%/);
    assert.match(quote, /ラッシュは1〜10日目/);
    await cli('trade', ...args);
    assert.ok(quote.includes(`取引後の銀 ${Math.floor((await load()).player.silver)}`));
  });

  await t.test('s2でも町と火入れの見積もりに甘味の便の見込みを出す', async () => {
    const w = setup('s2');
    const m = w.player.merchants[0];
    const c = w.cities.kohaku;
    m.city = c.id;
    Object.assign(c, { glucose: 160, sweetHist: [1] });
    c.stock.rawsugar = 10;
    m.cargo.honey = G.igniteNeed(c, 'honey', m);
    await put(w);
    const supply = /今火を入れると、ラッシュは1〜8日目.*甘味の便の見込み：なし/;
    assert.match(await cli('city', c.id), supply);
    assert.match(await cli('quote', 'sell', 'honey', 'all', '--fire', '-m', String(m.id)), supply);
    assert.doesNotMatch(await cli('quote', 'sell', 'honey', 'all', '-m', String(m.id)), supply);
    assert.ok((await load()).cities.kohaku.ignite == null);
  });

  await t.test('s4の定期便で売らずに残す数は売値と一緒に出る', async () => {
    await put(setup('s4'));
    await cli('order', 'add', 'post1 buy:wheat*9', 'yado sell:wheat@2 keep:wheat*4', '--hold');
    assert.match(await cli('order', 'list'), /売 麦\(最低2\) 4個残す/);
  });

  await t.test('フリープレイの達成後に最初のシナリオを次と案内しない', async () => {
    for (const id of ['free', 's1', 's8']) {
      const w = setup(id);
      w.finished = { win: true, rank: 'S', day: 100, score: 3000 };
      await put(w);
      const text = await cli('wait', '1');
      assert.match(text, /達成！ランク S/);
      if (id === 's1') assert.match(text, /次のシナリオ: .*--scenario s2/);
      else assert.doesNotMatch(text, /次のシナリオ/);
    }
  });

  await t.test('seed 111のs8で運河に切られた初期街道を同じ番号・道枠で復旧する', async () => {
    const w = G.createWorld('s8', { seed: 111 });
    G.chooseFamily(w, 'budou');
    w.player.silver = 50000;
    assert.ok(G.foundPost(w, 44, 18).ok);
    w.day = 268;
    assert.ok(G.upgradeRoad(w, 1).ok);
    assert.ok(G.foundPost(w, 35, 73).ok);
    await put(w);
    assert.match(await cli('path', 'post2', 'post1', 'canal'), /運河で琥珀京〜西海港の街道が切れる。荷車は/);
    assert.match(await cli('path', 'post2', 'post1', 'canal', 'confirm'), /運河で琥珀京〜西海港の街道が切れた/);
    const cut = await load();
    assert.ok(G.landPathCut(cut, cut.edges.find((e) => e.id === 1)));
    const plan = G.planPath(cut, 'kohaku', 'seikai', 'road');
    cut.scenario = { ...cut.scenario, maxPaths: G.pathsBuilt(cut) };
    assert.equal(G.pathCheck(cut, 'road', 'kohaku', 'seikai'), null);
    await cli('path', 'kohaku', 'seikai', 'road', 'confirm');
    const repaired = await load();
    assert.equal(G.pathsBuilt(repaired), G.pathsBuilt(cut));
    assert.equal(repaired.player.silver, cut.player.silver - plan.cost);
    assert.deepEqual(repaired.grid.edgeTiles[1], plan.tiles);
    assert.ok(G.findPath(repaired, 'kohaku', 'seikai', 'cart'));
    assert.equal((await cli('map')).match(/琥珀京 ⇔ 西海港/g)?.length, 1);
    const legacy = JSON.parse(G.serialize(repaired));
    const road = legacy.edges.find((e) => e.id === 1);
    legacy.edges.push({ ...road, id: Math.max(...legacy.edges.map((e) => e.id)) + 1, built: true });
    delete road.tiles;
    const migrated = G.deserialize(JSON.stringify(legacy));
    assert.deepEqual(migrated.edges, repaired.edges);
    assert.deepEqual(migrated.grid.path, repaired.grid.path);
  });

  await t.test('seed 99の開市前は荷がなくても市の日付を出し、売れない理由は通常枠に従う', async (t) => {
    const w = setup('s6', { seed: 99 });
    const m = w.player.merchants[0], market = w.markets[0];
    w.day = market.start - 2;
    m.city = 'byakudan';
    m.cargo = {};
    await put(w);
    await t.test('荷なしの開催日', async () => assert.match(await cli('market'), new RegExp(`港の市: .*${market.start}〜${market.end - 1}日目`)));
    m.cargo.spice = 1;
    await put(w);
    await t.test('未都市化の理由', async () => assert.rejects(cli('trade', 'sell', 'spice', 'all'), { stdout: /都市に育ててから/ }));
    w.cities.byakudan.pop = 4000;
    w.portRoom = 1;
    await put(w);
    await t.test('通常枠に空きがあるとき', async () => assert.doesNotMatch(await cli('market'), /^市は/m));
    w.portRoom = 0;
    await put(w);
    assert.match(await cli('market'), new RegExp(`市は${market.start}日目から`));
  });

  await t.test('seed 99のs8のshop、住居と開拓団の説明は今の状態に合う', async (t) => {
    const w = setup('s8', { seed: 99 });
    const c = w.cities.kohaku, m = w.player.merchants[0];
    c.pop = 8500;
    m.city = c.id;
    m.transport = 'cart';
    w.cities.post1.settlerGroups = 1;
    w.player.merchants[1].settlers = { n: G.settlerGroup(w), from: c.id, to: 'post1', day: w.day };
    await put(w);
    await t.test('小道の格上げ費用', async () => assert.match(await cli('shop'), /小道を街道にする.*距離×6銀/));
    await cli('tech', 'refinery', 'confirm');
    await t.test('精製法の回数', async () => assert.match(await cli('shop'), new RegExp(`製糖所.*1日${G.BUILDINGS.mill.batches + 1}回`)));
    await t.test('蜂蜜の入手先', async () => {
      const city = await cli('city', c.id);
      assert.match(city, /蜂蜜[○×]/);
      assert.doesNotMatch(city, /蜂蜜[○×]（[^）]*工房で作る品/);
    });
    await t.test('開拓団の現在数と上限', async () => assert.match(await cli('settle', 'post1', '-m', String(m.id)), /今は2団.*上限3団/));
  });

  await t.test('seed 99のs8で別の街道を敷き直して荷車が通れると地図の警告が消える', async () => {
    const w = setup('s8', { seed: 99 });
    assert.ok(G.buildPath(w, 'kohaku', 'seikai', 'road').ok);
    assert.ok(G.buildPath(w, 'seikai', 'natsume', 'road').ok);
    assert.ok(G.buildPath(w, 'seikai', 'kohaku', 'canal').ok);
    const edge = w.edges.find((e) => e.built && e.kind === 'road' && e.a === 'kohaku' && e.b === 'seikai');
    const line = (map) => map.split('\n').find((s) => s.trimStart().startsWith(`#${edge.id} `));
    await put(w);
    assert.match(line(await cli('map')), /運河で途切れている/);
    await cli('path', 'seikai', 'natsume', 'road', 'confirm');
    assert.ok(G.findPath(await load(), 'kohaku', 'seikai', 'cart'));
    assert.doesNotMatch(line(await cli('map')), /運河で途切れている/);
  });

  await t.test('seed 99のフリープレイで成長、大祭、格上げを今の状態に合わせて案内する', async (t) => {
    const w = setup('free', { seed: 99 });
    const c = w.cities.post1, fest = w.festivals[0];
    Object.assign(c, { pop: 250, glucose: 220 });
    const plan = G.growthPlan(w, c, G.goalTargetPop(w, c.id));
    assert.ok(plan.daysNow < plan.daysAfter);
    fest.city = c.id;
    w.day = fest.start - 1;
    await put(w);
    const before = await cli('status');
    await t.test('現状より遅い成長の提案', () => assert.doesNotMatch(before, /次の一手: .*を届け続ける/));
    assert.match(before, /大祭の予告#1/);
    w.day = fest.start;
    await put(w);
    await t.test('会期中の見出し', async () => assert.match(await cli('status'), /大祭#1（会期中）/));
    await t.test('格上げの対象の指定', async () => assert.match(await cli('expand', '--at', c.id), /確定するには: expand confirm --at post1/));
  });

  await t.test('s6の市は売買と案内で会期、試しの15袋、船共通の120袋をそろえる', async () => {
    const w = setup('s6');
    const [first, second] = w.markets;
    const m = w.player.merchants[0];
    Object.assign(m, { city: 'byakudan', transport: 'dhow', lastFrom: 'koshou', arriveDay: first.start - 2, cargo: { spice: 30 } });
    w.day = first.start - 2;
    await put(w);
    const early = await cli('quote', 'sell', 'spice', 'all');
    assert.match(early, /都市に育ててから/);
    assert.match(early, /合計 \+0\.0 銀 → 取引後の銀 50000/);
    await assert.rejects(cli('trade', 'sell', 'spice', 'all'), { stdout: /都市に育ててから/ });
    w.day = first.start;
    updateMarkets(w);
    const start = G.drainEvents(w).find((e) => e.type === 'portMarketStart');
    assert.match(start?.text, /上限15袋・残り15袋/);
    await put(w);
    assert.match(await cli('trade', 'sell', 'spice', 'all'), /101日目、市の前に着いた/);
    m.arriveDay = w.day;
    await put(w);
    assert.match(await cli('market'), /上限15袋・残り15袋/);
    assert.match(await cli('prices'), /上限15袋・残り15袋/);
    assert.match(await cli('quote', 'sell', 'spice', 'all'), /売 香辛料\(spice\) ×15 /);
    assert.match(await cli('status'), /香辛料を .*上限15袋・残り15袋/);
    assert.match(await cli('trade', 'sell', 'spice', 'all'), /売 香辛料\(spice\) ×15 /);
    assert.match(await cli('quote', 'sell', 'spice', 'all'), /上限15袋・残り0袋/);
    w.day = first.end;
    updateMarkets(w);
    await put(w);
    assert.match(await cli('quote', 'sell', 'spice', 'all'), /合計 \+0\.0 銀.*\n✖ .*買い取ってもらえない/);
    w.cities.byakudan.pop = 4000;
    second.sold = 110;
    w.day = m.arriveDay = second.start;
    updateMarkets(w);
    assert.match(G.drainEvents(w).find((e) => e.type === 'portMarketStart')?.text, /上限120袋・残り10袋/);
    await put(w);
    assert.match(await cli('quote', 'sell', 'spice', 'all'), /売 香辛料\(spice\) ×10 /);
    assert.match(await cli('status'), /香辛料を .*上限120袋・残り10袋/);
    second.sold = 0;
    await put(w);
    assert.doesNotMatch(await cli('quote', 'sell', 'spice', '5'), /ふつうの枠/);
    w.cities.byakudan.pop = 2000;
    w.day = second.announce;
    updateMarkets(w);
    assert.match(G.drainEvents(w).find((e) => e.type === 'portMarket' && e.market === 2)?.text, /都市に戻れば上限120袋/);
    await put(w);
    assert.match(await cli('market'), /都市に戻れば上限120袋/);
    w.cities.byakudan.pop = 4000;
    second.sold = 110;
    w.day = second.start - 2;
    w.portRoom = 3.5;
    m.cost.spice = 1000;
    await put(w);
    const normal = await cli('quote', 'sell', 'spice', '6');
    assert.match(normal, /^今の売りに使う枠　ふつうの枠 3袋/);
    assert.match(normal, new RegExp(`ふつうの枠で6袋売れる見込みは${w.day + 5}日目`));
    assert.match(normal, new RegExp(`次の港の市　${second.start}〜${second.end - 1}日目.*残り10袋`));
    assert.match(normal, /仕入れとの差.*-.*銀（赤字）/);
    second.sold = 120;
    w.day = second.start;
    w.portRoom = 15;
    await put(w);
    const closed = await cli('quote', 'sell', 'spice', 'all');
    assert.match(closed, /^今の売りに使う枠　市の枠 船を合わせて上限120袋・残り0袋/);
    assert.match(closed, new RegExp(`ふつうの枠で売れるのは、市が閉じる${second.end}日目から`));
    assert.doesNotMatch(closed, /仕入れとの差/);
    delete m.cost.spice;
    w.day = second.end;
    await put(w);
    const after = await cli('quote', 'sell', 'spice', 'all');
    assert.match(after, /^今の売りに使う枠　ふつうの枠 15袋/);
    assert.doesNotMatch(after, /仕入れとの差/);
  });

  await t.test('s5の予告と町ですぐ火入れの品が分かり、町の甘味も条件に使える', async () => {
    const w = setup('s5');
    const m = w.player.merchants[0], c = w.cities.saito, f = w.festivals[0];
    w.day = f.announce;
    updateFestivals(w);
    const note = G.drainEvents(w).find((e) => e.type === 'grandFest')?.text;
    assert.match(note, /町にない種類は、火を入れる商人が積んで一緒に売る/);
    assert.match(note, /糖度の目安.*入荷や品切れで変わる/);
    m.city = c.id;
    G.observe(w, c.id);
    await put(w);
    assert.match(await cli('city', c.id), /火入れに要るもの.*町にない種類は、火を入れる商人が積んで一緒に売る/);
    Object.assign(c, { glucose: 200, sweetHist: [1] });
    for (const g of w.scenario.goods.filter((id) => G.GOODS[id].kind === 'sweet')) c.stock[g] = 0;
    m.cargo = { honey: G.igniteNeed(c, 'honey', m) };
    await put(w);
    assert.match(await cli('quote', 'sell', 'honey', 'all', '--fire', '-m', String(m.id)), /町の甘味が1種類/);
    c.stock.rawsugar = 1;
    await put(w);
    assert.match(await cli('quote', 'sell', 'honey', 'all', '--fire', '-m', String(m.id)), /この売りで火が入る/);
  });

  await t.test('フリープレイのwaitと製糖所は現在の町と倉庫を見て知らせる', async () => {
    const w = setup('free');
    const c = w.cities.post1, m = w.player.merchants[0], f = w.festivals[0];
    f.city = c.id;
    w.day = f.start + 1;
    Object.assign(c, { glucose: 200, sweetHist: [1], ripeNoted: false });
    for (const flags of [[], ['-m', String(m.id)]]) {
      await put(w);
      assert.match(await cli('wait', '5', ...flags), new RegExp(`が熟した[\\s\\S]*（${f.start + 2}日目`));
      assert.equal((await load()).day, f.start + 2);
    }
    const b = { id: 1, type: 'mill', city: c.id, active: true, autoBuy: false };
    w.player.buildings.push(b);
    const wh = w.player.warehouses[c.id] = { stock: { rawsugar: 25, cane: 3 }, basis: {} };
    updateProduction(w);
    await put(w);
    assert.match(await cli('status'), /サトウキビが1回分に足りない/);
    assert.doesNotMatch(await cli('status'), /眠っている材料: 粗糖/);
    m.cargo = { cane: 13 };
    await put(w);
    await cli('unload', 'cane', 'all', '-m', String(m.id));
    const now = await cli('workshops');
    assert.match(now, /今の材料と銀で1回分を加工できる/);
    assert.match(now, new RegExp(`${w.day}日目の加工停止理由.*サトウキビ`));
    assert.doesNotMatch(await cli('status'), /製糖所は今の材料と銀では稼働できない/);
    await cli('wait', '1');
    const made = await load();
    assert.equal(made.player.buildings[0].lastMade, 3);
    assert.equal(made.player.warehouses[c.id].stock.rawsugar, 31);
  });

  await t.test('s8の地図と敷き直し、船の積載、組み直しと荷を積んだままの停止', async () => {
    const w = G.createWorld('s8', { seed: 77 });
    G.chooseFamily(w, 'budou');
    w.player.silver = 50000;
    assert.ok(G.foundPost(w, 44, 18).ok);
    assert.ok(G.buildPath(w, 'post1', 'kohaku', 'road').ok);
    assert.ok(G.buildPath(w, 'seikai', 'kohaku', 'canal').ok);
    const id = w.edges.find((e) => e.built && e.kind === 'road').id;
    const m = w.player.merchants[0];
    const mid = ['-m', String(m.id)];
    Object.assign(m, { city: 'post1', transport: 'cart' });
    await put(w);
    assert.match(await cli('map'), /街道.*運河で途切れている/);
    assert.match(await cli('route', 'kohaku', ...mid), /行けない/);
    await assert.rejects(cli('road', String(id)), { stdout: /path post1 kohaku road/ });
    assert.match(await cli('path', 'post1', 'kohaku', 'road', 'confirm'), /荷車: 約/);
    assert.match(await cli('map'), new RegExp(`#${id} .*街道 .*約`));
    Object.assign(m, { city: 'seikai', transport: 'dhow', cargo: { rice: 90 } });
    const stops = ['seikai', 'kohaku sell:rice'];
    await put(w);
    await cli('order', 'add', ...stops, '--hold', ...mid);
    assert.match(await cli('order', 'add', ...stops, ...mid), /前の荷が残っている（米90個）/);
    assert.match(await cli('ships'), /直近の便.*荷90個・積載90\/90/);
    assert.match(await cli('order', 'list'), /直近の便.*荷90個・積載90\/90/);
    assert.match(await cli('transport', 'carrack', ...mid), /直近の便.*荷90個・積載90\/90/);
    assert.match(await cli('transport', 'carrack', ...mid), /積載実績（直近1便、出発時）.*積載90\/90[\s\S]*維持費の差 \+3銀\/日・購入直後の資産1100銀減[\s\S]*買い替える（差額1750銀）/);
    const enRoute = await load();
    for (const hold of [true, false]) {
      await put(enRoute);
      const answer = await cli('order', 'pause', 'kohaku', ...(hold ? ['--hold'] : []), ...mid);
      assert.match(answer, hold ? /荷を積んだまま/ : /売買は済ませる/);
      const arrival = await cli('wait', '120', '-m', String(m.id));
      assert.match(arrival, hold ? /荷を積んだまま/ : /売買は済ませた/);
      const arrived = (await load()).player.merchants[0];
      assert.ok(arrived.order.paused);
      assert.equal(arrived.cargo.rice || 0, hold ? 90 : 0);
      assert.equal(arrived.order.lastLoad.used, 90);
    }
  });

  await t.test('s8のCLIは菓子工房の不足・買える町・差益を出し、waitは隊商市の開閉を越える', async () => {
    const w = setup('s8', { seed: 107 });
    const x = w.shifts[0];
    w.day = x.start - 1;
    const c = w.cities.post1;
    c.pop = 4000;
    w.player.silver = 20000;
    assert.ok(G.expandMarket(w, c.id).ok);
    assert.ok(G.buyTech(w, 'sugarcraft').ok);
    assert.ok(G.build(w, c.id, 'confectionery').ok);
    assert.ok(G.build(w, c.id, 'mill').ok);
    w.player.warehouses[c.id].stock.whitesugar = 1;
    c.stock.honey = 2;
    await put(w);
    const info = await cli('workshops');
    assert.match(info, /砂糖細工.*倉庫の不足 白糖1個（同じ町の製糖所.*蜂蜜1個（買える町 風見の辻.*1回あたりの見込み [+-]\d/);
    assert.match(info, /香辛糖.*需要がまだない（香辛糖の秘伝の後）/);
    assert.match(info, /茶菓子.*需要がまだない（茶の湯の作法の後）/);
    assert.doesNotMatch(info, /需要がまだない.*銀/);

    const opened = await cli('wait', '2');
    assert.match(opened, /隊商市が立った/);
    assert.equal((await load()).day, x.start + 1);
    w.day = G.fairEnd(x) - 1;
    await put(w);
    const closed = await cli('wait', '2');
    assert.match(closed, /隊商市が閉じた/);
    assert.equal((await load()).day, G.fairEnd(x) + 1);

    const m = w.player.merchants[0];
    const edge = w.edges.find((e) => G.findPath(w, e.a, e.b, m.transport));
    m.city = edge.a;
    const stops = [{ city: edge.a }, { city: edge.b }];
    assert.ok(G.setOrder(w, m.id, { stops, hold: true }).ok);
    const from = w.day + 1;
    assert.ok(G.setOrderAlt(w, m.id, { stops, from, until: from + 10 }).ok);
    Object.assign(m.order, { holding: true, paused: false });
    await put(w);
    assert.match(await cli('wait', '2'), /予約どおり臨時の便.*切り替えた/);
    assert.equal((await load()).day, from + 1);
  });

  await t.test('s3の未達成目標、工房のレシピ、荷台が埋まる設定の注意', async () => {
    const w = setup('s3');
    w.stats.soldValue = { whitesugar: 8981 };
    w.player.warehouses.post1 ||= { stock: {} };
    w.player.buildings.push({ id: 1, city: 'post1', type: 'confectionery', active: false });
    assert.ok(G.setOrder(w, 1, { stops: [{ city: 'post1' }, { city: 'suitou' }], hold: true }).ok);
    await put(w);
    assert.match(await cli('status'), /□ .*8981.*99%/);
    const recipes = (await cli('workshops')).split('\n').find((line) => line.includes('レシピ（'));
    assert.match(recipes, /菓子/);
    assert.doesNotMatch(recipes, /砂糖細工|香辛糖|茶菓子/);
    for (const args of [
      ['add', 'post1 load:molasses wait:whitesugar*14', 'suitou sell:whitesugar'],
      ['edit', '1', 'post1 load:molasses wait:whitesugar*14'],
      ['alt', 'post1 load:molasses wait:whitesugar*14', 'suitou sell:whitesugar', '--from', '1', '--until', '10'],
    ]) {
      const result = await cli('order', ...args);
      assert.equal(result.match(/糖蜜を上限なしで積むと、待っている白糖が積めなくなることがある/g)?.length, 1);
      const order = (await load()).player.merchants[0].order;
      const stops = args[0] === 'alt' ? order.alts.at(-1).stops : order.stops;
      assert.deepEqual(stops[0].load, ['molasses']);
      assert.deepEqual(stops[0].waitFor, { good: 'whitesugar', qty: 14 });
    }
    const capped = await cli('order', 'add', 'post1 load:molasses*1,whitesugar wait:whitesugar*14', 'suitou sell:whitesugar');
    assert.match(capped, /定期便:/);
    assert.doesNotMatch(capped, /糖蜜を上限なしで積むと/);
    assert.doesNotMatch(await cli('order', 'list'), /糖蜜を上限なしで積むと/);
  });

  await t.test('開拓魂の見込みと格上げの結果に維持費が消えると出る', async () => {
    const w = setup('s2', { heirloom: 'kaitaku' });
    const second = G.foundSites(w, 1)[0];
    assert.ok(G.foundPost(w, second.x, second.y).ok);
    const site = G.foundSites(w, 1)[0];
    await put(w);
    assert.match(await cli('found', `${site.x},${site.y}`), /維持費.*市場に格上げすると消える/);
    assert.ok(G.foundPost(w, site.x, site.y).ok);
    w.player.merchants[0].city = 'post3';
    await put(w);
    assert.match(await cli('expand', 'confirm'), /維持費.*消えた/);
  });

  await t.test('s4の既存都市と、危険なマスを通る小道の護衛の案内', async () => {
    const w = setup('s4');
    const m = w.player.merchants[0];
    m.city = 'ryokumon';
    m.talent = 'strong';
    m.cargo = { wheat: 20 };
    await put(w);
    assert.match(await cli('buildable', 'ryokumon'), /宮殿.*既存の町/);
    assert.match(await cli('map'), /#0 .*危険度1/);
    assert.match(await cli('route', 'yado'), /腕っぷし.*2人分/);
    assert.match(await cli('travel', 'yado', '--nowait'), /腕っぷし.*2人分/);
  });

  await t.test('s5で売れる甘味だけを火入れの例に出す', async () => {
    const w = setup('s5');
    const c = w.cities.ine;
    w.player.merchants[0].city = c.id;
    c.glucose = 200;
    c.sweetLevel = 0.9;
    await put(w);
    const out = await cli('city', c.id);
    assert.match(out, /火を入れて売る.*蜂蜜/);
    assert.doesNotMatch(out, /(?:水飴|果実酒)なら\d+個/);
  });

  await t.test('s6のwaitは商人を指定しても季節風の切り替わりで止まる', async () => {
    const w = setup('s6');
    w.day = 179;
    G.drainEvents(w);
    for (const args of [[], ['-m', '1']]) {
      await put(w);
      assert.match(await cli('wait', '3', ...args), /★ \[180日\] 冬の季節風/);
      assert.equal((await load()).day, 180);
    }
  });

  await t.test('s8で輸送中も開拓団の上限に数え、街道の値段と鉄の車輪の積載が一致する', async () => {
    const w = setup('s8');
    const m = w.player.merchants[0];
    const post = w.cities.post1;
    w.cities.kohaku.pop = 8500;
    m.city = 'kohaku';
    m.transport = 'cart';
    post.settlerGroups = 2;
    m.settlers = { n: G.settlerGroup(w), from: m.city, to: post.id, day: 0 };
    const sender = G.addMerchant(w, { city: 'kohaku', transport: 'cart' });
    assert.match(G.settlerCheck(w, sender.id, post.id), /3団まで/);
    w.day = 150;
    assert.ok(G.buyTech(w, 'wheel').ok);
    for (const [a, b] of [['seikai', 'minami'], ['kohaku', 'kitaichi'], ['kohaku', post.id]]) {
      assert.ok(G.buildPath(w, a, b, 'trail').ok);
    }
    const e = w.edges.find((e) => e.id === 10);
    await put(w);
    const shop = await cli('shop');
    assert.match(await cli('buildable', 'kohaku'), /宮殿.*既存の町/);
    assert.match(shop, /荷車\(cart\):.*積載84/);
    assert.match(shop, /住みついた2団・運んでいる途中1団.*3団まで/);
    assert.doesNotMatch(shop, /次 12000銀/);
    assert.doesNotMatch(await cli('status'), /開拓団（12000銀、200人.*を送れる/);
    const tiles = w.grid.edgeTiles[e.id];
    const cost = (await cli('path', e.a, e.b, 'road')).match(/格上げ\d+マス、(\d+)銀/)[1];
    assert.equal(cost, '360');
    assert.match(await cli('path', e.b, e.a, 'road', 'confirm'), /整備した（\d+マス、360銀）/);
    const viaPath = await load();
    assert.equal(viaPath.player.silver, w.player.silver - Number(cost));
    assert.deepEqual(viaPath.grid.edgeTiles[e.id], tiles);
    await put(w);
    assert.match(await cli('road', String(e.id)), new RegExp(`整備: ${cost}銀`));
    assert.match(await cli('road', String(e.id), 'confirm'), new RegExp(`整備した（${cost}銀）`));
    const upgraded = await load();
    assert.equal(upgraded.player.silver, w.player.silver - Number(cost));
    assert.equal(upgraded.edges.find((edge) => edge.id === 10).kind, 'road');
    assert.deepEqual(upgraded.grid.edgeTiles[e.id], tiles);
    const raised = new Set(tiles.map(([x, y]) => G.gridKey(x, y)));
    assert.ok([...w.grid.path].every((v, i) => upgraded.grid.path[i] === (raised.has(i) ? G.P.ROAD : v)));
    assert.equal(G.pathsBuilt(upgraded), G.pathsBuilt(w));
    assert.doesNotMatch(await cli('travel', post.id, '--nowait', '--force', '-m', '1'), /空荷で出発/);
  });

  await t.test('s1で損益ゼロと銀1枚未満の黒字の表示を分ける', async () => {
    const w = setup('s1');
    const m = w.player.merchants[0];
    m.cargo = { wheat: 1 };
    const value = G.sellValue(w, m, w.cities[m.city], 'wheat', 1);
    w.player.streak = 9;
    m.cost.wheat = value;
    await put(w);
    assert.doesNotMatch(await cli('trade', 'sell', 'wheat', '1'), /連続黒字/);
    assert.equal((await load()).player.streak, 9);
    m.cost.wheat = value - 0.1;
    await put(w);
    const out = await cli('trade', 'sell', 'wheat', '1');
    assert.match(out, /利益 \+0\.10? 銀.*10連続黒字/);
  });
});

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((done) => server.close(done));
  return port;
}

async function start(t, args, ready) {
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    }
  });
  const streams = { stdout: '', stderr: '' };
  for (const name of Object.keys(streams)) child[name].on('data', (chunk) => { streams[name] += chunk; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(streams.stderr || 'サーバーが起動しなかった')), 5000);
    child.once('error', reject);
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(streams.stderr || `終了コード ${code}`)); });
    child.stdout.on('data', () => { if (streams.stdout.includes(ready)) { clearTimeout(timer); resolve(); } });
  });
}

function post(port, body, headers = {}, { allowDisconnect = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, method: 'POST', headers }, (res) => {
      res.on('error', reject);
      if (allowDisconnect) {
        resolve({ status: res.statusCode });
        res.resume();
        return;
      }
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(text) }));
    });
    // 大きすぎる本文は、送り終わる前に接続を切られることがある。
    req.on('error', (e) => {
      if (allowDisconnect && (e.code === 'EPIPE' || e.code === 'ECONNRESET')) resolve({ disconnected: true });
      else reject(e);
    });
    req.end(body);
  });
}

test('大きすぎる本文の試験では、書き込み中に接続を切られても扱える', async (t) => {
  const server = createServer((socket) => socket.once('data', () => socket.resetAndDestroy()));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((done) => server.close(done)));
  const { port } = server.address();
  const body = Buffer.alloc(5 * 1024 * 1024 + 1, ' ');
  assert.deepEqual(await post(port, body, { 'transfer-encoding': 'chunked' }, { allowDisconnect: true }), { disconnected: true });
  await assert.rejects(post(port, '{}'), { code: /^(EPIPE|ECONNRESET)$/ });
});

test('開発用の静的サーバーは壊れたURLに400を返して、その後も応答する', async (t) => {
  const port = await freePort();
  await start(t, ['tools/serve.js', String(port)], `http://127.0.0.1:${port}`);
  const base = `http://127.0.0.1:${port}`;
  assert.equal((await fetch(base + '/%ZZ')).status, 400);
  const r = await fetch(base + '/');
  assert.equal(r.status, 200);
  assert.match(await r.text(), /糖商記/);
});

test('画面操作サーバーはローカルのNodeからの指示だけを受け、本文と出力先を確かめる', async (t) => {
  const port = await freePort();
  // ブラウザとの接続だけ置き換え、HTTPの受け口は本物を使う。
  const fakeBrowser = `
    import fs from 'node:fs';
    import cp from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    const exists = fs.existsSync;
    fs.existsSync = (path) => String(path).endsWith('chrome.exe') || exists(path);
    fs.rmSync = () => {};
    cp.spawn = () => ({ kill() {} });
    syncBuiltinESMExports();
    globalThis.fetch = async () => ({ json: async () => [{ type: 'page', webSocketDebuggerUrl: 'ws://local' }] });
    globalThis.WebSocket = class extends EventTarget {
      constructor() { super(); queueMicrotask(() => this.dispatchEvent(new Event('open'))); }
      send(text) {
        const { id, method } = JSON.parse(text);
        const result = method === 'Runtime.evaluate' ? { result: { value: [] } } : {};
        queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ id, result }) })));
      }
    };
  `;
  await start(t, ['--import', 'data:text/javascript,' + encodeURIComponent(fakeBrowser), 'tools/drive/server.js', '--port', String(port)], 'drive ready');
  const list = JSON.stringify({ cmd: 'list' });
  assert.deepEqual(await post(port, list), { status: 200, data: { ok: true, items: [] } });
  const { stdout } = await run(process.execPath, ['tools/drive/do.js', 'list', '--port', String(port)]);
  assert.equal(stdout, '');
  assert.equal((await post(port, list, { host: `localhost:${port}` })).status, 200);
  assert.equal((await post(port, list, { host: `example.invalid:${port}` })).status, 403);
  assert.equal((await post(port, list, { origin: 'null', 'content-type': 'text/plain' })).status, 403);
  const large = Buffer.alloc(5 * 1024 * 1024 + 1, ' ');
  assert.equal((await post(port, '', { 'content-length': large.length })).status, 413);
  for (const headers of [{ 'content-length': large.length }, { 'transfer-encoding': 'chunked' }]) {
    const result = await post(port, large, headers, { allowDisconnect: true });
    assert.ok(result.status === 413 || result.disconnected);
  }
  const dir = await post(port, JSON.stringify({ cmd: 'open', dir: '..', shot: false }));
  assert.equal(dir.data.ok, false);
  assert.match(dir.data.error, /フォルダの外/);
  const file = await post(port, JSON.stringify({ cmd: 'wav', file: '../outside.wav' }));
  assert.equal(file.data.ok, false);
  assert.match(file.data.error, /フォルダの外/);
});

test('ブラウザが見つからなければ理由を出して終了する', async () => {
  const noBrowser = "import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; fs.existsSync = () => false; syncBuiltinESMExports();";
  await assert.rejects(run(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(noBrowser), 'tools/drive/server.js']), {
    code: 1, stderr: /Chrome または Edge が見つからない/,
  });
});

test('CLIの家訓は達成セーブで解放と再挑戦を確かめ、結果に家訓を出す', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'toshoki-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const proof = (id) => join(dir, id + '.json');
  const target = join(dir, 'run.json');
  for (const id of ['s2', 's3', 's7']) {
    const w = G.createWorld(id, { v3: true });
    w.finished = { win: true, rank: 'A', day: 120 };
    await writeFile(proof(id), G.serialize(w));
  }
  const cli = async (...args) => (await run(process.execPath, ['cli/toshoki.js', ...args, '--save', target])).stdout;
  const start = (id, ...args) => cli('new', '--scenario', id, '--heirloom', '職人気質', ...args);
  await assert.rejects(start('s2', '--cleared', proof('s3')), { stdout: /達成済みのシナリオかフリープレイだけ/ });
  await assert.rejects(start('s2', '--cleared', proof('s2')), { stdout: /まだ解放されていない/ });
  assert.match(await start('s2', '--cleared', proof('s2'), '--cleared', proof('s3')), /家訓: 職人気質/);
  assert.match(await start('free', '--cleared', proof('s3')), /家訓: 職人気質/);
  await assert.rejects(start('s2', '--trial', 'heirloomTune', '--cleared', proof('s3')), { stdout: /達成済みのシナリオかフリープレイだけ/ });
  assert.match(await start('free', '--trial', 'heirloomTune', '--cleared', proof('s3')), /家訓: 職人気質.*20人.*−10%/);
  assert.match(await cli('heirlooms'), /開拓魂.*−35%/);
  assert.match(await cli('new', 's1', '--trial', 's1Short'), /S=63日以内/);
  assert.match(await cli('new', 's4', '--trial', 's4Detour'), /【試しの決まり】s4Detour/);
  assert.match(await cli('new', 'free', '--heirloom', '早耳', '--cleared', proof('s7')), /家訓: 早耳.*売値 \+12%/);
  assert.match(await cli('help', 'rules'), /初回は90〜120日目/);
  assert.doesNotMatch(await cli('help', 'rules'), /【試しの決まり】/);
  await assert.rejects(cli('new', 's6', '--trial', 's6MarketCap'), { stdout: /試しの決まりは s6Winter173/ });
  const help = await cli('help');
  assert.match(help, /--trial 名前.*s6Winter173/);
  assert.match(help, /freight \[list\].*s8 の海上輸送/);
  assert.doesNotMatch(help, /s8CoastalFreight150/);
  assert.doesNotMatch(help, /s8CoastalFreight3/);
  await cli('new', 's8');
  assert.match(await cli('help', 'rules'), /海上輸送（s8）.*3件目は320〜332日目/);
  assert.equal(G.deserialize(await readFile(target, 'utf8')).coastalFreight.length, 3);
  assert.match(await cli('new', 's6', '--trial', 's6Winter173'), /【試しの決まり】s6Winter173/);
  assert.deepEqual(G.deserialize(await readFile(target, 'utf8')).trials, ['s6Winter173']);
  await cli('new', 's6');
  assert.match(await cli('help', 'rules'), /1回の市につき120袋/);
  const s6 = G.deserialize(await readFile(target, 'utf8'));
  assert.equal(s6.trials, undefined);
  assert.match(s6.scenario.intro, /1回の市につき120袋/);
  G.chooseFamily(s6, G.familyList(s6)[0].id);
  const startSite = G.foundSites(s6, 1)[0];
  assert.ok(G.foundPost(s6, startSite.x, startSite.y).ok);
  const market = s6.markets[1];
  s6.day = market.start;
  market.sold = 95;
  s6.cities.byakudan.pop = 4000;
  Object.assign(s6.player.merchants[0], { city: 'byakudan', lastFrom: 'koshou', arriveDay: market.start, cargo: { spice: 40 } });
  await writeFile(target, G.serialize(s6));
  assert.match(await cli('quote', 'sell', 'spice', '40'), /上限120袋・残り25袋[\s\S]*売 香辛料\(spice\) ×25/);
  assert.match(await cli('status'), /上限120袋・残り25袋/);
  assert.match(await cli('new', '--scenario', 's7', '--heirloom', 'hayamimi', '--cleared', proof('s7')), /家訓: 早耳/);
  const w = G.createWorld('s2', { heirloom: 'shokunin' });
  G.chooseFamily(w, G.familyList(w)[0].id);
  const st = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, st.x, st.y).ok);
  w.finished = { win: true, rank: 'S', day: 100 };
  w.player.silver = 5000;
  await writeFile(target, G.serialize(w));
  assert.match(await cli('status'), /家訓つき（記録は別）/);
  assert.match(await cli('hire'), /才能なし/);
  await assert.rejects(start('s2', '--cleared', target, '--cleared', proof('s3')), { stdout: /達成済みのシナリオかフリープレイだけ/ });
  const pioneer = G.createWorld('s2', { heirloom: 'kaitaku' });
  G.chooseFamily(pioneer, G.familyList(pioneer)[0].id);
  const first = G.foundSites(pioneer, 1)[0];
  assert.ok(G.foundPost(pioneer, first.x, first.y).ok);
  pioneer.player.silver = 10000;
  await writeFile(target, G.serialize(pioneer));
  const second = G.foundSites(pioneer, 1)[0];
  const at = `${second.x},${second.y}`;
  const price = /\d+銀（開拓魂で半額・もとは\d+銀）/;
  assert.match(await cli('sites'), price);
  assert.match(await cli('found', at), price);
  assert.match(await cli('found', at, 'confirm'), price);
  assert.match(await cli('expand'), price);
  assert.match(await cli('expand', 'confirm'), price);

  await writeFile(target, G.serialize(pioneer));
  assert.match(await cli('found', at), /開設費を払った1つ目は維持費なし/);
  assert.doesNotMatch(await cli('expand'), /格上げすると開拓魂の維持費がなくなる/);
  assert.doesNotMatch(await cli('status'), /交易所の維持費 2銀/);
  const s7 = G.createWorld('s7');
  G.chooseFamily(s7, G.familyList(s7)[0].id);
  const site = G.foundSites(s7, 1)[0];
  assert.ok(G.foundPost(s7, site.x, site.y).ok);
  await writeFile(target, G.serialize(s7));
  assert.match(await cli('shifts'), /予告がふだんより8日早く.*総量は最低15個/);
  assert.match(await cli('help', 'rules'), /自分で買う値の1\.2倍/);
  assert.match(await cli('techs'), /自分で買う値の1\.2倍/);
});

test('CLIの町と定期便と見積もりは火付け役の量を使う', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'toshoki-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = join(dir, 'run.json');
  const w = G.createWorld('s5', { v3: true });
  const c = w.cities.saito;
  const m = w.player.merchants[0];
  m.city = c.id;
  m.talent = 'igniter';
  c.glucose = 200;
  c.sweetHist = [1];
  c.stock.honey = 20;
  c.stock.rawsugar = 20;
  const need = G.igniteNeed(c, 'honey', m);
  m.cargo.honey = need;
  assert.ok(G.setOrder(w, m.id, { stops: [{ city: c.id, sell: [{ good: 'honey', fire: true }] }, { city: 'satou' }], hold: true }).ok);
  await writeFile(target, G.serialize(w));
  const cli = async (...args) => (await run(process.execPath, ['cli/toshoki.js', ...args, '--save', target, '-m', String(m.id)])).stdout;
  assert.match(await cli('city', c.id), new RegExp(`蜂蜜なら${need}個`));
  assert.match(await cli('order'), new RegExp(`🔥火入れ${need}個以上`));
  assert.match(await cli('quote', 'sell', 'honey', String(need), '--fire'), /この売りで火が入る/);
  assert.match(await cli('market'), /火付け役なら、火入れに要るもの:/);
  assert.match(await cli('city', c.id), new RegExp(`火付け役なら、火入れに要るもの: .*蜂蜜${need}個`));

  const other = w.player.merchants[1];
  other.city = c.id;
  m.city = 'satou';
  G.observe(w, c.id);
  await writeFile(target, G.serialize(w));
  const market = (await run(process.execPath, ['cli/toshoki.js', 'market', '--save', target, '-m', String(other.id)])).stdout;
  assert.match(market, new RegExp(`火付け役なら、火入れに要るもの: .*蜂蜜${need}個`));
  m.city = c.id;
  m.cargo.honey = need;
  c.glucose = 117;
  await writeFile(target, G.serialize(w));
  await assert.rejects(cli('trade', 'sell', 'honey', 'all', '--fire'), { stdout: /まだ熟していない/ });
  const after = G.deserialize(await readFile(target, 'utf8'));
  assert.equal(after.player.merchants[0].cargo.honey, need);
  assert.equal(after.player.silver, w.player.silver);
});

test('CLIの店は輸送手段の条件とレシピのある工房を案内する', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'toshoki-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = join(dir, 'run.json');
  const cli = async (...args) => (await run(process.execPath, ['cli/toshoki.js', ...args, '--save', target])).stdout;
  const start = async (id, v3 = false) => {
    const w = G.createWorld(id, { seed: 42, v3 });
    if (w.setup) {
      if (w.setup.stage === 'family') assert.ok(G.chooseFamily(w, G.familyList(w)[0].id).ok);
      const st = G.foundSites(w, 1)[0];
      assert.ok(G.foundPost(w, st.x, st.y).ok);
    }
    await writeFile(target, G.serialize(w));
    return w;
  };
  await start('s2');
  assert.match(await cli('shop'), /ラクダ\(camel\).*砂漠/);
  const coastal = await start('s6');
  assert.match(await cli('shop'), /大型帆船\(carrack\).*港.*都市/);
  coastal.cities.byakudan.pop = G.BALANCE.tierPops[G.TRANSPORTS.carrack.buyAt.tier];
  await writeFile(target, G.serialize(coastal));
  assert.match(await cli('shop'), /大型帆船\(carrack\).*買える町: 白檀港/);
  const continent = await start('s8');
  const shop = await cli('shop');
  assert.match(shop, /大型帆船\(carrack\).*港.*「町」以上.*150日目.*大型帆船の造船術/);
  assert.doesNotMatch(shop, /麦芽小屋/);
  assert.doesNotMatch(await cli('status'), /麦芽小屋/);
  assert.match(await cli('prices'), /city で糖度の流れを見る/);
  assert.doesNotMatch(await cli('prices'), /\btown\b/);
  assert.match(await cli('city', 'kohaku'), /琥珀京/);
  assert.match(await cli('help'), /settle <交易所>.*travel で自分の交易所へ運ぶ/);
  continent.day = 240;
  continent.player.silver = 10000;
  continent.cities.seikai.pop = G.BALANCE.tierPops[G.TRANSPORTS.carrack.buyAt.tier];
  assert.ok(G.buyTech(continent, 'carrack').ok);
  await writeFile(target, G.serialize(continent));
  assert.match(await cli('shop'), /大型帆船\(carrack\).*買える町: 西海港/);
  await start('s8', true);
  await assert.rejects(cli('build', 'malthouse', '--at', 'kohaku'), { stdout: /このシナリオでは建てられない/ });
  await start('s5', true);
  assert.match(await cli('shop'), /麦芽小屋.*麦芽/);
});

test('CLIのwaitは定期便の火入れの見送りを買値の上限と分ける', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'toshoki-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = join(dir, 'run.json');
  const w = G.createWorld('s5', { seed: 77, v3: true });
  const c = w.cities.saito;
  const m = w.player.merchants[0];
  m.city = c.id;
  c.glucose = 200;
  c.sweetHist = [1];
  c.stock.honey = 30;
  c.stock.rawsugar = 30;
  m.cargo.honey = G.igniteNeed(c, 'honey', m) + 2;
  assert.ok(G.setOrder(w, m.id, { stops: [{ city: c.id, sell: [{ good: 'honey', fire: true }] }, { city: 'satou' }], hold: true }).ok);
  m.order.paused = false;
  m.order.holding = true;
  G.drainEvents(w);
  await writeFile(target, G.serialize(w));
  const { stdout } = await run(process.execPath, ['cli/toshoki.js', 'wait', '1', '--save', target]);
  assert.match(stdout, /火が入った/);
  assert.doesNotMatch(stdout, /見送り/);
  m.cargo.honey = 1;
  await writeFile(target, G.serialize(w));
  const failed = await run(process.execPath, ['cli/toshoki.js', 'wait', '1', '--save', target]);
  assert.match(failed.stdout, /定期便の火入れの見送り 1件.*量が足りない/);
  assert.doesNotMatch(failed.stdout, /定期便の見送り|買値の上限を上げるなら/);
  assert.equal(G.deserialize(await readFile(target, 'utf8')).player.merchants[0].cargo.honey, 1);
});

test('CLIの order add は空荷で売り先へ向かう便を一度知らせる', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'toshoki-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = join(dir, 'run.json');
  const w = G.createWorld('s3', { seed: 42 });
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, site.x, site.y).ok);
  w.player.merchants[0].city = 'hachi';
  await writeFile(target, G.serialize(w));
  const cli = async (...args) => (await run(process.execPath, ['cli/toshoki.js', ...args, '--save', target])).stdout;
  const out = await cli('order', 'add', 'toumitsu sell:wheat', 'natsume buy:wheat*5@10');
  assert.equal(out.match(/積荷が空のまま/g)?.length, 1);
  assert.equal(G.deserialize(await readFile(target, 'utf8')).player.merchants[0].travel?.to, 'toumitsu');
  assert.doesNotMatch(await cli('order'), /積荷が空のまま/);

});

test('CLIは明示した最低売値を使い、商人を指定した wait も長老の援助で止まる', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'toshoki-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = join(dir, 'run.json');
  const w = G.createWorld('s4', { seed: 42 });
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, site.x, site.y).ok);
  const m = w.player.merchants[0];
  m.city = 'ryokumon';
  m.cargo.wheat = 5;
  m.cost.wheat = 100;
  assert.ok(G.sellValue(w, m, w.cities[m.city], 'wheat', 5) / 5 > 1);
  const cli = async (...args) => (await run(process.execPath, ['cli/toshoki.js', ...args, '--save', target])).stdout;
  const load = async () => G.deserialize(await readFile(target, 'utf8'));
  await writeFile(target, G.serialize(w));
  await assert.rejects(cli('order', 'add', 'ryokumon sell:wheat@abc', 'hari', '--hold'), { stdout: /最低売値は0以上/ });
  for (const [floor, remaining] of [['', 5], ['@999', 5], ['@1', 0]]) {
    await writeFile(target, G.serialize(w));
    await cli('order', 'add', `ryokumon sell:wheat${floor}`, 'hari', '--hold');
    const state = await load();
    const merchant = state.player.merchants[0];
    G.runOrder(state, merchant, { depart: false });
    assert.equal(merchant.cargo.wheat || 0, remaining);
  }
  m.cargo = {};
  w.player.silver = 0;
  for (const args of [[], ['-m', String(m.id)]]) {
    await writeFile(target, G.serialize(w));
    assert.match(await cli('wait', '8', ...args), /長老から援助が届いた/);
    assert.equal((await load()).day, 1);
  }
});
