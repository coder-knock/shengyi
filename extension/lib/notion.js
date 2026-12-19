// 声译 · Notion 集成 API 层
// 仅依赖全局 fetch / FormData / Blob，可直接在 Chrome 扩展页面与 Node 测试中使用。
// 文档：https://developers.notion.com/reference/intro（Notion-Version: 2022-06-28）

export const NOTION_API_BASE = 'https://api.notion.com/v1';
export const NOTION_VERSION = '2022-06-28';
export const NOTION_AUDIO_LIMIT = 8;

export class NotionError extends Error {
  constructor(message, code = 'NOTION_ERROR', status = 0) {
    super(message);
    this.name = 'NotionError';
    this.code = code;
    this.status = status;
  }
}

function isAbort(error) {
  return Boolean(error) && (error.name === 'AbortError' || error.name === 'TimeoutError');
}

function throwIfAborted(signal) {
  if (signal && signal.aborted) {
    try {
      throw new DOMException('操作已取消', 'AbortError');
    } catch (error) {
      if (error && error.name === 'AbortError') throw error;
      const fallback = new Error('操作已取消');
      fallback.name = 'AbortError';
      throw fallback;
    }
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 从 Notion 链接或原始 ID 中提取 32 位十六进制 ID。
 * 支持：带标题 slug 的页面链接、带 ?v= 视图参数的数据库链接、带连字符的 UUID。
 */
export function normalizeNotionId(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return '';
  const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  const HEX_RE = /[0-9a-f]{32}/ig;

  if (/^https?:\/\//i.test(raw)) {
    let scope = raw;
    try {
      const url = new URL(raw);
      scope = decodeURIComponent(url.pathname || '');
    } catch (error) {
      return '';
    }
    const inPath = scope.match(UUID_RE) || scope.match(HEX_RE);
    if (inPath) return inPath[0].replace(/-/g, '').toLowerCase();
    const anywhere = raw.match(UUID_RE) || raw.match(HEX_RE);
    return anywhere ? anywhere[0].replace(/-/g, '').toLowerCase() : '';
  }

  const compact = raw.replace(/-/g, '');
  if (/^[0-9a-f]{32}$/i.test(compact)) return compact.toLowerCase();
  const found = raw.match(UUID_RE) || raw.match(HEX_RE);
  return found ? found[0].replace(/-/g, '').toLowerCase() : '';
}

/** 把长文本切成符合 Notion 限制的 rich_text 数组（每个对象 ≤ chunkSize 字符）。 */
export function toRichText(text, chunkSize = 1800, limit = 100) {
  const chars = Array.from(String(text ?? ''));
  const result = [];
  const size = Math.max(1, Math.min(2000, chunkSize));
  for (let i = 0; i < chars.length && result.length < limit; i += size) {
    const content = chars.slice(i, i + size).join('');
    if (content) result.push({ type: 'text', text: { content } });
  }
  return result;
}

export function richTextPlain(richText) {
  if (!Array.isArray(richText)) return '';
  return richText.map((item) => (item && item.text && item.text.content) || (item && item.plain_text) || '').join('');
}

export function clipTitle(text, max = 1900) {
  const chars = Array.from(String(text ?? '').trim());
  if (chars.length <= max) return chars.join('');
  return chars.slice(0, max - 1).join('') + '…';
}

function isHttpUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch (error) {
    return false;
  }
}

export function explainNotionError(status, code, detail) {
  const extra = detail ? `（${String(detail).replace(/\s+/g, ' ').slice(0, 160)}）` : '';
  if (status === 401) return new NotionError('Notion Token 无效或已过期，请到「设置 → Notion」重新填写。', 'NOTION_AUTH', status);
  if (status === 403) {
    return new NotionError('Notion 集成没有权限访问这个目标：请在 Notion 目标页面右上角「…」→「连接」里添加你的集成。', 'NOTION_FORBIDDEN', status);
  }
  if (status === 404) {
    return new NotionError('Notion 中找不到这个数据库或页面：请确认链接 / ID 正确，并且已把目标页面「连接」给你的集成。', 'NOTION_NOT_FOUND', status);
  }
  if (status === 429) return new NotionError('Notion 请求过于频繁（429），请稍后再试。', 'NOTION_RATE_LIMIT', status);
  if (status === 409) return new NotionError('Notion 返回了冲突，请稍后重试。', 'NOTION_CONFLICT', status);
  if (status >= 500) return new NotionError('Notion 服务暂时不可用，请稍后重试。', 'NOTION_SERVER', status);
  if (status === 400) {
    const hint = code === 'validation_error' ? '请检查目标类型（数据库 / 页面）是否选对，以及集成是否有写入权限' : '请检查输入后重试';
    return new NotionError(`Notion 拒绝了请求：${hint}${extra}`, code || 'NOTION_BAD_REQUEST', status);
  }
  return new NotionError(`Notion 请求失败（${status}）${extra}`, code || 'NOTION_ERROR', status);
}

/** 统一请求入口：JSON 或 multipart/form-data，自动附带鉴权与版本头。 */
export async function notionRequest({ token, baseUrl = NOTION_API_BASE }, path, { method = 'GET', body, formData = null, signal = null } = {}) {
  const cleanToken = String(token || '').trim();
  if (!cleanToken) throw new NotionError('请先在设置 → Notion 填写 Integration Token。', 'NOTION_CONFIG');
  const base = String(baseUrl || NOTION_API_BASE).replace(/\/+$/, '');
  const headers = {
    Authorization: `Bearer ${cleanToken}`,
    'Notion-Version': NOTION_VERSION,
    Accept: 'application/json'
  };
  let payload;
  if (formData) {
    payload = formData;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(`${base}${path}`, { method, headers, body: payload, signal, cache: 'no-store' });
  } catch (error) {
    if (isAbort(error) || (signal && signal.aborted)) throw error;
    throw new NotionError('无法连接 Notion API，请检查网络后重试。', 'NOTION_NETWORK');
  }

  const rawText = await response.text().catch(() => '');
  let data = null;
  try {
    data = rawText ? JSON.parse(rawText) : null;
  } catch (error) {
    data = null;
  }
  if (!response.ok) {
    const code = data && data.code ? String(data.code) : '';
    const detail = data && data.message ? data.message : rawText.slice(0, 200);
    throw explainNotionError(response.status, code, detail);
  }
  return data;
}

export function detectDatabaseSchema(properties) {
  const schema = { titleProp: '', urlProp: '', dateProp: '', sourceProp: '' };
  Object.entries(properties || {}).forEach(([name, prop]) => {
    const type = prop && prop.type;
    if (type === 'title' && !schema.titleProp) schema.titleProp = name;
    else if (type === 'url' && !schema.urlProp) schema.urlProp = name;
    else if (type === 'date' && !schema.dateProp) schema.dateProp = name;
    else if (type === 'rich_text' && /^(出处|来源|source)$/i.test(name) && !schema.sourceProp) schema.sourceProp = name;
  });
  return schema;
}

function pageTitle(page) {
  const props = (page && page.properties) || {};
  const title = Object.values(props).find((prop) => prop && prop.type === 'title');
  return title ? richTextPlain(title.title) : '';
}

/** 测试 Notion 连接：校验 Token、目标类型、访问权限，并识别数据库属性。 */
export async function notionCheckConnection(config, { signal = null, baseUrl = NOTION_API_BASE } = {}) {
  const token = String((config && config.token) || '').trim();
  const targetId = normalizeNotionId(config && config.targetId);
  const targetType = config && config.targetType === 'page' ? 'page' : 'database';
  if (!token) throw new NotionError('请先填写 Notion Integration Token。', 'NOTION_CONFIG');
  if (!targetId) throw new NotionError('请粘贴目标数据库或页面的 Notion 链接，或 32 位 ID。', 'NOTION_CONFIG');

  const me = await notionRequest({ token, baseUrl }, '/users/me', { signal });
  const workspace = (me && me.bot && me.bot.workspace_name) || (me && me.name) || 'Notion 工作区';

  if (targetType === 'database') {
    const database = await notionRequest({ token, baseUrl }, `/databases/${targetId}`, { signal });
    const schema = detectDatabaseSchema(database && database.properties);
    if (!schema.titleProp) {
      throw new NotionError('已连上数据库，但其中没有标题（title）属性，无法写入摘抄。请换一个数据库，或用父页面新建。', 'NOTION_SCHEMA');
    }
    return {
      ok: true,
      token,
      targetType,
      targetId,
      workspace,
      targetTitle: richTextPlain(database && database.title) || '未命名数据库',
      schema,
      url: (database && database.url) || `https://www.notion.so/${targetId}`
    };
  }

  const page = await notionRequest({ token, baseUrl }, `/pages/${targetId}`, { signal });
  return {
    ok: true,
    token,
    targetType,
    targetId,
    workspace,
    targetTitle: pageTitle(page) || 'Notion 页面',
    schema: null,
    url: (page && page.url) || `https://www.notion.so/${targetId}`
  };
}

/** 在父页面下新建「声译摘抄」数据库（摘抄 / 链接 / 日期 / 出处）。 */
export async function notionCreateExcerptDatabase(config, parentPageInput = '', { signal = null, baseUrl = NOTION_API_BASE } = {}) {
  const token = String((config && config.token) || '').trim();
  if (!token) throw new NotionError('请先填写 Notion Integration Token。', 'NOTION_CONFIG');
  const parentPageId = normalizeNotionId(parentPageInput || (config && config.targetId));
  if (!parentPageId) {
    throw new NotionError('请粘贴一个 Notion 父页面链接或 32 位页面 ID，再点新建数据库。', 'NOTION_CONFIG');
  }
  const database = await notionRequest({ token, baseUrl }, '/databases', {
    method: 'POST',
    signal,
    body: {
      parent: { type: 'page_id', page_id: parentPageId },
      title: toRichText('声译摘抄', 100),
      properties: {
        '摘抄': { title: {} },
        '链接': { url: {} },
        '日期': { date: {} },
        '出处': { rich_text: {} }
      }
    }
  });
  const id = String((database && database.id) || '').replace(/-/g, '').toLowerCase();
  return {
    id,
    url: (database && database.url) || `https://www.notion.so/${id}`,
    title: '声译摘抄'
  };
}

/** 上传单个音频文件到 Notion File Upload API，返回可用于 audio 块的 upload id。 */
export async function notionUploadAudio(token, blob, filename, { signal = null, baseUrl = NOTION_API_BASE } = {}) {
  throwIfAborted(signal);
  const created = await notionRequest({ token, baseUrl }, '/file_uploads', {
    method: 'POST',
    signal,
    body: { mode: 'single_part', filename, content_type: blob.type || 'audio/mpeg' }
  });
  const uploadId = created && created.id;
  if (!uploadId) throw new NotionError('Notion 没有返回文件上传 ID，请稍后重试。', 'NOTION_UPLOAD');

  throwIfAborted(signal);
  const form = new FormData();
  form.append('file', blob, filename);
  let sent = null;
  try {
    sent = await notionRequest({ token, baseUrl }, `/file_uploads/${uploadId}/send`, {
      method: 'POST',
      signal,
      formData: form
    });
  } catch (error) {
    if (isAbort(error) || (signal && signal.aborted)) throw error;
    throw new NotionError(`语音上传到 Notion 失败：${(error && error.message) || '请稍后重试'}`, (error && error.code) || 'NOTION_UPLOAD', (error && error.status) || 0);
  }

  let status = sent && sent.status;
  if (status !== 'uploaded') {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await delay(320);
      throwIfAborted(signal);
      const info = await notionRequest({ token, baseUrl }, `/file_uploads/${uploadId}`, { signal });
      status = info && info.status;
      if (status === 'uploaded') break;
      if (status === 'failed' || status === 'expired') break;
    }
  }
  if (status !== 'uploaded') {
    throw new NotionError('语音已发送，但 Notion 尚未确认上传完成，请稍后重试。', 'NOTION_UPLOAD');
  }
  return uploadId;
}

