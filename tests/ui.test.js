import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as G from '../src/core/index.js';
import { modal, orderDialog, renderSide, settingsDialog, shiftDialog } from '../src/ui/panels.js';
import { openDistrict } from '../src/ui/district.js';
import { openTrade } from '../src/ui/tradeDialog.js';
import { outsideFeeText, postCostText, sellHeirloomText } from '../src/ui/heirloomText.js';
import { setMusic } from '../src/ui/music.js';
import { updateProduction } from '../src/core/production.js';

class Element extends EventTarget {
  constructor(tag, text = '') {
    super();
    this.tag = tag;
    this.ownText = text;
    this.children = [];
    this.attrs = {};
    this.style = {};
    this.dataset = {};
    this.classes = new Set();
    this.classList = {
      add: (...names) => names.forEach((name) => this.classes.add(name)),
      remove: (...names) => names.forEach((name) => this.classes.delete(name)),
      contains: (name) => this.classes.has(name),
      toggle: (name, on = !this.classes.has(name)) => on ? this.classes.add(name) : this.classes.delete(name),
    };
  }
  get firstChild() { return this.children[0]; }
  get lastChild() { return this.children.at(-1); }
  get textContent() { return this.ownText + this.children.map((c) => c.textContent).join(''); }
  set textContent(text) { this.ownText = text; this.children = []; }
  setAttribute(key, value) {
    this.attrs[key] = String(value);
    if (key === 'class') this.classList.add(...value.split(' '));
    if (key === 'value') this.value = String(value);
  }
  attach(child) {
    const el = child instanceof Element ? child : new Element('#text', String(child));
    el.parent = this;
    return el;
  }
  append(...children) { this.children.push(...children.map((child) => this.attach(child))); }
  prepend(...children) { this.children.unshift(...children.map((child) => this.attach(child))); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
  find(match) {
    if (match(this)) return this;
    for (const child of this.children) { const found = child.find(match); if (found) return found; }
  }
  querySelector(selector) {
    if (selector.startsWith('.')) return this.find((e) => e.classes.has(selector.slice(1)));
    const [, tag, attr, value] = selector.match(/^([\w-]+)(?:\[([\w-]+)="([^"]+)"\])?$/) || [];
    return this.find((e) => e.tag === tag && (!attr || e.attrs[attr] === value));
  }
  click() { this.dispatchEvent(new Event('click')); }
  focus() {}
  setSelectionRange() {}
  getContext() { return {}; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }; }
}

function browser(t, hash = '') {
  const document = new EventTarget();
  document.body = new Element('body');
  document.createElement = (tag) => new Element(tag);
  document.createElementNS = (_, tag) => new Element(tag);
  document.createTextNode = (text) => new Element('#text', text);
  document.querySelector = (selector) => document.body.querySelector(selector);
  document.querySelectorAll = (selector) => document.body.querySelector(selector) ? [document.body.querySelector(selector)] : [];
  const ids = Object.fromEntries(['app', 'toasts', 'fx-layer'].map((id) => [id, new Element('div')]));
  document.body.append(...Object.values(ids));
  document.getElementById = (id) => ids[id];
  const storage = new Map();
  const localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  };
  const intervals = new Map();
  const timeouts = new Map();
  const observers = new Set();
  const frames = new Set();
  const globals = {
    Node: Element, document, window: new EventTarget(), localStorage, innerWidth: 1024, innerHeight: 768,
    location: new URL('http://localhost/index.html' + hash),
    MutationObserver: class { observe() {} },
    ResizeObserver: class { observe() { observers.add(this); } disconnect() { observers.delete(this); } },
    requestAnimationFrame: () => { const id = Symbol(); frames.add(id); return id; },
    cancelAnimationFrame: (id) => frames.delete(id),
    setInterval: (fn, ms) => { const id = Symbol(); intervals.set(id, { fn, ms }); return id; },
    clearInterval: (id) => intervals.delete(id),
    setTimeout: (fn, ms) => { const id = Symbol(); timeouts.set(id, { fn, ms }); return id; },
    clearTimeout: (id) => timeouts.delete(id),
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }
  return { document, intervals, timeouts, observers, frames };
}

const escape = (document) => document.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));

test('定期便で買う品を続けて押しても、ほかの品と停泊地の選択欄が同じ要素に残る', (t) => {
  const { document } = browser(t);
  const world = G.createWorld('s3', { seed: 42, v3: true });
  const m = world.player.merchants[0];
  m.city = 'hachi';
  m.recent = [{ city: 'hachi', buy: {}, sell: { honey: 1 } }, { city: 'toumitsu', buy: {}, sell: {} }];
  Object.assign(world.cities.hachi.stock, { wheat: 20, honey: 20 });
  const app = { world, state: { modals: 1 }, modalClosed() {} };
  orderDialog(app, m.id);
  const town = () => document.body.querySelector('summary[aria-label="停泊地1の町"]');
  const firstTown = town();
  const buy = document.body.find((e) => e.tag === 'div' && e.classes.has('chips') && e.textContent.startsWith('＋買う品:'));
  const chips = buy.children.slice();
  const wheat = buy.find((e) => e.tag === 'button' && /^麦 /.test(e.textContent));
  const honey = buy.find((e) => e.tag === 'button' && /^蜂蜜 /.test(e.textContent));
  wheat.click();
  honey.click();
  assert.deepEqual(buy.children, chips);
  assert.equal(town(), firstTown);
  assert.ok(Object.hasOwn(wheat.attrs, 'disabled') && Object.hasOwn(honey.attrs, 'disabled'));
  const quantity = document.body.querySelector('input[aria-label="麦を買う上限数"]');
  const button = (label) => quantity.parent.find((e) => e.tag === 'button' && e.textContent === label);
  button('最大').click();
  assert.equal(Number(quantity.value), Math.floor(G.cargoCap(m) / G.GOODS.wheat.weight));
  button('＋1').click();
  assert.equal(Number(quantity.value), Math.floor(G.cargoCap(m) / G.GOODS.wheat.weight) + 1);
  button('−1').click();
  assert.equal(Number(quantity.value), Math.floor(G.cargoCap(m) / G.GOODS.wheat.weight));
  assert.equal(m.cargo.wheat, undefined);

  const rules = () => town().parent.parent.parent.querySelector('.order-rules');
  assert.match(rules().textContent, /売る/);
  firstTown.click();
  firstTown.parent.querySelector('button[data-city="natsu"]').click();
  assert.doesNotMatch(rules().textContent, /売る/);
  assert.equal(town().textContent, world.cities.natsu.name);
});

test('定期便の倉庫では荷を直接選び、扱わない荷の損益を確定前に読める', (t) => {
  const { document } = browser(t);
  const world = G.createWorld('s8', { seed: 107 });
  G.chooseFamily(world, G.familyList(world)[0].id);
  const site = G.foundSites(world, 1)[0];
  assert.ok(G.foundPost(world, site.x, site.y).ok);
  const m = world.player.merchants[0];
  m.city = 'kohaku';
  world.player.warehouses.kohaku = { stock: { whitesugar: 2 }, basis: {} };
  Object.assign(m, { cargo: { silk: 3, tea: 4 }, cost: { tea: 500 } });
  const to = Object.keys(world.cities).find((id) => id !== m.city && G.findPath(world, m.city, id, m.transport));
  assert.ok(G.setOrder(world, m.id, { stops: [{ city: m.city }, { city: to }], hold: true }).ok);
  let confirm;
  const app = { world, state: { modals: 1 }, modalClosed() {}, afterOrder() {}, confirm(title, text, onOk) { confirm = { title, text, onOk }; } };
  orderDialog(app, m.id);
  const pick = (label) => document.body.querySelector(`button[aria-label="${label}"]`);
  pick('絹を下ろす').click();
  pick('白糖を積む').click();
  assert.equal(pick('絹を下ろす').attrs['aria-pressed'], 'true');
  assert.equal(pick('白糖を積む').attrs['aria-pressed'], 'true');
  document.body.find((e) => e.tag === 'button' && e.textContent === '定期便を開始').click();
  assert.match(confirm.text, /茶4個.*4個で売上 約[\d,.]+銀・損益 約-[\d,.]+銀/);
  assert.doesNotMatch(confirm.text, /絹/);
  assert.equal(m.cargo.tea, 4);
  confirm.onOk();
  assert.deepEqual(m.order.stops[0].unload, ['silk']);
  assert.deepEqual(m.order.stops[0].load, ['whitesugar']);
  assert.equal(m.cargo.tea, undefined);
});

test('s8の368日目の隊商市は見出し・本文・実際の開催地が同じで、枠を超える売りは持ち越しを出す', (t) => {
  const { document } = browser(t);
  const world = G.createWorld('s8', { seed: 107 });
  G.chooseFamily(world, G.familyList(world)[0].id);
  const site = G.foundSites(world, 1)[0];
  assert.ok(G.foundPost(world, site.x, site.y).ok);
  const x = world.shifts.find((s) => s.announce === 368);
  const city = world.cities[x.fair];
  assert.equal(city.name, '北東端の村');
  world.day = x.announce;
  const app = { world, sfx: { click() {} }, modalClosed() {} };
  shiftDialog(app, x.id);
  assert.match(document.body.querySelector('h2').textContent, /北東端の村に隊商市/);
  assert.match(document.body.querySelector('p').textContent, /北東端の村に隊商市が立ち/);
  escape(document);

  const m = world.player.merchants[0];
  world.day = x.start - 1;
  x.sold = x.want - 4;
  G.advance(world, 1);
  assert.match(G.cityOutlook(world, city).map((o) => o.text).join(''), /隊商市/);
  Object.assign(m, { city: city.id, cargo: { [x.good]: 8 } });
  openTrade(app, m.id);
  const input = document.body.querySelector(`input[aria-label="${G.GOODS[x.good].name}の数量"]`);
  input.value = '-8';
  input.dispatchEvent(new Event('change'));
  assert.match(document.querySelector('.trade-summary').textContent, /4個売る・4個持ち越し（平均[\d.]+）/);
  assert.match(document.querySelector('.trade-brief').textContent, /4個売る・4個持ち越し/);
});

