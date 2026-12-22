// 声译 · 本地诊断日志（内置异常上报）
//
// 记录关键运行事件与异常到 chrome.storage.local（键 vb_diag_log，环形最多 300 条），
// 供「设置 → 通用 → 导出诊断日志」一键导出分析（例如「显示正在朗读但没声音」）。
// 日志只保存在本机，不自动联网；不记录页面正文、密钥与 Notion Token。

export const DIAG_KEY = 'vb_diag_log';
export const DIAG_MAX = 300;
const MAX_MESSAGE = 260;
const MAX_DATA_CHARS = 700;

const LEVELS = new Set(['info', 'warn', 'error']);

/** 屏蔽常见密钥格式，防止诊断数据带出凭据（即使调用方误传了文本）。 */
export function maskDiagSecrets(text) {
  return String(text ?? '')
    .replace(/sk-[A-Za-z0-9_-]{12,}/g, 'sk-***')
    .replace(/ntn_[A-Za-z0-9_-]{16,}/g, 'ntn_***')
    .replace(/secret_[A-Za-z0-9_-]{16,}/g, 'secret_***')
    .replace(/ghp_[A-Za-z0-9]{20,}/g, 'ghp_***')
    .replace(/AKIA[0-9A-Z]{12,}/g, 'AKIA***')
    .replace(/LTAI[0-9A-Za-z]{12,}/g, 'LTAI***')
    .replace(/Bearer\s+[A-Za-z0-9._-]{10,}/gi, 'Bearer ***');
}

export function normalizeDiagEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const level = LEVELS.has(entry.level) ? entry.level : 'info';
  const source = String(entry.source || 'app').slice(0, 24);
  const event = maskDiagSecrets(String(entry.event || 'event')).slice(0, 48);
  const message = maskDiagSecrets(String(entry.message || '').replace(/\s+/g, ' ').trim()).slice(0, MAX_MESSAGE);
  const t = Number(entry.t) || Date.now();
  const out = { t, level, source, event };
  if (message) out.message = message;
  if (entry.data && typeof entry.data === 'object') {
    try {
      const text = JSON.stringify(entry.data, (key, value) => {
        if (typeof value === 'string') return maskDiagSecrets(value).slice(0, 240);
        return value;
      });
      if (text && text.length <= MAX_DATA_CHARS) out.data = JSON.parse(text);
      else if (text) out.data = { truncated: maskDiagSecrets(text.slice(0, MAX_DATA_CHARS)) };
    } catch (error) {
      // 无法序列化的附加信息直接丢弃，不影响日志本身
    }
  }
  return out;
}

/** 追加一条日志并维持环形上限（不修改入参数组）。 */
export function appendDiagEntry(list, entry, max = DIAG_MAX) {
  const base = Array.isArray(list) ? list.filter((item) => item && typeof item === 'object') : [];
  const normalized = normalizeDiagEntry(entry);
  if (!normalized) return base.slice(-max);
  const next = [...base, normalized];
  return next.length > max ? next.slice(next.length - max) : next;
}

export function summarizeDiag(entries) {
  const list = Array.isArray(entries) ? entries : [];
  let errors = 0;
  let warns = 0;
  let lastAt = 0;
  let lastError = null;
  list.forEach((entry) => {
    if (!entry || typeof entry !== 'object') return;
    if (entry.level === 'error') {
      errors += 1;
      if (!lastError || (Number(entry.t) || 0) >= (Number(lastError.t) || 0)) {
        lastError = { t: entry.t, source: entry.source, event: entry.event, message: entry.message || '' };
      }
    } else if (entry.level === 'warn') {
      warns += 1;
    }
    const t = Number(entry.t) || 0;
    if (t > lastAt) lastAt = t;
  });
  return { total: list.length, errors, warns, lastAt, lastError };
}

export function buildDiagReport({ entries = [], meta = {} } = {}) {
  const list = Array.isArray(entries) ? entries : [];
  let safeMeta = {};
  try {
    const text = JSON.stringify(meta);
    // 元数据留出更宽的上限（仍会屏蔽密钥格式）
    safeMeta = JSON.parse(maskDiagSecrets(text).slice(0, 40000));
  } catch (error) {
    safeMeta = {};
  }
  return {
    app: 'shengyi',
    generatedAt: new Date().toISOString(),
    summary: summarizeDiag(list),
    meta: safeMeta,
    entries: list
  };
}

// ---------------------------------------------------------------------------
// chrome.storage.local 读写（仅在扩展上下文可用）
// ---------------------------------------------------------------------------

let pendingEntries = [];
let flushTimer = null;
let writeChain = Promise.resolve();

async function flushDiagQueue() {
  flushTimer = null;
  const batch = pendingEntries;
  pendingEntries = [];
  if (!batch.length) return;
  writeChain = writeChain.then(async () => {
    try {
      const stored = await chrome.storage.local.get(DIAG_KEY);
      let list = stored && Array.isArray(stored[DIAG_KEY]) ? stored[DIAG_KEY] : [];
      batch.forEach((entry) => {
        list = appendDiagEntry(list, entry);
      });
      await chrome.storage.local.set({ [DIAG_KEY]: list });
    } catch (error) {
      // 诊断写入失败不影响主流程
    }
  }).catch(() => {});
  await writeChain;
}

/**
 * 在 Service Worker / 扩展页面 / Offscreen 内直接记录诊断。
 * 普通事件批量合并（约 200ms）；error 级立刻落盘，避免后台被回收时丢日志。
 */
export function recordDiag(entry) {
  const normalized = normalizeDiagEntry(entry);
  if (!normalized) return;
  pendingEntries.push(normalized);
  if (normalized.level === 'error') {
    if (flushTimer) clearTimeout(flushTimer);
    flushDiagQueue().catch(() => {});
    return;
  }
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushDiagQueue().catch(() => {});
  }, 200);
}

/** 从内容脚本等上下文经 Service Worker 上报（统一写入、避免并发覆盖）。 */
export function reportDiag(entry) {
  try {
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.id) return;
    const normalized = normalizeDiagEntry(entry);
    if (!normalized) return;
    const result = chrome.runtime.sendMessage({ type: 'VB_DIAG_LOG', entry: normalized });
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch (error) {
    // 扩展上下文已失效时忽略
  }
}

export async function loadDiagEntries() {
  try {
    const stored = await chrome.storage.local.get(DIAG_KEY);
    const list = stored && Array.isArray(stored[DIAG_KEY]) ? stored[DIAG_KEY] : [];
    return list.filter((entry) => entry && typeof entry === 'object');
  } catch (error) {
    return [];
  }
}

export async function clearDiagEntries() {
  try {
    pendingEntries = [];
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    await chrome.storage.local.remove(DIAG_KEY);
  } catch (error) {
    // 忽略
  }
}
