// 声译 · 英语学习分析（短语 / 生词 / 学习历史 / AI 词卡）
// 设计依据（详见 docs/ENGLISH_LEARNING.md）：
//   1. 句子挖矿（sentence mining）+ 语块（lexical chunks）：从真实语境里挑选值得学的短语和搭配，而不是孤立背词；
//   2. 主动回忆 + 间隔重复：词卡带例句、释义与复习清单，AI 建议优先考虑复习/待学内容；
//   3. 以历史记录判断陌生度：本地 chrome.storage.local 记录曾分析 / 生成过卡片的词，Notion 词卡库可并入历史。

import { chatCompletionsUrl, cleanModelOutput, isAbortError } from './providers.js';

export const ENGLISH_HISTORY_KEY = 'vb_english_history';
export const ENGLISH_LEVELS = ['A2', 'B1', 'B2', 'C1'];

const MAX_HISTORY_ENTRIES = 600;
const MAX_TEXT_CHARS = 6000;
const LEVEL_SET = new Set(['A1', 'A2', 'B1', 'B2', 'C1', 'C2']);

/** 规范化词 / 短语的索引键：小写、统一撇号、去掉标点与多余空白。 */
export function normalizeEnglishKey(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^a-z0-9'" -]/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function createEmptyHistory() {
  return { version: 1, words: {}, updatedAt: 0 };
}

export function normalizeEnglishHistory(raw) {
  const history = createEmptyHistory();
  const source = raw && typeof raw === 'object' && raw.words && typeof raw.words === 'object' ? raw.words : {};
  Object.entries(source).forEach(([key, entry]) => {
    if (!entry || typeof entry !== 'object') return;
    const text = String(entry.text || key || '').trim();
    const normalizedKey = normalizeEnglishKey(key || text);
    if (!text || !normalizedKey) return;
    history.words[normalizedKey] = {
      text: text.slice(0, 120),
      kind: entry.kind === 'phrase' ? 'phrase' : 'word',
      meaning: String(entry.meaning || '').slice(0, 300),
      level: String(entry.level || '').slice(0, 8),
      status: ['new', 'learning', 'known'].includes(entry.status) ? entry.status : 'new',
      firstSeenAt: Number(entry.firstSeenAt) || 0,
      lastSeenAt: Number(entry.lastSeenAt) || 0,
      seenCount: Math.max(0, Number(entry.seenCount) || 0),
      cardCount: Math.max(0, Number(entry.cardCount) || 0),
      lastSource: String(entry.lastSource || '').slice(0, 180)
    };
  });
  const entries = Object.entries(history.words)
    .sort((a, b) => (b[1].lastSeenAt || 0) - (a[1].lastSeenAt || 0))
    .slice(0, MAX_HISTORY_ENTRIES);
  history.words = Object.fromEntries(entries);
  history.updatedAt = Number(raw && raw.updatedAt) || 0;
  return history;
}

export async function loadEnglishHistory() {
  try {
    const stored = await chrome.storage.local.get(ENGLISH_HISTORY_KEY);
    return normalizeEnglishHistory(stored && stored[ENGLISH_HISTORY_KEY]);
  } catch (error) {
    return createEmptyHistory();
  }
}

export async function saveEnglishHistory(history) {
  const normalized = normalizeEnglishHistory(history);
  normalized.updatedAt = Date.now();
  try {
    await chrome.storage.local.set({ [ENGLISH_HISTORY_KEY]: normalized });
  } catch (error) {
    console.warn('[声译] 保存英语学习历史失败：', error);
  }
  return normalized;
}

/** 把 Notion 词卡库里已有的词并入本地历史：只补充缺失项或标记为学习中，不覆盖已掌握状态。 */
export function mergeNotionWordsIntoHistory(history, words) {
  const result = normalizeEnglishHistory(history);
  const now = Date.now();
  (Array.isArray(words) ? words : []).forEach((rawWord) => {
    const text = String(rawWord || '').trim();
    const key = normalizeEnglishKey(text);
    if (!text || !key) return;
    const existing = result.words[key];
    if (existing) {
      if (existing.status !== 'known') existing.status = 'learning';
      existing.cardCount = Math.max(1, existing.cardCount);
      existing.lastSeenAt = Math.max(existing.lastSeenAt || 0, 1);
      return;
    }
    const isPhrase = /\s/.test(key);
    result.words[key] = {
      text: text.slice(0, 120),
      kind: isPhrase ? 'phrase' : 'word',
      meaning: '',
      level: '',
      status: 'learning',
      firstSeenAt: 0,
      lastSeenAt: 1,
      seenCount: 1,
      cardCount: 1,
      lastSource: 'Notion 词卡库'
    };
  });
  result.updatedAt = now;
  return result;
}

