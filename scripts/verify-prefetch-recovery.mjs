#!/usr/bin/env node
/**
 * 预朗诵重试与恢复的端到端验收。
 *
 * 用一个可切换状态的假语音桥来驱动扩展后台的真实状态机：
 *   1. 桥「离线」  → 任务应进入 waiting 并持续退避，而不是被判死；
 *   2. 桥「恢复」  → 任务应自动继续，把剩余片段全部合成；
 *   3. 桥返回坏片段 → 该片段暂时挂起，桥恢复后应被复活并重试成功。
 *
 * 用法：node scripts/verify-prefetch-recovery.mjs
 */
import assert from 'node:assert/strict';
const http = await import(process.argv.includes('--memory') ? '../tests/memory-http.mjs' : 'node:http');
import { installFakeIndexedDB } from './fake-indexeddb.mjs';

installFakeIndexedDB();

const PORT = 8799;
let mode = 'offline';        // offline | healthy | poison
const synthCalls = [];
const voiceCalls = [];

// --- 假语音桥 -------------------------------------------------------------
const server = http.createServer((req, res) => {
  if (mode === 'offline') {
    // 模拟桥完全没启动：任何请求都直接断开连接
    req.socket.destroy();
    return;
  }
  if (req.url.startsWith('/health')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: 'fake-bridge' }));
    return;
  }
  if (req.url.startsWith('/voices')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, count: 1, source: 'live', voices: [{ shortName: 'zh-CN-XiaoxiaoNeural' }] }));
    return;
  }
  if (req.method === 'POST' && req.url.startsWith('/synthesize')) {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const payload = JSON.parse(body || '{}');
      synthCalls.push(payload.text);
      if (mode === 'poison' && String(payload.text).includes('坏')) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'TTS_NO_AUDIO', message: '微软朗读服务暂时没有返回音频' }));
        return;
      }
      // 返回合法 MP3 帧头
      res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
      res.end(Buffer.from([0xff, 0xf3, 0x64, 0xc4, 0x00, 0x00]));
    });
    return;
  }
  res.writeHead(404);
  res.end();
});

await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

// --- 扩展后台状态机（真实模块，仅注入 chrome 垫片） ----------------------
globalThis.chrome = {
  runtime: {
    getPlatformInfo: async () => ({ os: 'mac' }),
    sendMessage: async () => {},
    getURL: (p) => `chrome-extension://fake/${p}`
  },
  storage: {
    session: {
      _data: {},
      async get(keys) {
        const out = {};
        for (const k of [].concat(keys)) {
          if (k in this._data) out[k] = this._data[k];
        }
        return out;
      },
      async set(patch) { Object.assign(this._data, patch); },
      async remove(keys) { [].concat(keys).forEach((k) => delete this._data[k]); }
    }
  },
  alarms: {
    _alarms: {},
    create(name, info) { this._alarms[name] = info; },
    async clear(name) { delete this._alarms[name]; },
    onAlarm: { addListener() {} }
  },
  tabs: { sendMessage: async () => {} }
};

const prefetch = await import('../extension/background/prefetch.js');

const BRIDGE = `http://127.0.0.1:${PORT}`;
const texts = ['第一段内容', '第二段内容', '第三段内容', '第四段内容'];

function state() {
  return prefetch.handlePrefetchGet().then((r) => r.state);
}

async function waitFor(predicate, { timeout = 20000, interval = 200, label = '条件' } = {}) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await state();
    if (predicate(last)) return last;
    await new Promise((r) => setTimeout(r, interval));
  }
  throw new Error(`等待${label}超时。最后状态：${JSON.stringify(last)}`);
}

console.log('──── 1) 语音桥离线：应进入 waiting 退避，而不是被判死 ────');
mode = 'offline';
await prefetch.handlePrefetchStart({
  signature: 'sig-1', voice: 'zh-CN-XiaoxiaoNeural', rate: 1, bridgeUrl: BRIDGE, texts, source: 'manual'
});
const waiting = await waitFor((s) => s.status === 'waiting', { label: '进入 waiting' });
console.log(`  状态=${waiting.status}  第 ${waiting.retryRound} 轮  错误="${waiting.error}"`);
assert.equal(waiting.status, 'waiting', '桥离线时应进入 waiting');
assert.ok(waiting.retryRound >= 1, '应记录重试轮次');
assert.ok(waiting.error.includes('语音桥'), `错误提示应说明是语音桥问题，实际："${waiting.error}"`);

// 连续几轮等待后仍然活着
await new Promise((r) => setTimeout(r, 5000));
const stillWaiting = await state();
console.log(`  5 秒后状态=${stillWaiting.status}  第 ${stillWaiting.retryRound} 轮`);
assert.equal(stillWaiting.status, 'waiting', '退避过程中任务不应被判死');
assert.ok(stillWaiting.retryRound >= waiting.retryRound, '轮次应单调递增');

console.log('\n──── 2) 语音桥恢复：应自动继续并合成全部片段 ────');
mode = 'healthy';
const done = await waitFor((s) => s.status === 'done' || s.status === 'error', { timeout: 40000, label: '任务收尾' });
console.log(`  状态=${done.status}  已缓存 ${done.done}/${done.total}  错误="${done.error}"`);
assert.equal(done.status, 'done', `桥恢复后应自动完成，实际状态 ${done.status}：${done.error}`);
assert.equal(done.done, texts.length, '全部片段都应合成成功');
assert.ok(synthCalls.length >= texts.length, `应至少合成 ${texts.length} 次，实际 ${synthCalls.length}`);

console.log('\n──── 3) 坏片段暂时挂起，桥恢复后应被复活重试 ────');
synthCalls.length = 0;
mode = 'poison';
await prefetch.handlePrefetchStart({
  signature: 'sig-2', voice: 'zh-CN-XiaoxiaoNeural', rate: 1, bridgeUrl: BRIDGE,
  texts: ['好片段一', '坏片段内容', '好片段二'], source: 'manual'
});
const poisonDone = await waitFor((s) => s.status === 'waiting' && s.skippedKeys.length > 0,
  { timeout: 40000, label: '坏片段暂时挂起' });
console.log(`  状态=${poisonDone.status}  已缓存 ${poisonDone.done}/${poisonDone.total}  跳过=${poisonDone.skippedKeys.length}`);
assert.ok(synthCalls.includes('坏片段内容'), '必须实际触发坏片段请求');
assert.equal(poisonDone.skippedKeys.length, 1);
assert.ok(poisonDone.done >= 2, '正常片段应全部合成');

// 桥恢复正常后，被挂起的坏片段应被复活并重试
mode = 'healthy';
synthCalls.length = 0;
const revived = await waitFor(
  (s) => s.status === 'done' && s.done === 3,
  { timeout: 40000, label: '坏片段复活并合成' }
);
console.log(`  状态=${revived.status}  已缓存 ${revived.done}/${revived.total}`);
assert.deepEqual(synthCalls, ['坏片段内容'], '只补失败片段');
assert.equal(revived.done, 3, '服务恢复后，之前被挂起的坏片段应被复活并合成');

console.log('\n✅ 预朗诵重试与恢复验收全部通过');
server.close();
process.exit(0);
