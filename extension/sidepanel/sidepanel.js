// 声译 · 侧边栏主逻辑
// 结构：状态 → 界面渲染 → 播放引擎（Edge TTS 桥）→ 翻译流程 → 设置/粘贴 → 消息与初始化。

import {
  detectLang, buildChunks, measureText, formatCount, formatDurationLabel, formatClock,
  parsePastedText, normalizeBlocks, blocksToText, clip
} from '../lib/text.js';
import {
  CURATED_VOICES, DEFAULT_VOICE_ZH, DEFAULT_VOICE_EN, mergeCatalog, buildVoiceGroups,
  optionLabel, getVoice, previewTextForVoice
} from '../lib/voices.js';
import {
  TARGET_LANGUAGES, languageByCode, autoTargetForSource, translateUnits, testTranslation,
  isAbortError, TranslationError, getRegisteredProviders, engineLabel
} from '../lib/providers.js';
import {
  loadSettings, saveSettings, normalizeSettings, normalizeBridgeUrl, clampRate,
  AI_PRESETS, DEFAULT_SETTINGS, PROVIDER_OPTIONS,
  loadVoiceCatalog, saveVoiceCatalog, loadTranslationCache, saveTranslationCache,
  clearTranslationCache, CACHE_TTL_MS
} from '../lib/settings.js';
import {
  makeAudioStorageKey, getCachedAudioKeys, getCachedAudio, putCachedAudio,
  clearAudioCache, getAudioCacheStats, pruneAudioCache
} from '../lib/audio-cache.js';
import {
  normalizeNotionId, notionCheckConnection, notionCreateExcerptDatabase, notionSaveExcerpt,
  NOTION_AUDIO_LIMIT
} from '../lib/notion.js';

// ---------------------------------------------------------------------------
// DOM 引用
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);

const refs = {
  app: $('app'),
  toast: $('toast'),
  bridgeStatus: $('bridge-status'),
  bridgeStatusText: $('bridge-status-text'),
  openSettings: $('open-settings'),
  pageChangeBar: $('page-change-bar'),
  reextractBtn: $('reextract-btn'),
  mainScroll: $('main-scroll'),
  sourceBadge: $('source-badge'),
  materialMeta: $('material-meta'),
  extractBtn: $('extract-btn'),
  selectionBtn: $('selection-btn'),
  pasteBtn: $('paste-btn'),
  materialTitle: $('material-title'),
  materialByline: $('material-byline'),
  materialNotice: $('material-notice'),
  translatePanel: $('translate-panel'),
  targetLang: $('target-lang'),
  engineChip: $('engine-chip'),
  translateIdle: $('translate-idle'),
  translateBtn: $('translate-btn'),
  translateBtnLabel: $('translate-btn-label'),
  translateProgress: $('translate-progress'),
  translateProgressText: $('translate-progress-text'),
  translateProgressCount: $('translate-progress-count'),
  translateProgressBar: $('translate-progress-bar'),
  translateDownloadHint: $('translate-download-hint'),
  cancelTranslateBtn: $('cancel-translate-btn'),
  translateDone: $('translate-done'),
  translateNotice: $('translate-notice'),
  copyTranslationBtn: $('copy-translation-btn'),
  retranslateBtn: $('retranslate-btn'),
  preloadPanel: $('preload-panel'),
  preloadBtn: $('preload-btn'),
  preloadIconUse: $('preload-icon-use'),
  preloadBtnLabel: $('preload-btn-label'),
  preloadHint: $('preload-hint'),
  preloadProgress: $('preload-progress'),
  preloadProgressBar: $('preload-progress-bar'),
  preloadProgressCount: $('preload-progress-count'),
  preloadStopBtn: $('preload-stop-btn'),
  langFilter: $('lang-filter'),
  langFilterButtons: $('lang-filter-buttons'),
  langFilterNote: $('lang-filter-note'),
  readerCountLabel: $('reader-count-label'),
  readerStatus: $('reader-status'),
  readerContent: $('reader-content'),
  readerEmpty: $('reader-empty'),
  emptyTitle: $('empty-title'),
  emptyDesc: $('empty-desc'),
  emptyExtractBtn: $('empty-extract-btn'),
  emptyPasteBtn: $('empty-paste-btn'),
  readerLoading: $('reader-loading'),
  seekRange: $('seek-range'),
  prevBtn: $('prev-btn'),
  playBtn: $('play-btn'),
  playIconUse: $('play-icon-use'),
  nextBtn: $('next-btn'),
  voiceSelect: $('voice-select'),
  previewVoiceBtn: $('preview-voice-btn'),
  previewVoiceLabel: $('preview-voice-label'),
  rateSlider: $('rate-slider'),
  rateValue: $('rate-value'),
  playerStatus: $('player-status-text'),
  readSideToggle: $('read-side-toggle'),
  playerChunkInfo: $('player-chunk-info'),
  // 设置对话框
  settingsDialog: $('settings-dialog'),
  settingsError: $('settings-error'),
  tabs: Array.from(document.querySelectorAll('.tab-btn')),
  panels: {
    voice: $('panel-voice'),
    translate: $('panel-translate'),
    notion: $('panel-notion'),
    general: $('panel-general')
  },
  bridgeUrlInput: $('bridge-url-input'),
  testBridgeBtn: $('test-bridge-btn'),
  bridgeTestResult: $('bridge-test-result'),
  settingVoiceZh: $('setting-voice-zh'),
  settingVoiceEn: $('setting-voice-en'),
  settingAutoVoice: $('setting-auto-voice'),
  refreshVoicesBtn: $('refresh-voices-btn'),
  refreshVoicesLabel: $('refresh-voices-label'),
  voiceCatalogInfo: $('voice-catalog-info'),
  providerList: $('provider-list'),
  aiConfig: $('ai-config'),
  aiPreset: $('ai-preset'),
  aiPresetHint: $('ai-preset-hint'),
  aiBaseUrl: $('ai-base-url'),
  aiApiKey: $('ai-api-key'),
  aiKeyToggle: $('ai-key-toggle'),
  aiKeyEye: $('ai-key-eye'),
  aiModel: $('ai-model'),
  aiTemperature: $('ai-temperature'),
  aiTemperatureValue: $('ai-temperature-value'),
  aiCustomPrompt: $('ai-custom-prompt'),
  testAiBtn: $('test-ai-btn'),
  aiTestResult: $('ai-test-result'),
  saveSettingsBtn: $('save-settings-btn'),
  settingAutoExtract: $('setting-auto-extract'),
  settingAutoReadTranslation: $('setting-auto-read-translation'),
  cacheInfo: $('cache-info'),
  clearCacheBtn: $('clear-cache-btn'),
  audioCacheInfo: $('audio-cache-info'),
  clearAudioCacheBtn: $('clear-audio-cache-btn'),
  settingAutoRate: $('setting-auto-rate'),
  settingAutoPregen: $('setting-auto-pregen'),
  notionTokenInput: $('notion-token-input'),
  notionTokenToggle: $('notion-token-toggle'),
  notionTokenEye: $('notion-token-eye'),
  notionTargetList: $('notion-target-list'),
  notionTargetLabel: $('notion-target-label'),
  notionTargetInput: $('notion-target-input'),
  notionTestBtn: $('notion-test-btn'),
  notionCreateDbBtn: $('notion-create-db-btn'),
  notionTestResult: $('notion-test-result'),
  notionDefaultAudio: $('notion-default-audio'),
  notionExcerptBtn: $('notion-excerpt-btn'),
  // 摘抄到 Notion 对话框
  notionDialog: $('notion-dialog'),
  notionDialogStatus: $('notion-dialog-status'),
  excerptText: $('excerpt-text'),
  excerptCount: $('excerpt-count'),
  excerptSourceHint: $('excerpt-source-hint'),
  excerptNote: $('excerpt-note'),
  excerptAttachAudio: $('excerpt-attach-audio'),
  excerptAudioHint: $('excerpt-audio-hint'),
  notionProgress: $('notion-progress'),
  notionProgressText: $('notion-progress-text'),
  notionProgressBar: $('notion-progress-bar'),
  notionProgressCount: $('notion-progress-count'),
  notionCancelBtn: $('notion-cancel-btn'),
  notionResult: $('notion-result'),
  notionSettingsBtn: $('notion-settings-btn'),
  notionSaveBtn: $('notion-save-btn'),
  // 粘贴对话框
  pasteDialog: $('paste-dialog'),
  pasteTextarea: $('paste-textarea'),
  pasteError: $('paste-error'),
  pasteCount: $('paste-count'),
  pasteClearBtn: $('paste-clear-btn'),
  pasteConfirmBtn: $('paste-confirm-btn')
};

// ---------------------------------------------------------------------------
// 状态
// ---------------------------------------------------------------------------
const state = {
  settings: normalizeSettings({}),
  voices: CURATED_VOICES.slice(),
  voiceCatalogFetchedAt: 0,
  material: null,
  translation: null,
  target: 'zh-CN',
  readSide: 'source',
  sourceLangFilter: null,
  voice: DEFAULT_VOICE_ZH,
  chunks: [],
  currentIndex: -1,
  playing: false,
  loadingAudio: false,
  finished: false,
  hasStarted: false,
  audioToken: 0,
  audioUrl: null,
  statusText: '提取一段文字，开始听',
  statusTone: '',
  bridgeOk: null,
  extracting: false,
  extractingSource: null,
  translating: false,
  translateController: null,
  translateRunId: 0,
  translateProgress: null,
  translateDownloadPct: null,
  translateError: null,
  cache: {},
  previewPlaying: false,
  previewUrl: null,
  previewResume: false,
  previewRunId: 0,
  persistedKeys: new Set(),
  synthInFlight: new Map(),
  autoGen: { generation: 0, controller: null, voice: null, rate: 1, signature: '', queue: [], queued: new Set(), running: new Set(), active: 0, failed: false },
  preReading: false,
  preReadController: null,
  preReadRunId: 0,
  preReadRun: null,
  preReadError: null,
  notionSaving: false,
  notionRunId: 0,
  notionController: null,
  notionDialogSource: { title: '', url: '', site: '' },
  notionDraft: null,
  keepNotionDraftOnSettingsClose: false,
  pendingActionTs: 0,
  emptyInfo: null,
  activeSettingsTab: 'voice'
};

const LANG_RATE_KEYS = ['zh', 'en', 'ja', 'ko', 'fr', 'de', 'es'];
refs.langRateInputs = {};
refs.langRateOutputs = {};
LANG_RATE_KEYS.forEach((lang) => {
  refs.langRateInputs[lang] = $(`lang-rate-${lang}`);
  refs.langRateOutputs[lang] = $(`lang-rate-${lang}-value`);
});

const audio = new Audio();
audio.preload = 'auto';

const previewAudio = new Audio();
previewAudio.preload = 'auto';

const audioCache = new Map();
const AUDIO_CACHE_LIMIT = 12;
const PRE_READ_CONCURRENCY = 3;
const PREGEN_AHEAD = 4;
const PREGEN_CONCURRENCY = 2;
const MAX_MATERIAL_CHARS = 30000;
const MAX_MATERIAL_BLOCKS = 320;
const PENDING_MAX_AGE = 30000;

let toastTimer = 0;
let cacheSaveTimer = 0;
let pageCheckTimer = 0;
let aiTestController = null;
let queuedPending = null;
let initialized = false;

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------
function toast(message, tone = 'info') {
  if (!message) return;
  window.clearTimeout(toastTimer);
  refs.toast.textContent = message;
  refs.toast.className = `toast is-visible${tone === 'error' ? ' is-error' : tone === 'success' ? ' is-success' : ''}`;
  toastTimer = window.setTimeout(() => {
    refs.toast.className = 'toast';
  }, tone === 'error' ? 3600 : 2800);
}

function setRangeFill(input, percent) {
  const value = Math.max(0, Math.min(100, Number(percent) || 0));
  input.style.setProperty('--fill', `${value}%`);
}

function setStatus(text, tone = '') {
  state.statusText = text;
  state.statusTone = tone;
  refs.playerStatus.textContent = text;
  refs.playerStatus.className = `player-status${tone ? ' is-' + tone : ''}`;
}

function setBridgeOnlineUI(data = null) {
  refs.bridgeStatus.className = 'status-pill is-online';
  refs.bridgeStatusText.textContent = '语音服务在线';
  const version = data && data.edge_tts ? `Edge TTS ${data.edge_tts}` : 'Edge TTS';
  refs.bridgeStatus.title = `${version} · 点击查看语音设置`;
}

function setBridgeOfflineUI() {
  refs.bridgeStatus.className = 'status-pill is-offline';
  refs.bridgeStatusText.textContent = '语音服务未连接';
  refs.bridgeStatus.title = '点击查看启动方法';
}

function hostnameOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch (error) {
    return '';
  }
}

function comparableUrl(url) {
  return String(url || '').split('#')[0];
}

function parseHttpUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    if (url.protocol === 'http:' || url.protocol === 'https:') return url;
  } catch (error) {
    // 忽略，由调用方提示
  }
  return null;
}

const SOURCE_LANG_LABELS = { zh: '中文段', en: 'English 段' };

function getSourceLangLabel(lang) {
  return SOURCE_LANG_LABELS[lang] || (lang === 'zh' ? '中文段' : 'English 段');
}

/** 逐段判断语言，供「同语言段提取」使用；没有 CJK 的段落归为英文，其余归为中文。 */
function analyzeSourceLanguages(blocks) {
  const info = {};
  (blocks || []).forEach((block) => {
    const lang = detectLang(block.text);
    if (!info[lang]) info[lang] = { count: 0, chars: 0 };
    info[lang].count += 1;
    info[lang].chars += String(block.text || '').replace(/\s+/g, '').length;
  });
  return info;
}

function initialSourceLangFilter(material) {
  const info = analyzeSourceLanguages(material.blocks);
  const languages = Object.keys(info).filter((lang) => info[lang].count > 0);
  if (languages.length <= 1) return null;
  if (info[material.lang] && info[material.lang].count > 0) return material.lang;
  return info.zh && info.zh.count >= (info.en ? info.en.count : 0) ? 'zh' : 'en';
}

function getSourceLanguageInfo() {
  return analyzeSourceLanguages(state.material ? state.material.blocks : []);
}

function isMixedSource() {
  return Boolean(state.material && state.sourceLangFilter);
}

function getSourceSpeechLang() {
  if (!state.material) return 'zh';
  return state.sourceLangFilter || state.material.lang || 'zh';
}

function currentSpeechLang() {
  if (state.readSide === 'translation' && state.translation) {
    return languageByCode(state.translation.target).speech;
  }
  return getSourceSpeechLang();
}

/** 同语言段提取：只返回当前选中语言（中文段或 English 段）的原始段落。 */
function getSourceBlocks() {
  const blocks = state.material && state.material.blocks ? state.material.blocks : [];
  if (!state.material || !state.sourceLangFilter) return blocks;
  const filtered = blocks.filter((block) => detectLang(block.text) === state.sourceLangFilter);
  return filtered.length ? filtered : blocks;
}

const VOICE_FOR_SPEECH = {
  zh: null,
  en: null,
  ja: 'ja-JP-NanamiNeural',
  ko: 'ko-KR-SunHiNeural',
  fr: 'fr-FR-YvetteNeural',
  de: 'de-DE-TanjaNeural',
  es: 'es-ES-ElviraNeural'
};

function voiceForSpeechLang(lang, settings = state.settings) {
  if (lang === 'zh') return settings.voiceZh || DEFAULT_VOICE_ZH;
  if (lang === 'en') return settings.voiceEn || DEFAULT_VOICE_EN;
  const mapped = VOICE_FOR_SPEECH[lang];
  if (mapped && (state.voices.some((v) => v.shortName === mapped) || getVoice(mapped))) return mapped;
  return settings.voiceEn || DEFAULT_VOICE_EN;
}

/** 某一朗读语言的默认语速（在设置里按语言配置）；未单独配置时退回当前语速。 */
function rateForSpeechLang(lang, settings = state.settings) {
  const rates = (settings && settings.languageRates) || {};
  if (rates[lang] !== undefined && rates[lang] !== null) return clampRate(rates[lang]);
  if (lang !== 'en' && rates.en !== undefined) return clampRate(rates.en);
  return clampRate(settings.rate);
}

function toEdgeRate(rate) {
  const percent = Math.round((clampRate(rate) - 1) * 100);
  return `${percent >= 0 ? '+' : ''}${percent}%`;
}

function defaultEngineChipLabel(settings) {
  if (settings.provider === 'auto') return '自动选择';
  if (settings.provider === 'builtin') return '浏览器内置';
  if (settings.provider === 'mymemory') return '免费在线';
  if (settings.provider === 'openai') return `AI · ${(settings.openai.model || '大模型').trim()}`;
  return engineLabel(settings.provider, settings) || settings.provider;
}

function isAiProvider(provider) {
  return provider !== 'auto' && provider !== 'builtin' && provider !== 'mymemory';
}

function capBlocks(blocks) {
  let total = 0;
  let truncated = false;
  const list = [];
  for (const block of blocks) {
    if (list.length >= MAX_MATERIAL_BLOCKS || total + block.text.length > MAX_MATERIAL_CHARS) {
      truncated = true;
      break;
    }
    total += block.text.length;
    list.push(block);
  }
  return { blocks: list, truncated };
}

// ---------------------------------------------------------------------------
// 构造素材
// ---------------------------------------------------------------------------
function makeMaterial({ source, title, url = '', site = '', blocks, tabId = null, truncated = false }) {
  const normalized = normalizeBlocks(blocks);
  const capped = capBlocks(normalized);
  const cleanBlocks = capped.blocks;
  const measure = measureText(cleanBlocks);
  const text = blocksToText(cleanBlocks);
  const host = hostnameOf(url);
  return {
    source,
    title: clip(String(title || '').trim() || '未命名页面', 140),
    url: url || '',
    site: String(site || host || '').trim(),
    blocks: cleanBlocks,
    lang: detectLang(text),
    chars: measure.chars,
    unitCount: measure.unitCount,
    unitLabel: measure.unitLabel,
    seconds: measure.seconds,
    truncated: Boolean(truncated || capped.truncated),
    tabId,
    loadedAt: Date.now()
  };
}

