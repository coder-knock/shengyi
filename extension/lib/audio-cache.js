// 声译 · 语音持久缓存（IndexedDB）
// 预朗诵与正常播放合成的 MP3 都按「音色 + 语速 + 文本指纹」存入本机 IndexedDB：
//   - 下次播放同一段内容时优先命中内存 → IndexedDB → 才请求语音桥；
//   - 预朗诵完成后，即使语音桥未启动或断网，也能直接播放已缓存的段落。

import { shortHash } from './text.js';

const DB_NAME = 'shengyi-audio-v1';
const STORE_NAME = 'audio';
const DB_VERSION = 1;
export const AUDIO_CACHE_MAX_ENTRIES = 500;
export const AUDIO_CACHE_MAX_BYTES = 60 * 1024 * 1024;

let dbPromise = null;

/**
 * 纯函数：生成稳定、可持久化的语音缓存键。
 * 语音相同、语速相同、文本相同 → 键相同；任一变化都会生成新键，避免错误复用。
 */
export function makeAudioStorageKey(text, voice, rateToken) {
  const value = String(text ?? '');
  const signature = shortHash(value) + shortHash('shengyi-audio:' + value);
  return `${voice}|${rateToken}|${value.length}|${signature}`;
}

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    let request;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (error) {
      reject(error);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        try {
          db.close();
        } catch (error) {
          // 忽略
        }
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error('IndexedDB open failed'));
    request.onblocked = () => reject(new Error('IndexedDB blocked'));
  }).catch((error) => {
    dbPromise = null;
    throw error;
  });
  return dbPromise;
}

async function runTransaction(mode, operation) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    let tx;
    try {
      tx = db.transaction(STORE_NAME, mode);
    } catch (error) {
      reject(error);
      return;
    }
    const store = tx.objectStore(STORE_NAME);
    let result;
    let request;
    try {
      request = operation(store);
    } catch (error) {
      reject(error);
      return;
    }
    if (request) {
      request.onsuccess = () => {
        result = request.result;
      };
      request.onerror = () => reject(request.error);
    }
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error || request?.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

/** 所有已缓存语音的键；用于同步判断预朗诵覆盖度。 */
export async function getCachedAudioKeys() {
  const keys = await runTransaction('readonly', (store) => store.getAllKeys());
  return Array.isArray(keys) ? keys : [];
}

export async function getCachedAudio(key) {
  const record = await runTransaction('readonly', (store) => store.get(key));
  if (!record) return null;
  const blob = record.blob || record.data;
  return blob instanceof Blob && blob.size > 0 ? blob : null;
}

export async function putCachedAudio(key, blob, meta = null) {
  if (!(blob instanceof Blob) || !blob.size) throw new Error('无效的音频数据');
  const record = { blob, bytes: blob.size, savedAt: Date.now() };
  if (meta && typeof meta === 'object') {
    if (typeof meta.text === 'string' && meta.text) record.text = meta.text.slice(0, 600);
    if (typeof meta.voice === 'string' && meta.voice) record.voice = meta.voice;
    if (typeof meta.rateToken === 'string' && meta.rateToken) record.rateToken = meta.rateToken;
    // 站点归属：仅用于缓存管理里按站点查看 / 清理，不参与缓存键（同文本仍跨站复用）。
    if (typeof meta.site === 'string' && meta.site) record.site = meta.site.slice(0, 120);
    if (typeof meta.url === 'string' && meta.url) record.url = meta.url.slice(0, 400);
  }
  await runTransaction('readwrite', (store) => store.put(record, key));
}

/** 列出全部语音缓存条目（含文本预览、音色、语速、大小与写入时间），供缓存管理选择清理。 */
export async function getAudioCacheEntries() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    let tx;
    try {
      tx = db.transaction(STORE_NAME, 'readonly');
    } catch (error) {
      reject(error);
      return;
    }
    const entries = [];
    const store = tx.objectStore(STORE_NAME);
    const request = store.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const key = String(cursor.key);
      const value = cursor.value && typeof cursor.value === 'object' ? cursor.value : {};
      const parts = key.split('|');
      entries.push({
        key,
        bytes: Number(value.bytes) || (value.blob && value.blob.size) || 0,
        savedAt: Number(value.savedAt) || 0,
        voice: typeof value.voice === 'string' && value.voice ? value.voice : (parts[0] || ''),
        rateToken: typeof value.rateToken === 'string' && value.rateToken ? value.rateToken : (parts[1] || '+0%'),
        text: typeof value.text === 'string' ? value.text : '',
        site: typeof value.site === 'string' ? value.site : '',
        url: typeof value.url === 'string' ? value.url : ''
      });
      cursor.continue();
    };
    tx.oncomplete = () => resolve(entries);
    tx.onerror = () => reject(tx.error || request.error || new Error('IndexedDB cursor failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

/** 按缓存键删除指定语音缓存；返回实际尝试删除的条数。 */
export async function deleteCachedAudio(keys) {
  const list = (Array.isArray(keys) ? keys : [keys]).filter((key) => typeof key === 'string' && key);
  if (!list.length) return 0;
  await runTransaction('readwrite', (store) => {
    list.forEach((key) => {
      store.delete(key);
    });
  });
  return list.length;
}

export async function clearAudioCache() {
  await runTransaction('readwrite', (store) => store.clear());
}

/** 统计缓存条数与总字节数，供设置页展示。 */
export async function getAudioCacheStats() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    let count = 0;
    let bytes = 0;
    let tx;
    try {
      tx = db.transaction(STORE_NAME, 'readonly');
    } catch (error) {
      reject(error);
      return;
    }
    const request = tx.objectStore(STORE_NAME).openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      count += 1;
      bytes += Number(cursor.value && cursor.value.bytes) || 0;
      cursor.continue();
    };
    tx.oncomplete = () => resolve({ count, bytes });
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** 超出条数或容量上限时，按最久未保存的顺序淘汰，避免缓存无限增长。 */
export async function pruneAudioCache(maxEntries = AUDIO_CACHE_MAX_ENTRIES, maxBytes = AUDIO_CACHE_MAX_BYTES) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const entries = [];
    let tx;
    try {
      tx = db.transaction(STORE_NAME, 'readwrite');
    } catch (error) {
      reject(error);
      return;
    }
    const store = tx.objectStore(STORE_NAME);
    const request = store.openCursor();
    let remaining = 0;
    const removedKeys = [];
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        entries.push({
          key: cursor.key,
          savedAt: Number(cursor.value?.savedAt) || 0,
          bytes: Number(cursor.value?.bytes) || cursor.value?.blob?.size || 0
        });
        cursor.continue();
        return;
      }
      // 游标结束时事务仍然活跃。在同一读写事务内清理，避免删除刚被其他页面更新的条目。
      let bytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
      remaining = entries.length;
      if (remaining <= maxEntries && bytes <= maxBytes) return;
      entries.sort((a, b) => a.savedAt - b.savedAt);
      for (const entry of entries) {
        if (remaining <= maxEntries && bytes <= maxBytes) break;
        store.delete(entry.key);
        removedKeys.push(entry.key);
        remaining--;
        bytes -= entry.bytes;
      }
    };
    tx.oncomplete = () => resolve(removedKeys.length
      ? { removed: removedKeys.length, remaining, removedKeys }
      : { removed: 0, remaining });
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