export function buildAudioBlock(uploadId, caption = '') {
  const audio = { type: 'file_upload', file_upload: { id: uploadId } };
  if (caption) audio.caption = toRichText(caption, 300);
  return { object: 'block', type: 'audio', audio };
}

/** 构造摘抄的 Notion blocks：引用正文、备注、语音块、出处书签 / 文本。 */
export function buildExcerptBlocks({ text, note = '', source = {}, audioBlocks = [], divider = false } = {}) {
  const blocks = [];
  const excerpt = String(text || '').trim();
  blocks.push({ object: 'block', type: 'quote', quote: { rich_text: toRichText(excerpt, 1800) } });

  const cleanNote = String(note || '').trim();
  if (cleanNote) {
    const rich = [{ type: 'text', text: { content: '备注：' }, annotations: { bold: true } }, ...toRichText(cleanNote, 1800)];
    blocks.push({ object: 'block', type: 'paragraph', paragraph: { rich_text: rich } });
  }

  audioBlocks.forEach((block) => {
    if (block) blocks.push(block);
  });

  const sourceUrl = String(source.url || '').trim();
  const sourceLine = [String(source.title || '').trim(), String(source.site || '').trim()].filter(Boolean).join(' · ');
  if (isHttpUrl(sourceUrl)) {
    blocks.push({ object: 'block', type: 'bookmark', bookmark: { url: sourceUrl } });
    if (sourceLine) blocks.push({ object: 'block', type: 'paragraph', paragraph: { rich_text: toRichText(`出处：${sourceLine}`, 1800) } });
  } else if (sourceLine) {
    blocks.push({ object: 'block', type: 'paragraph', paragraph: { rich_text: toRichText(`出处：${sourceLine}`, 1800) } });
  }

  if (divider) blocks.push({ object: 'block', type: 'divider', divider: {} });
  return blocks;
}

