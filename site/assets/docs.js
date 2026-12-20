/* 声译文档中心 · 交互
   1) 导航抽屉：窄屏用 popover="manual" + role="dialog"，宽屏变常驻侧边栏
   2) 本页目录高亮：scroll-target-group + :target-current（不支持时降级为无高亮）
   3) 站内搜索：预建索引，纯前端，无第三方依赖
*/
(() => {
  'use strict';

  const doc = document;

  // ---------------------------------------------------------------------
  // 1) 导航抽屉（也作为侧边栏）
  // ---------------------------------------------------------------------
  const drawer = doc.getElementById('doc-nav');
  const scroller = doc.getElementById('doc-nav-scroller');
  const openBtn = doc.getElementById('nav-toggle');
  const closeBtn = doc.getElementById('doc-nav-close');
  const main = doc.getElementById('doc-main');
  const top = doc.querySelector('.doc-top');

  if (drawer && openBtn && scroller) {
    const wide = window.matchMedia('(min-width: 960px)');

    // 宽屏作为常驻侧边栏：移除 dialog 语义；窄屏变抽屉时恢复
    const syncRole = () => {
      if (wide.matches) {
        drawer.removeAttribute('role');
        drawer.removeAttribute('aria-modal');
      } else {
        drawer.setAttribute('role', 'dialog');
      }
    };
    syncRole();
    wide.addEventListener('change', syncRole);

    const isDrawerMode = () => !wide.matches;

    function openDrawer() {
      if (!isDrawerMode()) return;
      drawer.showPopover();
      // popover 不是模态的，需要手动做模态该做的事
      if (main) main.inert = true;
      if (top) top.inert = true;
      drawer.setAttribute('aria-modal', 'true');
      openBtn.setAttribute('aria-expanded', 'true');
      // 没有 scroll-initial-target 支持时，直接跳到关闭位再滑入
      if (!CSS.supports('scroll-initial-target', 'nearest')) {
        scroller.scrollTo({ left: scroller.offsetWidth, behavior: 'auto' });
      } else {
        scroller.scrollTo({ left: 0, behavior: 'auto' });
      }
      if (closeBtn) closeBtn.focus();
    }

    function closeDrawer() {
      if (!drawer.matches(':popover-open')) return;
      drawer.hidePopover();
      if (main) main.inert = false;
      if (top) top.inert = false;
      drawer.removeAttribute('aria-modal');
      openBtn.setAttribute('aria-expanded', 'false');
      openBtn.focus();
    }

    function onDrawerClosed() {
      if (!drawer.hasAttribute('aria-modal')) return;
      if (main) main.inert = false;
      if (top) top.inert = false;
      drawer.removeAttribute('aria-modal');
      openBtn.setAttribute('aria-expanded', 'false');
    }

    openBtn.addEventListener('click', () => {
      if (drawer.matches(':popover-open')) closeDrawer();
      else openDrawer();
    });
    if (closeBtn) closeBtn.addEventListener('click', closeDrawer);
    // popover 不会自己触发 cancel，需要手动处理 Escape
    doc.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && drawer.matches(':popover-open')) closeDrawer();
    });
    // 点击遮罩关闭
    drawer.addEventListener('click', (event) => {
      if (event.target === drawer) closeDrawer();
    });
    // 观察面板是否真的离开视口，作为状态的唯一真相来源
    const sheet = drawer.querySelector('.Drawer-sheet');
    if (sheet) {
      const visibleThreshold = 1 / window.innerWidth;
      const observer = new IntersectionObserver(
        (entries) => {
          const latest = entries[entries.length - 1];
          if (!latest) return;
          if (!latest.isIntersecting && latest.intersectionRatio <= visibleThreshold) {
            onDrawerClosed();
          }
        },
        { threshold: [0, visibleThreshold] }
      );
      observer.observe(sheet);
    }
    // 从抽屉里点链接后自动收起
    drawer.addEventListener('click', (event) => {
      const link = event.target.closest('a');
      if (link && isDrawerMode()) closeDrawer();
    });
    // 视口变宽时若抽屉开着，收起并恢复页面交互
    wide.addEventListener('change', () => {
      if (drawer.matches(':popover-open')) {
        drawer.hidePopover();
        if (main) main.inert = false;
        if (top) top.inert = false;
        drawer.removeAttribute('aria-modal');
        openBtn.setAttribute('aria-expanded', 'false');
      }
    });
  }

  // ---------------------------------------------------------------------
  // 2) 本页目录高亮（scroll-target-group / :target-current）
  // ---------------------------------------------------------------------
  if (CSS.supports('scroll-target-group: auto')) {
    const toc = doc.querySelector('.doc-toc');
    if (toc) {
      // MANDATORY: 容器必须是 scroll-target-group 的祖先
      toc.style.scrollTargetGroup = 'auto';
    }
    const syncAriaCurrent = () => {
      const current = doc.querySelector('.doc-toc a:target-current');
      doc.querySelectorAll('.doc-toc a').forEach((link) => {
        link.setAttribute('aria-current', link === current ? 'true' : 'false');
      });
    };
    syncAriaCurrent();
    doc.addEventListener('scrollend', syncAriaCurrent);
  }

  // ---------------------------------------------------------------------
  // 3) 站内搜索
  // ---------------------------------------------------------------------
  const form = doc.getElementById('doc-search-form');
  const input = doc.getElementById('doc-search');
  if (form && input) {
    let panel = doc.getElementById('doc-results');
    if (!panel) {
      panel = doc.createElement('div');
      panel.className = 'doc-results';
      panel.id = 'doc-results';
      panel.setAttribute('role', 'listbox');
      form.append(panel);
    }

    let index = null;
    let loading = false;

    async function loadIndex() {
      if (index || loading) return index;
      loading = true;
      try {
        const res = await fetch('assets/search-index.json', { cache: 'no-store' });
        index = await res.json();
      } catch (error) {
        index = [];
      }
      loading = false;
      return index;
    }

    function escapeHtml(str) {
      return String(str).replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
      }[c]));
    }

    function excerpt(text, q) {
      const pos = text.toLowerCase().indexOf(q.toLowerCase());
      if (pos < 0) return text.slice(0, 90);
      const start = Math.max(0, pos - 40);
      const slice = text.slice(start, start + 130);
      return (start > 0 ? '…' : '') + slice + (start + 130 < text.length ? '…' : '');
    }

    function render(q) {
      if (!q) {
        panel.dataset.open = 'false';
        panel.innerHTML = '';
        return;
      }
      const data = index || [];
      const query = q.trim().toLowerCase();
      const hits = [];
      for (const page of data) {
        const inTitle = page.title.toLowerCase().includes(query);
        const inHeadings = page.headings.some((h) => h.text.toLowerCase().includes(query));
        const inBody = page.text.toLowerCase().includes(query);
        if (!inTitle && !inHeadings && !inBody) continue;
        const heading = page.headings.find((h) => h.text.toLowerCase().includes(query));
        hits.push({
          page,
          title: page.title,
          sub: heading ? heading.text : excerpt(page.text, query),
          anchor: heading ? `#${heading.id}` : '',
          score: (inTitle ? 3 : 0) + (inHeadings ? 2 : 0) + (inBody ? 1 : 0),
        });
      }
      hits.sort((a, b) => b.score - a.score);
      const top = hits.slice(0, 12);
      if (!top.length) {
        panel.innerHTML = '<p class="empty">没有找到匹配的内容</p>';
        panel.dataset.open = 'true';
        return;
      }
      panel.innerHTML = top
        .map((h) => `<a href="${h.page.file}${h.anchor}" role="option"><strong>${escapeHtml(h.title)}</strong><small>${escapeHtml(h.sub)}</small></a>`)
        .join('');
      panel.dataset.open = 'true';
    }

    let timer = null;
    input.addEventListener('input', async () => {
      const q = input.value.trim();
      clearTimeout(timer);
      if (!q) {
        panel.dataset.open = 'false';
        return;
      }
      await loadIndex();
      timer = setTimeout(() => render(q), 90);
    });

    input.addEventListener('focus', async () => {
      await loadIndex();
      if (input.value.trim()) render(input.value.trim());
    });

    doc.addEventListener('click', (event) => {
      if (!form.contains(event.target)) panel.dataset.open = 'false';
    });

    input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        panel.dataset.open = 'false';
        input.blur();
      }
    });

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const first = panel.querySelector('a');
      if (first) first.click();
    });
  }
})();
