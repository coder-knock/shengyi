#!/usr/bin/env node
/**
 * 声译文档中心 · 静态站点生成器
 *
 * 输入：docs/wiki/*.md（与 GitHub Wiki 同源）
 * 输出：site/docs/*.html + site/docs/assets/docs.css + site/docs/assets/docs.js
 *
 * 特点
 *  - 侧边栏导航（宽屏常驻 / 窄屏抽屉），基于 popover="manual" + role 切换
 *  - 每页自动生成「本页目录」，基于 scroll-target-group + :target-current
 *  - 纯前端站内搜索（预建索引，无后端、无第三方脚本）
 *  - 无外部字体 / CDN 依赖，离线可用
 *
 * 用法：node scripts/build-docs.mjs
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

// marked 是本机已有的依赖；用 require 解析 ESM 无法识别的 NODE_PATH
const require = createRequire(import.meta.url);
const marked = require(
  process.env.MARKED_PATH ||
    `${process.env.HOME}/.workbuddy/binaries/node/workspace/node_modules/marked/lib/marked.esm.js`
);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'docs', 'wiki');
const OUT = join(ROOT, 'site', 'docs');
const ASSETS = join(OUT, 'assets');

/** 页面 slug：英文短名，URL 更短更可读；中文标题仍保留在页面与导航中 */
const SLUGS = {
  'Home': 'home',
  '安装与语音桥': 'install',
  '基本用法': 'usage',
  '设置说明': 'settings',
  '常见问题': 'faq',
  '翻译引擎': 'translation',
  'Notion集成': 'notion',
  '英语学习工作流': 'english',
  '缓存管理': 'cache',
  '架构总览': 'architecture',
  '开发指南': 'development',
  '贡献指南': 'contributing',
};

const slugOf = (name) => SLUGS[name] || slugify(name);

/** 页面分组（与 Wiki 首页的分类一致） */
const GROUPS = [
  {
    title: '开始使用',
    pages: ['安装与语音桥', '基本用法', '设置说明', '常见问题'],
  },
  {
    title: '进阶',
    pages: ['翻译引擎', 'Notion集成', '英语学习工作流', '缓存管理'],
  },
  {
    title: '开发',
    pages: ['架构总览', '开发指南', '贡献指南'],
  },
];

