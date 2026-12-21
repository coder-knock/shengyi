// 声译 · 站点级识别缓存
// 位置：extension/lib/site-cache.js
//
// 目的：同一个网站的语言识别结果「复用」，不要每次打开页面都重新生成；
// 同时提供按条 / 按类型 / 全量的清理能力（由缓存管理对话框调用）。
//
// 两块数据：
//   1. 站点语言画像（per host，存入 chrome.storage.local 键 vb_site_profiles）
//      - 该站点最近一次识别出的主语言与中文段 / English 段统计；
//      - 用户（或自动推断）选定的「同语言段」筛选；
//      - 识别版本：不符合当前 RECOGNITION_VERSION 的画像自动失效，重新识别。
//      语言识别只由文本内容决定，不依赖任何可调设置，因此这里用版本号而不是设置指纹失效。
//   2. 页面朗读稿缓存（per URL，键 vb_site_materials）
//      - 记录从网页提取出的原始段落，同一页面再次提取时直接复用；
//      - 带 MATERIAL_CACHE_VERSION 与 TTL（MATERIAL_TTL_MS），过旧或版本变化即失效；
//      - 删除站点画像时一并删除该站点下的朗读稿（清除该站点的识别结果）。
//
// 纯函数（不依赖 chrome.*）放在前面，方便在 Node 里直接单元测试；
// chrome.storage.local 存取封装放在后面，读写失败时退化为空数据，不影响朗读主流程。

import { detectLang } from './text.js';

export const SITE_PROFILES_KEY = 'vb_site_profiles';
export const SITE_MATERIALS_KEY = 'vb_site_materials';

/** 语言识别算法版本：规则调整后 +1，旧画像会重新识别。 */
export const RECOGNITION_VERSION = 1;
/** 朗读稿缓存结构版本：提取字段变化后 +1，旧缓存自动失效。 */
export const MATERIAL_CACHE_VERSION = 1;
/** 页面朗读稿缓存有效期（毫秒）。 */
export const MATERIAL_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_SITE_PROFILES = 150;
export const MAX_SITE_MATERIALS = 40;
/** 全部朗读稿缓存保存的正文总字数上限，超出时优先淘汰最旧的页面。 */
export const MAX_MATERIAL_TOTAL_CHARS = 120000;

/** 规范化站点键：支持传入完整 URL 或裸域名；去掉 www. 并转小写。 */
export function normalizeHost(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  let host = raw;
  if (/^https?:\/\//i.test(raw)) {
    try {
      host = new URL(raw).hostname;
    } catch (error) {
      return '';
    }
  }
  host = host.replace(/^www\./i, '').toLowerCase();
  // 空值 / 明显不是域名（含空格、斜杠）时视为无站点
  if (!host || /[\s/]/.test(host)) return '';
  return host;
}

/** 规范化页面键：与侧栏 comparableUrl 一致，去掉 # 片段。 */
export function materialUrlKey(url) {
  return String(url || '').trim().split('#')[0];
}

/**
 * 统计段落中的中文 / English 段数量与字数。
 * 与侧栏原有 analyzeSourceLanguages 一致：每段按 detectLang 判定，字数不计空白。
 * 返回值总是包含 zh 与 en 两个桶（可能为 0），便于 UI 直接显示。
 */
export function summarizeLanguages(blocks) {
  const summary = {
    zh: { count: 0, chars: 0 },
    en: { count: 0, chars: 0 },
    total: 0
  };
  (Array.isArray(blocks) ? blocks : []).forEach((block) => {
    if (!block || typeof block.text !== 'string') return;
    const lang = detectLang(block.text);
    const bucket = lang === 'en' ? summary.en : summary.zh;
    bucket.count += 1;
    bucket.chars += block.text.replace(/\s+/g, '').length;
    summary.total += 1;
  });
  return summary;
}