/** 历史摘要：传给 AI 的已掌握 / 学习中 / 最近遇见词表，以及界面统计。 */
export function summarizeHistory(history) {
  const normalized = normalizeEnglishHistory(history);
  const entries = Object.entries(normalized.words);
  const mastered = [];
  const learning = [];
  const recent = [];
  entries
    .slice()
    .sort((a, b) => (b[1].lastSeenAt || 0) - (a[1].lastSeenAt || 0))
    .forEach(([, entry]) => {
      if (entry.status === 'known') mastered.push(entry.text);
      else if (entry.cardCount > 0 || entry.status === 'learning') learning.push(entry.text);
      else recent.push(entry.text);
    });
  return {
    total: entries.length,
    mastered,
    learning,
    recent,
    phraseCount: entries.filter(([, entry]) => entry.kind === 'phrase').length,
    wordCount: entries.filter(([, entry]) => entry.kind === 'word').length
  };
}

export function historyStatsText(history) {
  const summary = summarizeHistory(history);
  return `历史记录：${summary.total} 个词 / 短语（已掌握 ${summary.mastered.length} · 学习中 ${summary.learning.length} · 最近遇见 ${summary.recent.length}）`;
}

/** 为 AI 返回的短语 / 单词标注陌生度：已掌握（known）、复习（review）、新词（new）。 */
export function annotateCandidates(analysis, history) {
  const normalized = normalizeEnglishHistory(history);
  const seenKeys = new Set();
  const items = [];
  const push = (raw, kind) => {
    if (!raw || typeof raw !== 'object') return;
    const text = String(kind === 'phrase' ? (raw.text || raw.phrase || '') : (raw.word || raw.text || '')).trim();
    const key = normalizeEnglishKey(text);
    if (!text || !key || seenKeys.has(`${kind}:${key}`)) return;
    seenKeys.add(`${kind}:${key}`);
    const entry = normalized.words[key];
    let status = 'new';
    if (entry) status = entry.status === 'known' ? 'known' : 'review';
    const level = String(raw.level || entry?.level || '').toUpperCase();
    items.push({
      key,
      kind,
      text: text.slice(0, 120),
      meaning: String(raw.meaning || entry?.meaning || '').trim().slice(0, 260),
      phonetic: String(raw.phonetic || '').trim().slice(0, 80),
      partOfSpeech: String(raw.partOfSpeech || '').trim().slice(0, 40),
      example: String(raw.example || '').trim().slice(0, 420),
      note: String(raw.note || '').trim().slice(0, 420),
      collocations: String(raw.collocations || '').trim().slice(0, 300),
      reason: String(raw.reason || '').trim().slice(0, 220),
      level: LEVEL_SET.has(level) ? level : '',
      status,
      firstSeenAt: entry && entry.firstSeenAt ? entry.firstSeenAt : 0,
      exposures: entry ? Math.max(1, entry.seenCount + 1) : 1,
      prevCardCount: entry ? entry.cardCount : 0
    });
  };
  (analysis && Array.isArray(analysis.phrases) ? analysis.phrases : []).forEach((item) => push(item, 'phrase'));
  (analysis && Array.isArray(analysis.words) ? analysis.words : []).forEach((item) => push(item, 'word'));
  return items;
}

/** 把本次分析结果写入历史：增加出现次数；生成过卡片的词保持「学习中」，已掌握不降级。 */
export function recordAnalysisInHistory(history, items, { sourceTitle = '' } = {}) {
  const result = normalizeEnglishHistory(history);
  const now = Date.now();
  (Array.isArray(items) ? items : []).forEach((item) => {
    const key = normalizeEnglishKey(item.key || item.text);
    if (!key) return;
    const existing = result.words[key];
    if (existing) {
      existing.text = String(item.text || existing.text).slice(0, 120);
      existing.kind = item.kind === 'phrase' ? 'phrase' : 'word';
      if (item.meaning) existing.meaning = String(item.meaning).slice(0, 300);
      if (item.level) existing.level = String(item.level).slice(0, 8);
      existing.seenCount = Math.max(1, existing.seenCount) + (item._counted ? 0 : 1);
      existing.lastSeenAt = now;
      existing.lastSource = String(sourceTitle || existing.lastSource || '').slice(0, 180);
    } else {
      result.words[key] = {
        text: String(item.text || key).slice(0, 120),
        kind: item.kind === 'phrase' ? 'phrase' : 'word',
        meaning: String(item.meaning || '').slice(0, 300),
        level: String(item.level || '').slice(0, 8),
        status: 'new',
        firstSeenAt: now,
        lastSeenAt: now,
        seenCount: 1,
        cardCount: 0,
        lastSource: String(sourceTitle || '').slice(0, 180)
      };
    }
  });
  result.updatedAt = now;
  return result;
}

