import test from 'node:test';
import assert from 'node:assert/strict';
import { installFakeIndexedDB } from '../scripts/fake-indexeddb.mjs';
import {
  normalizeHost, materialUrlKey, summarizeLanguages, defaultSiteLangFilter, resolveSiteFilter,
  upsertSiteProfile, pruneProfiles, pruneMaterials, buildMaterialCacheEntry, isMaterialReusable,
  listSiteCacheEntries, applySiteCacheDeletion, saveSiteProfiles, loadSiteProfiles,
  saveSiteMaterials, loadSiteMaterials, putSiteProfile, putSiteMaterial, getSiteMaterial,
  loadSiteCache, removeSiteCacheEntries, RECOGNITION_VERSION, MATERIAL_CACHE_VERSION, MATERIAL_TTL_MS
} from '../extension/lib/site-cache.js';
import {
  englishAnalysisCacheKey, englishAnalysisIdentity, buildEnglishAnalysisCacheEntry,
  normalizeEnglishAnalysisCache, saveEnglishAnalysisCache, loadEnglishAnalysisCache,
  putEnglishAnalysisCacheEntry, deleteEnglishAnalysisCacheEntries,
  ENGLISH_ANALYSIS_TTL_MS
} from '../extension/lib/english.js';
import { normalizeSettings } from '../extension/lib/settings.js';
import {
  putCachedAudio, getAudioCacheEntries, clearAudioCache
} from '../extension/lib/audio-cache.js';

// ---------------------------------------------------------------------------
// chrome.storage 垫片（同时覆盖 site-cache / english 缓存 / 后台预朗诵测试）
// ---------------------------------------------------------------------------
const storageBacking = { local: {}, session: {} };
function makeArea(name) {
  const backing = storageBacking[name];
  return {
    async get(keys) {
      if (typeof keys === 'string') return { [keys]: backing[keys] };
      if (Array.isArray(keys)) {
        const out = {};
        keys.forEach((key) => { if (key in backing) out[key] = backing[key]; });
        return out;
      }
      return { ...backing };
    },
    async set(patch) { Object.assign(backing, patch); },
    async remove(keys) { [].concat(keys).forEach((key) => delete backing[key]); }
  };
}
globalThis.chrome = {
  runtime: {
    getPlatformInfo: async () => ({ os: 'mac' }),
    sendMessage: async () => {},
    getURL: (path) => `chrome-extension://fake/${path}`
  },
  storage: { local: makeArea('local'), session: makeArea('session') },
  alarms: {
    _alarms: {},
    create(name, info) { this._alarms[name] = info; },
    async clear(name) { delete this._alarms[name]; },
    onAlarm: { addListener() {} }
  },
  tabs: { sendMessage: async () => {} }
};
function resetStorage() {
  delete storageBacking.local.vb_site_profiles;
  delete storageBacking.local.vb_site_materials;
  delete storageBacking.local.vb_english_analysis_cache;
  storageBacking.session = {};
}

installFakeIndexedDB();
const now = () => Date.now();

// ---------------------------------------------------------------------------
// site-cache：纯函数
// ---------------------------------------------------------------------------
test('normalizeHost：URL / 裸域名 / 非法值', () => {
  assert.equal(normalizeHost('https://www.Example.com/a/b'), 'example.com');
  assert.equal(normalizeHost('www.example.com'), 'example.com');
  assert.equal(normalizeHost('EXAMPLE.COM'), 'example.com');
  assert.equal(normalizeHost(''), '');
  assert.equal(normalizeHost('not a host'), '');
});

test('summarizeLanguages：中文 / English 段统计与默认筛选', () => {
  const summary = summarizeLanguages([
    { text: '第一段中文内容' },
    { text: '第二段中文内容' },
    { text: 'An English paragraph here.' }
  ]);
  assert.equal(summary.zh.count, 2);
  assert.equal(summary.en.count, 1);
  assert.ok(summary.zh.chars > 0 && summary.en.chars > 0);
  assert.equal(summary.total, 3);
  // 单一语言不需要筛选
  const zhOnly = summarizeLanguages([{ text: '只有中文' }]);
  assert.equal(defaultSiteLangFilter(zhOnly, 'zh'), null);
  // 混排时优先整篇主语言
  assert.equal(defaultSiteLangFilter(summary, 'zh'), 'zh');
  assert.equal(defaultSiteLangFilter(summary, 'en'), 'en');
  // 主语言不在统计中时按段数多的来
  assert.equal(defaultSiteLangFilter(summary, 'ja'), 'zh');
});

