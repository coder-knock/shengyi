// 声译 · 侧边栏主逻辑
// 结构：状态 → 界面渲染 → 播放引擎（Edge TTS 桥）→ 翻译流程 → 设置/粘贴 → 消息与初始化。

import { createReadingPlan, readingIndex, seekPosition } from '../lib/reading-plan.js';
import {
  detectLang, buildChunks, buildReadingChunks, splitSentences, measureText, formatCount,
  formatDurationLabel, formatClock, parsePastedText, normalizeBlocks, blocksToText, clip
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
  loadSettings, saveSettings, normalizeSettings, normalizeBridgeUrl, clampRate, toEdgeRate, bridgeAddressSpace,
  applyManualSpeechChoice,
  AI_PRESETS, DEFAULT_SETTINGS, PROVIDER_OPTIONS,
  loadVoiceCatalog, saveVoiceCatalog, loadTranslationCache, saveTranslationCache,
  clearTranslationCache, CACHE_TTL_MS
} from '../lib/settings.js';
import {
  makeAudioStorageKey, getCachedAudioKeys, getCachedAudio, putCachedAudio,
  getAudioCacheEntries, deleteCachedAudio, getAudioCacheStats, pruneAudioCache
} from '../lib/audio-cache.js';
import {
  normalizeNotionId, notionCheckConnection, notionCreateExcerptDatabase, notionSaveExcerpt,
  notionCreateVocabDatabase, notionFetchVocabWords, notionSaveVocabCards, NOTION_AUDIO_LIMIT
} from '../lib/notion.js';
import {
  loadEnglishHistory, saveEnglishHistory, mergeNotionWordsIntoHistory, summarizeHistory,
  historyStatsText, annotateCandidates, recordAnalysisInHistory, recordCardsSaved,
  callEnglishAnalysis, normalizeEnglishHistory, createEmptyHistory,
  loadEnglishAnalysisCache, putEnglishAnalysisCacheEntry, deleteEnglishAnalysisCacheEntries,
  englishAnalysisCacheKey, buildEnglishAnalysisCacheEntry, ENGLISH_ANALYSIS_TTL_MS
} from '../lib/english.js';
import {
  normalizeHost, summarizeLanguages, resolveSiteFilter, upsertSiteProfile,
  buildMaterialCacheEntry, isMaterialReusable, getSiteMaterial, putSiteMaterial,
  loadSiteProfiles, saveSiteProfiles, loadSiteCache, removeSiteCacheEntries,
  listSiteCacheEntries, siteLangLabel, segmentLabel
} from '../lib/site-cache.js';
import {
  loadDiagEntries, clearDiagEntries, summarizeDiag, buildDiagReport
} from '../lib/diag.js';

// ---------------------------------------------------------------------------
// 启动参数：settings=1 时只显示设置面板（供选项页 / 独立设置弹窗复用）；tabId 可绑定原网页
// ---------------------------------------------------------------------------
const STARTUP_QUERY = new URLSearchParams(location.search);
const SETTINGS_ONLY = STARTUP_QUERY.get('settings') === '1';
const BOUND_TAB_ID = (() => {
  const raw = STARTUP_QUERY.get('tabId');
  const number = Number(raw);
  return Number.isInteger(number) && number > 0 ? number : null;
})();

// ---------------------------------------------------------------------------
// DOM 引用
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);

const refs = {
  app: $('app'),
  focusReader: $('focus-reader'),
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
  inlineReadBtn: $('inline-read-btn'),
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
  granularityToggle: $('granularity-toggle'),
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
  settingVoiceJa: $('setting-voice-ja'),
  settingVoiceKo: $('setting-voice-ko'),
  settingVoiceFr: $('setting-voice-fr'),
  settingVoiceDe: $('setting-voice-de'),
  settingVoiceEs: $('setting-voice-es'),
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
  manageTranslateCacheBtn: $('manage-translate-cache-btn'),
  audioCacheInfo: $('audio-cache-info'),
  manageAudioCacheBtn: $('manage-audio-cache-btn'),
  cacheDialog: $('cache-dialog'),
  cacheTabs: [$('cache-tab-audio'), $('cache-tab-translate'), $('cache-tab-site'), $('cache-tab-english')],
  cachePanels: {
    audio: $('cache-panel-audio'),
    translate: $('cache-panel-translate'),
    site: $('cache-panel-site'),
    english: $('cache-panel-english')
  },
  cacheTabAudioCount: $('cache-tab-audio-count'),
  cacheTabTranslateCount: $('cache-tab-translate-count'),
  cacheTabSiteCount: $('cache-tab-site-count'),
  cacheTabEnglishCount: $('cache-tab-english-count'),
  cacheAudioVoiceFilter: $('cache-audio-voice-filter'),
  cacheAudioSiteFilter: $('cache-audio-site-filter'),
  cacheAudioSearch: $('cache-audio-search'),
  cacheAudioSelectAll: $('cache-audio-select-all'),
  cacheAudioSummary: $('cache-audio-summary'),
  cacheAudioList: $('cache-audio-list'),
  cacheAudioEmpty: $('cache-audio-empty'),
  cacheTranslateLangFilter: $('cache-translate-lang-filter'),
  cacheTranslateSiteFilter: $('cache-translate-site-filter'),
  cacheTranslateSearch: $('cache-translate-search'),
  cacheTranslateSelectAll: $('cache-translate-select-all'),
  cacheTranslateSummary: $('cache-translate-summary'),
  cacheTranslateList: $('cache-translate-list'),
  cacheTranslateEmpty: $('cache-translate-empty'),
  cacheSiteTypeFilter: $('cache-site-type-filter'),
  cacheSiteSearch: $('cache-site-search'),
  cacheSiteSelectAll: $('cache-site-select-all'),
  cacheSiteSummary: $('cache-site-summary'),
  cacheSiteList: $('cache-site-list'),
  cacheSiteEmpty: $('cache-site-empty'),
  cacheEnglishSiteFilter: $('cache-english-site-filter'),
  cacheEnglishSearch: $('cache-english-search'),
  cacheEnglishSelectAll: $('cache-english-select-all'),
  cacheEnglishSummary: $('cache-english-summary'),
  cacheEnglishList: $('cache-english-list'),
  cacheEnglishEmpty: $('cache-english-empty'),
  cacheClearAllBtn: $('cache-clear-all-btn'),
  cacheDeleteSelectedBtn: $('cache-delete-selected-btn'),
  siteCacheInfo: $('site-cache-info'),
  manageSiteCacheBtn: $('manage-site-cache-btn'),
  diagInfo: $('diag-info'),
  diagExportBtn: $('diag-export-btn'),
  diagClearBtn: $('diag-clear-btn'),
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
  notionVocabTargetInput: $('notion-vocab-target-input'),
  notionVocabCreateBtn: $('notion-vocab-create-btn'),
  notionVocabResult: $('notion-vocab-result'),
  // 英语学习词卡对话框
  englishCardBtn: $('english-card-btn'),
  englishDialog: $('english-dialog'),
  englishText: $('english-text'),
  englishTextCount: $('english-text-count'),
  englishSourceHint: $('english-source-hint'),
  englishLevel: $('english-level'),
  englishAiConfigBtn: $('english-ai-config-btn'),
  englishNotionConfigBtn: $('english-notion-config-btn'),
  englishAiChip: $('english-ai-chip'),
  englishHistoryInfo: $('english-history-info'),
  englishHistoryResetBtn: $('english-history-reset-btn'),
  englishAnalyzeBtn: $('english-analyze-btn'),
  englishAnalyzeLabel: $('english-analyze-label'),
  englishReanalyzeBtn: $('english-reanalyze-btn'),
  englishCancelBtn: $('english-cancel-btn'),
  englishStatus: $('english-status'),
  englishResults: $('english-results'),
  englishResultsSummary: $('english-results-summary'),
  englishSelectAll: $('english-select-all'),
  englishResultsList: $('english-results-list'),
  englishResult: $('english-result'),
  englishSaveBtn: $('english-save-btn'),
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
  langFilterRemembered: false,
  siteProfiles: {},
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
  prefetchJob: null,
  prefetchSuppressedSignature: '',
  english: {
    analyzing: false,
    saving: false,
    controller: null,
    runId: 0,
    saveController: null,
    saveRunId: 0,
    history: null,
    historyLoaded: false,
    historyFetching: false,
    items: [],
    saved: false,
    source: { title: '', url: '', site: '' },
    resetArmed: false,
    resetTimer: 0,
    analysisCache: null,
    analysisCacheLoaded: false,
    reused: false
  },
  cacheDialogTab: 'audio',
  cacheManager: {
    audio: [],
    translate: [],
    site: [],
    english: [],
    selected: { audio: new Set(), translate: new Set(), site: new Set(), english: new Set() },
    filters: {
      audioVoice: 'all', audioSite: 'all', audioQuery: '',
      translateLang: 'all', translateSite: 'all', translateQuery: '',
      siteType: 'all', siteQuery: '',
      englishSite: 'all', englishQuery: ''
    },
    loading: false,
    busy: false,
    clearAllArmed: false,
    clearAllTimer: 0
  },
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
refs.langVoiceSelects = {
  zh: refs.settingVoiceZh,
  en: refs.settingVoiceEn,
  ja: refs.settingVoiceJa,
  ko: refs.settingVoiceKo,
  fr: refs.settingVoiceFr,
  de: refs.settingVoiceDe,
  es: refs.settingVoiceEs
};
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
const PREGEN_AHEAD = 4;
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
  return summarizeLanguages(blocks);
}

