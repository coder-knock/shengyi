// 声译 · 后台分段预朗诵（带自动重试与可用性保护）
// 由 Service Worker 执行，不依赖侧边栏或网页是否保持打开：
//   1. 把整篇朗读片段按小批次（2 并发）合成并写入 IndexedDB 语音缓存；
//   2. 单段请求失败会自动退避重试；整批持续失败时进入 waiting 状态并定时自动恢复，
//      避免网络短暂波动或微软朗读服务偶发抽风就显示「预存中断」；
//   3. 「毒丸片段」隔离：只要同批有其它片段合成成功，说明服务本身可用，
//      某个片段反复失败（或返回不可重试的参数错误）时只跳过它，不再拖垮整篇；
//   4. 任务状态与进度保存在 chrome.storage.session，SW 被回收后由 timeout / alarms / 消息续跑；
//   5. 支持手动停止、立即重试、紧急段落优先（urgent）。

import {
  makeAudioStorageKey, getCachedAudio, getCachedAudioKeys, putCachedAudio, pruneAudioCache
} from '../lib/audio-cache.js';
import { clampRate, toEdgeRate, bridgeAddressSpace } from '../lib/settings.js';

const JOB_KEY = 'vbPrefetchJob';
const ITEMS_KEY = 'vbPrefetchItems';
const BATCH_SIZE = 2;
const REQUEST_TIMEOUT_MS = 28000;
const ITEM_MAX_ATTEMPTS = 3;
const ITEM_RETRY_DELAYS_MS = [700, 1800];
const WAITING_DELAYS_MS = [3000, 8000, 18000, 35000, 55000];
/** 服务可用时，同一片段连续失败这么多批就判定为「毒丸片段」并跳过。 */
const ITEM_POISON_ROUNDS = 3;
const MAX_SKIP_NOTES = 5;
/** 最近这么久内成功过，就认为服务本身可用（用于「最后一段单独失败」时不做系统性退避）。 */
const SERVICE_HEALTHY_WINDOW_MS = 120000;
const KEEPALIVE_ALARM = 'vb-prefetch-keepalive';
const RETRY_ALARM = 'vb-prefetch-retry';

let activeJob = null;
let jobLoaded = false;
let activeToken = null;
let waitingTimer = null;
let waitingKeepAlive = null;
let waitingJobId = '';

/** 明确不可重试的错误：参数错误、鉴权失败、目标不存在、请求体过大。 */
export function isPermanentPrefetchError(error) {
  const status = Number(error && error.status) || 0;
  return [400, 401, 403, 404, 413, 422].includes(status);
}

/**
 * 判断错误是否值得重试：网络中断、超时、朗读服务无音频 / 限流 / 5xx 都重试；
 * 参数类错误（400/401/403/404/413/422）不重试。没有状态码时一律按可重试处理，
 * 由退避与「毒丸片段」隔离兜底，避免因为一次偶发异常就判定整篇失败。
 */
export function isRetryablePrefetchError(error) {
  if (!error) return true;
  return !isPermanentPrefetchError(error);
}

/**
 * 判断错误是否属于「服务整体不可用」：语音桥没启动、网络断、微软限流或拒绝。
 * 这类错误会让所有片段都失败，应当整批退避重试，而不是把片段逐个跳过。
 */
export function isSystemicPrefetchError(error) {
  const code = String((error && error.code) || '');
  if (['BRIDGE_OFFLINE', 'TTS_TIMEOUT', 'TTS_NETWORK', 'TTS_BLOCKED'].includes(code)) return true;
  const status = Number(error && error.status) || 0;
  if (status === 408 || status === 429) return true;
  const message = String((error && error.message) || error || '');
  return /Failed to fetch|NetworkError|Load failed|超时|timeout/i.test(message);
}