test('resolveSiteFilter：站点记忆复用、语言段不存在时回退、版本失效', () => {
  const summary = summarizeLanguages([
    { text: '中文段落一' }, { text: '中文段落二' },
    { text: 'English paragraph.' }
  ]);
  // 没有画像 → 默认
  assert.deepEqual(resolveSiteFilter(summary, null, { preferredLang: 'zh' }), { filter: 'zh', remembered: false });
  // 画像记住了 en 且本页仍有 en 段 → 复用
  const profile = { host: 'example.com', version: RECOGNITION_VERSION, filter: 'en', summary };
  assert.deepEqual(resolveSiteFilter(summary, profile, { preferredLang: 'zh' }), { filter: 'en', remembered: true });
  // 本页没有记住了的语言段 → 回退默认
  const zhOnly = summarizeLanguages([{ text: '只有中文段落' }]);
  assert.deepEqual(resolveSiteFilter(zhOnly, profile, { preferredLang: 'zh' }), { filter: null, remembered: false });
  const zhSummary = summarizeLanguages([{ text: '中文一' }, { text: '中文二' }, { text: 'English line.' }]);
  const enGone = { ...profile, filter: 'en' };
  const summaryNoEn = summarizeLanguages([{ text: '中文一' }, { text: '中文二' }]);
  assert.deepEqual(resolveSiteFilter(summaryNoEn, enGone, { preferredLang: 'zh' }), { filter: null, remembered: false });
  // 版本不一致的旧画像不信任
  const oldProfile = { ...profile, version: RECOGNITION_VERSION + 1 };
  assert.deepEqual(resolveSiteFilter(zhSummary, oldProfile, { preferredLang: 'zh' }), { filter: 'zh', remembered: false });
});

test('upsertSiteProfile：记住语言段、单一语言页不清掉旧记忆、超过上限淘汰最旧', () => {
  const mixed = summarizeLanguages([{ text: '中文一' }, { text: 'English line.' }]);
  let profiles = upsertSiteProfile({}, {
    host: 'https://www.example.com/post', name: '示例', lang: 'zh', summary: mixed, filter: 'en', now: 1000
  });
  assert.equal(profiles['example.com'].filter, 'en');
  assert.equal(profiles['example.com'].version, RECOGNITION_VERSION);
  // 新页面只有中文（filter: null）→ 保留之前记住的 en，便于混排页继续沿用
  const single = summarizeLanguages([{ text: '只有中文' }]);
  profiles = upsertSiteProfile(profiles, { host: 'example.com', lang: 'zh', summary: single, filter: null, now: 2000 });
  assert.equal(profiles['example.com'].filter, 'en');
  assert.equal(profiles['example.com'].summary.zh.count, 1);
  // 用户切换语言段 → 覆盖
  profiles = upsertSiteProfile(profiles, { host: 'example.com', lang: 'zh', summary: mixed, filter: 'zh', now: 3000 });
  assert.equal(profiles['example.com'].filter, 'zh');
  // 非法站点忽略
  assert.deepEqual(Object.keys(upsertSiteProfile({}, { host: '   ' })), []);
  // 上限裁剪：保留 updatedAt 最新的
  const many = {};
  for (let i = 0; i < 6; i += 1) {
    many[`s${i}.com`] = { host: `s${i}.com`, updatedAt: i, summary: mixed, filter: null, version: RECOGNITION_VERSION };
  }
  const pruned = pruneProfiles(many, 3);
  assert.deepEqual(Object.keys(pruned).sort(), ['s3.com', 's4.com', 's5.com']);
});

