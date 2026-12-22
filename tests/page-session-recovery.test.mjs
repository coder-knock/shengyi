// 原文朗读会话恢复：storage.session 被清空（扩展重载 / 浏览器重启）但页面朗读条仍在时，
// 从 storage.local 备份恢复读到的位置，不把「读到一半」误判成「会话已结束」。
import test from 'node:test';
import assert from 'node:assert/strict';

const KEY = 'vbPageSession';
const BACKUP_KEY = 'vbPageSessionBackup';

function makeArea(map) {
  return {
    async get(keys) {
      if (typeof keys === 'string') return map.has(keys) ? { [keys]: map.get(keys) } : {};
      if (Array.isArray(keys)) {
        const out = {};
        keys.forEach((key) => { if (map.has(key)) out[key] = map.get(key); });
        return out;
      }
      return Object.fromEntries(map);
    },
    async set(obj) {
      Object.entries(obj).forEach(([key, value]) => map.set(key, JSON.parse(JSON.stringify(value))));
    },
    async remove(keys) {
      (Array.isArray(keys) ? keys : [keys]).forEach((key) => map.delete(key));
    }
  };
}

function installChromeMock(options = {}) {
  const sessionMap = new Map(Object.entries(options.session || {}));
  const localMap = new Map(Object.entries(options.local || {}));
  const sentToTab = [];
  const sentRuntime = [];
  const state = {
    offscreenExists: Boolean(options.offscreenExists),
    offscreenState: options.offscreenState || null,
    ping: options.ping || (() => ({ ok: true, active: true })),
    tab: options.tab || { id: 7, url: 'https://example.com/paper', title: 'Paper' }
  };
  const storage = {
    session: makeArea(sessionMap),
    local: makeArea(localMap)
  };
  if (options.failSessionGetOnce) {
    let failed = false;
    const originalGet = storage.session.get;
    storage.session.get = async (keys) => {
      if (!failed) {
        failed = true;
        throw new Error('transient storage read failure');
      }
      return originalGet(keys);
    };
  }
  globalThis.chrome = {
    runtime: {
      getURL: (path) => `chrome-extension://test/${path}`,
      getContexts: async () => (state.offscreenExists ? [{ contextType: 'OFFSCREEN_DOCUMENT' }] : []),
      sendMessage: async (message) => {
        sentRuntime.push(message);
        if (message.type === 'VB_OFFSCREEN_QUERY') {
          return { ok: true, state: state.offscreenState || { active: false } };
        }
        return { ok: true };
      }
    },
    offscreen: {
      createDocument: async () => { state.offscreenExists = true; }
    },
    storage,
    tabs: {
      get: async (id) => {
        if (state.tab && state.tab.id === id) return state.tab;
        throw new Error('No tab with id');
      },
      sendMessage: async (tabId, message) => {
        sentToTab.push({ tabId, message });
        if (message.type === 'VB_PAGE_QUERY' && message.action === 'ping') return state.ping();
        return { ok: true };
      }
    }
  };
  return { sessionMap, localMap, sentToTab, sentRuntime, state };
}

function makeSession(overrides = {}) {
  const blocks = [
    { type: 'h2', text: 'Data Systems Architecture' },
    { type: 'p', text: 'Trade-offs shape every storage engine decision in a data system.' },
    { type: 'p', text: 'Row stores favor transactional updates while column stores favor scans.' },
    { type: 'p', text: 'The right answer depends on the workload you actually run.' },
    { type: 'p', text: 'Benchmarks should mirror that workload rather than synthetic peaks.' }
  ];
  return {
    id: 'pg-test',
    tabId: 7,
    windowId: 1,
    title: 'Trade-Offs in Data Systems Architecture',
    url: 'https://example.com/paper',
    site: 'example.com',
    source: 'page',
    lang: 'en',
    blocks,
    truncated: false,
    granularity: 'paragraph',
    voice: 'en-US-EmmaMultilingualNeural',
    rate: 1,
    bridgeUrl: 'http://127.0.0.1:8765',
    currentIndex: 2,
    playing: true,
    updatedAt: Date.now() - 60 * 1000,
    ...overrides
  };
}

function backupOf(session, savedAt = Date.now() - 30 * 1000) {
  return { [BACKUP_KEY]: { savedAt, session } };
}

