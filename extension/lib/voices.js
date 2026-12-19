// 声译 · 音色目录
// 常用音色带中文名与听感说明；完整 300+ 音色可在设置里从本地语音桥拉取。
// 音色 ID 已按 edge-tts 实时列表核对（2026-12）。

export const DEFAULT_VOICE_ZH = 'zh-CN-XiaoxiaoNeural';
export const DEFAULT_VOICE_EN = 'en-US-AriaNeural';

export const CURATED_VOICES = [
  { shortName: 'zh-CN-XiaoxiaoNeural', name: '晓晓', desc: '温暖自然 · 女声', locale: 'zh-CN', gender: 'Female', tier: 1, recommended: true },
  { shortName: 'zh-CN-YunxiNeural', name: '云希', desc: '清朗活泼 · 男声', locale: 'zh-CN', gender: 'Male', tier: 1 },
  { shortName: 'zh-CN-XiaoyiNeural', name: '晓伊', desc: '明快亲切 · 女声', locale: 'zh-CN', gender: 'Female', tier: 1 },
  { shortName: 'zh-CN-YunjianNeural', name: '云健', desc: '沉稳有力 · 男声', locale: 'zh-CN', gender: 'Male', tier: 1 },
  { shortName: 'zh-CN-YunyangNeural', name: '云扬', desc: '专业播报 · 男声', locale: 'zh-CN', gender: 'Male', tier: 1 },
  { shortName: 'zh-CN-YunxiaNeural', name: '云夏', desc: '少年感 · 男声', locale: 'zh-CN', gender: 'Male', tier: 1 },
  { shortName: 'zh-CN-liaoning-XiaobeiNeural', name: '晓北', desc: '东北口音 · 女声', locale: 'zh-CN', gender: 'Female', tier: 1 },
  { shortName: 'zh-CN-shaanxi-XiaoniNeural', name: '晓妮', desc: '陕西口音 · 女声', locale: 'zh-CN', gender: 'Female', tier: 1 },
  { shortName: 'zh-HK-HiuMaanNeural', name: '曉曼', desc: '粤语 · 女声', locale: 'zh-HK', gender: 'Female', tier: 2 },
  { shortName: 'zh-HK-WanLungNeural', name: '雲龍', desc: '粤语 · 男声', locale: 'zh-HK', gender: 'Male', tier: 2 },
  { shortName: 'zh-TW-HsiaoChenNeural', name: '曉臻', desc: '国语 · 女声', locale: 'zh-TW', gender: 'Female', tier: 2 },
  { shortName: 'zh-TW-YunJheNeural', name: '雲哲', desc: '国语 · 男声', locale: 'zh-TW', gender: 'Male', tier: 2 },

  { shortName: 'en-US-AriaNeural', name: 'Aria', desc: '清晰亲和 · 美式女声', locale: 'en-US', gender: 'Female', tier: 1, recommended: true },
  { shortName: 'en-US-AndrewNeural', name: 'Andrew', desc: '沉稳自然 · 美式男声', locale: 'en-US', gender: 'Male', tier: 1 },
  { shortName: 'en-US-AvaMultilingualNeural', name: 'Ava', desc: '富有表现力 · 多语女声', locale: 'en-US', gender: 'Female', tier: 1 },
  { shortName: 'en-US-EmmaMultilingualNeural', name: 'Emma', desc: '轻快清晰 · 多语女声', locale: 'en-US', gender: 'Female', tier: 1 },
  { shortName: 'en-US-BrianNeural', name: 'Brian', desc: '轻松自然 · 美式男声', locale: 'en-US', gender: 'Male', tier: 1 },
  { shortName: 'en-US-JennyNeural', name: 'Jenny', desc: '友好耐心 · 美式女声', locale: 'en-US', gender: 'Female', tier: 2 },
  { shortName: 'en-US-GuyNeural', name: 'Guy', desc: '饱满有力 · 美式男声', locale: 'en-US', gender: 'Male', tier: 2 },
  { shortName: 'en-GB-HollieNeural', name: 'Hollie', desc: '自然英式 · 女声', locale: 'en-GB', gender: 'Female', tier: 1 },
  { shortName: 'en-GB-OliverNeural', name: 'Oliver', desc: '清晰英式 · 男声', locale: 'en-GB', gender: 'Male', tier: 1 },
  { shortName: 'en-AU-NatashaNeural', name: 'Natasha', desc: '友好澳式 · 女声', locale: 'en-AU', gender: 'Female', tier: 2 },

  { shortName: 'ja-JP-NanamiNeural', name: 'Nanami', desc: '日语 · 女声', locale: 'ja-JP', gender: 'Female', tier: 3 },
  { shortName: 'ja-JP-KeitaNeural', name: 'Keita', desc: '日语 · 男声', locale: 'ja-JP', gender: 'Male', tier: 3 },
  { shortName: 'ko-KR-SunHiNeural', name: 'SunHi', desc: '韩语 · 女声', locale: 'ko-KR', gender: 'Female', tier: 3 },
  { shortName: 'fr-FR-YvetteNeural', name: 'Yvette', desc: '法语 · 女声', locale: 'fr-FR', gender: 'Female', tier: 3 },
  { shortName: 'de-DE-TanjaNeural', name: 'Tanja', desc: '德语 · 女声', locale: 'de-DE', gender: 'Female', tier: 3 },
  { shortName: 'es-ES-ElviraNeural', name: 'Elvira', desc: '西语 · 女声', locale: 'es-ES', gender: 'Female', tier: 3 }
];