function initialSourceLangFilter(material) {
  const summary = analyzeSourceLanguages(material.blocks);
  const languages = ['zh', 'en'].filter((lang) => summary[lang] && summary[lang].count > 0);
  if (languages.length <= 1) return null;
  if (summary[material.lang] && summary[material.lang].count > 0) return material.lang;
  return summary.zh.count >= summary.en.count ? 'zh' : 'en';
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

/** 当前朗读粒度的量词：按段朗读显示“段”，逐句朗读显示“句”。 */
function unitWord() {
  return state.settings.granularity === 'sentence' ? '句' : '段';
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
  const configured = settings && settings.languageVoices ? settings.languageVoices[lang] : '';
  if (configured) return configured;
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
  return clampRate(settings.rate);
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

/** 缓存归属的站点信息（粘贴素材不属于任何站点，返回空）。 */
function cacheSiteMeta(material = state.material) {
  if (!material || material.source === 'paste') return { site: '', url: '' };
  return {
    site: String(material.site || '').slice(0, 120),
    url: String(material.url || '').slice(0, 400)
  };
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
function setFocusMode(active) {
  refs.app.classList.toggle('is-focused', active);
  refs.focusReader.setAttribute('aria-pressed', String(active));
  refs.focusReader.title = active ? '退出专注阅读（Esc）' : '专注阅读';
  if (active) {
    const current = highlightedSentence || highlightedBlock;
    if (current) current.scrollIntoView({ block: 'center', behavior: 'instant' });
    else refs.mainScroll.scrollTop = 0;
  } else {
    refs.mainScroll.scrollTop = 0;
  }
}

function showEmptyState(kind, title, desc) {
  setFocusMode(false);
  refs.focusReader.hidden = true;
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
  seeking = false;
  state.chunks = buildReadingChunks(blocks, state.settings.granularity, 220);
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
  const word = unitWord();
  refs.readerStatus.textContent = name ? `${state.chunks.length} ${word} · ${name}` : `${state.chunks.length} ${word}`;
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
    if (refs.inlineReadBtn) refs.inlineReadBtn.disabled = true;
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
  refs.materialByline.textContent = m.reused ? `${byline} · 已复用上次识别` : byline;
  refs.materialByline.hidden = !byline;

  if (m.truncated) {
    refs.materialNotice.hidden = false;
    refs.materialNotice.className = 'inline-notice warn';
    refs.materialNotice.textContent = '内容较长，已截取前 3 万字；翻译与朗读仅针对已提取部分。';
  } else {
    refs.materialNotice.hidden = true;
  }

  refs.translatePanel.classList.remove('is-disabled');
  if (refs.inlineReadBtn) refs.inlineReadBtn.disabled = m.source === 'paste';
  updateLanguageFilterUI();
  const baseLabel = isMixedSource() ? `朗读稿 · ${getSourceLangLabel(state.sourceLangFilter)}` : '朗读稿';
  refs.readerCountLabel.textContent = state.settings.granularity === 'sentence' ? `${baseLabel} · 逐句` : baseLabel;
}

/** 同步播放器里「按段 / 逐句」切换按钮的选中状态。 */
function updateGranularityUI() {
  if (!refs.granularityToggle) return;
  const granularity = state.settings.granularity === 'sentence' ? 'sentence' : 'paragraph';
  refs.granularityToggle.querySelectorAll('.gran-btn').forEach((button) => {
    const active = button.dataset.granularity === granularity;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

/** 多语言素材时显示同语言段筛选；单一语言素材隐藏。 */
function updateLanguageFilterUI() {
  const wrap = refs.langFilter;
  if (!wrap) return;
  const info = getSourceLanguageInfo();
  const languages = ['zh', 'en'].filter((lang) => info[lang] && info[lang].count > 0);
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
    const label = getSourceLangLabel(state.sourceLangFilter);
    refs.langFilterNote.textContent = state.langFilterRemembered
      ? `已沿用本站上次选择：${label} · 只朗读与翻译${label}`
      : `只朗读与翻译${label}，其他语言段不混读`;
  }
}

/** 切换同语言段：清空当前译文与预生成队列，按新语言重选音色、语速后重建朗读稿。 */
function switchSourceLangFilter(lang) {
  if (!state.material || !state.sourceLangFilter || state.sourceLangFilter === lang) return;
  if (lang !== 'zh' && lang !== 'en') return;
  const wasActive = state.playing || state.loadingAudio;
  const hadTranslation = Boolean(state.translation);

  // 切换前后段落集合会变：先记下当前段落在旧列表里的位置与文字，
  // 新列表能按文字对上就回到同一段，对不上就按进度比例估算（别直接回到第 1 段）。
  const previousBlocks = getSourceBlocks();
  const previousChunk = state.chunks[state.currentIndex];
  const previousBlock = previousChunk ? previousChunk.blockIndex : 0;
  const previousText = previousBlocks[previousBlock] ? previousBlocks[previousBlock].text : '';
  const previousCount = previousBlocks.length;

  abortTranslation({ silent: true });
  stopBackgroundPrefetch({ silent: true });
  stopPlaybackEngine();
  state.translateError = null;
  state.translation = null;
  state.readSide = 'source';
  state.sourceLangFilter = lang;
  state.langFilterRemembered = true;
  rememberSiteProfile({ filter: lang });

  if (state.settings.autoVoice) state.voice = voiceForSpeechLang(getSourceSpeechLang());
  if (state.settings.autoRateByLanguage) state.settings.rate = rateForSpeechLang(getSourceSpeechLang());
  updateRateUI();
  populateVoiceSelect(refs.voiceSelect, state.voices, state.voice);
  rebuildChunks({ reset: true });

  const nextBlocks = getSourceBlocks();
  let targetBlock = previousText ? nextBlocks.findIndex((block) => block.text === previousText) : -1;
  if (targetBlock < 0 && previousCount > 0 && nextBlocks.length > 0) {
    targetBlock = Math.min(nextBlocks.length - 1, Math.round((previousBlock / previousCount) * nextBlocks.length));
  }
  if (targetBlock < 0) targetBlock = 0;
  state.currentIndex = state.chunks.length ? readingIndex(state.chunks, targetBlock) : -1;

  renderReader();
  updateMaterialHeader();
  updateTranslationUI();
  updatePlayerUI();
  applyReadingHighlight(false);
  setStatus(`已切换到${getSourceLangLabel(lang)}，点击播放开始听`);
  updatePlayerUI();
  if (hadTranslation) toast(`已切换到${getSourceLangLabel(lang)}，原译文已清空`, 'info');
  scheduleAutoPrefetch();
  if (wasActive && state.chunks.length) playIndex(state.currentIndex, { autoPlay: true });
}

function updatePlayerUI() {
  const hasChunks = state.chunks.length > 0;
  const total = state.chunks.length;
  const idx = state.currentIndex;

  refs.focusReader.hidden = !hasChunks;
  refs.playBtn.disabled = !hasChunks;
  refs.prevBtn.disabled = !hasChunks || total <= 1 || idx <= 0;
  refs.nextBtn.disabled = !hasChunks || total <= 1 || idx >= total - 1;

  const loading = state.loadingAudio;
  const playing = state.playing && !loading;
  refs.playBtn.classList.toggle('is-loading', loading);
  refs.playBtn.classList.toggle('is-playing', playing);
  refs.playIconUse.setAttribute('href', playing ? '#i-pause' : '#i-play');
  refs.playBtn.setAttribute('aria-label', loading ? '取消等待并暂停' : playing ? '暂停朗读' : state.finished ? '重新朗读' : '开始朗读');
  refs.playBtn.title = refs.playBtn.getAttribute('aria-label') + '（空格键）';
  const word = unitWord();
  refs.prevBtn.setAttribute('aria-label', `上一${word}`);
  refs.prevBtn.title = `上一${word}`;
  refs.nextBtn.setAttribute('aria-label', `下一${word}`);
  refs.nextBtn.title = `下一${word}`;
  refs.seekRange.setAttribute('aria-label', `朗读进度（按${word}跳转）`);
  updateGranularityUI();

  const position = seekPosition(idx, total, state.finished);
  refs.seekRange.disabled = total <= 1;
  refs.seekRange.max = String(position.max);
  if (!seeking || !hasChunks) {
    refs.seekRange.value = String(position.index);
    setRangeFill(refs.seekRange, position.percent);
    refs.seekRange.setAttribute('aria-valuetext', hasChunks ? `第 ${position.index + 1} ${word}，共 ${total} ${word}` : '暂无内容');
  }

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

let lastMeasure = {};
function updateMaterialMeta(rate = state.settings.rate) {
  const m = state.material;
  if (!m) return;
  if (lastMeasure.material !== m || lastMeasure.filter !== state.sourceLangFilter) {
    const blocks = getSourceBlocks();
    lastMeasure = { material: m, filter: state.sourceLangFilter, value: measureText(blocks.length ? blocks : m.blocks) };
  }
  const measure = lastMeasure.value;
  const segmentLabel = isMixedSource() ? ` · ${getSourceLangLabel(state.sourceLangFilter)}` : '';
  refs.materialMeta.textContent = `${formatCount(measure.unitCount)} ${measure.unitLabel} · ${formatDurationLabel(measure.seconds / clampRate(rate))}${segmentLabel}`;
}

let seeking = false;
function updateChunkInfo() {
  if (seeking) return;
  if (!state.chunks.length) {
    refs.playerChunkInfo.textContent = '';
    return;
  }
  let text = `第 ${Math.max(1, state.currentIndex + 1)} / ${state.chunks.length} ${unitWord()}`;
  if (state.hasStarted && !state.loadingAudio && audio.src && Number.isFinite(audio.duration) && audio.duration > 0) {
    const current = state.finished ? audio.duration : Math.min(audio.currentTime || 0, audio.duration);
    text += ` · ${formatClock(current)} / ${formatClock(audio.duration)}`;
  }
  if (refs.playerChunkInfo.textContent !== text) refs.playerChunkInfo.textContent = text;
}

function updateRateUI() {
  const rate = clampRate(state.settings.rate);
  refs.rateSlider.value = String(rate);
  setRangeFill(refs.rateSlider, ((rate - 0.5) / 1.5) * 100);
  refs.rateValue.textContent = `${rate.toFixed(2)}×`;
  updateMaterialHeader();
}

let highlightedBlock = null;
let highlightedSentence = null;
function clearReadingHighlight() {
  highlightedBlock?.classList.remove('is-reading');
  highlightedSentence?.classList.remove('is-reading-sentence');
  highlightedBlock = highlightedSentence = null;
}

function applyReadingHighlight(scroll = true) {
  clearReadingHighlight();
  const chunk = state.chunks[state.currentIndex];
  if (!state.hasStarted || !chunk) return;
  const row = refs.readerContent.children[chunk.blockIndex];
  const block = row?.querySelector(`[data-side="${state.readSide}"]`);
  if (!block) return;
  highlightedBlock = block;
  block.classList.add('is-reading');
  if (Number.isInteger(chunk.sentenceIndex)) {
    highlightedSentence = block.children[chunk.sentenceIndex] || null;
    highlightedSentence?.classList.add('is-reading-sentence');
  }
  const el = highlightedSentence || block;
  if (scroll) {
    try {
      el.scrollIntoView({ block: 'center', behavior: reduceMotion.matches ? 'auto' : 'smooth' });
    } catch (error) {
      el.scrollIntoView();
    }
  }
}

function renderReader() {
  clearReadingHighlight();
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
  el.title = `点击从这一${unitWord()}开始朗读${side === 'translation' ? '译文' : '原文'}`;
  el.tabIndex = 0;
  el.setAttribute('aria-keyshortcuts', 'Enter');
  if (state.settings.granularity === 'sentence') {
    const sentences = splitSentences(text);
    if (sentences.length) {
      const cjkEdge = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/;
      sentences.forEach((sentence, index) => {
        if (index > 0) {
          const prev = sentences[index - 1];
          if (!cjkEdge.test(prev.slice(-1)) && !cjkEdge.test(sentence.charAt(0))) el.append(' ');
        }
        const span = document.createElement('span');
        span.className = 'reader-sentence';
        span.dataset.sentenceIndex = String(index);
        span.textContent = sentence;
        el.append(span);
      });
      return el;
    }
  }
  el.textContent = text;
  return el;
}

// ---------------------------------------------------------------------------
// 语音服务探测
// ---------------------------------------------------------------------------
async function probeBridge(url) {
  const base = normalizeBridgeUrl(url);
  const options = { signal: AbortSignal.timeout(2600), cache: 'no-store' };
  const addressSpace = bridgeAddressSpace(base);
  if (addressSpace) options.targetAddressSpace = addressSpace;
  try {
    const response = await fetch(`${base}/health`, options);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (!data || data.ok !== true) throw new Error('服务返回异常');
    return { ok: true, data, url: base };
  } catch (error) {
    // AbortSignal.timeout 超时抛的是 TimeoutError；用户主动取消才是 AbortError。
    const name = error && error.name;
    const reason = name === 'TimeoutError' || name === 'AbortError'
      ? '连接超时'
      : error && error.message ? error.message : '无法连接';
    return { ok: false, error: reason, url: base };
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
function persistAudioBlob(key, blob, meta = null) {
  state.persistedKeys.add(key);
  putCachedAudio(key, blob, meta)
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
  const options = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(45000),
    body: JSON.stringify({ text, voice, rate: toEdgeRate(rate), pitch: '+0Hz' })
  };
  const addressSpace = bridgeAddressSpace(state.settings.bridgeUrl);
  if (addressSpace) options.targetAddressSpace = addressSpace;

  let response = null;
  try {
    response = await fetch(`${state.settings.bridgeUrl}/synthesize`, options);
  } catch (error) {
    if (error && error.name === 'TimeoutError') {
      const timeoutError = new Error('语音合成超时，请检查网络后重试。');
      timeoutError.code = 'TTS_TIMEOUT';
      throw timeoutError;
    }
    setBridgeOfflineUI();
    state.bridgeOk = false;
    const networkError = new Error('BRIDGE_OFFLINE');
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
    throw serverError;
  }

  const blob = await response.blob();
  if (!blob || !blob.size) {
    throw new Error('语音服务返回了空音频，请重试。');
  }
  rememberAudioBlob(key, blob);
  if (persist) {
    const { site, url } = cacheSiteMeta();
    persistAudioBlob(key, blob, { text, voice, rateToken: toEdgeRate(rate), site, url });
  }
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
const planFor = createReadingPlan();

function currentPlan() {
  return planFor(state.chunks, state.voice, state.settings.rate, state.settings.granularity);
}

function getPreReadSnapshot() {
  return currentPlan().coverage(isAudioCached);
}

function currentReadingSignature() {
  return currentPlan().signature;
}

function getActivePrefetchJob() {
  const job = state.prefetchJob;
  if (!job || !job.signature) return null;
  return job.signature === currentReadingSignature() ? job : null;
}

/** 接收 Service Worker 广播 / 返回的后台预朗诵状态（任务在后台分段执行，关闭侧栏也会继续）。 */
function applyPrefetchState(job) {
  if (!job || typeof job !== 'object') return;
  const previous = getActivePrefetchJob();
  if (Array.isArray(job.completedKeys)) {
    job.completedKeys.forEach((key) => {
      if (typeof key === 'string' && key) state.persistedKeys.add(key);
    });
  }
  state.prefetchJob = job;
  const current = getActivePrefetchJob();
  if (current && previous && previous.id === current.id && previous.status === 'running' && current.status === 'done') {
    updatePreReadUI();
    if (refs.settingsDialog && refs.settingsDialog.open) updateAudioCacheInfo();
    const skipped = Array.isArray(current.skippedKeys) ? current.skippedKeys.length : 0;
    const { covered, total } = getPreReadSnapshot();
    const summary = `已缓存 ${covered} / ${total} ${unitWord()}`;
    toast(skipped ? `${summary}，跳过 ${skipped} 个片段` : summary, 'success');
    return;
  }
  updatePreReadUI();
  if (current && current.status === 'done' && previous && previous.status === 'running' && refs.settingsDialog && refs.settingsDialog.open) {
    updateAudioCacheInfo();
  }
}

function requestPrefetchStart({ source = 'auto' } = {}) {
  if (!state.material || !state.chunks.length) return Promise.resolve(null);
  const payload = {
    signature: currentReadingSignature(),
    voice: state.voice,
    rate: state.settings.rate,
    bridgeUrl: state.settings.bridgeUrl,
    texts: currentPlan().texts,
    source,
    tabId: state.material && typeof state.material.tabId === 'number' ? state.material.tabId : null,
    ...cacheSiteMeta(state.material)
  };
  return chrome.runtime.sendMessage({ type: 'VB_PREFETCH_START', payload })
    .then((result) => {
      if (result && result.state) applyPrefetchState(result.state);
      return result;
    })
    .catch(() => null);
}

function scheduleAutoPrefetch() {
  if (!state.settings.autoPregen || !state.material || !state.chunks.length) return;
  const signature = currentReadingSignature();
  if (signature && state.prefetchSuppressedSignature === signature) return;
  requestPrefetchStart({ source: 'auto' });
}

function stopBackgroundPrefetch({ notify = false, silent = false, suppress = false } = {}) {
  if (!state.material || !state.chunks.length) return;
  const job = getActivePrefetchJob();
  const signature = currentReadingSignature();
  const active = job && (job.status === 'running' || job.status === 'waiting');
  if (!active) {
    if (notify) toast('当前没有正在进行的预朗诵');
    return;
  }
  if (suppress && signature) state.prefetchSuppressedSignature = signature;
  state.prefetchJob = { ...job, status: 'stopped', error: '' };
  updatePreReadUI();
  chrome.runtime.sendMessage({ type: 'VB_PREFETCH_STOP', payload: { signature, jobId: job.id } }).catch(() => {});
  if (notify && !silent) toast('已停止后台预朗诵，已合成的段落会保留');
}

function stopBackgroundPrefetchWithSignature(signature) {
  if (!signature) return;
  chrome.runtime.sendMessage({ type: 'VB_PREFETCH_STOP', payload: { signature } }).catch(() => {});
}

/** 播放到某一段时，把后面几段提到后台预朗诵队列最前面，减少等待。 */
function boostBackgroundPrefetch(index) {
  if (!state.settings.autoPregen || !state.material || !state.chunks.length) return;
  const job = getActivePrefetchJob();
  if (!job || job.status !== 'running') return;
  const keys = [];
  const base = Number.isInteger(index) ? index : state.currentIndex;
  for (let i = Math.max(0, base) + 1; i < Math.min(state.chunks.length, Math.max(0, base) + 1 + PREGEN_AHEAD); i += 1) {
    keys.push(audioKey(state.chunks[i].text, state.voice, state.settings.rate));
  }
  if (!keys.length) return;
  chrome.runtime.sendMessage({ type: 'VB_PREFETCH_BOOST', payload: { signature: currentReadingSignature(), keys } }).catch(() => {});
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

  const word = unitWord();
  const voice = getVoice(state.voice, state.voices);
  const voiceName = voice ? voice.name || voice.shortName.split('-').pop().replace(/Neural$/, '') : state.voice;
  const rateText = `${clampRate(state.settings.rate).toFixed(2)}×`;
  const snapshot = getPreReadSnapshot();
  const job = getActivePrefetchJob();
  const covered = Math.min(total, Math.max(snapshot.covered, job ? Math.max(0, Math.min(total, Number(job.done) || 0)) : 0));

  if (job && job.status === 'running') {
    const percent = total ? Math.round((covered / total) * 100) : 0;
    panel.className = 'preload-panel is-running';
    refs.preloadBtn.disabled = true;
    refs.preloadBtnLabel.textContent = '预朗诵中…';
    refs.preloadIconUse.setAttribute('href', '#i-download');
    refs.preloadHint.textContent = job.source === 'auto'
      ? '正在后台预存，关闭侧栏后仍会继续。'
      : '正在预存到本机，可以关闭侧栏。';
    refs.preloadProgress.hidden = false;
    refs.preloadProgressBar.value = percent;
    refs.preloadProgressCount.textContent = `${covered} / ${total} ${word}`;
    return;
  }

  if (job && job.status === 'waiting') {
    const percent = total ? Math.round((covered / total) * 100) : 0;
    panel.className = 'preload-panel is-running is-waiting';
    refs.preloadBtn.disabled = false;
    refs.preloadBtnLabel.textContent = '立即重试';
    refs.preloadIconUse.setAttribute('href', '#i-refresh');
    refs.preloadHint.textContent = `预存暂时中断：${job.error || '网络波动'}；正在自动重试（第 ${Number(job.retryRound) || 1} 次），已缓存 ${covered} / ${total} ${word}。语音桥恢复后会自动继续，已合成的部分不会丢失。`;
    refs.preloadProgress.hidden = false;
    refs.preloadProgressBar.value = percent;
    refs.preloadProgressCount.textContent = `${covered} / ${total} ${word}`;
    return;
  }

  refs.preloadProgress.hidden = true;
  refs.preloadBtn.disabled = false;

  if (snapshot.total > 0 && snapshot.covered >= snapshot.total) {
    const playing = state.playing && !state.loadingAudio;
    const skippedCount = job && Array.isArray(job.skippedKeys) ? job.skippedKeys.length : 0;
    const skippedNote = skippedCount ? `（有 ${skippedCount} 段无法合成，已跳过）` : '';
    panel.className = 'preload-panel is-ready';
    refs.preloadBtnLabel.textContent = playing ? '暂停朗读' : '直接播放';
    refs.preloadIconUse.setAttribute('href', playing ? '#i-pause' : '#i-play');
    refs.preloadHint.textContent = playing
      ? `已预存 ${total} ${word} · ${voiceName} · ${rateText}，正在直接播放缓存语音。${skippedNote}`
      : `已预存 ${total} ${word} · ${voiceName} · ${rateText}，点「直接播放」无需等待合成。${skippedNote}`;
    return;
  }

  if (job && job.status === 'done') {
    const skippedCount = Array.isArray(job.skippedKeys) ? job.skippedKeys.length : 0;
    const firstNote = Array.isArray(job.skipNotes) && job.skipNotes[0] ? job.skipNotes[0] : '';
    panel.className = 'preload-panel';
    refs.preloadBtnLabel.textContent = skippedCount ? '重新预朗诵' : '预朗诵';
    refs.preloadIconUse.setAttribute('href', skippedCount ? '#i-refresh' : '#i-download');
    refs.preloadHint.textContent = skippedCount
      ? `后台预朗诵已结束：已缓存 ${snapshot.covered} / ${total} ${word}，另有 ${skippedCount} 段无法合成已跳过${firstNote ? `（${firstNote}）` : ''}。`
      : `后台预朗诵已结束（已缓存 ${snapshot.covered} / ${total} ${word}）。`;
    return;
  }

  if (job && job.status === 'error') {
    panel.className = 'preload-panel is-error';
    refs.preloadBtnLabel.textContent = covered > 0 ? '继续预朗诵' : '重试预朗诵';
    refs.preloadIconUse.setAttribute('href', '#i-refresh');
    refs.preloadHint.textContent = `后台预朗诵中断：${job.error || '语音服务暂时不可用'}（已缓存 ${snapshot.covered} / ${total} ${word}）。点按钮可重新开始，已合成的部分不会重复合成。`;
    return;
  }

  if (job && job.status === 'stopped') {
    panel.className = 'preload-panel';
    refs.preloadBtnLabel.textContent = '继续预朗诵';
    refs.preloadIconUse.setAttribute('href', '#i-download');
    refs.preloadHint.textContent = `已暂停后台预朗诵（已缓存 ${snapshot.covered} / ${total} ${word}），点「继续预朗诵」按 ${voiceName} · ${rateText} 分段补齐。`;
    return;
  }

  panel.className = 'preload-panel';
  refs.preloadBtnLabel.textContent = '预朗诵';
  refs.preloadIconUse.setAttribute('href', '#i-download');
  refs.preloadHint.textContent = snapshot.covered > 0
    ? `已缓存 ${snapshot.covered} / ${total} ${word}，点「预朗诵」按 ${voiceName} · ${rateText} 补齐其余${word}。`
    : (state.settings.autoPregen
      ? `后台会自动按 ${voiceName} · ${rateText} 分段预朗诵整篇；也可以点「预朗诵」立即开始。`
      : `${voiceName} · ${rateText}，提前合成后可直接播放。`);
}

function startPreRead() {
  if (!state.material || !state.chunks.length) return;
  const snapshot = getPreReadSnapshot();
  if (!snapshot.total) return;
  if (snapshot.covered === snapshot.total) {
    updatePreReadUI();
    toast('当前内容已预存，可直接播放', 'success');
    return;
  }
  const job = getActivePrefetchJob();
  if (job && job.status === 'running') return;
  state.prefetchSuppressedSignature = '';
  state.preReadError = null;
  requestPrefetchStart({ source: 'manual' });
}

function onPreReadButtonClick() {
  if (!state.material || !state.chunks.length) return;
  const job = getActivePrefetchJob();
  if (job && job.status === 'running') return;
  if (job && job.status === 'waiting') {
    state.prefetchSuppressedSignature = '';
    state.preReadError = null;
    requestPrefetchStart({ source: 'manual' });
    return;
  }
  const snapshot = getPreReadSnapshot();
  if (snapshot.total > 0 && snapshot.covered === snapshot.total) {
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
      : '尚无语音缓存。后台预朗诵会自动提前合成整篇，也可以在任何素材上手动点「预朗诵」。';
  } catch (error) {
    refs.audioCacheInfo.textContent = '当前环境无法读取语音缓存（IndexedDB 不可用）。';
  }
}

async function updateSiteCacheInfo() {
  if (!refs.siteCacheInfo) return;
  try {
    const [siteCache, englishCache] = await Promise.all([loadSiteCache(), loadEnglishAnalysisCache()]);
    const siteCount = Object.keys((siteCache && siteCache.profiles) || {}).length;
    const pageCount = Object.keys((siteCache && siteCache.materials) || {}).length;
    const analysisCount = Object.keys((englishCache && englishCache.entries) || {}).length;
    refs.siteCacheInfo.textContent = (siteCount || pageCount || analysisCount)
      ? `已记住 ${siteCount} 个站点 · ${pageCount} 篇朗读稿 · ${analysisCount} 条 AI 分析（模型 / 水平等设置未变时直接复用）`
      : '按站点记住语言识别、页面朗读稿与英语分析结果；设置未变时下次直接复用，不再重新生成。';
  } catch (error) {
    refs.siteCacheInfo.textContent = '按站点记住语言识别、页面朗读稿与英语分析结果';
  }
}

// ---------------------------------------------------------------------------
// 异常诊断与上报（本地诊断日志，一键导出）
// ---------------------------------------------------------------------------
function diagEnvironmentMeta() {
  const s = state.settings || {};
  let version = '';
  try { version = chrome.runtime.getManifest().version; } catch (error) { /* 忽略 */ }
  return {
    version,
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
    platform: typeof navigator !== 'undefined' ? (navigator.platform || '') : '',
    at: new Date().toISOString(),
    settings: {
      bridgeUrl: s.bridgeUrl || '',
      provider: s.provider || '',
      granularity: s.granularity || 'paragraph',
      autoPregen: s.autoPregen !== false,
      autoVoice: s.autoVoice !== false,
      autoRateByLanguage: s.autoRateByLanguage !== false,
      rate: s.rate,
      voice: s.voice,
      languageRates: s.languageRates || {},
      languageVoices: s.languageVoices || {}
    }
  };
}

async function updateDiagInfo() {
  if (!refs.diagInfo) return;
  try {
    const entries = await loadDiagEntries();
    const summary = summarizeDiag(entries);
    if (!summary.total) {
      refs.diagInfo.textContent = '尚未记录诊断日志；异常会自动记录在本地（不出本机），可一键导出用于分析「显示正在朗读却没声音」等问题。';
      return;
    }
    const last = summary.lastError && summary.lastError.event ? `，最近异常：${summary.lastError.event}` : '';
    refs.diagInfo.textContent = `本地已记录 ${summary.total} 条（异常 ${summary.errors} · 警告 ${summary.warns}）${last}。日志不出本机，导出后可发给开发者分析。`;
  } catch (error) {
    refs.diagInfo.textContent = '诊断日志暂不可用。';
  }
}

async function exportDiagnostics() {
  try {
    const entries = await loadDiagEntries();
    let session = null;
    let prefetch = null;
    try {
      const stored = await chrome.storage.session.get(['vbPageSession', 'vbPrefetchJob']);
      const raw = stored && stored.vbPageSession;
      if (raw) {
        session = {
          title: String(raw.title || '').slice(0, 80),
          url: String(raw.url || '').slice(0, 200),
          lang: raw.lang || '',
          source: raw.source || '',
          rate: raw.rate,
          voice: raw.voice || '',
          granularity: raw.granularity || '',
          currentIndex: raw.currentIndex,
          blocks: Array.isArray(raw.blocks) ? raw.blocks.length : 0,
          playing: Boolean(raw.playing),
          updatedAt: raw.updatedAt
        };
      }
      const job = stored && stored.vbPrefetchJob;
      if (job) {
        prefetch = {
          status: job.status || '',
          done: job.done,
          total: job.total,
          retryRound: job.retryRound,
          error: String(job.error || '').slice(0, 120)
        };
      }
    } catch (error) {
      // 会话信息读取失败不影响导出
    }
    const report = buildDiagReport({
      entries,
      meta: { ...diagEnvironmentMeta(), session, prefetch }
    });
    const text = JSON.stringify(report, null, 2);
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
    link.href = url;
    link.download = `shengyi-diag-v${report.meta.version || '0'}-${stamp}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (error) { /* 忽略 */ } }, 5000);
    state.diagLastExportAt = Date.now();
    toast(`诊断日志已导出（${entries.length} 条）`, 'success');
  } catch (error) {
    toast('导出诊断日志失败，请重试', 'error');
  }
}

async function clearDiagnostics() {
  try {
    await clearDiagEntries();
    await updateDiagInfo();
    toast('诊断日志已清空', 'success');
  } catch (error) {
    toast('清空诊断日志失败，请重试', 'error');
  }
}

/** 切换按段 / 逐句朗读：保留在当前段落位置，重建朗读片段并同步后台预朗诵。 */
function setGranularity(next) {
  const target = next === 'sentence' ? 'sentence' : 'paragraph';
  if (state.settings.granularity === target) return;
  if (!state.material || !state.chunks.length) {
    state.settings.granularity = target;
    saveSettings(state.settings).catch(() => {});
    updateGranularityUI();
    if (state.material) updateMaterialHeader();
    return;
  }
  const wasPlaying = state.playing || state.loadingAudio;
  const currentBlock = state.chunks[state.currentIndex] ? state.chunks[state.currentIndex].blockIndex : 0;
  stopBackgroundPrefetch({ silent: true });
  stopPlaybackEngine();
  state.settings.granularity = target;
  state.prefetchSuppressedSignature = '';
  state.preReadError = null;
  saveSettings(state.settings).catch(() => {});
  rebuildChunks({ reset: true });
  const start = readingIndex(state.chunks, currentBlock);
  state.currentIndex = state.chunks.length ? start : -1;
  updateGranularityUI();
  updateRateUI();
  renderReader();
  updatePlayerUI();
  updateMaterialHeader();
  applyReadingHighlight(false);
  setStatus(`已切换为${target === 'sentence' ? '逐句' : '按段'}朗读，点击播放开始听`);
  updatePlayerUI();
  if (!state.chunks.length) return;
  scheduleAutoPrefetch();
  if (wasPlaying) playIndex(start, { autoPlay: true });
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

  // 侧边栏开始发声时，关闭正在进行的原文朗读，避免两个声音同时响。
  chrome.runtime.sendMessage({ type: 'VB_PAGE_REQUEST', action: 'stop' }).catch(() => {});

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

  // 把后面几段提到后台分段预朗诵的最前面，减少连续播放时的等待。
  boostBackgroundPrefetch(targetIndex);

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
  setStatus(state.chunks.length > 1 ? `已定位，点击播放从这一${unitWord()}开始` : '已定位，点击播放开始');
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
  state.voice = nextVoice;
  updateReaderStatus();
  // 记住手动选择：同时写入全局音色与该语言的默认音色，换网站后仍然生效
  state.settings = applyManualSpeechChoice(state.settings, currentSpeechLang(), { voice: nextVoice });
  saveSettings(state.settings).catch(() => {});
  scheduleAutoPrefetch();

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
  // 手动调整同时写入「该语言的默认语速」，否则换网站 / 换素材后会被分语言默认值覆盖
  state.settings = applyManualSpeechChoice(state.settings, currentSpeechLang(), { rate: nextRate });
  updateRateUI();
  updatePlayerUI();
  if (!changed) return;
  saveSettings(state.settings).catch(() => {});
  scheduleAutoPrefetch();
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
async function switchReadSide(side, { autoPlay = false, silent = false, startBlockIndex = null, startSentenceIndex = 0 } = {}) {
  if (side !== 'source' && side !== 'translation') return;
  if (side === 'translation' && !state.translation) {
    if (!silent) toast('还没有译文，先点「一键翻译」。', 'info');
    return;
  }
  if (state.readSide === side) return;

  // 没显式指定起点时保持当前段落：切原文 / 译文不该把进度打回第 1 段。
  const previousChunk = state.chunks[state.currentIndex];
  const previousBlock = previousChunk ? previousChunk.blockIndex : 0;
  const wasActive = autoPlay || state.playing || state.loadingAudio;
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
  // 显式起点（点了某句）就精确落到那一句；否则回到切换前的段落（同一段在新语言下，
  // 从该段第一句开始），而不是永远跳回第 1 段。
  const keepBlock = startBlockIndex == null ? previousBlock : startBlockIndex;
  const keepSentence = startBlockIndex == null ? 0 : startSentenceIndex;
  state.currentIndex = state.chunks.length ? readingIndex(state.chunks, keepBlock, keepSentence) : -1;
  renderReader();
  updateTranslationUI();
  updatePlayerUI();
  applyReadingHighlight(false);
  scheduleAutoPrefetch();

  if (wasActive && state.chunks.length) {
    setStatus(side === 'translation' ? '正在朗读译文' : '正在朗读原文');
    await playIndex(state.currentIndex, { autoPlay: true });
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
  refs.focusReader.disabled = state.translating;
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
  set(key, value, meta = null) {
    const entry = { v: value, t: Date.now() };
    if (meta && typeof meta === 'object') {
      if (typeof meta.source === 'string' && meta.source) entry.source = meta.source.slice(0, 300);
      if (typeof meta.target === 'string' && meta.target) entry.target = meta.target;
      if (typeof meta.targetLabel === 'string' && meta.targetLabel) entry.targetLabel = meta.targetLabel;
      if (typeof meta.engine === 'string' && meta.engine) entry.engine = meta.engine;
      if (typeof meta.engineLabel === 'string' && meta.engineLabel) entry.engineLabel = meta.engineLabel;
      // 站点归属：仅用于缓存管理里按站点查看 / 清理，不参与缓存键。
      if (typeof meta.site === 'string' && meta.site) entry.site = meta.site.slice(0, 120);
      if (typeof meta.url === 'string' && meta.url) entry.url = meta.url.slice(0, 400);
    }
    state.cache[key] = entry;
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
  const wasPlayingBeforeTranslate = state.playing || state.loadingAudio;

  if (refs.app.classList.contains('is-focused')) setFocusMode(false);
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
      ...cacheSiteMeta(materialRef),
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
      // 自动切到译文朗读时，也从当前段落开始，而不是回到第 1 段。
      const previousBlock = state.chunks[state.currentIndex] ? state.chunks[state.currentIndex].blockIndex : 0;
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
      state.currentIndex = state.chunks.length ? readingIndex(state.chunks, previousBlock) : -1;
      renderReader();
      updateTranslationUI();
      updatePlayerUI();
      applyReadingHighlight(false);
      scheduleAutoPrefetch();
      toast(`翻译完成 · ${result.engineLabel}`, 'success');
      if (wasPlayingBeforeTranslate && state.chunks.length) {
        setStatus('翻译完成，正在朗读译文');
        await playIndex(state.currentIndex, { autoPlay: true });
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
  stopBackgroundPrefetch({ silent: true });
  stopPlaybackEngine();
}

/**
 * 把当前页面的语言识别结果（主语言、中文/English 段统计、所选语言段）记到站点画像里，
 * 同一网站下次打开时可直接复用（设置未变 / 识别版本一致时有效）。
 */
function rememberSiteProfile({ filter } = {}) {
  const m = state.material;
  if (!m || m.source !== 'page') return;
  const host = normalizeHost(m.url);
  if (!host) return;
  const summary = m.langSummary || summarizeLanguages(m.blocks);
  const nextFilter = filter === 'zh' || filter === 'en' ? filter : state.sourceLangFilter;
  state.siteProfiles = upsertSiteProfile(state.siteProfiles, {
    host,
    name: m.site,
    lang: m.lang,
    summary,
    filter: nextFilter
  });
  saveSiteProfiles(state.siteProfiles).catch(() => {});
}

function setMaterial(material, {
  source,
  autoPlay = false,
  langFilter = undefined,
  langFilterRemembered = false,
  langSummary = null
} = {}) {
  if (!material || !material.blocks.length) {
    toast('没有可朗读的内容。', 'error');
    return;
  }
  abortCurrentWork();
  setFocusMode(false);
  state.material = material;
  material.langSummary = langSummary || summarizeLanguages(material.blocks);
  state.translation = null;
  state.translateError = null;
  state.readSide = 'source';
  state.sourceLangFilter = langFilter === undefined ? initialSourceLangFilter(material) : langFilter;
  state.langFilterRemembered = Boolean(langFilterRemembered);
  rememberSiteProfile();
  const pinnedTarget = state.settings.targetLangPinned && state.settings.targetLang;
  state.target = pinnedTarget || autoTargetForSource(getSourceSpeechLang());
  state.emptyInfo = null;
  state.prefetchSuppressedSignature = '';
  state.prefetchJob = null;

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
  scheduleAutoPrefetch();

  if (autoPlay && state.chunks.length) {
    playIndex(0, { autoPlay: true });
  }
  if (source === 'selection') refs.mainScroll.scrollTo({ top: 0, behavior: reduceMotion.matches ? 'auto' : 'smooth' });
}

async function getActiveTab() {
  if (BOUND_TAB_ID !== null) {
    try {
      return await chrome.tabs.get(BOUND_TAB_ID);
    } catch (error) {
      return null;
    }
  }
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

async function resolveTabForExtract(preferredTabId = null) {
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
  return tab;
}

async function extractFromActiveTab(preferSelection, preferredTabId = null) {
  const tab = await resolveTabForExtract(preferredTabId);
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

async function loadPageMaterial({
  autoPlay = false,
  fromEmpty = false,
  tabId = null,
  preferSelection = false,
  force = false
} = {}) {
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
    let material = null;
    let tab = null;
    let cached = null;

    // 同一个页面在缓存有效期内直接复用上次的朗读稿（跳过正文提取与语言识别）。
    // 手动点「提取本页 / 重新提取」会传 force: true，强制重新识别并更新缓存。
    if (!preferSelection) {
      tab = await resolveTabForExtract(tabId);
      if (!force) {
        const stored = await getSiteMaterial(tab.url).catch(() => null);
        if (isMaterialReusable(stored)) cached = stored;
      }
    }

    if (cached) {
      material = materialFromExtractor({
        ok: true,
        source: 'page',
        title: cached.title,
        url: cached.url,
        site: cached.site,
        blocks: cached.blocks,
        truncated: cached.truncated
      }, 'page', tab);
      material.reused = true;
      material.cachedAt = cached.savedAt;
    } else {
      let response = null;
      ({ tab, response } = await extractFromActiveTab(preferSelection, tabId));
      // 没有选区时，「有选中读选中、没选中读正文」自动回退到整页正文；
      // 回退后若该页面有可复用的朗读稿缓存，同样直接复用。
      let usedSelection = preferSelection && Boolean(response && response.ok && response.source === 'selection');
      if (preferSelection && response && !response.ok && response.code === 'NO_SELECTION') {
        usedSelection = false;
        state.extractingSource = 'page';
        updateExtractControls();
        if (!force) {
          const stored = await getSiteMaterial(tab.url).catch(() => null);
          if (isMaterialReusable(stored)) cached = stored;
        }
        if (!cached) ({ tab, response } = await extractFromActiveTab(false, tabId));
      }
      if (cached) {
        material = materialFromExtractor({
          ok: true,
          source: 'page',
          title: cached.title,
          url: cached.url,
          site: cached.site,
          blocks: cached.blocks,
          truncated: cached.truncated
        }, 'page', tab);
        material.reused = true;
        material.cachedAt = cached.savedAt;
      } else {
        if (!response || !response.ok) {
          const error = new Error((response && response.message) || '没有识别到足够的正文内容');
          error.userMessage = response && response.code === 'NO_SELECTION'
            ? '请先在页面上选中一段文字，再点「读选中」；或者直接点「提取本页」。'
            : (response && response.message) || '没有识别到足够的正文内容。可以选中文字后点「读选中」，或把文字粘贴进来。';
          throw error;
        }
        const source = usedSelection ? 'selection' : 'page';
        material = materialFromExtractor(response, source, tab);
        if (source === 'page') {
          const entry = buildMaterialCacheEntry({
            url: material.url,
            site: material.site,
            title: material.title,
            blocks: material.blocks,
            truncated: material.truncated
          });
          if (entry) await putSiteMaterial(entry).catch(() => {});
        }
      }
    }

    if (!material.blocks.length) {
      const error = new Error('提取结果为空');
      error.userMessage = '没有识别到正文。可以选中文字后点「读选中」，或把文字粘贴进来。';
      throw error;
    }

    // 站点语言识别：同一站点曾记住语言段且本页仍有该语言段时直接沿用。
    const summary = summarizeLanguages(material.blocks);
    const host = normalizeHost(material.url);
    const profile = host ? state.siteProfiles[host] || null : null;
    const resolved = resolveSiteFilter(summary, profile, { preferredLang: material.lang });

    state.extracting = false;
    state.extractingSource = null;
    updateExtractControls();
    setMaterial(material, {
      source: material.source === 'selection' ? 'selection' : 'page',
      autoPlay,
      langFilter: resolved.filter,
      langFilterRemembered: resolved.remembered,
      langSummary: summary
    });
    if (material.reused) {
      toast(`已复用上次识别结果（${material.site || host || '当前页面'}）`, 'info');
    }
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
  if (!select) return;
  const filtered = state.voices.filter((voice) => String(voice.locale || '').startsWith(scope));
  if (!filtered.length) populateVoiceSelect(select, state.voices, selected);
  else populateVoiceSelect(select, filtered, selected);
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
  if (refs.manageTranslateCacheBtn) refs.manageTranslateCacheBtn.disabled = false;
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

function notionVocabConfigured(settings = state.settings) {
  return Boolean(settings.notion && settings.notion.token && normalizeNotionId(settings.notion.vocabTargetId));
}

async function createVocabDatabaseFromForm() {
  hideResult(refs.notionVocabResult);
  const token = refs.notionTokenInput.value.trim();
  const rawParent = refs.notionTargetInput.value.trim();
  if (!token) {
    showResult(refs.notionVocabResult, 'error', '请先填写 Notion Integration Token。');
    refs.notionTokenInput.focus();
    return;
  }
  if (!normalizeNotionId(rawParent)) {
    showResult(refs.notionVocabResult, 'error', '请先在上方「数据库 / 页面」目标输入框粘贴一个已连接集成的父页面链接（或 32 位页面 ID），再新建词卡库。');
    refs.notionTargetInput.focus();
    return;
  }
  const originalLabel = refs.notionVocabCreateBtn.textContent;
  refs.notionVocabCreateBtn.disabled = true;
  refs.notionVocabCreateBtn.textContent = '正在创建词卡库…';
  try {
    const created = await notionCreateVocabDatabase({ token }, rawParent);
    refs.notionVocabTargetInput.value = created.id;
    showResult(refs.notionVocabResult, 'success', `已创建「${created.title}」数据库并填入链接；点击「保存设置」后生效。`);
    toast('已创建 Notion 词卡数据库', 'success');
  } catch (error) {
    showResult(refs.notionVocabResult, 'error', (error && error.message) || '创建词卡库失败：请确认上方填写的是已连接集成的父页面链接（不是数据库链接）。');
  } finally {
    refs.notionVocabCreateBtn.disabled = false;
    refs.notionVocabCreateBtn.textContent = originalLabel;
  }
}

function fillSettingsForm() {
  const s = state.settings;
  showSettingsError(null);
  hideResult(refs.bridgeTestResult);
  hideResult(refs.aiTestResult);
  refs.bridgeUrlInput.value = s.bridgeUrl;
  LANG_RATE_KEYS.forEach((lang) => {
    const select = refs.langVoiceSelects[lang];
    if (!select) return;
    const selected = (s.languageVoices && s.languageVoices[lang]) || (lang === 'zh' ? s.voiceZh : lang === 'en' ? s.voiceEn : '');
    populateScopedVoiceSelect(select, lang, selected);
  });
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
  refs.notionVocabTargetInput.value = s.notion.vocabTargetId || '';
  hideResult(refs.notionVocabResult);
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
  updateSiteCacheInfo();
  updateDiagInfo();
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

  // Notion 配置：允许完全留空；填了 Token 时至少需要摘抄目标或词卡数据库之一。
  const notionType = currentNotionTargetTypeFromForm();
  const notionToken = refs.notionTokenInput.value.trim();
  const notionRawTarget = refs.notionTargetInput.value.trim();
  const notionRawVocab = refs.notionVocabTargetInput.value.trim();
  let notionTargetId = '';
  let notionVocabTargetId = '';
  if (notionRawTarget) {
    notionTargetId = normalizeNotionId(notionRawTarget);
    if (!notionTargetId) {
      showSettingsError('Notion 链接或 ID 无法识别：请粘贴 Notion 数据库 / 页面链接，或 32 位 ID。', refs.notionTargetInput, 'notion');
      return;
    }
  }
  if (notionRawVocab) {
    notionVocabTargetId = normalizeNotionId(notionRawVocab);
    if (!notionVocabTargetId) {
      showSettingsError('Notion 词卡数据库链接或 ID 无法识别：请粘贴数据库链接或 32 位 ID。', refs.notionVocabTargetInput, 'notion');
      return;
    }
  }
  if (notionToken || notionTargetId || notionVocabTargetId) {
    if (!notionToken) {
      showSettingsError('已填写 Notion 目标，还需要填写 Integration Token。', refs.notionTokenInput, 'notion');
      return;
    }
    if (!notionTargetId && !notionVocabTargetId) {
      showSettingsError(`请填写 Notion ${notionType === 'page' ? '页面' : '数据库'}链接或 32 位 ID（或填写英语词卡数据库链接）。`, refs.notionTargetInput, 'notion');
      return;
    }
  }
  const notionConfig = {
    token: notionToken,
    targetType: notionType,
    targetId: notionTargetId,
    attachAudio: refs.notionDefaultAudio.checked,
    vocabTargetId: notionVocabTargetId
  };

  const previous = state.settings;
  const oldRate = state.settings.rate;
  const speechLang = currentSpeechLang();
  const nextLanguageRates = readLanguageRatesFromForm();
  const nextLanguageVoices = {};
  LANG_RATE_KEYS.forEach((lang) => {
    const select = refs.langVoiceSelects[lang];
    if (select && select.value) nextLanguageVoices[lang] = select.value;
  });
  const nextVoiceZh = nextLanguageVoices.zh || refs.settingVoiceZh.value;
  const nextVoiceEn = nextLanguageVoices.en || refs.settingVoiceEn.value;
  let next = normalizeSettings({
    bridgeUrl,
    provider,
    openai,
    voiceZh: nextVoiceZh,
    voiceEn: nextVoiceEn,
    languageVoices: nextLanguageVoices,
    voice: state.voice,
    rate: oldRate,
    languageRates: nextLanguageRates,
    autoRateByLanguage: refs.settingAutoRate.checked,
    autoPregen: refs.settingAutoPregen.checked,
    autoVoice: refs.settingAutoVoice.checked,
    // 这几项不在设置弹窗里编辑，但必须原样保留，否则保存设置会把它们重置成默认值
    granularity: state.settings.granularity,
    targetLang: state.settings.targetLang,
    targetLangPinned: state.settings.targetLangPinned,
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

  const previousReadingSignature = currentReadingSignature();
  state.settings = saved;
  state.voice = saved.voice;
  populateVoiceSelect(refs.voiceSelect, state.voices, state.voice);
  updateReaderStatus();
  if (speechChanged) {
    stopBackgroundPrefetchWithSignature(previousReadingSignature);
    state.preReadError = null;
  }
  if (!saved.autoPregen) stopBackgroundPrefetchWithSignature(previousReadingSignature);
  if (rateChanged) updateRateUI();
  else updateMaterialHeader();
  updateTranslationUI();
  updatePlayerUI();
  applyReadingHighlight(false);

  if (bridgeChanged) {
    audioCache.clear();
    await refreshBridgeStatus({ notify: false });
  }
  if (saved.autoPregen && state.material && state.chunks.length) {
    state.prefetchSuppressedSignature = '';
    scheduleAutoPrefetch();
  }
  if (speechChanged && (state.playing || state.loadingAudio)) {
    playIndex(state.currentIndex, { autoPlay: true });
  } else if (speechChanged && state.hasStarted && audio.src && !state.finished) {
    playIndex(state.currentIndex, { autoPlay: false });
  }

  if (refs.englishDialog.open) {
    updateEnglishAiChip();
    refreshEnglishNotionNotice();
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
  // 用户手动选过目标语言：记到设置里，换网站后不再被自动推断覆盖
  state.settings.targetLang = nextTarget;
  state.settings.targetLangPinned = true;
  saveSettings(state.settings).catch(() => {});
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
// 缓存管理：逐条查看与删除语音缓存 / 翻译缓存
// ---------------------------------------------------------------------------
function formatCacheBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  if (value >= 1024) return `${Math.max(1, Math.round(value / 1024))} KB`;
  return `${value} B`;
}

function formatCacheTime(ts) {
  const value = Number(ts) || 0;
  if (!value) return '时间未知';
  try {
    return new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  } catch (error) {
    return '时间未知';
  }
}

function cacheRateLabel(token) {
  const match = /^([+-]?\d+)%$/.exec(String(token || ''));
  if (!match) return token || '语速未知';
  return `${(1 + Number(match[1]) / 100).toFixed(2)}×`;
}

function cacheVoiceName(voiceId) {
  const voice = getVoice(voiceId, state.voices);
  if (!voice) return voiceId || '未知音色';
  return voice.name || voice.shortName.split('-').pop().replace(/Neural$/, '') || voiceId;
}

function cacheTargetLabel(entry) {
  if (entry.targetLabel) return entry.targetLabel;
  const found = TARGET_LANGUAGES.find((lang) => lang.code === entry.target);
  if (found) return found.label;
  return entry.target || '历史缓存';
}

function collectTranslationCacheEntries() {
  const now = Date.now();
  const list = [];
  Object.entries(state.cache || {}).forEach(([key, entry]) => {
    if (!entry || typeof entry.v !== 'string' || !entry.v) return;
    if (now - (entry.t || 0) >= CACHE_TTL_MS) return;
    let engine = '';
    if (entry.engineLabel) engine = entry.engineLabel;
    else if (entry.engine) engine = engineLabel(entry.engine, state.settings) || entry.engine;
    else engine = '历史缓存';
    list.push({
      key,
      translation: entry.v,
      source: entry.source || '',
      target: entry.target || '',
      targetLabel: entry.targetLabel || '',
      engineLabel: engine,
      site: entry.site || '',
      url: entry.url || '',
      savedAt: entry.t || 0
    });
  });
  return list.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
}

const CACHE_KIND_KEYS = ['audio', 'translate', 'site', 'english'];
const SITE_FILTER_NONE = '__none__';

function siteFilterValue(site) {
  return site ? String(site) : SITE_FILTER_NONE;
}

function matchesSiteFilter(filter, site) {
  if (filter === 'all') return true;
  return siteFilterValue(site) === filter;
}

function buildSiteFilterOptions(entries, totalCount) {
  const counts = new Map();
  (Array.isArray(entries) ? entries : []).forEach((entry) => {
    const value = siteFilterValue(entry.site);
    counts.set(value, (counts.get(value) || 0) + 1);
  });
  const options = [{ value: 'all', label: `全部站点（${totalCount}）` }];
  Array.from(counts.entries())
    .sort((a, b) => {
      if (a[0] === SITE_FILTER_NONE) return 1;
      if (b[0] === SITE_FILTER_NONE) return -1;
      return a[0].localeCompare(b[0], 'zh-CN');
    })
    .forEach(([value, count]) => {
      options.push({
        value,
        label: value === SITE_FILTER_NONE ? `未标注站点（${count}）` : `${value}（${count}）`
      });
    });
  return options;
}

function filteredAudioCacheEntries() {
  const filters = state.cacheManager.filters;
  const query = filters.audioQuery.trim().toLowerCase();
  return state.cacheManager.audio.filter((entry) => {
    if (filters.audioVoice !== 'all' && entry.voice !== filters.audioVoice) return false;
    if (!matchesSiteFilter(filters.audioSite, entry.site)) return false;
    if (!query) return true;
    return `${entry.text || ''} ${entry.voice || ''} ${cacheVoiceName(entry.voice)} ${entry.site || ''}`.toLowerCase().includes(query);
  });
}

function filteredTranslateCacheEntries() {
  const filters = state.cacheManager.filters;
  const query = filters.translateQuery.trim().toLowerCase();
  return state.cacheManager.translate.filter((entry) => {
    if (filters.translateLang !== 'all' && (entry.target || 'unknown') !== filters.translateLang) return false;
    if (!matchesSiteFilter(filters.translateSite, entry.site)) return false;
    if (!query) return true;
    return `${entry.translation || ''} ${entry.source || ''} ${entry.engineLabel || ''} ${cacheTargetLabel(entry)} ${entry.site || ''}`.toLowerCase().includes(query);
  });
}

function filteredSiteCacheEntries() {
  const filters = state.cacheManager.filters;
  const query = filters.siteQuery.trim().toLowerCase();
  return state.cacheManager.site.filter((entry) => {
    if (filters.siteType !== 'all' && entry.kind !== filters.siteType) return false;
    if (!query) return true;
    const haystack = entry.kind === 'profile'
      ? `${entry.host || ''} ${entry.name || ''} ${siteLangLabel(entry.lang)} ${segmentLabel(entry.filter)}`
      : `${entry.host || ''} ${entry.site || ''} ${entry.title || ''} ${entry.url || ''}`;
    return haystack.toLowerCase().includes(query);
  });
}

function filteredEnglishCacheEntries() {
  const filters = state.cacheManager.filters;
  const query = filters.englishQuery.trim().toLowerCase();
  return state.cacheManager.english.filter((entry) => {
    const site = entry.source ? entry.source.site || '' : '';
    if (!matchesSiteFilter(filters.englishSite, site)) return false;
    if (!query) return true;
    return `${entry.textPreview || ''} ${entry.model || ''} ${entry.level || ''} ${site} ${(entry.source && entry.source.title) || ''}`.toLowerCase().includes(query);
  });
}

function filteredCacheEntriesFor(kind) {
  if (kind === 'translate') return filteredTranslateCacheEntries();
  if (kind === 'site') return filteredSiteCacheEntries();
  if (kind === 'english') return filteredEnglishCacheEntries();
  return filteredAudioCacheEntries();
}

function setCacheSelectOptions(select, options, selectedValue) {
  if (!select) return;
  const signature = options.map((option) => `${option.value}\u0001${option.label}`).join('\u0002');
  if (select.dataset.optionsSig !== signature) {
    const fragment = document.createDocumentFragment();
    options.forEach((option) => {
      const el = document.createElement('option');
      el.value = option.value;
      el.textContent = option.label;
      fragment.append(el);
    });
    select.replaceChildren(fragment);
    select.dataset.optionsSig = signature;
  }
  select.value = options.some((option) => option.value === selectedValue) ? selectedValue : (options[0] ? options[0].value : '');
}

function updateCacheFilterOptions() {
  const cm = state.cacheManager;
  const voiceIds = Array.from(new Set(cm.audio.map((entry) => entry.voice).filter(Boolean)))
    .sort((a, b) => cacheVoiceName(a).localeCompare(cacheVoiceName(b), 'zh-CN'));
  const voiceOptions = [{ value: 'all', label: `全部音色（${cm.audio.length}）` }]
    .concat(voiceIds.map((voiceId) => ({ value: voiceId, label: `${cacheVoiceName(voiceId)} · ${voiceId}` })));
  if (!voiceOptions.some((option) => option.value === cm.filters.audioVoice)) cm.filters.audioVoice = 'all';
  setCacheSelectOptions(refs.cacheAudioVoiceFilter, voiceOptions, cm.filters.audioVoice);

  const audioSiteOptions = buildSiteFilterOptions(cm.audio, cm.audio.length);
  if (!audioSiteOptions.some((option) => option.value === cm.filters.audioSite)) cm.filters.audioSite = 'all';
  setCacheSelectOptions(refs.cacheAudioSiteFilter, audioSiteOptions, cm.filters.audioSite);

  const langMap = new Map();
  cm.translate.forEach((entry) => {
    const value = entry.target || 'unknown';
    if (!langMap.has(value)) {
      langMap.set(value, { value, label: value === 'unknown' ? '历史缓存（未知语言）' : cacheTargetLabel(entry) });
    }
  });
  const langOptions = [{ value: 'all', label: `全部语言（${cm.translate.length}）` }]
    .concat(Array.from(langMap.values()).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN')));
  if (!langOptions.some((option) => option.value === cm.filters.translateLang)) cm.filters.translateLang = 'all';
  setCacheSelectOptions(refs.cacheTranslateLangFilter, langOptions, cm.filters.translateLang);

  const translateSiteOptions = buildSiteFilterOptions(cm.translate, cm.translate.length);
  if (!translateSiteOptions.some((option) => option.value === cm.filters.translateSite)) cm.filters.translateSite = 'all';
  setCacheSelectOptions(refs.cacheTranslateSiteFilter, translateSiteOptions, cm.filters.translateSite);

  const profileCount = cm.site.filter((entry) => entry.kind === 'profile').length;
  const materialCount = cm.site.filter((entry) => entry.kind === 'material').length;
  const siteTypeOptions = [
    { value: 'all', label: `全部类型（${cm.site.length}）` },
    { value: 'profile', label: `站点语言识别（${profileCount}）` },
    { value: 'material', label: `页面朗读稿（${materialCount}）` }
  ];
  if (!siteTypeOptions.some((option) => option.value === cm.filters.siteType)) cm.filters.siteType = 'all';
  setCacheSelectOptions(refs.cacheSiteTypeFilter, siteTypeOptions, cm.filters.siteType);

  const englishSiteOptions = buildSiteFilterOptions(
    cm.english.map((entry) => ({ site: entry.source ? entry.source.site || '' : '' })),
    cm.english.length
  );
  if (!englishSiteOptions.some((option) => option.value === cm.filters.englishSite)) cm.filters.englishSite = 'all';
  setCacheSelectOptions(refs.cacheEnglishSiteFilter, englishSiteOptions, cm.filters.englishSite);
}

function createMetaSpan(text) {
  const span = document.createElement('span');
  span.textContent = text;
  return span;
}

function createCacheRow(kind, entry) {
  const selected = state.cacheManager.selected[kind];
  const row = document.createElement('label');
  row.className = `cache-row${kind === 'translate' ? ' is-translation' : ''}`;
  row.dataset.key = entry.key;

  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.dataset.cacheKind = kind;
  checkbox.dataset.cacheKey = entry.key;
  checkbox.checked = selected.has(entry.key);
  row.classList.toggle('is-selected', checkbox.checked);

  const main = document.createElement('span');
  main.className = 'cache-row-main';
  const preview = document.createElement('span');
  preview.className = 'cache-preview';
  const meta = document.createElement('span');
  meta.className = 'cache-meta';
  const appendTag = (text) => {
    const tag = document.createElement('span');
    tag.className = 'cache-tag';
    tag.textContent = text;
    meta.append(tag);
  };
  const appendSource = (text) => {
    const source = document.createElement('span');
    source.className = 'cache-source';
    source.textContent = text;
    main.append(source);
  };

  if (kind === 'audio') {
    preview.textContent = entry.text ? clip(entry.text, 110) : '（旧缓存，无文本预览）';
    checkbox.setAttribute('aria-label', `选择语音缓存：${entry.text ? entry.text.slice(0, 40) : '无文本预览'}`);
    appendTag(cacheVoiceName(entry.voice));
    meta.append(
      createMetaSpan(`站点：${entry.site || '未标注'}`),
      createMetaSpan(cacheRateLabel(entry.rateToken)),
      createMetaSpan(formatCacheBytes(entry.bytes)),
      createMetaSpan(formatCacheTime(entry.savedAt))
    );
    main.append(preview, meta);
  } else if (kind === 'translate') {
    preview.textContent = clip(entry.translation, 110);
    checkbox.setAttribute('aria-label', `选择翻译缓存：${entry.translation.slice(0, 40)}`);
    appendTag(cacheTargetLabel(entry));
    meta.append(
      createMetaSpan(`站点：${entry.site || '未标注'}`),
      createMetaSpan(entry.engineLabel),
      createMetaSpan(formatCacheTime(entry.savedAt))
    );
    main.append(preview);
    if (entry.source) appendSource(`原文：${clip(entry.source, 96)}`);
    main.append(meta);
  } else if (kind === 'site') {
    if (entry.kind === 'profile') {
      preview.textContent = `站点识别 · ${entry.host}`;
      checkbox.setAttribute('aria-label', `选择站点识别缓存：${entry.host}`);
      appendTag(`主语言 ${siteLangLabel(entry.lang)}`);
      meta.append(
        createMetaSpan(`中文段 ${entry.summary.zh.count} / English 段 ${entry.summary.en.count}`),
        createMetaSpan(`记住的语言段：${entry.filter ? segmentLabel(entry.filter) : '自动'}`),
        createMetaSpan(`更新于 ${formatCacheTime(entry.updatedAt)}`)
      );
      main.append(preview);
      if (entry.name) appendSource(`站点名：${entry.name}`);
      main.append(meta);
    } else {
      preview.textContent = entry.title || '（未命名页面）';
      checkbox.setAttribute('aria-label', `选择页面朗读稿缓存：${entry.title || entry.url}`);
      appendTag('页面朗读稿');
      meta.append(
        createMetaSpan(`站点：${entry.host || entry.site || '未知'}`),
        createMetaSpan(`${Number(entry.blockCount) || 0} 段 · ${formatCount(entry.chars)} 字`),
        createMetaSpan(`缓存于 ${formatCacheTime(entry.savedAt)}`)
      );
      main.append(preview);
      if (entry.url) appendSource(clip(entry.url, 110));
      main.append(meta);
    }
  } else {
    preview.textContent = clip(entry.textPreview || '（无文本预览）', 110);
    checkbox.setAttribute('aria-label', `选择 AI 分析缓存：${(entry.textPreview || '').slice(0, 40)}`);
    appendTag(`CEFR ${entry.level}`);
    meta.append(
      createMetaSpan(`站点：${entry.source && entry.source.site ? entry.source.site : '未标注'}`),
      createMetaSpan(entry.model || '未知模型'),
      createMetaSpan(`生成于 ${formatCacheTime(entry.savedAt)}`)
    );
    main.append(preview);
    if (entry.source && entry.source.title) appendSource(`来源：${clip(entry.source.title, 96)}`);
    main.append(meta);
  }

  row.append(checkbox, main);
  return row;
}

function cacheSummaryTextFor(kind) {
  const cm = state.cacheManager;
  const list = filteredCacheEntriesFor(kind);
  const total = cm[kind].length;
  if (kind === 'audio') {
    const bytes = list.reduce((sum, entry) => sum + (Number(entry.bytes) || 0), 0);
    return list.length === total
      ? `${list.length} 条 · ${formatCacheBytes(bytes)}`
      : `${list.length} / ${total} 条 · ${formatCacheBytes(bytes)}（已筛选）`;
  }
  if (kind === 'site') {
    const profiles = list.filter((entry) => entry.kind === 'profile').length;
    const materials = list.length - profiles;
    const base = `${profiles} 个站点 · ${materials} 篇朗读稿`;
    return list.length === total ? base : `${base}（筛选 ${list.length} / ${total}）`;
  }
  return list.length === total ? `${list.length} 条` : `${list.length} / ${total} 条（已筛选）`;
}

function updateCacheManagerControls() {
  const cm = state.cacheManager;
  if (!refs.cacheDialog) return;

  CACHE_KIND_KEYS.forEach((kind) => {
    const cap = kind[0].toUpperCase() + kind.slice(1);
    const list = filteredCacheEntriesFor(kind);
    const selectAll = refs[`cache${cap}SelectAll`];
    const summary = refs[`cache${cap}Summary`];
    if (selectAll) {
      const selected = cm.selected[kind];
      const inView = list.filter((entry) => selected.has(entry.key)).length;
      selectAll.disabled = list.length === 0 || cm.busy;
      selectAll.checked = list.length > 0 && inView === list.length;
      selectAll.indeterminate = inView > 0 && inView < list.length;
    }
    if (summary) summary.textContent = cacheSummaryTextFor(kind);
  });

  const kind = state.cacheDialogTab;
  const selectedCount = cm.selected[kind].size;
  const total = cm[kind].length;
  if (refs.cacheDeleteSelectedBtn) {
    refs.cacheDeleteSelectedBtn.disabled = selectedCount === 0 || cm.busy;
    refs.cacheDeleteSelectedBtn.textContent = cm.busy ? '正在删除…' : `删除所选 (${selectedCount})`;
  }
  if (refs.cacheClearAllBtn) {
    refs.cacheClearAllBtn.disabled = total === 0 || cm.busy;
    refs.cacheClearAllBtn.textContent = cm.clearAllArmed ? '再点一次确认清空' : '清空本类全部';
    refs.cacheClearAllBtn.classList.toggle('is-armed', cm.clearAllArmed);
  }
}

const CACHE_EMPTY_TEXT = {
  audio: ['没有符合当前筛选条件的语音缓存。', '还没有语音缓存。播放或后台预朗诵后，合成的语音会出现在这里。'],
  translate: ['没有符合当前筛选条件的翻译缓存。', '还没有翻译缓存。翻译完成的段落会缓存在这里，重复翻译不再请求引擎。'],
  site: ['没有符合当前筛选条件的站点识别缓存。', '还没有站点识别缓存。提取网页并切换语言段后，结果会按站点记住，下次打开同一站点直接复用。'],
  english: ['没有符合当前筛选条件的 AI 分析缓存。', '还没有 AI 分析缓存。用「英语词卡」分析英文段落后，只要模型、目标水平与提示词不变，下次会直接复用结果。']
};

function renderCacheManager() {
  if (!refs.cacheDialog) return;
  const cm = state.cacheManager;
  if (refs.cacheTabAudioCount) refs.cacheTabAudioCount.textContent = String(cm.audio.length);
  if (refs.cacheTabTranslateCount) refs.cacheTabTranslateCount.textContent = String(cm.translate.length);
  if (refs.cacheTabSiteCount) refs.cacheTabSiteCount.textContent = String(cm.site.length);
  if (refs.cacheTabEnglishCount) refs.cacheTabEnglishCount.textContent = String(cm.english.length);

  refs.cacheTabs.forEach((tab) => {
    if (!tab) return;
    const tabKind = tab.dataset.cacheTab || (tab.id === 'cache-tab-translate' ? 'translate' : 'audio');
    const active = state.cacheDialogTab === tabKind;
    tab.setAttribute('aria-selected', active ? 'true' : 'false');
    tab.tabIndex = active ? 0 : -1;
  });
  CACHE_KIND_KEYS.forEach((kind) => {
    if (refs.cachePanels[kind]) refs.cachePanels[kind].hidden = state.cacheDialogTab !== kind;
  });

  updateCacheFilterOptions();

  CACHE_KIND_KEYS.forEach((kind) => {
    const cap = kind[0].toUpperCase() + kind.slice(1);
    const listEl = refs[`cache${cap}List`];
    const emptyEl = refs[`cache${cap}Empty`];
    if (!listEl || !emptyEl) return;
    const list = filteredCacheEntriesFor(kind);
    const fragment = document.createDocumentFragment();
    list.forEach((entry) => fragment.append(createCacheRow(kind, entry)));
    listEl.replaceChildren(fragment);
    listEl.hidden = list.length === 0;
    emptyEl.hidden = list.length > 0;
    const [filteredText, emptyText] = CACHE_EMPTY_TEXT[kind];
    emptyEl.textContent = cm[kind].length ? filteredText : emptyText;
  });

  updateCacheManagerControls();
}

async function refreshCacheManager() {
  const cm = state.cacheManager;
  const token = (cm.refreshToken || 0) + 1;
  cm.refreshToken = token;
  let audioEntries = [];
  try {
    audioEntries = await getAudioCacheEntries();
  } catch (error) {
    audioEntries = [];
  }
  let siteCache = { profiles: {}, materials: {} };
  try {
    siteCache = await loadSiteCache();
  } catch (error) {
    siteCache = { profiles: {}, materials: {} };
  }
  let englishCache = { version: 1, entries: {} };
  try {
    englishCache = await loadEnglishAnalysisCache();
  } catch (error) {
    englishCache = { version: 1, entries: {} };
  }
  if (token !== cm.refreshToken) return;
  cm.audio = audioEntries
    .map((entry) => ({ ...entry }))
    .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
  cm.translate = collectTranslationCacheEntries();
  state.siteProfiles = siteCache.profiles || {};
  cm.site = listSiteCacheEntries(siteCache.profiles, siteCache.materials);
  state.english.analysisCache = englishCache;
  state.english.analysisCacheLoaded = true;
  cm.english = Object.values(englishCache.entries || {}).map((entry) => ({ ...entry }));

  CACHE_KIND_KEYS.forEach((kind) => {
    const keys = new Set(cm[kind].map((entry) => entry.key));
    Array.from(cm.selected[kind]).forEach((key) => {
      if (!keys.has(key)) cm.selected[kind].delete(key);
    });
  });

  if (refs.cacheDialog && refs.cacheDialog.open) renderCacheManager();
}

function resetCacheManagerClearArm() {
  const cm = state.cacheManager;
  if (!cm.clearAllArmed) return;
  cm.clearAllArmed = false;
  clearTimeout(cm.clearAllTimer);
  cm.clearAllTimer = 0;
  updateCacheManagerControls();
}

function openCacheManager(tab = 'audio') {
  if (!refs.cacheDialog) return;
  const cm = state.cacheManager;
  state.cacheDialogTab = CACHE_KIND_KEYS.includes(tab) ? tab : 'audio';
  CACHE_KIND_KEYS.forEach((kind) => cm.selected[kind].clear());
  cm.busy = false;
  cm.clearAllArmed = false;
  clearTimeout(cm.clearAllTimer);
  cm.clearAllTimer = 0;
  cm.filters = {
    audioVoice: 'all', audioSite: 'all', audioQuery: '',
    translateLang: 'all', translateSite: 'all', translateQuery: '',
    siteType: 'all', siteQuery: '',
    englishSite: 'all', englishQuery: ''
  };
  ['cacheAudioSearch', 'cacheTranslateSearch', 'cacheSiteSearch', 'cacheEnglishSearch'].forEach((key) => {
    if (refs[key]) refs[key].value = '';
  });
  ['cacheAudioVoiceFilter', 'cacheAudioSiteFilter', 'cacheTranslateLangFilter', 'cacheTranslateSiteFilter',
    'cacheSiteTypeFilter', 'cacheEnglishSiteFilter'].forEach((key) => {
    if (refs[key]) refs[key].dataset.optionsSig = '';
  });
  CACHE_KIND_KEYS.forEach((kind) => {
    const cap = kind[0].toUpperCase() + kind.slice(1);
    if (refs[`cache${cap}Summary`]) refs[`cache${cap}Summary`].textContent = '正在读取…';
  });
  if (!refs.cacheDialog.open) refs.cacheDialog.showModal();
  refreshCacheManager();
}

function switchCacheManagerTab(tab, { focus = false } = {}) {
  const next = CACHE_KIND_KEYS.includes(tab) ? tab : 'audio';
  if (state.cacheDialogTab === next) return;
  state.cacheDialogTab = next;
  resetCacheManagerClearArm();
  renderCacheManager();
  if (focus) {
    const target = refs.cacheTabs.find((item) => item && (item.dataset.cacheTab || (item.id === 'cache-tab-translate' ? 'translate' : 'audio')) === next);
    if (target) target.focus();
  }
}

function onCacheListChange(event) {
  const input = event.target instanceof HTMLInputElement ? event.target : null;
  if (!input || input.type !== 'checkbox' || !input.dataset.cacheKey) return;
  const kind = CACHE_KIND_KEYS.includes(input.dataset.cacheKind) ? input.dataset.cacheKind : 'audio';
  const selected = state.cacheManager.selected[kind];
  if (input.checked) selected.add(input.dataset.cacheKey);
  else selected.delete(input.dataset.cacheKey);
  const row = input.closest('.cache-row');
  if (row) row.classList.toggle('is-selected', input.checked);
  updateCacheManagerControls();
}

function toggleCacheSelectAll(kind, checked) {
  const list = filteredCacheEntriesFor(kind);
  const selected = state.cacheManager.selected[kind];
  list.forEach((entry) => {
    if (checked) selected.add(entry.key);
    else selected.delete(entry.key);
  });
  renderCacheManager();
}

async function deleteSelectedCacheEntries() {
  const cm = state.cacheManager;
  const kind = state.cacheDialogTab;
  const selected = cm.selected[kind];
  if (cm.busy || !selected.size) return;
  const keys = Array.from(selected);
  cm.busy = true;
  cm.clearAllArmed = false;
  clearTimeout(cm.clearAllTimer);
  cm.clearAllTimer = 0;
  updateCacheManagerControls();
  try {
    let toastText = '';
    let toastTone = 'success';
    if (kind === 'audio') {
      // 先暂停后台预朗诵，避免刚删掉的段落又被任务重新合成回来。
      stopBackgroundPrefetch({ silent: true });
      const signature = currentReadingSignature();
      if (signature) state.prefetchSuppressedSignature = signature;
      await deleteCachedAudio(keys);
      keys.forEach((key) => {
        state.persistedKeys.delete(key);
        audioCache.delete(key);
      });
      chrome.runtime.sendMessage({ type: 'VB_AUDIO_CACHE_CLEARED', keys }).catch(() => {});
      updatePreReadUI();
      updateAudioCacheInfo();
      toastText = `已删除 ${keys.length} 条语音缓存`;
    } else if (kind === 'translate') {
      keys.forEach((key) => {
        delete state.cache[key];
      });
      state.cache = await saveTranslationCache(state.cache);
      updateCacheInfo();
      toastText = `已删除 ${keys.length} 条翻译缓存`;
    } else if (kind === 'site') {
      const result = await removeSiteCacheEntries(keys);
      state.siteProfiles = result.profiles;
      const removed = result.removedProfiles + result.removedMaterials;
      toastText = removed
        ? `已清除站点识别缓存：${result.removedProfiles} 个站点、${result.removedMaterials} 篇朗读稿`
        : '对应的站点识别缓存已经不存在';
      toastTone = removed ? 'success' : 'info';
      updateSiteCacheInfo();
    } else {
      const cache = await deleteEnglishAnalysisCacheEntries(keys);
      state.english.analysisCache = cache;
      state.english.analysisCacheLoaded = true;
      updateEnglishControls();
      updateSiteCacheInfo();
      toastText = `已删除 ${keys.length} 条 AI 分析缓存`;
    }
    selected.clear();
    await refreshCacheManager();
    toast(toastText, toastTone);
  } catch (error) {
    toast('删除缓存失败，请重试', 'error');
  } finally {
    cm.busy = false;
    updateCacheManagerControls();
  }
}

function onCacheClearAllClick() {
  const cm = state.cacheManager;
  if (cm.busy) return;
  const kind = state.cacheDialogTab;
  const total = cm[kind].length;
  if (!total) return;
  if (!cm.clearAllArmed) {
    cm.clearAllArmed = true;
    updateCacheManagerControls();
    clearTimeout(cm.clearAllTimer);
    cm.clearAllTimer = window.setTimeout(() => {
      cm.clearAllArmed = false;
      updateCacheManagerControls();
    }, 4000);
    return;
  }
  cm.clearAllArmed = false;
  clearTimeout(cm.clearAllTimer);
  cm.clearAllTimer = 0;
  const selected = cm.selected[kind];
  selected.clear();
  cm[kind].forEach((entry) => selected.add(entry.key));
  deleteSelectedCacheEntries();
}

// ---------------------------------------------------------------------------
// 英语学习：AI 分析短语与生词、学习历史与 Notion 词卡
// ---------------------------------------------------------------------------
function updateEnglishAiChip() {
  if (!refs.englishAiChip) return;
  const openai = state.settings.openai || {};
  const baseUrl = String(openai.baseUrl || '').trim();
  const model = String(openai.model || '').trim();
  const key = String(openai.apiKey || '').trim();
  const local = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(baseUrl);
  const configured = Boolean(baseUrl && model && (key || local));
  refs.englishAiChip.textContent = configured ? `AI · ${model}` : 'AI 未配置';
  refs.englishAiChip.classList.toggle('is-missing', !configured);
  refs.englishAiChip.classList.toggle('is-ready', configured);
  refs.englishAiChip.title = configured
    ? '使用「设置 → 翻译模型」里的 OpenAI 兼容接口进行英语分析'
    : '需要先在「设置 → 翻译模型」配置 Base URL、API Key 与模型（本地 Ollama 可免 Key）';
}

function ensureEnglishHistory() {
  if (!state.english.history) state.english.history = createEmptyHistory();
  return state.english.history;
}

function updateEnglishHistoryInfo() {
  if (!refs.englishHistoryInfo) return;
  if (state.english.historyFetching) {
    refs.englishHistoryInfo.textContent = '正在读取本地与 Notion 历史词记录…';
    return;
  }
  refs.englishHistoryInfo.textContent = historyStatsText(ensureEnglishHistory());
}

// 英语 AI 分析缓存：同文本 + 同设置（模型 / 接口 / 水平 / 提示词版本）直接复用上次结果。
async function ensureEnglishAnalysisCache() {
  const e = state.english;
  if (e.analysisCacheLoaded && e.analysisCache) return e.analysisCache;
  let cache = { version: 1, entries: {} };
  try {
    cache = await loadEnglishAnalysisCache();
  } catch (error) {
    cache = { version: 1, entries: {} };
  }
  e.analysisCache = cache;
  e.analysisCacheLoaded = true;
  return cache;
}

function currentEnglishAnalysisKey() {
  const text = refs.englishText ? refs.englishText.value.trim() : '';
  if (!text || !/[A-Za-z]{2,}/.test(text)) return '';
  const level = (refs.englishLevel && refs.englishLevel.value) || 'B1';
  return englishAnalysisCacheKey({ text, settings: state.settings, level });
}

function findCachedEnglishAnalysis() {
  const key = currentEnglishAnalysisKey();
  const cache = state.english.analysisCache;
  if (!key || !cache || !cache.entries) return null;
  const entry = cache.entries[key];
  if (!entry) return null;
  if (Date.now() - (Number(entry.savedAt) || 0) >= ENGLISH_ANALYSIS_TTL_MS) return null;
  return entry;
}

function updateEnglishTextCount() {
  if (!refs.englishText || !refs.englishTextCount) return;
  const chars = (refs.englishText.value || '').trim().length;
  refs.englishTextCount.textContent = `${chars} / 4000 字`;
  const source = state.english.source || {};
  const parts = [source.title, source.site].filter(Boolean);
  refs.englishSourceHint.textContent = parts.length
    ? `来源：${parts.join(' · ')}${source.url ? ' · ' + source.url.replace(/^https?:\/\//, '').slice(0, 64) : ''}`
    : '优先带入网页选区、当前朗读段落或整篇英文原文。';
}

function showEnglishStatus(tone, text) {
  if (!refs.englishStatus) return;
  if (!tone || !text) {
    refs.englishStatus.hidden = true;
    refs.englishStatus.textContent = '';
    return;
  }
  refs.englishStatus.hidden = false;
  refs.englishStatus.className = `inline-notice ${tone}`;
  refs.englishStatus.textContent = text;
}

function hideEnglishResult() {
  if (!refs.englishResult) return;
  refs.englishResult.hidden = true;
  refs.englishResult.replaceChildren();
  refs.englishResult.className = 'inline-notice success';
}

function showEnglishResult(tone, text, url = null) {
  if (!refs.englishResult) return;
  const el = refs.englishResult;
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
    link.textContent = '打开 Notion 词卡库';
    link.className = 'result-link';
    el.append(' ', link);
  }
}

function refreshEnglishNotionNotice() {
  if (!refs.englishResults || refs.englishResults.hidden) return;
  if (state.english.analyzing || state.english.saving) return;
  const current = refs.englishStatus && !refs.englishStatus.hidden ? refs.englishStatus.textContent : '';
  if (!notionVocabConfigured()) {
    // 不覆盖「已复用 / 已重新分析」等更重要的状态提示。
    if (!current || current.includes('声译词卡')) {
      showEnglishStatus('warn', '已生成词卡；保存前请点「Notion 设置」或到「设置 → Notion」填写 / 新建「声译词卡」数据库。');
    }
  } else if (current.includes('声译词卡')) {
    showEnglishStatus(null);
  }
}

function updateEnglishControls() {
  const e = state.english;
  const busyAnalyze = e.analyzing;
  const busySave = e.saving;
  const busy = busyAnalyze || busySave;
  const items = Array.isArray(e.items) ? e.items : [];
  const selected = items.filter((item) => item.checked).length;
  if (refs.englishAnalyzeBtn) refs.englishAnalyzeBtn.disabled = busy;
  if (refs.englishAnalyzeLabel) refs.englishAnalyzeLabel.textContent = busyAnalyze ? 'AI 分析中…' : 'AI 分析短语与生词';
  if (refs.englishReanalyzeBtn) {
    // 当前文本在当前设置下已有分析缓存时才显示「重新分析」（忽略缓存强制重新调用模型）。
    const cached = findCachedEnglishAnalysis();
    refs.englishReanalyzeBtn.hidden = busy || !cached;
    refs.englishReanalyzeBtn.disabled = busy;
    refs.englishReanalyzeBtn.title = '忽略缓存，重新调用 AI 生成并更新结果';
  }
  if (refs.englishCancelBtn) {
    refs.englishCancelBtn.hidden = !busy;
    refs.englishCancelBtn.textContent = busySave ? '取消保存' : '取消分析';
  }
  if (refs.englishSaveBtn) {
    refs.englishSaveBtn.disabled = busy || selected === 0 || e.saved;
    refs.englishSaveBtn.textContent = busySave ? '正在保存…' : `保存到 Notion 词卡库 (${selected})`;
  }
  if (refs.englishSelectAll) {
    const allChecked = items.length > 0 && items.every((item) => item.checked);
    const someChecked = items.some((item) => item.checked);
    refs.englishSelectAll.disabled = items.length === 0 || busy;
    refs.englishSelectAll.checked = allChecked;
    refs.englishSelectAll.indeterminate = someChecked && !allChecked;
  }
  if (refs.englishResultsSummary) {
    if (!items.length) {
      refs.englishResultsSummary.textContent = '已选 0 张词卡';
    } else {
      const phrases = items.filter((item) => item.kind === 'phrase').length;
      const fresh = items.filter((item) => item.status === 'new').length;
      const review = items.filter((item) => item.status === 'review').length;
      const known = items.filter((item) => item.status === 'known').length;
      refs.englishResultsSummary.textContent = `已选 ${selected} / ${items.length} 张 · 短语 ${phrases} · 单词 ${items.length - phrases} · 新词 ${fresh} · 复习 ${review}${known ? ` · 已掌握 ${known}` : ''}`;
    }
  }
  if (refs.englishText) refs.englishText.disabled = busy;
  if (refs.englishLevel) refs.englishLevel.disabled = busy;
  if (refs.englishHistoryResetBtn) refs.englishHistoryResetBtn.disabled = busy;
}

function createEnglishResultCard(item, index) {
  const row = document.createElement('label');
  row.className = `english-result-card is-${item.status}${item.checked ? ' is-selected' : ''}`;
  row.dataset.index = String(index);

  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = Boolean(item.checked);
  checkbox.dataset.englishIndex = String(index);
  checkbox.setAttribute('aria-label', `选择词卡：${item.text}，${item.status === 'known' ? '已掌握' : item.status === 'review' ? '复习' : '新词'}`);

  const main = document.createElement('span');
  main.className = 'english-result-main';

  const titleRow = document.createElement('span');
  titleRow.className = 'english-result-title-row';
  const word = document.createElement('span');
  word.className = 'english-result-word';
  word.textContent = item.text;
  titleRow.append(word);
  if (item.phonetic) {
    const phonetic = document.createElement('span');
    phonetic.className = 'english-result-phonetic';
    phonetic.textContent = item.phonetic;
    titleRow.append(phonetic);
  }
  const kindBadge = document.createElement('span');
  kindBadge.className = `english-badge kind-${item.kind === 'phrase' ? 'phrase' : 'word'}`;
  kindBadge.textContent = item.kind === 'phrase' ? '短语' : '单词';
  titleRow.append(kindBadge);
  const statusMeta = {
    new: ['status-new', '新词'],
    review: ['status-review', '复习'],
    known: ['status-known', '已掌握']
  }[item.status] || ['status-new', '新词'];
  const statusBadge = document.createElement('span');
  statusBadge.className = `english-badge ${statusMeta[0]}`;
  statusBadge.textContent = statusMeta[1];
  titleRow.append(statusBadge);
  if (item.level) {
    const levelBadge = document.createElement('span');
    levelBadge.className = 'english-result-phonetic';
    levelBadge.textContent = `CEFR ${item.level}`;
    titleRow.append(levelBadge);
  }
  main.append(titleRow);

  if (item.partOfSpeech) {
    const pos = document.createElement('span');
    pos.className = 'english-result-phonetic';
    pos.textContent = item.partOfSpeech;
    main.append(pos);
  }
  if (item.meaning) {
    const meaning = document.createElement('span');
    meaning.className = 'english-result-meaning';
    meaning.textContent = item.meaning;
    main.append(meaning);
  }
  if (item.example) {
    const example = document.createElement('span');
    example.className = 'english-result-example';
    example.textContent = item.example;
    main.append(example);
  }
  const noteLines = [];
  if (item.note) noteLines.push(`解析：${item.note}`);
  if (item.collocations) noteLines.push(`搭配：${item.collocations}`);
  if (item.reason) noteLines.push(`入选：${item.reason}`);
  if (noteLines.length) {
    const note = document.createElement('span');
    note.className = 'english-result-note';
    note.textContent = noteLines.join(' · ');
    main.append(note);
  }

  row.append(checkbox, main);
  return row;
}

function renderEnglishResults() {
  const e = state.english;
  const items = Array.isArray(e.items) ? e.items : [];
  if (!refs.englishResults || !refs.englishResultsList) return;
  refs.englishResults.hidden = items.length === 0;
  if (!items.length) {
    refs.englishResultsList.replaceChildren();
    updateEnglishControls();
    return;
  }
  const fragment = document.createDocumentFragment();
  items.forEach((item, index) => fragment.append(createEnglishResultCard(item, index)));
  refs.englishResultsList.replaceChildren(fragment);
  updateEnglishControls();
  refreshEnglishNotionNotice();
}

function onEnglishListChange(event) {
  const input = event.target instanceof HTMLInputElement ? event.target : null;
  if (!input || input.type !== 'checkbox' || input.dataset.englishIndex === undefined) return;
  const e = state.english;
  const index = Number(input.dataset.englishIndex);
  const item = e.items[index];
  if (!item) return;
  item.checked = input.checked;
  const row = input.closest('.english-result-card');
  if (row) row.classList.toggle('is-selected', input.checked);
  e.saved = false;
  hideEnglishResult();
  showEnglishStatus(null);
  updateEnglishControls();
  refreshEnglishNotionNotice();
}

function onEnglishSelectAllChange() {
  const e = state.english;
  if (!Array.isArray(e.items) || !e.items.length || !refs.englishSelectAll) return;
  const checked = Boolean(refs.englishSelectAll.checked);
  e.items.forEach((item) => {
    item.checked = checked;
  });
  e.saved = false;
  hideEnglishResult();
  showEnglishStatus(null);
  refs.englishResultsList.querySelectorAll('.english-result-card').forEach((row) => {
    const input = row.querySelector('input[type="checkbox"]');
    if (input) input.checked = checked;
    row.classList.toggle('is-selected', checked);
  });
  updateEnglishControls();
  refreshEnglishNotionNotice();
}

async function refreshEnglishNotionHistory() {
  const e = state.english;
  if (!notionVocabConfigured() || e.historyFetching) return;
  e.historyFetching = true;
  updateEnglishHistoryInfo();
  try {
    const result = await notionFetchVocabWords({
      token: state.settings.notion.token,
      vocabTargetId: state.settings.notion.vocabTargetId
    }, { maxPages: 2 });
    if (result && result.ok && result.words && result.words.length) {
      e.history = mergeNotionWordsIntoHistory(ensureEnglishHistory(), result.words);
      await saveEnglishHistory(e.history);
    }
  } catch (error) {
    // Notion 暂不可用时静默降级为本地历史
  } finally {
    e.historyFetching = false;
    updateEnglishHistoryInfo();
  }
}

async function gatherEnglishSuggestion() {
  const currentSource = state.material
    ? { title: state.material.title, url: state.material.url, site: state.material.site }
    : { title: '', url: '', site: '' };
  const isEnglish = (text) => /[A-Za-z]{2,}/.test(text || '') && detectLang(text) === 'en';

  let panelSelection = '';
  try {
    panelSelection = String(window.getSelection ? window.getSelection().toString() : '').trim();
  } catch (error) {
    panelSelection = '';
  }
  if (panelSelection && isEnglish(panelSelection)) {
    return { text: panelSelection.slice(0, 4000), source: currentSource };
  }

  try {
    const { tab, response } = await extractFromActiveTab(true);
    if (response && response.ok && response.source === 'selection') {
      const text = blocksToText(normalizeBlocks(response.blocks), '\n').trim();
      if (text && isEnglish(text)) {
        return {
          text: text.slice(0, 4000),
          source: {
            title: response.title || (tab && tab.title) || '',
            url: response.url || (tab && tab.url) || '',
            site: response.site || hostnameOf((tab && tab.url) || '')
          }
        };
      }
    }
  } catch (error) {
    // 页面受限或没有选区时继续尝试当前朗读稿
  }

  if (state.material && state.chunks.length && state.currentIndex >= 0) {
    const block = getActiveBlocks()[state.chunks[state.currentIndex].blockIndex];
    if (block && block.text && block.text.trim().length >= 20 && isEnglish(block.text)) {
      return { text: block.text.trim().slice(0, 4000), source: currentSource };
    }
  }
  if (state.material) {
    const englishBlocks = (state.material.blocks || []).filter((block) => block.text && isEnglish(block.text));
    if (englishBlocks.length) {
      const text = blocksToText(englishBlocks, '\n').trim();
      if (text) return { text: text.slice(0, 4000), source: currentSource };
    }
    const sourceBlocks = getSourceBlocks();
    const sourceText = blocksToText(sourceBlocks, '\n').trim();
    if (sourceText && /[A-Za-z]{2,}/.test(sourceText)) {
      return { text: sourceText.slice(0, 4000), source: currentSource };
    }
  }
  return { text: '', source: currentSource };
}

async function openEnglishDialog() {
  if (!refs.englishDialog) return;
  const e = state.english;
  if (e.analyzing || e.saving) return;
  e.items = [];
  e.saved = false;
  e.resetArmed = false;
  clearTimeout(e.resetTimer);
  e.resetTimer = 0;
  if (refs.englishHistoryResetBtn) refs.englishHistoryResetBtn.textContent = '清空本地历史';
  hideEnglishResult();
  showEnglishStatus(null);
  refs.englishResults.hidden = true;
  refs.englishResultsList.replaceChildren();
  refs.englishText.value = '';
  state.english.source = state.material
    ? { title: state.material.title, url: state.material.url, site: state.material.site }
    : { title: '', url: '', site: '' };
  updateEnglishAiChip();
  updateEnglishTextCount();
  updateEnglishControls();
  if (!refs.englishDialog.open) refs.englishDialog.showModal();
  window.setTimeout(() => {
    try { refs.englishText.focus(); } catch (error) { /* 忽略 */ }
  }, 40);

  if (!e.historyLoaded) {
    e.history = await loadEnglishHistory();
    e.historyLoaded = true;
  }
  await ensureEnglishAnalysisCache();
  updateEnglishHistoryInfo();
  refreshEnglishNotionHistory();

  const suggestion = await gatherEnglishSuggestion();
  if (!refs.englishDialog.open || e.analyzing || e.saving) return;
  if (!refs.englishText.value.trim() && suggestion.text) {
    e.source = suggestion.source || e.source;
    refs.englishText.value = suggestion.text;
    updateEnglishTextCount();
  }
  updateEnglishControls();
}

function onEnglishTextInput() {
  const e = state.english;
  updateEnglishTextCount();
  if (e.saving || e.analyzing) return;
  if (e.items.length || !refs.englishResults.hidden) {
    e.items = [];
    e.saved = false;
    refs.englishResults.hidden = true;
    refs.englishResultsList.replaceChildren();
    hideEnglishResult();
    showEnglishStatus(null);
  }
  updateEnglishControls();
}

async function analyzeEnglishText({ force = false } = {}) {
  const e = state.english;
  if (e.analyzing || e.saving) return;
  const text = refs.englishText.value.trim();
  if (!text) {
    showEnglishStatus('warn', '请先粘贴或选中一段英文内容，再让 AI 分析。');
    refs.englishText.focus();
    return;
  }
  if (!/[A-Za-z]{2,}/.test(text)) {
    showEnglishStatus('warn', '没有识别到英文句子，请粘贴英文段落后再分析。');
    return;
  }
  if (!e.historyLoaded) {
    e.history = await loadEnglishHistory();
    e.historyLoaded = true;
    updateEnglishHistoryInfo();
  }
  await ensureEnglishAnalysisCache();
  const level = refs.englishLevel.value || 'B1';
  const key = englishAnalysisCacheKey({ text, settings: state.settings, level });
  const cachedEntry = e.analysisCache && e.analysisCache.entries ? e.analysisCache.entries[key] : null;
  const freshCache = cachedEntry && Date.now() - (Number(cachedEntry.savedAt) || 0) < ENGLISH_ANALYSIS_TTL_MS;

  if (freshCache && !force) {
    // 设置（模型 / 接口 / 目标水平）与提示词版本未变：直接复用上次生成的分析结果，不调用模型；
    // 用当前学习历史重新标注陌生度，保证「新词 / 复习 / 已掌握」仍是最新的。
    e.runId += 1;
    e.saved = false;
    e.reused = true;
    hideEnglishResult();
    const annotated = annotateCandidates(cachedEntry.analysis, ensureEnglishHistory());
    annotated.forEach((item) => {
      item.checked = item.status !== 'known';
    });
    e.items = annotated;
    showEnglishStatus('info', `已复用 ${formatCacheTime(cachedEntry.savedAt)} 的 AI 分析结果（模型、目标水平与提示词未变，未重复调用模型）；需要新结果可点「重新分析」。`);
    renderEnglishResults();
    updateEnglishHistoryInfo();
    return;
  }

  const controller = new AbortController();
  const runId = ++e.runId;
  e.analyzing = true;
  e.controller = controller;
  e.saved = false;
  e.reused = false;
  hideEnglishResult();
  showEnglishStatus('info', `正在用 AI 分析短语与生词…（参考历史记录 ${summarizeHistory(ensureEnglishHistory()).total} 条）`);
  updateEnglishControls();
  try {
    const result = await callEnglishAnalysis({
      settings: state.settings,
      text,
      history: ensureEnglishHistory(),
      level,
      signal: controller.signal
    });
    if (runId !== e.runId) return;
    const annotated = annotateCandidates(result, ensureEnglishHistory());
    annotated.forEach((item) => {
      item.checked = item.status !== 'known';
    });
    e.items = annotated;
    e.history = recordAnalysisInHistory(ensureEnglishHistory(), annotated, { sourceTitle: e.source.title || '' });
    saveEnglishHistory(e.history).catch(() => {});
    // 写入分析缓存：下次同文本 + 同设置直接复用。
    const cacheEntry = buildEnglishAnalysisCacheEntry({
      key,
      text,
      level,
      settings: state.settings,
      source: e.source,
      analysis: { phrases: result.phrases, words: result.words }
    });
    if (cacheEntry) {
      try {
        e.analysisCache = await putEnglishAnalysisCacheEntry(cacheEntry);
        e.analysisCacheLoaded = true;
      } catch (error) {
        // 缓存写入失败不影响本次结果
      }
    }
    if (force && cachedEntry) {
      showEnglishStatus('info', '已重新分析并更新缓存；模型、目标水平与提示词未变时下次会直接复用。');
    } else {
      showEnglishStatus(null);
    }
    renderEnglishResults();
    updateEnglishHistoryInfo();
    if (!annotated.length) {
      showEnglishStatus('warn', 'AI 没有找到合适的短语或生词，可以换一段更完整的英文内容再试。');
    }
  } catch (error) {
    if (runId !== e.runId) return;
    if (isAbortError(error) || (controller.signal && controller.signal.aborted)) {
      showEnglishStatus('info', '已取消分析。');
    } else {
      showEnglishStatus('error', (error && error.message) || 'AI 分析失败，请稍后重试。');
    }
  } finally {
    if (runId === e.runId) {
      e.analyzing = false;
      e.controller = null;
      updateEnglishControls();
      if (e.items.length) refreshEnglishNotionNotice();
    }
  }
}

async function saveEnglishCards() {
  const e = state.english;
  if (e.saving || e.analyzing) return;
  const selected = (e.items || []).filter((item) => item.checked);
  if (!selected.length) return;
  if (!notionVocabConfigured()) {
    showEnglishStatus(null);
    showEnglishResult('error', '还没有配置 Notion 词卡数据库：已为你打开「设置 → Notion」，填写词卡数据库链接，或用父页面新建「声译词卡」后再保存。');
    openSettings('notion');
    return;
  }
  const controller = new AbortController();
  const runId = ++e.saveRunId;
  e.saving = true;
  e.saveController = controller;
  e.saved = false;
  hideEnglishResult();
  showEnglishStatus('info', `正在写入 Notion 词卡（0 / ${selected.length}）…`);
  updateEnglishControls();
  try {
    const result = await notionSaveVocabCards({
      config: { token: state.settings.notion.token, vocabTargetId: state.settings.notion.vocabTargetId },
      cards: selected,
      source: e.source || {},
      signal: controller.signal,
      onProgress: ({ done, total }) => {
        if (runId !== e.saveRunId || !total) return;
        showEnglishStatus('info', `正在写入 Notion 词卡（${Math.min(done, total)} / ${total}）…`);
      }
    });
    if (runId !== e.saveRunId) return;
    e.history = recordCardsSaved(ensureEnglishHistory(), selected, { sourceTitle: (e.source && e.source.title) || '' });
    saveEnglishHistory(e.history).catch(() => {});
    e.saved = true;
    showEnglishStatus(null);
    showEnglishResult('success', `已生成 ${result.count} 张 Notion 词卡。`, result.databaseUrl || null);
    updateEnglishHistoryInfo();
    toast(`已保存 ${result.count} 张词卡到 Notion`, 'success');
  } catch (error) {
    if (runId !== e.saveRunId) return;
    if (isAbortError(error) || (controller.signal && controller.signal.aborted)) {
      showEnglishStatus('info', '已取消保存，已写入的卡片会保留在 Notion。');
    } else {
      showEnglishStatus(null);
      showEnglishResult('error', (error && error.message) || '保存词卡失败，请稍后重试。');
    }
  } finally {
    if (runId === e.saveRunId) {
      e.saving = false;
      e.saveController = null;
      updateEnglishControls();
    }
  }
}

function cancelEnglishOperation() {
  const e = state.english;
  if (e.analyzing && e.controller) {
    try { e.controller.abort(); } catch (error) { /* 忽略 */ }
    e.runId += 1;
    e.analyzing = false;
    e.controller = null;
    showEnglishStatus('info', '已取消分析。');
    updateEnglishControls();
    return;
  }
  if (e.saving && e.saveController) {
    try { e.saveController.abort(); } catch (error) { /* 忽略 */ }
    e.saveRunId += 1;
    e.saving = false;
    e.saveController = null;
    showEnglishStatus('info', '已取消保存，已写入的卡片会保留在 Notion。');
    updateEnglishControls();
  }
}

async function resetEnglishLocalHistory() {
  const e = state.english;
  if (e.analyzing || e.saving) return;
  if (!e.resetArmed) {
    e.resetArmed = true;
    refs.englishHistoryResetBtn.textContent = '再点一次确认清空';
    clearTimeout(e.resetTimer);
    e.resetTimer = window.setTimeout(() => {
      e.resetArmed = false;
      refs.englishHistoryResetBtn.textContent = '清空本地历史';
    }, 4000);
    return;
  }
  e.resetArmed = false;
  clearTimeout(e.resetTimer);
  e.resetTimer = 0;
  refs.englishHistoryResetBtn.textContent = '清空本地历史';
  e.history = createEmptyHistory();
  e.historyLoaded = true;
  await saveEnglishHistory(e.history);
  updateEnglishHistoryInfo();
  toast('本地英语学习历史已清空（不影响 Notion 词卡库）', 'success');
}

function onEnglishDialogClose() {
  const e = state.english;
  if (e.analyzing || e.saving) cancelEnglishOperation();
  e.resetArmed = false;
  clearTimeout(e.resetTimer);
  e.resetTimer = 0;
  if (refs.englishHistoryResetBtn) refs.englishHistoryResetBtn.textContent = '清空本地历史';
}

// ---------------------------------------------------------------------------
// 事件绑定
// ---------------------------------------------------------------------------
function bindEvents() {
  // 顶栏
  refs.focusReader.addEventListener('click', () => setFocusMode(!refs.app.classList.contains('is-focused')));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && refs.app.classList.contains('is-focused') && !document.querySelector('dialog[open]')) {
      setFocusMode(false);
      refs.focusReader.focus();
    }
  });
  refs.openSettings.addEventListener('click', () => openSettings('voice'));
  refs.bridgeStatus.addEventListener('click', () => openSettings('voice'));

  // 素材来源
  // 手动点「提取本页 / 重新提取」强制重新识别并刷新该页的朗读稿缓存；
  // 自动提取（打开侧栏 / 工具栏图标）会复用未过期的站点缓存。
  refs.extractBtn.addEventListener('click', () => loadPageMaterial({ autoPlay: true, force: true }));
  refs.reextractBtn.addEventListener('click', () => {
    refs.pageChangeBar.hidden = true;
    loadPageMaterial({ autoPlay: true, force: true });
  });
  refs.emptyExtractBtn.addEventListener('click', () => loadPageMaterial({ autoPlay: true, fromEmpty: true, force: true }));
  refs.selectionBtn.addEventListener('click', () => loadSelectionMaterial({ autoPlay: true }));
  refs.pasteBtn.addEventListener('click', openPasteDialog);
  refs.emptyPasteBtn.addEventListener('click', openPasteDialog);

  // 保留选中文字的原生行为，逐句模式从点中的句子开始。
  function readAt(event) {
    if (!(event.target instanceof Element)) return;
    const target = event.target.closest('.reader-block-body');
    if (!target || !state.chunks.length) return;
    if (event.type === 'click') {
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.containsNode(target, true)) return;
    }
    const block = Number(target.dataset.blockIndex);
    const sentence = Number(event.target.closest('.reader-sentence')?.dataset.sentenceIndex) || 0;
    const side = target.dataset.side;
    if (side !== state.readSide) {
      switchReadSide(side, { autoPlay: true, silent: true, startBlockIndex: block, startSentenceIndex: sentence });
    } else {
      playIndex(readingIndex(state.chunks, block, sentence));
    }
  }
  refs.readerContent.addEventListener('click', readAt);
  refs.readerContent.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.repeat && !event.isComposing) readAt(event);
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
    const total = state.chunks.length;
    if (!total) return;
    seeking = true;
    const { index, percent } = seekPosition(refs.seekRange.value, total);
    setRangeFill(refs.seekRange, percent);
    refs.playerChunkInfo.textContent = `第 ${index + 1} / ${total} ${unitWord()}`;
    refs.seekRange.setAttribute('aria-valuetext', `第 ${index + 1} ${unitWord()}，共 ${total} ${unitWord()}`);
  });
  function cancelSeek() {
    if (!seeking) return;
    seeking = false;
    updatePlayerUI();
  }
  refs.seekRange.addEventListener('pointercancel', cancelSeek);
  refs.seekRange.addEventListener('blur', cancelSeek);
  refs.seekRange.addEventListener('change', () => {
    seeking = false;
    if (!state.chunks.length) return;
    const { index } = seekPosition(refs.seekRange.value, state.chunks.length);
    if (state.playing || state.loadingAudio) playIndex(index);
    else seekPausedTo(index);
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
  refs.preloadStopBtn.addEventListener('click', () => stopBackgroundPrefetch({ notify: true, suppress: true }));

  // 逐句 / 按段 朗读粒度
  if (refs.granularityToggle) {
    refs.granularityToggle.addEventListener('click', (event) => {
      const button = event.target instanceof Element ? event.target.closest('.gran-btn') : null;
      if (!button || !button.dataset.granularity) return;
      setGranularity(button.dataset.granularity);
    });
  }

  // 回到原网页朗读并标注
  refs.inlineReadBtn.addEventListener('click', async () => {
    if (!state.material) {
      toast('先提取或选中一段内容，再回到原文中朗读。', 'info');
      return;
    }
    if (state.material.source === 'paste') {
      toast('粘贴素材没有对应的原网页，请直接在侧边栏朗读。', 'info');
      return;
    }
    if (typeof state.material.tabId !== 'number') {
      toast('找不到原网页标签页，请切回文章页后再试。', 'info');
      return;
    }
    const wasActive = state.playing || state.loadingAudio;
    if (wasActive) stopPlaybackEngine();
    updatePlayerUI();
    refs.inlineReadBtn.disabled = true;
    try {
      const result = await chrome.runtime.sendMessage({ type: 'VB_START_INLINE_FROM_PANEL', tabId: state.material.tabId });
      if (result && result.ok) {
        toast('已回到原网页朗读并标注', 'success');
      } else {
        toast((result && result.message) || '无法在原文中朗读，请稍后重试。', 'error');
      }
    } catch (error) {
      toast('无法在原文中朗读，请刷新页面后重试。', 'error');
    } finally {
      refs.inlineReadBtn.disabled = false;
    }
  });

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
  refs.notionVocabCreateBtn.addEventListener('click', createVocabDatabaseFromForm);
  refs.notionVocabTargetInput.addEventListener('input', () => hideResult(refs.notionVocabResult));

  // 英语学习词卡
  refs.englishCardBtn.addEventListener('click', openEnglishDialog);
  refs.englishText.addEventListener('input', onEnglishTextInput);
  refs.englishAnalyzeBtn.addEventListener('click', () => analyzeEnglishText());
  if (refs.englishReanalyzeBtn) refs.englishReanalyzeBtn.addEventListener('click', () => analyzeEnglishText({ force: true }));
  refs.englishLevel.addEventListener('change', () => updateEnglishControls());
  refs.englishCancelBtn.addEventListener('click', cancelEnglishOperation);
  refs.englishAiConfigBtn.addEventListener('click', () => openSettings('translate'));
  refs.englishNotionConfigBtn.addEventListener('click', () => openSettings('notion'));
  refs.englishHistoryResetBtn.addEventListener('click', resetEnglishLocalHistory);
  refs.englishSelectAll.addEventListener('change', onEnglishSelectAllChange);
  refs.englishResultsList.addEventListener('change', onEnglishListChange);
  refs.englishSaveBtn.addEventListener('click', saveEnglishCards);
  refs.englishDialog.addEventListener('close', onEnglishDialogClose);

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
  refs.saveSettingsBtn.addEventListener('click', saveSettingsFromForm);

  // 缓存管理
  if (refs.manageTranslateCacheBtn) refs.manageTranslateCacheBtn.addEventListener('click', () => openCacheManager('translate'));
  if (refs.manageAudioCacheBtn) refs.manageAudioCacheBtn.addEventListener('click', () => openCacheManager('audio'));
  if (refs.manageSiteCacheBtn) refs.manageSiteCacheBtn.addEventListener('click', () => openCacheManager('site'));
  if (refs.diagExportBtn) refs.diagExportBtn.addEventListener('click', exportDiagnostics);
  if (refs.diagClearBtn) refs.diagClearBtn.addEventListener('click', clearDiagnostics);
  refs.cacheTabs.forEach((tab, index) => {
    if (!tab) return;
    const tabKind = tab.dataset.cacheTab || (tab.id === 'cache-tab-translate' ? 'translate' : 'audio');
    tab.addEventListener('click', () => switchCacheManagerTab(tabKind));
    tab.addEventListener('keydown', (event) => {
      let nextIndex = null;
      if (event.key === 'ArrowRight') nextIndex = (index + 1) % refs.cacheTabs.length;
      else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + refs.cacheTabs.length) % refs.cacheTabs.length;
      else if (event.key === 'Home') nextIndex = 0;
      else if (event.key === 'End') nextIndex = refs.cacheTabs.length - 1;
      if (nextIndex === null) return;
      event.preventDefault();
      const nextTab = refs.cacheTabs[nextIndex];
      if (!nextTab) return;
      const nextKind = nextTab.dataset.cacheTab || (nextTab.id === 'cache-tab-translate' ? 'translate' : 'audio');
      switchCacheManagerTab(nextKind, { focus: true });
    });
  });
  const bindCacheFilter = (select, filterKey) => {
    if (!select) return;
    select.addEventListener('change', () => {
      state.cacheManager.filters[filterKey] = select.value || 'all';
      resetCacheManagerClearArm();
      renderCacheManager();
    });
  };
  const bindCacheSearch = (input, filterKey) => {
    if (!input) return;
    input.addEventListener('input', () => {
      state.cacheManager.filters[filterKey] = input.value;
      resetCacheManagerClearArm();
      renderCacheManager();
    });
  };
  bindCacheFilter(refs.cacheAudioVoiceFilter, 'audioVoice');
  bindCacheFilter(refs.cacheAudioSiteFilter, 'audioSite');
  bindCacheSearch(refs.cacheAudioSearch, 'audioQuery');
  bindCacheFilter(refs.cacheTranslateLangFilter, 'translateLang');
  bindCacheFilter(refs.cacheTranslateSiteFilter, 'translateSite');
  bindCacheSearch(refs.cacheTranslateSearch, 'translateQuery');
  bindCacheFilter(refs.cacheSiteTypeFilter, 'siteType');
  bindCacheSearch(refs.cacheSiteSearch, 'siteQuery');
  bindCacheFilter(refs.cacheEnglishSiteFilter, 'englishSite');
  bindCacheSearch(refs.cacheEnglishSearch, 'englishQuery');
  CACHE_KIND_KEYS.forEach((kind) => {
    const cap = kind[0].toUpperCase() + kind.slice(1);
    const selectAll = refs[`cache${cap}SelectAll`];
    const list = refs[`cache${cap}List`];
    if (selectAll) selectAll.addEventListener('change', () => toggleCacheSelectAll(kind, selectAll.checked));
    if (list) list.addEventListener('change', onCacheListChange);
  });
  refs.cacheDeleteSelectedBtn.addEventListener('click', deleteSelectedCacheEntries);
  refs.cacheClearAllBtn.addEventListener('click', onCacheClearAllClick);
  refs.cacheDialog.addEventListener('close', () => {
    state.cacheManager.clearAllArmed = false;
    clearTimeout(state.cacheManager.clearAllTimer);
    state.cacheManager.clearAllTimer = 0;
    CACHE_KIND_KEYS.forEach((kind) => state.cacheManager.selected[kind].clear());
  });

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
    if (SETTINGS_ONLY) {
      window.setTimeout(() => {
        try {
          window.close();
        } catch (error) {
          // 若浏览器不允许关闭标签页，保持当前界面即可
        }
      }, 120);
    }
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

// 接收 Service Worker 广播：右键菜单动作、后台预朗诵进度、原文朗读开始通知
chrome.runtime.onMessage.addListener((message) => {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'VB_PENDING_ACTION') {
    if (!initialized) {
      queuedPending = message.pending;
      return;
    }
    handlePendingAction(message.pending);
    return;
  }
  if (message.type === 'VB_PREFETCH_STATE') {
    applyPrefetchState(message.state);
    return;
  }
  if (message.type === 'VB_PAGE_STARTED') {
    if (state.playing || state.loadingAudio) {
      stopPlaybackEngine();
      setStatus('已在原文中开始朗读');
      updatePlayerUI();
      toast('已在原文中开始朗读并标注', 'success');
    }
  }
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
  if (state.settings.targetLangPinned && state.settings.targetLang) {
    state.target = state.settings.targetLang;
  }

  state.voice = state.settings.autoVoice ? state.settings.voiceZh : state.settings.voice || state.settings.voiceZh;

  try {
    state.cache = await loadTranslationCache();
  } catch (error) {
    state.cache = {};
  }

  try {
    state.siteProfiles = await loadSiteProfiles();
  } catch (error) {
    state.siteProfiles = {};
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
  chrome.runtime.sendMessage({ type: 'VB_PREFETCH_GET' })
    .then((result) => {
      if (result && result.state) applyPrefetchState(result.state);
    })
    .catch(() => {});
  showEmptyState('idle', '还没有朗读素材', '打开任意文章页，点击「提取本页」；也可以选中一段文字，或直接粘贴文本。');
  setStatus('提取一段文字，开始听');

  refreshBridgeStatus();
  window.setInterval(() => {
    if (document.visibilityState === 'visible') refreshBridgeStatus();
  }, 15000);

  initialized = true;

  // 独立设置窗口 / 扩展选项页：只展示设置面板，不自动提取当前页面。
  if (SETTINGS_ONLY) {
    document.body.classList.add('settings-only');
    const startupTab = STARTUP_QUERY.get('tab') || 'voice';
    openSettings(['voice', 'translate', 'notion', 'general'].includes(startupTab) ? startupTab : 'voice');
    return;
  }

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