/**
 * 保存一条摘抄：
 *   - 数据库模式：POST /pages，在数据库里创建一页（标题、URL、日期、出处属性 + 正文 / 语音子块）；
 *   - 页面模式：PATCH /blocks/{page_id}/children，把摘抄、备注、语音、出处追加到页面末尾。
 * audioFiles 每项：{ blob, filename, caption }
 */
export async function notionSaveExcerpt({
  config,
  text,
  note = '',
  source = {},
  audioFiles = [],
  signal = null,
  onProgress = null,
  baseUrl = NOTION_API_BASE
}) {
  const token = String((config && config.token) || '').trim();
  const targetType = config && config.targetType === 'page' ? 'page' : 'database';
  const targetId = normalizeNotionId(config && config.targetId);
  const excerpt = String(text || '').trim();
  if (!token) throw new NotionError('还没有连接 Notion：请先在「设置 → Notion」填写 Integration Token。', 'NOTION_CONFIG');
  if (!targetId) throw new NotionError('还没有设置 Notion 目标：请先在「设置 → Notion」填写数据库或页面链接。', 'NOTION_CONFIG');
  if (!excerpt) throw new NotionError('摘抄内容不能为空。', 'NOTION_EMPTY');

  const files = (Array.isArray(audioFiles) ? audioFiles : []).slice(0, NOTION_AUDIO_LIMIT);
  const total = files.length;
  const audioBlocks = [];
  for (let i = 0; i < files.length; i += 1) {
    throwIfAborted(signal);
    if (typeof onProgress === 'function') onProgress({ phase: 'upload', done: i, total });
    const uploadId = await notionUploadAudio(token, files[i].blob, files[i].filename, { signal, baseUrl });
    audioBlocks.push(buildAudioBlock(uploadId, files[i].caption || '声译朗读'));
  }
  if (typeof onProgress === 'function') onProgress({ phase: 'upload', done: total, total });
  throwIfAborted(signal);
  if (typeof onProgress === 'function') onProgress({ phase: 'save', done: total, total });

  if (targetType === 'database') {
    const database = await notionRequest({ token, baseUrl }, `/databases/${targetId}`, { signal });
    const schema = detectDatabaseSchema(database && database.properties);
    if (!schema.titleProp) {
      throw new NotionError('目标数据库里没有标题（title）属性，无法写入摘抄。请在 Notion 设置里新建或更换数据库。', 'NOTION_SCHEMA');
    }
    const children = buildExcerptBlocks({ text: excerpt, note, source, audioBlocks, divider: false });
    const properties = {
      [schema.titleProp]: { title: toRichText(clipTitle(excerpt, 1900), 1900) }
    };
    if (schema.urlProp && isHttpUrl(source.url)) {
      properties[schema.urlProp] = { url: String(source.url).trim() };
    }
    if (schema.dateProp) {
      properties[schema.dateProp] = { date: { start: new Date().toISOString() } };
    }
    const sourceLine = [String(source.title || '').trim(), String(source.site || '').trim()].filter(Boolean).join(' · ');
    if (schema.sourceProp && sourceLine) {
      properties[schema.sourceProp] = { rich_text: toRichText(sourceLine, 1800) };
    }
    const page = await notionRequest({ token, baseUrl }, '/pages', {
      method: 'POST',
      signal,
      body: { parent: { database_id: targetId }, properties, children }
    });
    const pageId = String((page && page.id) || '').replace(/-/g, '').toLowerCase();
    return {
      ok: true,
      targetType: 'database',
      id: pageId,
      url: (page && page.url) || `https://www.notion.so/${pageId}`,
      audioCount: files.length
    };
  }

  const children = buildExcerptBlocks({ text: excerpt, note, source, audioBlocks, divider: true });
  await notionRequest({ token, baseUrl }, `/blocks/${targetId}/children`, {
    method: 'PATCH',
    signal,
    body: { children }
  });
  return {
    ok: true,
    targetType: 'page',
    id: targetId,
    url: `https://www.notion.so/${targetId}`,
    audioCount: files.length
  };
}