/** 保存词卡后更新历史：cardCount + 1；已掌握保持；其余标记为学习中。 */
export function recordCardsSaved(history, cards, { sourceTitle = '' } = {}) {
  const result = normalizeEnglishHistory(history);
  const now = Date.now();
  (Array.isArray(cards) ? cards : []).forEach((card) => {
    const key = normalizeEnglishKey(card.key || card.text);
    if (!key) return;
    const existing = result.words[key];
    if (existing) {
      existing.cardCount = Math.max(0, existing.cardCount) + 1;
      existing.lastSeenAt = now;
      existing.lastSource = String(sourceTitle || existing.lastSource || '').slice(0, 180);
      if (existing.status !== 'known') existing.status = 'learning';
      return;
    }
    result.words[key] = {
      text: String(card.text || key).slice(0, 120),
      kind: card.kind === 'phrase' ? 'phrase' : 'word',
      meaning: String(card.meaning || '').slice(0, 300),
      level: String(card.level || '').slice(0, 8),
      status: 'learning',
      firstSeenAt: now,
      lastSeenAt: now,
      seenCount: 1,
      cardCount: 1,
      lastSource: String(sourceTitle || '').slice(0, 180)
    };
  });
  result.updatedAt = now;
  return result;
}

export function buildEnglishPrompt({ text, history, level = 'B1' }) {
  const summary = summarizeHistory(history);
  const limitList = (list, max = 60) => list.slice(0, max).join(', ') || '（暂无）';
  const targetLevel = LEVEL_SET.has(String(level).toUpperCase()) ? String(level).toUpperCase() : 'B1';
  const normalizedText = String(text || '').replace(/\r\n?/g, '\n').trim().slice(0, MAX_TEXT_CHARS);
  const system = [
    '你是一位擅长英语二语习得（SLA）的学习教练，熟悉句子挖矿（sentence mining）、语块/搭配（lexical chunks）、可理解输入（i+1）、主动回忆与间隔重复。',
    '请从学习者给出的英文段落中挑选最值得学习的短语与单词，并严格参考学习历史：',
    '1. phrases（短语/搭配，优先）：挑选 4–10 个真实高频、可直接复用的语块或搭配（如 make a decision、be reluctant to do），给出中文释义、原文或贴近原文的例句、为什么值得学（搭配/语域/易错点），并尽量结合历史做联想或对比。',
    '2. words（单词）：挑选 3–10 个对理解或表达最有价值的单词（优先选择学习者历史中未出现、且难度略高于当前水平 i+1 的词）。若词已在“已掌握”列表，除非文中是新的义项/搭配，否则不要推荐；若在“学习中/最近遇见”列表，标记出来当作复习词。',
    '3. 不要选专有名词、过难生僻词或低价值词；宁缺毋滥；例句尽量保持短小（≤ 20 词）并能体现用法。',
    '4. 仅输出一个 JSON 对象，不要 Markdown 代码块，不要解释。JSON 结构：',
    '{"phrases":[{"text":"短语","meaning":"中文释义","example":"English example sentence","note":"搭配/语域/记忆点或与历史词的关联","level":"A1-C2"}],"words":[{"word":"word","phonetic":"/IPA/","partOfSpeech":"词性","meaning":"中文释义","example":"English example sentence","note":"记忆/词根/易混点","level":"A1-C2","reason":"为何对当前学习者陌生或值得复习"}]}',
    'level 只能取 A1/A2/B1/B2/C1/C2；如果无法给出音标可留空字符串。'
  ].join('\n');
  const user = [
    `【学习水平】CEFR ${targetLevel}`,
    `【已掌握词（尽量跳过）】${limitList(summary.mastered)}`,
    `【学习中/做过词卡（优先作为复习词）】${limitList(summary.learning)}`,
    `【最近遇见但未做卡（可作为陌生词参考）】${limitList(summary.recent)}`,
    '【待分析英文段落】',
    normalizedText
  ].join('\n');
  return { system, user };
}

