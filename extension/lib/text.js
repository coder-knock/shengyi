// 声译 · 纯文本工具（不依赖 chrome.*，可在 Node 中单元测试）
// 负责：中英语言检测、分句、朗读分块、粘贴文本解析、统计与哈希。

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/g;
const LATIN_RE = /[A-Za-z]/g;
const TERMINATORS = new Set(['。', '！', '？', '!', '?']);
const CLOSERS = new Set(['”', '’', '"', "'", '）', ')', '】', ']', '》', '」', '』', '〉']);
const SOFT_BREAKS = new Set(['，', ',', '、', '；', ';', '：', ':', '—', '–', '·']);
const ABBREV_RE = /(?:^|[\s(“"'（])(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|e\.g|i\.e|no|fig|vol|approx|dept|inc|ltd|co|u\.s|u\.k|a\.m|p\.m)\.$/i;
const INITIAL_RE = /(?:^|[\s(“"'（])[A-Z]$/;
const ALLOWED_TYPES = new Set(['h1', 'h2', 'h3', 'p', 'li', 'quote', 'code']);
/** 判断缩写 / 首字母时只需要看句点前的几十个字符，避免长段落里每遇句点都拼接整段缓冲。 */
const TAIL_WINDOW = 32;
const TAIL_SENTINEL = '\u0000';

/** 取缓冲末尾的一小段文本；被截断时加一个既不是单词字符也不是边界字符的哨兵，避免误判。 */
function tailText(buffer) {
  if (buffer.length <= TAIL_WINDOW) return buffer.join('');
  return TAIL_SENTINEL + buffer.slice(buffer.length - TAIL_WINDOW).join('');
}

/** 粗略判断文本主语言：中文按汉字占比，其余按英文处理。 */
export function detectLang(text) {
  const value = String(text || '');
  const cjk = (value.match(CJK_RE) || []).length;
  const latin = (value.match(LATIN_RE) || []).length;
  if (cjk === 0) return 'en';
  if (latin === 0) return 'zh';
  return cjk * 4 >= latin ? 'zh' : 'en';
}

function isCjkBoundary(char) {
  return /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/.test(char || '');
}

function joinText(left, right) {
  if (!left) return right;
  if (!right) return left;
  const a = left[left.length - 1];
  const b = right[0];
  if (isCjkBoundary(a) || isCjkBoundary(b)) return left + right;
  return left + ' ' + right;
}

/**
 * 分句：保留中文/英文句末标点与收尾引号；不拆小数、常见缩写与域名。
 * 换行一律视为句子边界。
 */
export function splitSentences(input) {
  const text = String(input ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00a0]+/g, ' ')
    .trim();
  if (!text) return [];

  const chars = Array.from(text);
  const sentences = [];
  let buffer = [];

  const flush = () => {
    const sentence = buffer.join('').replace(/\s+/g, ' ').trim();
    if (sentence) sentences.push(sentence);
    buffer = [];
  };

  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    if (ch === '\n') {
      flush();
      continue;
    }
    buffer.push(ch);

    let boundary = false;
    if (TERMINATORS.has(ch)) {
      boundary = true;
      // 连续标点（?!、！！）作为一个整体。
      while (chars[i + 1] === ch) {
        buffer.push(chars[i + 1]);
        i += 1;
      }
    } else if (ch === '…') {
      if (chars[i + 1] === '…') continue;
      boundary = true;
    } else if (ch === '.') {
      if (chars[i + 1] === '.') continue; // 省略号，等最后一个点再判断
      const prev = chars[i - 1] || '';
      const next = chars[i + 1] || '';
      if (/\d/.test(prev) && /\d/.test(next)) continue; // 3.14
      if (ABBREV_RE.test(tailText(buffer))) continue; // Mr. / e.g. / etc.
      if (INITIAL_RE.test(tailText(buffer.slice(0, -1)))) continue; // J. K. Rowling
      let j = i + 1;
      while (j < chars.length && chars[j] === ' ') j += 1;
      const nextNonSpace = chars[j] || '';
      if (nextNonSpace && /[a-z]/.test(nextNonSpace)) continue; // example.com / foo.bar
      boundary = true;
    } else {
      continue;
    }

    if (boundary) {
      // 把句末的引号、括号收进当前句。
      let j = i + 1;
      while (j < chars.length && CLOSERS.has(chars[j])) {
        buffer.push(chars[j]);
        i = j;
        j += 1;
      }
      flush();
    }
  }
  flush();
  return sentences;
}

/** 把超长句按逗号/分号/空格切成不超过 maxLen 的片段。 */
export function splitLongSentence(sentence, maxLen = 220) {
  const chars = Array.from(String(sentence || '').trim());
  if (chars.length <= maxLen) return chars.length ? [chars.join('')] : [];

  const parts = [];
  let rest = chars;
  while (rest.length > maxLen) {
    const window = rest.slice(0, maxLen);
    const minSoft = Math.floor(maxLen * 0.55);
    const minSpace = Math.floor(maxLen * 0.6);
    let cut = -1;
    for (let i = window.length - 1; i >= minSoft; i -= 1) {
      if (SOFT_BREAKS.has(window[i])) {
        cut = i + 1;
        break;
      }
    }
    if (cut === -1) {
      for (let i = window.length - 1; i >= minSpace; i -= 1) {
        if (window[i] === ' ') {
          cut = i + 1;
          break;
        }
      }
    }
    if (cut === -1) cut = maxLen;
    const part = window.slice(0, cut).join('').trim();
    if (part) parts.push(part);
    rest = rest.slice(cut);
    while (rest.length && rest[0] === ' ') rest = rest.slice(1);
  }
  const tail = rest.join('').trim();
  if (tail) parts.push(tail);
  return parts;
}

/**
 * 把结构化段落切成用于 TTS 的片段，每个片段不超过 maxLen 字符。
 * 每个片段保留所属段落下标，便于朗读时高亮原文。
 */
export function buildChunks(blocks, maxLen = 220) {
  const chunks = [];
  const list = Array.isArray(blocks) ? blocks : [];

  list.forEach((block, blockIndex) => {
    const text = typeof block === 'string' ? block : block && block.text;
    if (!text) return;
    const sentences = splitSentences(text);
    let current = '';
    const flush = () => {
      const value = current.trim();
      if (value) chunks.push({ id: chunks.length, blockIndex, text: value });
      current = '';
    };

    sentences.forEach((sentence) => {
      splitLongSentence(sentence, maxLen).forEach((piece) => {
        if (!current) {
          current = piece;
          return;
        }
        const candidate = joinText(current, piece);
        if (candidate.length <= maxLen) {
          current = candidate;
        } else {
          flush();
          current = piece;
        }
      });
    });
    flush();
  });

  return chunks;
}

/**
 * 逐句切分：每句单独成为一个朗读片段（超长句再按逗号/空格切成 <= maxLen）。
 * 同一句被切成多片时共享 sentenceIndex，便于在原文/侧栏中高亮整句。
 */
export function buildSentenceChunks(blocks, maxLen = 220) {
  const chunks = [];
  const list = Array.isArray(blocks) ? blocks : [];

  list.forEach((block, blockIndex) => {
    const text = typeof block === 'string' ? block : block && block.text;
    if (!text) return;
    const sentences = splitSentences(text);
    sentences.forEach((sentence, sentenceIndex) => {
      splitLongSentence(sentence, maxLen).forEach((piece) => {
        const value = piece.trim();
        if (!value) return;
        chunks.push({ id: chunks.length, blockIndex, sentenceIndex, text: value });
      });
    });
  });

  return chunks;
}

/** 按朗读粒度构建片段：paragraph = 按段合并，sentence = 逐句拆分。 */
export function buildReadingChunks(blocks, granularity = 'paragraph', maxLen = 220) {
  if (granularity === 'sentence') return buildSentenceChunks(blocks, maxLen);
  return buildChunks(blocks, maxLen);
}

/** 统计文本规模与预计朗读时间（按 1.0× 语速估算）。 */
export function measureText(blocks) {
  const all = (Array.isArray(blocks) ? blocks : [])
    .map((block) => (typeof block === 'string' ? block : block && block.text) || '')
    .join('\n');
  const lang = detectLang(all);
  const cjkMatches = all.match(CJK_RE) || [];
  const latinWords = all.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g) || [];
  const compact = all.replace(/\s+/g, '');
  const chars = compact.length;

  let unitCount;
  let unitLabel;
  let seconds;
  if (lang === 'zh') {
    unitCount = chars;
    unitLabel = '字';
    // 中文按每秒约 4.4 字估算，英文单词按每个 0.38 秒追加。
    seconds = cjkMatches.length / 4.4 + latinWords.length * 0.38;
  } else {
    unitCount = latinWords.length || chars;
    unitLabel = latinWords.length ? '词' : '字符';
    seconds = latinWords.length ? latinWords.length / 2.45 : chars / 13;
  }
  seconds = Math.max(1, seconds);
  return { lang, chars, unitCount, unitLabel, words: latinWords.length, cjkChars: cjkMatches.length, seconds, minutes: Math.max(1, Math.round(seconds / 60)) };
}

export function formatCount(value) {
  try {
    return Number(value || 0).toLocaleString('zh-CN');
  } catch (error) {
    return String(value || 0);
  }
}

export function formatDurationLabel(seconds) {
  const value = Math.max(0, Math.round(Number(seconds) || 0));
  if (value < 60) return '不到 1 分钟';
  const minutes = Math.round(value / 60);
  if (minutes >= 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
  }
  return `约 ${minutes} 分钟`;
}

export function formatClock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function codePointToString(value, fallback) {
  try {
    const valid = Number.isFinite(value) && value >= 0 && value <= 0x10ffff ? value : 0xfffd;
    return String.fromCodePoint(valid);
  } catch (error) {
    return fallback;
  }
}

function decodeEntities(text) {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (match, hex) => codePointToString(parseInt(hex, 16), match))
    .replace(/&#(\d+);/g, (match, dec) => codePointToString(parseInt(dec, 10), match));
}

function stripInlineMarkdown(text) {
  return decodeEntities(
    String(text || '')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/`{1,3}([^`]+)`{1,3}/g, '$1')
      .replace(/(\*\*|__)(.*?)\1/g, '$2')
      .replace(/(\*|_)(?=\S)(.*?)(?<=\S)\1/g, '$2')
      .replace(/~~(.*?)~~/g, '$1')
      .replace(/<[^>]+>/g, ' ')
  );
}

function cleanInline(value) {
  return String(value || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 解析手动粘贴的文本：支持空行分段、Markdown 标题/列表/引用/粗体/链接，
 * 去掉代码围栏标记，保留可朗读、可翻译的正文段落。
 */
export function parsePastedText(raw) {
  const source = String(raw ?? '').replace(/\r\n?/g, '\n').trim();
  if (!source) return [];

  const normalized = source
    .replace(/^\s*```[^\n]*$/gm, '')
    .replace(/^\s*~~~[^\n]*$/gm, '');

  const paragraphs = normalized.split(/\n\s*\n+/);
  const blocks = [];

  paragraphs.forEach((paragraph) => {
    const lines = paragraph.split('\n').map((line) => line.trim()).filter(Boolean);
    if (!lines.length) return;

    // 水平分割线
    if (lines.every((line) => /^([-*_]\s*){3,}$/.test(line))) return;

    // 整段引用
    if (lines.every((line) => /^>\s?/.test(line))) {
      const text = cleanInline(stripInlineMarkdown(lines.map((line) => line.replace(/^>\s?/, '')).join(' ')));
      if (text) blocks.push({ type: 'quote', text });
      return;
    }

    // 标题（单行 # 开头）
    if (lines.length === 1) {
      const heading = lines[0].match(/^(#{1,6})\s+(.+?)\s*#*$/);
      if (heading) {
        const text = cleanInline(stripInlineMarkdown(heading[2]));
        if (text) blocks.push({ type: heading[1].length === 1 ? 'h1' : heading[1].length === 2 ? 'h2' : 'h3', text });
        return;
      }
    }

    const first = lines[0].match(/^([-*+•]|\d+[.)、])\s+(.*)$/);
    if (first) {
      lines.forEach((line) => {
        const item = line.match(/^([-*+•]|\d+[.)、])\s+(.*)$/);
        const content = item ? item[2] : line;
        const text = cleanInline(stripInlineMarkdown(content));
        if (text) blocks.push({ type: 'li', text });
      });
      return;
    }

    // 普通段落：单行换行合并为空格；中文之间不额外加空格。
    let merged = '';
    lines.forEach((line) => {
      const piece = cleanInline(stripInlineMarkdown(line));
      if (!piece) return;
      merged = merged ? joinText(merged, piece) : piece;
    });
    if (merged) blocks.push({ type: 'p', text: merged });
  });

  return normalizeBlocks(blocks);
}

/** 单个段落过长时按句拆开，避免超出模型/接口单次上限，同时保持段落对齐。 */
export function normalizeBlocks(blocks, maxBlockLen = 1400) {
  const result = [];
  (Array.isArray(blocks) ? blocks : []).forEach((block) => {
    if (!block || typeof block !== 'object') return;
    const type = ALLOWED_TYPES.has(block.type) ? block.type : 'p';
    const text = cleanInline(block.text);
    if (!text) return;
    if (text.length <= maxBlockLen) {
      result.push({ type, text });
      return;
    }
    const sentences = splitSentences(text);
    let current = '';
    const flush = () => {
      if (current.trim()) result.push({ type, text: current.trim() });
      current = '';
    };
    sentences.forEach((sentence) => {
      splitLongSentence(sentence, maxBlockLen).forEach((piece) => {
        const candidate = current ? joinText(current, piece) : piece;
        if (candidate.length <= maxBlockLen) {
          current = candidate;
        } else {
          flush();
          current = piece;
        }
      });
    });
    flush();
  });
  return result;
}

/** 把段落数组拼成可复制的纯文本。 */
export function blocksToText(blocks, separator = '\n\n') {
  return (Array.isArray(blocks) ? blocks : [])
    .map((block) => (typeof block === 'string' ? block : block && block.text) || '')
    .filter(Boolean)
    .join(separator);
}

/** FNV-1a 32 位哈希，用于翻译缓存键。 */
export function shortHash(text) {
  const value = String(text ?? '');
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** 截断长文本用于提示或日志。 */
export function clip(text, max = 80) {
  const value = String(text || '');
  return value.length > max ? value.slice(0, max - 1) + '…' : value;
}