/** 单段内部的退避时间（毫秒），方便测试。 */
export function prefetchBackoffMs(attempt) {
  const index = Math.max(0, Math.min(ITEM_RETRY_DELAYS_MS.length - 1, (Number(attempt) || 1) - 1));
  return ITEM_RETRY_DELAYS_MS[index];
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function safeAlarmCreate(name, info) {
  try {
    if (chrome.alarms && typeof chrome.alarms.create === 'function') {
      const result = chrome.alarms.create(name, info);
      if (result && typeof result.catch === 'function') result.catch(() => {});
    }
  } catch (error) {
    // 某些环境不支持 alarms 时由 timeout 保底
  }
}

function safeAlarmClear(name) {
  try {
    if (chrome.alarms && typeof chrome.alarms.clear === 'function') {
      const result = chrome.alarms.clear(name);
      if (result && typeof result.catch === 'function') result.catch(() => {});
    }
  } catch (error) {
    // 忽略
  }
}

function ensureKeepAliveAlarm() {
  safeAlarmCreate(KEEPALIVE_ALARM, { periodInMinutes: 1 });
}

function clearKeepAliveAlarm() {
  safeAlarmClear(KEEPALIVE_ALARM);
}

function publicState(job) {
  if (!job) {
    return {
      status: 'idle', id: '', signature: '', voice: '', rate: 1,
      total: 0, done: 0, error: '', source: '', tabId: null,
      retryAt: 0, retryRound: 0, completedKeys: [], skippedKeys: [], skipNotes: [], updatedAt: 0
    };
  }
  return {
    status: job.status,
    id: job.id,
    signature: job.signature,
    voice: job.voice,
    rate: job.rate,
    total: job.total,
    done: job.done,
    error: job.error || '',
    source: job.source || 'auto',
    tabId: job.tabId ?? null,
    retryAt: Number(job.retryAt) || 0,
    retryRound: Number(job.retryRound) || 0,
    completedKeys: Array.isArray(job.completed) ? job.completed.slice() : [],
    skippedKeys: Array.isArray(job.skipped) ? job.skipped.slice() : [],
    skipNotes: Array.isArray(job.skipNotes) ? job.skipNotes.slice() : [],
    updatedAt: job.updatedAt || 0
  };
}

/** 已完成 / 已跳过片段的 Set 缓存：避免长文里 completed.includes 的 O(n²) 扫描。 */
const completedSets = new WeakMap();
const skippedSets = new WeakMap();

function setFor(cache, job, list) {
  let set = cache.get(job);
  if (!set || set.size !== list.length) {
    set = new Set(list);
    cache.set(job, set);
  }
  return set;
}

function completedSet(job) {
  return setFor(completedSets, job, job.completed);
}

function skippedSet(job) {
  return setFor(skippedSets, job, job.skipped);
}

function normalizeStoredJob(raw, storedItems = null) {
  if (!raw || typeof raw !== 'object' || !raw.id) return null;
  const source = storedItems && storedItems.id === raw.id && Array.isArray(storedItems.items)
    ? storedItems.items
    : (Array.isArray(raw.items) ? raw.items : null);
  if (!source) return null;
  const items = source
    .filter((item) => item && typeof item.key === 'string' && typeof item.text === 'string')
    .map((item) => ({ key: item.key, text: item.text, count: Math.max(1, Number(item.count) || 1) }));
  if (!items.length) return null;
  const total = items.reduce((sum, item) => sum + item.count, 0);
  const failCounts = {};
  if (raw.failCounts && typeof raw.failCounts === 'object') {
    Object.keys(raw.failCounts).forEach((key) => {
      const value = Number(raw.failCounts[key]) || 0;
      if (value > 0) failCounts[key] = value;
    });
  }
  return {
    id: String(raw.id),
    signature: String(raw.signature || ''),
    voice: String(raw.voice || ''),
    rate: clampRate(raw.rate),
    rateToken: String(raw.rateToken || toEdgeRate(raw.rate)),
    bridgeUrl: String(raw.bridgeUrl || 'http://127.0.0.1:8765').replace(/\/+$/, ''),
    total,
    done: Math.max(0, Math.min(total, Number(raw.done) || 0)),
    items,
    completed: Array.isArray(raw.completed) ? raw.completed.filter((key) => typeof key === 'string') : [],
    skipped: Array.isArray(raw.skipped) ? raw.skipped.filter((key) => typeof key === 'string') : [],
    skipNotes: Array.isArray(raw.skipNotes) ? raw.skipNotes.filter((note) => typeof note === 'string').slice(0, MAX_SKIP_NOTES) : [],
    failCounts,
    lastSuccessAt: Number(raw.lastSuccessAt) || 0,
    urgent: Array.isArray(raw.urgent) ? raw.urgent.filter((key) => typeof key === 'string') : [],
    cursor: Math.max(0, Math.min(items.length, Number(raw.cursor) || 0)),
    status: ['running', 'waiting', 'done', 'error', 'stopped'].includes(raw.status) ? raw.status : 'stopped',
    error: String(raw.error || ''),
    retryRound: Math.max(0, Number(raw.retryRound) || 0),
    retryAt: Math.max(0, Number(raw.retryAt) || 0),
    source: raw.source === 'manual' ? 'manual' : 'auto',
    tabId: typeof raw.tabId === 'number' ? raw.tabId : null,
    createdAt: Number(raw.createdAt) || Date.now(),
    updatedAt: Number(raw.updatedAt) || Date.now()
  };
}

/**
 * 保存任务：片段文本只在创建任务时写一次（ITEMS_KEY），之后每批只写轻量的进度字段，
 * 避免长文每批都把整份任务（数万字符）序列化进 chrome.storage.session。
 */
async function saveJob(job) {
  try {
    if (!job) {
      await chrome.storage.session.remove([JOB_KEY, ITEMS_KEY]);
      return;
    }
    const { items, itemsDirty, ...progress } = job;
    const payload = { [JOB_KEY]: progress };
    if (itemsDirty && Array.isArray(items)) {
      payload[ITEMS_KEY] = { id: job.id, items };
      job.itemsDirty = false;
    }
    await chrome.storage.session.set(payload);
  } catch (error) {
    console.warn('[声译] 保存预朗诵任务失败：', error);
  }
}

async function loadJob({ force = false } = {}) {
  if (jobLoaded && !force) return activeJob;
  jobLoaded = true;
  try {
    const stored = await chrome.storage.session.get([JOB_KEY, ITEMS_KEY]);
    activeJob = normalizeStoredJob(stored && stored[JOB_KEY], stored && stored[ITEMS_KEY]);
  } catch (error) {
    activeJob = null;
  }
  return activeJob;
}

function broadcast(job) {
  const state = publicState(job);
  chrome.runtime.sendMessage({ type: 'VB_PREFETCH_STATE', state }).catch(() => {});
  if (job && typeof job.tabId === 'number') {
    // 网页里的原文标注层监听 VB_PAGE_PREFETCH，侧边栏监听 VB_PREFETCH_STATE。
    chrome.tabs.sendMessage(job.tabId, { type: 'VB_PAGE_PREFETCH', state }).catch(() => {});
  }
}

function explainPrefetchError(error) {
  const code = error && error.code;
  const message = String((error && error.message) || error || '');
  if (code === 'BRIDGE_OFFLINE' || /Failed to fetch|NetworkError|Load failed/i.test(message)) {
    return '无法连接本地语音服务，请先确认语音桥仍在运行';
  }
  if (code === 'TTS_TIMEOUT' || /超时/.test(message)) return '语音合成超时，请检查网络后重试';
  if (code === 'TTS_NO_AUDIO') return '微软朗读服务暂时没有返回音频，稍后会自动重试';
  if (code === 'TTS_NETWORK') return '无法连接微软朗读服务，请检查网络';
  if (message && message.length <= 120) return message;
  return '语音合成失败，请稍后重试';
}

async function fetchBridgeAudio(job, text) {
  // 预朗诵属于「之后可能要用」的数据：用 AbortSignal.timeout 做声明式超时，
  // 并声明低优先级，避免和用户当前正在播放的那一段抢带宽。
  const options = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    priority: 'low',
    body: JSON.stringify({ text, voice: job.voice, rate: job.rateToken, pitch: '+0Hz' })
  };
  const addressSpace = bridgeAddressSpace(job.bridgeUrl);
  if (addressSpace) options.targetAddressSpace = addressSpace;

  let response;
  try {
    response = await fetch(`${job.bridgeUrl}/synthesize`, options);
  } catch (error) {
    if (error && error.name === 'TimeoutError') {
      const timeoutError = new Error('语音合成超时');
      timeoutError.code = 'TTS_TIMEOUT';
      throw timeoutError;
    }
    const networkError = new Error('Failed to fetch');
    networkError.code = 'BRIDGE_OFFLINE';
    throw networkError;
  }

  if (!response.ok) {
    let message = `语音合成失败（${response.status}）`;
    let code = 'TTS_FAILED';
    try {
      const data = await response.json();
      if (data && data.message) message = data.message;
      if (data && data.error) code = data.error;
    } catch (error) {
      // 保留默认提示
    }
    const serverError = new Error(message);
    serverError.code = code;
    serverError.status = response.status;
    throw serverError;
  }

  const blob = await response.blob();
  if (!blob || !blob.size) {
    const emptyError = new Error('语音服务返回了空音频');
    emptyError.code = 'TTS_NO_AUDIO';
    throw emptyError;
  }
  return blob;
}