test('空荷で売り先へ向かう便の知らせを定期便の窓で読める', (t) => {
  const { document } = browser(t);
  const world = G.createWorld('s3', { seed: 42 });
  G.chooseFamily(world, G.familyList(world)[0].id);
  const site = G.foundSites(world, 1)[0];
  assert.ok(G.foundPost(world, site.x, site.y).ok);
  const m = world.player.merchants[0];
  m.city = 'hachi';
  const stops = [
    { city: 'toumitsu', sell: [{ good: 'wheat', min: 0 }] },
    { city: 'natsume', buy: [{ good: 'wheat', qty: 5, max: 10 }] },
  ];
  assert.ok(G.setOrder(world, m.id, { stops, hold: true }).ok);
  let started = 0;
  const app = {
    world, state: { modals: 1 },
    afterOrder() { started++; },
    modalClosed() { this.state.modals--; },
  };
  orderDialog(app, m.id);
  document.body.find((e) => e.tag === 'button' && e.textContent === '定期便を開始').click();
  assert.equal(started, 1);
  assert.equal(m.travel?.to, 'toumitsu');
  assert.match(document.body.textContent, /積荷が空のまま.*へ向かう便です/);
  escape(document);
  assert.doesNotMatch(document.body.textContent, /積荷が空のまま/);
  assert.equal(app.state.modals, 0);
});

test('定期便の窓でいつもの便と臨時の便の積み待ちを設定時に一度知らせる', (t) => {
  const { document } = browser(t);
  const world = G.createWorld('s3', { seed: 42 });
  G.chooseFamily(world, G.familyList(world)[0].id);
  const site = G.foundSites(world, 1)[0];
  assert.ok(G.foundPost(world, site.x, site.y).ok);
  const m = world.player.merchants[0];
  const stops = [
    { city: 'post1', load: ['whitesugar', 'molasses'], waitFor: { good: 'whitesugar', qty: 14 } },
    { city: 'suitou' },
  ];
  assert.ok(G.setOrder(world, m.id, { stops, hold: true }).ok);
  const app = {
    world, state: { modals: 1 },
    afterOrder() {},
    modalClosed() { this.state.modals--; },
    toast() {},
    render() {},
  };
  const notice = /糖蜜を上限なしで積むと、待っている白糖が積めなくなることがある/g;
  orderDialog(app, m.id);
  document.body.find((e) => e.tag === 'button' && e.textContent === '定期便を開始').click();
  assert.equal(document.body.textContent.match(notice)?.length, 1);
  escape(document);

  app.state.modals++;
  orderDialog(app, m.id, { alt: true });
  document.body.find((e) => e.tag === 'button' && e.textContent === '臨時の便を予約する').click();
  assert.equal(m.order.alts.length, 1);
  assert.equal(document.body.textContent.match(notice)?.length, 1);
  escape(document);
  assert.equal(document.body.textContent.match(notice), null);
  assert.equal(app.state.modals, 0);
});

test('設定を切り替えても設定の窓が時間を止める', (t) => {
  const { document } = browser(t);
  const app = { settings: { sound: true, music: true }, state: { modals: 1 },
    setSetting(key, value) { this.settings[key] = value; },
    modalClosed() { this.state.modals--; },
  };
  settingsDialog(app);
  for (const text of ['オン', 'オン', '最大']) {
    document.body.find((e) => e.tag === 'button' && e.textContent === text).click();
    assert.equal(app.state.modals, 1);
  }
  escape(document);
  assert.equal(app.state.modals, 0);
});

test('同じ窓を閉じ直しても閉じる処理は一度だけ', (t) => {
  const { document } = browser(t);
  let closes = 0;
  let callbacks = 0;
  const app = { world: G.createWorld('s2', { seed: 1, v3: true }), modalClosed: () => closes++ };
  const dialog = modal(app, '設定', null, null, { onClose: () => callbacks++ });
  escape(document);
  dialog.close();
  assert.equal(closes, 1);
  assert.equal(callbacks, 1);
  const trade = openTrade(app, 1);
  escape(document);
  trade.close();
  assert.equal(closes, 2);
});

test('交易の片側に品がなくても0に戻せる', (t) => {
  const { document } = browser(t);
  const world = G.createWorld('s2', { seed: 1, v3: true });
  const m = world.player.merchants[0];
  m.cargo = { dates: 3 };
  world.cities[m.city].stock.dates = 0;
  const app = { world, sfx: { click() {} }, modalClosed() {} };
  openTrade(app, m.id);
  const noCargo = document.body.querySelector('input[aria-label="麦の数量"]');
  const buyArrows = noCargo.parent.find((e) => e.classes.has('l') && e.classes.has('arrows'));
  assert.deepEqual(buyArrows.children.map((el) => el.textContent), ['«', '‹']);
  const check = (good, qty, side, buttons) => {
    const input = () => document.body.find((e) => e.attrs['aria-label'] === G.GOODS[good].name + 'の数量');
    input().value = String(qty);
    input().dispatchEvent(new Event('change'));
    const arrows = input().parent.find((e) => e.classes.has(side) && e.classes.has('arrows'));
    assert.deepEqual(arrows.children.map((el) => el.textContent), buttons);
    arrows.find((e) => e.textContent === '0' && e.tag === 'button').click();
    assert.equal(input().value, '0');
  };
  check('wheat', 1, 'r', ['›', '0']);
  check('dates', -1, 'l', ['0', '‹']);
  const wheat = () => document.body.querySelector('input[aria-label="麦の数量"]');
  wheat().value = '16';
  wheat().dispatchEvent(new Event('input'));
  assert.equal(wheat().value, '+16');
  wheat().value = '0';
  wheat().dispatchEvent(new Event('input'));
  assert.equal(wheat().value, '0');
  assert.match(document.querySelector('.trade-summary').textContent, /買うなし/);
});

test('港の交易画面は今の枠、回復日、次の市と赤字の見積もりを出す', (t) => {
  const { document } = browser(t);
  const world = G.createWorld('s6', { seed: 77 });
  G.chooseFamily(world, G.familyList(world)[0].id);
  const site = G.foundSites(world, 1)[0];
  assert.ok(G.foundPost(world, site.x, site.y).ok);
  const market = world.markets[1];
  const m = world.player.merchants[0];
  world.cities.byakudan.pop = 4000;
  world.day = market.start - 1;
  world.portRoom = 5.5;
  Object.assign(m, { city: 'byakudan', cargo: { spice: 10 }, cost: { spice: 1000 } });
  const app = { world, sfx: { click() {} }, modalClosed() {} };
  const dialog = openTrade(app, m.id);
  const modal = () => document.querySelector('.trade-modal');
  assert.match(modal().querySelector('.trade-hint').textContent, /今の売りに使う枠　ふつうの枠 5袋/);
  assert.match(modal().textContent, /ふつうの枠で10袋売れる見込みは150日目/);
  assert.match(modal().textContent, /次の港の市　142〜147日目.*残り120袋/);
  const input = modal().querySelector('input[aria-label="香辛料の数量"]');
  input.value = '-4';
  input.dispatchEvent(new Event('change'));
  assert.match(modal().querySelector('.trade-summary').textContent, /仕入れとの差.*赤字/);
  dialog.close();
  world.day = market.start;
  Object.assign(m, { lastFrom: 'koshou', arriveDay: market.start });
  market.sold = 120;
  openTrade(app, m.id);
  assert.match(modal().querySelector('.trade-hint').textContent, /今の売りに使う枠　市の枠.*残り0袋/);
  assert.match(modal().textContent, /市が閉じる148日目から/);
});

test('画面の #trial=rushBoost で火入れのときの銀とラッシュの期間を出す', async (t) => {
  const { document } = browser(t, '#trial=rushBoost&seed=42');
  await import('../src/ui/app.js?rush-boost');
  const app = window.__toshoki;
  app.startScenario('s5');
  const w = app.world;
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, site.x, site.y).ok);
  const m = w.player.merchants[0], c = w.cities.saito;
  Object.assign(c, { glucose: 200, sweetLevel: 1 });
  c.stock.rawsugar = 10;
  m.city = c.id;
  m.cargo.honey = G.igniteNeed(c, 'honey', m);
  openTrade(app, m.id);
  const input = document.body.querySelector('input[aria-label="蜂蜜の数量"]');
  input.value = String(-m.cargo.honey);
  input.dispatchEvent(new Event('change'));
  assert.match(document.querySelector('.trade-modal').textContent, /甘味の売値 \+25%で取引後の銀 .*ラッシュは1〜10日目/);
});