/** 把 Markdown 标题转成带 id 的锚点，slug 规则与文件名保持一致 */
function slugify(text) {
  return String(text)
    .trim()
    .replace(/`/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[\s]+/g, '-')
    .replace(/[，。、；：？！,.;:?!"'“”‘’()（）]/g, '')
    .toLowerCase();
}

const headingCounts = new Map();

/** marked v16 的 renderer 方法都接收单个 token 对象 */
function renderer() {
  const r = new marked.Renderer();
  const escapeHtml = (s) =>
    String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

  r.heading = function (token) {
    const text = this.parser.parseInline(token.tokens);
    const plain = text.replace(/<[^>]+>/g, '');
    let id = slugify(plain);
    const n = headingCounts.get(id) || 0;
    headingCounts.set(id, n + 1);
    if (n > 0) id = `${id}-${n}`;
    // tabindex="-1" 让锚点跳转后能被键盘聚焦
    return `<h${token.depth} id="${id}" tabindex="-1">${text}</h${token.depth}>\n`;
  };

  r.code = function (token) {
    const cls = token.lang ? ` class="language-${escapeHtml(token.lang)}"` : '';
    return `<pre><code${cls}>${escapeHtml(token.text)}</code></pre>\n`;
  };

  r.link = function (token) {
    const text = this.parser.parseInline(token.tokens);
    const href = escapeHtml(token.href || '');
    const title = token.title ? ` title="${escapeHtml(token.title)}"` : '';
    const external = /^https?:\/\//.test(href);
    const rel = external ? ' target="_blank" rel="noopener noreferrer"' : '';
    return `<a href="${href}"${title}${rel}>${text}</a>`;
  };

  r.image = function (token) {
    const href = escapeHtml(token.href || '');
    const title = token.title ? ` title="${escapeHtml(token.title)}"` : '';
    const alt = escapeHtml(token.text || '');
    return `<img src="${href}" alt="${alt}"${title} loading="lazy" decoding="async">`;
  };

  return r;
}

/** 读取全部页面 */
const allPages = ['Home', ...GROUPS.flatMap((g) => g.pages)];
const pages = [];
for (const name of allPages) {
  const file = join(SRC, `${name}.md`);
  if (!existsSync(file)) {
    console.warn(`⚠️ 缺少页面：${name}.md`);
    continue;
  }
  const md = readFileSync(file, 'utf8');
  pages.push({ name, md, file });
}

/** 生成每页的 HTML */
function renderPage(page, all) {
  headingCounts.clear();
  const md = page.md;
  const body = marked.parse(md, { renderer: renderer(), gfm: true, breaks: false });

  // 抽取标题（第一个 h1）与本页目录（h2/h3）
  const titleMatch = md.match(/^#\s+(.+)$/m);
  const title = titleMatch ? titleMatch[1].trim() : page.name;
  const headings = [...body.matchAll(/<h([23]) id="([^"]+)"[^>]*>(.*?)<\/h[23]>/g)].map((m) => ({
    level: Number(m[1]),
    id: m[2],
    text: m[3].replace(/<[^>]+>/g, ''),
  }));

  const toc = headings.length
    ? `<nav class="doc-toc" aria-label="本页目录"><p class="doc-toc-title">本页目录</p><ul>${headings
        .map((h) => `<li class="lv${h.level}"><a href="#${h.id}">${h.text}</a></li>`)
        .join('')}</ul></nav>`
    : '';

  // 侧边栏
  const sidebar = GROUPS.map((g) => {
    const items = g.pages
      .filter((p) => all.some((x) => x.name === p))
      .map((p) => {
        const active = p === page.name;
        return `<li><a href="${slugOf(p)}"${active ? ' aria-current="page"' : ''}>${p}</a></li>`;
      })
      .join('');
    return `<div class="nav-group"><p class="nav-group-title">${g.title}</p><ul>${items}</ul></div>`;
  }).join('');

  // 上一页 / 下一页
  const idx = all.findIndex((p) => p.name === page.name);
  const prev = idx > 0 ? all[idx - 1] : null;
  const next = idx < all.length - 1 ? all[idx + 1] : null;
  const pager = [
    prev ? `<a class="pager-prev" href="${slugOf(prev.name)}"><span>← 上一篇</span><strong>${prev.name}</strong></a>` : '<span></span>',
    next ? `<a class="pager-next" href="${slugOf(next.name)}"><span>下一篇 →</span><strong>${next.name}</strong></a>` : '<span></span>',
  ].join('');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · 声译文档</title>
<meta name="description" content="声译（拿客声译）Chrome 扩展文档：${title}">
<link rel="stylesheet" href="assets/docs.css">
<link rel="icon" href="../assets/knock-voice.svg" type="image/svg+xml">
</head>
<body>
<a class="skip-link" href="#doc-main">跳到正文</a>

<header class="doc-top">
  <button type="button" id="nav-toggle" class="nav-toggle" aria-label="打开文档导航" aria-expanded="false" aria-controls="doc-nav">
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path fill="currentColor" d="M3 6h18v2H3zm0 5h18v2H3zm0 5h18v2H3z"/></svg>
  </button>
  <a class="doc-brand" href="../index.html"><span class="doc-brand-name">声译</span><span class="doc-brand-sub">文档中心</span></a>
  <form class="doc-search" role="search" id="doc-search-form">
    <label class="sr-only" for="doc-search">搜索文档</label>
    <input type="search" id="doc-search" name="q" placeholder="搜索文档…" autocomplete="off" spellcheck="false">
  </form>
  <nav class="doc-top-nav" aria-label="站点导航">
    <a href="../index.html">主页</a>
    <a href="https://github.com/coder-knock/shengyi" target="_blank" rel="noopener noreferrer">GitHub</a>
  </nav>
</header>

<div class="doc-layout">
  <div class="Drawer" id="doc-nav" popover="manual" role="dialog" aria-label="文档导航">
    <div class="Drawer-scroller" id="doc-nav-scroller">
      <nav class="Drawer-sheet">
        <button type="button" id="doc-nav-close" class="nav-close" aria-label="关闭导航">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path fill="currentColor" d="M18.3 5.7 12 12l6.3 6.3-1.4 1.4L10.6 13.4 4.3 19.7 2.9 18.3 9.2 12 2.9 5.7 4.3 4.3l6.3 6.3 6.3-6.3z"/></svg>
        </button>
        <p class="nav-group-title">文档</p>
        <ul class="nav-root">
          <li><a href="${slugOf('Home')}">首页</a></li>
        </ul>
        ${sidebar}
      </nav>
    </div>
  </div>

  <main id="doc-main" tabindex="-1">
    <article class="doc-article">
      ${toc}
      <div class="doc-content">
${body}
      </div>
      <nav class="doc-pager" aria-label="上一页 / 下一页">${pager}</nav>
    </article>
  </main>
</div>

<footer class="doc-foot">
  <p>声译（拿客声译）· <a href="../index.html">主页</a> · <a href="https://github.com/coder-knock/shengyi" target="_blank" rel="noopener noreferrer">源码</a> · <a href="https://github.com/coder-knock/shengyi/tree/main/docs/wiki" target="_blank" rel="noopener noreferrer">Markdown 源文件</a></p>
  <p>基于 MIT 协议开源 · 文档与代码同源于仓库 <code>docs/wiki/</code></p>
</footer>

<script src="assets/docs.js" defer></script>
</body>
</html>
`;
}

/** 搜索索引：每页的标题 + 正文纯文本 + 章节标题 */
function buildIndex(pages) {
  const index = [];
  for (const p of pages) {
    headingCounts.clear();
    const body = marked.parse(p.md, { renderer: renderer(), gfm: true });
    const text = body
      .replace(/<pre[\s\S]*?<\/pre>/g, ' ') // 代码块不参与索引，避免噪音
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const headings = [...body.matchAll(/<h([23]) id="([^"]+)"[^>]*>(.*?)<\/h[23]>/g)].map((m) => ({
      level: Number(m[1]),
      id: m[2],
      text: m[3].replace(/<[^>]+>/g, ''),
    }));
    const titleMatch = p.md.match(/^#\s+(.+)$/m);
    index.push({
      title: titleMatch ? titleMatch[1].trim() : p.name,
      file: `${slugOf(p.name)}.html`,
      name: p.name,
      headings,
      text,
    });
  }
  return index;
}