function materialFromExtractor(res, source, tab) {
  const rawTitle = clip(String(res.title || (tab && tab.title) || '未命名页面'), 110);
  const title = source === 'selection' ? `${rawTitle} · 节选` : rawTitle;
  return makeMaterial({
    source,
    title,
    url: res.url || (tab && tab.url) || '',
    site: res.site || hostnameOf((tab && tab.url) || ''),
    blocks: res.blocks || [],
    tabId: tab && typeof tab.id === 'number' ? tab.id : null,
    truncated: Boolean(res.truncated)
  });
}

function selectionBlocksFromText(raw) {
  const lines = String(raw || '')
    .replace(/\r\n?/g, '\n')
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  return lines.map((text) => ({ type: 'p', text }));
}

function materialFromSelectionText(raw, meta) {
  const title = clip(String(meta.title || '选中片段'), 110) + ' · 节选';
  return makeMaterial({
    source: 'selection',
    title,
    url: meta.url || '',
    site: meta.site || hostnameOf(meta.url || ''),
    blocks: selectionBlocksFromText(raw),
    tabId: meta.tabId ?? null
  });
}

// ---------------------------------------------------------------------------
// 空状态 / 加载状态
// ---------------------------------------------------------------------------
function showEmptyState(kind, title, desc) {
  state.emptyInfo = { kind, title, desc };
  refs.readerContent.hidden = true;
  refs.readerLoading.hidden = true;
  refs.readerEmpty.hidden = false;
  refs.emptyTitle.textContent = title;
  refs.emptyDesc.textContent = desc;
  refs.emptyExtractBtn.textContent = kind === 'error' ? '重试提取' : '提取当前页面';
  refs.readerStatus.textContent = '';
  refs.readerCountLabel.textContent = '朗读稿';
}

function showReaderLoading() {
  state.emptyInfo = null;
  refs.readerEmpty.hidden = true;
  refs.readerContent.hidden = true;
  refs.readerLoading.hidden = false;
  refs.readerStatus.textContent = '';
  refs.readerCountLabel.textContent = '正在读取页面…';
}

function hideReaderOverlays() {
  state.emptyInfo = null;
  refs.readerEmpty.hidden = true;
  refs.readerLoading.hidden = true;
  refs.readerContent.hidden = false;
}

// ---------------------------------------------------------------------------
// 播放器渲染
// ---------------------------------------------------------------------------
function rebuildChunks({ reset = true } = {}) {
  const blocks = getActiveBlocks();
  state.chunks = buildChunks(blocks, 220);
  if (reset) {
    state.currentIndex = state.chunks.length ? 0 : -1;
    state.finished = false;
    state.hasStarted = false;
  } else if (state.chunks.length) {
    state.currentIndex = Math.min(Math.max(state.currentIndex, 0), state.chunks.length - 1);
  } else {
    state.currentIndex = -1;
  }
  clearReadingHighlight();
}

function getActiveBlocks() {
  const sourceBlocks = getSourceBlocks();
  if (!state.material) return [];
  if (state.readSide === 'translation' && state.translation) {
    return sourceBlocks.map((block, index) => ({
      type: block.type,
      text: state.translation.translations[index] || block.text
    }));
  }
  return sourceBlocks;
}

function getActiveLang() {
  return currentSpeechLang();
}

function updateTranslationsFromVoice() {
  // 仅用于语义清晰：音色变化后刷新展示型信息
  updateReaderStatus();
}

function updateReaderStatus() {
  if (!state.material || !state.chunks.length) {
    refs.readerStatus.textContent = '';
    return;
  }
  const voice = getVoice(state.voice, state.voices);
  const name = voice ? voice.name || voice.shortName.split('-').pop().replace(/Neural$/, '') : '';
  refs.readerStatus.textContent = name ? `${state.chunks.length} 段 · ${name}` : `${state.chunks.length} 段`;
}

function updateMaterialHeader() {
  const m = state.material;
  if (!m) {
    refs.sourceBadge.textContent = state.extracting ? '正在读取' : '等待提取';
    refs.sourceBadge.className = 'source-badge';
    refs.materialMeta.textContent = '';
    refs.materialTitle.textContent = '把网页，变成可以听的声音。';
    refs.materialTitle.classList.add('is-placeholder');
    refs.materialByline.hidden = true;
    refs.materialNotice.hidden = true;
    refs.translatePanel.classList.add('is-disabled');
    refs.readerCountLabel.textContent = '朗读稿';
    updateLanguageFilterUI();
    return;
  }

  const labels = { page: '网页正文', selection: '选中片段', paste: '粘贴素材' };
  refs.sourceBadge.textContent = labels[m.source] || '素材';
  refs.sourceBadge.className = 'source-badge' + (m.source === 'selection' ? ' is-selection' : m.source === 'paste' ? ' is-paste' : '');
  updateMaterialMeta();
  refs.materialTitle.textContent = m.title;
  refs.materialTitle.classList.remove('is-placeholder');

  const urlText = m.url ? m.url.replace(/^https?:\/\//, '').replace(/^www\./, '') : '';
  const byline = [m.site || '本地素材', clip(urlText, 56)].filter(Boolean).join(' · ');
  refs.materialByline.textContent = byline;
  refs.materialByline.hidden = !byline;

  if (m.truncated) {
    refs.materialNotice.hidden = false;
    refs.materialNotice.className = 'inline-notice warn';
    refs.materialNotice.textContent = '内容较长，已截取前 3 万字；翻译与朗读仅针对已提取部分。';
  } else {
    refs.materialNotice.hidden = true;
  }

  refs.translatePanel.classList.remove('is-disabled');
  updateLanguageFilterUI();
  refs.readerCountLabel.textContent = isMixedSource() ? `朗读稿 · ${getSourceLangLabel(state.sourceLangFilter)}` : '朗读稿';
}

/** 多语言素材时显示同语言段筛选；单一语言素材隐藏。 */
function updateLanguageFilterUI() {
  const wrap = refs.langFilter;
  if (!wrap) return;
  const info = getSourceLanguageInfo();
  const languages = Object.keys(info).filter((lang) => info[lang].count > 0);
  if (!state.material || languages.length <= 1) {
    wrap.hidden = true;
    refs.langFilterButtons.replaceChildren();
    return;
  }
  wrap.hidden = false;
  const fragment = document.createDocumentFragment();
  const order = languages.includes('zh') ? ['zh', ...languages.filter((lang) => lang !== 'zh')] : languages;
  order.forEach((lang) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'lang-chip';
    button.dataset.lang = lang;
    const active = state.sourceLangFilter === lang;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
    const name = document.createElement('span');
    name.textContent = lang === 'zh' ? '中文段' : 'English 段';
    const count = document.createElement('b');
    count.textContent = String(info[lang].count);
    button.append(name, count);
    fragment.append(button);
  });
  refs.langFilterButtons.replaceChildren(fragment);
  if (refs.langFilterNote) {
    refs.langFilterNote.textContent = `只朗读与翻译${getSourceLangLabel(state.sourceLangFilter)}，其他语言段不混读`;
  }
}

/** 切换同语言段：清空当前译文与预生成队列，按新语言重选音色、语速后重建朗读稿。 */
function switchSourceLangFilter(lang) {
  if (!state.material || !state.sourceLangFilter || state.sourceLangFilter === lang) return;
  if (lang !== 'zh' && lang !== 'en') return;
  const wasActive = state.playing || state.loadingAudio;
  const hadTranslation = Boolean(state.translation);

  abortTranslation({ silent: true });
  stopPreRead({ notify: false });
  stopPlaybackEngine();
  state.preReadError = null;
  state.translateError = null;
  state.translation = null;
  state.readSide = 'source';
  state.sourceLangFilter = lang;

  if (state.settings.autoVoice) state.voice = voiceForSpeechLang(getSourceSpeechLang());
  if (state.settings.autoRateByLanguage) state.settings.rate = rateForSpeechLang(getSourceSpeechLang());
  updateRateUI();
  populateVoiceSelect(refs.voiceSelect, state.voices, state.voice);
  rebuildChunks({ reset: true });
  renderReader();
  updateMaterialHeader();
  updateTranslationUI();
  updatePlayerUI();
  applyReadingHighlight(false);
  setStatus(`已切换到${getSourceLangLabel(lang)}，点击播放开始听`);
  updatePlayerUI();
  if (hadTranslation) toast(`已切换到${getSourceLangLabel(lang)}，原译文已清空`, 'info');
  if (wasActive && state.chunks.length) playIndex(0, { autoPlay: true });
}

function updatePlayerUI() {
  const hasChunks = state.chunks.length > 0;
  const total = state.chunks.length;
  const idx = state.currentIndex;

  refs.playBtn.disabled = !hasChunks;
  refs.prevBtn.disabled = !hasChunks || total <= 1 || idx <= 0;
  refs.nextBtn.disabled = !hasChunks || total <= 1 || idx >= total - 1;

  const loading = state.loadingAudio;
  const playing = state.playing && !loading;
  refs.playBtn.classList.toggle('is-loading', loading);
  refs.playBtn.classList.toggle('is-playing', playing);
  refs.playIconUse.setAttribute('href', playing ? '#i-pause' : '#i-play');
  refs.playBtn.setAttribute('aria-label', loading ? '正在合成语音' : playing ? '暂停朗读' : state.finished ? '重新朗读' : '开始朗读');

  let percent = 0;
  if (hasChunks) {
    if (state.finished) percent = 100;
    else if (total > 1) percent = Math.round((Math.max(0, idx) / (total - 1)) * 100);
  }
  refs.seekRange.disabled = !hasChunks || total <= 1;
  refs.seekRange.value = String(percent);
  setRangeFill(refs.seekRange, percent);
  refs.seekRange.setAttribute('aria-valuetext', hasChunks ? `第 ${Math.max(1, idx + 1)} 段，共 ${total} 段` : '暂无内容');

  const showSideToggle = Boolean(state.translation && !state.translating && hasChunks);
  refs.readSideToggle.hidden = !showSideToggle;
  refs.readSideToggle.querySelectorAll('.side-btn').forEach((btn) => {
    const active = btn.dataset.readSide === state.readSide;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });

  updateChunkInfo();
  refs.playerStatus.textContent = state.statusText;
  refs.playerStatus.className = `player-status${state.statusTone ? ' is-' + state.statusTone : ''}`;
  refs.app.classList.toggle('is-playing', state.playing && !state.loadingAudio);
  updatePreReadUI();
}

function updateMaterialMeta(rate = state.settings.rate) {
  const m = state.material;
  if (!m) return;
  const blocks = getSourceBlocks();
  const measure = measureText(blocks.length ? blocks : m.blocks);
  const segmentLabel = isMixedSource() ? ` · ${getSourceLangLabel(state.sourceLangFilter)}` : '';
  refs.materialMeta.textContent = `${formatCount(measure.unitCount)} ${measure.unitLabel} · ${formatDurationLabel(measure.seconds / clampRate(rate))}${segmentLabel}`;
}

function updateChunkInfo() {
  if (!state.chunks.length) {
    refs.playerChunkInfo.textContent = '';
    return;
  }
  let text = `第 ${Math.max(1, state.currentIndex + 1)} / ${state.chunks.length} 段`;
  if (state.hasStarted && !state.loadingAudio && audio.src && Number.isFinite(audio.duration) && audio.duration > 0) {
    const current = state.finished ? audio.duration : Math.min(audio.currentTime || 0, audio.duration);
    text += ` · ${formatClock(current)} / ${formatClock(audio.duration)}`;
  }
  refs.playerChunkInfo.textContent = text;
}

function updateRateUI() {
  const rate = clampRate(state.settings.rate);
  refs.rateSlider.value = String(rate);
  setRangeFill(refs.rateSlider, ((rate - 0.5) / 1.5) * 100);
  refs.rateValue.textContent = `${rate.toFixed(2)}×`;
  updateMaterialHeader();
}

function clearReadingHighlight() {
  refs.readerContent.querySelectorAll('.reader-block-body.is-reading').forEach((el) => el.classList.remove('is-reading'));
}

function applyReadingHighlight(scroll = true) {
  clearReadingHighlight();
  if (!state.hasStarted || !state.chunks.length) return;
  const chunk = state.chunks[state.currentIndex];
  if (!chunk) return;
  const el = refs.readerContent.querySelector(
    `.reader-block-body[data-block-index="${chunk.blockIndex}"][data-side="${state.readSide}"]`
  );
  if (!el) return;
  el.classList.add('is-reading');
  if (scroll) {
    try {
      el.scrollIntoView({ block: 'center', behavior: reduceMotion.matches ? 'auto' : 'smooth' });
    } catch (error) {
      el.scrollIntoView();
    }
  }
}

function renderReader() {
  const m = state.material;
  if (!m) {
    refs.readerContent.replaceChildren();
    return;
  }
  hideReaderOverlays();

  const translation = state.translation;
  const view = translation ? translation.view : 'source';
  const fragment = document.createDocumentFragment();
  const sourceBlocks = getSourceBlocks();

  sourceBlocks.forEach((block, index) => {
    const wrap = document.createElement('div');
    wrap.className = 'reader-block';
    wrap.dataset.blockIndex = String(index);

    if (view === 'source' || view === 'bilingual') {
      wrap.append(createBlockElement(block, index, 'source', block.text));
    }
    if (translation && (view === 'translation' || view === 'bilingual')) {
      const translated = translation.translations[index] || '';
      if (translated) {
        wrap.append(createBlockElement(block, index, 'translation', translated));
      }
    }
    fragment.append(wrap);
  });

  refs.readerContent.replaceChildren(fragment);
  refs.readerContent.hidden = false;
  refs.readerEmpty.hidden = true;
  refs.readerLoading.hidden = true;
  updateReaderStatus();
  applyReadingHighlight(false);
}

function createBlockElement(block, index, side, text) {
  let tag = 'p';
  let typeClass = `type-${block.type}`;
  if (block.type === 'h1' || block.type === 'h2') {
    tag = block.type === 'h1' ? 'h2' : 'h3';
  } else if (block.type === 'h3') {
    tag = 'h4';
  }
  const el = document.createElement(tag);
  el.className = `reader-block-body ${typeClass}${side === 'translation' ? ' is-translation' : ''}`;
  el.dataset.blockIndex = String(index);
  el.dataset.side = side;
  el.textContent = text;
  el.title = side === 'translation' ? '点击从这一段开始朗读译文' : '点击从这一段开始朗读';
  return el;
}