test('町で買い戻した分だけなら、火入れボタンを押せず理由が出る', (t) => {
  const { document } = browser(t);
  const world = G.createWorld('s5', { seed: 42, v3: true });
  const city = world.cities.saito;
  const m = world.player.merchants[0];
  m.city = city.id;
  world.player.silver = 5000;
  Object.assign(city, { glucose: 200, sweetLevel: 0.9 });
  city.stock.honey = 50;
  city.stock.rawsugar = 50;
  const qty = G.igniteNeed(city, 'honey', m);
  assert.ok(G.trade(world, m.id, [{ good: 'honey', qty }]).ok);
  openTrade({ world, sfx: { click() {} }, modalClosed() {} }, m.id);
  const input = document.body.querySelector('input[aria-label="蜂蜜の数量"]');
  input.value = String(-qty);
  input.dispatchEvent(new Event('change'));
  const fire = document.body.find((e) => e.tag === 'button' && e.textContent === '🔥火を入れて売る');
  assert.ok(Object.hasOwn(fire.attrs, 'disabled'));
  assert.match(document.body.textContent, /この町で買った分は火入れに数えない/);
  assert.equal(m.cargo.honey, qty);
});

test('画面で次の知らせまで進めると、長老の援助が来た日に止まる', async (t) => {
  const f = browser(t, '#play=s4&v3');
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  await import('../src/ui/app.js?aid');
  const app = window.__toshoki;
  const loop = [...f.intervals.values()].find(({ ms }) => ms === 50).fn;
  app.world.player.silver = 0;
  const day = app.world.day;
  app.skip();
  now += 250;
  loop();
  assert.equal(app.world.day, day + 1);
  assert.equal(app.state.speed, 0);
  assert.match(f.document.body.textContent, /長老から援助が届いた/);
});

test('s6の早送りは季節風が変わる日に止まり、停止理由を出す', async (t) => {
  const f = browser(t, '#play=s6&seed=99&v3');
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  await import('../src/ui/app.js?monsoon');
  const app = window.__toshoki;
  const loop = [...f.intervals.values()].find(({ ms }) => ms === 50).fn;
  app.world.day = 179;
  app.world.markets = [];
  app.world.player.silver = 2000;
  app.skip();
  now += 250;
  loop();
  assert.equal(app.world.day, 180);
  assert.equal(app.state.speed, 0);
  assert.match(f.document.body.textContent, /冬の季節風（西へ）に切り替わった/);
  assert.match(f.document.body.textContent, /180日目で止めた.*季節風の切り替わり/);
});

test('停止中に確定した出発は日を進めず、早送りは手動の到着と次の町での停止を拾う', async (t) => {
  const f = browser(t, '#play=s2&seed=42&v3');
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  await import('../src/ui/app.js?manual-arrival');
  const app = window.__toshoki;
  const w = app.world, m = w.player.merchants[0];
  const loop = [...f.intervals.values()].find(({ ms }) => ms === 50).fn;
  const tick = () => { now += 250; loop(); };
  const from = m.city, to = G.neighbors(w, from).map((e) => e.a === from ? e.b : e.a).find((id) => G.routeInfo(w, m.id, id));
  const day = w.day;
  assert.ok(G.setOrder(w, m.id, { stops: [{ city: from }, { city: to }], hold: true }).ok);
  app.openDepart(m.id, to);
  f.document.body.find((e) => e.tag === 'button' && e.textContent === '出発！').click();
  f.document.body.find((e) => e.tag === 'button' && e.textContent === '決定')?.click();
  assert.equal(m.travel?.to, to, f.document.querySelector('.modal')?.textContent || f.document.querySelector('.toast')?.textContent);
  tick();
  assert.equal(w.day, day);
  assert.equal(app.state.speed, 0);

  const until = (done) => {
    for (let i = 0; i < 40 && !done(); i++) {
      if (!app.state.skip) { escape(f.document); app.skip(); }
      tick();
    }
    assert.ok(done());
  };
  until(() => m.city === to);
  assert.equal(w.day, m.arriveDay);
  assert.equal(app.state.speed, 0);
  assert.match(f.document.body.textContent, /日目で止めた.*商人が着いた/);

  assert.ok(G.resumeOrder(w, m.id).ok);
  const trips = w.stats.trips;
  until(() => w.stats.trips > trips);
  assert.ok(app.state.skip);
  assert.ok(m.travel);
  assert.ok(G.pauseOrderAtNext(w, m.id).ok);
  until(() => m.order.paused);
  assert.equal(app.state.speed, 0);
  assert.match(f.document.body.textContent, /商人が着いた/);
});

test('s6の187日の買えない市は早送りの結果に残り、211日の大口注文の期限切れで止まる', async (t) => {
  const f = browser(t, '#play=s6&seed=109');
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  await import('../src/ui/app.js?market-expiry');
  const app = window.__toshoki;
  const w = app.world;
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, site.x, site.y).ok);
  w.markets = w.markets.filter((x) => x.announce === 187);
  assert.equal(w.markets.length, 1);
  w.day = 184;
  w.cities.byakudan.pop = 2750;
  w.contracts = [{ id: 1, city: 'byakudan', good: 'tea', qty: 20, left: 20, deadline: 210 }];
  w.player.silver = 10000;
  G.drainEvents(w);
  const loop = [...f.intervals.values()].find(({ ms }) => ms === 50).fn;
  app.skip();
  for (let i = 0; app.state.skip && i < 12; i++) { now += 250; loop(); }
  assert.equal(w.day, 211);
  assert.equal(app.state.speed, 0);
  assert.match(f.document.body.textContent, /211日目で止めた.*大口注文の期限切れ.*港の市の予告あり/);
  assert.match(f.document.querySelector('.goalhint').textContent, /都市に戻れば上限120袋/);
});

test('s5の予告の窓と町欄で同じ日の糖度を出し、街道・荷車・便の変更で寄港見込みを知らせる', async (t) => {
  const f = browser(t, '#play=s5&seed=103');
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  await import('../src/ui/app.js?festival-outlook');
  const app = window.__toshoki;
  const w = app.world;
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, site.x, site.y).ok);
  const x = w.festivals[1], city = w.cities.saito;
  w.day = x.announce - 1;
  app.state.selCity = city.id;
  city.glucoseTarget = 10;
  city.stock.wheat = 500;
  const loop = [...f.intervals.values()].find(({ ms }) => ms === 50).fn;
  G.drainEvents(w);
  app.skip();
  now += 250;
  loop();
  assert.equal(w.day, x.announce);
  const forecast = G.festGluForecast(w, city, x);
  assert.ok(f.document.querySelector('.modal').textContent.includes(forecast));
  assert.ok(app.els.side.textContent.includes(forecast));
  escape(f.document);

  const m = w.player.merchants[0];
  m.city = city.id;
  city.pop = 4000;
  w.player.silver = 10000;
  const fire = { city: city.id, firePass: true, sell: [{ good: 'honey', min: 0, fire: true }] };
  const r = G.setOrder(w, m.id, { stops: [fire, { city: 'ine' }], hold: true });
  assert.match(r.warning, /会期（10日）より\d+日長い.*寄港見込み.*\d+回/);
  const edge = w.edges.find((e) => e.a === city.id && e.b === 'ine');
  const otherRoad = w.edges.find((e) => e.a === city.id && e.b === 'satou');
  assert.ok(G.upgradeRoad(w, otherRoad.id).ok);
  const old = G.fireOrderOutlook(w, m);
  assert.ok(app.run(() => G.buyTransport(w, m.id, 'cart')).ok);
  assert.notEqual(G.fireOrderOutlook(w, m), old);
  assert.match(f.document.body.textContent, /寄港見込みが変わった.*一巡できない/);
  assert.ok(app.run(() => G.upgradeRoad(w, edge.id)).ok);
  assert.match(f.document.body.textContent, /寄港見込みが変わった.*一巡約/);
  const button = (label) => f.document.body.find((e) => e.tag === 'button' && e.textContent === label);
  button('定期便').click();
  const firstTown = f.document.body.querySelector('summary[aria-label="停泊地1の町"]');
  firstTown.click();
  firstTown.parent.querySelector('button[data-city="satou"]').click();
  button('定期便を開始').click();
  assert.equal(m.order.stops[0].city, 'satou');
  assert.equal(G.fireOrderOutlook(w, m), '');
  assert.match(f.document.body.textContent, /寄港見込みが変わった。火入れの便はなし/);
});

test('s5の画面でも次の寄港が会期を過ぎる便に開幕待ちを案内する', async (t) => {
  const f = browser(t, '#play=s5&seed=99');
  await import('../src/ui/app.js?fire-warning');
  const app = window.__toshoki;
  const w = app.world;
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, site.x, site.y).ok);
  const city = w.cities.saito, m = w.player.merchants[0], fest = w.festivals[4];
  Object.assign(city, { glucose: 120, glucoseTarget: 0, ripeNoted: true });
  m.city = 'ine';
  m.cargo = { honey: G.igniteNeed(city, 'honey', m) + 4, rawsugar: 1 };
  w.day = fest.start - 2 - G.findPath(w, m.city, city.id, m.transport).days;
  G.drainEvents(w);
  const sell = ['honey', 'rawsugar'].map((good) => ({ good, fire: true }));
  const stops = [{ city: city.id, sell }, { city: m.city }];
  assert.ok(app.run(() => G.setOrder(w, m.id, { stops })).ok);
  const warning = f.document.body.textContent;
  assert.match(warning, /@pass にすれば開幕まで待つ.*次は\d+日目で会期の後.*開幕まで2日待つ/);
});