/** 把统计对象裁剪成便于持久化的最小结构，避免把任意字段写进存储。 */
export function compactSummary(summary) {
  const source = summary && typeof summary === 'object' ? summary : {};
  const zh = source.zh && typeof source.zh === 'object' ? source.zh : {};
  const en = source.en && typeof source.en === 'object' ? source.en : {};
  return {
    zh: { count: Math.max(0, Number(zh.count) || 0), chars: Math.max(0, Number(zh.chars) || 0) },
    en: { count: Math.max(0, Number(en.count) || 0), chars: Math.max(0, Number(en.chars) || 0) }
  };
}

function activeLanguages(summary) {
  const list = [];
  if (summary && summary.zh && summary.zh.count > 0) list.push('zh');
  if (summary && summary.en && summary.en.count > 0) list.push('en');
  return list;
}

/**
 * 默认的同语言段筛选（无站点记忆时）：单一语言返回 null，混排时优先主语言。
 * preferredLang 来自 material.lang（整篇按 detectLang 判定的主语言）。
 */
export function defaultSiteLangFilter(summary, preferredLang = '') {
  const langs = activeLanguages(summary);
  if (langs.length <= 1) return null;
  if (langs.includes(preferredLang)) return preferredLang;
  const zhCount = summary && summary.zh ? summary.zh.count : 0;
  const enCount = summary && summary.en ? summary.en.count : 0;
  return zhCount >= enCount ? 'zh' : 'en';
}

/**
 * 解析「本次素材应使用的同语言段筛选」。
 * - 页面只有一种语言 → 不需要筛选（filter: null）；
 * - 站点画像版本匹配且记住了上次所选语言段、且本页仍存在该语言段 → 复用记忆（remembered: true）；
 * - 否则退回默认推断（remembered: false）。
 */
export function resolveSiteFilter(summary, profile, { preferredLang = '' } = {}) {
  const fallback = defaultSiteLangFilter(summary, preferredLang);
  if (!fallback) return { filter: null, remembered: false };
  const remembered = profile && profile.version === RECOGNITION_VERSION
    && (profile.filter === 'zh' || profile.filter === 'en')
    && summary && summary[profile.filter] && summary[profile.filter].count > 0
    ? profile.filter
    : null;
  if (remembered) return { filter: remembered, remembered: true };
  return { filter: fallback, remembered: false };
}

/** 按更新时间保留最近的 max 个站点画像。 */
export function pruneProfiles(profiles, max = MAX_SITE_PROFILES) {
  const entries = Object.entries(profiles && typeof profiles === 'object' ? profiles : {})
    .filter(([, profile]) => profile && typeof profile === 'object')
    .sort((a, b) => (Number(b[1].updatedAt) || 0) - (Number(a[1].updatedAt) || 0))
    .slice(0, Math.max(0, max));
  return Object.fromEntries(entries);
}

/** 构造一个站点画像对象。 */
export function buildSiteProfile({ host, name = '', lang = '', summary, filter = null, now = Date.now() } = {}) {
  const hostKey = normalizeHost(host);
  if (!hostKey) return null;
  const compact = compactSummary(summary);
  const mainLang = lang === 'zh' || lang === 'en'
    ? lang
    : (compact.zh.count || compact.en.count ? defaultSiteLangFilter(compact) || (compact.zh.count > 0 ? 'zh' : 'en') : '');
  return {
    host: hostKey,
    name: String(name || '').slice(0, 80),
    lang: mainLang,
    summary: compact,
    filter: filter === 'zh' || filter === 'en' ? filter : null,
    version: RECOGNITION_VERSION,
    updatedAt: Number(now) || Date.now()
  };
}

/**
 * 新建或更新站点画像。
 * 新的一次识别若没有筛选（单一语言页），保留之前记住的筛选，便于混合语言页继续沿用。
 */
export function upsertSiteProfile(profiles, patch = {}) {
  const hostKey = normalizeHost(patch.host);
  if (!hostKey) return profiles && typeof profiles === 'object' ? { ...profiles } : {};
  const existing = profiles && profiles[hostKey] && typeof profiles[hostKey] === 'object' ? profiles[hostKey] : null;
  const built = buildSiteProfile({
    host: hostKey,
    name: patch.name || (existing && existing.name) || '',
    lang: patch.lang || (existing && existing.lang) || '',
    summary: patch.summary || (existing && existing.summary) || {},
    filter: patch.filter === 'zh' || patch.filter === 'en'
      ? patch.filter
      : (existing && (existing.filter === 'zh' || existing.filter === 'en') ? existing.filter : null),
    now: patch.now || Date.now()
  });
  if (!built) return { ...profiles };
  return pruneProfiles({ ...(profiles || {}), [hostKey]: built });
}

