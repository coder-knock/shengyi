import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReadingPlan, readingIndex, seekPosition } from '../extension/lib/reading-plan.js';
import { buildReadingChunks, splitLongSentence, shortHash } from '../extension/lib/text.js';
import { makeAudioStorageKey } from '../extension/lib/audio-cache.js';

test('超长句按码点切开，保留 emoji、中文和末尾字符', () => {
  const input = '声🎧'.repeat(35000) + '！';
  const parts = splitLongSentence(input, 217);
  assert.equal(parts.join(''), input);
  assert.ok(parts.every(p => Array.from(p).length <= 217 && !p.includes('�')));
});

test('软标点优先于空格，过早的逗号不强制截断', () => {
  assert.deepEqual(splitLongSentence('12345，67 890', 10), ['12345，', '67 890']);
  assert.deepEqual(splitLongSentence('12，4567 890', 10), ['12，4567', '890']);
  assert.deepEqual(splitLongSentence('1234567 9 123', 10), ['1234567 9', '123']);
  assert.deepEqual(splitLongSentence('a    b', 1), ['a', 'b']);
});

test('无效分片上限立即报错，避免切分循环无法前进', () => {
  for (const n of [0, -1, NaN, 0.5]) assert.throws(() => splitLongSentence('text', n), RangeError);
});

test('逐句点击精确命中长句第一片，换语言后使用新分段', () => {
  const source = buildReadingChunks(['开始。', '短句。' + '长'.repeat(500) + '。最后。'], 'sentence');
  const translation = buildReadingChunks(['First. Second.', 'Start. Next.'], 'sentence');
  assert.equal(readingIndex(source, 1, 1), 2);
  assert.equal(readingIndex(source, 1, 2), 5);
  assert.equal(readingIndex(translation, 1, 1), 3);
});

test('空段、缺失素材、按段模式与末尾越界', () => {
  const chunks = buildReadingChunks(['开头。', '', '末尾。'], 'paragraph');
  assert.equal(readingIndex(chunks, 0, 9), 0);
  assert.equal(readingIndex(chunks, 1), 1);
  assert.equal(readingIndex(chunks, 99), 1);
  assert.equal(readingIndex([], 0), -1);
});

test('1,501 个位置全部可以用方向键到达，没有百分比取整损失', () => {
  for (let i = 0; i <= 1500; i++) {
    const { index, percent, max } = seekPosition(String(i), 1501);
    assert.equal(index, i);
    assert.equal(max, 1500);
    assert.equal(percent, 100 * i / 1500);
  }
});

test('进度范围包含空内容、单句播完和异常输入', () => {
  assert.deepEqual(seekPosition(4, 0, true), { max: 0, index: 0, percent: 0 });
  assert.equal(seekPosition(0, 1, true).percent, 100);
  assert.equal(seekPosition(-99, 5).index, 0);
  assert.equal(seekPosition('x', 5).index, 0);
  assert.equal(seekPosition(18, 5).index, 4);
});

test('计划复用保持原有后台签名协议，语速、音色、内容、粒度变化后失效', () => {
  const plan = createReadingPlan();
  const chunks = buildReadingChunks(['A', 'B']);
  const first = plan(chunks, 'v', 1, 'paragraph');
  assert.equal(first.signature, 'v|+0%|paragraph|' + shortHash('A\nB'));
  assert.equal(first, plan(chunks, 'v', 1, 'paragraph'));
  assert.notEqual(first.signature, plan(chunks, 'v', 1.25, 'paragraph').signature);
  assert.notEqual(first.signature, plan(chunks, 'w', 1, 'paragraph').signature);
  assert.notEqual(first.signature, plan(chunks, 'v', 1, 'sentence').signature);
  assert.notEqual(first.signature, plan(chunks.slice(1), 'v', 1, 'paragraph').signature);
  assert.equal(plan([], 'v', 1, 'paragraph').signature, '');
});

test('重复内容只查一次，缓存添加或删除立即反映在覆盖段数上', () => {
  const chunks = buildReadingChunks(['听', '读', '听']);
  const plan = createReadingPlan()(chunks, 'v', 1, 'paragraph');
  const cached = new Set([makeAudioStorageKey('听', 'v', '+0%')]);
  let calls = 0;
  const has = k => { calls++; return cached.has(k); };
  assert.deepEqual(plan.coverage(has), { total: 3, covered: 2 });
  assert.equal(calls, 2);
  cached.add(makeAudioStorageKey('读', 'v', '+0%'));
  assert.equal(plan.coverage(has).covered, 3);
  cached.clear();
  assert.equal(plan.coverage(has).covered, 0);
});