/** 单段合成：缓存命中直接跳过；失败按退避自动重试，最多 ITEM_MAX_ATTEMPTS 次。 */
async function synthesizeItem(job, item, isActive) {
  let lastError = null;
  const done = completedSet(job);
  for (let attempt = 1; attempt <= ITEM_MAX_ATTEMPTS; attempt += 1) {
    if (!isActive()) return { ok: false, aborted: true };
    try {
      if (!done.has(item.key)) {
        const cached = await getCachedAudio(item.key).catch(() => null);
        if (!cached) {
          const blob = await fetchBridgeAudio(job, item.text);
          await putCachedAudio(item.key, blob, { text: item.text, voice: job.voice, rateToken: job.rateToken });
        }
      }
      return { ok: true };
    } catch (error) {
      lastError = error;
      if (!isRetryablePrefetchError(error) || attempt >= ITEM_MAX_ATTEMPTS) break;
      await delay(prefetchBackoffMs(attempt));
      if (!isActive()) return { ok: false, aborted: true };
    }
  }
  return { ok: false, error: lastError };
}

function hasPending(job) {
  if (!job) return false;
  const done = completedSet(job);
  const skipped = skippedSet(job);
  return job.items.some((item) => !done.has(item.key) && !skipped.has(item.key));
}

/** 把某个片段标记为「跳过」：不再参与后续批次，也不影响其它片段继续合成。 */
function skipItem(job, item, error) {
  const skipped = skippedSet(job);
  if (skipped.has(item.key)) return;
  job.skipped.push(item.key);
  skipped.add(item.key);
  job.urgent = job.urgent.filter((key) => key !== item.key);
  if (job.skipNotes.length < MAX_SKIP_NOTES) {
    const preview = String(item.text || '').replace(/\s+/g, ' ').trim().slice(0, 24);
    job.skipNotes.push(`${preview}${preview.length >= 24 ? '…' : ''}：${explainPrefetchError(error)}`);
  }
}

