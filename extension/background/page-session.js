// 声译 · 原文朗读会话（Service Worker 侧）
// 负责：在原始网页上启动朗读、抽取正文、维护朗读队列与设置、协调 Offscreen 播放器与后台预朗诵，
// 并把播放状态转发给网页中的标注层（content/page-reader.js）。

import {
  buildReadingChunks, normalizeBlocks, detectLang, blocksToText, shortHash, clip
} from '../lib/text.js';
import {
  loadSettings, saveSettings, normalizeSettings, applyManualSpeechChoice, clampRate, toEdgeRate, VOICE_CATALOG_KEY
} from '../lib/settings.js';
import {
  CURATED_VOICES, mergeCatalog, optionLabel, DEFAULT_VOICE_ZH, DEFAULT_VOICE_EN
} from '../lib/voices.js';
import { makeAudioStorageKey } from '../lib/audio-cache.js';
import {
  handlePrefetchStart, handlePrefetchStop, handlePrefetchBoost
} from './prefetch.js';
import { recordDiag } from '../lib/diag.js';

const PAGE_SESSION_KEY = 'vbPageSession';
const PAGE_SESSION_BACKUP_KEY = 'vbPageSessionBackup';
const PAGE_SESSION_BACKUP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const OFFSCREEN_PATH = 'offscreen/offscreen.html';
const MAX_PAGE_BLOCKS = 320;
const MAX_PAGE_CHARS = 30000;
const PREGEN_AHEAD = 4;

let pageSession = undefined; // undefined = 尚未从 storage.session 读取
let lastPlayerState = null;
let creatingOffscreen = null;

const VOICE_FOR_SPEECH = {
  ja: 'ja-JP-NanamiNeural',
  ko: 'ko-KR-SunHiNeural',
  fr: 'fr-FR-YvetteNeural',
  de: 'de-DE-TanjaNeural',
  es: 'es-ES-ElviraNeural'
};

export function isRestrictedUrl(url) {
  const value = String(url || '');
  if (!value) return true;
  if (/^(chrome|edge|about|chrome-extension|moz-extension|devtools|view-source|data|javascript):/i.test(value)) return true;
  if (/chromewebstore\.google\.com|chrome\.google\.com\/webstore/i.test(value)) return true;
  return false;
}

function hostnameOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch (error) {
    return '';
  }
}

function capBlocks(blocks) {
  let total = 0;
  let truncated = false;
  const list = [];
  for (const block of blocks) {
    if (list.length >= MAX_PAGE_BLOCKS || total + block.text.length > MAX_PAGE_CHARS) {
      truncated = true;
      break;
    }
    total += block.text.length;
    list.push(block);
  }
  return { blocks: list, truncated };
}

function clampIndex(value, total) {
  const number = Number(value);
  if (!Number.isFinite(number) || total <= 0) return 0;
  return Math.max(0, Math.min(total - 1, Math.floor(number)));
}

function chooseVoiceForLang(lang, settings) {
  if (!settings.autoVoice) {
    if (lang === 'zh') return settings.voice || settings.voiceZh || DEFAULT_VOICE_ZH;
    return settings.voice || settings.voiceEn || DEFAULT_VOICE_EN;
  }
  const configured = settings.languageVoices && settings.languageVoices[lang];
  if (configured) return configured;
  if (lang === 'zh') return settings.voiceZh || DEFAULT_VOICE_ZH;
  if (lang === 'en') return settings.voiceEn || DEFAULT_VOICE_EN;
  const mapped = VOICE_FOR_SPEECH[lang];
  return mapped || settings.voiceEn || DEFAULT_VOICE_EN;
}

function chooseRateForLang(lang, settings) {
  if (settings.autoRateByLanguage && settings.languageRates && settings.languageRates[lang] !== undefined) {
    return clampRate(settings.languageRates[lang]);
  }
  return clampRate(settings.rate);
}

/**
 * 根据最新设置推导「原文朗读会话」应使用的音色与语速（纯函数，便于单测）。
 * - 「切换语言时自动应用」（autoVoice / autoRateByLanguage）开启时，按当前会话语种取分语言配置；
 * - 关闭时保留会话当前值，不打断用户手动在朗读条上做的调整。
 */
export function sessionSpeechForSettings(session, settings) {
  if (!session || !settings) return { voice: session ? session.voice : '', rate: session ? session.rate : 1 };
  const nextVoice = settings.autoVoice !== false ? chooseVoiceForLang(session.lang, settings) : session.voice;
  const languageRate = settings.languageRates ? settings.languageRates[session.lang] : undefined;
  const nextRate = settings.autoRateByLanguage !== false && languageRate !== undefined
    ? clampRate(languageRate)
    : session.rate;
  return { voice: nextVoice || session.voice, rate: nextRate };
}

/**
 * 把本地设置变化应用到正在进行的原文朗读会话。
 *
 * 背景：原文朗读的会话在启动时快照了音色与语速；用户在设置里改了分语言语速 / 音色后，
 * 正在播的会话仍是旧值（朗读条显示的还是旧语速）。监听 chrome.storage.local 的 vb_settings
 * 变化，按会话语言重新计算并下发给 Offscreen，使新配置立即生效。
 */
async function applySettingsToActiveSession(rawSettings) {
  const session = await getSession();
  if (!session) return;
  const settings = normalizeSettings(rawSettings);
  const next = sessionSpeechForSettings(session, settings);
  const voiceChanged = Boolean(next.voice) && next.voice !== session.voice;
  const rateChanged = Math.abs(next.rate - session.rate) > 1e-9;
  if (!voiceChanged && !rateChanged) return;
  session.voice = next.voice;
  session.rate = next.rate;
  session.updatedAt = Date.now();
  await saveSession();
  if (lastPlayerState) lastPlayerState = { ...lastPlayerState, voice: session.voice, rate: session.rate };
  if (await hasOffscreenDocument()) {
    if (rateChanged) {
      await sendOffscreen({ type: 'VB_OFFSCREEN_CONTROL', op: 'setRate', rate: session.rate }).catch(() => {});
    }
    if (voiceChanged) {
      await sendOffscreen({ type: 'VB_OFFSCREEN_CONTROL', op: 'setVoice', voice: session.voice }).catch(() => {});
    }
  }
  await sendTab(session.tabId, { type: 'VB_PAGE_STATE', state: combinedState(session) });
  if (settings.autoPregen) startPrefetchForPage(session, { source: 'auto' }).catch(() => {});
}

