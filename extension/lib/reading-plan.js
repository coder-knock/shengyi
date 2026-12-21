// 分段只在素材、语言或粒度变化时替换。每个侧栏仅保留最新的一份索引。
import { shortHash } from './text.js';
import { makeAudioStorageKey } from './audio-cache.js';
import { toEdgeRate } from './settings.js';

export function createReadingPlan() {
  let previous;
  return (chunks, voice, rate, granularity) => {
    const token = toEdgeRate(rate);
    if (previous && previous.chunks === chunks && previous.voice === voice &&
        previous.token === token && previous.granularity === granularity) return previous;

    const keys = new Map();
    const texts = chunks.map(({ text }) => text);
    for (const text of texts) {
      const key = makeAudioStorageKey(text, voice, token);
      keys.set(key, (keys.get(key) || 0) + 1);
    }
    const signature = texts.length
      ? [voice, token, granularity, shortHash(texts.join('\n'))].join('|') : '';
    previous = {
      chunks, voice, token, granularity, signature, texts,
      // 缓存可能在任何一次刷新之前变化，只复用索引，不缓存统计结果。
      coverage(has) {
        let covered = 0;
        for (const [key, count] of keys) if (has(key)) covered += count;
        return { total: texts.length, covered };
      }
    };
    return previous;
  };
}

// 长句拆片时命中第一片。目标段为空时从下一个可读段开始。
export function readingIndex(chunks, block, sentence = 0) {
  if (!chunks.length) return -1;
  let lo = 0;
  let hi = chunks.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const current = chunks[mid];
    if (current.blockIndex < block || (current.blockIndex === block &&
        current.sentenceIndex != null && current.sentenceIndex < sentence)) lo = mid + 1;
    else hi = mid;
  }
  return Math.min(lo, chunks.length - 1);
}

export function seekPosition(value, total, finished = false) {
  const max = Math.max(0, total - 1);
  const index = Math.max(0, Math.min(max, Math.round(Number(value)) || 0));
  return { max, index, percent: total && finished ? 100 : max ? 100 * index / max : 0 };
}