/**
 * 纯函数：根据一批合成结果决定后续动作（不依赖 chrome.*，便于单元测试）。
 * - 服务整体不可用（语音桥离线 / 网络 / 限流，或长时间没有任何片段成功）→ 返回 systemic，由调用方进入等待退避；
 * - 服务可用但个别片段失败 → 累计失败次数，达到 ITEM_POISON_ROUNDS 或遇到不可重试错误时跳过该片段，
 *   其余片段继续合成，不再因为一个「毒丸片段」中断整篇预朗诵。
 */
export function planBatchOutcome({
  failures = [],
  successCount = 0,
  lastSuccessAt = 0,
  now = Date.now(),
  failCounts = {}
} = {}) {
  const counts = { ...failCounts };
  const serviceHealthy = successCount > 0
    || (Number(lastSuccessAt) > 0 && now - Number(lastSuccessAt) < SERVICE_HEALTHY_WINDOW_MS);
  const itemLevel = failures.filter(({ error }) => !isSystemicPrefetchError(error));
  const systemic = failures.find(({ error }) => isSystemicPrefetchError(error)) || null;

  if (itemLevel.length && serviceHealthy) {
    const skip = [];
    itemLevel.forEach(({ item, error }) => {
      if (!item || typeof item.key !== 'string') return;
      if (isPermanentPrefetchError(error)) {
        skip.push({ item, error });
        return;
      }
      const count = (counts[item.key] || 0) + 1;
      counts[item.key] = count;
      if (count >= ITEM_POISON_ROUNDS) skip.push({ item, error });
    });
    return { systemic: null, skip, counts };
  }

  const failure = (systemic || failures[0] || {}).error || null;
  return { systemic: failure, skip: [], counts };
}

