import test from 'node:test';
import assert from 'node:assert/strict';
import { installFakeIndexedDB } from '../scripts/fake-indexeddb.mjs';
import {
  getAudioCacheStats, getCachedAudioKeys, getAudioCacheEntries, getCachedAudio,
  putCachedAudio, pruneAudioCache, deleteCachedAudio, clearAudioCache
} from '../extension/lib/audio-cache.js';

installFakeIndexedDB();
test.beforeEach(clearAudioCache);
test('多条语音游标完整遍历，预览截断且保留音色', async () => {
  for (let i = 0; i < 8; i++) {
    await putCachedAudio('key' + i, new Blob(['abc']), { text: '声'.repeat(800), voice: 'v' });
  }
  assert.deepEqual(await getAudioCacheStats(), { count: 8, bytes: 24 });
  const all = await getAudioCacheEntries();
  assert.equal(all.length, 8);
  assert.equal(all[7].text.length, 600);
  assert.equal(all[7].voice, 'v');
  assert.deepEqual(await pruneAudioCache(8, 24), { removed: 0, remaining: 8 });
});

test('语音缓存同时满足字节和条数上限，优先保留新写入的条目', async t => {
  let now = 100;
  t.mock.method(Date, 'now', () => now++);
  for (const key of ['d', 'b', 'c', 'a']) await putCachedAudio(key, new Blob(['abc']));
  await putCachedAudio('d', new Blob(['ab']));
  assert.deepEqual(await pruneAudioCache(3, 5), { remaining: 2, removed: 2, removedKeys: ['b', 'c'] });
  assert.deepEqual(await getCachedAudioKeys(), ['a', 'd']);
  assert.equal((await getCachedAudio('d')).size, 2);
  assert.equal((await pruneAudioCache(0, 5)).remaining, 0);
});

test('空音频拒绝写入，批量清除不影响其他条目', async () => {
  await assert.rejects(putCachedAudio('x', new Blob()), /无效/);
  await putCachedAudio('a', new Blob(['a']));
  await putCachedAudio('b', new Blob(['b']));
  await deleteCachedAudio(['a', null, '']);
  assert.equal(await getCachedAudio('a'), null);
  assert.deepEqual(await getCachedAudioKeys(), ['b']);
});
