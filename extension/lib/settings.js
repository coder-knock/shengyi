// 声译 · 设置与本地存储（chrome.storage.local）
// 所有数据只保存在本机浏览器；API Key 不会同步到云端。

import { DEFAULT_VOICE_EN, DEFAULT_VOICE_ZH } from './voices.js';

export const SETTINGS_KEY = 'vb_settings';
export const VOICE_CATALOG_KEY = 'vb_voice_catalog';
export const CACHE_KEY = 'vb_translation_cache';
export const MAX_CACHE_ENTRIES = 400;
export const CACHE_TTL_MS = 14 * 24 * 3600 * 1000;

export const AI_PRESETS = [
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', hint: '官方接口，需 API Key' },
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', hint: '性价比高，需 API Key' },
  { id: 'qwen', label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', hint: '阿里云百炼兼容模式，需 API Key' },
  { id: 'moonshot', label: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k', hint: '月之暗面，需 API Key' },
  { id: 'zhipu', label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash', hint: '智谱开放平台，需 API Key' },
  { id: 'siliconflow', label: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-7B-Instruct', hint: '聚合多模型，需 API Key' },
  { id: 'ollama', label: 'Ollama 本地', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', hint: '本机运行，API Key 可留空' },
  { id: 'custom', label: '自定义', baseUrl: '', model: '', hint: '任意 OpenAI 兼容接口' }
];

export const DEFAULT_OPENAI = {
  presetId: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  model: 'gpt-4o-mini',
  temperature: 0.2
};

export const LANGUAGE_RATE_OPTIONS = [
  { lang: 'zh', label: '中文' },
  { lang: 'en', label: 'English' },
  { lang: 'ja', label: '日本語' },
  { lang: 'ko', label: '한국어' },
  { lang: 'fr', label: 'Français' },
  { lang: 'de', label: 'Deutsch' },
  { lang: 'es', label: 'Español' }
];

export const DEFAULT_LANGUAGE_RATES = { zh: 1, en: 1, ja: 1, ko: 1, fr: 1, de: 1, es: 1 };

export const DEFAULT_LANGUAGE_VOICES = {
  zh: DEFAULT_VOICE_ZH,
  en: DEFAULT_VOICE_EN,
  ja: 'ja-JP-NanamiNeural',
  ko: 'ko-KR-SunHiNeural',
  fr: 'fr-FR-YvetteNeural',
  de: 'de-DE-TanjaNeural',
  es: 'es-ES-ElviraNeural'
};

export const DEFAULT_NOTION = {
  token: '',
  targetType: 'database',
  targetId: '',
  attachAudio: true,
  vocabTargetId: ''
};

export const DEFAULT_SETTINGS = {
  bridgeUrl: 'http://127.0.0.1:8765',
  voiceZh: DEFAULT_VOICE_ZH,
  voiceEn: DEFAULT_VOICE_EN,
  languageVoices: { ...DEFAULT_LANGUAGE_VOICES },
  voice: DEFAULT_VOICE_ZH,
  rate: 1.0,
  languageRates: { ...DEFAULT_LANGUAGE_RATES },
  autoRateByLanguage: true,
  autoPregen: true,
  autoVoice: true,
  granularity: 'paragraph',
  targetLang: '',
  targetLangPinned: false,
  provider: 'auto',
  openai: { ...DEFAULT_OPENAI },
  customPrompt: '',
  autoReadTranslation: false,
  autoExtract: true,
  notion: { ...DEFAULT_NOTION }
};

export const PROVIDER_OPTIONS = [
  { id: 'auto', label: '自动选择', desc: '内置模型就绪时用浏览器内置，否则用免费在线翻译' },
  { id: 'openai', label: 'AI 大模型', desc: 'OpenAI 兼容接口，可接 DeepSeek、通义千问、Kimi、本地 Ollama 等' },
  { id: 'builtin', label: '浏览器内置', desc: 'Chrome 本地翻译模型，不联网、免费，首次可能需要下载语言包' },
  { id: 'mymemory', label: '免费在线', desc: 'MyMemory 公共接口，无需配置，文本会发送给第三方' }
];

export function clampRate(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 1.0;
  return Math.round(Math.min(2, Math.max(0.5, number)) * 100) / 100;
}

/** 语速转 Edge TTS 的百分比参数：1.0 → +0%，1.25 → +25%，0.8 → -20%。 */
export function toEdgeRate(rate) {
  const percent = Math.round((clampRate(rate) - 1) * 100);
  return `${percent >= 0 ? '+' : ''}${percent}%`;
}

export function normalizeBridgeUrl(value) {
  let url = String(value || '').trim().replace(/\/+$/, '');
  if (!url) url = DEFAULT_SETTINGS.bridgeUrl;
  if (!/^https?:\/\//i.test(url)) url = 'http://' + url;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return DEFAULT_SETTINGS.bridgeUrl;
    return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch (error) {
    return DEFAULT_SETTINGS.bridgeUrl;
  }
}

/**
 * 请求本地语音桥时声明的目标地址空间。
 * 只有明确是回环地址（127.0.0.0/8、::1、localhost）时才返回 'loopback'；
 * 用户把语音桥放到局域网地址时返回 undefined（不声明），避免浏览器因地址空间不匹配而中止请求。
 */
export function bridgeAddressSpace(url) {
  try {
    const host = new URL(String(url)).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (host === 'localhost' || host === '::1' || /^127\./.test(host)) return 'loopback';
  } catch (error) {
    // 解析失败时不声明
  }
  return undefined;
}

export function normalizeSettings(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const openaiRaw = raw.openai && typeof raw.openai === 'object' ? raw.openai : {};
  // 保留任意已注册的自定义 Provider ID（例如通过 registerProvider 扩展的引擎）。
  const provider = typeof raw.provider === 'string' && raw.provider.trim() ? raw.provider.trim() : DEFAULT_SETTINGS.provider;
  const presetId = AI_PRESETS.some((item) => item.id === openaiRaw.presetId) ? openaiRaw.presetId : DEFAULT_OPENAI.presetId;
  const temperature = Number(openaiRaw.temperature);
  const notionRaw = raw.notion && typeof raw.notion === 'object' ? raw.notion : {};
  const legacyRate = clampRate(raw.rate);
  const rawRates = raw.languageRates && typeof raw.languageRates === 'object' ? raw.languageRates : null;
  const languageRates = {};
  LANGUAGE_RATE_OPTIONS.forEach(({ lang }) => {
    const value = rawRates ? rawRates[lang] : undefined;
    languageRates[lang] = value === undefined || value === null || value === '' ? legacyRate : clampRate(value);
  });
  const rawLanguageVoices = raw.languageVoices && typeof raw.languageVoices === 'object' ? raw.languageVoices : {};
  const legacyVoiceZh = typeof raw.voiceZh === 'string' && raw.voiceZh ? raw.voiceZh : DEFAULT_SETTINGS.voiceZh;
  const legacyVoiceEn = typeof raw.voiceEn === 'string' && raw.voiceEn ? raw.voiceEn : DEFAULT_SETTINGS.voiceEn;
  const languageVoices = {};
  LANGUAGE_RATE_OPTIONS.forEach(({ lang }) => {
    const fallback = lang === 'zh' ? legacyVoiceZh : (lang === 'en' ? legacyVoiceEn : DEFAULT_LANGUAGE_VOICES[lang]);
    const value = rawLanguageVoices[lang];
    languageVoices[lang] = typeof value === 'string' && value.trim() ? value.trim() : fallback;
  });
  return {
    bridgeUrl: normalizeBridgeUrl(raw.bridgeUrl),
    voiceZh: languageVoices.zh,
    voiceEn: languageVoices.en,
    languageVoices,
    voice: typeof raw.voice === 'string' && raw.voice ? raw.voice : DEFAULT_SETTINGS.voice,
    rate: legacyRate,
    languageRates,
    autoRateByLanguage: raw.autoRateByLanguage !== false,
    autoPregen: raw.autoPregen !== false,
    autoVoice: raw.autoVoice !== false,
    granularity: raw.granularity === 'sentence' ? 'sentence' : 'paragraph',
    targetLang: typeof raw.targetLang === 'string' ? raw.targetLang.trim() : '',
    targetLangPinned: raw.targetLangPinned === true,
    provider,
    openai: {
      presetId,
      baseUrl: typeof openaiRaw.baseUrl === 'string' ? openaiRaw.baseUrl.trim() : DEFAULT_OPENAI.baseUrl,
      apiKey: typeof openaiRaw.apiKey === 'string' ? openaiRaw.apiKey.trim() : '',
      model: typeof openaiRaw.model === 'string' ? openaiRaw.model.trim() : DEFAULT_OPENAI.model,
      temperature: Number.isFinite(temperature) ? Math.min(1.5, Math.max(0, temperature)) : DEFAULT_OPENAI.temperature
    },
    customPrompt: typeof raw.customPrompt === 'string' ? raw.customPrompt.slice(0, 500) : '',
    autoReadTranslation: raw.autoReadTranslation === true,
    autoExtract: raw.autoExtract !== false,
    notion: {
      token: typeof notionRaw.token === 'string' ? notionRaw.token.trim() : '',
      targetType: notionRaw.targetType === 'page' ? 'page' : 'database',
      targetId: typeof notionRaw.targetId === 'string' ? notionRaw.targetId.trim() : '',
      attachAudio: notionRaw.attachAudio !== false,
      vocabTargetId: typeof notionRaw.vocabTargetId === 'string' ? notionRaw.vocabTargetId.trim() : ''
    }
  };
}

export async function loadSettings() {
  try {
    const stored = await chrome.storage.local.get(SETTINGS_KEY);
    return normalizeSettings(stored && stored[SETTINGS_KEY]);
  } catch (error) {
    console.warn('[声译] 读取设置失败，使用默认设置：', error);
    return normalizeSettings({});
  }
}

export async function saveSettings(settings) {
  const normalized = normalizeSettings(settings);
  await chrome.storage.local.set({ [SETTINGS_KEY]: normalized });
  return normalized;
}

/**
 * 把用户在界面上手动选择的语速 / 音色写回默认设置（纯函数，便于测试）。
 *
 * 背景：设置里按语言保存了默认语速（languageRates）与默认音色（languageVoices），
 * 加载新素材或换网站时会用它们覆盖当前值。如果手动调整只写进 settings.rate / settings.voice，
 * 下一次载入就会退回旧默认值——所以这里同时更新「全局值」和「该语言的默认值」。
 *
 * @param {object} settings 当前设置
 * @param {string} lang 正在朗读的语言（zh / en / ja / ko / fr / de / es）
 * @param {{rate?: number, voice?: string}} choice 用户手动选择的值
 * @returns {object} 新的设置对象（不修改入参）
 */
export function applyManualSpeechChoice(settings, lang, choice = {}) {
  const base = settings && typeof settings === 'object' ? settings : {};
  const next = { ...base };
  const key = String(lang || '').trim();

  if (choice && choice.rate !== undefined && choice.rate !== null && Number.isFinite(Number(choice.rate))) {
    const rate = clampRate(choice.rate);
    next.rate = rate;
    if (key) next.languageRates = { ...(base.languageRates || {}), [key]: rate };
  }

  const voice = choice && typeof choice.voice === 'string' ? choice.voice.trim() : '';
  if (voice) {
    next.voice = voice;
    if (key) next.languageVoices = { ...(base.languageVoices || {}), [key]: voice };
  }

  return next;
}

export async function loadVoiceCatalog() {
  try {
    const stored = await chrome.storage.local.get(VOICE_CATALOG_KEY);
    const data = stored && stored[VOICE_CATALOG_KEY];
    if (data && Array.isArray(data.voices) && data.voices.length) return data;
  } catch (error) {
    console.warn('[声译] 读取音色库失败：', error);
  }
  return null;
}

export async function saveVoiceCatalog(voices) {
  const data = { fetchedAt: Date.now(), voices: Array.isArray(voices) ? voices : [] };
  try {
    await chrome.storage.local.set({ [VOICE_CATALOG_KEY]: data });
  } catch (error) {
    console.warn('[声译] 保存音色库失败：', error);
  }
  return data;
}

export async function loadTranslationCache() {
  try {
    const stored = await chrome.storage.local.get(CACHE_KEY);
    const data = stored && stored[CACHE_KEY];
    if (data && typeof data === 'object') return data;
  } catch (error) {
    console.warn('[声译] 读取翻译缓存失败：', error);
  }
  return {};
}

export async function saveTranslationCache(cacheObject) {
  const now = Date.now();
  let entries = Object.entries(cacheObject && typeof cacheObject === 'object' ? cacheObject : {})
    .filter(([, item]) => item && typeof item.v === 'string' && now - (item.t || 0) < CACHE_TTL_MS)
    .sort((a, b) => (b[1].t || 0) - (a[1].t || 0))
    .slice(0, MAX_CACHE_ENTRIES);
  const pruned = Object.fromEntries(entries);
  try {
    await chrome.storage.local.set({ [CACHE_KEY]: pruned });
  } catch (error) {
    console.warn('[声译] 保存翻译缓存失败：', error);
  }
  return pruned;
}

export async function clearTranslationCache() {
  await chrome.storage.local.remove(CACHE_KEY);
}