function pickBatch(job) {
  const done = completedSet(job);
  const skipped = skippedSet(job);
  const pendingByKey = new Map();
  job.items.forEach((item) => {
    if (!done.has(item.key) && !skipped.has(item.key)) pendingByKey.set(item.key, item);
  });
  if (!pendingByKey.size) return [];

  const batch = [];
  for (const key of job.urgent) {
    if (batch.length >= BATCH_SIZE) break;
    const item = pendingByKey.get(key);
    if (item && !batch.includes(item)) batch.push(item);
  }
  for (let i = job.cursor; i < job.items.length && batch.length < BATCH_SIZE; i += 1) {
    const item = job.items[i];
    if (!item || done.has(item.key) || skipped.has(item.key)) continue;
    if (!batch.includes(item)) batch.push(item);
  }
  return batch;
}

function clearWaitingTimer() {
  if (waitingTimer) clearTimeout(waitingTimer);
  waitingTimer = null;
  if (waitingKeepAlive) clearInterval(waitingKeepAlive);
  waitingKeepAlive = null;
  waitingJobId = '';
  safeAlarmClear(RETRY_ALARM);
}

function scheduleWaitingResume(job) {
  clearWaitingTimer();
  if (!job) return;
  const targetAt = Number(job.retryAt) || (Date.now() + WAITING_DELAYS_MS[0]);
  const wait = Math.max(1500, targetAt - Date.now());
  waitingJobId = job.id;
  safeAlarmCreate(RETRY_ALARM, { when: Math.max(Date.now() + 15000, targetAt) });
  // 短暂等待时保持 SW 存活，保证 timeout 准时触发；长时间等待由 alarms 兜底唤醒。
  waitingKeepAlive = setInterval(() => {
    try {
      chrome.runtime.getPlatformInfo().catch(() => {});
    } catch (error) {
      // 忽略
    }
  }, 20000);
  waitingTimer = setTimeout(() => {
    waitingTimer = null;
    resumeWaitingJob(job.id).catch(() => {});
  }, wait);
}

async function resumeWaitingJob(jobId) {
  const job = await loadJob();
  if (!job || job.id !== jobId || job.status !== 'waiting') return;
  if (job.retryAt && job.retryAt > Date.now() + 250) {
    scheduleWaitingResume(job);
    return;
  }
  clearWaitingTimer();
  job.status = 'running';
  job.error = '';
  job.retryAt = 0;
  job.updatedAt = Date.now();
  await saveJob(job);
  broadcast(job);
  kick(job);
}

