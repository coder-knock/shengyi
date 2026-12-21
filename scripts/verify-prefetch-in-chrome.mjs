#!/usr/bin/env node
/**
 * 真实 Chrome 里的预朗诵恢复验收。
 *
 * 场景：加载扩展 → 触发预朗诵 → 把语音桥地址指向一个「先离线后恢复」的假桥
 *        → 验证任务不判死、桥恢复后自动合成完。
 *
 * 用法：node scripts/verify-prefetch-in-chrome.mjs
 * 需要 CHROME_PATH 指向带 --no-sandbox 的 Chrome 包装脚本。
 *
 * 注意：Chrome 137+ 已移除 `--load-extension` 命令行开关，
 * 这里改用 CDP 的 `Extensions.loadUnpacked`（Chrome 132+ 提供）。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const CHROME = process.env.CHROME_PATH || '/tmp/shengyi-bin/chrome-nosandbox.sh';
const EXT_DIR = path.resolve('extension');
const PORT = 8799;
const CDP_PORT = 9333;

let bridgeMode = 'offline';
const synthCalls = [];

const bridge = http.createServer((req, res) => {
  if (bridgeMode === 'offline') {
    req.socket.destroy();
    return;
  }
  if (req.url.startsWith('/health')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: 'fake-bridge', mode: 'standalone' }));
    return;
  }
  if (req.method === 'POST' && req.url.startsWith('/synthesize')) {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      synthCalls.push(JSON.parse(body || '{}').text);
      res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
      res.end(Buffer.from([0xff, 0xf3, 0x64, 0xc4, 0x00, 0x00, 0x00]));
    });
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise((r) => bridge.listen(PORT, '127.0.0.1', r));

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shengyi-chrome-'));
const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${CDP_PORT}`,
  `--user-data-dir=${userDataDir}`,
  '--no-first-run',
  '--no-default-browser-check',
  'about:blank'
], { stdio: ['ignore', 'pipe', 'pipe'] });

let chromeErr = '';
chrome.stderr.on('data', (d) => { chromeErr += d.toString(); });

function cleanup() {
  try { chrome.kill('SIGKILL'); } catch (e) { /* ignore */ }
  try { bridge.close(); } catch (e) { /* ignore */ }
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
}
process.on('exit', cleanup);

// --- 极简 CDP 客户端 ------------------------------------------------------
async function cdpTargets() {
  const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
  return res.json();
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    ws.onopen = () => resolve({
      send(method, params = {}, sessionId) {
        const msgId = ++id;
        const payload = { id: msgId, method, params };
        if (sessionId) payload.sessionId = sessionId;
        ws.send(JSON.stringify(payload));
        return new Promise((res, rej) => pending.set(msgId, { res, rej }));
      },
      close() { ws.close(); }
    });
    ws.onerror = (e) => reject(new Error(`WS 错误: ${e.message || e}`));
    ws.onmessage = (evt) => {
      const msg = JSON.parse(evt.data);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(`${msg.error.message} (${JSON.stringify(msg.error.data || '')})`));
        else res(msg.result);
      }
    };
  });
}

// 等待 CDP 端口就绪
let ready = false;
for (let i = 0; i < 60; i += 1) {
  try {
    await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
    ready = true;
    break;
  } catch (e) {
    await new Promise((r) => setTimeout(r, 500));
  }
}
if (!ready) {
  console.error('Chrome 未能启动：\n', chromeErr.slice(-800));
  process.exit(1);
}

// 加载扩展：Chrome 137+ 移除了 --load-extension，改用 CDP 的 Extensions.loadUnpacked。
const version = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json();
const browser = await connect(version.webSocketDebuggerUrl);
let extensionId = '';
try {
  const loaded = await browser.send('Extensions.loadUnpacked', { path: EXT_DIR });
  extensionId = loaded && loaded.id ? loaded.id : '';
} catch (error) {
  console.error('加载扩展失败：', error.message);
  console.error('Chrome 输出片段：\n', chromeErr.slice(-800));
  process.exit(1);
}
console.log(`已通过 Extensions.loadUnpacked 加载扩展：${extensionId}`);

// 找到扩展的 Service Worker。
// 注意：系统里还有其它内置扩展（thunk.js / background.js 等），
// 必须按我们自己的路径 background/service-worker.js 精确匹配。
async function findServiceWorker() {
  for (let i = 0; i < 60; i += 1) {
    const targets = await cdpTargets();
    const sw = targets.find((t) => t.type === 'service_worker' && /\/background\/service-worker\.js(\?|$)/.test(t.url));
    if (sw) return sw;
    await new Promise((r) => setTimeout(r, 500));
  }
  const targets = await cdpTargets();
  throw new Error(
    '未找到扩展的 Service Worker。当前 targets：\n'
    + targets.map((t) => `  - ${t.type} | ${t.url}`).join('\n')
  );
}

const sw = await findServiceWorker();
console.log(`已加载扩展 Service Worker：${sw.url}`);