/** 按未保存时间与总字数裁剪朗读稿缓存。 */
export function pruneMaterials(materials, max = MAX_SITE_MATERIALS, maxTotalChars = MAX_MATERIAL_TOTAL_CHARS) {
  const entries = Object.entries(materials && typeof materials === 'object' ? materials : {})
    .filter(([, entry]) => entry && typeof entry === 'object' && Array.isArray(entry.blocks))
    .sort((a, b) => (Number(b[1].savedAt) || 0) - (Number(a[1].savedAt) || 0));
  const out = {};
  let kept = 0;
  let chars = 0;
  for (const [key, entry] of entries) {
    if (kept >= max) break;
    const entryChars = Number(entry.chars) || countMaterialChars(entry.blocks);
    if (kept > 0 && chars + entryChars > maxTotalChars) continue;
    out[key] = entry;
    kept += 1;
    chars += entryChars;
  }
  return out;
}

export function countMaterialChars(blocks) {
  return (Array.isArray(blocks) ? blocks : []).reduce((sum, block) => (
    sum + String((block && block.text) || '').replace(/\s+/g, '').length
  ), 0);
}

/** 构造可持久化的页面朗读稿缓存条目；无效（空段落 / 无 URL）时返回 null。 */
export function buildMaterialCacheEntry({ url, site = '', title = '', blocks, truncated = false, now = Date.now() } = {}) {
  const key = materialUrlKey(url);
  if (!key) return null;
  const cleanBlocks = (Array.isArray(blocks) ? blocks : [])
    .filter((block) => block && typeof block.text === 'string' && block.text.trim())
    .map((block) => ({ type: String(block.type || 'p'), text: String(block.text) }));
  if (!cleanBlocks.length) return null;
  return {
    url: key,
    host: normalizeHost(key) || normalizeHost(site),
    site: String(site || '').slice(0, 80),
    title: String(title || '').slice(0, 140),
    blocks: cleanBlocks,
    truncated: Boolean(truncated),
    chars: countMaterialChars(cleanBlocks),
    savedAt: Number(now) || Date.now(),
    version: MATERIAL_CACHE_VERSION
  };
}

/** 朗读稿缓存是否仍可复用：版本一致、未过期、仍有内容。 */
export function isMaterialReusable(entry, { now = Date.now(), version = MATERIAL_CACHE_VERSION, ttlMs = MATERIAL_TTL_MS } = {}) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.version !== version) return false;
  if (!Array.isArray(entry.blocks) || !entry.blocks.length) return false;
  const savedAt = Number(entry.savedAt) || 0;
  if (!savedAt || now - savedAt >= ttlMs) return false;
  return true;
}

/** 清理纯函数：按 key 删除站点画像与朗读稿，返回新的两份数据与删除计数。 */
export function applySiteCacheDeletion(profiles, materials, keys = []) {
  const nextProfiles = { ...(profiles && typeof profiles === 'object' ? profiles : {}) };
  const nextMaterials = { ...(materials && typeof materials === 'object' ? materials : {}) };
  let removedProfiles = 0;
  let removedMaterials = 0;
  (Array.isArray(keys) ? keys : [keys]).forEach((rawKey) => {
    const key = String(rawKey || '');
    if (key.startsWith('site:')) {
      const host = normalizeHost(key.slice(5));
      if (!host) return;
      if (nextProfiles[host]) {
        delete nextProfiles[host];
        removedProfiles += 1;
      }
      Object.entries(nextMaterials).forEach(([urlKey, entry]) => {
        const entryHost = normalizeHost((entry && entry.host) || (entry && entry.url) || urlKey);
        if (entryHost === host) {
          delete nextMaterials[urlKey];
          removedMaterials += 1;
        }
      });
      return;
    }
    if (key.startsWith('page:')) {
      const urlKey = materialUrlKey(key.slice(5));
      if (urlKey && nextMaterials[urlKey]) {
        delete nextMaterials[urlKey];
        removedMaterials += 1;
      }
    }
  });
  return { profiles: nextProfiles, materials: nextMaterials, removedProfiles, removedMaterials };
}