test('朗读稿缓存：构造、校验、过期、裁剪与清理', () => {
  const blocks = [{ type: 'p', text: '第一段' }, { type: 'h2', text: '标题' }];
  const entry = buildMaterialCacheEntry({
    url: 'https://example.com/post#section', site: '示例站点', title: '文章', blocks, truncated: false, now: now()
  });
  assert.equal(entry.url, 'https://example.com/post');
  assert.equal(entry.host, 'example.com');
  assert.equal(entry.version, MATERIAL_CACHE_VERSION);
  assert.equal(entry.chars, 5);
  assert.equal(isMaterialReusable(entry), true);
  // 过期失效
  assert.equal(isMaterialReusable(entry, { now: entry.savedAt + MATERIAL_TTL_MS }), false);
  // 版本变化失效
  assert.equal(isMaterialReusable({ ...entry, version: MATERIAL_CACHE_VERSION + 1 }), false);
  // 空内容 / 无 URL 拒绝
  assert.equal(buildMaterialCacheEntry({ url: '', blocks }), null);
  assert.equal(buildMaterialCacheEntry({ url: 'https://example.com/a', blocks: [] }), null);
  // 裁剪：优先保留最新，并受总字数约束
  const t = now();
  const many = {};
  for (let i = 0; i < 5; i += 1) {
    many[`https://example.com/${i}`] = buildMaterialCacheEntry({
      url: `https://example.com/${i}`, title: `P${i}`, blocks: [{ text: '字'.repeat(100) }], now: t + i
    });
  }
  const byCount = pruneMaterials(many, 2);
  assert.deepEqual(Object.keys(byCount).sort(), ['https://example.com/3', 'https://example.com/4']);
  const byChars = pruneMaterials(many, 10, 250);
  assert.equal(Object.keys(byChars).length, 2);
  const profile = {
    host: 'example.com', lang: 'zh', filter: 'en',
    summary: { zh: { count: 1, chars: 2 }, en: { count: 1, chars: 3 } },
    version: RECOGNITION_VERSION, updatedAt: t + 10
  };
  // 只删除页面朗读稿：站点画像保留
  const deletedPage = applySiteCacheDeletion({ 'example.com': profile }, { [entry.url]: entry }, [`page:${entry.url}`]);
  assert.equal(deletedPage.removedProfiles, 0);
  assert.equal(deletedPage.removedMaterials, 1);
  assert.ok(deletedPage.profiles['example.com']);
  assert.deepEqual(Object.keys(deletedPage.materials), []);
  // 删除站点画像会连带删除该站点下的朗读稿
  const deletedSite = applySiteCacheDeletion({ 'example.com': profile }, { [entry.url]: entry }, ['site:example.com']);
  assert.equal(deletedSite.removedProfiles, 1);
  assert.equal(deletedSite.removedMaterials, 1);
  assert.deepEqual(Object.keys(deletedSite.profiles), []);
  assert.deepEqual(Object.keys(deletedSite.materials), []);
});

test('listSiteCacheEntries：按时间排序、过期朗读稿不展示', () => {
  const t = now();
  const profiles = {
    'a.com': { host: 'a.com', lang: 'zh', filter: null, summary: { zh: { count: 2, chars: 4 }, en: { count: 0, chars: 0 } }, version: RECOGNITION_VERSION, updatedAt: t - 5000 }
  };
  const materials = {
    'https://a.com/1': buildMaterialCacheEntry({ url: 'https://a.com/1', title: '新文章', blocks: [{ text: '新' }], now: t }),
    'https://a.com/2': buildMaterialCacheEntry({ url: 'https://a.com/2', title: '旧文章', blocks: [{ text: '旧' }], now: t - MATERIAL_TTL_MS - 10 })
  };
  const entries = listSiteCacheEntries(profiles, materials, { now: t });
  assert.equal(entries.length, 2);
  assert.equal(entries[0].key, 'page:https://a.com/1');
  assert.equal(entries[0].kind, 'material');
  assert.equal(entries[1].key, 'site:a.com');
  assert.equal(entries[1].filter, null);
});

