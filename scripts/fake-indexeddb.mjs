/**
 * 最小内存版 IndexedDB 垫片：让扩展后台的音频缓存逻辑能在 Node 里跑。
 *
 * 只实现 shengyi-audio-v1 用到的那几个操作：
 *   open / transaction / objectStore / put / get / getAllKeys / openCursor / delete / clear
 */
class FakeStore {
  constructor(map) {
    this.map = map;
    this.index = 'key';
    this._sortedKeys = null;
  }

  _keys() {
    if (!this._sortedKeys) this._sortedKeys = [...this.map.keys()].sort();
    return this._sortedKeys;
  }

  put(value, key) {
    this.map.set(key, value);
    this._sortedKeys = null;
    return { onsuccess: null, onerror: null };
  }

  get(key) {
    // 延迟到下一个微任务再触发，确保调用方有机会先挂上 onsuccess。
    const req = { onsuccess: null, onerror: null, result: undefined };
    queueMicrotask(() => {
      req.result = this.map.get(key);
      if (req.onsuccess) req.onsuccess();
    });
    return req;
  }

  getAllKeys() {
    const req = { onsuccess: null, onerror: null, result: undefined };
    queueMicrotask(() => {
      req.result = this._keys();
      if (req.onsuccess) req.onsuccess();
    });
    return req;
  }

  openCursor() {
    const keys = this._keys();
    let index = 0;
    const req = {
      onsuccess: null,
      onerror: null,
      result: null
    };
    const step = () => {
      if (index >= keys.length) {
        req.result = null;
        if (req.onsuccess) req.onsuccess();
        return;
      }
      const key = keys[index++];
      req.result = {
        key,
        value: this.map.get(key),
        continue: () => queueMicrotask(step)
      };
      if (req.onsuccess) req.onsuccess();
    };
    queueMicrotask(step);
    return req;
  }

  delete(key) {
    this.map.delete(key);
    this._sortedKeys = null;
    return { onsuccess: null, onerror: null };
  }

  clear() {
    this.map.clear();
    this._sortedKeys = null;
    return { onsuccess: null, onerror: null };
  }
}

class FakeTransaction {
  constructor(store) {
    this.store = store;
    this.mode = 'readonly';
    this._requests = [];
    this.oncomplete = null;
    this.onerror = null;
    this.onabort = null;
  }

  objectStore() {
    return this.store;
  }

  _track(request) {
    this._requests.push(request);
    return request;
  }

  // 请求完成后自动提交事务
  _maybeComplete() {
    queueMicrotask(() => {
      if (this.oncomplete) this.oncomplete();
    });
  }
}

export function installFakeIndexedDB() {
  const databases = new Map();

  const factory = {
    open(name) {
      const request = { onsuccess: null, onerror: null, onupgradeneeded: null, result: null };
      queueMicrotask(() => {
        let db = databases.get(name);
        const isNew = !db;
        if (!db) {
          db = {
            name,
            version: 1,
            stores: new Map(),
            objectStoreNames: { contains: (n) => db.stores.has(n) },
            createObjectStore(n) {
              const store = new FakeStore(new Map());
              db.stores.set(n, store);
              return store;
            },
            transaction() {
              const tx = new FakeTransaction(db.stores.get('audio'));
              queueMicrotask(() => tx._maybeComplete());
              return tx;
            },
            close() {}
          };
          databases.set(name, db);
        }
        request.result = db;
        if (isNew && request.onupgradeneeded) request.onupgradeneeded();
        if (request.onsuccess) request.onsuccess();
      });
      return request;
    },
    deleteDatabase(name) {
      databases.delete(name);
      return { onsuccess: null, onerror: null };
    }
  };

  globalThis.indexedDB = factory;
  return factory;
}