// ---------------------------------------------------------------------------
// 英语学习：词卡数据库、历史词查询与词卡保存
// ---------------------------------------------------------------------------
export const VOCAB_LEVEL_OPTIONS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];

/** 在父页面下新建「声译词卡」数据库（单词 / 短语、释义、例句、AI 解析、间隔复习字段）。 */
export async function notionCreateVocabDatabase(config, parentPageInput = '', { signal = null, baseUrl = NOTION_API_BASE } = {}) {
  const token = String((config && config.token) || '').trim();
  if (!token) throw new NotionError('请先填写 Notion Integration Token。', 'NOTION_CONFIG');
  const parentPageId = normalizeNotionId(parentPageInput || (config && config.vocabParentId) || (config && config.targetId));
  if (!parentPageId) {
    throw new NotionError('请先在设置里粘贴一个已连接集成的 Notion 父页面链接或 32 位页面 ID，再新建词卡库。', 'NOTION_CONFIG');
  }
  const database = await notionRequest({ token, baseUrl }, '/databases', {
    method: 'POST',
    signal,
    body: {
      parent: { type: 'page_id', page_id: parentPageId },
      title: toRichText('声译词卡', 100),
      properties: {
        '词卡': { title: {} },
        '类型': { select: { options: [
          { name: '短语', color: 'blue' },
          { name: '单词', color: 'green' }
        ] } },
        '释义': { rich_text: {} },
        '音标': { rich_text: {} },
        '词性': { rich_text: {} },
        '例句': { rich_text: {} },
        'AI 解析': { rich_text: {} },
        '级别': { select: { options: VOCAB_LEVEL_OPTIONS.map((name) => ({ name })) } },
        '状态': { select: { options: [
          { name: '新词', color: 'red' },
          { name: '学习中', color: 'yellow' },
          { name: '已掌握', color: 'green' }
        ] } },
        '来源': { rich_text: {} },
        '来源链接': { url: {} },
        '首次遇到': { date: {} },
        '最近出现': { date: {} },
        '出现次数': { number: { format: 'number' } },
        '复习检查': { checkbox: {} }
      }
    }
  });
  const id = String((database && database.id) || '').replace(/-/g, '').toLowerCase();
  return {
    id,
    url: (database && database.url) || `https://www.notion.so/${id}`,
    title: '声译词卡'
  };
}