// ---------------------------------------------------------------------------
// site-cache：storage 存取封装
// ---------------------------------------------------------------------------
test('storage：站点画像与朗读稿写入、读取、清理', async () => {
  resetStorage();
  await saveSiteProfiles({});
  await saveSiteMaterials({});
  const mixed = summarizeLanguages([{ text: '中文一' }, { text: 'English line.' }]);
  const profiles = await putSiteProfile({ host: 'http://www.example.com/a', name: '示例站点', lang: 'zh', summary: mixed, filter: 'en' });
  assert.equal(profiles['example.com'].filter, 'en');
  assert.equal((await loadSiteProfiles())['example.com'].name, '示例站点');

  const entry = buildMaterialCacheEntry({
    url: 'https://example.com/article', site: '示例站点', title: '文章标题',
    blocks: [{ type: 'p', text: '正文段落' }], now: now()
  });
  await putSiteMaterial(entry);
  const loaded = await getSiteMaterial('https://example.com/article#x');
  assert.equal(loaded.title, '文章标题');
  const cache = await loadSiteCache();
  assert.ok(cache.profiles['example.com']);
  assert.ok(cache.materials['https://example.com/article']);

  // 另一站点，验证按站点清理互不影响
  await putSiteProfile({ host: 'other.com', lang: 'en', summary: summarizeLanguages([{ text: 'Only English.' }]), filter: null });
  const removed = await removeSiteCacheEntries(['site:example.com']);
  assert.equal(removed.removedProfiles, 1);
  assert.equal(removed.removedMaterials, 1);
  const after = await loadSiteCache();
  assert.ok(after.profiles['other.com']);
  assert.equal(after.profiles['example.com'], undefined);
  assert.deepEqual(after.materials, {});
});

// ---------------------------------------------------------------------------
// english.js：AI 分析缓存
// ---------------------------------------------------------------------------
test('englishAnalysisCacheKey：同设置同文本稳定，设置 / 水平 / 文本变化后失效', () => {
  const base = normalizeSettings({ openai: { baseUrl: 'https://api.example.com/v1/', model: 'model-a', apiKey: 'sk-a' } });
  const text = 'Information pours in like a tide.';
  const key = englishAnalysisCacheKey({ text, settings: base, level: 'B1' });
  // 空白差异规范化后一致；API Key 变化不影响结果复用
  assert.equal(englishAnalysisCacheKey({ text: 'Information pours in\nlike a tide.', settings: base, level: 'B1' }), key);
  const keyChanged = normalizeSettings({ openai: { baseUrl: 'https://api.example.com/v1', model: 'model-a', apiKey: 'sk-b' } });
  assert.equal(englishAnalysisCacheKey({ text, settings: keyChanged, level: 'B1' }), key);
  // 换模型 / 接口 / 目标水平 / 文本 → 新键，重新生成
  const modelB = normalizeSettings({ openai: { baseUrl: 'https://api.example.com/v1', model: 'model-b', apiKey: 'sk-a' } });
  assert.notEqual(englishAnalysisCacheKey({ text, settings: modelB, level: 'B1' }), key);
  const otherEndpoint = normalizeSettings({ openai: { baseUrl: 'https://other.example.com/v1', model: 'model-a', apiKey: 'sk-a' } });
  assert.notEqual(englishAnalysisCacheKey({ text, settings: otherEndpoint, level: 'B1' }), key);
  assert.notEqual(englishAnalysisCacheKey({ text, settings: base, level: 'B2' }), key);
  assert.notEqual(englishAnalysisCacheKey({ text: text + ' More.', settings: base, level: 'B1' }), key);
  // 身份字段便于排查
  const identity = englishAnalysisIdentity({ settings: base, level: 'b1' });
  assert.equal(identity.level, 'B1');
  assert.equal(identity.model, 'model-a');
});