// 扩展页面上下文（sidepanel）里 chrome.runtime.sendMessage 才能收到 SW 的回复；
// Service Worker 全局作用域禁止 import()，所以从页面侧驱动。
// 打开 sidepanel 页面并连到它的 target。
async function openSidepanelTarget() {
  const url = `chrome-extension://${extensionId}/sidepanel/sidepanel.html`;
  const created = await (await fetch(
    `http://127.0.0.1:${CDP_PORT}/json/new?${encodeURIComponent(url)}`,
    { method: 'PUT' }
  )).json();
  for (let i = 0; i < 30; i += 1) {
    await new Promise((r) => setTimeout(r, 300));
    try {
      const conn = await connect(created.webSocketDebuggerUrl);
      await conn.send('Runtime.enable');
      const probe = await conn.send('Runtime.evaluate', {
        expression: 'typeof chrome !== "undefined" && !!chrome.runtime',
        returnByValue: true
      });
      if (probe.result.value) return { conn, target: created };
    } catch (e) {
      // 页面可能还没就绪，继续等
    }
  }
  throw new Error('无法连接扩展侧边栏页面');
}

const { conn: pageClient } = await openSidepanelTarget();
console.log('已连接扩展侧边栏页面上下文');

async function evalInWorker(expression) {
  const result = await pageClient.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true
  });
  if (result.exceptionDetails) {
    throw new Error(`求值失败：${result.exceptionDetails.text} ${JSON.stringify(result.exceptionDetails.exception?.description || '')}`);
  }
  return result.result.value;
}

async function prefetchState() {
  const res = await pageClient.send('Runtime.evaluate', {
    expression: `
      (async () => {
        const res = await chrome.runtime.sendMessage({ type: 'VB_PREFETCH_GET' });
        return res && res.state ? res.state : null;
      })()
    `,
    awaitPromise: true,
    returnByValue: true
  });
  if (res.exceptionDetails) {
    throw new Error(`求值失败：${res.exceptionDetails.text}`);
  }
  return res.result.value;
}

async function waitFor(predicate, { timeout = 40000, interval = 400, label = '条件' } = {}) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await prefetchState();
    if (last && predicate(last)) return last;
    await new Promise((r) => setTimeout(r, interval));
  }
  throw new Error(`等待${label}超时。最后状态：${JSON.stringify(last)}`);
}

try {
  console.log('\n──── 1) 语音桥离线：应进入 waiting，且不被判死 ────');
  bridgeMode = 'offline';
  const texts = ['第一段测试内容', '第二段测试内容', '第三段测试内容', '第四段测试内容'];
  await evalInWorker(`
    (async () => {
      await chrome.runtime.sendMessage({
        type: 'VB_PREFETCH_START',
        payload: {
          signature: 'chrome-e2e-1',
          voice: 'zh-CN-XiaoxiaoNeural',
          rate: 1,
          bridgeUrl: 'http://127.0.0.1:${PORT}',
          texts: ${JSON.stringify(texts)},
          source: 'manual'
        }
      });
      return true;
    })()
  `);
  const waiting = await waitFor((s) => s.status === 'waiting', { label: '进入 waiting' });
  console.log(`  状态=${waiting.status}  第 ${waiting.retryRound} 轮  错误="${waiting.error}"`);

  // 模拟侧边栏持续轮询（这是导致旧实现卡死的关键条件）
  console.log('  模拟侧边栏轮询 8 秒…');
  for (let i = 0; i < 20; i += 1) {
    await prefetchState();
    await new Promise((r) => setTimeout(r, 400));
  }
  const stillWaiting = await prefetchState();
  console.log(`  轮询后状态=${stillWaiting.status}  第 ${stillWaiting.retryRound} 轮`);
  if (stillWaiting.status !== 'waiting') {
    throw new Error(`轮询期间任务状态异常：${stillWaiting.status}`);
  }

  // 侧边栏关闭后 SW 会被挂起，只能靠 chrome.alarms 唤醒。
  // 这里完全不轮询，模拟真实使用中的静默期。
  console.log('  静默 35 秒（模拟侧边栏关闭、SW 被挂起）…');
  await new Promise((r) => setTimeout(r, 35000));
  const silent = await prefetchState();
  console.log(`  静默后状态=${silent.status}  第 ${silent.retryRound} 轮`);

  console.log('\n──── 2) 语音桥恢复：应自动继续并合成全部片段 ────');
  bridgeMode = 'healthy';
  const done = await waitFor((s) => s.status === 'done', { timeout: 90000, label: '任务完成' });
  console.log(`  状态=${done.status}  已缓存 ${done.done}/${done.total}`);
  if (done.done !== texts.length) {
    throw new Error(`应有 ${texts.length} 段，实际 ${done.done}`);
  }
  console.log(`  合成请求次数：${synthCalls.length}`);

  console.log('\n✅ 真实 Chrome 中的预朗诵恢复验收通过');
  cleanup();
  process.exit(0);
} catch (error) {
  console.error('\n❌ 验收失败：', error.message);
  console.error('Chrome 输出片段：\n', chromeErr.slice(-1500));
  cleanup();
  process.exit(1);
}