// ---------------------------------------------------------------------------
// 语音服务探测
// ---------------------------------------------------------------------------
async function probeBridge(url) {
  const base = normalizeBridgeUrl(url);
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 2600);
  try {
    const response = await fetch(`${base}/health`, { signal: controller.signal, cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (!data || data.ok !== true) throw new Error('服务返回异常');
    return { ok: true, data, url: base };
  } catch (error) {
    const reason = error && error.name === 'AbortError' ? '连接超时' : error && error.message ? error.message : '无法连接';
    return { ok: false, error: reason, url: base };
  } finally {
    window.clearTimeout(timer);
  }
}

async function refreshBridgeStatus({ notify = false } = {}) {
  const result = await probeBridge(state.settings.bridgeUrl);
  state.bridgeOk = result.ok;
  if (result.ok) setBridgeOnlineUI(result.data);
  else setBridgeOfflineUI();
  if (notify) {
    toast(result.ok ? '语音服务连接成功' : `语音服务未连接：${result.error}`, result.ok ? 'success' : 'error');
  }
  return result;
}

// ---------------------------------------------------------------------------
// 音频合成与播放
// ---------------------------------------------------------------------------
function createAbortError() {
  try {
    return new DOMException('操作已取消', 'AbortError');
  } catch (error) {
    const err = new Error('操作已取消');
    err.name = 'AbortError';
    return err;
  }
}

/** 语音缓存键：音色 + 语速 + 文本指纹；持久缓存与内存缓存共用同一把键。 */
function audioKey(text, voice, rate) {
  return makeAudioStorageKey(text, voice, toEdgeRate(rate));
}

function isAudioCached(key) {
  return audioCache.has(key) || state.persistedKeys.has(key);
}

function rememberAudioBlob(key, blob) {
  audioCache.delete(key);
  audioCache.set(key, blob);
  while (audioCache.size > AUDIO_CACHE_LIMIT) {
    const oldest = audioCache.keys().next().value;
    audioCache.delete(oldest);
  }
}

/** 写入 IndexedDB 持久缓存；失败时回退为仅内存缓存，不打断朗读。 */
function persistAudioBlob(key, blob) {
  state.persistedKeys.add(key);
  putCachedAudio(key, blob)
    .then(() => {
      updatePreReadUI();
    })
    .catch((error) => {
      state.persistedKeys.delete(key);
      updatePreReadUI();
      console.warn('[声译] 写入语音缓存失败：', error);
    });
}

/**
 * 获取一段语音：内存缓存 → IndexedDB 持久缓存 → 本地语音桥。
 * 预朗诵预热后，即使语音桥未启动或断网，也能直接从 IndexedDB 取出音频播放。
 */
/** 真正访问本地语音桥的请求；同一段文本的并发调用会共享这个 Promise（在 fetchAudioBlob 中去重）。 */
async function requestAudioFromBridge(text, voice, rate, key, persist) {
  let response = null;
  let timedOut = false;
  const controller = new AbortController();
  const timer = window.setTimeout(() => {
    timedOut = true;
    try {
      controller.abort();
    } catch (error) {
      // 忽略
    }
  }, 45000);

  try {
    response = await fetch(`${state.settings.bridgeUrl}/synthesize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({ text, voice, rate: toEdgeRate(rate), pitch: '+0Hz' })
    });
  } catch (error) {
    if (timedOut) {
      const timeoutError = new Error('语音合成超时，请检查网络后重试。');
      timeoutError.code = 'TTS_TIMEOUT';
      throw timeoutError;
    }
    setBridgeOfflineUI();
    state.bridgeOk = false;
    const networkError = new Error('BRIDGE_OFFLINE');
    networkError.code = 'BRIDGE_OFFLINE';
    throw networkError;
  } finally {
    window.clearTimeout(timer);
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
    throw serverError;
  }

  const blob = await response.blob();
  if (!blob || !blob.size) {
    throw new Error('语音服务返回了空音频，请重试。');
  }
  rememberAudioBlob(key, blob);
  if (persist) persistAudioBlob(key, blob);
  state.bridgeOk = true;
  setBridgeOnlineUI();
  return blob;
}

/**
 * 获取一段语音：内存缓存 → IndexedDB 持久缓存 → 本地语音桥。
 * 预朗诵预热后，即使语音桥未启动或断网，也能直接从 IndexedDB 取出音频播放。
 * 同一段的并发请求（播放、预朗诵、自动分批预生成）共享一次合成；调用方取消只会停止等待，不浪费已开始的合成。
 */
async function fetchAudioBlob(text, voice, rate, { signal: externalSignal = null, persist = true } = {}) {
  const key = audioKey(text, voice, rate);
  if (audioCache.has(key)) {
    const cached = audioCache.get(key);
    audioCache.delete(key);
    audioCache.set(key, cached);
    return cached;
  }

  if (state.persistedKeys.has(key)) {
    try {
      const cached = await getCachedAudio(key);
      if (cached) {
        rememberAudioBlob(key, cached);
        return cached;
      }
      state.persistedKeys.delete(key);
    } catch (error) {
      // IndexedDB 不可用：继续走联网合成。
    }
  }

  if (externalSignal && externalSignal.aborted) throw createAbortError();

  let shared = state.synthInFlight.get(key);
  if (!shared) {
    shared = requestAudioFromBridge(text, voice, rate, key, persist);
    state.synthInFlight.set(key, shared);
    shared.then(
      () => state.synthInFlight.delete(key),
      () => state.synthInFlight.delete(key)
    );
  }
  if (!externalSignal) return shared;

  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      reject(createAbortError());
    };
    externalSignal.addEventListener('abort', onAbort, { once: true });
    shared.then(
      (blob) => {
        if (settled) return;
        settled = true;
        externalSignal.removeEventListener('abort', onAbort);
        resolve(blob);
      },
      (error) => {
        if (settled) return;
        settled = true;
        externalSignal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

// ---------------------------------------------------------------------------
// 预朗诵：提前合成整篇并写入持久缓存
// ---------------------------------------------------------------------------
/** 统计当前朗读内容在「当前音色 + 当前语速」下的缓存覆盖情况。 */
function getPreReadSnapshot() {
  const chunks = state.chunks || [];
  const voice = state.voice;
  const rate = state.settings.rate;
  const counts = new Map();
  const firstTextByKey = new Map();
  let covered = 0;

  chunks.forEach((chunk) => {
    const key = audioKey(chunk.text, voice, rate);
    if (!counts.has(key)) {
      counts.set(key, 1);
      firstTextByKey.set(key, chunk.text);
    } else {
      counts.set(key, counts.get(key) + 1);
    }
    if (isAudioCached(key)) covered += 1;
  });

  const todo = [];
  counts.forEach((count, key) => {
    if (!isAudioCached(key)) todo.push({ key, text: firstTextByKey.get(key), count });
  });

  return { total: chunks.length, covered, todo, counts };
}

function explainPreReadError(error) {
  if (!error) return '未知错误';
  if (error.code === 'BRIDGE_OFFLINE' || error.message === 'BRIDGE_OFFLINE') {
    return '无法连接本地语音服务，请先启动语音桥';
  }
  return explainAudioError(error).replace(/[。.\s]+$/, '');
}

function stopPreRead({ notify = false } = {}) {
  const active = state.preReading || Boolean(state.preReadController);
  state.preReadRunId += 1;
  if (state.preReadController) {
    try {
      state.preReadController.abort();
    } catch (error) {
      // 忽略
    }
  }
  state.preReadController = null;
  state.preReadRun = null;
  state.preReading = false;
  if (active) {
    if (notify) {
      state.preReadError = null;
      toast('已停止预朗诵，已合成的段落会保留');
    }
    updatePreReadUI();
  } else if (notify) {
    updatePreReadUI();
  }
}

function updatePreReadUI() {
  const panel = refs.preloadPanel;
  if (!panel) return;
  const total = state.chunks.length;
  if (!state.material || !total) {
    panel.hidden = true;
    panel.className = 'preload-panel';
    return;
  }
  panel.hidden = false;

  const voice = getVoice(state.voice, state.voices);
  const voiceName = voice ? voice.name || voice.shortName.split('-').pop().replace(/Neural$/, '') : state.voice;
  const rateText = `${clampRate(state.settings.rate).toFixed(2)}×`;

  if (state.preReading) {
    const snap = getPreReadSnapshot();
    const covered = Math.min(snap.total, snap.covered);
    const percent = snap.total ? Math.round((covered / snap.total) * 100) : 0;
    panel.className = 'preload-panel is-running';
    refs.preloadBtn.disabled = true;
    refs.preloadBtnLabel.textContent = '预朗诵中…';
    refs.preloadIconUse.setAttribute('href', '#i-download');
    refs.preloadHint.textContent = '正在后台合成并写入本机缓存，可切到别的标签页，保持侧栏打开即可。';
    refs.preloadProgress.hidden = false;
    refs.preloadProgressBar.value = percent;
    refs.preloadProgressCount.textContent = `${covered} / ${snap.total} 段`;
    return;
  }

  refs.preloadProgress.hidden = true;
  refs.preloadBtn.disabled = false;
  const snap = getPreReadSnapshot();

  if (snap.total > 0 && snap.covered >= snap.total) {
    const playing = state.playing && !state.loadingAudio;
    panel.className = 'preload-panel is-ready';
    refs.preloadBtnLabel.textContent = playing ? '暂停朗读' : '直接播放';
    refs.preloadIconUse.setAttribute('href', playing ? '#i-pause' : '#i-play');
    refs.preloadHint.textContent = playing
      ? `已预存 ${snap.total} 段 · ${voiceName} · ${rateText}，正在直接播放缓存语音。`
      : `已预存 ${snap.total} 段 · ${voiceName} · ${rateText}，点「直接播放」无需等待合成。`;
    return;
  }

  if (state.preReadError) {
    panel.className = 'preload-panel is-error';
    refs.preloadBtnLabel.textContent = snap.covered > 0 ? '继续预朗诵' : '重试预朗诵';
    refs.preloadIconUse.setAttribute('href', '#i-download');
    refs.preloadHint.textContent = `预朗诵中断：${state.preReadError}（已缓存 ${snap.covered} / ${snap.total} 段）`;
    return;
  }

  panel.className = 'preload-panel';
  refs.preloadBtnLabel.textContent = '预朗诵';
  refs.preloadIconUse.setAttribute('href', '#i-download');
  refs.preloadHint.textContent = snap.covered > 0
    ? `已缓存 ${snap.covered} / ${snap.total} 段，点「预朗诵」按 ${voiceName} · ${rateText} 补齐其余段落。`
    : (state.settings.autoPregen
      ? `按 ${voiceName} · ${rateText} 提前合成整篇；播放时也会自动分批生成后 ${PREGEN_AHEAD} 段。`
      : `按 ${voiceName} · ${rateText} 提前合成整篇，之后点播放直接出声，不等合成。`);
}

async function startPreRead() {
  if (state.preReading || !state.material || !state.chunks.length) return;
  const snapshot = getPreReadSnapshot();
  if (!snapshot.total) return;
  if (!snapshot.todo.length) {
    state.preReadError = null;
    updatePreReadUI();
    toast('当前内容已预存，可直接播放', 'success');
    return;
  }

  const controller = new AbortController();
  const runId = ++state.preReadRunId;
  const runVoice = state.voice;
  const runRate = clampRate(state.settings.rate);
  const queue = snapshot.todo.slice();
  let firstError = null;

  state.preReading = true;
  state.preReadController = controller;
  state.preReadRun = { runId, voice: runVoice, rate: runRate, total: snapshot.total, startedAt: Date.now() };
  state.preReadError = null;
  updatePreReadUI();

  const worker = async () => {
    while (queue.length) {
      if (controller.signal.aborted || runId !== state.preReadRunId) return;
      const item = queue.shift();
      if (!item) break;
      try {
        await fetchAudioBlob(item.text, runVoice, runRate, { signal: controller.signal });
      } catch (error) {
        if (runId === state.preReadRunId && !firstError) {
          firstError = error;
          try {
            controller.abort();
          } catch (abortError) {
            // 忽略
          }
        }
        return;
      }
      if (runId !== state.preReadRunId) return;
      updatePreReadUI();
    }
  };

  const workerCount = Math.min(PRE_READ_CONCURRENCY, queue.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  if (runId !== state.preReadRunId) return;

  state.preReading = false;
  state.preReadController = null;
  state.preReadRun = null;

  if (firstError) {
    state.preReadError = explainPreReadError(firstError);
    updatePreReadUI();
    toast('预朗诵中断，已合成的段落会保留', 'error');
    return;
  }

  state.preReadError = null;
  updatePreReadUI();

  // 超额时淘汰最久未用的旧语音，避免本机缓存无限增长。
  pruneAudioCache()
    .then((result) => {
      if (result && Array.isArray(result.removedKeys) && result.removedKeys.length) {
        result.removedKeys.forEach((key) => state.persistedKeys.delete(key));
        updatePreReadUI();
      }
    })
    .catch(() => {});

  const finished = getPreReadSnapshot();
  toast(`预朗诵完成 · ${finished.total} 段已缓存，之后可直接播放`, 'success');
  if (refs.settingsDialog.open) updateAudioCacheInfo();
}

function onPreReadButtonClick() {
  if (state.preReading || !state.material || !state.chunks.length) return;
  const snapshot = getPreReadSnapshot();
  if (snapshot.total > 0 && !snapshot.todo.length) {
    state.preReadError = null;
    updatePreReadUI();
    togglePlay();
    return;
  }
  startPreRead();
}

async function updateAudioCacheInfo() {
  if (!refs.audioCacheInfo) return;
  refs.audioCacheInfo.textContent = '正在统计语音缓存…';
  try {
    const stats = await getAudioCacheStats();
    const bytes = Number(stats.bytes) || 0;
    const sizeText = bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(0, Math.round(bytes / 1024))} KB`;
    refs.audioCacheInfo.textContent = stats.count > 0
      ? `已缓存 ${stats.count} 段语音 · ${sizeText}（IndexedDB 保存在本机，语音桥离线时也可直接播放）`
      : '尚无语音缓存。在素材卡点「预朗诵」，可按当前音色与语速提前合成整篇。';
    refs.clearAudioCacheBtn.disabled = stats.count === 0;
  } catch (error) {
    refs.audioCacheInfo.textContent = '当前环境无法读取语音缓存（IndexedDB 不可用）。';
    refs.clearAudioCacheBtn.disabled = true;
  }
}

async function clearAudioCacheFromSettings() {
  stopPreRead({ notify: false });
  resetAutoPregen();
  state.preReadError = null;
  try {
    await clearAudioCache();
  } catch (error) {
    toast('清空语音缓存失败，请重试', 'error');
    return;
  }
  state.persistedKeys = new Set();
  audioCache.clear();
  updatePreReadUI();
  updateAudioCacheInfo();
  toast('语音缓存已清空', 'success');
}

// ---------------------------------------------------------------------------
// 自动分批预生成：播放时按窗口提前合成后续段落，长文连续播放不中断
// ---------------------------------------------------------------------------
function resetAutoPregen() {
  const g = state.autoGen;
  g.generation += 1;
  if (g.controller) {
    try {
      g.controller.abort();
    } catch (error) {
      // 忽略
    }
  }
  g.controller = null;
  g.voice = null;
  g.rate = state.settings.rate;
  g.signature = '';
  g.queue = [];
  g.queued.clear();
  g.running.clear();
  g.active = 0;
  g.failed = false;
}

function pumpAutoPregen() {
  const g = state.autoGen;
  if (!state.settings.autoPregen) return;
  while (g.active < PREGEN_CONCURRENCY && g.queue.length > 0) {
    const item = g.queue.shift();
    if (!item) break;
    g.queued.delete(item.key);
    if (isAudioCached(item.key)) continue;
    const generation = g.generation;
    const signal = g.controller ? g.controller.signal : null;
    const voice = g.voice;
    const rate = g.rate;
    g.running.add(item.key);
    g.active += 1;
    fetchAudioBlob(item.text, voice, rate, { signal })
      .then(() => {
        if (generation === g.generation) updatePreReadUI();
      })
      .catch((error) => {
        if (generation !== g.generation) return;
        if (!isAbortError(error)) {
          // 自动预生成失败不打断当前播放，只停止后续排队；用户仍可手动预朗诵或点播放重试。
          g.failed = true;
          g.queue = [];
          g.queued.clear();
        }
      })
      .finally(() => {
        if (generation !== g.generation) return;
        g.running.delete(item.key);
        g.active = Math.max(0, g.active - 1);
        updatePreReadUI();
        if (!g.failed) pumpAutoPregen();
      });
  }
}

/** 确保从下一段开始的 PREGEN_AHEAD 段已缓存或正在后台分批生成。 */
function ensureAutoPregen() {
  if (!state.settings.autoPregen || !state.material || !state.chunks.length) return;
  const total = state.chunks.length;
  const g = state.autoGen;
  const signature = `${state.voice}|${toEdgeRate(state.settings.rate)}`;
  if (g.signature !== signature) {
    resetAutoPregen();
    g.signature = signature;
    g.voice = state.voice;
    g.rate = state.settings.rate;
    g.controller = new AbortController();
  }
  if (g.failed) return;

  const start = Math.max(0, state.currentIndex + 1);
  const end = Math.min(total - 1, state.currentIndex + PREGEN_AHEAD);
  for (let i = start; i <= end; i += 1) {
    const chunk = state.chunks[i];
    if (!chunk) continue;
    const key = audioKey(chunk.text, state.voice, state.settings.rate);
    if (isAudioCached(key) || g.queued.has(key) || g.running.has(key)) continue;
    g.queued.add(key);
    g.queue.push({ key, text: chunk.text });
  }
  pumpAutoPregen();
}

function releaseCurrentAudio() {
  try {
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  } catch (error) {
    // 忽略媒体元素重置异常
  }
  if (state.audioUrl) {
    URL.revokeObjectURL(state.audioUrl);
    state.audioUrl = null;
  }
}

function stopPreview({ resume = false } = {}) {
  const shouldResume = resume && state.previewResume;
  state.previewRunId += 1;
  previewAudio.pause();
  try {
    previewAudio.removeAttribute('src');
    previewAudio.load();
  } catch (error) {
    // 忽略
  }
  if (state.previewUrl) {
    URL.revokeObjectURL(state.previewUrl);
    state.previewUrl = null;
  }
  state.previewPlaying = false;
  state.previewResume = false;
  refs.previewVoiceBtn.classList.remove('is-playing');
  refs.previewVoiceBtn.disabled = false;
  refs.previewVoiceBtn.setAttribute('aria-label', '试听当前音色');
  if (refs.previewVoiceLabel) refs.previewVoiceLabel.textContent = '试听';
  if (shouldResume && state.chunks.length && state.currentIndex >= 0) {
    playIndex(state.currentIndex, { autoPlay: true });
  }
}

function stopPlaybackEngine() {
  resetAutoPregen();
  state.audioToken += 1;
  state.playing = false;
  state.loadingAudio = false;
  state.finished = false;
  state.hasStarted = false;
  releaseCurrentAudio();
  stopPreview({ resume: false });
}

async function playIndex(index, { autoPlay = true } = {}) {
  if (!state.chunks.length) return;
  const targetIndex = Math.max(0, Math.min(Number(index) || 0, state.chunks.length - 1));
  const chunk = state.chunks[targetIndex];
  const voice = state.voice;
  const rate = state.settings.rate;
  const token = ++state.audioToken;

  // 取消可能正在进行的试听与旧音频
  if (state.previewPlaying) stopPreview({ resume: false });
  audio.pause();
  releaseCurrentAudio();

  state.currentIndex = targetIndex;
  state.hasStarted = true;
  state.finished = false;
  state.playing = false;
  state.loadingAudio = true;
  setStatus('正在合成语音…');
  updatePlayerUI();
  applyReadingHighlight(true);

  let blob;
  try {
    blob = await fetchAudioBlob(chunk.text, voice, rate);
  } catch (error) {
    if (token !== state.audioToken) return;
    state.loadingAudio = false;
    state.playing = false;
    const message = explainAudioError(error);
    setStatus(message, 'error');
    updatePlayerUI();
    return;
  }
  if (token !== state.audioToken) return;

  const url = URL.createObjectURL(blob);
  state.audioUrl = url;
  audio.src = url;
  state.loadingAudio = false;

  // 自动分批预生成后续段落：长文连续播放时无需每段等待实时合成。
  ensureAutoPregen();

  if (!autoPlay) {
    state.playing = false;
    setStatus('已合成，点击播放开始听');
    updatePlayerUI();
    return;
  }

  state.playing = true;
  setStatus('正在朗读');
  updatePlayerUI();
  try {
    await audio.play();
  } catch (error) {
    if (token !== state.audioToken) return;
    state.playing = false;
    if (error && error.name === 'AbortError') return;
    if (error && error.name === 'NotAllowedError') {
      setStatus('浏览器需要一次点击才能播放，请点击播放键', 'warn');
    } else {
      setStatus(`播放失败：${(error && error.message) || '未知错误'}`, 'error');
    }
    updatePlayerUI();
  }
}

function seekPausedTo(index) {
  if (!state.chunks.length) return;
  const target = Math.max(0, Math.min(index, state.chunks.length - 1));
  state.audioToken += 1;
  releaseCurrentAudio();
  state.playing = false;
  state.loadingAudio = false;
  state.finished = false;
  state.currentIndex = target;
  state.hasStarted = true;
  setStatus(state.chunks.length > 1 ? '已定位，点击播放从这一段开始' : '已定位，点击播放开始');
  updatePlayerUI();
  applyReadingHighlight(true);
}

async function togglePlay() {
  if (state.previewPlaying) stopPreview({ resume: false });
  if (!state.material || !state.chunks.length) return;

  if (state.loadingAudio) {
    state.audioToken += 1;
    releaseCurrentAudio();
    state.loadingAudio = false;
    state.playing = false;
    setStatus('已暂停');
    updatePlayerUI();
    return;
  }

  if (state.playing) {
    audio.pause();
    state.playing = false;
    setStatus('已暂停');
    updatePlayerUI();
    return;
  }

  const index = state.currentIndex < 0 ? 0 : state.currentIndex;
  const canReuse = Boolean(audio.src) && audio.readyState >= 2 && !audio.ended && !state.finished;
  if (canReuse) {
    state.hasStarted = true;
    state.playing = true;
    state.finished = false;
    setStatus('正在朗读');
    updatePlayerUI();
    try {
      await audio.play();
    } catch (error) {
      if (error && error.name === 'AbortError') return;
      state.playing = false;
      if (error && error.name === 'NotAllowedError') setStatus('浏览器需要一次点击才能播放，请再点一次播放键', 'warn');
      else setStatus(`播放失败：${(error && error.message) || '未知错误'}`, 'error');
      updatePlayerUI();
    }
    return;
  }

  await playIndex(state.finished ? 0 : index, { autoPlay: true });
}

function goPrev() {
  if (!state.chunks.length) return;
  if (state.previewPlaying) stopPreview({ resume: false });
  const active = state.playing || state.loadingAudio;
  if (active && audio.src && state.currentIndex >= 0 && audio.currentTime > 3) {
    audio.currentTime = 0;
    return;
  }
  if (state.currentIndex <= 0) return;
  const target = state.currentIndex - 1;
  if (active) playIndex(target, { autoPlay: true });
  else seekPausedTo(target);
}

function goNext() {
  if (!state.chunks.length) return;
  if (state.previewPlaying) stopPreview({ resume: false });
  if (state.currentIndex >= state.chunks.length - 1) return;
  const target = state.currentIndex + 1;
  if (state.playing || state.loadingAudio) playIndex(target, { autoPlay: true });
  else seekPausedTo(target);
}

function startFromBlock(blockIndex) {
  if (!state.chunks.length) return;
  let chunkIndex = state.chunks.findIndex((chunk) => chunk.blockIndex >= blockIndex);
  if (chunkIndex === -1) chunkIndex = state.chunks.length - 1;
  playIndex(chunkIndex, { autoPlay: true });
}

async function togglePreview() {
  if (state.previewPlaying) {
    stopPreview({ resume: true });
    return;
  }
  if (state.previewRunId && refs.previewVoiceBtn.disabled) return;

  const voice = state.voice;
  const rate = state.settings.rate;
  const sample = previewTextForVoice(voice);
  const runId = ++state.previewRunId;

  // 如果正文正在播放，先暂停正文，试听结束后继续。
  const wasPlaying = state.playing || state.loadingAudio;
  state.previewResume = wasPlaying;
  if (wasPlaying) {
    state.audioToken += 1;
    releaseCurrentAudio();
    state.playing = false;
    state.loadingAudio = false;
    state.finished = false;
    setStatus('正在试听音色…');
    updatePlayerUI();
  }

  refs.previewVoiceBtn.disabled = true;
  refs.previewVoiceBtn.classList.add('is-playing');
  if (refs.previewVoiceLabel) refs.previewVoiceLabel.textContent = '合成中';

  let blob;
  try {
    blob = await fetchAudioBlob(sample, voice, rate, { persist: false });
  } catch (error) {
    if (runId !== state.previewRunId) return;
    state.previewResume = false;
    stopPreview({ resume: false });
    const message = explainAudioError(error);
    setStatus(message, 'error');
    toast(message, 'error');
    updatePlayerUI();
    return;
  }
  if (runId !== state.previewRunId) return;

  if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
  state.previewUrl = URL.createObjectURL(blob);
  previewAudio.src = state.previewUrl;
  state.previewPlaying = true;
  refs.previewVoiceBtn.disabled = false;
  refs.previewVoiceBtn.classList.add('is-playing');
  refs.previewVoiceBtn.setAttribute('aria-label', '停止试听');
  if (refs.previewVoiceLabel) refs.previewVoiceLabel.textContent = '停止';
  try {
    await previewAudio.play();
  } catch (error) {
    if (runId !== state.previewRunId) return;
    stopPreview({ resume: false });
    const message = error && error.name === 'NotAllowedError' ? '浏览器暂时不允许播放，请再点一次试听。' : `试听失败：${(error && error.message) || '未知错误'}`;
    setStatus(message, 'error');
    toast(message, 'error');
    updatePlayerUI();
  }
}

// 音频事件
audio.addEventListener('ended', () => {
  if (state.loadingAudio) return;
  if (state.currentIndex + 1 < state.chunks.length) {
    playIndex(state.currentIndex + 1, { autoPlay: true });
    return;
  }
  state.playing = false;
  state.loadingAudio = false;
  state.finished = true;
  state.hasStarted = true;
  setStatus('已读完，可以切换译文或重新播放');
  updatePlayerUI();
});

audio.addEventListener('timeupdate', () => {
  if (state.loadingAudio) return;
  updateChunkInfo();
});

audio.addEventListener('durationchange', () => {
  if (state.loadingAudio) return;
  updateChunkInfo();
});

audio.addEventListener('error', () => {
  if (state.loadingAudio || !audio.src) return;
  state.playing = false;
  setStatus('音频播放出错，请重试或更换音色', 'error');
  updatePlayerUI();
});

previewAudio.addEventListener('ended', () => {
  stopPreview({ resume: true });
});

previewAudio.addEventListener('error', () => {
  if (!state.previewPlaying) return;
  stopPreview({ resume: false });
});

// ---------------------------------------------------------------------------
// 音色选择
// ---------------------------------------------------------------------------
function populateVoiceSelect(select, voices, selectedId) {
  if (!select) return;
  const groups = buildVoiceGroups(voices);
  const fragment = document.createDocumentFragment();
  groups.forEach((group) => {
    const optgroup = document.createElement('optgroup');
    optgroup.label = group.label;
    group.voices.forEach((voice) => {
      const option = document.createElement('option');
      option.value = voice.shortName;
      option.textContent = optionLabel(voice);
      optgroup.append(option);
    });
    fragment.append(optgroup);
  });
  select.replaceChildren(fragment);

  const wanted = selectedId || (select.options[0] && select.options[0].value) || '';
  if (wanted && !Array.from(select.options).some((option) => option.value === wanted)) {
    const optgroup = document.createElement('optgroup');
    optgroup.label = '当前音色';
    const option = document.createElement('option');
    option.value = wanted;
    option.textContent = wanted;
    optgroup.append(option);
    select.append(optgroup);
  }
  if (wanted) select.value = wanted;
}

function applyVoiceForCurrentSpeech({ restart = true } = {}) {
  const lang = currentSpeechLang();
  const desired = voiceForSpeechLang(lang);
  const changed = state.voice !== desired;
  state.voice = desired;
  populateVoiceSelect(refs.voiceSelect, state.voices, state.voice);
  updateReaderStatus();
  if (changed && restart) {
    if (state.playing || state.loadingAudio) playIndex(state.currentIndex, { autoPlay: true });
    else if (state.hasStarted && audio.src) playIndex(state.currentIndex, { autoPlay: false });
  }
}

async function onVoiceChange() {
  const nextVoice = refs.voiceSelect.value;
  if (!nextVoice || nextVoice === state.voice) return;
  if (state.previewPlaying) stopPreview({ resume: false });
  stopPreRead({ notify: false });
  resetAutoPregen();
  state.preReadError = null;
  state.voice = nextVoice;
  updateReaderStatus();
  // 记住手动选择（关闭自动切换后，下次打开沿用这个音色）
  state.settings.voice = nextVoice;
  saveSettings(state.settings).catch(() => {});

  if (state.playing || state.loadingAudio) {
    await playIndex(state.currentIndex, { autoPlay: true });
  } else if (state.hasStarted && audio.src && !state.finished) {
    await playIndex(state.currentIndex, { autoPlay: false });
  } else {
    updatePlayerUI();
  }
}

function rateLabel(rate) {
  return `${clampRate(rate).toFixed(2)}×`;
}

function onRateInput() {
  const rate = clampRate(refs.rateSlider.value);
  // 拖动过程中只更新界面上的显示与预计时长，松手后再真正切换语速并重新合成。
  setRangeFill(refs.rateSlider, ((rate - 0.5) / 1.5) * 100);
  refs.rateValue.textContent = rateLabel(rate);
  updateMaterialMeta(rate);
}

async function onRateChange() {
  const nextRate = clampRate(refs.rateSlider.value);
  const changed = Math.abs(nextRate - state.settings.rate) > 1e-9;
  if (changed) {
    stopPreRead({ notify: false });
    resetAutoPregen();
    state.preReadError = null;
  }
  state.settings.rate = nextRate;
  updateRateUI();
  updatePlayerUI();
  if (!changed) return;
  saveSettings(state.settings).catch(() => {});
  if (state.playing || state.loadingAudio) {
    await playIndex(state.currentIndex, { autoPlay: true });
  } else if (state.hasStarted && audio.src && !state.finished) {
    await playIndex(state.currentIndex, { autoPlay: false });
  } else {
    updatePlayerUI();
  }
}

// ---------------------------------------------------------------------------
// 朗读原文 / 译文切换与视图
// ---------------------------------------------------------------------------
async function switchReadSide(side, { autoPlay = false, silent = false, startBlockIndex = null } = {}) {
  if (side !== 'source' && side !== 'translation') return;
  if (side === 'translation' && !state.translation) {
    if (!silent) toast('还没有译文，先点「一键翻译」。', 'info');
    return;
  }
  if (state.readSide === side) return;

  const wasActive = autoPlay || state.playing || state.loadingAudio;
  stopPreRead({ notify: false });
  resetAutoPregen();
  state.preReadError = null;
  state.readSide = side;
  if (state.translation && state.translation.view !== 'bilingual') {
    state.translation.view = side === 'translation' ? 'translation' : 'source';
  }

  state.audioToken += 1;
  releaseCurrentAudio();
  state.playing = false;
  state.loadingAudio = false;
  state.finished = false;

  if (state.settings.autoVoice) {
    state.voice = voiceForSpeechLang(currentSpeechLang());
    populateVoiceSelect(refs.voiceSelect, state.voices, state.voice);
  }
  if (state.settings.autoRateByLanguage) {
    state.settings.rate = rateForSpeechLang(currentSpeechLang());
  }
  updateRateUI();

  rebuildChunks({ reset: true });
  renderReader();
  updateTranslationUI();
  updatePlayerUI();
  applyReadingHighlight(false);

  if (wasActive && state.chunks.length) {
    let startIndex = 0;
    if (startBlockIndex !== null && startBlockIndex !== undefined) {
      const found = state.chunks.findIndex((chunk) => chunk.blockIndex >= startBlockIndex);
      startIndex = found === -1 ? state.chunks.length - 1 : found;
    }
    setStatus(side === 'translation' ? '正在朗读译文' : '正在朗读原文');
    await playIndex(startIndex, { autoPlay: true });
  } else {
    setStatus(side === 'translation' ? '已切换到译文，点击播放开始听' : '已切换到原文，点击播放开始听');
    updatePlayerUI();
  }
}

function setTranslationView(view) {
  if (!state.translation) return;
  state.translation.view = view;
  const nextSide = view === 'bilingual' ? state.readSide : view === 'translation' ? 'translation' : 'source';
  if (nextSide !== state.readSide) {
    switchReadSide(nextSide, { autoPlay: state.playing || state.loadingAudio });
    return;
  }
  renderReader();
  updateTranslationUI();
  updatePlayerUI();
  applyReadingHighlight(false);
}

// ---------------------------------------------------------------------------
// 翻译控制
// ---------------------------------------------------------------------------
function engineChipForDisplay() {
  if (state.translation) {
    return { text: state.translation.engineLabel, ai: isAiProvider(state.translation.engine) };
  }
  return { text: defaultEngineChipLabel(state.settings), ai: isAiProvider(state.settings.provider) };
}

function updateTranslateProgress() {
  const progress = state.translateProgress || { done: 0, total: state.material ? getSourceBlocks().length : 0, phase: 'translating' };
  const total = Math.max(1, progress.total || 0);
  const done = Math.max(0, Math.min(progress.done || 0, total));
  const percent = Math.round((done / total) * 100);
  refs.translateProgressBar.value = percent;
  refs.translateProgressCount.textContent = `${done} / ${progress.total || 0} 段 · ${percent}%`;

  const downloading = state.translateDownloadPct !== null;
  if (downloading) {
    refs.translateProgressText.textContent = '正在准备内置翻译模型…';
    refs.translateDownloadHint.hidden = false;
    refs.translateDownloadHint.textContent = `语言包下载 ${Math.round(state.translateDownloadPct * 100)}%`;
  } else {
    refs.translateDownloadHint.hidden = true;
    refs.translateProgressText.textContent = done >= total && progress.phase !== 'done' ? '正在整理译文…' : '正在翻译…';
  }
}

function updateTranslationUI() {
  const m = state.material;
  const chip = engineChipForDisplay();
  refs.engineChip.textContent = chip.text;
  refs.engineChip.classList.toggle('is-ai', chip.ai);
  refs.targetLang.disabled = !m || state.translating;
  refs.readSideToggle.hidden = !(state.translation && !state.translating && state.chunks.length > 0);

  if (!m) {
    refs.translateIdle.hidden = false;
    refs.translateProgress.hidden = true;
    refs.translateDone.hidden = true;
    refs.translateBtn.disabled = true;
    refs.translateBtnLabel.textContent = '一键翻译';
    refs.translateNotice.hidden = true;
    return;
  }

  refs.targetLang.value = state.target;

  if (state.translating) {
    refs.translateIdle.hidden = true;
    refs.translateDone.hidden = true;
    refs.translateProgress.hidden = false;
    refs.translateBtn.disabled = true;
    updateTranslateProgress();
  } else {
    refs.translateProgress.hidden = true;
    refs.translateProgressBar.value = 0;
    refs.translateDownloadHint.hidden = true;
    if (state.translation) {
      refs.translateIdle.hidden = true;
      refs.translateDone.hidden = false;
      refs.translateBtn.disabled = false;
      refs.translateDone.querySelectorAll('.view-btn').forEach((btn) => {
        const active = btn.dataset.view === state.translation.view;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    } else {
      refs.translateIdle.hidden = false;
      refs.translateDone.hidden = true;
      refs.translateBtn.disabled = false;
      refs.translateBtnLabel.textContent = state.translateError ? '重试翻译' : '一键翻译';
    }
  }

  // 提示条：错误优先，其次是自动兜底说明
  let notice = null;
  if (!state.translating) {
    if (state.translateError) notice = { tone: 'error', text: state.translateError };
    else if (state.translation && state.translation.notice) notice = { tone: 'info', text: state.translation.notice };
  }
  if (notice) {
    refs.translateNotice.hidden = false;
    refs.translateNotice.className = `inline-notice ${notice.tone}`;
    refs.translateNotice.textContent = notice.text;
  } else {
    refs.translateNotice.hidden = true;
  }
}

function abortTranslation({ silent = true } = {}) {
  if (!state.translating && !state.translateController) return;
  state.translateRunId += 1;
  if (state.translateController) {
    try {
      state.translateController.abort();
    } catch (error) {
      // 忽略
    }
  }
  state.translateController = null;
  state.translating = false;
  state.translateProgress = null;
  state.translateDownloadPct = null;
  if (silent) state.translateError = null;
}

function cancelTranslation() {
  if (!state.translating) return;
  abortTranslation({ silent: true });
  state.translateError = null;
  toast('已取消翻译');
  updateTranslationUI();
  updatePlayerUI();
}

const translationCache = {
  get(key) {
    const entry = state.cache[key];
    if (entry && typeof entry.v === 'string' && Date.now() - (entry.t || 0) < CACHE_TTL_MS) return entry.v;
    return undefined;
  },
  set(key, value) {
    state.cache[key] = { v: value, t: Date.now() };
    scheduleCacheSave();
  }
};

function scheduleCacheSave() {
  window.clearTimeout(cacheSaveTimer);
  cacheSaveTimer = window.setTimeout(async () => {
    try {
      state.cache = await saveTranslationCache(state.cache);
    } catch (error) {
      console.warn('[声译] 保存翻译缓存失败：', error);
    }
  }, 500);
}

function validateTranslationConfig(settings) {
  if (settings.provider === 'openai') {
    if (!settings.openai.baseUrl) return '还没有配置 AI 接口地址，请先在设置里填写 Base URL。';
    if (!parseHttpUrl(settings.openai.baseUrl)) return 'AI 接口地址格式不正确，需以 http:// 或 https:// 开头。';
    if (!settings.openai.model) return '还没有配置模型名称，请先在设置里填写 Model。';
  }
  return null;
}

async function startTranslation({ force = false } = {}) {
  if (!state.material || state.translating) return;
  // 只翻译当前同语言段；混合语言素材的其他语言段不参与，避免混读与无效请求。
  const blocks = getSourceBlocks();
  const texts = blocks.map((block) => block.text);
  if (!texts.length) return;

  const configError = validateTranslationConfig(state.settings);
  if (configError) {
    state.translateError = configError;
    updateTranslationUI();
    toast('请先完善翻译引擎配置', 'error');
    return;
  }

  if (languageByCode(state.target).speech === getSourceSpeechLang()) {
    state.translateError = `原文已经是${languageByCode(state.target).label}，请切换目标语言后再翻译。`;
    updateTranslationUI();
    return;
  }

  const controller = new AbortController();
  const runId = ++state.translateRunId;
  const snapshot = normalizeSettings({ ...state.settings, openai: { ...state.settings.openai } });
  const materialRef = state.material;
  const target = state.target;

  state.translating = true;
  state.translateController = controller;
  state.translateError = null;
  state.translateProgress = { done: 0, total: texts.length, phase: 'translating' };
  state.translateDownloadPct = null;
  updateTranslationUI();

  try {
    const result = await translateUnits(texts, {
      target,
      settings: snapshot,
      signal: controller.signal,
      cache: force ? null : translationCache,
      onProgress: (progress) => {
        if (runId !== state.translateRunId) return;
        state.translateProgress = progress;
        updateTranslateProgress();
      },
      onDownload: (loaded) => {
        if (runId !== state.translateRunId) return;
        state.translateDownloadPct = loaded >= 0.999 ? null : loaded;
        updateTranslateProgress();
      }
    });
    if (runId !== state.translateRunId) return;
    if (state.material !== materialRef) return;

    state.translating = false;
    state.translateController = null;
    state.translateProgress = null;
    state.translateDownloadPct = null;
    state.translateError = null;
    state.translation = {
      target: result.target,
      translations: result.translations,
      engine: result.engine,
      engineLabel: result.engineLabel,
      notice: result.notice || null,
      view: 'bilingual'
    };

    if (snapshot.autoReadTranslation) {
      stopPreRead({ notify: false });
      resetAutoPregen();
      state.preReadError = null;
      state.readSide = 'translation';
      if (state.settings.autoVoice) {
        state.voice = voiceForSpeechLang(currentSpeechLang());
        populateVoiceSelect(refs.voiceSelect, state.voices, state.voice);
      }
      if (state.settings.autoRateByLanguage) {
        state.settings.rate = rateForSpeechLang(currentSpeechLang());
        updateRateUI();
      }
      state.audioToken += 1;
      releaseCurrentAudio();
      state.playing = false;
      state.loadingAudio = false;
      state.finished = false;
      rebuildChunks({ reset: true });
      renderReader();
      updateTranslationUI();
      updatePlayerUI();
      applyReadingHighlight(false);
      toast(`翻译完成 · ${result.engineLabel}`, 'success');
      if ((state.playing || state.loadingAudio) && state.chunks.length) {
        setStatus('翻译完成，正在朗读译文');
        await playIndex(0, { autoPlay: true });
      } else {
        setStatus('翻译完成，点击播放开始听译文');
        updatePlayerUI();
      }
      return;
    }

    // 默认：保留当前朗读状态（通常是原文），只把译文渲染进阅读区
    renderReader();
    updateTranslationUI();
    updatePlayerUI();
    applyReadingHighlight(false);
    toast(`翻译完成 · ${result.engineLabel}`, 'success');
  } catch (error) {
    if (runId !== state.translateRunId) return;
    state.translating = false;
    state.translateController = null;
    state.translateProgress = null;
    state.translateDownloadPct = null;
    if (isAbortError(error)) {
      state.translateError = null;
      updateTranslationUI();
      updatePlayerUI();
      return;
    }
    const message = error instanceof TranslationError
      ? error.message
      : (error && error.message) || '翻译失败，请稍后重试。';
    state.translateError = message;
    updateTranslationUI();
    updatePlayerUI();
    toast('翻译失败，详情见上方提示', 'error');
  }
}

async function copyTranslation() {
  if (!state.translation || !state.material) return;
  const translatedBlocks = getSourceBlocks().map((block, index) => ({
    type: block.type,
    text: state.translation.translations[index] || ''
  }));
  const text = blocksToText(translatedBlocks);
  try {
    await navigator.clipboard.writeText(text);
    toast('已复制译文', 'success');
  } catch (error) {
    try {
      const helper = document.createElement('textarea');
      helper.value = text;
      helper.setAttribute('readonly', '');
      helper.className = 'visually-hidden';
      document.body.append(helper);
      helper.select();
      const ok = document.execCommand('copy');
      helper.remove();
      if (ok) toast('已复制译文', 'success');
      else throw new Error('copy failed');
    } catch (fallbackError) {
      toast('复制失败，请手动选择译文复制。', 'error');
    }
  }
}

// ---------------------------------------------------------------------------
// 载入素材：页面 / 选区 / 粘贴
// ---------------------------------------------------------------------------
function abortCurrentWork() {
  abortTranslation({ silent: true });
  stopPreRead({ notify: false });
  stopPlaybackEngine();
  state.preReadError = null;
  state.preReadRun = null;
}

function setMaterial(material, { source, autoPlay = false } = {}) {
  if (!material || !material.blocks.length) {
    toast('没有可朗读的内容。', 'error');
    return;
  }
  abortCurrentWork();
  state.material = material;
  state.translation = null;
  state.translateError = null;
  state.readSide = 'source';
  state.sourceLangFilter = initialSourceLangFilter(material);
  state.target = autoTargetForSource(getSourceSpeechLang());
  state.emptyInfo = null;

  if (state.settings.autoVoice) {
    state.voice = voiceForSpeechLang(getSourceSpeechLang());
  }
  if (state.settings.autoRateByLanguage) {
    state.settings.rate = rateForSpeechLang(getSourceSpeechLang());
  }
  updateRateUI();
  populateVoiceSelect(refs.voiceSelect, state.voices, state.voice);
  rebuildChunks({ reset: true });
  renderReader();
  updateMaterialHeader();
  updateTranslationUI();
  updatePlayerUI();
  applyReadingHighlight(false);
  setStatus('已就绪，点击播放开始听');
  updatePlayerUI();
  schedulePageChangeCheck();

  if (autoPlay && state.chunks.length) {
    playIndex(0, { autoPlay: true });
  }
  if (source === 'selection') refs.mainScroll.scrollTo({ top: 0, behavior: reduceMotion.matches ? 'auto' : 'smooth' });
}

async function getActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab || null;
  } catch (error) {
    return null;
  }
}

function isRestrictedUrl(url) {
  const value = String(url || '');
  if (!value) return true;
  if (/^(chrome|edge|about|chrome-extension|moz-extension|devtools|view-source|data|javascript):/i.test(value)) return true;
  if (/chromewebstore\.google\.com|chrome\.google\.com\/webstore/i.test(value)) return true;
  return false;
}

function describeExtractError(error, tab) {
  const message = String((error && error.message) || error || '');
  const url = String((tab && tab.url) || '');
  if (/chromewebstore\.google\.com|chrome\.google\.com\/webstore/i.test(url)) {
    return '扩展商店页面不允许被读取，请换一个普通文章页；也可以复制文字后点「粘贴」。';
  }
  if (/^(chrome|edge|about|chrome-extension|devtools|view-source):/i.test(url)) {
    return '浏览器内置页面不允许扩展读取正文。请切换到普通文章页，或把文字粘贴进来。';
  }
  if (/^file:/i.test(url)) {
    return '无法读取本地文件页面。请在扩展详情页打开「允许访问文件网址」，或直接复制内容后点「粘贴」。';
  }
  if (/\.pdf($|[?#])/i.test(url) || /PDF/i.test(message)) {
    return 'Chrome 内置 PDF 阅读器中的内容暂时无法直接提取，请复制 PDF 文字后点「粘贴」，或选中文字后使用右键菜单。';
  }
  if (/Cannot access contents|Missing host permission|must request permission|Cannot access a chrome/i.test(message)) {
    return '当前页面不允许扩展读取，可能受站点权限限制。请换一个普通网页，或复制文字后点「粘贴」。';
  }
  if (/Could not establish connection|Receiving end does not exist/i.test(message)) {
    return '页面还没准备好或刚刚刷新，请稍等片刻再点一次「重试提取」。';
  }
  if (/No tab with id|Frame with ID .* was removed|tab was closed/i.test(message)) {
    return '标签页已关闭或正在跳转，请回到文章页后重试。';
  }
  if (message && message.length < 160) return message;
  return '没有读取到正文。可以试试选中文字后点「读选中」，或复制文字后点「粘贴」。';
}

async function extractFromActiveTab(preferSelection, preferredTabId = null) {
  let tab = null;
  if (preferredTabId !== null && preferredTabId !== undefined) {
    try {
      tab = await chrome.tabs.get(Number(preferredTabId));
    } catch (error) {
      tab = null;
    }
    if (!tab) {
      const error = new Error('Tab not found');
      error.userMessage = '原来要提取的页面已经关闭，请切回文章页后再点「提取本页」。';
      throw error;
    }
  } else {
    tab = await getActiveTab();
  }
  if (!tab || typeof tab.id !== 'number') {
    const error = new Error('没有找到当前标签页');
    error.userMessage = '没有找到当前标签页，请切回文章页后重试。';
    throw error;
  }
  if (isRestrictedUrl(tab.url)) {
    const error = new Error('RESTRICTED_PAGE');
    error.userMessage = describeExtractError(new Error('RESTRICTED_PAGE'), tab);
    error.tab = tab;
    throw error;
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content/extractor.js'] });
    const response = await chrome.tabs.sendMessage(tab.id, { type: 'VB_EXTRACT', preferSelection: Boolean(preferSelection) });
    return { tab, response };
  } catch (error) {
    const wrapped = new Error(error && error.message ? error.message : String(error));
    wrapped.userMessage = describeExtractError(error, tab);
    wrapped.tab = tab;
    throw wrapped;
  }
}

function updateExtractControls() {
  const busy = state.extracting;
  refs.extractBtn.disabled = busy;
  refs.selectionBtn.disabled = busy;
  refs.emptyExtractBtn.disabled = busy;
  const extractLabel = refs.extractBtn.querySelector('span');
  if (extractLabel) extractLabel.textContent = busy && state.extractingSource === 'page' ? '提取中…' : '提取本页';
  const selectionLabel = refs.selectionBtn.querySelector('span');
  if (selectionLabel) selectionLabel.textContent = state.extractingSource === 'selection' && busy ? '读取中…' : '读选中';
}

async function loadPageMaterial({ autoPlay = false, fromEmpty = false, tabId = null, preferSelection = false } = {}) {
  if (state.extracting) return false;
  state.extracting = true;
  state.extractingSource = preferSelection ? 'selection' : 'page';
  updateExtractControls();
  const hadMaterial = Boolean(state.material);
  if (!hadMaterial || fromEmpty) {
    showReaderLoading();
    updateMaterialHeader();
  }

  try {
    let { tab, response } = await extractFromActiveTab(preferSelection, tabId);
    // 没有选区时，「有选中读选中、没选中读正文」自动回退到整页正文。
    let usedSelection = preferSelection && Boolean(response && response.ok && response.source === 'selection');
    if (preferSelection && response && !response.ok && response.code === 'NO_SELECTION') {
      usedSelection = false;
      state.extractingSource = 'page';
      updateExtractControls();
      ({ tab, response } = await extractFromActiveTab(false, tabId));
    }
    if (!response || !response.ok) {
      const error = new Error((response && response.message) || '没有识别到足够的正文内容');
      error.userMessage = response && response.code === 'NO_SELECTION'
        ? '请先在页面上选中一段文字，再点「读选中」；或者直接点「提取本页」。'
        : (response && response.message) || '没有识别到足够的正文内容。可以选中文字后点「读选中」，或把文字粘贴进来。';
      throw error;
    }
    const source = usedSelection ? 'selection' : 'page';
    const material = materialFromExtractor(response, source, tab);
    if (!material.blocks.length) {
      const error = new Error('提取结果为空');
      error.userMessage = '没有识别到正文。可以选中文字后点「读选中」，或把文字粘贴进来。';
      throw error;
    }
    state.extracting = false;
    state.extractingSource = null;
    updateExtractControls();
    setMaterial(material, { source, autoPlay });
    return true;
  } catch (error) {
    state.extracting = false;
    state.extractingSource = null;
    updateExtractControls();
    const userMessage = (error && error.userMessage) || describeExtractError(error, error && error.tab);
    if (!state.material) {
      showEmptyState('error', '这个页面暂时读不了', userMessage);
      updateMaterialHeader();
    } else {
      if (fromEmpty) renderReader();
      toast(userMessage, 'error');
    }
    updateTranslationUI();
    updatePlayerUI();
    return false;
  }
}

async function loadSelectionMaterial({ autoPlay = true } = {}) {
  if (state.extracting) return false;
  state.extracting = true;
  state.extractingSource = 'selection';
  updateExtractControls();
  try {
    const { tab, response } = await extractFromActiveTab(true);
    if (!response || !response.ok) {
      const message = response && response.code === 'NO_SELECTION'
        ? '还没有选中文字。请先在网页里用鼠标选中一段内容，再点「读选中」。'
        : (response && response.message) || '读取选中内容失败，请重试。';
      throw Object.assign(new Error(message), { userMessage: message });
    }
    const material = materialFromExtractor(response, 'selection', tab);
    if (!material.blocks.length) throw Object.assign(new Error('选中内容为空'), { userMessage: '选中的内容没有可朗读的文字。' });
    state.extracting = false;
    state.extractingSource = null;
    updateExtractControls();
    setMaterial(material, { source: 'selection', autoPlay });
    return true;
  } catch (error) {
    state.extracting = false;
    state.extractingSource = null;
    updateExtractControls();
    toast((error && error.userMessage) || (error && error.message) || '读取选中内容失败，请重试。', 'error');
    return false;
  }
}

// ---------------------------------------------------------------------------
// 页面切换提示
// ---------------------------------------------------------------------------
function schedulePageChangeCheck() {
  window.clearTimeout(pageCheckTimer);
  pageCheckTimer = window.setTimeout(async () => {
    const m = state.material;
    if (!m || m.source !== 'page' || m.tabId == null) {
      refs.pageChangeBar.hidden = true;
      return;
    }
    const tab = await getActiveTab();
    const changed = !tab || tab.id !== m.tabId || comparableUrl(tab.url) !== comparableUrl(m.url);
    refs.pageChangeBar.hidden = !changed;
  }, 320);
}

// ---------------------------------------------------------------------------
// 粘贴文本
// ---------------------------------------------------------------------------
function updatePasteCounter() {
  const raw = refs.pasteTextarea.value;
  const chars = raw.replace(/\s+/g, '').length;
  refs.pasteCount.textContent = `${formatCount(chars)} 字符`;
  refs.pasteConfirmBtn.disabled = raw.trim().length === 0;
}

function showPasteError(message) {
  if (!message) {
    refs.pasteError.hidden = true;
    refs.pasteError.textContent = '';
    refs.pasteTextarea.classList.remove('field-error');
    return;
  }
  refs.pasteError.hidden = false;
  refs.pasteError.className = 'inline-notice error';
  refs.pasteError.textContent = message;
  refs.pasteTextarea.classList.add('field-error');
}

function openPasteDialog() {
  showPasteError('');
  refs.pasteTextarea.value = '';
  updatePasteCounter();
  refs.pasteDialog.showModal();
  window.setTimeout(() => refs.pasteTextarea.focus(), 30);
}

function confirmPaste() {
  const raw = refs.pasteTextarea.value.trim();
  if (!raw) {
    showPasteError('请先粘贴或输入要朗读、翻译的文字。');
    refs.pasteTextarea.focus();
    return;
  }
  const blocks = parsePastedText(raw);
  if (!blocks.length) {
    showPasteError('没有解析出可朗读的文字，请检查内容后重试。');
    return;
  }

  let title = '粘贴的文本';
  let bodyBlocks = blocks;
  if (blocks[0].type === 'h1' && blocks[0].text.length <= 80) {
    title = blocks[0].text;
    bodyBlocks = blocks.slice(1);
    if (!bodyBlocks.length) bodyBlocks = [{ type: 'p', text: title }];
  }

  const material = makeMaterial({
    source: 'paste',
    title,
    url: '',
    site: '粘贴素材',
    blocks: bodyBlocks
  });
  refs.pasteDialog.close('ok');
  setMaterial(material, { source: 'paste', autoPlay: false });
  toast(`已载入 ${formatCount(material.chars)} 字符，点击播放开始听`, 'success');
}

// ---------------------------------------------------------------------------
// 设置对话框
// ---------------------------------------------------------------------------
function setSecretVisibility(visible) {
  refs.aiApiKey.type = visible ? 'text' : 'password';
  refs.aiKeyToggle.setAttribute('aria-pressed', visible ? 'true' : 'false');
  refs.aiKeyToggle.setAttribute('aria-label', visible ? '隐藏 API Key' : '显示 API Key');
  refs.aiKeyToggle.title = visible ? '隐藏 API Key' : '显示 API Key';
  refs.aiKeyEye.setAttribute('href', visible ? '#i-eye-off' : '#i-eye');
}

function switchSettingsTab(tabId, { focus = false } = {}) {
  if (!['voice', 'translate', 'notion', 'general'].includes(tabId)) tabId = 'voice';
  state.activeSettingsTab = tabId;
  refs.tabs.forEach((tab) => {
    const active = tab.id === `tab-${tabId}`;
    tab.setAttribute('aria-selected', active ? 'true' : 'false');
    tab.tabIndex = active ? 0 : -1;
    if (active && focus) tab.focus();
  });
  Object.entries(refs.panels).forEach(([key, panel]) => {
    panel.hidden = key !== tabId;
  });
}

function showSettingsError(message, fieldEl = null, tabId = null) {
  if (tabId) switchSettingsTab(tabId);
  if (!message) {
    refs.settingsError.hidden = true;
    refs.settingsError.textContent = '';
    refs.settingsDialog.querySelectorAll('.field-error').forEach((el) => el.classList.remove('field-error'));
    return;
  }
  refs.settingsError.hidden = false;
  refs.settingsError.className = 'inline-notice error';
  refs.settingsError.textContent = message;
  refs.settingsDialog.querySelectorAll('.field-error').forEach((el) => el.classList.remove('field-error'));
  if (fieldEl) {
    fieldEl.classList.add('field-error');
    try {
      fieldEl.scrollIntoView({ block: 'center', behavior: reduceMotion.matches ? 'auto' : 'smooth' });
    } catch (error) {
      // 忽略
    }
    window.setTimeout(() => fieldEl.focus({ preventScroll: true }), 30);
  }
  try {
    refs.settingsError.scrollIntoView({ block: 'nearest' });
  } catch (error) {
    // 忽略
  }
}

function hideResult(el) {
  el.hidden = true;
  el.textContent = '';
}

function showResult(el, tone, text) {
  el.hidden = false;
  el.className = `inline-notice ${tone}`;
  el.textContent = text;
}

/** 通过 registerProvider() 注册的自定义引擎，自动追加到「翻译方式」列表里。 */
function renderCustomProviderCards() {
  refs.providerList.querySelectorAll('.provider-card.is-custom').forEach((card) => card.remove());
  const builtinIds = new Set(['auto', 'builtin', 'mymemory', 'openai']);
  getRegisteredProviders()
    .filter((provider) => !builtinIds.has(provider.id))
    .forEach((provider) => {
      const card = document.createElement('label');
      card.className = 'provider-card is-custom';

      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'provider';
      input.value = provider.id;

      const copy = document.createElement('span');
      copy.className = 'provider-copy';
      const name = document.createElement('span');
      name.className = 'provider-name';
      name.textContent = provider.label || provider.id;
      const desc = document.createElement('span');
      desc.className = 'provider-desc';
      desc.textContent = provider.description || '自定义翻译引擎（通过 registerProvider 注册）';
      copy.append(name, desc);
      card.append(input, copy);
      refs.providerList.append(card);
    });
}

function populatePresetSelect() {
  const fragment = document.createDocumentFragment();
  AI_PRESETS.forEach((preset) => {
    const option = document.createElement('option');
    option.value = preset.id;
    option.textContent = preset.label;
    fragment.append(option);
  });
  refs.aiPreset.replaceChildren(fragment);
}

function syncPresetHint() {
  const preset = AI_PRESETS.find((item) => item.id === refs.aiPreset.value) || AI_PRESETS[0];
  refs.aiPresetHint.textContent = `${preset.hint}。选择预设会填入接口地址与示例模型名，均可手动修改。`;
}

function syncPresetFromFields() {
  const base = refs.aiBaseUrl.value.trim().replace(/\/+$/, '');
  const model = refs.aiModel.value.trim();
  const matched = AI_PRESETS.find((preset) => preset.id !== 'custom' && preset.baseUrl.replace(/\/+$/, '') === base && preset.model === model);
  refs.aiPreset.value = matched ? matched.id : 'custom';
  syncPresetHint();
}

function applyPresetToFields() {
  const preset = AI_PRESETS.find((item) => item.id === refs.aiPreset.value);
  if (preset && preset.id !== 'custom') {
    refs.aiBaseUrl.value = preset.baseUrl;
    refs.aiModel.value = preset.model;
  }
  syncPresetHint();
}

function populateScopedVoiceSelect(select, scope, selected) {
  const filtered = state.voices.filter((voice) => (scope === 'zh' ? voice.locale.startsWith('zh') : voice.locale.startsWith('en')));
  populateVoiceSelect(select, filtered, selected);
}

function updateCatalogInfo() {
  if (state.voiceCatalogFetchedAt) {
    refs.refreshVoicesLabel.textContent = '刷新完整音色库';
    refs.voiceCatalogInfo.textContent = `已加载 ${state.voices.length} 个音色，完整音色库已缓存到本机。`;
  } else {
    refs.refreshVoicesLabel.textContent = '加载完整音色库';
    refs.voiceCatalogInfo.textContent = `当前使用 ${CURATED_VOICES.length} 个常用音色；连接语音服务后可加载 300+ 在线音色。`;
  }
}

function updateProviderUI() {
  const checked = refs.providerList.querySelector('input[name="provider"]:checked');
  const provider = checked ? checked.value : 'auto';
  refs.aiConfig.hidden = provider !== 'openai';
}

function countCacheEntries() {
  const now = Date.now();
  return Object.values(state.cache).filter((entry) => entry && typeof entry.v === 'string' && now - (entry.t || 0) < CACHE_TTL_MS).length;
}

function updateCacheInfo() {
  const count = countCacheEntries();
  refs.cacheInfo.textContent = count ? `已缓存 ${count} 条译文结果（最多保留 400 条，14 天过期）` : '尚无缓存。翻译过的段落会缓存在本机，重复翻译不再消耗额度。';
  refs.clearCacheBtn.disabled = count === 0;
}

function setNotionTokenVisibility(visible) {
  refs.notionTokenInput.type = visible ? 'text' : 'password';
  refs.notionTokenToggle.setAttribute('aria-pressed', visible ? 'true' : 'false');
  refs.notionTokenToggle.setAttribute('aria-label', visible ? '隐藏 Notion Token' : '显示 Notion Token');
  refs.notionTokenToggle.title = visible ? '隐藏 Notion Token' : '显示 Notion Token';
  refs.notionTokenEye.setAttribute('href', visible ? '#i-eye-off' : '#i-eye');
}

function fillLanguageRateControls(settings) {
  LANG_RATE_KEYS.forEach((lang) => {
    const input = refs.langRateInputs[lang];
    const output = refs.langRateOutputs[lang];
    if (!input) return;
    const value = clampRate(settings.languageRates && settings.languageRates[lang] !== undefined ? settings.languageRates[lang] : settings.rate);
    input.value = String(value);
    setRangeFill(input, ((value - 0.5) / 1.5) * 100);
    if (output) output.textContent = rateLabel(value);
  });
}

function onLanguageRateInput(lang) {
  const input = refs.langRateInputs[lang];
  const output = refs.langRateOutputs[lang];
  if (!input) return;
  const value = clampRate(input.value);
  setRangeFill(input, ((value - 0.5) / 1.5) * 100);
  if (output) output.textContent = rateLabel(value);
}

function readLanguageRatesFromForm() {
  const rates = {};
  LANG_RATE_KEYS.forEach((lang) => {
    rates[lang] = clampRate(refs.langRateInputs[lang] ? refs.langRateInputs[lang].value : state.settings.rate);
  });
  return rates;
}

function currentNotionTargetTypeFromForm() {
  const checked = refs.notionTargetList.querySelector('input[name="notion-target"]:checked');
  return checked && checked.value === 'page' ? 'page' : 'database';
}

function updateNotionTargetUI() {
  const type = currentNotionTargetTypeFromForm();
  refs.notionTargetLabel.textContent = type === 'page' ? '页面链接或 ID' : '数据库链接或 ID';
  refs.notionTargetInput.placeholder = type === 'page' ? '粘贴 Notion 页面链接或 32 位 ID' : '粘贴 Notion 数据库链接或 32 位 ID';
  refs.notionCreateDbBtn.hidden = type === 'page';
}

function notionConfigured(settings = state.settings) {
  return Boolean(settings.notion && settings.notion.token && normalizeNotionId(settings.notion.targetId));
}

function fillSettingsForm() {
  const s = state.settings;
  showSettingsError(null);
  hideResult(refs.bridgeTestResult);
  hideResult(refs.aiTestResult);
  refs.bridgeUrlInput.value = s.bridgeUrl;
  populateScopedVoiceSelect(refs.settingVoiceZh, 'zh', s.voiceZh);
  populateScopedVoiceSelect(refs.settingVoiceEn, 'en', s.voiceEn);
  refs.settingAutoVoice.checked = s.autoVoice;
  refs.settingAutoRate.checked = s.autoRateByLanguage;
  fillLanguageRateControls(s);
  refs.settingAutoPregen.checked = s.autoPregen;

  hideResult(refs.notionTestResult);
  refs.notionTokenInput.value = s.notion.token || '';
  refs.notionTokenInput.type = 'password';
  setNotionTokenVisibility(false);
  const notionTargetInput = refs.notionTargetList.querySelector(`input[name="notion-target"][value="${s.notion.targetType}"]`);
  if (notionTargetInput) notionTargetInput.checked = true;
  refs.notionTargetInput.value = s.notion.targetId || '';
  refs.notionDefaultAudio.checked = s.notion.attachAudio !== false;
  updateNotionTargetUI();

  const providerInput = refs.providerList.querySelector(`input[name="provider"][value="${s.provider}"]`)
    || refs.providerList.querySelector('input[name="provider"][value="auto"]');
  if (providerInput) providerInput.checked = true;
  updateProviderUI();

  refs.aiPreset.value = s.openai.presetId || 'openai';
  refs.aiBaseUrl.value = s.openai.baseUrl || '';
  refs.aiModel.value = s.openai.model || '';
  refs.aiApiKey.value = s.openai.apiKey || '';
  refs.aiApiKey.type = 'password';
  setSecretVisibility(false);
  refs.aiTemperature.value = String(s.openai.temperature);
  refs.aiTemperatureValue.textContent = Number(s.openai.temperature).toFixed(1);
  setRangeFill(refs.aiTemperature, ((Number(s.openai.temperature) - 0) / 1) * 100);
  refs.aiCustomPrompt.value = s.customPrompt || '';
  syncPresetHint();

  refs.settingAutoExtract.checked = s.autoExtract;
  refs.settingAutoReadTranslation.checked = s.autoReadTranslation;
  updateCacheInfo();
  updateAudioCacheInfo();
  updateCatalogInfo();
}

function openSettings(tabId = 'voice') {
  if (aiTestController) {
    aiTestController.abort();
    aiTestController = null;
    refs.testAiBtn.disabled = false;
    refs.testAiBtn.textContent = '测试模型连接';
  }
  populatePresetSelect();
  renderCustomProviderCards();
  fillSettingsForm();
  switchSettingsTab(tabId);
  refs.settingsDialog.showModal();
}

function readOpenAIFieldsFromForm() {
  return {
    presetId: refs.aiPreset.value,
    baseUrl: refs.aiBaseUrl.value.trim(),
    apiKey: refs.aiApiKey.value.trim(),
    model: refs.aiModel.value.trim(),
    temperature: Number(refs.aiTemperature.value)
  };
}

async function testBridgeFromForm() {
  const raw = refs.bridgeUrlInput.value.trim();
  if (raw && !parseHttpUrl(raw)) {
    showResult(refs.bridgeTestResult, 'error', '地址格式不正确，需以 http:// 或 https:// 开头，例如 http://127.0.0.1:8765');
    return;
  }
  const url = normalizeBridgeUrl(raw || state.settings.bridgeUrl);
  refs.testBridgeBtn.disabled = true;
  refs.testBridgeBtn.textContent = '测试中…';
  const result = await probeBridge(url);
  refs.testBridgeBtn.disabled = false;
  refs.testBridgeBtn.textContent = '测试连接';
  if (result.ok) {
    const data = result.data || {};
    const cache = data.cache ? `已缓存 ${data.cache.entries || 0} 段音频` : '';
    showResult(refs.bridgeTestResult, 'success', `连接成功 · Edge TTS ${data.edge_tts || '未知版本'}${cache ? ' · ' + cache : ''}`);
  } else {
    showResult(refs.bridgeTestResult, 'error', `连接失败：${result.error}。请确认已运行 scripts/start-bridge.command，且地址与端口一致。`);
  }
}

async function testAiFromForm() {
  if (aiTestController) {
    aiTestController.abort();
    aiTestController = null;
  }
  hideResult(refs.aiTestResult);
  const openai = readOpenAIFieldsFromForm();
  if (!openai.baseUrl) {
    showResult(refs.aiTestResult, 'error', '请先填写 Base URL。');
    return;
  }
  if (!parseHttpUrl(openai.baseUrl)) {
    showResult(refs.aiTestResult, 'error', 'Base URL 需以 http:// 或 https:// 开头。');
    return;
  }
  if (!openai.model) {
    showResult(refs.aiTestResult, 'error', '请先填写模型名称。');
    return;
  }

  const controller = new AbortController();
  aiTestController = controller;
  refs.testAiBtn.disabled = true;
  refs.testAiBtn.textContent = '测试中…';
  showResult(refs.aiTestResult, 'info', '正在连接模型并试译一句英文…');

  const tempSettings = normalizeSettings({
    ...state.settings,
    provider: 'openai',
    customPrompt: refs.aiCustomPrompt.value,
    openai
  });
  try {
    const result = await testTranslation(tempSettings, 'zh-CN', controller.signal);
    if (controller.signal.aborted) return;
    showResult(refs.aiTestResult, 'success', `连接成功 · ${result.engineLabel} 返回：${clip(result.translations[0], 90)}`);
  } catch (error) {
    if (isAbortError(error) || controller.signal.aborted) return;
    showResult(refs.aiTestResult, 'error', (error && error.message) || '连接失败，请检查配置。');
  } finally {
    if (aiTestController === controller) {
      aiTestController = null;
      refs.testAiBtn.disabled = false;
      refs.testAiBtn.textContent = '测试模型连接';
    }
  }
}

async function refreshVoiceCatalog() {
  if (refs.refreshVoicesBtn.disabled) return;
  const raw = refs.bridgeUrlInput.value.trim();
  const base = normalizeBridgeUrl(parseHttpUrl(raw) ? raw : state.settings.bridgeUrl);
  refs.refreshVoicesBtn.disabled = true;
  refs.refreshVoicesLabel.textContent = '正在加载…';
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(`${base}/voices?refresh=1`, { signal: controller.signal, cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (!data || data.ok !== true || !Array.isArray(data.voices) || !data.voices.length) {
      throw new Error((data && data.message) || '音色列表为空');
    }
    const saved = await saveVoiceCatalog(data.voices);
    state.voiceCatalogFetchedAt = saved.fetchedAt;
    const merged = mergeCatalog(data.voices);
    const previousVoice = state.voice;
    state.voices = merged;
    populateVoiceSelect(refs.voiceSelect, state.voices, previousVoice);
    populateScopedVoiceSelect(refs.settingVoiceZh, 'zh', refs.settingVoiceZh.value || state.settings.voiceZh);
    populateScopedVoiceSelect(refs.settingVoiceEn, 'en', refs.settingVoiceEn.value || state.settings.voiceEn);
    updateCatalogInfo();
    updateReaderStatus();
    toast(`已加载 ${data.voices.length} 个在线音色` + (data.source === 'fallback' ? '（服务返回了备用列表）' : ''), data.source === 'fallback' ? 'info' : 'success');
  } catch (error) {
    const reason = error && error.name === 'AbortError' ? '请求超时' : (error && error.message) || '未知错误';
    showResult(refs.bridgeTestResult, 'error', `加载音色库失败：${reason}。请确认语音服务正在运行。`);
    toast('加载完整音色库失败', 'error');
    updateCatalogInfo();
  } finally {
    window.clearTimeout(timer);
    refs.refreshVoicesBtn.disabled = false;
  }
}

async function saveSettingsFromForm() {
  showSettingsError(null);
  const rawBridge = refs.bridgeUrlInput.value.trim();
  let bridgeUrl = DEFAULT_SETTINGS.bridgeUrl;
  if (rawBridge) {
    if (!parseHttpUrl(rawBridge)) {
      showSettingsError('语音服务地址需以 http:// 或 https:// 开头，例如 http://127.0.0.1:8765。', refs.bridgeUrlInput, 'voice');
      return;
    }
    bridgeUrl = normalizeBridgeUrl(rawBridge);
  }

  const providerInput = refs.providerList.querySelector('input[name="provider"]:checked');
  const provider = providerInput ? providerInput.value : 'auto';
  const openai = readOpenAIFieldsFromForm();
  if (provider === 'openai') {
    if (!openai.baseUrl) {
      showSettingsError('使用 AI 大模型时，请填写 Base URL（例如 https://api.deepseek.com/v1）。', refs.aiBaseUrl, 'translate');
      return;
    }
    if (!parseHttpUrl(openai.baseUrl)) {
      showSettingsError('Base URL 格式不正确，需以 http:// 或 https:// 开头。', refs.aiBaseUrl, 'translate');
      return;
    }
    if (!openai.model) {
      showSettingsError('使用 AI 大模型时，请填写模型名称（例如 deepseek-chat）。', refs.aiModel, 'translate');
      return;
    }
  }

  // Notion 配置：允许完全留空（暂不使用摘抄）；但只要填了 Token 或目标之一，就要求两者完整。
  const notionType = currentNotionTargetTypeFromForm();
  const notionToken = refs.notionTokenInput.value.trim();
  const notionRawTarget = refs.notionTargetInput.value.trim();
  let notionTargetId = '';
  if (notionRawTarget) {
    notionTargetId = normalizeNotionId(notionRawTarget);
    if (!notionTargetId) {
      showSettingsError('Notion 链接或 ID 无法识别：请粘贴 Notion 数据库 / 页面链接，或 32 位 ID。', refs.notionTargetInput, 'notion');
      return;
    }
  }
  if (notionToken || notionTargetId) {
    if (!notionToken) {
      showSettingsError('已填写 Notion 目标，还需要填写 Integration Token。', refs.notionTokenInput, 'notion');
      return;
    }
    if (!notionTargetId) {
      showSettingsError(`使用 Notion 摘抄时，请填写${notionType === 'page' ? '页面' : '数据库'}链接或 32 位 ID。`, refs.notionTargetInput, 'notion');
      return;
    }
  }
  const notionConfig = {
    token: notionToken,
    targetType: notionType,
    targetId: notionTargetId,
    attachAudio: refs.notionDefaultAudio.checked
  };

  const previous = state.settings;
  const oldRate = state.settings.rate;
  const speechLang = currentSpeechLang();
  const nextLanguageRates = readLanguageRatesFromForm();
  let next = normalizeSettings({
    bridgeUrl,
    provider,
    openai,
    voiceZh: refs.settingVoiceZh.value,
    voiceEn: refs.settingVoiceEn.value,
    voice: state.voice,
    rate: oldRate,
    languageRates: nextLanguageRates,
    autoRateByLanguage: refs.settingAutoRate.checked,
    autoPregen: refs.settingAutoPregen.checked,
    autoVoice: refs.settingAutoVoice.checked,
    customPrompt: refs.aiCustomPrompt.value,
    autoExtract: refs.settingAutoExtract.checked,
    autoReadTranslation: refs.settingAutoReadTranslation.checked,
    notion: notionConfig
  });

  if (next.autoVoice) {
    next.voice = voiceForSpeechLang(speechLang, next);
  }
  // 只有当前语言的默认语速发生变化（或刚开启「切换语言时自动应用」）才覆盖当前语速；
  // 改别的语言或只改 Notion 设置时，不会重置用户临时拖到的语速。
  const currentLangDefaultChanged = next.languageRates[speechLang] !== previous.languageRates[speechLang];
  if (next.autoRateByLanguage && (currentLangDefaultChanged || !previous.autoRateByLanguage)) {
    next.rate = rateForSpeechLang(speechLang, next);
  }

  let saved;
  try {
    saved = await saveSettings(next);
  } catch (error) {
    showSettingsError('保存设置失败：' + ((error && error.message) || '本地存储不可用'), null, state.activeSettingsTab);
    return;
  }

  const bridgeChanged = saved.bridgeUrl !== previous.bridgeUrl;
  const voiceChanged = saved.voice !== state.voice || saved.autoVoice !== previous.autoVoice;
  const rateChanged = Math.abs(saved.rate - oldRate) > 1e-9;
  const speechChanged = voiceChanged || rateChanged;

  state.settings = saved;
  state.voice = saved.voice;
  populateVoiceSelect(refs.voiceSelect, state.voices, state.voice);
  updateReaderStatus();
  if (speechChanged) {
    stopPreRead({ notify: false });
    resetAutoPregen();
    state.preReadError = null;
  }
  if (!saved.autoPregen) resetAutoPregen();
  if (rateChanged) updateRateUI();
  else updateMaterialHeader();
  updateTranslationUI();
  updatePlayerUI();
  applyReadingHighlight(false);

  if (bridgeChanged) {
    audioCache.clear();
    await refreshBridgeStatus({ notify: false });
  }
  if (speechChanged && (state.playing || state.loadingAudio)) {
    playIndex(state.currentIndex, { autoPlay: true });
  } else if (speechChanged && state.hasStarted && audio.src && !state.finished) {
    playIndex(state.currentIndex, { autoPlay: false });
  } else if (saved.autoPregen && !previous.autoPregen && state.hasStarted && state.chunks.length) {
    ensureAutoPregen();
  }

  const reopenNotionDraft = Boolean(state.notionDraft);
  if (reopenNotionDraft) state.keepNotionDraftOnSettingsClose = true;
  refs.settingsDialog.close('ok');
  toast('设置已保存', 'success');
  if (reopenNotionDraft) {
    const draft = state.notionDraft;
    state.notionDraft = null;
    state.keepNotionDraftOnSettingsClose = false;
    openNotionDialogWithData(draft);
  }
}

async function clearCache() {
  try {
    await clearTranslationCache();
    state.cache = {};
    updateCacheInfo();
    toast('翻译缓存已清空', 'success');
  } catch (error) {
    toast('清空缓存失败，请重试', 'error');
  }
}

// ---------------------------------------------------------------------------
// 目标语言
// ---------------------------------------------------------------------------
function populateTargetSelect() {
  const fragment = document.createDocumentFragment();
  TARGET_LANGUAGES.forEach((lang) => {
    const option = document.createElement('option');
    option.value = lang.code;
    option.textContent = lang.label;
    fragment.append(option);
  });
  refs.targetLang.replaceChildren(fragment);
  refs.targetLang.value = state.target;
}

async function onTargetChange() {
  const nextTarget = refs.targetLang.value;
  if (!nextTarget || nextTarget === state.target) return;
  state.target = nextTarget;
  state.translateError = null;
  if (!state.material) return;

  const hadTranslation = Boolean(state.translation);
  const wasActive = state.playing || state.loadingAudio;
  abortTranslation({ silent: true });
  state.translation = null;
  if (state.readSide === 'translation') state.readSide = 'source';

  // 已有译文时切换目标语言：清空旧译文、停止当前播放，等待重新翻译。
  if (hadTranslation) {
    stopPlaybackEngine();
    rebuildChunks({ reset: true });
    renderReader();
    updateMaterialHeader();
    updateTranslationUI();
    updatePlayerUI();
    applyReadingHighlight(false);
    if (wasActive) setStatus('已切换目标语言，点击「一键翻译」后继续听');
    else setStatus('已切换目标语言，点击「一键翻译」');
    updatePlayerUI();
  } else {
    updateTranslationUI();
  }
}

// ---------------------------------------------------------------------------
// 摘抄到 Notion
// ---------------------------------------------------------------------------
function voiceDisplayName(voiceId) {
  const voice = getVoice(voiceId, state.voices);
  return voice ? voice.name || voice.shortName.split('-').pop().replace(/Neural$/, '') : voiceId;
}

function voiceForExcerpt(text) {
  const lang = detectLang(text || '中文');
  if (state.settings.autoVoice) return voiceForSpeechLang(lang === 'zh' ? 'zh' : 'en');
  return state.voice;
}

function showNotionStatus(tone, text) {
  const el = refs.notionDialogStatus;
  if (!tone || !text) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  el.hidden = false;
  el.className = `inline-notice ${tone}`;
  el.textContent = text;
}

function hideNotionResult() {
  refs.notionResult.hidden = true;
  refs.notionResult.replaceChildren();
  refs.notionResult.className = 'inline-notice success';
}

function showNotionResult(tone, text, url = null) {
  const el = refs.notionResult;
  el.hidden = false;
  el.className = `inline-notice ${tone}`;
  el.replaceChildren();
  const span = document.createElement('span');
  span.textContent = text;
  el.append(span);
  if (url) {
    const link = document.createElement('a');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = '在 Notion 中打开';
    link.className = 'result-link';
    el.append(' ', link);
  }
}

function updateExcerptCounter() {
  const chars = Array.from(refs.excerptText.value.trim().replace(/\s+/g, '')).length;
  refs.excerptCount.textContent = `${formatCount(chars)} / 4000 字`;
}

function updateExcerptAudioHint() {
  const text = refs.excerptText.value.trim() || '中文';
  const voiceId = voiceForExcerpt(text);
  const voiceName = voiceDisplayName(voiceId);
  const rateText = `${clampRate(state.settings.rate).toFixed(2)}×`;
  const base = `用 ${voiceName} · ${rateText} 合成 MP3，上传到 Notion 音频块${buildChunks([{ type: 'p', text }], 220).length > NOTION_AUDIO_LIMIT ? `（超长摘抄最多附前 ${NOTION_AUDIO_LIMIT} 段）` : ''}`;
  refs.excerptAudioHint.textContent = refs.excerptAttachAudio.checked ? `${base}。` : `${base}；当前未勾选，只保存文字与备注。`;
}

function setNotionDialogBusy(busy) {
  refs.excerptText.disabled = busy;
  refs.excerptNote.disabled = busy;
  refs.excerptAttachAudio.disabled = busy;
  refs.notionSettingsBtn.disabled = busy;
  refs.notionDialog.querySelectorAll('[data-close-dialog]').forEach((button) => {
    button.disabled = busy;
  });
  refs.notionProgress.hidden = !busy;
  if (busy) {
    refs.notionSaveBtn.disabled = true;
    refs.notionSaveBtn.textContent = '保存中…';
  } else {
    refs.notionSaveBtn.textContent = state.notionLastSaved ? '已保存' : '保存到 Notion';
    refs.notionSaveBtn.disabled = Boolean(state.notionLastSaved) || !refs.excerptText.value.trim();
  }
}

function setNotionProgress(percent, text, count = '') {
  const value = Math.max(0, Math.min(100, Number(percent) || 0));
  refs.notionProgressBar.value = value;
  refs.notionProgressText.textContent = text;
  refs.notionProgressCount.textContent = count ? `${count} · ${value}%` : `${value}%`;
}

function refreshNotionConfigNotice() {
  if (notionConfigured()) {
    showNotionStatus(null);
    return;
  }
  showNotionStatus('warn', '还没有连接 Notion：点左下角「Notion 设置」填写 Token 和目标，保存后会自动回到这里继续摘抄。');
}

function clearNotionResultAfterEdit() {
  if (state.notionSaving) return;
  if (state.notionLastSaved) {
    state.notionLastSaved = false;
    hideNotionResult();
  }
  refs.notionSaveBtn.textContent = '保存到 Notion';
  refs.notionSaveBtn.disabled = !refs.excerptText.value.trim();
  if (!refs.notionResult.hidden && refs.notionResult.classList.contains('error')) hideNotionResult();
}

function onExcerptInput() {
  updateExcerptCounter();
  updateExcerptAudioHint();
  clearNotionResultAfterEdit();
}

function openNotionDialogWithData(data) {
  if (state.notionSaving) return;
  const source = (data && data.source) || {};
  state.notionDialogSource = {
    title: String(source.title || '').trim(),
    url: String(source.url || '').trim(),
    site: String(source.site || '').trim()
  };
  state.notionLastSaved = false;
  refs.excerptText.value = String((data && data.text) || '').slice(0, 4000);
  refs.excerptNote.value = String((data && data.note) || '').slice(0, 1000);
  refs.excerptAttachAudio.checked = data && typeof data.attachAudio === 'boolean'
    ? data.attachAudio
    : state.settings.notion.attachAudio !== false;

  const siteText = state.notionDialogSource.site || hostnameOf(state.notionDialogSource.url);
  const sourceParts = [state.notionDialogSource.title, siteText].filter(Boolean);
  refs.excerptSourceHint.textContent = sourceParts.length
    ? `来自：${sourceParts.join(' · ')}${state.notionDialogSource.url ? ' · ' + state.notionDialogSource.url.replace(/^https?:\/\//, '').slice(0, 72) : ''}`
    : '尚未关联网页出处，将按当前朗读稿保存。';

  hideNotionResult();
  setNotionDialogBusy(false);
  updateExcerptCounter();
  updateExcerptAudioHint();
  refreshNotionConfigNotice();

  if (!refs.notionDialog.open) refs.notionDialog.showModal();
  window.setTimeout(() => {
    try {
      refs.excerptText.focus({ preventScroll: true });
      const end = refs.excerptText.value.length;
      refs.excerptText.setSelectionRange(end, end);
    } catch (error) {
      // 忽略
    }
  }, 40);
}

/** 收集摘抄默认内容：侧栏选区 → 网页选区 → 当前朗读段落 → 单段素材 → 空。 */
async function gatherExcerptSuggestion() {
  const currentSource = state.material
    ? { title: state.material.title, url: state.material.url, site: state.material.site }
    : { title: '', url: '', site: '' };

  let panelSelection = '';
  try {
    panelSelection = String(window.getSelection ? window.getSelection().toString() : '').trim();
  } catch (error) {
    panelSelection = '';
  }
  if (panelSelection) return { text: panelSelection, source: currentSource };

  // 先看网页上的选区：选中好句后直接点侧栏「摘抄到 Notion」即可带入。
  try {
    const { tab, response } = await extractFromActiveTab(true);
    if (response && response.ok && response.source === 'selection') {
      const text = blocksToText(normalizeBlocks(response.blocks), '\n').trim();
      if (text) {
        return {
          text,
          source: {
            title: response.title || (tab && tab.title) || '',
            url: response.url || (tab && tab.url) || '',
            site: response.site || hostnameOf((tab && tab.url) || '')
          }
        };
      }
    }
  } catch (error) {
    // 受限页面、未注入或没有选区：继续尝试朗读稿里的内容。
  }

  if (state.material && state.hasStarted && state.chunks.length && state.currentIndex >= 0) {
    const chunk = state.chunks[state.currentIndex];
    const block = getActiveBlocks()[chunk.blockIndex];
    if (block && block.text) return { text: block.text, source: currentSource };
  }
  if (state.material && state.material.blocks.length === 1) {
    return { text: state.material.blocks[0].text, source: currentSource };
  }
  return { text: '', source: currentSource };
}

async function openNotionFromReader() {
  if (state.notionSaving) return;
  refs.notionExcerptBtn.disabled = true;
  try {
    const suggestion = await gatherExcerptSuggestion();
    openNotionDialogWithData({
      text: suggestion.text,
      note: '',
      attachAudio: state.settings.notion.attachAudio !== false,
      source: suggestion.source
    });
  } finally {
    refs.notionExcerptBtn.disabled = false;
  }
}

function returnToNotionSettings() {
  if (state.notionSaving) return;
  state.notionDraft = {
    text: refs.excerptText.value,
    note: refs.excerptNote.value,
    attachAudio: refs.excerptAttachAudio.checked,
    source: { ...state.notionDialogSource }
  };
  state.keepNotionDraftOnSettingsClose = false;
  refs.notionDialog.close('settings');
  openSettings('notion');
}

async function saveExcerptToNotion() {
  if (state.notionSaving) return;
  const text = refs.excerptText.value.trim();
  const note = refs.excerptNote.value.trim();
  if (!text) {
    showNotionResult('error', '摘抄内容不能为空，请输入或选中一句想收藏的话。');
    refs.excerptText.focus();
    return;
  }
  if (!notionConfigured()) {
    refreshNotionConfigNotice();
    showNotionResult('error', '尚未配置 Notion，保存未开始。请先点左下角「Notion 设置」。');
    return;
  }

  const attachAudio = refs.excerptAttachAudio.checked;
  const source = { ...state.notionDialogSource };
  const controller = new AbortController();
  const runId = ++state.notionRunId;
  state.notionSaving = true;
  state.notionController = controller;
  state.notionLastSaved = false;
  showNotionStatus(null);
  hideNotionResult();
  setNotionDialogBusy(true);
  setNotionProgress(2, '正在准备摘抄…', '');

  try {
    const audioFiles = [];
    if (attachAudio) {
      const chunks = buildChunks([{ type: 'p', text }], 220).slice(0, NOTION_AUDIO_LIMIT);
      const voiceId = voiceForExcerpt(text);
      const voiceName = voiceDisplayName(voiceId);
      const rate = clampRate(state.settings.rate);
      const rateText = `${rate.toFixed(2)}×`;
      const stamp = Date.now();
      for (let i = 0; i < chunks.length; i += 1) {
        if (controller.signal.aborted || runId !== state.notionRunId) throw createAbortError();
        const percent = 3 + Math.round((i / Math.max(1, chunks.length)) * 38);
        setNotionProgress(percent, chunks.length > 1 ? `正在合成语音（${i + 1} / ${chunks.length} 段）…` : '正在合成语音…', `${i} / ${chunks.length} 段`);
        const blob = await fetchAudioBlob(chunks[i].text, voiceId, rate, { signal: controller.signal });
        if (runId !== state.notionRunId) throw createAbortError();
        audioFiles.push({
          blob,
          filename: `shengyi-${stamp}-${i + 1}.mp3`,
          caption: `声译朗读 · ${voiceName} · ${rateText}${chunks.length > 1 ? `（${i + 1}/${chunks.length}）` : ''}`
        });
      }
      setNotionProgress(42, '语音已就绪，正在上传到 Notion…', '');
    }

    const result = await notionSaveExcerpt({
      config: state.settings.notion,
      text,
      note,
      source,
      audioFiles,
      signal: controller.signal,
      onProgress: ({ phase, done, total }) => {
        if (runId !== state.notionRunId) return;
        if (phase === 'upload') {
          const percent = total ? 42 + Math.round((done / total) * 38) : 55;
          const label = total && done < total ? `正在上传语音到 Notion（${done + 1} / ${total}）…` : '正在上传语音到 Notion…';
          setNotionProgress(percent, label, total ? `${done} / ${total} 个音频` : '');
        } else {
          setNotionProgress(84, '正在写入 Notion…', '');
        }
      }
    });
    if (runId !== state.notionRunId) return;
    state.notionSaving = false;
    state.notionController = null;
    state.notionLastSaved = true;
    setNotionDialogBusy(false);
    refs.notionProgress.hidden = true;
    const audioText = attachAudio && result.audioCount ? `，附上 ${result.audioCount} 段语音` : '';
    showNotionResult('success', `已保存到 Notion${audioText}。`, result.url);
    toast('已摘抄到 Notion', 'success');
    if (refs.settingsDialog.open) updateAudioCacheInfo();
  } catch (error) {
    if (runId !== state.notionRunId) return;
    state.notionSaving = false;
    state.notionController = null;
    setNotionDialogBusy(false);
    refs.notionProgress.hidden = true;
    if (isAbortError(error) || controller.signal.aborted) {
      refs.notionSaveBtn.textContent = '保存到 Notion';
      refs.notionSaveBtn.disabled = !refs.excerptText.value.trim();
      showNotionResult('info', '已取消保存。');
      toast('已取消保存到 Notion');
      return;
    }
    showNotionResult('error', (error && error.message) || '保存到 Notion 失败，请重试。');
    refs.notionSaveBtn.disabled = false;
    refs.notionSaveBtn.textContent = '重试保存';
    toast('保存到 Notion 失败', 'error');
  }
}

function cancelNotionSave() {
  if (!state.notionSaving) return;
  state.notionRunId += 1;
  if (state.notionController) {
    try {
      state.notionController.abort();
    } catch (error) {
      // 忽略
    }
  }
  state.notionController = null;
  state.notionSaving = false;
  state.notionLastSaved = false;
  state.notionRunId += 0; // 保留递增后的 runId，晚到的结果不会写入界面
  setNotionDialogBusy(false);
  refs.notionProgress.hidden = true;
  showNotionResult('info', '已取消保存。');
  toast('已取消保存到 Notion');
}

async function testNotionFromForm() {
  hideResult(refs.notionTestResult);
  const config = {
    token: refs.notionTokenInput.value.trim(),
    targetType: currentNotionTargetTypeFromForm(),
    targetId: refs.notionTargetInput.value.trim()
  };
  if (!config.token) {
    showResult(refs.notionTestResult, 'error', '请先填写 Notion Integration Token。');
    refs.notionTokenInput.focus();
    return;
  }
  const normalized = normalizeNotionId(config.targetId);
  if (!normalized) {
    showResult(refs.notionTestResult, 'error', '请粘贴有效的 Notion 数据库 / 页面链接，或 32 位 ID。');
    refs.notionTargetInput.focus();
    return;
  }
  config.targetId = normalized;

  const originalLabel = refs.notionTestBtn.textContent;
  refs.notionTestBtn.disabled = true;
  refs.notionTestBtn.textContent = '测试中…';
  showResult(refs.notionTestResult, 'info', '正在连接 Notion…');
  try {
    const result = await notionCheckConnection(config);
    if (result.targetType === 'database') {
      const props = [
        result.schema.titleProp ? `标题属性「${result.schema.titleProp}」` : '',
        result.schema.urlProp ? `链接属性「${result.schema.urlProp}」` : '',
        result.schema.dateProp ? `日期属性「${result.schema.dateProp}」` : ''
      ].filter(Boolean).join('、');
      showResult(refs.notionTestResult, 'success', `连接成功 · ${result.workspace} · 数据库「${result.targetTitle}」${props ? ' · ' + props : ''}`);
    } else {
      showResult(refs.notionTestResult, 'success', `连接成功 · ${result.workspace} · 页面「${result.targetTitle}」`);
    }
    refs.notionTargetInput.value = normalized;
  } catch (error) {
    showResult(refs.notionTestResult, 'error', (error && error.message) || '连接 Notion 失败，请检查配置后重试。');
  } finally {
    refs.notionTestBtn.disabled = false;
    refs.notionTestBtn.textContent = originalLabel;
  }
}

async function createNotionDatabaseFromForm() {
  hideResult(refs.notionTestResult);
  const token = refs.notionTokenInput.value.trim();
  const rawParent = refs.notionTargetInput.value.trim();
  if (!token) {
    showResult(refs.notionTestResult, 'error', '请先填写 Notion Integration Token。');
    refs.notionTokenInput.focus();
    return;
  }
  if (!normalizeNotionId(rawParent)) {
    showResult(refs.notionTestResult, 'error', '请先在上面粘贴一个已连接集成的 Notion 父页面链接（或 32 位页面 ID），再点新建数据库。');
    refs.notionTargetInput.focus();
    return;
  }
  const originalLabel = refs.notionCreateDbBtn.textContent;
  refs.notionCreateDbBtn.disabled = true;
  refs.notionCreateDbBtn.textContent = '正在创建…';
  showResult(refs.notionTestResult, 'info', '正在父页面下创建「声译摘抄」数据库…');
  try {
    const created = await notionCreateExcerptDatabase({ token }, rawParent);
    const databaseRadio = refs.notionTargetList.querySelector('input[name="notion-target"][value="database"]');
    if (databaseRadio) databaseRadio.checked = true;
    updateNotionTargetUI();
    refs.notionTargetInput.value = created.id;
    showResult(refs.notionTestResult, 'success', `已创建数据库「${created.title}」并填入上方；点击「保存设置」后生效。`);
    toast('已创建 Notion 摘抄数据库', 'success');
  } catch (error) {
    showResult(refs.notionTestResult, 'error', (error && error.message) || '创建数据库失败：请确认粘贴的是已连接集成的父页面链接（不是数据库链接）。');
  } finally {
    refs.notionCreateDbBtn.disabled = false;
    refs.notionCreateDbBtn.textContent = originalLabel;
  }
}

// ---------------------------------------------------------------------------
// 右键菜单动作
// ---------------------------------------------------------------------------
async function handlePendingAction(pending) {
  if (!pending) return false;
  const ts = Number(pending.ts) || 0;
  if (ts && ts <= state.pendingActionTs) return false;
  state.pendingActionTs = Math.max(state.pendingActionTs, ts);
  chrome.storage.session.remove('vbPendingAction').catch(() => {});

  // 点击工具栏图标 / 右键「提取本页正文并朗读」：沿用触发时的标签页，避免误读其它页面。
  if (pending.type === 'extract-page') {
    const handled = await loadPageMaterial({
      autoPlay: pending.preferSelection !== false,
      tabId: pending.tabId ?? null,
      fromEmpty: !state.material,
      preferSelection: pending.preferSelection === true
    });
    return handled;
  }

  // 右键「摘抄选中内容到 Notion」：不打断当前素材，直接打开摘抄对话框。
  if (pending.type === 'notion-excerpt') {
    if (!pending.text || !String(pending.text).trim()) return false;
    openNotionDialogWithData({
      text: String(pending.text),
      note: '',
      attachAudio: state.settings.notion.attachAudio !== false,
      source: {
        title: pending.tabTitle || '',
        url: pending.tabUrl || '',
        site: hostnameOf(pending.tabUrl || '')
      }
    });
    return true;
  }

  if (!pending.text || !String(pending.text).trim()) return false;
  const material = materialFromSelectionText(String(pending.text), {
    title: pending.tabTitle || '选中片段',
    url: pending.tabUrl || '',
    site: hostnameOf(pending.tabUrl || ''),
    tabId: pending.tabId ?? null
  });
  if (!material.blocks.length) return false;

  setMaterial(material, { source: 'selection', autoPlay: pending.type === 'read-selection' });
  if (pending.type === 'translate-selection') {
    startTranslation();
  }
  return true;
}

async function consumeStoredPending() {
  try {
    const stored = await chrome.storage.session.get('vbPendingAction');
    const pending = stored && stored.vbPendingAction;
    if (!pending) return null;
    await chrome.storage.session.remove('vbPendingAction');
    if (Date.now() - (Number(pending.ts) || 0) > PENDING_MAX_AGE) return null;
    return pending;
  } catch (error) {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 事件绑定
// ---------------------------------------------------------------------------
function bindEvents() {
  // 顶栏
  refs.openSettings.addEventListener('click', () => openSettings('voice'));
  refs.bridgeStatus.addEventListener('click', () => openSettings('voice'));

  // 素材来源
  refs.extractBtn.addEventListener('click', () => loadPageMaterial({ autoPlay: true }));
  refs.reextractBtn.addEventListener('click', () => {
    refs.pageChangeBar.hidden = true;
    loadPageMaterial({ autoPlay: true });
  });
  refs.emptyExtractBtn.addEventListener('click', () => loadPageMaterial({ autoPlay: true, fromEmpty: true }));
  refs.selectionBtn.addEventListener('click', () => loadSelectionMaterial({ autoPlay: true }));
  refs.pasteBtn.addEventListener('click', openPasteDialog);
  refs.emptyPasteBtn.addEventListener('click', openPasteDialog);

  // 阅读区：点击段落从该段开始读
  refs.readerContent.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target.closest('.reader-block-body') : null;
    if (!target) return;
    const index = Number(target.dataset.blockIndex);
    if (!Number.isInteger(index)) return;
    const side = target.dataset.side === 'translation' ? 'translation' : 'source';
    if (side !== state.readSide) {
      // 切换朗读语言时直接定位到被点击的段落，避免先从第一段播一下再跳转。
      switchReadSide(side, { autoPlay: true, silent: true, startBlockIndex: index });
    } else {
      startFromBlock(index);
    }
  });

  // 翻译
  refs.targetLang.addEventListener('change', onTargetChange);
  refs.engineChip.addEventListener('click', () => openSettings('translate'));
  refs.translateBtn.addEventListener('click', () => startTranslation({ force: false }));
  refs.retranslateBtn.addEventListener('click', () => startTranslation({ force: true }));
  refs.cancelTranslateBtn.addEventListener('click', cancelTranslation);
  refs.copyTranslationBtn.addEventListener('click', copyTranslation);
  refs.translateDone.querySelectorAll('.view-btn').forEach((btn) => {
    btn.addEventListener('click', () => setTranslationView(btn.dataset.view));
  });

  // 播放器
  refs.playBtn.addEventListener('click', togglePlay);
  refs.prevBtn.addEventListener('click', goPrev);
  refs.nextBtn.addEventListener('click', goNext);
  refs.previewVoiceBtn.addEventListener('click', togglePreview);
  refs.voiceSelect.addEventListener('change', onVoiceChange);
  refs.rateSlider.addEventListener('input', onRateInput);
  refs.rateSlider.addEventListener('change', onRateChange);

  refs.seekRange.addEventListener('input', () => {
    setRangeFill(refs.seekRange, refs.seekRange.value);
  });
  refs.seekRange.addEventListener('change', () => {
    if (!state.chunks.length) return;
    const total = state.chunks.length;
    const percent = Math.max(0, Math.min(100, Number(refs.seekRange.value) || 0));
    const target = total > 1 ? Math.round((percent / 100) * (total - 1)) : 0;
    if (state.playing || state.loadingAudio) playIndex(target, { autoPlay: true });
    else seekPausedTo(target);
  });

  refs.readSideToggle.querySelectorAll('.side-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const side = btn.dataset.readSide === 'translation' ? 'translation' : 'source';
      if (side === state.readSide) return;
      switchReadSide(side, { autoPlay: state.playing || state.loadingAudio });
    });
  });

  // 空格键：播放 / 暂停（输入控件与对话框内不拦截）
  document.addEventListener('keydown', (event) => {
    if (event.code !== 'Space' || event.repeat) return;
    const target = event.target;
    if (target instanceof Element && target.closest('input, textarea, select, button, a, dialog[open], [contenteditable="true"]')) return;
    if (refs.settingsDialog.open || refs.pasteDialog.open || refs.notionDialog.open) return;
    if (!state.material || !state.chunks.length) return;
    event.preventDefault();
    togglePlay();
  });

  // 同语言段筛选、预朗诵与语音缓存
  refs.langFilterButtons.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('.lang-chip') : null;
    if (!button || !button.dataset.lang) return;
    switchSourceLangFilter(button.dataset.lang);
  });
  refs.preloadBtn.addEventListener('click', onPreReadButtonClick);
  refs.preloadStopBtn.addEventListener('click', () => stopPreRead({ notify: true }));
  refs.clearAudioCacheBtn.addEventListener('click', clearAudioCacheFromSettings);

  // 摘抄到 Notion
  refs.notionExcerptBtn.addEventListener('click', openNotionFromReader);
  refs.excerptText.addEventListener('input', onExcerptInput);
  refs.excerptAttachAudio.addEventListener('change', () => {
    updateExcerptAudioHint();
    clearNotionResultAfterEdit();
  });
  refs.excerptNote.addEventListener('input', clearNotionResultAfterEdit);
  refs.notionSaveBtn.addEventListener('click', saveExcerptToNotion);
  refs.notionCancelBtn.addEventListener('click', cancelNotionSave);
  refs.notionSettingsBtn.addEventListener('click', returnToNotionSettings);
  refs.notionDialog.addEventListener('cancel', (event) => {
    if (state.notionSaving) {
      event.preventDefault();
      toast('正在保存到 Notion，请先点「取消保存」');
    }
  });

  // 对话框通用关闭按钮
  document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const dialog = btn.closest('dialog');
      if (!dialog || !dialog.open) return;
      if (dialog.id === 'notion-dialog' && state.notionSaving) {
        toast('正在保存到 Notion，请先点「取消保存」');
        return;
      }
      dialog.close('cancel');
    });
  });

  // 粘贴对话框
  refs.pasteTextarea.addEventListener('input', () => {
    showPasteError('');
    updatePasteCounter();
  });
  refs.pasteClearBtn.addEventListener('click', () => {
    refs.pasteTextarea.value = '';
    showPasteError('');
    updatePasteCounter();
    refs.pasteTextarea.focus();
  });
  refs.pasteConfirmBtn.addEventListener('click', confirmPaste);
  refs.pasteDialog.addEventListener('close', () => showPasteError(''));

  // 设置：标签页
  refs.tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => switchSettingsTab(tab.id.replace('tab-', '')));
    tab.addEventListener('keydown', (event) => {
      let nextIndex = null;
      if (event.key === 'ArrowRight') nextIndex = (index + 1) % refs.tabs.length;
      else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + refs.tabs.length) % refs.tabs.length;
      else if (event.key === 'Home') nextIndex = 0;
      else if (event.key === 'End') nextIndex = refs.tabs.length - 1;
      if (nextIndex === null) return;
      event.preventDefault();
      const nextTab = refs.tabs[nextIndex];
      switchSettingsTab(nextTab.id.replace('tab-', ''), { focus: true });
    });
  });

  // 设置：语音
  refs.testBridgeBtn.addEventListener('click', testBridgeFromForm);
  refs.refreshVoicesBtn.addEventListener('click', refreshVoiceCatalog);
  LANG_RATE_KEYS.forEach((lang) => {
    const input = refs.langRateInputs[lang];
    if (input) input.addEventListener('input', () => onLanguageRateInput(lang));
  });

  // 设置：Notion
  refs.notionTokenToggle.addEventListener('click', () => {
    setNotionTokenVisibility(refs.notionTokenInput.type === 'password');
  });
  refs.notionTargetList.addEventListener('change', updateNotionTargetUI);
  refs.notionTestBtn.addEventListener('click', testNotionFromForm);
  refs.notionCreateDbBtn.addEventListener('click', createNotionDatabaseFromForm);

  // 设置：翻译模型
  refs.providerList.addEventListener('change', updateProviderUI);
  refs.aiPreset.addEventListener('change', applyPresetToFields);
  refs.aiBaseUrl.addEventListener('input', syncPresetFromFields);
  refs.aiModel.addEventListener('input', syncPresetFromFields);
  refs.aiKeyToggle.addEventListener('click', () => {
    setSecretVisibility(refs.aiApiKey.type === 'password');
  });
  refs.aiTemperature.addEventListener('input', () => {
    const value = Number(refs.aiTemperature.value);
    refs.aiTemperatureValue.textContent = value.toFixed(1);
    setRangeFill(refs.aiTemperature, value * 100);
  });
  refs.testAiBtn.addEventListener('click', testAiFromForm);

  // 设置：通用
  refs.clearCacheBtn.addEventListener('click', clearCache);
  refs.saveSettingsBtn.addEventListener('click', saveSettingsFromForm);

  // 设置对话框关闭时中止未完成的测试
  refs.settingsDialog.addEventListener('close', () => {
    if (aiTestController) {
      aiTestController.abort();
      aiTestController = null;
      refs.testAiBtn.disabled = false;
      refs.testAiBtn.textContent = '测试模型连接';
    }
    showSettingsError(null);
    if (!state.keepNotionDraftOnSettingsClose) state.notionDraft = null;
    state.keepNotionDraftOnSettingsClose = false;
  });

  // 标签页切换或页面加载完成时提示「提取新页面」
  if (chrome.tabs && chrome.tabs.onActivated) chrome.tabs.onActivated.addListener(schedulePageChangeCheck);
  if (chrome.tabs && chrome.tabs.onUpdated) {
    chrome.tabs.onUpdated.addListener((_tabId, changeInfo) => {
      if (changeInfo.status === 'complete' || changeInfo.title || changeInfo.url) schedulePageChangeCheck();
    });
  }
  window.addEventListener('focus', schedulePageChangeCheck);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      refreshBridgeStatus();
      schedulePageChangeCheck();
    }
  });

  // 让 Toast 始终浮在播放器上方
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(() => {
      const height = refs.app.querySelector('.player').getBoundingClientRect().height;
      document.documentElement.style.setProperty('--player-height', `${Math.round(height)}px`);
    });
    observer.observe(refs.app.querySelector('.player'));
  }
}