test('会期中の祭都に熟す目安115が出て、定期便の編集に開幕待ちが出る', async (t) => {
  const f = browser(t, '#play=s5&seed=99');
  await import('../src/ui/app.js?q12-festival');
  const app = window.__toshoki;
  const w = app.world;
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, site.x, site.y).ok);
  const x = w.festivals[0];
  const m = w.player.merchants[0];
  m.city = 'saito';
  app.state.selCity = m.city;
  w.day = x.start;
  app.render();
  assert.match(app.els.side.textContent, /115 熟す/);
  m.city = 'post1';
  w.day = x.start - 5 - G.routeInfo(w, m.id, 'saito').days;
  assert.ok(G.travel(w, m.id, 'saito').ok);
  const stops = [{ city: 'saito', firePass: true, sell: [{ good: 'honey', fire: true }] }, { city: 'post1' }];
  assert.ok(G.setOrder(w, m.id, { stops, hold: true }).ok);
  app.render();
  assert.match(f.document.body.textContent, /開幕まで5日待つ/);
  f.document.body.find((e) => e.tag === 'button' && e.textContent === '定期便').click();
  assert.match(f.document.querySelector('.modal').textContent, /開幕まで5日待つ.*積み待ちを含まない/);
});

test('海上輸送の画面で船を指定すると、到着見込みと指定が保存される', async (t) => {
  const f = browser(t, '#play=s8&seed=111');
  await import('../src/ui/app.js?q12-freight');
  const app = window.__toshoki;
  const w = app.world;
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, site.x, site.y).ok);
  const x = w.coastalFreight[0];
  w.cities[x.from].pop = 4000;
  const m = G.addMerchant(w, { name: '一番船', city: x.from, transport: 'dhow' });
  assert.ok(G.setOrder(w, m.id, { hold: true, stops: [{ city: x.from }, { city: x.to }] }).ok);
  w.day = x.announce;
  m.order.since = w.day - 10;
  m.order.profit = 200;
  app.state.selCity = x.from;
  app.render();
  app.els.side.find((e) => e.tag === 'button' && e.textContent === '海上輸送 #1・船の指定').click();
  const panel = f.document.querySelector('.modal');
  assert.match(panel.textContent, /2便目.*期限に間に合わない/);
  assert.match(panel.textContent, /定期便の純益の目安 .*銀\/日.*締切日までの20日間休める場合は約/);
  assert.match(panel.textContent, /大型帆船に買い替えたら：現金 3,250銀（下取り 450銀・船の差額 1,750銀・造船術 1,500銀）。.*空き約220個.*日目着/);
  panel.find((e) => e.tag === 'button' && e.textContent === '一番船 を指定').click();
  const saved = G.deserialize(localStorage.getItem('toshoki.save.v1'));
  assert.deepEqual(saved.coastalFreight[0].ships, [m.id]);
});

test('画面の商人カードと帳簿に海上輸送の積荷と報酬が出る', async (t) => {
  const { document } = browser(t, '#play=s8&seed=111');
  await import('../src/ui/app.js?freight-ledger');
  const app = window.__toshoki;
  const w = app.world;
  G.chooseFamily(w, G.familyList(w)[0].id);
  const { x, y } = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, x, y).ok);
  const [f] = w.coastalFreight;
  w.day = f.start;
  const m = G.addMerchant(w, { name: '検証船', city: f.from, transport: 'dhow' });
  assert.ok(G.assignCoastalFreight(w, f.id, [m.id]).ok);
  const trip = G.travel(w, m.id, f.to);
  assert.ok(trip.ok);
  app.render();
  assert.match(app.els.merchants.textContent, /検証船.*90\/90.*依頼の粗糖90/);
  G.advance(w, trip.days, { stopOn: new Set() });
  app.render();
  document.body.find((e) => e.tag === 'button' && e.textContent === '帳簿').click();
  assert.match(document.querySelector('.modal').textContent, /海上輸送の利益1,?620 銀.*検証船: 1,?620 銀/);
});

test('画面に @pass の有効期間外の警告を全文表示し、早送りは続ける', async (t) => {
  const f = browser(t, '#play=s5&seed=99');
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  await import('../src/ui/app.js?pass-window-warning');
  const app = window.__toshoki;
  const w = app.world;
  G.chooseFamily(w, G.familyList(w)[0].id);
  const { x, y } = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, x, y).ok);
  const [fest] = w.festivals;
  const c = w.cities.saito, [m] = w.player.merchants;
  Object.assign(c, { glucose: 200, glucoseTarget: 200, ripeNoted: true, sweetLevel: 1 });
  c.stock.rawsugar = 50;
  Object.assign(m, { city: 'ine', cargo: { honey: G.igniteNeed(c, 'honey', m) + 5 } });
  const arrival = fest.start - 11;
  w.day = arrival - G.tripDays(G.findPath(w, m.city, c.id, m.transport), m);
  G.drainEvents(w);
  assert.ok(G.setOrder(w, m.id, { stops: [
    { city: c.id, firePass: true, sell: [{ good: 'honey', fire: true }] }, { city: 'ine' },
  ] }).ok);
  app.skip();
  now += 250;
  const loop = [...f.intervals.values()].find(({ ms }) => ms === 50).fn;
  loop();
  assert.ok(app.state.skip);
  assert.match(app.els.feed.textContent, new RegExp(`見送りが効くのは開幕10日前から。この便は${arrival}日目着で効かない.*火入れを一時外す`));
});

test('s8の出航確認では着く日だけ隊商市の買取枠と通常の買取を併記する', async (t) => {
  const { document } = browser(t, '#play=s8&seed=111');
  await import('../src/ui/app.js?screen13-arrival-fair');
  const app = window.__toshoki;
  const w = app.world;
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, site.x, site.y).ok);
  const x = w.shifts[0];
  const m = w.player.merchants[0];
  Object.assign(m, { city: x.low, cargo: { [x.good]: 17 } });
  assert.equal(G.cityWants(w.cities[x.fair], x.good), false);
  x.sold = x.want - 6;
  const days = G.routeInfo(w, m.id, x.fair).days;
  w.day = x.start - days;
  x.announce = Math.min(x.announce, w.day);
  const saved = G.serialize(w);
  app.openDepart(m.id, x.fair);
  const modal = () => document.querySelector('.modal');
  assert.match(modal().textContent, /隊商市で最大6個・持ち越し11個.*平均売値.*／通常：買取なし/);
  assert.equal(G.serialize(w), saved);
  escape(document);
  w.day = x.fairEnd - days;
  app.openDepart(m.id, x.fair);
  assert.doesNotMatch(modal().textContent, /隊商市で最大/);
});

test('在庫がない予告品も臨時の便の買う品に出て、予告で期間と停泊地を設定できる', (t) => {
  const { document } = browser(t);
  const w = G.createWorld('s8', { seed: 111 });
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, site.x, site.y).ok);
  const [first, second] = w.shifts;
  w.day = second.announce;
  first.end = w.day + 1;
  const m = w.player.merchants[0];
  m.city = second.low;
  const next = Object.keys(w.cities).find((id) => id !== second.low && G.findPath(w, m.city, id, m.transport));
  assert.ok(G.setOrder(w, m.id, { hold: true, stops: [{ city: m.city }, { city: next }] }).ok);
  w.cities[second.low].stock[second.good] = 0;
  const app = { world: w, state: { modals: 1 }, modalClosed() {}, render() {}, toast() {} };
  orderDialog(app, m.id, { alt: true, shift: first.id });
  const dlg = () => document.querySelector('.modal');
  const input = () => dlg().find((e) => e.tag === 'div' && e.textContent.startsWith('期間') && e.children.some((c) => c.tag === 'input'));
  const set = (node, value) => { node.value = String(value); node.dispatchEvent(new Event('change')); };
  set(input().find((e) => e.tag === 'input'), 999);
  dlg().find((e) => e.tag === 'button' && e.textContent.includes(`（${second.start}〜`)).click();
  assert.notEqual(input().find((e) => e.tag === 'input').value, '999');
  assert.equal(dlg().querySelector('summary[aria-label="停泊地2の町"]').textContent, w.cities[second.fair].name);
  assert.ok(dlg().querySelector(`input[aria-label="${G.GOODS[second.good].name}を買う上限数"]`));
  const buy = dlg().find((e) => e.tag === 'div' && e.classes.has('chips') && e.textContent.startsWith('＋買う品:'));
  assert.match(buy.textContent, new RegExp(G.GOODS[second.good].name));
  dlg().find((e) => e.tag === 'button' && e.textContent === '臨時の便を予約する').click();
  assert.equal(m.order.alts[0].shift, second.id);
  assert.equal(m.order.alts[0].stops[0].buy[0].good, second.good);
});

test('工房の価格上限の履歴から設定を開け、古い履歴を見ていると新着が出る', async (t) => {
  const { document } = browser(t, '#play=s8&seed=111');
  await import('../src/ui/app.js?screen13-workshop');
  const app = window.__toshoki;
  const w = app.world;
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, site.x, site.y).ok);
  w.player.silver = 10000;
  const m = w.player.merchants[0];
  const city = w.cities[m.city];
  assert.ok(G.expandMarket(w, city.id).ok);
  assert.ok(G.build(w, city.id, 'mill').ok);
  const b = w.player.buildings[0];
  G.setBuilding(w, b.id, { autoBuy: true, priceCap: 1 });
  city.stock.cane = 5;
  city.priceMods.cane = 4;
  G.drainEvents(w);
  app.els.feed.scrollTop = 80;
  app.run(() => { updateProduction(w); return { ok: true }; });
  assert.equal(app.els.feedNew.hidden, false);
  assert.equal(app.els.feed.scrollTop, 80);
  app.els.feedNew.click();
  assert.equal(app.els.feedNew.hidden, true);
  assert.equal(app.els.feed.scrollTop, 0);
  assert.doesNotMatch(app.els.feed.textContent, /maxprice/);
  const saved = G.serialize(w);
  app.els.feed.find((e) => e.tag === 'button' && e.textContent.includes('仕入れの上限を開く')).click();
  const dlg = document.querySelector('.modal');
  assert.match(dlg.textContent, /製糖所・仕入れの上限.*自動仕入れの上限/);
  assert.equal(G.serialize(w), saved);
  dlg.querySelector('input[aria-label="仕入れの上限倍率"]').value = '2.4';
  dlg.find((e) => e.tag === 'button' && e.textContent === '上限を保存').click();
  assert.equal(b.priceCap, 2.4);
});