function pagePlainTitle(page) {
  const props = (page && page.properties) || {};
  const title = Object.values(props).find((prop) => prop && prop.type === 'title');
  return title ? richTextPlain(title.title) : '';
}

/** 读取词卡库中已经存在的词条（用于把 Notion 里的历史词并入本地学习记录，最多 300 条）。 */
export async function notionFetchVocabWords(config, { signal = null, baseUrl = NOTION_API_BASE, maxPages = 3 } = {}) {
  const token = String((config && config.token) || '').trim();
  const targetId = normalizeNotionId(config && config.vocabTargetId);
  if (!token || !targetId) return { ok: false, words: [], reason: 'NOT_CONFIGURED' };
  const words = [];
  let cursor = null;
  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    throwIfAborted(signal);
    const body = { page_size: 100 };
    if (cursor) body.start_cursor = cursor;
    const data = await notionRequest({ token, baseUrl }, `/databases/${targetId}/query`, { method: 'POST', body, signal });
    const results = Array.isArray(data && data.results) ? data.results : [];
    results.forEach((page) => {
      const title = pagePlainTitle(page).trim();
      if (title) words.push(title);
    });
    if (!data || !data.has_more || !data.next_cursor) break;
    cursor = data.next_cursor;
  }
  return { ok: true, words: Array.from(new Set(words)), targetId };
}