async function runLoop(job, token) {
  // 每批合成可能持续数秒；定时调用扩展 API 让 Service Worker 在长任务期间保持存活。
  const keepAliveTimer = setInterval(() => {
    try {
      chrome.runtime.getPlatformInfo().catch(() => {});
    } catch (error) {
      // 忽略
    }
  }, 20000);
  const isActive = () => activeToken === token && activeJob === job;
  try {
    while (isActive() && job.status === 'running') {
      const batch = pickBatch(job);
      if (!batch.length) {
        // 全部片段要么已缓存、要么被判定为无法合成。
        settleFinishedJob(job);
        await saveJob(job);
        broadcast(job);
        pruneAudioCache().catch(() => {});
        clearKeepAliveAlarm();
        return;
      }

      const results = await Promise.all(batch.map((item) => synthesizeItem(job, item, isActive)));
      if (!isActive()) return;

      const done = completedSet(job);
      const failures = [];
      let successCount = 0;
      results.forEach((result, index) => {
        const item = batch[index];
        if (result.ok) {
          successCount += 1;
          if (!done.has(item.key)) {
            job.completed.push(item.key);
            done.add(item.key);
            job.done += item.count;
          }
          job.urgent = job.urgent.filter((key) => key !== item.key);
          if (job.failCounts[item.key]) delete job.failCounts[item.key];
        } else if (!result.aborted) {
          failures.push({ item, error: result.error || new Error('语音合成失败') });
        }
      });
      if (successCount > 0) job.lastSuccessAt = Date.now();
      while (job.cursor < job.items.length && (done.has(job.items[job.cursor].key) || skippedSet(job).has(job.items[job.cursor].key))) {
        job.cursor += 1;
      }

      // 区分「服务不可用」（整批都会失败）与「个别片段有问题」（只影响它自己）。
      const plan = planBatchOutcome({
        failures,
        successCount,
        lastSuccessAt: job.lastSuccessAt,
        failCounts: job.failCounts
      });
      job.failCounts = plan.counts;
      plan.skip.forEach(({ item, error }) => skipItem(job, item, error));

      if (plan.systemic) {
        // 语音桥离线 / 网络异常 / 服务限流：沿用等待 + 退避自动恢复。
        const failure = plan.systemic;
        job.error = explainPrefetchError(failure);
        if (isRetryablePrefetchError(failure)) {
          const round = (Number(job.retryRound) || 0) + 1;
          if (round <= WAITING_DELAYS_MS.length) {
            const delayMs = WAITING_DELAYS_MS[round - 1];
            job.status = 'waiting';
            job.retryRound = round;
            job.retryAt = Date.now() + delayMs;
            job.updatedAt = Date.now();
            await saveJob(job);
            broadcast(job);
            scheduleWaitingResume(job);
            return;
          }
          job.error = `连续自动重试 ${WAITING_DELAYS_MS.length} 次仍未成功：${job.error}`;
        }
        job.status = 'error';
        job.retryAt = 0;
        job.retryRound = 0;
        job.updatedAt = Date.now();
        await saveJob(job);
        broadcast(job);
        clearKeepAliveAlarm();
        return;
      }

      // 任意一批完全成功：重置自动恢复计数，继续保持 running。
      job.status = 'running';
      job.error = job.skipped.length ? `已跳过 ${job.skipped.length} 段无法合成的内容，其余已缓存` : '';
      job.retryAt = 0;
      job.retryRound = 0;
      job.updatedAt = Date.now();
      await saveJob(job);
      // 每次批量结束调用一次扩展 API，保持 Service Worker 在长任务期间存活。
      try {
        await chrome.runtime.getPlatformInfo();
      } catch (error) {
        // 忽略
      }
      broadcast(job);
    }
  } catch (error) {
    if (activeJob === job && activeToken === token) {
      job.status = 'error';
      job.error = explainPrefetchError(error);
      job.retryAt = 0;
      job.retryRound = 0;
      job.updatedAt = Date.now();
      await saveJob(job);
      broadcast(job);
      clearKeepAliveAlarm();
    }
  } finally {
    clearInterval(keepAliveTimer);
  }
}

function kick(job) {
  if (!job || job.status !== 'running') return;
  if (activeJob === job && activeToken) return;
  clearWaitingTimer();
  const token = {};
  activeToken = token;
  ensureKeepAliveAlarm();
  runLoop(job, token)
    .catch(() => {})
    .finally(() => {
      if (activeToken === token) activeToken = null;
    });
}