// ---- 输出 ----
if (existsSync(OUT)) rmSync(OUT, { recursive: true, force: true });
mkdirSync(ASSETS, { recursive: true });

for (const p of pages) {
  writeFileSync(join(OUT, `${slugOf(p.name)}.html`), renderPage(p, pages), 'utf8');
}
writeFileSync(join(ASSETS, 'search-index.json'), JSON.stringify(buildIndex(pages)), 'utf8');
writeFileSync(join(ASSETS, 'docs.css'), readFileSync(join(ROOT, 'site', 'assets', 'docs.css'), 'utf8'), 'utf8');
writeFileSync(join(ASSETS, 'docs.js'), readFileSync(join(ROOT, 'site', 'assets', 'docs.js'), 'utf8'), 'utf8');

// 目录索引：/docs/ 直接进入首页
const indexHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>声译文档中心</title>
<meta http-equiv="refresh" content="0; url=./home">
<link rel="canonical" href="./home">
<link rel="stylesheet" href="assets/docs.css">
</head>
<body>
<p><a href="./home">进入声译文档中心 →</a></p>
</body>
</html>
`;
writeFileSync(join(OUT, 'index.html'), indexHtml, 'utf8');

console.log(`✅ 文档站生成完成：${pages.length} 页 → site/docs/`);
console.log(`   搜索索引：site/docs/assets/search-index.json`);