/**
 * 分块结果缓存：播放期间 Offscreen 每 0.2 秒上报一次状态，每次都要用到「当前片段 / 总数」，
 * 而分块（含分句）在大文本上要几毫秒。这里按 session 对象 + 粒度 + 段落数组做记忆化，
 * 避免同一份内容被反复重新分句。段落数组一旦被整体替换（重新提取 / 恢复会话），缓存自动失效。
 */
const chunkCache = new WeakMap();

function buildChunksForSession(session) {
  if (!session) return [];
  const cached = chunkCache.get(session);
  if (cached && cached.granularity === session.granularity && cached.blocks === session.blocks) {
    return cached.chunks;
  }
  const chunks = buildReadingChunks(session.blocks, session.granularity, 220);
  chunkCache.set(session, { granularity: session.granularity, blocks: session.blocks, chunks });
  return chunks;
}

function signatureForSession(session, chunks = null) {
  if (!session) return '';
  const list = chunks || buildChunksForSession(session);
  const textSignature = shortHash(list.map((chunk) => chunk.text).join('\n'));
  return `${session.voice}|${toEdgeRate(session.rate)}|${session.granularity}|${textSignature}`;
}

function chunkSummary(chunk) {
  if (!chunk) return null;
  return {
    text: String(chunk.text || ''),
    blockIndex: Number(chunk.blockIndex) || 0,
    sentenceIndex: Number.isInteger(chunk.sentenceIndex) ? chunk.sentenceIndex : null
  };
}

async function saveSession() {
  try {
    if (pageSession) {
      await chrome.storage.session.set({ [PAGE_SESSION_KEY]: pageSession });
      // storage.session 会在浏览器重启 / 扩展重载 / 更新时被清空；同时镜像到 storage.local，
      // 之后若后台会话丢失而页面朗读条仍在，可从备份恢复，不会把读到一半的文章误判成「会话已结束」。
      try {
        await chrome.storage.local.set({
          [PAGE_SESSION_BACKUP_KEY]: { savedAt: Date.now(), session: pageSession }
        });
      } catch (error) {
        // 备份失败不影响正在进行的会话
      }
    } else {
      await chrome.storage.session.remove(PAGE_SESSION_KEY);
      await chrome.storage.local.remove(PAGE_SESSION_BACKUP_KEY).catch(() => {});
    }
  } catch (error) {
    console.warn('[声译] 保存原文朗读会话失败：', error);
  }
}

async function getSession() {
  if (pageSession !== undefined) return pageSession;
  try {
    const stored = await chrome.storage.session.get(PAGE_SESSION_KEY);
    pageSession = stored && stored[PAGE_SESSION_KEY] ? stored[PAGE_SESSION_KEY] : null;
  } catch (error) {
    // 读取暂时失败时不要把 pageSession 缓存成 null，否则本次 Service Worker 生命周期里
    // 会一直把仍在进行的朗读误判成「会话已结束」。
    return null;
  }
  return pageSession;
}

/** 查询 Offscreen 播放器现状（用于恢复会话后校准真实的播放 / 暂停状态）。 */
async function queryOffscreenState() {
  try {
    if (!(await hasOffscreenDocument())) return null;
    const response = await chrome.runtime.sendMessage({ type: 'VB_OFFSCREEN_QUERY' });
    return response && response.ok && response.state ? response.state : null;
  } catch (error) {
    return null;
  }
}

let recoveringSession = null;

/**
 * 从 storage.local 备份恢复「读到一半」的原文朗读会话。
 * 触发条件：storage.session 被清空（浏览器重启 / 扩展重载 / 更新）但页面里的朗读条仍在。
 * 校验：备份未过期、标签页仍存在且路径一致、页面内容脚本仍有响应；否则清理备份。
 */
async function recoverPageSession() {
  if (recoveringSession) return recoveringSession;
  recoveringSession = (async () => {
    let stored = null;
    try {
      stored = await chrome.storage.local.get(PAGE_SESSION_BACKUP_KEY);
    } catch (error) {
      stored = null;
    }
    const backup = stored && stored[PAGE_SESSION_BACKUP_KEY];
    const raw = backup && backup.session && typeof backup.session === 'object' ? backup.session : null;
    const dropBackup = () => chrome.storage.local.remove(PAGE_SESSION_BACKUP_KEY).catch(() => {});
    if (!raw || !Array.isArray(raw.blocks) || !raw.blocks.length || typeof raw.tabId !== 'number') {
      if (backup) await dropBackup();
      pageSession = null;
      return null;
    }
    const savedAt = Number(backup.savedAt) || Number(raw.updatedAt) || 0;
    if (!savedAt || Date.now() - savedAt > PAGE_SESSION_BACKUP_MAX_AGE_MS) {
      await dropBackup();
      pageSession = null;
      return null;
    }
    let tab = null;
    try {
      tab = await chrome.tabs.get(raw.tabId);
    } catch (error) {
      tab = null;
    }
    if (!tab || !tab.url || !samePath(tab.url, raw.url)) {
      await dropBackup();
      pageSession = null;
      return null;
    }
    // 页面里必须还有朗读条（内容脚本有响应）才值得恢复；刷新 / 关掉页面后残留备份直接丢弃。
    // 旧版内容脚本对未知 action 会返回 { ok:false }，只要有响应就说明脚本还在。
    const ping = await sendTab(raw.tabId, { type: 'VB_PAGE_QUERY', action: 'ping' });
    if (!ping || (ping.ok === true && ping.active === false)) {
      await dropBackup();
      pageSession = null;
      return null;
    }

    const session = { ...raw };
    pageSession = session;
    const chunks = buildChunksForSession(session);
    session.currentIndex = clampIndex(session.currentIndex, chunks.length);
    lastPlayerState = null;
    const snapshot = await queryOffscreenState();
    if (snapshot && snapshot.active && snapshot.sessionId === session.id) {
      // 播放器仍然活着：直接对齐它的真实进度与播放状态。
      lastPlayerState = snapshot;
      if (Number.isInteger(snapshot.currentIndex)) session.currentIndex = clampIndex(snapshot.currentIndex, chunks.length);
      await saveSession();
      await sendTab(session.tabId, { type: 'VB_PAGE_STATE', state: combinedState(session) });
    } else {
      // 播放器已随扩展重载 / 浏览器重启消失：按备份进度重建为「已暂停」，等用户点播放继续。
      await restoreOffscreen(session);
      await saveSession();
    }
    recordDiag({
      level: 'warn',
      source: 'page',
      event: 'session_recovered',
      message: '原文朗读会话已从本地备份恢复（读到一半，未结束）',
      data: {
        tabId: session.tabId,
        currentIndex: session.currentIndex,
        total: chunks.length,
        livePlayer: Boolean(snapshot && snapshot.active && snapshot.sessionId === session.id)
      }
    });
    return session;
  })().catch((error) => {
    pageSession = null;
    return null;
  }).finally(() => {
    recoveringSession = null;
  });
  return recoveringSession;
}