let caseSeq = 0;
async function freshModule() {
  caseSeq += 1;
  return import(`../extension/background/page-session.js?recovery=${caseSeq}`);
}

test('恢复：读到一半的会话从备份恢复为暂停态，点暂停不会突然外放', async () => {
  const session = makeSession({ currentIndex: 2 });
  const env = installChromeMock({ local: backupOf(session) });
  const mod = await freshModule();
  const result = await mod.handlePageRequest(
    { type: 'VB_PAGE_REQUEST', action: 'player', op: 'toggle' },
    { tab: { id: 7 } }
  );
  assert.equal(result.ok, true);
  assert.equal(result.recovered, true);
  assert.equal(result.paused, true);

  // 播放器按备份进度重建为暂停（不是从头开始，也不自动播放）
  const load = env.sentRuntime.find((m) => m.type === 'VB_OFFSCREEN_LOAD');
  assert.ok(load, '应发送 VB_OFFSCREEN_LOAD 重建播放器');
  assert.equal(load.startIndex, 2);
  assert.equal(load.autoPlay, false);
  assert.equal(load.session.sessionId, 'pg-test');
  assert.ok(!env.sentRuntime.some((m) => m.type === 'VB_OFFSCREEN_CONTROL' && (m.op === 'toggle' || m.op === 'play')),
    '恢复后的暂停点击不应外放');

  // 页面朗读条收到真实状态：仍在原段落、已暂停
  const stateMsg = env.sentToTab.map((x) => x.message).find((m) => m.type === 'VB_PAGE_STATE');
  assert.ok(stateMsg, '应推送恢复后的状态给朗读条');
  assert.equal(stateMsg.state.active, true);
  assert.equal(stateMsg.state.sessionId, 'pg-test');
  assert.equal(stateMsg.state.playing, false);
  assert.equal(stateMsg.state.currentIndex, 2);
  assert.equal(env.sentToTab.some((x) => x.message.type === 'VB_PAGE_QUERY' && x.message.action === 'ping'), true);

  // session 存储重新写回，备份仍在
  assert.equal(env.sessionMap.get(KEY).id, 'pg-test');
  assert.equal(env.sessionMap.get(KEY).currentIndex, 2);
  assert.ok(env.localMap.get(BACKUP_KEY));
});

test('恢复后点播放：从恢复的原位置继续，而不是回到第一段', async () => {
  const session = makeSession({ currentIndex: 3 });
  const env = installChromeMock({ local: backupOf(session) });
  const mod = await freshModule();
  const first = await mod.handlePageRequest(
    { type: 'VB_PAGE_REQUEST', action: 'player', op: 'toggle' },
    { tab: { id: 7 } }
  );
  assert.equal(first.paused, true);
  const second = await mod.handlePageRequest(
    { type: 'VB_PAGE_REQUEST', action: 'player', op: 'play' },
    { tab: { id: 7 } }
  );
  assert.equal(second.ok, true);
  assert.equal(second.paused, undefined);
  const control = env.sentRuntime.find((m) => m.type === 'VB_OFFSCREEN_CONTROL' && m.op === 'play');
  assert.ok(control, '恢复后再点播放应下发 play');
  // 不应再次发送从头部加载：只重建过一次，且 startIndex 保持 3
  const loads = env.sentRuntime.filter((m) => m.type === 'VB_OFFSCREEN_LOAD');
  assert.equal(loads.length, 1);
  assert.equal(loads[0].startIndex, 3);
});