test('AI 分析缓存：构造清洗、过期裁剪、存取与删除', async () => {
  resetStorage();
  const settings = normalizeSettings({ openai: { baseUrl: 'https://api.example.com/v1', model: 'model-a' } });
  const text = 'Information pours in like a tide.';
  const key = englishAnalysisCacheKey({ text, settings, level: 'B1' });
  const analysis = {
    phrases: [{ text: 'pour in', meaning: '涌入', example: 'Water pours in.', level: 'B2' }],
    words: [{ word: 'tide', phonetic: '/taɪd/', meaning: '潮水', level: 'B2' }]
  };
  const entry = buildEnglishAnalysisCacheEntry({
    key, text, level: 'B1', settings, source: { title: '文章', url: 'https://example.com/a', site: '示例站点' }, analysis
  });
  assert.equal(entry.key, key);
  assert.equal(entry.analysis.phrases.length, 1);
  assert.equal(entry.analysis.words[0].text, 'tide');
  assert.equal(entry.source.site, '示例站点');
  assert.equal(buildEnglishAnalysisCacheEntry({ key, text, level: 'B1', settings, analysis: { phrases: [], words: [] } }), null);

  await saveEnglishAnalysisCache({ entries: {} });
  let cache = await putEnglishAnalysisCacheEntry(entry);
  assert.ok(cache.entries[key]);
  cache = await loadEnglishAnalysisCache();
  assert.equal(cache.entries[key].analysis.words[0].meaning, '潮水');

  // 过期条目会被丢弃
  const expired = normalizeEnglishAnalysisCache({
    entries: { [key]: { ...entry, savedAt: Date.now() - ENGLISH_ANALYSIS_TTL_MS - 1 } }
  });
  assert.deepEqual(expired.entries, {});

  // 超过上限保留最近生成的
  const entries = {};
  const t = now();
  for (let i = 0; i < 45; i += 1) {
    entries[`k${i}`] = { ...entry, key: `k${i}`, savedAt: t + i };
  }
  const capped = normalizeEnglishAnalysisCache({ entries });
  assert.equal(Object.keys(capped.entries).length, 40);
  assert.ok(capped.entries.k44);
  assert.equal(capped.entries.k0, undefined);

  cache = await deleteEnglishAnalysisCacheEntries([key]);
  assert.deepEqual(cache.entries, {});
});

// ---------------------------------------------------------------------------
// audio-cache：站点元数据
// ---------------------------------------------------------------------------
test('语音缓存条目记录站点与页面地址，旧条目缺省为空', async () => {
  await clearAudioCache();
  await putCachedAudio('k1', new Blob(['abc']), { text: '一段话', voice: 'v', rateToken: '+0%', site: '示例站点', url: 'https://example.com/a' });
  await putCachedAudio('k2', new Blob(['abcd']), { text: '旧条目', voice: 'v', rateToken: '+0%' });
  const entries = await getAudioCacheEntries();
  const first = entries.find((entry) => entry.key === 'k1');
  const second = entries.find((entry) => entry.key === 'k2');
  assert.equal(first.site, '示例站点');
  assert.equal(first.url, 'https://example.com/a');
  assert.equal(second.site, '');
  assert.equal(second.url, '');
  await clearAudioCache();
});

// ---------------------------------------------------------------------------
// 后台预朗诵：写入缓存时带上站点归属
// ---------------------------------------------------------------------------
test('后台预朗诵写入语音缓存时带上站点与页面地址', async () => {
  resetStorage();
  await clearAudioCache();
  const { handlePrefetchStart, handlePrefetchStop } = await import('../extension/background/prefetch.js');
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(new Blob([new Uint8Array([0xff, 0xf3, 0x64, 0xc4, 0x00])]), {
    status: 200, headers: { 'Content-Type': 'audio/mpeg' }
  });
  try {
    const result = await handlePrefetchStart({
      signature: 'site-meta-sig',
      voice: 'zh-CN-XiaoxiaoNeural',
      rate: 1,
      bridgeUrl: 'http://127.0.0.1:8765',
      texts: ['后台预朗诵站点归属测试'],
      source: 'auto',
      tabId: 7,
      site: '示例站点',
      url: 'https://example.com/article'
    });
    assert.equal(result.ok, true);
    let entries = [];
    for (let i = 0; i < 80; i += 1) {
      entries = await getAudioCacheEntries();
      if (entries.length) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(entries.length, 1);
    assert.equal(entries[0].site, '示例站点');
    assert.equal(entries[0].url, 'https://example.com/article');
    await handlePrefetchStop({ all: true });
  } finally {
    globalThis.fetch = originalFetch;
    await clearAudioCache();
  }
});