/** 纯函数：构建一张词卡的 Notion 子块（例句、AI 解析、来源、间隔复习清单）。 */
export function buildVocabCardBlocks(card, source = {}) {
  const item = card && typeof card === 'object' ? card : {};
  const text = clipTitle(String(item.text || '').trim(), 1800);
  const example = clipTitle(String(item.example || '').trim(), 1800);
  const noteParts = [];
  if (item.note) noteParts.push(String(item.note).trim());
  if (item.reason) noteParts.push(`筛选理由：${String(item.reason).trim()}`);
  if (item.collocations) noteParts.push(`常见搭配：${String(item.collocations).trim()}`);
  const note = clipTitle(noteParts.filter(Boolean).join('\n'), 1800);
  const blocks = [];
  if (example) {
    blocks.push({
      object: 'block', type: 'quote',
      quote: { rich_text: toRichText(example, 1800) }
    });
  }
  if (note) {
    blocks.push({
      object: 'block', type: 'paragraph',
      paragraph: { rich_text: toRichText(note, 1800) }
    });
  }
  const sourceName = clipTitle([String(source.title || '').trim(), String(source.site || '').trim()].filter(Boolean).join(' · '), 300);
  if (sourceName || isHttpUrl(source.url)) {
    const sourceRich = [];
    if (sourceName) sourceRich.push({ type: 'text', text: { content: `来源：${sourceName.slice(0, 1200)}` } });
    if (isHttpUrl(source.url)) {
      sourceRich.push({
        type: 'text',
        text: {
          content: sourceName ? ' · 原文链接 ↗' : '原文链接 ↗',
          link: { url: String(source.url).trim() }
        }
      });
    }
    blocks.push({
      object: 'block', type: 'bulleted_list_item',
      bulleted_list_item: { rich_text: sourceRich.slice(0, 100) }
    });
  }
  const reviewSteps = [
    '今天：遮住释义，用例句口头复述一遍',
    '1–3 天后：只看词卡正面，说出释义与搭配',
    '7 天后：把这个词写进自己的 3 个新句子'
  ];
  blocks.push({
    object: 'block', type: 'heading_3',
    heading_3: { rich_text: toRichText(`间隔复习 · ${text.slice(0, 40)}`, 200) }
  });
  reviewSteps.forEach((step) => {
    blocks.push({
      object: 'block', type: 'to_do',
      to_do: { rich_text: toRichText(step, 400), checked: false }
    });
  });
  return blocks;
}