export async function handlePrefetchStart(payload) {
  const raw = payload && typeof payload === 'object' ? payload : {};
  const texts = Array.isArray(raw.texts) ? raw.texts.filter((text) => typeof text === 'string' && text.trim()) : [];
  if (!texts.length || !raw.signature || !raw.voice) {
    return { ok: false, state: publicState(await loadJob()) };
  }

  const existing = await loadJob();
  if (existing && existing.signature === raw.signature && (existing.status === 'running' || existing.status === 'waiting')) {
    if (typeof raw.tabId === 'number') existing.tabId = raw.tabId;
    const nextBridge = String(raw.bridgeUrl || '').trim().replace(/\/+$/, '');
    if (nextBridge && nextBridge !== existing.bridgeUrl) existing.bridgeUrl = nextBridge;
    if (existing.status === 'waiting') {
      // 同一内容的再次触发（例如用户点「立即重试」或新一次自动调度）：立即开始下一轮，不等待计时。
      clearWaitingTimer();
      existing.status = 'running';
      existing.error = '';
      existing.retryAt = 0;
      existing.retryRound = 0;
      existing.updatedAt = Date.now();
      await saveJob(existing);
      broadcast(existing);
      kick(existing);
    }
    return { ok: true, state: publicState(existing) };
  }

  // 新任务替换旧任务：旧循环在下一批前后检测 token 变化后自动退出。
  activeToken = null;
  clearWaitingTimer();
  clearKeepAliveAlarm();
  const previousJob = existing;
  activeJob = null;

  const voice = String(raw.voice);
  const rate = clampRate(raw.rate);
  const rateToken = toEdgeRate(rate);
  const bridgeUrl = String(raw.bridgeUrl || 'http://127.0.0.1:8765').replace(/\/+$/, '');
  const source = raw.source === 'manual' ? 'manual' : 'auto';
  const tabId = typeof raw.tabId === 'number' ? raw.tabId : null;

  const grouped = new Map();
  texts.forEach((text) => {
    const value = String(text).trim();
    if (!value) return;
    const key = makeAudioStorageKey(value, voice, rateToken);
    const found = grouped.get(key);
    if (found) found.count += 1;
    else grouped.set(key, { key, text: value, count: 1 });
  });
  const items = Array.from(grouped.values());
  if (!items.length) return { ok: false, state: publicState(previousJob) };

  let cachedKeys = new Set();
  try {
    const keys = await getCachedAudioKeys();
    cachedKeys = new Set(Array.isArray(keys) ? keys : []);
  } catch (error) {
    cachedKeys = new Set();
  }

  const completed = items.filter((item) => cachedKeys.has(item.key)).map((item) => item.key);
  const done = items.reduce((sum, item) => sum + (cachedKeys.has(item.key) ? item.count : 0), 0);
  const total = items.reduce((sum, item) => sum + item.count, 0);
  const pending = items.some((item) => !cachedKeys.has(item.key));
  const now = Date.now();

  const job = {
    id: `pf-${now}-${Math.random().toString(36).slice(2, 7)}`,
    signature: String(raw.signature),
    voice,
    rate,
    rateToken,
    bridgeUrl,
    total,
    done,
    items,
    itemsDirty: true,
    completed,
    skipped: [],
    skipNotes: [],
    failCounts: {},
    lastSuccessAt: 0,
    urgent: [],
    cursor: 0,
    status: pending ? 'running' : 'done',
    error: '',
    retryRound: 0,
    retryAt: 0,
    source,
    tabId,
    createdAt: now,
    updatedAt: now
  };
  activeJob = job;
  await saveJob(job);
  broadcast(job);
  if (pending) kick(job);
  return { ok: true, state: publicState(job) };
}

