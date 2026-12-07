import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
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
