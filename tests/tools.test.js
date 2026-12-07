import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as G from '../src/core/index.js';
import { once } from 'node:events';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { promisify } from 'node:util';

const run = promisify(execFile);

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

function post(port, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, method: 'POST', headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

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
  assert.equal((await post(port, large, { 'content-length': large.length })).status, 413);
  assert.equal((await post(port, large, { 'transfer-encoding': 'chunked' })).status, 413);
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
  await assert.rejects(cli('new', '--scenario', 'free', '--heirloom', '早耳', '--cleared', proof('s7')), { stdout: /フリープレイには早まる予告がない/ });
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
  c.glucose = 117;
  await writeFile(target, G.serialize(w));
  await assert.rejects(cli('trade', 'sell', 'honey', 'all', '--fire'), { stdout: /まだ熟していない/ });
  const after = G.deserialize(await readFile(target, 'utf8'));
  assert.equal(after.player.merchants[0].cargo.honey, need);
  assert.equal(after.player.silver, w.player.silver);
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