export async function handlePrefetchBoost(payload) {
  const raw = payload && typeof payload === 'object' ? payload : {};
  const job = await loadJob();
  if (!job) return { ok: false, state: publicState(null) };
  if (!raw.signature || job.signature !== raw.signature || job.status !== 'running') {
    return { ok: false, state: publicState(job) };
  }
  const keys = Array.isArray(raw.keys) ? raw.keys.filter((key) => typeof key === 'string') : [];
  if (!keys.length) return { ok: true, state: publicState(job) };

  job.urgent = keys.filter((key) => !job.completed.includes(key));
  job.updatedAt = Date.now();
  await saveJob(job);
  kick(job);
  return { ok: true, state: publicState(job) };
}

export async function handlePrefetchStop(payload) {
  const raw = payload && typeof payload === 'object' ? payload : {};
  const job = await loadJob();
  if (!job) return { ok: true, state: publicState(null) };
  const matches = raw.all === true
    || (raw.jobId && job.id === raw.jobId)
    || (raw.signature && job.signature === raw.signature)
    || (typeof raw.tabId === 'number' && job.tabId === raw.tabId)
    || (!raw.jobId && !raw.signature && typeof raw.tabId !== 'number' && !raw.all);
  if (!matches) return { ok: true, state: publicState(job) };

  if (job.status === 'running' || job.status === 'waiting') {
    activeToken = null;
    clearWaitingTimer();
    clearKeepAliveAlarm();
    job.status = 'stopped';
    job.error = '';
    job.retryAt = 0;
    job.retryRound = 0;
    job.updatedAt = Date.now();
    await saveJob(job);
    broadcast(job);
  }
  return { ok: true, state: publicState(job) };
}

export async function handlePrefetchGet() {
  const job = await loadJob();
  if (job && job.status === 'running' && !activeToken) kick(job);
  else if (job && job.status === 'waiting') scheduleWaitingResume(job);
  return { ok: true, state: publicState(job) };
}

/** 没有待合成片段时收尾：全部跳过且一条都没成功 → 记为错误，否则记为完成。 */
function settleFinishedJob(job) {
  if (job.done === 0 && job.skipped.length) {
    job.status = 'error';
    job.error = `所有片段都无法合成：${job.skipNotes[0] || '语音服务返回异常'}`;
  } else {
    job.status = 'done';
    job.error = job.skipped.length ? `已跳过 ${job.skipped.length} 段无法合成的内容，其余已缓存` : '';
  }
  job.retryAt = 0;
  job.retryRound = 0;
  job.updatedAt = Date.now();
}

/** Service Worker 启动 / 被事件唤醒时续跑未完成或等待重试的任务。 */
export async function resumePrefetch() {
  const job = await loadJob();
  if (!job) return;
  if (job.status === 'running') {
    if (!hasPending(job)) {
      settleFinishedJob(job);
      await saveJob(job);
      broadcast(job);
      clearKeepAliveAlarm();
      return;
    }
    kick(job);
    return;
  }
  if (job.status === 'waiting') {
    if (!hasPending(job)) {
      settleFinishedJob(job);
      await saveJob(job);
      broadcast(job);
      clearWaitingTimer();
      return;
    }
    if (!job.retryAt || job.retryAt <= Date.now() + 500) {
      await resumeWaitingJob(job.id);
    } else {
      scheduleWaitingResume(job);
    }
  }
}

/** chrome.alarms 唤醒入口：等待重试 / 保活 / 恢复被中断的任务。 */
export async function handlePrefetchAlarm(alarmName = '') {
  if (alarmName && ![KEEPALIVE_ALARM, RETRY_ALARM].includes(alarmName)) return;
  const job = await loadJob();
  if (!job) {
    clearKeepAliveAlarm();
    clearWaitingTimer();
    return;
  }
  if (job.status === 'waiting') {
    if (!job.retryAt || job.retryAt <= Date.now() + 500) await resumeWaitingJob(job.id);
    else if (!waitingTimer) scheduleWaitingResume(job);
    return;
  }
  if (job.status === 'running') {
    if (!activeToken) kick(job);
    return;
  }
  clearKeepAliveAlarm();
  clearWaitingTimer();
}