/**
 * 把 AI 分析出的短语 / 单词写进「声译词卡」数据库。
 * cards 每项：{ text, kind: 'phrase'|'word', meaning, phonetic, partOfSpeech, example, note, level, status, exposures }
 */
export async function notionSaveVocabCards({
  config,
  cards,
  source = {},
  signal = null,
  onProgress = null,
  baseUrl = NOTION_API_BASE
}) {
  const token = String((config && config.token) || '').trim();
  const targetId = normalizeNotionId(config && config.vocabTargetId);
  if (!token) throw new NotionError('还不满足保存条件：请先在设置 → Notion 填写 Integration Token。', 'NOTION_CONFIG');
  if (!targetId) throw new NotionError('还没有词卡数据库：请到设置 → Notion 填写词卡数据库链接，或用父页面新建「声译词卡」。', 'NOTION_CONFIG');
  const list = Array.isArray(cards) ? cards.filter((card) => card && String(card.text || '').trim()) : [];
  if (!list.length) throw new NotionError('没有选中的词卡可保存。', 'NOTION_EMPTY');

  const nowIso = new Date().toISOString();
  const urls = [];
  for (let i = 0; i < list.length; i += 1) {
    throwIfAborted(signal);
    if (typeof onProgress === 'function') onProgress({ phase: 'save', done: i, total: list.length });
    const card = list[i];
    const kindLabel = card.kind === 'phrase' ? '短语' : '单词';
    const statusMap = { new: '新词', review: '学习中', known: '已掌握', learning: '学习中' };
    const statusLabel = statusMap[card.status] || '新词';
    const properties = {
      '词卡': { title: toRichText(clipTitle(card.text, 1800), 1800) },
      '类型': { select: { name: kindLabel } },
      '释义': { rich_text: toRichText(clipTitle(card.meaning || '', 1800), 1800) },
      '音标': { rich_text: toRichText(clipTitle(card.phonetic || '', 400), 400) },
      '词性': { rich_text: toRichText(clipTitle(card.partOfSpeech || '', 200), 200) },
      '例句': { rich_text: toRichText(clipTitle(card.example || '', 1800), 1800) },
      'AI 解析': { rich_text: toRichText(clipTitle(card.note || '', 1800), 1800) },
      '状态': { select: { name: statusLabel } },
      '来源': { rich_text: toRichText(clipTitle(source.title || '', 1800), 1800) },
      '首次遇到': { date: { start: card.firstSeenAt ? new Date(card.firstSeenAt).toISOString() : nowIso } },
      '最近出现': { date: { start: nowIso } },
      '出现次数': { number: Math.max(1, Number(card.exposures) || 1) },
      '复习检查': { checkbox: false }
    };
    if (card.level && VOCAB_LEVEL_OPTIONS.includes(String(card.level).toUpperCase())) {
      properties['级别'] = { select: { name: String(card.level).toUpperCase() } };
    }
    if (isHttpUrl(source.url)) properties['来源链接'] = { url: String(source.url).trim() };
    const children = buildVocabCardBlocks(card, source);
    const page = await notionRequest({ token, baseUrl }, '/pages', {
      method: 'POST',
      signal,
      body: { parent: { database_id: targetId }, properties, children }
    });
    const pageId = String((page && page.id) || '').replace(/-/g, '').toLowerCase();
    urls.push((page && page.url) || `https://www.notion.so/${pageId}`);
  }
  if (typeof onProgress === 'function') onProgress({ phase: 'save', done: list.length, total: list.length });
  return {
    ok: true,
    count: list.length,
    urls,
    targetId,
    databaseUrl: `https://www.notion.so/${targetId}`
  };
}