test('雇用ボタンの町と候補画面と雇った商人の町が一致する', async (t) => {
  const { document } = browser(t, '#play=s8&seed=111');
  await import('../src/ui/app.js?screen13-hire');
  const app = window.__toshoki;
  const w = app.world;
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, site.x, site.y).ok);
  w.player.merchants[0].city = 'minami';
  const selected = G.addMerchant(w, { name: 'テスト商人', city: w.scenario.shifts.markets[0] });
  app.state.selMerchant = selected.id;
  w.player.silver = 10000;
  app.render();
  const hire = app.els.merchants.find((e) => e.classes.has('add'));
  const city = w.cities[selected.city].name;
  assert.ok(hire.textContent.includes(`${city}で ${G.hireCost(w)} 銀`));
  hire.click();
  const dlg = document.querySelector('.modal');
  assert.ok(dlg.textContent.includes(`${city}で商人を雇う`));
  dlg.find((e) => e.tag === 'button' && e.textContent === 'この人を雇う').click();
  assert.equal(w.player.merchants.at(-1).city, selected.city);
});

test('海上輸送の予告から船を選び、積み込み初日と最終出航日で止まる', async (t) => {
  const f = browser(t, '#play=s8&seed=115');
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  await import('../src/ui/app.js?screen12-freight');
  const app = window.__toshoki;
  const w = app.world;
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, site.x, site.y).ok);
  const x = w.coastalFreight[1];
  const m = G.addMerchant(w, { name: '一番船', city: x.from, transport: 'dhow' });
  const full = G.addMerchant(w, { name: '満載船', city: x.from, transport: 'dhow' });
  full.cargo = { [x.good]: 90 };
  const loop = [...f.intervals.values()].find(({ ms }) => ms === 50).fn;
  const skipOne = (day) => {
    w.day = day - 1;
    G.drainEvents(w);
    app.skip();
    now += 250;
    loop();
    assert.equal(w.day, day);
    assert.equal(app.state.speed, 0);
  };
  w.day = x.announce - 1;
  G.drainEvents(w);
  app.state.speed = 3;
  now += 250;
  loop();
  assert.equal(w.day, x.announce);
  assert.equal(app.state.speed, 0);
  const modal = () => f.document.querySelector('.modal');
  assert.match(modal().textContent, /海上輸送の予告/);
  assert.match(modal().textContent, /今西海港にいる船: 一番船、満載船/);
  escape(f.document);
  app.els.feed.find((e) => e.tag === 'button' && e.textContent.includes('【予告】海上輸送 #2')).click();
  const panel = modal();
  assert.match(panel.textContent, /初便.*戻る.*2便目.*窓の外/);
  assert.match(panel.textContent, /積荷あり・空きなし/);
  assert.equal(panel.find((e) => e.tag === 'button' && e.textContent === '満載船 を指定').attrs.disabled, '');
  escape(f.document);
  skipOne(x.loadFrom);
  assert.match(modal().textContent, /まだ船を指定していない（今西海港にいる船: 一番船、満載船）/);
  escape(f.document);

  openTrade(app, m.id);
  const trade = modal().find((e) => e.tag === 'summary' && e.textContent === '海上輸送 #2・船の指定');
  assert.ok(trade);
  trade.parent.find((e) => e.tag === 'button' && e.textContent === '一番船 を指定').click();
  assert.deepEqual(x.ships, [m.id]);
  trade.parent.find((e) => e.tag === 'button' && e.textContent === '一番船 指定済み').click();
  escape(f.document);

  app.openDepart(m.id, x.to);
  assert.equal(modal().querySelector('input[type="checkbox"]'), undefined);
  modal().find((e) => e.tag === 'button' && e.textContent === '一番船 を指定').click();
  assert.equal(modal().querySelector('input[type="checkbox"]').attrs.checked, '');
  assert.deepEqual(x.ships, [m.id]);
  escape(f.document);
  const last = x.end - 1 - G.routeInfo(w, m.id, x.to).days;
  skipOne(last);

  w.day = last + 1;
  app.openDepart(m.id, x.to);
  assert.match(modal().textContent, /米90個.*着見込み.*締切.*期限外/);
  assert.equal(modal().querySelector('input[type="checkbox"]').attrs.checked, undefined);
  modal().find((e) => e.tag === 'button' && e.textContent === '出発！').click();
  assert.equal(m.travel.freight, undefined);
  assert.equal(x.reserved, 150);
});

test('町の画面に工房の市場要件と道の残り枠、商人の札に買い替えできない理由が出る', async (t) => {
  const f = browser(t, '#play=s8&seed=111');
  await import('../src/ui/app.js?screen12-town');
  const app = window.__toshoki;
  const w = app.world;
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, site.x, site.y).ok);
  const m = w.player.merchants[0];
  const post = w.cities[m.city];
  post.pop = 2000;
  app.state.selCity = post.id;
  app.render();
  const refinery = () => app.els.side.find((e) => e.tag === 'button' && e.textContent.startsWith('製糖所 '));
  assert.match(refinery().textContent, /市場への格上げが必要/);
  assert.equal(refinery().attrs.disabled, '');
  assert.match(app.els.side.textContent, /新しく敷ける道 あと\d+本/);
  post.grade = 1;
  app.render();
  assert.equal(refinery().attrs.disabled, undefined);

  m.city = Object.values(w.cities).find((city) => w.allowedTransports.every((type) => type === m.transport || !G.canBuyTransportAt(w, city, type))).id;
  app.render();
  assert.match(f.document.querySelector('.mcard').textContent, /では乗り物を買えない/);
});

test('s8 seed 107の早送りは再開したら前の停止日を消し、隊商市の開閉と臨時便の切り替えで止まる', async (t) => {
  const f = browser(t, '#play=s8&seed=107');
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  await import('../src/ui/app.js?skip-market');
  const app = window.__toshoki;
  const w = app.world;
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, site.x, site.y).ok);
  const loop = [...f.intervals.values()].find(({ ms }) => ms === 50).fn;
  const tick = () => { now += 250; loop(); };
  const x = w.shifts[0];
  w.shifts = [];
  w.day = 24;
  w.events.push({ type: 'tierUp', city: x.low, tier: 2, text: '町になった' });
  app.skip();
  tick();
  assert.equal(w.day, 25);
  assert.equal(app.state.speed, 0);
  assert.match(f.document.body.textContent, /25日目で止めた/);
  app.skip();
  tick();
  tick();
  assert.ok(w.day >= 30);
  assert.doesNotMatch(f.document.body.textContent, /25日目で止めた/);

  w.shifts = [x];
  w.day = x.start - 1;
  app.skip();
  tick();
  assert.equal(w.day, x.start);
  assert.match(f.document.body.textContent, /日目で止めた.*隊商市の開幕/);
  w.day = G.fairEnd(x) - 1;
  app.skip();
  tick();
  assert.equal(w.day, G.fairEnd(x));
  assert.match(f.document.body.textContent, /日目で止めた.*隊商市の閉幕/);

  const m = w.player.merchants[0];
  const edge = w.edges.find((e) => G.findPath(w, e.a, e.b, m.transport));
  m.city = edge.a;
  const stops = [{ city: edge.a }, { city: edge.b }];
  assert.ok(G.setOrder(w, m.id, { stops, hold: true }).ok);
  const from = w.day + 1;
  m.order.alts = [{ id: 1, from, until: from + 10, stops: structuredClone(stops) }];
  m.order.paused = false;
  m.order.holding = true;
  app.skip();
  tick();
  assert.equal(w.day, from);
  assert.match(f.document.body.textContent, /日目で止めた.*予約した臨時の便/);
});

test('s6の取引画面は閉市中に通常枠で売れる荷に警告を出さない', (t) => {
  const { document } = browser(t);
  const world = G.createWorld('s6', { seed: 99 });
  G.chooseFamily(world, G.familyList(world)[0].id);
  const site = G.foundSites(world, 1)[0];
  assert.ok(G.foundPost(world, site.x, site.y).ok);
  const m = world.player.merchants[0], city = world.cities.byakudan;
  const pop = city.pop;
  world.day = world.markets[0].start - 1;
  world.portRoom = 1;
  Object.assign(m, { city: city.id, cargo: { spice: 47 } });
  city.pop = 4000;
  const app = { world, sfx: { click() {} }, modalClosed() {} };
  const dialog = openTrade(app, m.id);
  const modal = () => document.querySelector('.trade-modal');
  assert.doesNotMatch(modal().textContent, /⚠ 香辛料:/);
  const footer = () => modal().lastChild;
  assert.equal(footer().tag, 'footer');
  assert.match(modal().textContent, /ふつうの枠で15袋売れる見込み/);
  const input = modal().querySelector('input[aria-label="香辛料の数量"]');
  input.value = '-1';
  input.dispatchEvent(new Event('change'));
  assert.doesNotMatch(modal().textContent, /ふつうの枠で15袋売れる見込み/);
  assert.equal(footer().tag, 'footer');
  assert.ok(footer().find((e) => e.tag === 'button' && e.textContent === '取引を確定'));
  const css = readFileSync(new URL('../src/styles/main.css', import.meta.url), 'utf8');
  assert.match(css, /\.modal\.trade-modal \{ height: min\(720px, 100%\); \}/);
  assert.match(css, /\.modal\.trade-modal footer \{ flex-shrink: 0; \}/);
  dialog.close();
  city.pop = pop;
  openTrade(app, m.id);
  assert.match(modal().textContent, /⚠ 香辛料: .*都市に育ててから/);
});