// 接收 Service Worker 广播的右键菜单动作
chrome.runtime.onMessage.addListener((message) => {
  if (!message || message.type !== 'VB_PENDING_ACTION') return;
  if (!initialized) {
    queuedPending = message.pending;
    return;
  }
  handlePendingAction(message.pending);
});

// ---------------------------------------------------------------------------
// 初始化
// ---------------------------------------------------------------------------
function renderInitialShell() {
  populateTargetSelect();
  updateRateUI();
  updateMaterialHeader();
  updateTranslationUI();
  updatePlayerUI();
}

async function init() {
  try {
    state.settings = await loadSettings();
  } catch (error) {
    state.settings = normalizeSettings({});
  }

  state.voice = state.settings.autoVoice ? state.settings.voiceZh : state.settings.voice || state.settings.voiceZh;

  try {
    state.cache = await loadTranslationCache();
  } catch (error) {
    state.cache = {};
  }

  try {
    const catalog = await loadVoiceCatalog();
    if (catalog && catalog.voices && catalog.voices.length) {
      state.voiceCatalogFetchedAt = catalog.fetchedAt || 0;
      state.voices = mergeCatalog(catalog.voices);
    } else {
      state.voices = mergeCatalog([]);
    }
  } catch (error) {
    state.voices = mergeCatalog([]);
  }

  try {
    const keys = await getCachedAudioKeys();
    state.persistedKeys = new Set(keys.filter((key) => typeof key === 'string'));
  } catch (error) {
    state.persistedKeys = new Set();
  }
  pruneAudioCache()
    .then((result) => {
      if (result && Array.isArray(result.removedKeys) && result.removedKeys.length) {
        result.removedKeys.forEach((key) => state.persistedKeys.delete(key));
        updatePreReadUI();
      }
    })
    .catch(() => {});

  bindEvents();
  populateVoiceSelect(refs.voiceSelect, state.voices, state.voice);
  renderInitialShell();
  showEmptyState('idle', '还没有朗读素材', '打开任意文章页，点击「提取本页」；也可以选中一段文字，或直接粘贴文本。');
  setStatus('提取一段文字，开始听');

  refreshBridgeStatus();
  window.setInterval(() => {
    if (document.visibilityState === 'visible') refreshBridgeStatus();
  }, 15000);

  initialized = true;
  const pending = queuedPending || (await consumeStoredPending());
  queuedPending = null;

  if (pending) {
    const handled = await handlePendingAction(pending);
    if (handled) return;
  }
  // 初始化期间可能已经通过广播处理过右键/图标动作，此时不要再自动提取覆盖它。
  if (state.material || state.extracting) return;

  if (state.settings.autoExtract) {
    await loadPageMaterial({ autoPlay: false });
  }
}

init().catch((error) => {
  console.error('[声译] 初始化失败：', error);
  showEmptyState('error', '初始化遇到问题', '请关闭并重新打开侧边栏；如果仍然失败，请在扩展管理页重新加载扩展。');
});