/**
 * 列出站点识别缓存条目（供缓存管理 UI 展示）。
 * kind = 'profile'（站点语言画像）或 'material'（页面朗读稿），key 带前缀以便按条删除。
 */
export function listSiteCacheEntries(profiles, materials, { now = Date.now(), ttlMs = MATERIAL_TTL_MS } = {}) {
  const entries = [];
  Object.values(profiles && typeof profiles === 'object' ? profiles : {}).forEach((profile) => {
    if (!profile || !profile.host) return;
    const summary = compactSummary(profile.summary);
    entries.push({
      kind: 'profile',
      key: `site:${profile.host}`,
      host: profile.host,
      name: profile.name || '',
      lang: profile.lang === 'en' ? 'en' : (profile.lang === 'zh' ? 'zh' : ''),
      filter: profile.filter === 'zh' || profile.filter === 'en' ? profile.filter : null,
      summary,
      updatedAt: Number(profile.updatedAt) || 0
    });
  });
  Object.entries(materials && typeof materials === 'object' ? materials : {}).forEach(([urlKey, entry]) => {
    if (!isMaterialReusable(entry, { now, version: MATERIAL_CACHE_VERSION, ttlMs })) return;
    const url = entry.url || urlKey;
    entries.push({
      kind: 'material',
      key: `page:${url}`,
      url,
      host: normalizeHost(entry.host || url),
      site: entry.site || '',
      title: entry.title || '',
      blockCount: entry.blocks.length,
      chars: Number(entry.chars) || countMaterialChars(entry.blocks),
      truncated: Boolean(entry.truncated),
      savedAt: Number(entry.savedAt) || 0
    });
  });
  return entries.sort((a, b) => {
    const left = a.kind === 'profile' ? a.updatedAt : a.savedAt;
    const right = b.kind === 'profile' ? b.updatedAt : b.savedAt;
    return (right || 0) - (left || 0);
  });
}

export function siteLangLabel(lang) {
  return lang === 'en' ? 'English' : (lang === 'zh' ? '中文' : '未知');
}

export function segmentLabel(lang) {
  if (lang === 'zh') return '中文段';
  if (lang === 'en') return 'English 段';
  return '自动';
}

// ---------------------------------------------------------------------------
// chrome.storage.local 存取封装
// ---------------------------------------------------------------------------

function storageArea() {
  try {
    return globalThis.chrome && chrome.storage && chrome.storage.local ? chrome.storage.local : null;
  } catch (error) {
    return null;
  }
}

export function normalizeSiteProfiles(raw) {
  const source = raw && typeof raw === 'object' && raw.sites && typeof raw.sites === 'object' ? raw.sites : {};
  const out = {};
  Object.entries(source).forEach(([host, profile]) => {
    if (!profile || typeof profile !== 'object') return;
    const normalizedHost = normalizeHost(profile.host || host);
    if (!normalizedHost) return;
    if (profile.version !== RECOGNITION_VERSION) return;
    out[normalizedHost] = {
      host: normalizedHost,
      name: String(profile.name || '').slice(0, 80),
      lang: profile.lang === 'en' ? 'en' : (profile.lang === 'zh' ? 'zh' : ''),
      summary: compactSummary(profile.summary),
      filter: profile.filter === 'zh' || profile.filter === 'en' ? profile.filter : null,
      version: RECOGNITION_VERSION,
      updatedAt: Number(profile.updatedAt) || 0
    };
  });
  return pruneProfiles(out);
}