test('フリープレイの早送りは大祭の町が熟した日に止まる', async (t) => {
  const f = browser(t, '#seed=77');
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  await import('../src/ui/app.js?free-ripe');
  const app = window.__toshoki;
  app.startScenario('free');
  const w = app.world;
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, site.x, site.y).ok);
  const c = w.cities.post1;
  const x = w.festivals[0];
  x.city = c.id;
  w.day = x.start + 1;
  w.player.silver = 50000;
  Object.assign(c, { glucose: 200, sweetHist: [1], ripeNoted: false });
  const loop = [...f.intervals.values()].find(({ ms }) => ms === 50).fn;
  app.skip();
  now += 250;
  loop();
  assert.equal(w.day, x.start + 2);
  assert.equal(app.state.speed, 0);
  assert.match(f.document.body.textContent, /町が熟した/);
  w.day = x.start + 1;
  Object.assign(c, { glucose: 200, sweetHist: [1], ripeNoted: false });
  const fast = f.document.body.find((e) => e.tag === 'button' && e.textContent === '▶▶▶');
  fast.dispatchEvent(new Event('click'));
  now += 250;
  loop();
  assert.equal(w.day, x.start + 2);
  assert.equal(app.state.speed, 0);
});

test('地図を開き直すと前のタイマーと見張りが片付く。結果を待つ間にタイトルへ戻れる', async (t) => {
  const f = browser(t, '#play=s2&v3');
  await import('../src/ui/app.js?cleanup');
  const app = window.__toshoki;
  const base = [...f.intervals.keys()].filter((key) => f.intervals.get(key).ms !== 50);
  assert.equal(base.length, 3);
  app.startScenario('s2', null);
  assert.ok(base.every((key) => !f.intervals.has(key)));
  assert.equal(f.intervals.size, 4);
  assert.equal(f.observers.size, 1);
  assert.equal(f.frames.size, 1);
  app.world.finished = { win: false, day: 1 };
  app.checkFinish();
  const result = [...f.timeouts.values()].find(({ ms }) => ms === 900);
  app.showTitle();
  result.fn();
  assert.equal(app.world, null);
  assert.equal(f.intervals.size, 1);
  assert.equal(f.observers.size, 0);
  assert.equal(f.frames.size, 0);
  assert.equal(app.state.modals, 0);
  app.startScenario('s2', null);
  app.world.finished = { win: false, day: 1 };
  app.checkFinish();
  const second = [...f.timeouts.values()].filter(({ ms }) => ms === 900).at(-1);
  app.startScenario('s3', null);
  second.fn();
  assert.equal(app.world.scenarioId, 's3');
  assert.equal(app.state.modals, 0);
});

test('開発用の技術と雇用の窓は閉じれば時間の止まりが解ける', async (t) => {
  const { document } = browser(t);
  for (const name of ['tech', 'hire']) {
    location.hash = '#play=s2&v3&open=' + name;
    await import(`../src/ui/app.js?modal=${name}`);
    const app = window.__toshoki;
    assert.equal(app.state.modals, 1);
    escape(document);
    assert.equal(app.state.modals, 0);
    app.showTitle();
  }
});

test('撮影用の相対パスで読める。読めないセーブはタイトルと知らせを出す', async (t) => {
  const { document } = browser(t);
  const text = G.serialize(G.createWorld('s2', { seed: 1, v3: true }));
  const path = 'tools/shots/out/fixtures/s2-mid.json';
  const attempts = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    attempts.push({ path: url.pathname, redirect: opts.redirect });
    if (url.pathname === '/' + path) return new Response(text);
    if (url.pathname === '/broken.json') return new Response('{');
    return new Response('なし', { status: 404 });
  });
  let n = 0;
  const open = async (value) => {
    location.hash = '#load=' + value;
    await import(`../src/ui/app.js?load=${n++}`);
    await new Promise(setImmediate);
    return window.__toshoki;
  };
  const app = await open(path);
  assert.equal(app.world.scenarioId, 's2');
  assert.deepEqual(attempts, [{ path: '/' + path, redirect: 'error' }]);
  app.showTitle();
  for (const [value, called] of [['https%3A%2F%2Fexample.invalid%2Fsave', false], ['%2Fsave.json', false], ['%ZZ', false], ['missing.json', true], ['broken.json', true]]) {
    const count = attempts.length;
    assert.equal((await open(value)).world, null);
    assert.equal(attempts.length, count + Number(called));
    assert.ok(document.querySelector('.title-screen'));
    assert.match(document.getElementById('toasts').lastChild.textContent, /セーブを読み込めなかった/);
  }
});

test('セーブを書けないときの知らせは最初の一度だけ', async (t) => {
  const { document } = browser(t, '#play=s2&v3');
  await import('../src/ui/app.js?storage');
  const app = window.__toshoki;
  localStorage.setItem = () => { throw new Error('容量不足'); };
  app.save();
  app.save();
  app.setSetting('sound', false);
  assert.equal(document.getElementById('toasts').children.length, 1);
  assert.match(document.getElementById('toasts').firstChild.textContent, /保存できなかった/);
});

test('BGMは何秒も遅れた音を一度に鳴らさない', (t) => {
  const { intervals } = browser(t);
  let clock = 0;
  const started = [];
  const param = { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} };
  window.AudioContext = class {
    get currentTime() { return clock; }
    createGain() { return { gain: param, connect() {} }; }
    createOscillator() { return { frequency: param, connect() {}, start: (when) => started.push(when), stop() {} }; }
  };
  setMusic(true);
  const { fn: schedule } = [...intervals.values()][0];
  schedule();
  assert.ok(started.length > 0);
  started.length = 0;
  clock = 30;
  schedule();
  clock += 0.2;
  schedule();
  setMusic(false);
  assert.ok(started.length >= 1 && started.length <= 3);
  assert.ok(started.every((when) => when >= clock));
});

test('達成済みのシナリオだけ家訓の画面を出し、家訓つきのランクを別に残す', async (t) => {
  const { document, timeouts } = browser(t, '#play=s2&v3');
  localStorage.setItem('toshoki.campaign.v1', JSON.stringify({ cleared: { s2: 'B' }, unlocked: ['shousai', 'hayamimi'] }));
  await import('../src/ui/app.js?heirloom-results');
  const app = window.__toshoki;
  app.startScenario('s3');
  assert.equal(app.world.scenarioId, 's3');
  assert.equal(document.querySelector('.modal'), undefined);
  const top = () => document.querySelector('.topbar');
  assert.doesNotMatch(top().textContent, /家訓/);
  app.startScenario('s2');
  assert.match(document.querySelector('.modal').textContent, /家訓を1つ選ぶ/);
  escape(document);
  app.startScenario('s2', 'kaitaku');
  top().find((e) => e.tag === 'button' && e.textContent === '家訓 開拓魂').click();
  assert.match(document.querySelector('.modal').textContent, /開拓魂（.*−50%.*×1.5.*家訓つきの結果は別に残る/);
  escape(document);
  app.world.finished = { win: true, rank: 'S', day: 12, score: 3000 };
  app.checkFinish();
  [...timeouts.values()].findLast(({ ms }) => ms === 900).fn();
  assert.match(document.querySelector('.modal').textContent, /家訓つき（記録は別）/);
  const campaign = JSON.parse(localStorage.getItem('toshoki.campaign.v1'));
  assert.equal(campaign.cleared.s2, 'B');
  assert.equal(campaign.withHeirloom.s2.kaitaku.rank, 'S');
  escape(document);
  app.startScenario('free');
  assert.match(document.querySelector('.modal').textContent, /開拓魂/);
  const early = document.querySelector('.modal').find((e) => e.classes.has('heirloom') && e.textContent.includes('早耳'));
  assert.equal(early.attrs['aria-disabled'], undefined);
  assert.match(early.textContent, /売値 \+12%/);
  early.click();
  assert.ok(document.querySelector('.modal').find((e) => e.classes.has('sel') && e.textContent.includes('早耳')));
});

test('フリープレイの達成画面からはタイトルに戻る', async (t) => {
  const { document } = browser(t, '#play=free&seed=77&open=result');
  await import('../src/ui/app.js?free-result');
  const panel = document.querySelector('.modal');
  assert.match(panel.textContent, /タイトルへ/);
  assert.doesNotMatch(panel.textContent, /次のシナリオへ/);
});