function cleanText(value, max = 400) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** 解析 AI 返回：容错代码围栏 / 前后说明 / 多余字段，并做长度限制与去重。 */
export function parseEnglishAnalysis(raw) {
  let cleaned = cleanModelOutput(String(raw || '')).trim();
  if (!cleaned) throw new Error('AI 返回为空，请重试或换一个模型。');
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(cleaned);
  if (fenced && fenced[1]) cleaned = fenced[1].trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start !== -1 && end > start) cleaned = cleaned.slice(start, end + 1);
  let data;
  try {
    data = JSON.parse(cleaned);
  } catch (error) {
    throw new Error('AI 返回的内容不是有效的 JSON，请重试或换一个模型。');
  }
  if (!data || typeof data !== 'object') throw new Error('AI 返回格式不符合词卡要求，请重试。');

  const cleanList = (list, kind) => {
    const out = [];
    const seen = new Set();
    (Array.isArray(list) ? list : []).forEach((item) => {
      if (!item || typeof item !== 'object') return;
      const text = cleanText(kind === 'phrase' ? (item.text || item.phrase) : (item.word || item.text), 120);
      const key = normalizeEnglishKey(text);
      if (!text || !key || seen.has(key)) return;
      seen.add(key);
      const level = String(item.level || '').trim().toUpperCase();
      out.push({
        text,
        meaning: cleanText(item.meaning, 260),
        phonetic: cleanText(item.phonetic, 80),
        partOfSpeech: cleanText(item.partOfSpeech, 40),
        example: cleanText(item.example, 420),
        note: cleanText(item.note, 420),
        collocations: cleanText(item.collocations, 300),
        reason: cleanText(item.reason, 220),
        level: LEVEL_SET.has(level) ? level : ''
      });
    });
    return out;
  };
  const phrases = cleanList(data.phrases, 'phrase').slice(0, 10);
  const words = cleanList(data.words, 'word').slice(0, 12);
  if (!phrases.length && !words.length) {
    throw new Error('AI 没有返回可用的短语或单词，请确认文本是英文段落，或换一个模型重试。');
  }
  return { phrases, words };
}

function explainAnalysisHttpError(status, detail) {
  if (status === 401 || status === 403) return 'AI 模型鉴权失败：请检查设置 → 翻译模型里的 API Key 与 Base URL。';
  if (status === 404) return 'AI 接口或模型不存在：请检查 Base URL 与模型名称。';
  if (status === 429) return 'AI 接口请求过于频繁或额度不足，请稍后重试。';
  const suffix = detail ? `（${String(detail).slice(0, 120)}）` : '';
  return `AI 分析失败（HTTP ${status}）${suffix}`;
}

/** 调用 OpenAI 兼容接口分析英文段落，返回 { phrases, words, model }。 */
export async function callEnglishAnalysis({ settings, text, history, level = 'B1', signal = null } = {}) {
  const openai = (settings && settings.openai) || {};
  const baseUrl = String(openai.baseUrl || '').trim();
  const model = String(openai.model || '').trim();
  const apiKey = String(openai.apiKey || '').trim();
  const localEndpoint = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(baseUrl);
  if (!baseUrl || !model || (!apiKey && !localEndpoint)) {
    const error = new Error('还没有配置 AI 大模型：请到「设置 → 翻译模型」填写 Base URL、API Key（本地 Ollama 可留空）和模型名称，再回来分析。');
    error.code = 'AI_NOT_CONFIGURED';
    throw error;
  }
  const bodyText = cleanText(text, MAX_TEXT_CHARS);
  if (!bodyText || !/[A-Za-z]{2,}/.test(bodyText)) {
    const error = new Error('请先粘贴或选中一段英文内容，再让 AI 分析短语与生词。');
    error.code = 'NOT_ENGLISH';
    throw error;
  }
  const prompt = buildEnglishPrompt({ text: bodyText, history, level });
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  let response;
  try {
    response = await fetch(chatCompletionsUrl(baseUrl), {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model,
        temperature: 0.3,
        stream: false,
        messages: [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user }
        ]
      })
    });
  } catch (error) {
    if (isAbortError(error) || (signal && signal.aborted)) throw error;
    throw new Error('无法连接 AI 接口，请检查网络与 Base URL。');
  }
  if (!response.ok) {
    let detail = '';
    try {
      const data = await response.json();
      detail = (data && data.error && (data.error.message || data.error.code)) || (data && data.message) || '';
    } catch (error) {
      detail = '';
    }
    throw new Error(explainAnalysisHttpError(response.status, detail));
  }
  let data;
  try {
    data = await response.json();
  } catch (error) {
    throw new Error('AI 接口返回了无法解析的数据，请重试。');
  }
  const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('AI 模型没有返回内容，请换一个模型或稍后重试。');
  }
  const parsed = parseEnglishAnalysis(content);
  return { ...parsed, model };
}