/** 先读当前会话；storage.session 被清空时尝试从备份恢复并告知调用方是否为刚恢复的会话。 */
async function ensurePageSession() {
  const existing = await getSession();
  if (existing) return { session: existing, recovered: false };
  const recovered = await recoverPageSession();
  return { session: recovered, recovered: Boolean(recovered) };
}

/**
 * 浏览器启动时清理残留的会话备份：旧标签页的朗读条已随页面重载消失，
 * 备份里含有页面正文，不应长期留在 storage.local；若页面恰好仍有朗读条则恢复为暂停态继续可用。
 */
export async function prunePageSessionBackup() {
  try {
    if (await getSession()) return;
    const stored = await chrome.storage.local.get(PAGE_SESSION_BACKUP_KEY);
    if (!stored || !stored[PAGE_SESSION_BACKUP_KEY]) return;
    await recoverPageSession();
  } catch (error) {
    // 忽略
  }
}

export async function getPageSession() {
  return getSession();
}

async function sendTab(tabId, message) {
  if (typeof tabId !== 'number') return null;
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (error) {
    return null;
  }
}

async function getVoiceOptions() {
  let voices = CURATED_VOICES.slice();
  try {
    const stored = await chrome.storage.local.get(VOICE_CATALOG_KEY);
    const catalog = stored && stored[VOICE_CATALOG_KEY];
    if (catalog && Array.isArray(catalog.voices) && catalog.voices.length) {
      voices = mergeCatalog(catalog.voices);
    }
  } catch (error) {
    // 使用内置常用音色
  }
  const seen = new Set();
  const options = [];
  voices.forEach((voice) => {
    if (!voice || !voice.shortName || seen.has(voice.shortName)) return;
    seen.add(voice.shortName);
    options.push({ id: voice.shortName, label: optionLabel(voice) });
  });
  return options;
}

function combinedState(session = pageSession) {
  if (!session) return { active: false };
  const chunks = buildChunksForSession(session);
  const total = chunks.length;
  const player = lastPlayerState && lastPlayerState.sessionId === session.id ? lastPlayerState : null;
  const index = clampIndex(
    player && Number.isInteger(player.currentIndex) ? player.currentIndex : session.currentIndex,
    total
  );
  const fallbackChunk = chunks[index] ? chunkSummary(chunks[index]) : null;
  return {
    active: true,
    sessionId: session.id,
    tabId: session.tabId,
    title: session.title,
    url: session.url,
    site: session.site,
    source: session.source,
    lang: session.lang,
    total,
    currentIndex: index,
    playing: player ? Boolean(player.playing) : false,
    loading: player ? Boolean(player.loading) : false,
    finished: player ? Boolean(player.finished) : false,
    hasStarted: player ? Boolean(player.hasStarted) : false,
    chunk: player && player.chunk ? player.chunk : fallbackChunk,
    voice: session.voice,
    rate: session.rate,
    granularity: session.granularity,
    time: player && Number.isFinite(player.time) ? player.time : 0,
    duration: player && Number.isFinite(player.duration) ? player.duration : 0,
    error: player && player.error ? player.error : ''
  };
}

async function broadcastState() {
  if (!pageSession) return;
  await sendTab(pageSession.tabId, { type: 'VB_PAGE_STATE', state: combinedState(pageSession) });
}

// ---------------------------------------------------------------------------
// Offscreen 播放器
// ---------------------------------------------------------------------------
async function hasOffscreenDocument() {
  try {
    if (chrome.runtime && typeof chrome.runtime.getContexts === 'function') {
      const contexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)]
      });
      return Array.isArray(contexts) && contexts.length > 0;
    }
  } catch (error) {
    // 回退到 hasDocument
  }
  try {
    if (chrome.offscreen && typeof chrome.offscreen.hasDocument === 'function') {
      return await chrome.offscreen.hasDocument();
    }
  } catch (error) {
    // 忽略
  }
  return false;
}

async function ensureOffscreenDocument() {
  if (await hasOffscreenDocument()) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen.createDocument({
      url: OFFSCREEN_PATH,
      reasons: ['AUDIO_PLAYBACK'],
      justification: '在原始网页中朗读并标注时，在后台合成与播放 TTS 语音。'
    }).catch((error) => {
      const message = String((error && error.message) || error || '');
      if (!/Only a single offscreen document|already exists/i.test(message)) throw error;
    }).finally(() => {
      creatingOffscreen = null;
    });
  }
  await creatingOffscreen;
}