test('画面とセーブで120袋を既定にし、古い #trial を使っても始められる', async (t) => {
  const { document } = browser(t, '#trial=s6MarketCap&seed=77');
  await import('../src/ui/app.js?trial-rules');
  const app = window.__toshoki;
  app.startScenario('s6');
  const w = app.world;
  assert.equal(w.trials, undefined);
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, site.x, site.y).ok);
  const market = w.markets[1];
  w.day = market.start;
  market.sold = 95;
  w.cities.byakudan.pop = 4000;
  app.render();
  assert.match(document.querySelector('.goalhint').textContent, /上限120袋・残り25袋/);
  document.querySelector('.topbar').find((e) => e.tag === 'button' && e.textContent === '遊び方').click();
  assert.match(document.querySelector('.modal').textContent, /1回の市につき120袋/);
  assert.doesNotMatch(document.querySelector('.modal').textContent, /【試しの決まり】/);
  app.save();
  const save = localStorage.getItem('toshoki.save.v1');
  assert.deepEqual(G.deserialize(save).trials, app.world.trials);
});

test('第1市で目標と取引の残り45袋を見て売れる', async (t) => {
  const { document } = browser(t, '#seed=77');
  await import('../src/ui/app.js?first-cap');
  const app = window.__toshoki;
  app.startScenario('s6');
  const w = app.world;
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, site.x, site.y).ok);
  const first = w.markets[0], m = w.player.merchants[0];
  app.render();
  assert.doesNotMatch(document.body.textContent, /都市なら上限なし/);
  assert.match(document.body.textContent, /都市なら60袋まで/);
  w.day = first.start - 16;
  Object.assign(m, { city: 'koshou', transport: 'dhow', cargo: { spice: 48 } });
  app.openDepart(m.id, 'byakudan');
  assert.match(document.querySelector('.modal').textContent, /着く見込み \d+日目／市は \d+日目まで/);
  assert.match(document.querySelector('.modal').textContent, /市で売れる見込み15袋.*持ち越し33袋/);
  assert.match(document.querySelector('.modal').textContent, /町15／都市60・売った数0袋.*15個の平均売値 約[\d.]+銀/);
  escape(document);
  w.day = first.end - 1;
  app.openDepart(m.id, 'byakudan');
  assert.match(document.querySelector('.modal').textContent, /市は \d+日目まで.*間に合わない/);
  escape(document);
  w.day = first.start;
  first.sold = 15;
  w.cities.byakudan.pop = 4000;
  Object.assign(m, { city: 'byakudan', lastFrom: 'koshou', arriveDay: w.day, transport: 'dhow', cargo: { spice: 90 } });
  app.render();
  assert.match(document.querySelector('.goalhint').textContent, /上限60袋・残り45袋/);
  assert.match(document.querySelector('.goalhint').textContent, /町15／都市60・売った数15袋/);
  document.body.find((e) => e.tag === 'button' && e.textContent === '交易').click();
  const dialog = () => document.querySelector('.trade-modal');
  assert.match(dialog().textContent, /上限60袋・残り45袋/);
  dialog().find((e) => e.tag === 'button' && e.attrs.title === '全部売る').click();
  dialog().find((e) => e.tag === 'button' && e.textContent === '取引を確定').click();
  assert.equal(first.sold, 60);
  assert.equal(m.cargo.spice, 45);
});

test('祭都の定期便を見送りに切り替え、セーブして元に戻せる', async (t) => {
  const { document } = browser(t, '#seed=99');
  await import('../src/ui/app.js?fire-pass');
  const app = window.__toshoki;
  app.startScenario('s5');
  const w = app.world;
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, site.x, site.y).ok);
  const m = w.player.merchants[0];
  assert.ok(G.setOrder(w, m.id, { hold: true, stops: [
    { city: 'saito', sell: [{ good: 'honey', min: 0, fire: true }] }, { city: 'ine' },
  ] }).ok);
  app.render();
  assert.match(document.querySelector('.mcard').textContent, /一巡約\d+日.*会期中の寄港見込み/);
  const button = (label) => document.body.find((e) => e.tag === 'button' && e.textContent === label);
  const check = (checked) => {
    const section = document.querySelector('.modal').querySelector('.order-fire-rules');
    assert.match(section.textContent, /🔥火入れ.*大祭前は見送る/);
    const input = section.find((e) => e.tag === 'label' && e.textContent === '大祭前は見送る').firstChild;
    input.checked = checked;
    input.dispatchEvent(new Event('change'));
  };
  button('定期便').click();
  check(true);
  button('定期便を開始').click();
  assert.equal(G.deserialize(localStorage.getItem('toshoki.save.v1')).player.merchants[0].order.stops[0].firePass, true);
  assert.match(document.querySelector('.mcard').textContent, /大祭前は見送る/);
  escape(document);
  button('定期便').click();
  check(false);
  button('定期便を開始').click();
  assert.equal(m.order.stops[0].firePass, undefined);
});

test('s8で砂糖細工の配合を見て菓子工房を建て、安い造船術と大型帆船を買える', async (t) => {
  const { document } = browser(t, '#seed=77');
  await import('../src/ui/app.js?trade-and-craft');
  const app = window.__toshoki;
  app.startScenario('s8');
  const w = app.world;
  G.chooseFamily(w, G.familyList(w)[0].id);
  const site = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, site.x, site.y).ok);
  assert.equal(w.trials, undefined);
  w.day = 150;
  w.player.silver = 20000;
  const m = w.player.merchants[0], post = w.cities.post1;
  post.pop = 4000;
  assert.ok(G.expandMarket(w, post.id).ok);
  app.state.selCity = post.id;
  app.render();
  const modal = () => document.querySelector('.modal');
  const button = (label, root = document.body) => root.find((e) => e.tag === 'button' && e.textContent === label);
  const tech = (name) => modal().find((e) => e.classes.has('tech-row') && e.textContent.includes(name));
  button('技術').click();
  assert.match(tech('砂糖細工の技法').textContent, /白糖2\+蜂蜜1→砂糖細工1/);
  assert.match(tech('大型帆船の造船術').textContent, /1500銀/);
  button('買う', tech('大型帆船の造船術')).click();
  button('買う', tech('砂糖細工の技法')).click();
  button('閉じる', modal()).click();
  document.body.find((e) => e.tag === 'button' && /^菓子工房 \d+銀/.test(e.textContent)).click();
  assert.match(modal().textContent, /白糖2\+蜂蜜1→砂糖細工1/);
  button('決定', modal()).click();
  assert.equal(w.player.buildings[0].type, 'confectionery');
  assert.match(document.body.textContent, /砂糖細工.*不足.*白糖2個.*蜂蜜1個.*1回あたりの見込み/);
  assert.match(document.body.textContent, /1回あたりの見込み [+-][\d.]+銀／白糖1個あたり [+-][\d.]+銀/);
  const port = w.cities.seikai;
  port.pop = 4000;
  Object.assign(m, { city: port.id, transport: 'dhow' });
  m.order = { paused: true, stops: [], lastLoad: { day: 149, from: port.id, to: port.id, used: 40, cap: 90 } };
  app.render();
  button('乗り物を替える').click();
  assert.match(modal().textContent, /大型帆船.*維持費6\/日/);
  assert.match(modal().textContent, /149日目.*積載40\/90/);
  assert.match(modal().textContent, /維持費の差 \+3銀\/日.*資産1,100銀減/);
  assert.match(modal().textContent, /西海港から行ける町：南の港/);
  button('1750銀', modal()).click();
  assert.equal(m.transport, 'carrack');
});

test('heirloomTune の利点と代償を選ぶときにも商いのときにも出す', async (t) => {
  const { document } = browser(t, '#play=s3&v3&trial=heirloomTune');
  localStorage.setItem('toshoki.campaign.v1', JSON.stringify({ cleared: { s3: 'B' }, unlocked: ['kaitaku', 'shokunin'] }));
  await import('../src/ui/app.js?heirloom-tune');
  const app = window.__toshoki;
  app.startScenario('s3');
  assert.match(document.querySelector('.modal').textContent, /開拓魂.*−35%.*職人気質.*20人.*−10%/);
  escape(document);
  app.startScenario('s3', 'kaitaku');
  assert.match(postCostText(app.world), /開拓魂で35%引き/);
  app.startScenario('s3', 'shokunin');
  const w = app.world;
  assert.equal(sellHeirloomText(w, w.cities.toumitsu, 'cane'), '材料の売値 −10%（職人気質）');
  document.querySelector('.topbar').find((e) => e.textContent === '家訓 職人気質').click();
  assert.match(document.querySelector('.modal').textContent, /職人気質.*20人.*−10%/);
});

test('開拓魂の開設と格上げに元の費用と開拓魂の維持費を出す', async (t) => {
  const { document } = browser(t, '#play=s2&seed=1');
  localStorage.setItem('toshoki.campaign.v1', JSON.stringify({ cleared: { s2: 'B' }, unlocked: ['kaitaku'] }));
  await import('../src/ui/app.js?heirloom-cost');
  const app = window.__toshoki;
  app.startScenario('s2', 'kaitaku');
  const w = app.world;
  G.chooseFamily(w, G.familyList(w)[0].id);
  assert.equal(postCostText(w), '0銀');
  const first = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, first.x, first.y).ok);
  w.player.silver = 10000;
  const second = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, second.x, second.y).ok);
  const third = G.foundSites(w, 1)[0];
  assert.ok(G.foundPost(w, third.x, third.y).ok);
  const fourth = G.foundSites(w, 1)[0];
  const id = 'post3';
  w.player.merchants[0].city = id;
  app.state.selCity = id;
  app.render();
  assert.match(document.querySelector('.daily-cost').title, /交易所の維持費 2銀／日/);
  const opening = document.querySelector('.topbar').find((e) => e.tag === 'button' && e.textContent.includes('開設'));
  assert.ok(opening.textContent.includes(postCostText(w)));
  assert.match(postCostText(w), /開拓魂で半額・もとは/);
  opening.click();
  app.foundAt(fourth.x, fourth.y);
  assert.ok(document.querySelector('.modal').textContent.includes(postCostText(w)));
  assert.match(document.querySelector('.modal').textContent, /維持費が毎日2銀/);
  escape(document);
  const upgrade = document.body.find((e) => e.tag === 'button' && e.textContent.includes('に格上げ'));
  assert.ok(upgrade.textContent.includes(postCostText(w, id)));
  assert.match(postCostText(w, id), /開拓魂で半額・もとは/);
  upgrade.click();
  assert.ok(document.querySelector('.modal').textContent.includes(postCostText(w, id)));
  assert.match(document.querySelector('.modal').textContent, /格上げすると開拓魂の維持費がなくなる/);
});