export function normalizeSiteMaterials(raw, { now = Date.now(), ttlMs = MATERIAL_TTL_MS } = {}) {
  const source = raw && typeof raw === 'object' && raw.pages && typeof raw.pages === 'object' ? raw.pages : {};
  const out = {};
  Object.entries(source).forEach(([urlKey, entry]) => {
    if (!entry || typeof entry !== 'object') return;
    if (entry.version !== MATERIAL_CACHE_VERSION) return;
    if (!Array.isArray(entry.blocks) || !entry.blocks.length) return;
    const url = materialUrlKey(entry.url || urlKey);
    if (!url) return;
    const savedAt = Number(entry.savedAt) || 0;
    // 过期条目直接丢弃：既不参与复用，也不再占据存储配额。
    if (!savedAt || now - savedAt >= ttlMs) return;
    out[url] = {
      url,
      host: normalizeHost(entry.host || url),
      site: String(entry.site || '').slice(0, 80),
      title: String(entry.title || '').slice(0, 140),
      blocks: entry.blocks
        .filter((block) => block && typeof block.text === 'string' && block.text.trim())
        .map((block) => ({ type: String(block.type || 'p'), text: String(block.text) })),
      truncated: Boolean(entry.truncated),
      chars: Number(entry.chars) || countMaterialChars(entry.blocks),
      savedAt,
      version: MATERIAL_CACHE_VERSION
    };
  });
  return pruneMaterials(out);
}

export async function loadSiteProfiles() {
  const area = storageArea();
  if (!area) return {};
  try {
    const stored = await area.get(SITE_PROFILES_KEY);
    return normalizeSiteProfiles(stored && stored[SITE_PROFILES_KEY]);
  } catch (error) {
    return {};
  }
}

export async function saveSiteProfiles(sites) {
  const normalized = normalizeSiteProfiles({ sites });
  const area = storageArea();
  if (area) {
    try {
      await area.set({ [SITE_PROFILES_KEY]: { version: RECOGNITION_VERSION, sites: normalized } });
    } catch (error) {
      // 存储失败不影响朗读；下次再写入
    }
  }
  return normalized;
}

export async function loadSiteMaterials() {
  const area = storageArea();
  if (!area) return {};
  try {
    const stored = await area.get(SITE_MATERIALS_KEY);
    return normalizeSiteMaterials(stored && stored[SITE_MATERIALS_KEY]);
  } catch (error) {
    return {};
  }
}

export async function saveSiteMaterials(pages) {
  const normalized = normalizeSiteMaterials({ pages });
  const area = storageArea();
  if (area) {
    try {
      await area.set({ [SITE_MATERIALS_KEY]: { version: MATERIAL_CACHE_VERSION, pages: normalized } });
    } catch (error) {
      // 同上
    }
  }
  return normalized;
}

export async function getSiteMaterial(url) {
  const key = materialUrlKey(url);
  if (!key) return null;
  const pages = await loadSiteMaterials();
  return pages[key] || null;
}

export async function putSiteMaterial(entry) {
  const built = entry && entry.version === MATERIAL_CACHE_VERSION
    ? entry
    : buildMaterialCacheEntry(entry || {});
  if (!built) return null;
  const pages = await loadSiteMaterials();
  pages[built.url] = built;
  const saved = await saveSiteMaterials(pages);
  return saved[built.url] || null;
}

export async function putSiteProfile(patch) {
  const sites = await loadSiteProfiles();
  const next = upsertSiteProfile(sites, patch);
  return saveSiteProfiles(next);
}

export async function loadSiteCache() {
  const [profiles, materials] = await Promise.all([loadSiteProfiles(), loadSiteMaterials()]);
  return { profiles, materials };
}

/** 按缓存管理里的 key（site:<host> / page:<url>）删除，返回删除统计与最新数据。 */
export async function removeSiteCacheEntries(keys) {
  const [profiles, materials] = await Promise.all([loadSiteProfiles(), loadSiteMaterials()]);
  const result = applySiteCacheDeletion(profiles, materials, keys);
  if (result.removedProfiles) await saveSiteProfiles(result.profiles);
  if (result.removedMaterials) await saveSiteMaterials(result.materials);
  return {
    removedProfiles: result.removedProfiles,
    removedMaterials: result.removedMaterials,
    profiles: result.removedProfiles ? result.profiles : profiles,
    materials: result.removedMaterials ? result.materials : materials
  };
}