async function sendOffscreen(message, { retries = 8 } = {}) {
  await ensureOffscreenDocument();
  let lastError = null;
  for (let i = 0; i < retries; i += 1) {
    try {
      return await chrome.runtime.sendMessage(message);
    } catch (error) {
      lastError = error;
      const text = String((error && error.message) || error || '');
      if (!/Receiving end does not exist|Could not establish connection/i.test(text)) break;
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
  }
  throw lastError || new Error('OFFSCREEN_UNAVAILABLE');
}

async function postToExistingOffscreen(message) {
  try {
    if (!(await hasOffscreenDocument())) return null;
    return await chrome.runtime.sendMessage(message);
  } catch (error) {
    return null;
  }
}

function buildOffscreenPayload(session, chunks = null) {
  const list = chunks || buildChunksForSession(session);
  return {
    sessionId: session.id,
    tabId: session.tabId,
    chunks: list,
    voice: session.voice,
    rate: session.rate,
    bridgeUrl: session.bridgeUrl,
    granularity: session.granularity,
    site: session.site || '',
    url: session.url || ''
  };
}

function syncedChunk(session, chunks, index) {
  const chunk = chunks[index];
  return chunk
    ? { text: chunk.text, blockIndex: chunk.blockIndex, sentenceIndex: Number.isInteger(chunk.sentenceIndex) ? chunk.sentenceIndex : null }
    : null;
}

/** Offscreen 文档被系统回收后（暂停超过 30 秒或后台重启），用会话状态重建播放器再执行操作。 */
async function restoreOffscreen(session) {
  recordDiag({
    level: 'warn',
    source: 'page',
    event: 'offscreen_restore',
    message: '后台播放器不在，已按会话状态重建（当前段不变）',
    data: { tabId: session && session.tabId, currentIndex: session && session.currentIndex, rate: session && session.rate }
  });
  const chunks = buildChunksForSession(session);
  const index = clampIndex(session.currentIndex, chunks.length);
  session.currentIndex = index;
  lastPlayerState = {
    active: true,
    sessionId: session.id,
    tabId: session.tabId,
    playing: false,
    loading: false,
    finished: false,
    hasStarted: index > 0,
    currentIndex: index,
    total: chunks.length,
    chunk: syncedChunk(session, chunks, index),
    voice: session.voice,
    rate: session.rate,
    granularity: session.granularity,
    time: 0,
    duration: 0,
    error: ''
  };
  await sendOffscreen({
    type: 'VB_OFFSCREEN_LOAD',
    session: buildOffscreenPayload(session, chunks),
    startIndex: index,
    autoPlay: false
  });
  await sendTab(session.tabId, { type: 'VB_PAGE_STATE', state: combinedState(session) });
}

// ---------------------------------------------------------------------------
// 后台预朗诵联动
// ---------------------------------------------------------------------------
function stringifyPrefetchKey(text, session) {
  return makeAudioStorageKey(text, session.voice, toEdgeRate(session.rate));
}

/**
 * 后台预朗诵的起点 chunk：当前朗读位置所在段落的第一段 / 第一句。
 * 逐句模式下 currentIndex 指向某一句，预朗诵也要从「这一段的开头」开始，
 * 否则该段前面的句子会被排到整篇末尾才合成。
 */
export function prefetchFocusIndex(session, chunks) {
  if (!Array.isArray(chunks) || !chunks.length) return 0;
  const index = clampIndex(session && session.currentIndex, chunks.length);
  const blockIndex = Number(chunks[index] && chunks[index].blockIndex) || 0;
  const found = chunks.findIndex((chunk) => (Number(chunk && chunk.blockIndex) || 0) >= blockIndex);
  return found < 0 ? 0 : found;
}

/**
 * 后台预朗诵的文本顺序：从当前段落起向后 → 到末尾 → 再回到前面的段落。
 * 边听边预存时，用户接下来要听的内容优先合成，前面已跳过的段落最后补齐。
 */
export function orderedPrefetchTexts(session, chunks) {
  if (!Array.isArray(chunks) || !chunks.length) return [];
  const start = prefetchFocusIndex(session, chunks);
  return [...chunks.slice(start), ...chunks.slice(0, start)]
    .map((chunk) => String((chunk && chunk.text) || ''))
    .filter((text) => text.trim());
}

async function startPrefetchForPage(session, { source = 'auto' } = {}) {
  if (!session) return null;
  const chunks = buildChunksForSession(session);
  if (!chunks.length) return null;
  const signature = signatureForSession(session, chunks);
  const focusChunk = chunks[prefetchFocusIndex(session, chunks)];
  let result = null;
  try {
    result = await handlePrefetchStart({
      signature,
      voice: session.voice,
      rate: session.rate,
      bridgeUrl: session.bridgeUrl,
      // 全网页朗读：从当前段落开始预热，先往后生成，再回头补前面的段落。
      texts: orderedPrefetchTexts(session, chunks),
      // 同签名任务已在运行时，按这个 key 轮转剩余队列（重新开始 / 跳到别段也即时生效）。
      focusKey: focusChunk ? stringifyPrefetchKey(focusChunk.text, session) : '',
      source,
      tabId: session.tabId,
      site: session.site || '',
      url: session.url || ''
    });
  } catch (error) {
    return null;
  }
  if (result && result.state) {
    await sendTab(session.tabId, { type: 'VB_PAGE_PREFETCH', state: result.state });
  }
  return result ? result.state : null;
}

async function boostNextForSession(session, startIndex = null) {
  if (!session) return;
  const chunks = buildChunksForSession(session);
  if (!chunks.length) return;
  const index = clampIndex(startIndex === null ? session.currentIndex : startIndex, chunks.length);
  const keys = [];
  for (let i = index + 1; i < Math.min(chunks.length, index + 1 + PREGEN_AHEAD); i += 1) {
    keys.push(stringifyPrefetchKey(chunks[i].text, session));
  }
  if (!keys.length) return;
  try {
    await handlePrefetchBoost({ signature: signatureForSession(session, chunks), keys });
  } catch (error) {
    // 忽略
  }
}

/**
 * 右键菜单「在原文中朗读并标注」是否应优先读选区。
 *
 * Chrome 的 window.getSelection() 在用户滚离选区后仍会保留（残留选区）；
 * 如果一律 preferSelection，就会把「页面里之前的旧选区」当成朗读内容，
 * 看起来像从第一段重新开始。Chrome 只在右键确实落在选区上时才在菜单事件里
 * 带上 selectionText，因此以它为准：有才读选区，否则按整页 + 当前视口段落起播。
 */
export function menuPrefersSelection(info) {
  return Boolean(info && typeof info === 'object'
    && typeof info.selectionText === 'string' && info.selectionText.trim());
}

// ---------------------------------------------------------------------------
// 启动 / 停止原文朗读
// ---------------------------------------------------------------------------
/**
 * 起始段落下标：从指定段落（blockIndex）对应的第一个 chunk 开始；找不到或为 0 时从第 0 个开始。
 * 用于「会话结束后从当前段重新开始」与「从视口可见段落起播」两处。
 */
export function startIndexForBlock(chunks, blockIndex) {
  if (!Array.isArray(chunks) || !chunks.length) return 0;
  const target = Math.max(0, Math.floor(Number(blockIndex) || 0));
  if (target <= 0) return 0;
  const found = chunks.findIndex((chunk) => (Number(chunk && chunk.blockIndex) || 0) >= target);
  return found > 0 ? found : 0;
}

export async function startInlineReading(tab, { preferSelection = true, startBlockIndex = null } = {}) {
  if (!tab || typeof tab.id !== 'number') {
    return { ok: false, reason: 'NO_TAB', message: '没有找到当前标签页。' };
  }
  if (isRestrictedUrl(tab.url)) {
    return { ok: false, reason: 'RESTRICTED_PAGE', message: '当前页面不允许扩展读取；请换一个普通文章页，或在侧边栏粘贴文本。' };
  }

  await stopPageSession({ teardown: true });
  const tabId = tab.id;

  try {
    await chrome.scripting.insertCSS({ target: { tabId }, files: ['content/page-reader.css'] }).catch(() => {});
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content/extractor.js'] });
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content/page-reader.js'] });
  } catch (error) {
    return { ok: false, reason: 'INJECT_FAILED', message: '当前页面不允许扩展读取，请换一个普通网页，或在侧边栏粘贴文本。' };
  }

  let response = null;
  let usedSelection = false;
  if (preferSelection !== false) {
    try {
      const result = await chrome.tabs.sendMessage(tabId, { type: 'VB_EXTRACT', preferSelection: true });
      if (result && result.ok && result.source === 'selection') {
        response = result;
        usedSelection = true;
      }
    } catch (error) {
      // 继续尝试提取整页
    }
  }
  if (!response) {
    try {
      response = await chrome.tabs.sendMessage(tabId, { type: 'VB_EXTRACT', preferSelection: false });
    } catch (error) {
      response = null;
    }
  }

  if (!response || !response.ok) {
    const message = response && response.code === 'NO_SELECTION'
      ? '请先在页面上选中一段文字，再点一次朗读。'
      : (response && response.message) || '没有识别到足够的正文内容。可以选中文字后再试，或在侧边栏粘贴文本。';
    await sendTab(tabId, { type: 'VB_PAGE_FAILED', message });
    return { ok: false, reason: (response && response.code) || 'EXTRACT_FAILED', message };
  }

  const normalized = normalizeBlocks(response.blocks || []);
  const capped = capBlocks(normalized);
  if (!capped.blocks.length) {
    await sendTab(tabId, { type: 'VB_PAGE_FAILED', message: '没有识别到足够的正文内容。' });
    return { ok: false, reason: 'EMPTY', message: '没有识别到足够的正文内容。' };
  }

  const settings = await loadSettings();
  const rawTitle = clip(String(response.title || tab.title || '未命名页面'), 110);
  const title = usedSelection ? `${rawTitle} · 节选` : rawTitle;
  const url = response.url || tab.url || '';
  const site = response.site || hostnameOf(url);
  const lang = detectLang(blocksToText(capped.blocks));
  const granularity = settings.granularity === 'sentence' ? 'sentence' : 'paragraph';
  const voice = chooseVoiceForLang(lang, settings);
  const rate = chooseRateForLang(lang, settings);
  const truncated = Boolean(response.truncated || capped.truncated);

  const session = {
    id: `pg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    tabId,
    windowId: typeof tab.windowId === 'number' ? tab.windowId : null,
    title,
    url,
    site,
    source: usedSelection ? 'selection' : 'page',
    lang,
    blocks: capped.blocks,
    truncated,
    granularity,
    voice,
    rate,
    bridgeUrl: settings.bridgeUrl,
    currentIndex: 0,
    playing: false,
    updatedAt: Date.now()
  };
  pageSession = session;
  lastPlayerState = null;
  await saveSession();

  const chunks = buildChunksForSession(session);
  if (!chunks.length) {
    pageSession = null;
    await saveSession();
    await sendTab(tabId, { type: 'VB_PAGE_FAILED', message: '没有可朗读的内容。' });
    return { ok: false, reason: 'EMPTY_CHUNKS', message: '没有可朗读的内容。' };
  }

  const voiceOptions = await getVoiceOptions();
  await sendTab(tabId, {
    type: 'VB_PAGE_INIT',
    sessionId: session.id,
    material: { title, url, site, source: session.source, lang, blocks: capped.blocks, truncated },
    settings: { granularity, autoPregen: settings.autoPregen },
    voices: voiceOptions,
    // 先让标注层建好段落映射但不要应用状态（否则会滚动到第 1 段），起始段落由下面查询决定
    deferState: true
  });

  // 默认从「当前视口里正在展示的段落」开始朗读，而不是永远从第一段开始。
  // 会话结束后点击朗读条「播放」重启时，传入 startBlockIndex，从当时停下的段落续读。
  let targetBlock = Number.isInteger(startBlockIndex) && startBlockIndex > 0 ? startBlockIndex : 0;
  if (!usedSelection && targetBlock === 0) {
    const visible = await sendTab(tabId, { type: 'VB_PAGE_QUERY', action: 'firstVisibleBlock' });
    if (visible && visible.ok && Number.isInteger(visible.blockIndex) && visible.blockIndex > 0) {
      targetBlock = visible.blockIndex;
    }
  }
  const startIndex = startIndexForBlock(chunks, targetBlock);
  if (startIndex > 0) {
    session.currentIndex = startIndex;
    session.updatedAt = Date.now();
    await saveSession();
  }

  // 先给网页一个即时状态，立刻标注起始段落并显示“正在合成语音…”。
  lastPlayerState = {
    active: true,
    sessionId: session.id,
    tabId,
    playing: false,
    loading: true,
    finished: false,
    hasStarted: true,
    currentIndex: startIndex,
    total: chunks.length,
    chunk: syncedChunk(session, chunks, startIndex),
    voice,
    rate,
    granularity,
    time: 0,
    duration: 0,
    error: ''
  };
  await sendTab(tabId, { type: 'VB_PAGE_STATE', state: combinedState(session) });

  try {
    await sendOffscreen({
      type: 'VB_OFFSCREEN_LOAD',
      session: buildOffscreenPayload(session, chunks),
      startIndex,
      autoPlay: true
    });
  } catch (error) {
    recordDiag({
      level: 'error', source: 'page', event: 'offscreen_load_failed',
      message: String((error && error.message) || error), data: { startIndex, total: chunks.length }
    });
    lastPlayerState = { ...lastPlayerState, loading: false, playing: false, error: '后台播放器启动失败，请重试' };
    await sendTab(tabId, { type: 'VB_PAGE_STATE', state: combinedState(session) });
    return { ok: false, reason: 'OFFSCREEN_FAILED', message: '后台播放器启动失败，请重试。' };
  }

  recordDiag({
    level: 'info', source: 'page', event: 'session_start',
    message: `原文朗读开始：第 ${(startIndex + 1)}/${chunks.length} ${granularity === 'sentence' ? '句' : '段'}`,
    data: { lang, voice, rate, granularity, startIndex, total: chunks.length, source: session.source }
  });
  if (settings.autoPregen) startPrefetchForPage(session, { source: 'auto' }).catch(() => {});

  // 通知已打开的侧边栏暂停自身播放，避免两个声音同时响。
  chrome.runtime.sendMessage({ type: 'VB_PAGE_STARTED', tabId, sessionId: session.id }).catch(() => {});
  return { ok: true, sessionId: session.id };
}

export async function startInlineFromPanel(tabId = null) {
  let tab = null;
  try {
    if (typeof tabId === 'number') {
      tab = await chrome.tabs.get(tabId);
    } else {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
      tab = active || null;
    }
  } catch (error) {
    tab = null;
  }
  if (!tab) return { ok: false, message: '找不到原网页标签页，请切回文章页后重试。' };
  if (isRestrictedUrl(tab.url)) {
    return { ok: false, reason: 'RESTRICTED_PAGE', message: '当前页面不允许扩展读取，无法在原文中朗读。' };
  }
  return startInlineReading(tab, { preferSelection: false });
}

export async function stopPageSession({ teardown = true, silent = false } = {}) {
  const session = await getSession();
  if (!session) {
    // 会话已不在内存 / session 存储里时，也把可能残留的本地备份清掉（明确停止 / 换页时）。
    if (pageSession === null) {
      lastPlayerState = null;
      await chrome.storage.local.remove(PAGE_SESSION_BACKUP_KEY).catch(() => {});
    }
    return;
  }
  const tabId = session.tabId;
  const signature = signatureForSession(session);
  pageSession = null;
  lastPlayerState = null;
  await saveSession();
  await postToExistingOffscreen({ type: 'VB_OFFSCREEN_CONTROL', op: 'stop', sessionId: session.id });
  try {
    await handlePrefetchStop({ signature, tabId });
  } catch (error) {
    // 忽略
  }
  if (teardown) await sendTab(tabId, { type: 'VB_PAGE_TEARDOWN' });
}

// ---------------------------------------------------------------------------
// 播放操作
// ---------------------------------------------------------------------------
async function dispatchPlayerOp(op, payload = {}) {
  const { session, recovered } = await ensurePageSession();
  if (!session) {
    // 只有备份也不存在 / 已过期 / 页面朗读条已失效时才判定会话真的结束。
    return { ok: false, code: 'NO_SESSION', message: '原文朗读已结束，点击播放可重新开始。' };
  }
  if (recovered) {
    // 会话因扩展重载 / 浏览器重启丢失、已按备份恢复到读到的位置：
    // 原播放器已不在播放，这次点「暂停」（当时界面显示正在朗读）只做暂停状态校准，不突然外放。
    const live = await queryOffscreenState();
    const livePlaying = Boolean(live && live.active && live.sessionId === session.id && (live.playing || live.loading));
    if (!livePlaying && (op === 'toggle' || op === 'pause')) {
      recordDiag({
        level: 'info', source: 'page', event: 'session_recovered_paused',
        message: `会话恢复后保持暂停在第 ${session.currentIndex + 1} 个片段`,
        data: { op, currentIndex: session.currentIndex }
      });
      return { ok: true, recovered: true, paused: true };
    }
  }

  if (op === 'stop') {
    await stopPageSession({ teardown: true });
    return { ok: true };
  }

  if (!['toggle', 'play', 'pause', 'prev', 'next', 'seek', 'startFromBlock', 'setRate', 'setVoice', 'setGranularity'].includes(op)) {
    return { ok: false, message: '不支持的播放操作。' };
  }

  if (op === 'startFromBlock') {
    // 从指定段落的第一个片段开始（逐句模式下即该段第一句），并自动播放。
    const chunks = buildChunksForSession(session);
    const blockIndex = Math.max(0, Math.floor(Number(payload.blockIndex) || 0));
    let target = chunks.findIndex((chunk) => chunk.blockIndex >= blockIndex);
    if (target === -1) target = Math.max(0, chunks.length - 1);
    session.currentIndex = target;
    session.updatedAt = Date.now();
    await saveSession();
    if (!(await hasOffscreenDocument())) await restoreOffscreen(session);
    await sendOffscreen({ type: 'VB_OFFSCREEN_CONTROL', op: 'seek', index: target, autoplay: true });
    boostNextForSession(session, target).catch(() => {});
    // 跳到某一段开始：预朗诵也从这一段起向后优先，再补前面的段落。
    loadSettings().then((settings) => {
      if (settings.autoPregen) startPrefetchForPage(session, { source: 'auto' }).catch(() => {});
    }).catch(() => {});
    return { ok: true, index: target };
  }

  if (op === 'setRate') {
    const nextRate = clampRate(payload.rate);
    if (Math.abs(nextRate - session.rate) < 1e-9) return { ok: true };
    session.rate = nextRate;
    session.updatedAt = Date.now();
    await saveSession();
    if (!(await hasOffscreenDocument())) await restoreOffscreen(session);
    await sendOffscreen({ type: 'VB_OFFSCREEN_CONTROL', op: 'setRate', rate: nextRate });
    const settings = await loadSettings();
    // 朗读条里的调整写回默认设置（含该语言默认值），换网站后不会丢
    saveSettings(applyManualSpeechChoice(settings, session.lang, { rate: nextRate })).catch(() => {});
    if (settings.autoPregen) startPrefetchForPage(session, { source: 'auto' }).catch(() => {});
    return { ok: true };
  }

  if (op === 'setVoice') {
    const nextVoice = String(payload.voice || '').trim();
    if (!nextVoice || nextVoice === session.voice) return { ok: true };
    session.voice = nextVoice;
    session.updatedAt = Date.now();
    await saveSession();
    if (!(await hasOffscreenDocument())) await restoreOffscreen(session);
    await sendOffscreen({ type: 'VB_OFFSCREEN_CONTROL', op: 'setVoice', voice: nextVoice });
    const settings = await loadSettings();
    saveSettings(applyManualSpeechChoice(settings, session.lang, { voice: nextVoice })).catch(() => {});
    if (settings.autoPregen) startPrefetchForPage(session, { source: 'auto' }).catch(() => {});
    return { ok: true };
  }

  if (op === 'setGranularity') {
    const next = payload.granularity === 'sentence' ? 'sentence' : 'paragraph';
    if (next === session.granularity) return { ok: true };
    const oldChunks = buildChunksForSession(session);
    const currentBlock = oldChunks[clampIndex(session.currentIndex, oldChunks.length)]
      ? oldChunks[clampIndex(session.currentIndex, oldChunks.length)].blockIndex
      : 0;
    const wasPlaying = Boolean(lastPlayerState && (lastPlayerState.playing || lastPlayerState.loading));
    session.granularity = next;
    const newChunks = buildChunksForSession(session);
    let targetIndex = newChunks.findIndex((chunk) => chunk.blockIndex >= currentBlock);
    if (targetIndex === -1) targetIndex = Math.max(0, newChunks.length - 1);
    session.currentIndex = targetIndex;
    session.updatedAt = Date.now();
    await saveSession();
    if (!(await hasOffscreenDocument())) await restoreOffscreen(session);
    await sendOffscreen({
      type: 'VB_OFFSCREEN_CONTROL',
      op: 'setQueue',
      chunks: newChunks,
      startIndex: targetIndex,
      autoPlay: wasPlaying,
      granularity: next
    });
    const settings = await loadSettings();
    // 朗读条上的「逐句 / 按段」同样持久化，换网站后保持
    saveSettings({ ...settings, granularity: next }).catch(() => {});
    if (settings.autoPregen) startPrefetchForPage(session, { source: 'auto' }).catch(() => {});
    return { ok: true };
  }

  if (op === 'seek') {
    const chunks = buildChunksForSession(session);
    const target = clampIndex(payload.index, chunks.length);
    session.currentIndex = target;
    session.updatedAt = Date.now();
    await saveSession();
    if (!(await hasOffscreenDocument())) await restoreOffscreen(session);
    await sendOffscreen({ type: 'VB_OFFSCREEN_CONTROL', op: 'seek', index: target, autoplay: Boolean(payload.autoplay) });
    boostNextForSession(session, target).catch(() => {});
    loadSettings().then((settings) => {
      if (settings.autoPregen) startPrefetchForPage(session, { source: 'auto' }).catch(() => {});
    }).catch(() => {});
    return { ok: true };
  }

  // toggle / play / pause / prev / next
  if (!(await hasOffscreenDocument())) await restoreOffscreen(session);
  await sendOffscreen({ type: 'VB_OFFSCREEN_CONTROL', op });
  return { ok: true };
}

export async function handlePageRequest(message, sender) {
  if (!message || typeof message !== 'object') return { ok: false };
  const action = message.action;
  const senderTabId = sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null;

  if (action === 'player') {
    try {
      const result = await dispatchPlayerOp(message.op, message);
      if (result && result.ok === false) {
        recordDiag({
          level: 'warn', source: 'page', event: 'player_op_failed',
          message: String(result.message || ''), data: { op: message.op }
        });
      } else if (['toggle', 'play', 'pause', 'startFromBlock', 'seek', 'prev', 'next', 'stop'].includes(message.op)) {
        recordDiag({
          level: 'info', source: 'page', event: 'player_op',
          data: {
            op: message.op,
            index: Number.isInteger(message.index) ? message.index : undefined,
            blockIndex: Number.isInteger(message.blockIndex) ? message.blockIndex : undefined
          }
        });
      }
      return result;
    } catch (error) {
      recordDiag({
        level: 'error', source: 'page', event: 'player_op_exception',
        message: String((error && error.message) || error), data: { op: message.op }
      });
      return { ok: false, message: (error && error.message) || '播放操作失败，请重试。' };
    }
  }

  if (action === 'getState') {
    const { session } = await ensurePageSession();
    if (session && senderTabId !== null && session.tabId !== senderTabId) {
      return { ok: true, state: { active: false } };
    }
    return { ok: true, state: combinedState(session) };
  }

  if (action === 'restart') {
    // 会话已结束（浏览器重启 / 扩展重载）但页面里的朗读条仍在：
    // 用户点击播放时从当时停留的段落重新建立会话，不必再点扩展图标。
    const existing = await getSession();
    const tabId = senderTabId ?? (existing ? existing.tabId : null);
    if (typeof tabId !== 'number') {
      return { ok: false, code: 'NO_TAB', message: '找不到原网页标签页，请重新点击扩展图标开始。' };
    }
    let tab = null;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch (error) {
      tab = null;
    }
    if (!tab) return { ok: false, code: 'NO_TAB', message: '原网页已关闭，请回到文章页后重新点击扩展图标。' };
    const blockIndex = Number.isInteger(message.blockIndex) && message.blockIndex > 0 ? message.blockIndex : null;
    return startInlineReading(tab, { preferSelection: false, startBlockIndex: blockIndex });
  }

  if (action === 'openSettings') {
    const url = chrome.runtime.getURL('sidepanel/sidepanel.html?settings=1&tab=voice');
    try {
      if (chrome.windows && typeof chrome.windows.create === 'function') {
        await chrome.windows.create({ url, type: 'popup', width: 480, height: 920, focused: true });
        return { ok: true };
      }
      await chrome.tabs.create({ url });
      return { ok: true };
    } catch (error) {
      try {
        await chrome.tabs.create({ url });
        return { ok: true };
      } catch (fallbackError) {
        return { ok: false, message: '无法打开设置窗口，请在 chrome://extensions 的声译详情里点「扩展程序选项」。' };
      }
    }
  }

  if (action === 'openSidePanel') {
    const session = await getSession();
    const tabId = senderTabId ?? (session ? session.tabId : null);
    let windowId = session && typeof session.windowId === 'number' ? session.windowId : null;
    try {
      if (!windowId && typeof tabId === 'number') {
        const tab = await chrome.tabs.get(tabId);
        windowId = tab && typeof tab.windowId === 'number' ? tab.windowId : null;
      }
      if (typeof windowId === 'number') {
        await chrome.sidePanel.open({ windowId });
        return { ok: true };
      }
    } catch (error) {
      return { ok: false, message: '无法自动打开侧边栏，请右键扩展图标后选择「打开声译侧边栏」。' };
    }
    return { ok: false, message: '无法自动打开侧边栏，请右键扩展图标后选择「打开声译侧边栏」。' };
  }

  if (action === 'stop') {
    await stopPageSession({ teardown: true });
    return { ok: true };
  }

  return { ok: false, message: '未知操作' };
}

// ---------------------------------------------------------------------------
// Offscreen 状态回传
// ---------------------------------------------------------------------------
export async function handleOffscreenState(playerState) {
  const { session } = await ensurePageSession();
  if (!session || !playerState || playerState.sessionId !== session.id) return;
  if (playerState.error && (!lastPlayerState || lastPlayerState.error !== playerState.error)) {
    recordDiag({
      level: 'error', source: 'page', event: 'player_error',
      message: String(playerState.error), data: { index: playerState.currentIndex, loading: Boolean(playerState.loading), playing: Boolean(playerState.playing) }
    });
  }
  lastPlayerState = playerState;
  const previousIndex = session.currentIndex;
  const previousPlaying = session.playing;
  if (Number.isInteger(playerState.currentIndex)) session.currentIndex = playerState.currentIndex;
  session.playing = Boolean(playerState.playing);
  session.updatedAt = Date.now();
  if (previousIndex !== session.currentIndex || previousPlaying !== session.playing) {
    saveSession().catch(() => {});
  }
  await sendTab(session.tabId, { type: 'VB_PAGE_STATE', state: combinedState(session) });
  if (playerState.playing && previousIndex !== session.currentIndex) {
    boostNextForSession(session).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// 标签页生命周期
// ---------------------------------------------------------------------------
/** 只比较「协议 + 域名 + 路径」：单页应用换 hash / 查询参数不算换页面，换路径才算。 */
function samePath(a, b) {
  try {
    const left = new URL(String(a || ''));
    const right = new URL(String(b || ''));
    return left.origin === right.origin && left.pathname === right.pathname;
  } catch (error) {
    return String(a || '') === String(b || '');
  }
}

let settingsWatchBound = false;

export function initPageSessionHost() {
  // 设置变化（分语言语速 / 音色等）即时应用到正在进行的原文朗读会话。
  if (!settingsWatchBound && chrome.storage && chrome.storage.onChanged) {
    settingsWatchBound = true;
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes || !changes.vb_settings) return;
      applySettingsToActiveSession(changes.vb_settings.newValue).catch(() => {});
    });
  }
  if (chrome.tabs && chrome.tabs.onRemoved) {
    chrome.tabs.onRemoved.addListener((tabId) => {
      getSession().then((session) => {
        if (session && session.tabId === tabId) stopPageSession({ teardown: false });
      }).catch(() => {});
      handlePrefetchStop({ tabId }).catch(() => {});
    });
  }
  if (chrome.tabs && chrome.tabs.onUpdated) {
    chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
      if (changeInfo.status === 'loading') {
        getSession().then((session) => {
          if (session && session.tabId === tabId) stopPageSession({ teardown: false });
        }).catch(() => {});
        handlePrefetchStop({ tabId }).catch(() => {});
        return;
      }
      if (changeInfo.url) {
        // 单页应用路由切换不会触发 loading，但正文已经换掉：停止会话并收起原文标注层。
        getSession().then((session) => {
          if (session && session.tabId === tabId && !samePath(changeInfo.url, session.url)) {
            stopPageSession({ teardown: true });
          }
        }).catch(() => {});
      }
    });
  }
}