test('恢复：播放器仍在真实播放时以 Offscreen 快照为准，点暂停正常下发', async () => {
  const session = makeSession({ currentIndex: 2 });
  const live = {
    active: true,
    sessionId: 'pg-test',
    tabId: 7,
    playing: true,
    loading: false,
    finished: false,
    hasStarted: true,
    currentIndex: 4,
    total: 10,
    chunk: { text: 'chunk', blockIndex: 4, sentenceIndex: null },
    voice: session.voice,
    rate: session.rate,
    granularity: 'paragraph',
    time: 1.2,
    duration: 6,
    error: ''
  };
  const env = installChromeMock({ local: backupOf(session), offscreenExists: true, offscreenState: live });
  const mod = await freshModule();
  const result = await mod.handlePageRequest(
    { type: 'VB_PAGE_REQUEST', action: 'player', op: 'toggle' },
    { tab: { id: 7 } }
  );
  assert.equal(result.ok, true);
  assert.equal(result.paused, undefined, '真实仍在播放时按正常切换处理');
  assert.ok(env.sentRuntime.some((m) => m.type === 'VB_OFFSCREEN_CONTROL' && m.op === 'toggle'));
  assert.ok(!env.sentRuntime.some((m) => m.type === 'VB_OFFSCREEN_LOAD'), '播放器仍在时不重建');
  assert.equal(env.sessionMap.get(KEY).currentIndex, 4, '进度对齐 Offscreen 的真实位置');
});

test('恢复失败：备份过期 / 标签页不匹配 / 朗读条不在了 → NO_SESSION 且清理备份', async () => {
  {
    const env = installChromeMock({ local: backupOf(makeSession(), Date.now() - 25 * 60 * 60 * 1000) });
    const mod = await freshModule();
    const result = await mod.handlePageRequest({ type: 'VB_PAGE_REQUEST', action: 'player', op: 'pause' }, { tab: { id: 7 } });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'NO_SESSION');
    assert.equal(env.localMap.has(BACKUP_KEY), false);
  }
  {
    const env = installChromeMock({
      local: backupOf(makeSession({ tabId: 9 })),
      tab: { id: 7, url: 'https://example.com/paper' }
    });
    const mod = await freshModule();
    const result = await mod.handlePageRequest({ type: 'VB_PAGE_REQUEST', action: 'player', op: 'pause' }, { tab: { id: 7 } });
    assert.equal(result.code, 'NO_SESSION');
    assert.equal(env.localMap.has(BACKUP_KEY), false);
  }
  {
    const env = installChromeMock({
      local: backupOf(makeSession()),
      ping: () => ({ ok: true, active: false })
    });
    const mod = await freshModule();
    const result = await mod.handlePageRequest({ type: 'VB_PAGE_REQUEST', action: 'player', op: 'pause' }, { tab: { id: 7 } });
    assert.equal(result.code, 'NO_SESSION');
    assert.equal(env.localMap.has(BACKUP_KEY), false);
  }
  {
    // 标签页跳到别的路径：不恢复
    const env = installChromeMock({
      local: backupOf(makeSession()),
      tab: { id: 7, url: 'https://example.com/other-article' }
    });
    const mod = await freshModule();
    const result = await mod.handlePageRequest({ type: 'VB_PAGE_REQUEST', action: 'player', op: 'pause' }, { tab: { id: 7 } });
    assert.equal(result.code, 'NO_SESSION');
    assert.equal(env.localMap.has(BACKUP_KEY), false);
  }
});

test('storage.session 读取暂时失败时不缓存 null，下一次仍能读到仍在进行的会话', async () => {
  const session = makeSession();
  const env = installChromeMock({
    session: { [KEY]: session },
    failSessionGetOnce: true
  });
  const mod = await freshModule();
  const first = await mod.getPageSession();
  assert.equal(first, null, '读取异常时本次返回 null');
  const second = await mod.getPageSession();
  assert.ok(second, '不应把暂时失败缓存成永久无会话');
  assert.equal(second.id, 'pg-test');
  assert.equal(env.sessionMap.has(KEY), true);
});

test('明确停止时（内存无会话）也清理本地备份', async () => {
  const env = installChromeMock({ local: backupOf(makeSession()) });
  const mod = await freshModule();
  await mod.getPageSession(); // 缓存「当前无会话」
  await mod.stopPageSession({ teardown: false });
  assert.equal(env.localMap.has(BACKUP_KEY), false);
});

test('浏览器启动清理：朗读条已不在时丢弃残留备份，不恢复也不外放', async () => {
  const env = installChromeMock({
    local: backupOf(makeSession()),
    ping: () => ({ ok: true, active: false })
  });
  const mod = await freshModule();
  await mod.prunePageSessionBackup();
  assert.equal(env.localMap.has(BACKUP_KEY), false);
  assert.ok(!env.sentRuntime.some((m) => m.type === 'VB_OFFSCREEN_LOAD'));
});