const LOCALE_ORDER = ['zh-CN', 'zh-HK', 'zh-TW', 'en-US', 'en-GB', 'en-AU', 'ja-JP', 'ko-KR', 'fr-FR', 'de-DE', 'es-ES'];
const LOCALE_LABELS = {
  'zh-CN': '中文 · 普通话',
  'zh-HK': '中文 · 粤语',
  'zh-TW': '中文 · 国语',
  'en-US': 'English · 美式',
  'en-GB': 'English · 英式',
  'en-AU': 'English · 澳式',
  'ja-JP': '日本語',
  'ko-KR': '한국어',
  'fr-FR': 'Français',
  'de-DE': 'Deutsch',
  'es-ES': 'Español'
};

export const CURATED_BY_ID = new Map(CURATED_VOICES.map((voice) => [voice.shortName, voice]));

/** 把本地常用音色与在线完整音色库合并去重，常用音色排在前面。 */
export function mergeCatalog(liveVoices) {
  const merged = CURATED_VOICES.map((voice) => ({ ...voice }));
  const known = new Set(merged.map((voice) => voice.shortName));
  (Array.isArray(liveVoices) ? liveVoices : []).forEach((voice) => {
    const shortName = typeof voice === 'string' ? voice : voice && (voice.shortName || voice.ShortName);
    if (!shortName || known.has(shortName)) return;
    known.add(shortName);
    const locale = (voice && (voice.locale || voice.Locale)) || shortName.split('-').slice(0, 2).join('-');
    const gender = (voice && (voice.gender || voice.Gender)) || '';
    merged.push({
      shortName,
      name: shortName.split('-').pop().replace(/Neural$/, ''),
      desc: `${gender === 'Male' ? '男声' : gender === 'Female' ? '女声' : '音色'} · ${locale}`,
      locale,
      gender,
      tier: 9,
      fromLive: true
    });
  });
  return merged;
}

function localeLabel(locale) {
  if (LOCALE_LABELS[locale]) return LOCALE_LABELS[locale];
  const [lang, region] = locale.split('-');
  try {
    const langName = new Intl.DisplayNames(['zh-CN'], { type: 'language' }).of(lang) || lang;
    const regionName = region ? new Intl.DisplayNames(['zh-CN'], { type: 'region' }).of(region) || region : '';
    return regionName && regionName !== langName ? `${langName} · ${regionName}` : langName;
  } catch (error) {
    return locale;
  }
}

/** 生成按语言分组的音色列表，供原生 <select> 的 optgroup 使用。 */
export function buildVoiceGroups(voices) {
  const list = Array.isArray(voices) && voices.length ? voices : CURATED_VOICES;
  const buckets = new Map();
  list.forEach((voice) => {
    const locale = voice.locale || voice.shortName.split('-').slice(0, 2).join('-');
    if (!buckets.has(locale)) buckets.set(locale, []);
    buckets.get(locale).push(voice);
  });

  const locales = Array.from(buckets.keys()).sort((a, b) => {
    const ia = LOCALE_ORDER.indexOf(a);
    const ib = LOCALE_ORDER.indexOf(b);
    if (ia !== -1 || ib !== -1) {
      return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
    }
    return a.localeCompare(b);
  });

  return locales.map((locale) => ({
    locale,
    label: localeLabel(locale),
    voices: buckets.get(locale).slice().sort((a, b) => {
      if ((a.tier || 9) !== (b.tier || 9)) return (a.tier || 9) - (b.tier || 9);
      if (Boolean(a.recommended) !== Boolean(b.recommended)) return a.recommended ? -1 : 1;
      return (a.name || a.shortName).localeCompare(b.name || b.shortName);
    })
  }));
}

export function optionLabel(voice) {
  if (!voice) return '';
  const gender = voice.gender === 'Male' ? '男声' : voice.gender === 'Female' ? '女声' : '';
  const curated = CURATED_BY_ID.get(voice.shortName);
  if (curated) return `${voice.name} · ${voice.desc}`;
  const suffix = voice.shortName.split('-').pop().replace(/Neural$/, '');
  const describe = voice.desc || [gender, '在线音色'].filter(Boolean).join(' · ');
  return `${suffix} · ${describe}`;
}

export function getVoice(voiceId, voices) {
  const list = Array.isArray(voices) && voices.length ? voices : CURATED_VOICES;
  return list.find((voice) => voice.shortName === voiceId) || CURATED_VOICES.find((voice) => voice.shortName === voiceId) || null;
}

export function defaultVoiceForLang(lang, settings) {
  if (lang === 'zh') return (settings && settings.voiceZh) || DEFAULT_VOICE_ZH;
  return (settings && settings.voiceEn) || DEFAULT_VOICE_EN;
}

/** 试听短句：按音色语言挑选一句自然的话。 */
export function previewTextForVoice(voiceId) {
  const id = String(voiceId || '');
  if (id.startsWith('zh-HK')) return '你好，我係聲譯。呢段說話，係用粵語讀出嚟嘅。';
  if (id.startsWith('zh-TW')) return '你好，我是聲譯。讓每一段文字，都有聲音。';
  if (id.startsWith('zh')) return '你好，我是声译。让每一段文字，都有声音。';
  if (id.startsWith('ja')) return 'こんにちは、声訳です。すべての文章に、声を。';
  if (id.startsWith('ko')) return '안녕하세요, 성역입니다. 모든 문장에 목소리를.';
  if (id.startsWith('fr')) return "Bonjour, je suis Shengyi. Donnons une voix à chaque texte.";
  if (id.startsWith('de')) return 'Hallo, ich bin Shengyi. Jeder Text verdient eine Stimme.';
  if (id.startsWith('es')) return 'Hola, soy Shengyi. Cada texto merece una voz.';
  return "Hi, I'm Shengyi. Every paragraph deserves a voice.";
}
