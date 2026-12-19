// 声译 · 正文提取脚本（按需注入，不常驻、不修改页面 DOM）
//
// 提取思路（参考「读译侧栏」的可见性判断，并结合容器打分）：
//   1. 只读取浏览器真正渲染出来的内容：innerText + getClientRects + computed style；
//      隐藏元素、折叠面板、移动端重复副本不会被当成正文。
//   2. 在 article / main / [role=main] / 常见正文容器中按「有效文字量 - 链接密度 + 段落数」打分，
//      选出最像正文的容器；文章容器内的 header（标题、导语）允许保留。
//   3. 只收集叶子级 h1–h6 / p / li / blockquote / pre 与无块级子元素的文字块，
//      兼容用 <div>文字<br>文字</div> 排版的页面；全部失败时退回 root.innerText。
//   4. 过滤导航、侧栏、分享、推荐、版权等噪音与重复段落，限制在 3 万字以内。

(() => {
  const INSTALL_FLAG = '__shengyiExtractorV2';
  if (globalThis[INSTALL_FLAG]) return;
  globalThis[INSTALL_FLAG] = true;

  const BLOCK_SELECTOR = 'h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,figcaption,dd,dt,td,th';
  const BLOCK_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'P', 'LI', 'BLOCKQUOTE', 'PRE', 'FIGCAPTION', 'DD', 'DT', 'TD', 'TH']);
  const HEADING_TYPES = { H1: 'h1', H2: 'h2', H3: 'h3', H4: 'h3', H5: 'h3', H6: 'h3' };
  const CONTAINER_TYPES = new Set(['LI', 'BLOCKQUOTE', 'TD', 'TH', 'DD', 'DT']);
  const FLOW_TAGS = new Set(['DIV', 'SECTION', 'ARTICLE', 'MAIN', 'FIGURE', 'DETAILS']);
  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'IFRAME', 'SVG', 'CANVAS', 'FORM', 'BUTTON', 'INPUT',
    'SELECT', 'TEXTAREA', 'NAV', 'FOOTER', 'ASIDE', 'DIALOG', 'AUDIO', 'VIDEO', 'OBJECT', 'EMBED', 'HEAD', 'META', 'LINK'
  ]);
  const CLUTTER_SELECTOR = [
    '[role="navigation"]', '[role="banner"]', '[role="contentinfo"]', '[role="complementary"]', '[role="search"]',
    '[aria-hidden="true"]', '[hidden]', '[inert]',
    '.advertisement', '.advert', '.ads', '.ad', '.adsbygoogle', '.social-share', '.share-tools', '.share-buttons',
    '.comments', '.comment-list', '#comments', '.related-posts', '.recommend', '.recommended', '.sidebar',
    '.breadcrumb', '.breadcrumbs', '.pagination', '.newsletter', '.cookie-banner', '.cookie-consent',
    '.popup', '.modal', '.subscribe', '.qrcode', '.copyright', '.site-header', '.site-footer', '.site-nav',
    '.main-nav', '.toc', '.toolbar', '.reward', '.author-card', '.editor-pick', '.hot-list', '.post-nav',
    '.byline', '.post-meta', '.entry-meta', '.article-meta', '.post-tags', '.article-tags', '.entry-tags',
    '.tag-list', '.post-footer', '.entry-footer', '.article-footer', '.author-bio', '.author-info', '.aside-card', '.author-box',
    '.newsletter-box', '.subscription', '.paywall', '.recommend-list', '.related',
    '.sr-only', '.visually-hidden', '.screen-reader-text'
  ].join(',');
  const PRIORITY_SELECTORS = [
    'article', '[role="article"]', 'main', '[role="main"]', '[itemprop="articleBody"]',
    '.article-content', '.article-body', '.articleBody', '.post-content', '.post-body', '.entry-content',
    '.rich_media_content', '#js_content', '.markdown-body', '.content-body', '.story-body', '.story-content',
    '.detail-content', '.news-content', '.text-content', '.article', '#article', '#content', '.content'
  ];
  const BOILERPLATE_RE = /^(广告|推广|登录|注册|登录后|点击关注|关注我们|分享到|分享至|责任编辑|编辑[:：]|原标题|本文来源|来源[:：]|声明[:：]|免责声明|版权所有|未经授权|扫码|长按|打开APP|下载APP|客户端|相关阅读|延伸阅读|推荐阅读|上一篇|下一篇|返回首页|read more|advertisement|sponsored|share this|sign up|subscribe|log in|all rights reserved|copyright|related articles?|recommended for you)/i;
  const TINY_UI_RE = /^(登录|注册|首页|更多|评论|点赞|收藏|分享|关注|返回|顶部|菜单|搜索|关闭|打开|展开|收起|目录|上一页|下一页|english|中文|简体|繁體)$/i;
  const SYMBOL_ONLY_RE = /^[\s\p{P}\p{S}]+$/u;
  const URL_ONLY_RE = /^https?:\/\/\S+$/i;
  const META_DIV_RE = /(?:^|[\s_-])(byline|meta|tags?|share|toolbar|breadcrumb|pagination|date|timestamp|reading-time|author-info|author-bio|subscribe|newsletter|copyright)(?:$|[\s_-])/i;

  const MAX_CHARS = 30000;
  const MAX_BLOCKS = 260;

  // ---------------------------------------------------------------------
  // 文本与可见性工具
  // ---------------------------------------------------------------------
  function cleanText(value) {
    return String(value || '')
      .replace(/[\u200b-\u200d\ufeff]/g, '')
      .replace(/\u00a0/g, ' ')
      .replace(/[\t\f\v\r]+/g, ' ')
      .replace(/ {2,}/g, ' ')
      .replace(/\s*\n\s*/g, ' ')
      .replace(/ {2,}/g, ' ')
      .trim();
  }

  function normalizeKey(value) {
    return cleanText(value).toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
  }

  function getMeta(property) {
    const el = document.querySelector(`meta[property="${property}"], meta[name="${property}"]`);
    return cleanText(el ? el.getAttribute('content') : '');
  }

  function safeHostname(url) {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch (error) {
      return '';
    }
  }

  function getPageTitle() {
    const og = getMeta('og:title') || getMeta('twitter:title');
    if (og) return og;
    const headings = document.querySelectorAll('article h1, main h1, [role="main"] h1, h1');
    for (const h1 of headings) {
      if (!isRendered(h1)) continue;
      const text = cleanText(h1.innerText || h1.textContent);
      if (text && text.length <= 160) return text;
    }
    return cleanText(document.title) || '未命名页面';
  }

  /** 元素是否被 CSS / 属性隐藏（不依赖布局，display:contents 的包装层也能继续向下遍历）。 */
  function isHidden(el) {
    if (!el || el.nodeType !== 1) return true;
    if (el.hidden) return true;
    if (el.getAttribute('aria-hidden') === 'true') return true;
    let style;
    try {
      style = window.getComputedStyle(el);
    } catch (error) {
      return false;
    }
    if (!style) return false;
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return true;
    if (style.opacity === '0') return true;
    return false;
  }

  /** 是否真正参与渲染：既没被隐藏，也有可见的布局盒。 */
  function isRendered(el) {
    if (!el || el.nodeType !== 1) return false;
    if (isHidden(el)) return false;
    try {
      if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) return false;
    } catch (error) {
      // 忽略
    }
    return true;
  }

  function matchesClutter(el) {
    if (!el || el.nodeType !== 1) return false;
    try {
      return el.matches(CLUTTER_SELECTOR);
    } catch (error) {
      return false;
    }
  }

  function linkTextLength(el, rendered) {
    let total = 0;
    el.querySelectorAll('a').forEach((a) => {
      const text = rendered ? a.innerText || a.textContent : a.textContent;
      total += cleanText(text).length;
    });
    return total;
  }

  // ---------------------------------------------------------------------
  // 选中文本
  // ---------------------------------------------------------------------
  function getSelectedText() {
    const active = document.activeElement;
    if (active) {
      const tag = active.tagName;
      const isTextInput = tag === 'TEXTAREA' || (tag === 'INPUT' && /^(text|search|url|email|tel|)$/i.test(active.type || ''));
      if (isTextInput) {
        try {
          const start = active.selectionStart;
          const end = active.selectionEnd;
          if (typeof start === 'number' && typeof end === 'number' && end > start) {
            const picked = active.value.slice(start, end).trim();
            if (picked) return picked;
          }
        } catch (error) {
          // 某些输入类型不支持 selectionStart，忽略即可。
        }
      }
    }
    const selection = window.getSelection();
    return selection ? String(selection.toString() || '').trim() : '';
  }

  function blocksFromSelection(raw) {
    return String(raw || '')
      .replace(/\r\n?/g, '\n')
      .split(/\n+/)
      .map(cleanText)
      .filter(Boolean)
      .map((text) => ({ type: 'p', text }));
  }

  // ---------------------------------------------------------------------
  // 正文提取
  // ---------------------------------------------------------------------
  function isInsideHiddenOrChrome(el) {
    if (!el || el.nodeType !== 1) return false;
    try {
      return Boolean(el.closest('nav, footer, aside, form, [hidden], [aria-hidden="true"], [inert]'));
    } catch (error) {
      return false;
    }
  }

  /**
   * 给候选正文容器打分。只考虑真正渲染出来的节点：
   * 有效文字量 × (1 - 链接密度) + 段落数奖励 + 语义标签奖励。
   */
  function analyzeCandidate(el) {
    if (!el || !isRendered(el)) return null;
    if (isInsideHiddenOrChrome(el)) return null;
    const rawText = el.innerText || '';
    const text = cleanText(rawText);
    const len = text.length;
    if (len < 120) return null;
    const linkLen = linkTextLength(el, false);
    const linkDensity = linkLen / Math.max(1, len);
    if (linkDensity > 0.45) return null;
    const paragraphCount = el.querySelectorAll('p').length;
    let semanticBonus = 0;
    if (el.tagName === 'ARTICLE' || el.getAttribute('role') === 'article') semanticBonus = 230;
    else if (el.tagName === 'MAIN') semanticBonus = 150;
    else if (el.getAttribute('role') === 'main') semanticBonus = 130;
    else if (el.hasAttribute('itemprop') && /articleBody/i.test(el.getAttribute('itemprop'))) semanticBonus = 210;
    return {
      element: el,
      score: len * (1 - Math.min(0.9, linkDensity)) + paragraphCount * 35 + semanticBonus
    };
  }

  function pickMainContainer() {
    let best = null;
    const seen = new Set();
    PRIORITY_SELECTORS.forEach((selector) => {
      let nodes;
      try {
        nodes = document.querySelectorAll(selector);
      } catch (error) {
        return;
      }
      nodes.forEach((element) => {
        if (seen.has(element)) return;
        seen.add(element);
        const info = analyzeCandidate(element);
        if (info && (!best || info.score > best.score)) best = info;
      });
    });
    return best ? best.element : null;
  }

  function blockType(tagName) {
    if (HEADING_TYPES[tagName]) return HEADING_TYPES[tagName];
    if (tagName === 'BLOCKQUOTE') return 'quote';
    if (tagName === 'PRE') return 'code';
    if (tagName === 'LI' || tagName === 'DD' || tagName === 'DT') return 'li';
    return 'p';
  }

  function pushLines(out, type, rawText, minLen) {
    String(rawText || '')
      .replace(/\r\n?/g, '\n')
      .split(/\n+/)
      .map(cleanText)
      .filter((text) => text.length >= minLen)
      .forEach((text) => out.push({ type, text }));
  }

  /** 叶子块元素：用 innerText 拿到浏览器实际渲染的文字。 */
  function collectLeafBlock(el, out) {
    if (!isRendered(el)) return;
    const tag = el.tagName;
    const type = blockType(tag);
    const raw = String(el.innerText || '');
    if (!raw.trim()) return;

    if (type === 'p' || type === 'quote') {
      // <p>文字<br>文字</p>：按真实换行拆成多个段落，避免糊成一句。
      pushLines(out, type, raw, 2);
      return;
    }
    const text = cleanText(raw);
    if (text.length >= 2) out.push({ type, text });
  }

  function walkBlocks(node, out, root) {
    if (!node || node.nodeType !== 1) return;
    const tag = node.tagName;
    if (SKIP_TAGS.has(tag)) return;

    const isRoot = node === root;
    if (!isRoot) {
      if (isHidden(node)) return;
      if (matchesClutter(node)) return;
      if (tag === 'HEADER') {
        // 站点级页头跳过；文章容器内的 header（标题、导语、作者信息）允许保留。
        const inArticleContext = Boolean(node.closest('article')) || Boolean(root.closest && root.closest('article, main, [role="main"]'));
        if (!inArticleContext || node.querySelector('nav')) return;
      }
    }

    if (BLOCK_TAGS.has(tag)) {
      const childBlocks = Array.from(node.children).filter((child) => BLOCK_TAGS.has(child.tagName) || (child.querySelector && child.querySelector(BLOCK_SELECTOR)));
      if (childBlocks.length === 0) {
        collectLeafBlock(node, out);
        return;
      }
      if (CONTAINER_TYPES.has(tag)) {
        // 例如 <li>直接文字<ul>…</ul></li>：先收集直接文字，再递归子块。
        let inline = '';
        const flush = () => {
          const text = cleanText(inline);
          if (text.length >= 2) out.push({ type: blockType(tag), text });
          inline = '';
        };
        Array.from(node.childNodes).forEach((child) => {
          if (child.nodeType === 3) {
            inline += ' ' + child.textContent;
          } else if (child.nodeType === 1) {
            if (SKIP_TAGS.has(child.tagName) || isHidden(child) || matchesClutter(child)) return;
            const isBlock = BLOCK_TAGS.has(child.tagName) || (child.querySelector && child.querySelector(BLOCK_SELECTOR));
            if (isBlock) {
              flush();
              walkBlocks(child, out, root);
            } else {
              inline += ' ' + (child.innerText || child.textContent || '');
            }
          }
        });
        flush();
        return;
      }
      // <p> 内嵌块级元素的非法结构：交给子节点处理。
    } else if (FLOW_TAGS.has(tag)) {
      // 有些站点不用 <p>，而是 <div>文字<br><br>文字</div>。
      const hasBlockDescendant = Boolean(node.querySelector && node.querySelector(BLOCK_SELECTOR));
      if (!hasBlockDescendant) {
        if (!isRendered(node)) return;
        // 跳过作者、日期、标签等元信息小模块，它们不是正文段落。
        const marker = `${typeof node.className === 'string' ? node.className : ''} ${node.id || ''}`;
        if (marker.trim() && META_DIV_RE.test(marker)) return;
        const raw = String(node.innerText || '');
        const full = cleanText(raw);
        const looksLikeParagraph = full.length >= 24 && (full.length >= 36 || /[。！？.!?，,；;]/.test(full));
        if (looksLikeParagraph) {
          const linkLen = linkTextLength(node, false);
          if (linkLen / Math.max(1, full.length) < 0.5) {
            pushLines(out, 'p', raw, 12);
          }
        }
        return;
      }
    }

    Array.from(node.children || []).forEach((child) => walkBlocks(child, out, root));
  }

  /** 兜底：直接把容器渲染后的 innerText 按行拆成段落（应对纯 span / 自定义标签排版）。 */
  function blocksFromRenderedText(element) {
    if (!element || !isRendered(element)) return [];
    const raw = String(element.innerText || '');
    if (!raw.trim()) return [];
    const out = [];
    raw.replace(/\r\n?/g, '\n').split(/\n+/).forEach((line) => {
      const text = cleanText(line);
      if (text.length >= 12) out.push({ type: 'p', text });
    });
    return out;
  }

  function filterBlocks(blocks, title) {
    const titleKey = normalizeKey(title);
    const filtered = [];
    const seenLong = new Set();

    for (let i = 0; i < blocks.length; i += 1) {
      const block = blocks[i];
      const text = cleanText(block.text);
      if (!text || text.length < 2) continue;
      if (SYMBOL_ONLY_RE.test(text) || URL_ONLY_RE.test(text)) continue;
      if (text.length <= 8 && TINY_UI_RE.test(text)) continue;
      if (text.length <= 48 && BOILERPLATE_RE.test(text)) continue;

      const key = normalizeKey(text);
      if (!key) continue;
      if (i < 3) {
        // 去掉与页面标题重复的主标题（例如 h1 与 og:title 一致，或标题带站点后缀）。
        if (key === titleKey) continue;
        if (block.type === 'h1' && (titleKey.includes(key) || key.includes(titleKey))) continue;
        if (block.type === 'h1' && key.length >= 8 && titleKey.startsWith(key)) continue;
      }
      // 去掉重复段落（桌面/移动端双份正文、重复导语等）。
      if (key.length >= 18) {
        if (seenLong.has(key)) continue;
        seenLong.add(key);
      }
      filtered.push({ type: block.type, text });
    }
    return filtered;
  }

  function totalLength(blocks) {
    return blocks.reduce((sum, block) => sum + block.text.length, 0);
  }

  function capBlocks(blocks) {
    let total = 0;
    let truncated = false;
    const result = [];
    for (let i = 0; i < blocks.length; i += 1) {
      const block = blocks[i];
      if (result.length >= MAX_BLOCKS || total + block.text.length > MAX_CHARS) {
        truncated = true;
        break;
      }
      total += block.text.length;
      result.push(block);
    }
    return { blocks: result, truncated };
  }

  function countChars(blocks) {
    return blocks.reduce((sum, block) => sum + block.text.replace(/\s+/g, '').length, 0);
  }

  function extract(preferSelection) {
    const title = getPageTitle();
    const url = location.href;
    const site = getMeta('og:site_name') || safeHostname(url) || '当前页面';
    const langAttr = cleanText(document.documentElement.getAttribute('lang') || '');

    if (preferSelection) {
      const selected = getSelectedText();
      if (!selected) {
        return { ok: false, code: 'NO_SELECTION', message: '当前页面没有选中的文字，请先用鼠标选中一段内容。' };
      }
      const capped = capBlocks(blocksFromSelection(selected));
      return {
        ok: true,
        source: 'selection',
        title,
        url,
        site,
        langAttr,
        blocks: capped.blocks,
        truncated: capped.truncated,
        meta: { chars: countChars(capped.blocks), blockCount: capped.blocks.length }
      };
    }

    const main = pickMainContainer();
    let blocks = [];
    if (main) {
      const raw = [];
      walkBlocks(main, raw, main);
      blocks = filterBlocks(raw, title);
    }

    // 容器打分没命中或结果过短：退回整页段落收集。
    if (totalLength(blocks) < 160 && document.body) {
      const fallback = [];
      walkBlocks(document.body, fallback, document.body);
      const filteredFallback = filterBlocks(fallback, title);
      if (totalLength(filteredFallback) > totalLength(blocks)) blocks = filteredFallback;
    }

    // 最后兜底：用可见 innerText 逐行收集，避免自定义标签页面被漏掉。
    if (totalLength(blocks) < 60) {
      const target = main || document.body;
      const plain = filterBlocks(blocksFromRenderedText(target), title);
      if (totalLength(plain) > totalLength(blocks)) blocks = plain;
      if (totalLength(blocks) < 60 && target !== document.body) {
        const bodyPlain = filterBlocks(blocksFromRenderedText(document.body), title);
        if (totalLength(bodyPlain) > totalLength(blocks)) blocks = bodyPlain;
      }
    }

    if (totalLength(blocks) < 60) {
      return {
        ok: false,
        code: 'TOO_SHORT',
        message: '没有识别到足够的正文内容。可以选中文字后点「读选中」，或把文字粘贴进来。'
      };
    }

    const capped = capBlocks(blocks);
    return {
      ok: true,
      source: 'page',
      title,
      url,
      site,
      langAttr,
      blocks: capped.blocks,
      truncated: capped.truncated,
      meta: { chars: countChars(capped.blocks), blockCount: capped.blocks.length }
    };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.type !== 'VB_EXTRACT') return undefined;
    try {
      sendResponse(extract(Boolean(message.preferSelection)));
    } catch (error) {
      sendResponse({ ok: false, code: 'EXTRACT_FAILED', message: '提取正文时出错：' + String((error && error.message) || error) });
    }
    return false;
  });
})();