test('s8 の決まりを技術の窓と手引きに出し、ロード後も使う', async (t) => {
  const { document } = browser(t, '#play=s8&seed=42&open=tech');
  await import('../src/ui/app.js?s8-rules');
  const app = window.__toshoki;
  const tech = document.querySelector('.modal').textContent;
  assert.match(tech, /大型帆船の造船術.*150日目から/);
  assert.match(tech, /自分で買う値の1\.2倍/);
  escape(document);
  document.body.find((e) => e.tag === 'button' && e.textContent === '遊び方').click();
  assert.match(document.querySelector('.modal').textContent, /200人を連れ出し.*1団目3000銀/);
  app.save();
  app.loadSave();
  assert.equal(G.settlerGroup(app.world), 200);
});

test('砂の海の候補と格上げの確かめに、届く集落と増えるものが出る', async (t) => {
  const { document } = browser(t, '#play=s4&seed=42');
  await import('../src/ui/app.js?s4-site-upgrade');
  const app = window.__toshoki;
  app.map.screenPos = () => [0, 0];
  app.startFound();
  const side = document.querySelector('.side-scroll');
  const site = side.querySelector('button');
  assert.match(site.textContent, /94,54/);
  assert.match(side.textContent, /市場にするとぶどうの泉にも届く/);
  assert.match(side.textContent, /どの格でもぶどうの泉には届かない/);
  site.click();
  const opening = document.querySelector('.modal');
  assert.match(opening.textContent, /市場にするとぶどうの泉にも届く/);
  opening.find((e) => e.tag === 'button' && e.textContent === '決定').click();
  const upgrade = side.find((e) => e.tag === 'button' && e.textContent.includes('に格上げ'));
  upgrade.click();
  const confirmation = document.querySelector('.modal').textContent;
  assert.match(confirmation, /900銀.*圏 2→4マス。空きマス 16→71/);
  assert.match(confirmation, /工房 増えない。需要施設 建てられる種類は増えない/);
  assert.match(confirmation, /翌日、圏に入る: ぶどうの泉（人口\+120）、隊商宿/);
});

test('家訓の売値と手数料は取引に、開拓魂の手数料と職人気質の利点は町にも出る', (t) => {
  const { document } = browser(t);
  const panel = document.createElement('div');
  for (const [heirloom, id, good, note] of [
    ['kaitaku', 'toumitsu', 'cane', '手数料×1.5（開拓魂）'],
    ['shokunin', 'toumitsu', 'cane', '材料の売値 −20%（職人気質）'],
    ['amamikyou', 'toumitsu', 'rawsugar', 'ラッシュ中の甘味の売値 +25%（甘味狂）'],
    ['hayamimi', 'toumitsu', 'cane', 'ふつうの売値 −3%（早耳）'],
  ]) {
    const world = G.createWorld('s3', { v3: true, heirloom });
    const city = world.cities[id];
    const m = world.player.merchants[0];
    m.city = id;
    m.cargo[good] = 2;
    city.rush = heirloom === 'amamikyou' ? 2 : 0;
    city.stock[good] = 10;
    const app = { world, state: { selCity: id, selMerchant: m.id, modals: 0 }, sfx: { click() {} }, modalClosed() {} };
    const effect = heirloom === 'kaitaku' ? outsideFeeText(world, city) : sellHeirloomText(world, city, good);
    assert.equal(effect, note);
    openTrade(app, m.id);
    assert.ok(document.querySelector('.modal').textContent.includes(note));
    escape(document);
    G.observe(world, id);
    renderSide(app, panel);
    if (heirloom === 'kaitaku') {
      assert.ok(panel.textContent.includes(note));
      city.founded = true;
      renderSide(app, panel);
      assert.ok(!panel.textContent.includes(note));
      city.rivalPost = '商会';
      assert.equal(outsideFeeText(world, city), note);
    }
    if (heirloom === 'shokunin') {
      assert.match(panel.textContent, /1日に1回多く動く/);
      assert.equal(sellHeirloomText(world, city, 'rawsugar'), '');
    }
    if (heirloom === 'amamikyou') {
      assert.equal(sellHeirloomText(world, city, 'wheat'), '');
      city.rush = 0;
      assert.equal(sellHeirloomText(world, city, good), '');
    }
  }
});

test('火付け役の量で取引画面に火入れの見込みが出る', (t) => {
  const { document } = browser(t);
  const w = G.createWorld('s5', { v3: true });
  const c = w.cities.saito;
  const m = w.player.merchants[0];
  m.city = c.id;
  c.glucose = 200;
  c.sweetHist = [1];
  c.stock.rawsugar = 20;
  c.stock.honey = 20;
  const qty = G.igniteNeed(c, 'honey', { talent: 'igniter' });
  m.cargo.honey = qty;
  const app = { world: w, state: { modals: 0 }, sfx: { click() {} }, modalClosed() {} };
  for (const talent of [null, 'igniter']) {
    m.talent = talent;
    openTrade(app, m.id);
    const input = document.querySelector('input[aria-label="蜂蜜の数量"]');
    input.value = String(-qty);
    input.dispatchEvent(new Event('change'));
    const body = document.body.textContent;
    if (talent) assert.match(body, /この売りで火が入る.*ラッシュは1〜8日目.*甘味の便の見込み：なし/);
    else assert.match(body, new RegExp(`蜂蜜 ${qty}/${G.igniteNeed(c, 'honey')}個`));
    escape(document);
  }
});

test('s4は町と取引と定期便に火入れを出さず、宮殿の条件は残す', (t) => {
  const { document } = browser(t);
  const world = G.createWorld('s4', { seed: 42 });
  G.chooseFamily(world, G.familyList(world)[0].id);
  const site = G.foundSites(world, 1)[0];
  assert.ok(G.foundPost(world, site.x, site.y).ok);
  const m = world.player.merchants[0];
  const c = world.cities[m.city];
  Object.assign(c, { glucose: 180, sweetHist: [1] });
  const app = { world, state: { modals: 0, selCity: c.id, selMerchant: m.id }, sfx: { click() {} }, modalClosed() {} };
  const panel = document.createElement('div');
  renderSide(app, panel);
  assert.match(panel.textContent, /110 活況/);
  assert.doesNotMatch(panel.textContent, /熟|火入れ|火を入れ|ラッシュ/);
  openTrade(app, m.id);
  assert.doesNotMatch(document.querySelector('.modal').textContent, /熟|火入れ|火を入れ/);
  escape(document);
  openDistrict(app, c.id);
  assert.match(document.querySelector('.district-palette').textContent, /宮殿/);
  escape(document);
  const stops = [{ city: c.id, sell: [{ good: 'rawsugar', fire: true }] }, { city: 'yado' }];
  assert.ok(G.setOrder(world, m.id, { stops, hold: true }).ok);
  orderDialog(app, m.id);
  const order = document.querySelector('.modal').textContent;
  assert.match(order, /売る/);
  assert.doesNotMatch(order, /火入れ/);
});

test('s3の区画には増やせないサトウキビ畑を出さず、熟した町と取引には甘味の便を出す', (t) => {
  const { document } = browser(t);
  const world = G.createWorld('s3', { seed: 42 });
  G.chooseFamily(world, G.familyList(world)[0].id);
  const site = G.foundSites(world, 1)[0];
  assert.ok(G.foundPost(world, site.x, site.y).ok);
  const m = world.player.merchants[0];
  const c = world.cities[m.city];
  const app = { world, state: { modals: 0, selCity: c.id, selMerchant: m.id }, sfx: { click() {} }, modalClosed() {} };
  openDistrict(app, c.id);
  const list = document.querySelector('.district-palette').textContent;
  assert.match(list, /麦畑/);
  assert.doesNotMatch(list, /サトウキビ畑/);
  escape(document);
  const dest = world.cities.suitou;
  Object.assign(dest, { glucose: 180, sweetHist: [1] });
  m.city = app.state.selCity = dest.id;
  const supply = G.addMerchant(world, { name: '蜂蜜便', city: 'toumitsu', transport: m.transport });
  supply.cargo.honey = 3;
  const stops = [{ city: supply.city }, { city: dest.id, sell: [{ good: 'honey' }] }];
  assert.ok(G.setOrder(world, supply.id, { stops }).ok);
  const arrival = `甘味の便の見込み：蜂蜜便（${G.remainingTravelDays(supply)}日目ごろ）`;
  const panel = document.createElement('div');
  renderSide(app, panel);
  assert.match(panel.textContent, /熟した.*今火を入れると、ラッシュは1〜8日目/);
  assert.ok(panel.textContent.includes(arrival));
  openTrade(app, m.id);
  const preview = document.querySelector('.modal').textContent;
  assert.ok(preview.includes(arrival));
  assert.match(preview, /蜂蜜便.*🔥火を入れて売る/);
});
