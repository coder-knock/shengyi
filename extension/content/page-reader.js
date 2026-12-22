// 声译 · 原文朗读标注层（按需注入到网页）
// 职责：
//   1. 在原始网页上直接标注当前朗读的段落 / 句子（CSS Custom Highlight API，不修改正文 DOM）；
//   2. 在页面底部显示轻量朗读条（播放、上下句/段、逐句模式、语速、音色、预朗诵进度）；
//   3. 所有播放控制与合成都交给 Service Worker + Offscreen 播放器，关闭侧边栏也能继续朗读。

(() => {
  const INSTALL_FLAG = '__shengyiPageReaderInstalled';
  if (globalThis[INSTALL_FLAG]) return;
  globalThis[INSTALL_FLAG] = true;

  const HOST_ID = 'shengyi-page-reader';
  const ICON_HOST_ID = 'shengyi-block-icons';
  const ICON_SIZE = 22;
  const MAX_READ_RANGES = 160;
  const RATE_OPTIONS = [0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.5, 1.75, 2];

  const SHADOW_CSS = `
    :host { all: initial; }
    *, *::before, *::after { box-sizing: border-box; }
    button, select, input { font: inherit; color: inherit; margin: 0; }
    [hidden] { display: none !important; }
    .spr-wrap {
      position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%);
      width: min(780px, calc(100vw - 24px)); z-index: 2147483647;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      color: #e9f4fb; font-size: 13px; line-height: 1.4; text-align: left;
      -webkit-font-smoothing: antialiased;
    }
    .spr-card {
      position: relative; padding: 11px 14px 11px;
      border: 1px solid rgba(0, 212, 255, 0.24); border-radius: 18px;
      background: linear-gradient(180deg, rgba(10, 25, 41, 0.97), rgba(5, 15, 26, 0.98));
      box-shadow: 0 22px 50px rgba(0, 0, 0, 0.46), 0 0 0 1px rgba(0, 0, 0, 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.05);
      backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px);
    }
    .spr-head { display: flex; align-items: center; gap: 10px; min-height: 30px; }
    .spr-brand { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 auto; }
    .spr-bars { display: inline-flex; align-items: center; gap: 2px; height: 16px; flex: none; }
    .spr-bars i { display: block; inline-size: 3px; border-radius: 2px; background: #00d4ff; opacity: 0.9; }
    .spr-bars i:nth-child(1) { block-size: 6px; }
    .spr-bars i:nth-child(2) { block-size: 11px; }
    .spr-bars i:nth-child(3) { block-size: 16px; }
    .spr-bars i:nth-child(4) { block-size: 10px; }
    .spr-bars i:nth-child(5) { block-size: 7px; }
    .spr-wrap.is-playing .spr-bars i { animation: spr-bar 0.9s ease-in-out infinite; }
    .spr-wrap.is-playing .spr-bars i:nth-child(2) { animation-delay: 0.12s; }
    .spr-wrap.is-playing .spr-bars i:nth-child(3) { animation-delay: 0.24s; }
    .spr-wrap.is-playing .spr-bars i:nth-child(4) { animation-delay: 0.36s; }
    .spr-wrap.is-playing .spr-bars i:nth-child(5) { animation-delay: 0.48s; }
    @keyframes spr-bar { 0%, 100% { transform: scaleY(0.55); } 50% { transform: scaleY(1); } }
    .spr-name { font-size: 13px; font-weight: 650; letter-spacing: 0.02em; color: #f2fbff; white-space: nowrap; }
    .spr-doc {
      min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      font-size: 11.5px; color: #8fa9bb;
    }
    .spr-mini-text { display: none; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: #a9c3d5; }
    .spr-head-actions { display: flex; align-items: center; gap: 4px; flex: none; }
    .spr-prefetch {
      display: inline-flex; align-items: center; min-block-size: 22px; padding: 0 8px;
      border-radius: 999px; border: 1px solid rgba(0, 212, 255, 0.25);
      background: rgba(0, 212, 255, 0.08); color: #8be8ff;
      font-size: 11px; font-variant-numeric: tabular-nums; white-space: nowrap;
    }
    .spr-ghost {
      display: inline-flex; align-items: center; justify-content: center;
      min-block-size: 28px; padding: 0 10px; border-radius: 9px;
      border: 1px solid rgba(255, 255, 255, 0.12); background: rgba(255, 255, 255, 0.04);
      color: #c8dbe8; font-size: 11.5px; font-weight: 600; cursor: pointer;
      transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
    }
    .spr-ghost:hover { background: rgba(0, 212, 255, 0.12); border-color: rgba(0, 212, 255, 0.32); color: #eafaff; }
    .spr-icon {
      display: inline-flex; align-items: center; justify-content: center;
      inline-size: 32px; block-size: 32px; padding: 0; flex: none;
      border: 0; border-radius: 9px; background: transparent; color: #a9c3d5; cursor: pointer;
      transition: background-color 0.15s ease, color 0.15s ease;
    }
    .spr-icon:hover:not(:disabled) { background: rgba(255, 255, 255, 0.08); color: #f2fbff; }
    .spr-icon:disabled { opacity: 0.34; cursor: default; }
    .spr-icon svg { inline-size: 17px; block-size: 17px; display: block; }
    .spr-close:hover { background: rgba(255, 92, 92, 0.16); color: #ffb3b3; }
    button:focus-visible, select:focus-visible, input:focus-visible {
      outline: 2px solid #00d4ff; outline-offset: 2px;
    }
    .spr-body { margin-top: 7px; }
    .spr-info { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; min-block-size: 18px; }
    .spr-status { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12.5px; font-weight: 550; color: #d9ebf7; }
    .spr-status[data-tone="error"] { color: #ffb3b3; }
    .spr-status[data-tone="live"] { color: #8be8ff; }
    .spr-count { flex: none; font-size: 11px; color: #8fa9bb; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .spr-progress { margin: 5px 0 7px; }
    .spr-range {
      --fill: 0%; -webkit-appearance: none; appearance: none; display: block;
      inline-size: 100%; block-size: 5px; border-radius: 999px; padding: 0; cursor: pointer;
      background: linear-gradient(90deg, #00b9e8 0 var(--fill), rgba(255, 255, 255, 0.12) var(--fill) 100%);
    }
    .spr-range:disabled { cursor: default; opacity: 0.55; }
    .spr-range::-webkit-slider-runnable-track { inline-size: 100%; block-size: 5px; border-radius: 999px; background: transparent; }
    .spr-range::-webkit-slider-thumb {
      -webkit-appearance: none; appearance: none; inline-size: 12px; block-size: 12px; margin-top: -3.5px;
      border: 2px solid #041320; border-radius: 50%; background: #6ee7ff;
      box-shadow: 0 0 0 1px rgba(0, 212, 255, 0.55); transition: transform 0.12s ease;
    }
    .spr-range:hover::-webkit-slider-thumb { transform: scale(1.14); }
    .spr-range::-moz-range-track { block-size: 5px; border-radius: 999px; background: rgba(255, 255, 255, 0.12); }
    .spr-range::-moz-range-progress { block-size: 5px; border-radius: 999px; background: #00b9e8; }
    .spr-range::-moz-range-thumb { inline-size: 12px; block-size: 12px; border: 2px solid #041320; border-radius: 50%; background: #6ee7ff; }
    .spr-controls { display: flex; align-items: center; gap: 10px; }
    .spr-transport { display: inline-flex; align-items: center; gap: 2px; flex: none; }
    .spr-play {
      position: relative; display: inline-flex; align-items: center; justify-content: center;
      inline-size: 40px; block-size: 40px; padding: 0; flex: none; border: 0; border-radius: 50%;
      background: linear-gradient(140deg, #6ee7ff, #00a9d6); color: #02131f; cursor: pointer;
      box-shadow: 0 6px 16px rgba(0, 181, 224, 0.32);
      transition: transform 0.12s ease, box-shadow 0.15s ease, filter 0.15s ease;
    }
    .spr-play:hover:not(:disabled) { filter: brightness(1.06); transform: translateY(-1px); }
    .spr-play:active:not(:disabled) { transform: translateY(0); }
    .spr-play:disabled { opacity: 0.55; cursor: default; }
    .spr-play-icon { display: inline-flex; align-items: center; justify-content: center; }
    .spr-play svg { inline-size: 20px; block-size: 20px; display: block; fill: currentColor; }
    .spr-play .spr-i-pause { display: none; }
    .spr-play.is-playing .spr-i-play { display: none; }
    .spr-play.is-playing .spr-i-pause { display: block; }
    .spr-play.is-loading .spr-play-icon { opacity: 0; }
    .spr-play.is-loading::after {
      content: ""; position: absolute; inset: 10px; border-radius: 50%;
      border: 2px solid rgba(2, 19, 31, 0.25); border-top-color: #02131f;
      animation: spr-spin 0.8s linear infinite;
    }
    @keyframes spr-spin { to { transform: rotate(360deg); } }
    .spr-seg {
      display: inline-flex; align-items: center; gap: 2px; padding: 2px; flex: none;
      border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 10px; background: rgba(4, 13, 22, 0.72);
    }
    .spr-seg button {
      min-block-size: 28px; padding: 0 10px; border: 0; border-radius: 7px; background: transparent;
      color: #9db7c9; font-size: 11.5px; font-weight: 600; cursor: pointer; white-space: nowrap;
      transition: background-color 0.15s ease, color 0.15s ease;
    }
    .spr-seg button:hover { color: #eaf7ff; }
    .spr-seg button.is-active { background: rgba(0, 212, 255, 0.16); color: #8be8ff; box-shadow: inset 0 0 0 1px rgba(0, 212, 255, 0.26); }
    .spr-fields { display: flex; align-items: center; gap: 8px; margin-inline-start: auto; min-width: 0; }
    .spr-field { display: inline-flex; align-items: center; gap: 5px; min-width: 0; }
    .spr-field > span { flex: none; font-size: 11px; color: #8fa9bb; white-space: nowrap; }
    .spr-field select {
      block-size: 30px; max-inline-size: 172px; padding: 0 22px 0 8px;
      border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 9px;
      background-color: rgba(5, 16, 28, 0.86); color: #e6f4fc; font-size: 11.5px;
      appearance: none; -webkit-appearance: none; cursor: pointer; text-overflow: ellipsis;
      background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%238fa9bb' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
      background-repeat: no-repeat; background-position: right 8px center;
    }
    .spr-field select option { background: #08192a; color: #e9f4fb; }
    .spr-voice-field select { max-inline-size: 196px; }
    .spr-error {
      margin-top: 7px; padding: 7px 9px; border-radius: 9px;
      border: 1px solid rgba(255, 120, 120, 0.28); background: rgba(255, 92, 92, 0.1);
      color: #ffc2c2; font-size: 12px; line-height: 1.5; overflow-wrap: anywhere;
    }
    .spr-ghost[aria-expanded="true"] { background: rgba(0, 212, 255, 0.14); border-color: rgba(0, 212, 255, 0.36); color: #eafaff; }
    .spr-hint { margin: 0 0 6px; color: #7f9aad; font-size: 10.5px; line-height: 1.45; }
    .spr-wrap.is-min { width: auto; max-width: min(560px, calc(100vw - 24px)); }
    .spr-wrap.is-min .spr-card { padding: 8px 9px 8px 14px; border-radius: 999px; }
    .spr-wrap.is-min .spr-body, .spr-wrap.is-min .spr-doc, .spr-wrap.is-min .spr-prefetch { display: none; }
    .spr-wrap.is-min .spr-mini-text { display: inline; }
    .spr-wrap.is-min .spr-head { min-height: 26px; }
    .spr-wrap.is-min .spr-ghost { display: none; }
    .spr-fail-card { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
    .spr-fail-copy { flex: 1 1 220px; min-width: 0; display: flex; align-items: center; gap: 9px; }
    .spr-fail-msg { font-size: 12.5px; color: #ffe1e1; line-height: 1.5; }
    .spr-fail-actions { display: flex; align-items: center; gap: 6px; flex: none; }
    @media (max-width: 640px) {
      .spr-wrap { width: calc(100vw - 16px); bottom: 10px; }
      .spr-card { padding: 10px 11px; border-radius: 16px; }
      .spr-doc { display: none; }
      .spr-ghost { padding: 0 7px; font-size: 11px; }
      .spr-head-actions { gap: 2px; }
      .spr-controls { flex-wrap: wrap; gap: 8px; }
      .spr-fields { flex: 1 1 100%; margin-inline-start: 0; }
      .spr-field { flex: 1 1 0; min-width: 0; }
      .spr-field select, .spr-voice-field select { inline-size: 100%; max-inline-size: none; }
      .spr-seg { margin-inline-start: auto; }
    }
    @media (prefers-reduced-motion: reduce) {
      .spr-bars i, .spr-play, .spr-range::-webkit-slider-thumb { animation: none !important; transition: none !important; }
      .spr-play.is-loading::after { animation-duration: 1.6s; }
    }
  `;

  const ICON_PREV = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 5.5a1 1 0 0 1 1 1v11a1 1 0 1 1-2 0v-11a1 1 0 0 1 1-1Zm10.6 1.1a1 1 0 0 1 .4.8v9.2a1 1 0 0 1-1.55.84l-6.9-4.6a1 1 0 0 1 0-1.66l6.9-4.6a1 1 0 0 1 1.15.02Z"/></svg>';
  const ICON_NEXT = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17 5.5a1 1 0 0 1 1 1v11a1 1 0 1 1-2 0v-11a1 1 0 0 1 1-1ZM7.55 6.62a1 1 0 0 1 1.1.02l6.9 4.6a1 1 0 0 1 0 1.66l-6.9 4.6A1 1 0 0 1 7 16.66V7.42a1 1 0 0 1 .55-.8Z"/></svg>';
  const ICON_CHEVRON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 14 6-6 6 6"/></svg>';
  const ICON_CLOSE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  const ICON_PLAY_SMALL = '<svg class="sbi-i-play" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.3a1 1 0 0 1 1.53-.85l9.4 6.7a1 1 0 0 1 0 1.7l-9.4 6.7A1 1 0 0 1 8 18.7V5.3Z"/></svg>';
  const ICON_BARS_SMALL = '<svg class="sbi-i-bars" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="9" width="3.4" height="10" rx="1.2"/><rect x="10.3" y="5" width="3.4" height="14" rx="1.2"/><rect x="15.6" y="11" width="3.4" height="8" rx="1.2"/></svg>';

  // 段落前的播放小图标：独立 Shadow DOM 覆盖层，按文档坐标绝对定位，不修改网页正文 DOM
  const ICON_CSS = [
    ':host { all: initial; }',
    '*, *::before, *::after { box-sizing: border-box; }',
    '.sbi-layer { position: absolute; top: 0; left: 0; width: 0; height: 0; z-index: 2147483646; pointer-events: none; }',
    '.sbi-btn {',
    '  position: absolute; top: 0; left: 0; width: 22px; height: 22px; padding: 0; margin: 0;',
    '  display: inline-flex; align-items: center; justify-content: center;',
    '  border: 1px solid rgba(0, 212, 255, 0.42); border-radius: 50%;',
    '  background: rgba(8, 22, 36, 0.78); color: #8be8ff;',
    '  opacity: 0.34; cursor: pointer; pointer-events: auto; will-change: transform;',
    '  transition: opacity 0.15s ease, background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;',
    '}',
    '.sbi-btn svg { width: 12px; height: 12px; display: block; }',
    '.sbi-btn .sbi-i-bars { display: none; }',
    '.sbi-btn:hover, .sbi-btn:focus-visible { opacity: 1; background: #00d4ff; color: #02131f; border-color: #00d4ff; }',
    '.sbi-btn:focus-visible { outline: 2px solid #00d4ff; outline-offset: 2px; }',
    '.sbi-btn.is-current { opacity: 1; background: rgba(0, 212, 255, 0.92); color: #02131f; border-color: #00d4ff; }',
    '.sbi-btn.is-current .sbi-i-play { display: none; }',
    '.sbi-btn.is-current .sbi-i-bars { display: block; }',
    '@media (prefers-reduced-motion: reduce) { .sbi-btn { transition: none !important; } }'
  ].join('\n');

  let active = false;
  let material = null;
  let pageSettings = null;
  let voices = [];
  let state = null;
  let sessionLost = false;
  let restarting = false;
  let seeking = false;
  let pendingState = null;
  let sessionId = '';
  let host = null;
  let shadow = null;
  let els = {};
  let textMap = null;
  let blockRanges = [];
  let currentRange = null;
  let readRanges = [];
  let lastHighlightKey = '';
  let currentPrefetch = null;
  let minimized = false;
  let reducedMotion = false;
  let iconHost = null;
  let iconLayer = null;
  let iconButtons = [];
  let iconRanges = [];
  let iconPositions = null;
  let iconLayoutKnownHeight = 0;
  let iconLastMeasureAt = 0;
  let iconUpdateScheduled = false;
  let iconListenersBound = false;
  let lastScrollAt = 0;

  try {
    reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch (error) {
    reducedMotion = false;
  }

  const highlightSupported = typeof Highlight !== 'undefined'
    && typeof CSS !== 'undefined' && CSS
    && Boolean(CSS.highlights);

  let staleNoticeShown = false;

  /** 扩展被重新加载 / 更新后，旧内容脚本的 chrome.runtime 会失效（context invalidated）。 */
  function extensionContextDead(error) {
    try {
      if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.id) return true;
    } catch (err) {
      return true;
    }
    return /Extension context invalidated/i.test(String((error && error.message) || error || ''));
  }

  /** 旧注入的朗读条已无法与后台通信：移除僵尸界面并提示刷新，避免点了按钮毫无反应。 */
  function handleDeadContext() {
    const wasVisible = Boolean(host && host.isConnected);
    try {
      teardown();
    } catch (error) {
      // 忽略
    }
    if (wasVisible) showStaleNotice();
  }

  function showStaleNotice() {
    if (staleNoticeShown) return;
    staleNoticeShown = true;
    try {
      const container = document.createElement('div');
      container.id = `${HOST_ID}-stale`;
      container.setAttribute('data-shengyi-ui', 'true');
      const root = container.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = `
        :host { all: initial; }
        .box { position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%); z-index: 2147483647;
          width: min(560px, calc(100vw - 24px)); box-sizing: border-box; display: flex; align-items: center; gap: 12px;
          padding: 12px 14px; border-radius: 14px; border: 1px solid rgba(0, 212, 255, 0.35);
          background: rgba(7, 20, 31, 0.96); color: #e9f4fb;
          font: 13px/1.5 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; }
        .msg { flex: 1; min-width: 0; }
        button { flex: none; border: 1px solid rgba(255, 255, 255, 0.22); background: transparent; color: #e9f4fb;
          border-radius: 8px; padding: 5px 10px; font: inherit; cursor: pointer; }
        button:hover { background: rgba(255, 255, 255, 0.08); }
      `;
      const box = document.createElement('div');
      box.className = 'box';
      const msg = document.createElement('span');
      msg.className = 'msg';
      msg.textContent = '声译已更新，当前朗读条已失效。请刷新页面后重新开始朗读。';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = '知道了';
      btn.addEventListener('click', () => container.remove());
      box.append(msg, btn);
      root.append(style, box);
      (document.documentElement || document.body).append(container);
    } catch (error) {
      // 忽略提示创建失败
    }
  }

  function sendMessage(message) {
    try {
      const result = chrome.runtime.sendMessage(message);
      if (!result || typeof result.catch !== 'function') return Promise.resolve(result);
      return result.catch((error) => {
        if (extensionContextDead(error)) handleDeadContext();
        return null;
      });
    } catch (error) {
      if (extensionContextDead(error)) handleDeadContext();
      return Promise.resolve(null);
    }
  }

  function reportPageDiag(level, event, message = '', data) {
    try {
      if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.id) return;
      const result = chrome.runtime.sendMessage({
        type: 'VB_DIAG_LOG',
        entry: { t: Date.now(), level, source: 'page-reader', event, message, data }
      });
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch (error) {
      // 扩展上下文失效时忽略
    }
  }

  function currentBlockIndex() {
    const chunk = state && state.chunk;
    if (chunk && Number.isInteger(chunk.blockIndex) && chunk.blockIndex >= 0) return chunk.blockIndex;
    return 0;
  }

  /** 会话已失效（后台已无会话）：把朗读条从「正在朗读」切回可重新开始的状态，不留下假播放状态。 */
  function markSessionLost(message) {
    sessionLost = true;
    if (!state) return;
    state = {
      ...state,
      playing: false,
      loading: false,
      finished: false,
      error: message || '原文朗读会话已结束，点击播放可重新开始。'
    };
    updateUiFromState();
  }

  async function restartReading(blockIndex) {
    if (restarting) return null;
    restarting = true;
    try {
      const index = Number.isInteger(blockIndex) && blockIndex > 0 ? blockIndex : 0;
      reportPageDiag('info', 'player_restart', '', { blockIndex: index });
      const result = await sendMessage({ type: 'VB_PAGE_REQUEST', action: 'restart', blockIndex: index });
      if (!result || result.ok === false) {
        const message = (result && result.message) || '无法重新开始朗读，请重新点击扩展图标。';
        reportPageDiag('warn', 'player_restart_failed', message, { blockIndex: index });
        markSessionLost(message);
      }
      return result;
    } finally {
      restarting = false;
    }
  }

  /** 从某个段落开始朗读；若后台会话已结束，则直接从这一段重建会话。 */
  function playFromBlock(blockIndex) {
    if (sessionLost) {
      restartReading(blockIndex);
      return;
    }
    requestPlayer('startFromBlock', { blockIndex }).then((result) => {
      if (result && result.ok === false && result.code === 'NO_SESSION') restartReading(blockIndex);
    });
  }

  function requestPlayer(op, payload = {}) {
    return sendMessage({ type: 'VB_PAGE_REQUEST', action: 'player', op, ...payload }).then((result) => {
      if (!result || result.ok === false) {
        const message = (result && result.message) || '后台没有响应，请稍后重试';
        reportPageDiag('warn', 'player_request_failed', message, { op });
        if (result && result.code === 'NO_SESSION') {
          markSessionLost(message);
        } else {
          showUiError(message);
        }
      }
      return result;
    });
  }

  function compactOf(text) {
    return String(text || '').replace(/[\s\u200b-\u200d\ufeff]+/g, '');
  }

  // -------------------------------------------------------------------------
  // 文本节点映射：把页面可见文字压成紧凑串，定位每个段落 / 句子对应的 Range
  // -------------------------------------------------------------------------
  function buildTextMap() {
    if (!document.body) return null;
    const chars = [];
    const nodes = [];
    const offsets = [];
    const nodeStarts = new Map();
    const skipSelector = 'script,style,noscript,template,textarea,input,select,option,button,svg,canvas,iframe,math,audio,video,object,embed,[aria-hidden="true"],[hidden],#shengyi-page-reader';
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const value = node.nodeValue;
        if (!value || !value.trim()) return NodeFilter.FILTER_REJECT;
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent.closest(skipSelector)) return NodeFilter.FILTER_REJECT;
        try {
          if (typeof parent.checkVisibility === 'function') {
            if (!parent.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true })) return NodeFilter.FILTER_REJECT;
          } else {
            const style = getComputedStyle(parent);
            if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return NodeFilter.FILTER_REJECT;
          }
        } catch (error) {
          // 无法判断可见性时不跳过，尽量保留原文映射
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });

    let node;
    while ((node = walker.nextNode())) {
      const value = node.nodeValue || '';
      let hasMapped = false;
      for (let i = 0; i < value.length; i += 1) {
        const ch = value[i];
        if (/[\s\u200b-\u200d\ufeff]/.test(ch)) continue;
        if (!hasMapped) {
          nodeStarts.set(node, chars.length);
          hasMapped = true;
        }
        chars.push(ch);
        nodes.push(node);
        offsets.push(i);
      }
    }
    return { compact: chars.join(''), nodes, offsets, nodeStarts };
  }

  function buildBlockRanges() {
    textMap = buildTextMap();
    blockRanges = [];
    if (!textMap || !material || !Array.isArray(material.blocks)) return;
    let cursor = 0;
    material.blocks.forEach((block) => {
      const compact = compactOf(block && block.text);
      if (!compact || !textMap.compact) {
        blockRanges.push(null);
        return;
      }
      let index = textMap.compact.indexOf(compact, cursor);
      if (index === -1) index = textMap.compact.indexOf(compact);
      if (index === -1) {
        blockRanges.push(null);
        return;
      }
      blockRanges.push({ start: index, end: index + compact.length });
      if (index >= cursor) cursor = index + compact.length;
    });
  }

  function rangeForChunk(chunk) {
    if (!textMap || !chunk) return null;
    const blockIndex = Number(chunk.blockIndex);
    if (!Number.isInteger(blockIndex) || blockIndex < 0 || blockIndex >= blockRanges.length) return null;
    const block = blockRanges[blockIndex];
    if (!block) return null;
    const compact = compactOf(chunk.text);
    if (!compact) return null;
    const relative = textMap.compact.slice(block.start, block.end).indexOf(compact);
    if (relative === -1) return null;
    const start = block.start + relative;
    const end = start + compact.length;
    if (end > textMap.nodes.length) return null;
    try {
      const range = document.createRange();
      range.setStart(textMap.nodes[start], textMap.offsets[start]);
      range.setEnd(textMap.nodes[end - 1], textMap.offsets[end - 1] + 1);
      return range;
    } catch (error) {
      return null;
    }
  }

  function scrollRangeIntoView(range) {
    if (!range) return;
    try {
      const rect = range.getBoundingClientRect();
      const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 800;
      const topLimit = 76;
      const bottomLimit = viewportHeight - 190;
      if (rect.top >= topLimit && rect.bottom <= bottomLimit && rect.height > 0) return;
      const container = range.startContainer;
      const element = container && container.nodeType === Node.ELEMENT_NODE ? container : container && container.parentElement;
      if (!element || typeof element.scrollIntoView !== 'function') return;
      element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: reducedMotion ? 'auto' : 'smooth' });
    } catch (error) {
      // 忽略滚动异常
    }
  }

  function clearHighlights() {
    if (highlightSupported) {
      try {
        CSS.highlights.delete('shengyi-current');
        CSS.highlights.delete('shengyi-read');
      } catch (error) {
        // 忽略
      }
    }
    currentRange = null;
    readRanges = [];
    lastHighlightKey = '';
  }

  function updateHighlight() {
    if (!active || !state || !state.chunk) {
      clearHighlights();
      return;
    }
    if (!highlightSupported) return;
    const chunk = state.chunk;
    const key = `${state.granularity || 'paragraph'}|${chunk.blockIndex}|${chunk.sentenceIndex ?? ''}|${chunk.text}`;
    if (key === lastHighlightKey && currentRange) return;

    const range = rangeForChunk(chunk);
    if (!range) {
      // 段落文字可能在页面上被拆碎或尚未加载，保留已有高亮避免闪烁。
      return;
    }
    lastHighlightKey = key;
    if (currentRange) {
      readRanges.push(currentRange);
      while (readRanges.length > MAX_READ_RANGES) readRanges.shift();
    }
    currentRange = range;
    try {
      CSS.highlights.set('shengyi-current', new Highlight(range));
      if (readRanges.length) CSS.highlights.set('shengyi-read', new Highlight(...readRanges));
      else CSS.highlights.delete('shengyi-read');
    } catch (error) {
      // 浏览器不支持时退化为仅显示朗读条
    }
    scrollRangeIntoView(range);
  }

  // -------------------------------------------------------------------------
  // 朗读条界面（Shadow DOM 隔离样式，不污染网页）
  // -------------------------------------------------------------------------
  function applyShadowStyle(root) {
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(SHADOW_CSS);
      root.adoptedStyleSheets = [sheet];
    } catch (error) {
      const style = document.createElement('style');
      style.textContent = SHADOW_CSS;
      root.append(style);
    }
  }

  function optionsForRate(rate) {
    const list = RATE_OPTIONS.slice();
    if (!list.some((value) => Math.abs(value - rate) < 1e-9)) list.push(rate);
    list.sort((a, b) => a - b);
    return list;
  }

  function populateRateSelect(rate) {
    if (!els.rate) return;
    const value = Math.max(0.5, Math.min(2, Number(rate) || 1));
    if (!els.rate.options.length) {
      optionsForRate(1).forEach((item) => {
        const option = document.createElement('option');
        option.value = String(item);
        option.textContent = `${item.toFixed(2)}×`;
        els.rate.append(option);
      });
    }
    const exact = String(value);
    if (!Array.from(els.rate.options).some((option) => Math.abs(Number(option.value) - value) < 1e-9)) {
      const option = document.createElement('option');
      option.value = exact;
      option.textContent = `${value.toFixed(2)}×`;
      els.rate.append(option);
    }
    const closest = Array.from(els.rate.options).reduce((best, option) => (
      Math.abs(Number(option.value) - value) < Math.abs(Number(best.value) - value) ? option : best
    ), els.rate.options[0]);
    els.rate.value = closest ? closest.value : exact;
  }

  function populateVoiceSelect(voiceId) {
    if (!els.voice) return;
    if (!els.voice.options.length) {
      const seen = new Set();
      voices.forEach((voice) => {
        if (!voice || !voice.id || seen.has(voice.id)) return;
        seen.add(voice.id);
        const option = document.createElement('option');
        option.value = voice.id;
        option.textContent = voice.label || voice.id;
        els.voice.append(option);
      });
    }
    if (voiceId && !Array.from(els.voice.options).some((option) => option.value === voiceId)) {
      const option = document.createElement('option');
      option.value = voiceId;
      option.textContent = voiceId;
      els.voice.append(option);
    }
    if (voiceId) els.voice.value = voiceId;
  }

  function ensureUi() {
    if (host && host.isConnected) return;
    // 扩展更新 / 重载后旧内容脚本的朗读条、图标层、失效提示可能还留在页面里：
    // 新建前先清理不属于当前实例的旧界面，避免僵尸条叠在新条上或挡住点击。
    try {
      document.querySelectorAll(`[data-shengyi-ui="true"], #${HOST_ID}, #${ICON_HOST_ID}`).forEach((el) => {
        if (el !== host && el !== iconHost) el.remove();
      });
    } catch (error) {
      // 忽略清理失败
    }
    const container = document.createElement('div');
    container.id = HOST_ID;
    container.setAttribute('data-shengyi-ui', 'true');
    shadow = container.attachShadow({ mode: 'open' });
    applyShadowStyle(shadow);

    const wrap = document.createElement('div');
    wrap.className = 'spr-wrap';
    wrap.innerHTML = `
      <div class="spr-card" role="region" aria-label="声译原文朗读">
        <div class="spr-head">
          <div class="spr-brand">
            <span class="spr-bars" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
            <span class="spr-name">原文朗读</span>
            <span class="spr-doc" id="spr-doc"></span>
            <span class="spr-mini-text" id="spr-mini-text"></span>
          </div>
          <div class="spr-head-actions">
            <span class="spr-prefetch" id="spr-prefetch" hidden></span>
            <button type="button" class="spr-ghost" id="spr-settings" title="插件设置：默认音色、分语言语速、翻译模型、Notion、缓存" aria-label="打开插件设置">设置</button>
            <button type="button" class="spr-ghost" id="spr-side" title="打开侧边栏（翻译 / 设置 / 摘抄）">侧栏</button>
            <button type="button" class="spr-icon" id="spr-min" aria-label="收起朗读条" aria-expanded="true" title="收起朗读条">${ICON_CHEVRON}</button>
            <button type="button" class="spr-icon spr-close" id="spr-close" aria-label="结束原文朗读" title="结束原文朗读">${ICON_CLOSE}</button>
          </div>
        </div>
        <div class="spr-body">
          <div class="spr-info">
            <span class="spr-status" id="spr-status" role="status" aria-live="polite">正在准备…</span>
            <span class="spr-count" id="spr-count"></span>
          </div>
          <div class="spr-progress">
            <input type="range" class="spr-range" id="spr-seek" min="0" max="100" step="1" value="0" aria-label="朗读进度">
          </div>
          <p class="spr-hint" id="spr-hint">点段落前的播放小图标，或直接点击段落，从这一段开始朗读</p>
          <div class="spr-controls">
            <div class="spr-transport" role="group" aria-label="播放控制">
              <button type="button" class="spr-icon" id="spr-prev" aria-label="上一段" title="上一段">${ICON_PREV}</button>
              <button type="button" class="spr-play" id="spr-play" aria-label="开始朗读" title="播放 / 暂停">
                <span class="spr-play-icon" aria-hidden="true">
                  <svg class="spr-i-play" viewBox="0 0 24 24"><path d="M8 5.3a1 1 0 0 1 1.53-.85l9.4 6.7a1 1 0 0 1 0 1.7l-9.4 6.7A1 1 0 0 1 8 18.7V5.3Z"/></svg>
                  <svg class="spr-i-pause" viewBox="0 0 24 24"><rect x="6.8" y="5.2" width="3.8" height="13.6" rx="1.3"/><rect x="13.4" y="5.2" width="3.8" height="13.6" rx="1.3"/></svg>
                </span>
              </button>
              <button type="button" class="spr-icon" id="spr-next" aria-label="下一段" title="下一段">${ICON_NEXT}</button>
            </div>
            <div class="spr-seg" id="spr-mode" role="group" aria-label="朗读模式">
              <button type="button" data-gran="paragraph" aria-pressed="false">按段</button>
              <button type="button" data-gran="sentence" aria-pressed="false">逐句</button>
            </div>
            <div class="spr-fields">
              <label class="spr-field"><span>语速</span><select id="spr-rate" aria-label="朗读语速"></select></label>
              <label class="spr-field spr-voice-field"><span>音色</span><select id="spr-voice" aria-label="朗读音色"></select></label>
            </div>
          </div>
          <div class="spr-error" id="spr-error" hidden></div>
        </div>
      </div>
    `;
    shadow.append(wrap);
    const root = (document.documentElement || document.body);
    root.append(container);
    host = container;

    els = {
      wrap,
      doc: wrap.querySelector('#spr-doc'),
      miniText: wrap.querySelector('#spr-mini-text'),
      prefetch: wrap.querySelector('#spr-prefetch'),
      hint: wrap.querySelector('#spr-hint'),
      settings: wrap.querySelector('#spr-settings'),
      side: wrap.querySelector('#spr-side'),
      min: wrap.querySelector('#spr-min'),
      close: wrap.querySelector('#spr-close'),
      status: wrap.querySelector('#spr-status'),
      count: wrap.querySelector('#spr-count'),
      seek: wrap.querySelector('#spr-seek'),
      prev: wrap.querySelector('#spr-prev'),
      play: wrap.querySelector('#spr-play'),
      next: wrap.querySelector('#spr-next'),
      mode: wrap.querySelector('#spr-mode'),
      rate: wrap.querySelector('#spr-rate'),
      voice: wrap.querySelector('#spr-voice'),
      error: wrap.querySelector('#spr-error')
    };

    els.play.addEventListener('click', () => {
      if (sessionLost) {
        restartReading(currentBlockIndex());
        return;
      }
      requestPlayer('toggle').then((result) => {
        if (result && result.ok === false && result.code === 'NO_SESSION') restartReading(currentBlockIndex());
      });
    });
    els.prev.addEventListener('click', () => requestPlayer('prev'));
    els.next.addEventListener('click', () => requestPlayer('next'));
    els.close.addEventListener('click', () => {
      sendMessage({ type: 'VB_PAGE_REQUEST', action: 'player', op: 'stop' });
      teardown();
    });
    els.side.addEventListener('click', async () => {
      const result = await sendMessage({ type: 'VB_PAGE_REQUEST', action: 'openSidePanel' });
      if (result && result.ok === false) {
        showUiError(result.message || '无法自动打开侧边栏，请右键扩展图标后选择打开侧边栏。');
      }
    });
    els.settings.addEventListener('click', async () => {
      const result = await sendMessage({ type: 'VB_PAGE_REQUEST', action: 'openSettings' });
      if (result && result.ok === false) {
        showUiError(result.message || '无法打开设置窗口，请在 chrome://extensions 的声译详情里点「扩展程序选项」。');
      }
    });
    els.min.addEventListener('click', () => setMinimized(!minimized));
    els.mode.querySelectorAll('button').forEach((button) => {
      button.addEventListener('click', () => {
        if (!state || button.dataset.gran === state.granularity) return;
        requestPlayer('setGranularity', { granularity: button.dataset.gran });
      });
    });
    els.rate.addEventListener('change', () => {
      requestPlayer('setRate', { rate: Number(els.rate.value) });
    });
    els.voice.addEventListener('change', () => {
      if (els.voice.value) requestPlayer('setVoice', { voice: els.voice.value });
    });
    const cancelSeek = () => {
      if (!seeking) return;
      seeking = false;
      updateUiFromState();
    };
    els.seek.addEventListener('pointercancel', cancelSeek);
    els.seek.addEventListener('blur', cancelSeek);
    els.seek.addEventListener('input', () => {
      seeking = true;
      const total = state ? Number(state.total) || 0 : 0;
      const idx = Number(els.seek.value);
      setSeekFill(total > 1 ? 100 * idx / (total - 1) : 0);
      if (total) {
        const word = (state && state.granularity === 'sentence') ? '句' : '段';
        els.seek.setAttribute('aria-valuetext', `第 ${idx + 1} ${word}，共 ${total} ${word}`);
        els.count.textContent = `第 ${idx + 1} / ${total} ${word}`;
      }
    });
    els.seek.addEventListener('change', () => {
      seeking = false;
      const total = state ? Number(state.total) || 0 : 0;
      if (total <= 1) return;
      const idx = Number(els.seek.value);
      const autoplay = Boolean(state && (state.playing || state.loading));
      requestPlayer('seek', { index: idx, autoplay });
    });

    if (material) {
      els.doc.textContent = material.title || '';
      els.doc.title = material.title || '';
    }
    if (state) updateUiFromState();
    if (currentPrefetch) updatePrefetchChip();
  }

  function setMinimized(value) {
    minimized = Boolean(value);
    if (!els.wrap) return;
    els.wrap.classList.toggle('is-min', minimized);
    els.min.setAttribute('aria-expanded', minimized ? 'false' : 'true');
    els.min.setAttribute('aria-label', minimized ? '展开朗读条' : '收起朗读条');
    els.min.title = minimized ? '展开朗读条' : '收起朗读条';
    els.min.style.transform = minimized ? 'rotate(180deg)' : '';
    updateMiniText();
  }

  function updateMiniText() {
    if (!els.miniText) return;
    const word = state && state.granularity === 'sentence' ? '句' : '段';
    const total = state ? Number(state.total) || 0 : 0;
    const idx = state && Number.isInteger(state.currentIndex) ? state.currentIndex : 0;
    const status = els.status ? els.status.textContent : '';
    els.miniText.textContent = total ? `${status} · 第 ${idx + 1} / ${total} ${word}` : status;
  }

  function setSeekFill(percent) {
    if (!els.seek) return;
    const value = Math.max(0, Math.min(100, Number(percent) || 0));
    els.seek.style.setProperty('--fill', `${value}%`);
  }

  function showUiError(message) {
    if (!els.error) return;
    if (!message) {
      els.error.hidden = true;
      els.error.textContent = '';
      return;
    }
    els.error.hidden = false;
    els.error.textContent = message;
  }

  function describeState(next) {
    if (!next) return '正在准备…';
    if (next.error) return next.error;
    if (next.loading) return '正在合成语音…';
    if (next.playing) return '正在朗读';
    if (next.finished) return '已读完';
    if (next.hasStarted) return '已暂停';
    return next.total ? '已就绪，点击播放开始听' : '正在准备…';
  }

  function updatePrefetchChip() {
    if (!els.prefetch) return;
    const job = currentPrefetch;
    if (!job || !job.total) {
      els.prefetch.hidden = true;
      return;
    }
    const skipped = Array.isArray(job.skippedKeys) ? job.skippedKeys.length : 0;
    const skippedNote = skipped ? `；有 ${skipped} 段无法合成已跳过` : '';
    if (job.status === 'running') {
      els.prefetch.hidden = false;
      els.prefetch.textContent = `预存 ${Math.min(job.total, job.done || 0)}/${job.total}`;
      els.prefetch.title = `后台正在分段预朗诵整篇，之后播放无需等待合成${skippedNote}`;
    } else if (job.status === 'done') {
      els.prefetch.hidden = false;
      els.prefetch.textContent = skipped ? `已预存 · 跳过 ${skipped}` : '已预存';
      els.prefetch.title = skipped
        ? `其余语音已缓存到本机${skippedNote}`
        : '整篇语音已缓存到本机';
    } else if (job.status === 'waiting') {
      els.prefetch.hidden = false;
      els.prefetch.textContent = `重试中 ${Number(job.retryRound) || 1}`;
      els.prefetch.title = `预存暂时中断：${job.error || '网络波动'}；会自动重试（语音桥恢复后立即继续），已缓存 ${Math.min(job.total, job.done || 0)}/${job.total}`;
    } else if (job.status === 'error') {
      els.prefetch.hidden = false;
      els.prefetch.textContent = '预存中断';
      els.prefetch.title = `${job.error || '后台预朗诵中断'}；重新加载页面或再次朗读可自动重试`;
    } else {
      els.prefetch.hidden = true;
    }
  }

  function updateUiFromState() {
    if (!els.wrap || !state) return;
    const granularity = state.granularity === 'sentence' ? 'sentence' : 'paragraph';
    const word = granularity === 'sentence' ? '句' : '段';
    const total = Math.max(0, Number(state.total) || 0);
    const index = Math.max(0, Math.min(total ? total - 1 : 0, Number.isInteger(state.currentIndex) ? state.currentIndex : 0));

    if (material) {
      els.doc.textContent = material.title || '';
      els.doc.title = material.title || '';
    }

    els.wrap.classList.toggle('is-playing', Boolean(state.playing && !state.loading));
    const statusText = describeState(state);
    els.status.textContent = statusText;
    els.status.dataset.tone = state.error ? 'error' : (state.playing || state.loading ? 'live' : '');

    if (Number(els.seek.max) !== Math.max(0, total - 1)) seeking = false;
    if (!seeking) {
      els.count.textContent = total ? `第 ${index + 1} / ${total} ${word}` : '';
      els.seek.disabled = total <= 1;
      els.seek.max = String(Math.max(0, total - 1));
      els.seek.value = String(index);
      els.seek.setAttribute('aria-valuetext', total ? `第 ${index + 1} ${word}，共 ${total} ${word}` : '暂无内容');
      setSeekFill(total && state.finished ? 100 : total > 1 ? 100 * index / (total - 1) : 0);
    }

    const loading = Boolean(state.loading);
    const playing = Boolean(state.playing && !loading);
    els.play.disabled = total === 0;
    els.play.classList.toggle('is-loading', loading);
    els.play.classList.toggle('is-playing', playing);
    const playLabel = loading ? '正在合成语音' : playing ? '暂停朗读' : state.finished ? '重新朗读' : '开始朗读';
    els.play.setAttribute('aria-label', playLabel);
    els.play.title = '播放 / 暂停';

    els.prev.disabled = total <= 1 || index <= 0;
    els.prev.setAttribute('aria-label', `上一${word}`);
    els.prev.title = `上一${word}`;
    els.next.disabled = total <= 1 || index >= total - 1;
    els.next.setAttribute('aria-label', `下一${word}`);
    els.next.title = `下一${word}`;

    els.mode.querySelectorAll('button').forEach((button) => {
      const activeMode = button.dataset.gran === granularity;
      button.classList.toggle('is-active', activeMode);
      button.setAttribute('aria-pressed', activeMode ? 'true' : 'false');
    });
    if (Array.from(els.mode.querySelectorAll('button')).every((button) => button.disabled)) {
      // 保持按钮可用；仅在初始化前禁用样式由状态控制
    }

    populateRateSelect(state.rate);
    populateVoiceSelect(state.voice);

    if (state.error) {
      showUiError(state.error);
    } else {
      showUiError(null);
    }
    updateMiniText();
    updateBlockIconActive();
  }

  // -------------------------------------------------------------------------
  // 段落前的播放小图标（独立 Shadow DOM 覆盖层，不修改正文 DOM）
  // -------------------------------------------------------------------------
  function ensureIconLayer() {
    if (iconHost && iconHost.isConnected) return;
    const container = document.createElement('div');
    container.id = ICON_HOST_ID;
    container.setAttribute('data-shengyi-ui', 'true');
    const root = container.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = ICON_CSS;
    const layer = document.createElement('div');
    layer.className = 'sbi-layer';
    root.append(style, layer);
    (document.documentElement || document.body).append(container);
    iconHost = container;
    iconLayer = layer;
    if (!iconListenersBound) {
      iconListenersBound = true;
      // capture 捕获嵌套容器的滚动；passive 不阻塞滚动
      window.addEventListener('scroll', onReaderScroll, { passive: true, capture: true });
      window.addEventListener('resize', onReaderResize, { passive: true });
      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(() => {
          if (!iconListenersBound) return;
          iconPositions = null;
          scheduleIconUpdate();
        }).catch(() => {});
      }
    }
  }

  /** 用户滚动页面：记录滚动时间（避免滚动途中误触点击跳段），图标位置用缓存坐标轻量更新。 */
  function onReaderScroll() {
    lastScrollAt = Date.now();
    scheduleIconUpdate();
  }

  function onReaderResize() {
    iconPositions = null;
    scheduleIconUpdate();
  }

  function destroyIconLayer() {
    if (iconListenersBound) {
      iconListenersBound = false;
      window.removeEventListener('scroll', onReaderScroll, { capture: true });
      window.removeEventListener('resize', onReaderResize);
    }
    if (iconHost) {
      try {
        iconHost.remove();
      } catch (error) {
        // 忽略
      }
    }
    iconHost = null;
    iconLayer = null;
    iconButtons = [];
    iconRanges = [];
    iconPositions = null;
    iconLayoutKnownHeight = 0;
    iconLastMeasureAt = 0;
    iconUpdateScheduled = false;
  }

  /** 段落首行在视口中的位置（用 Range 取第一行的真实矩形，兼容居中 / 缩进排版）。 */
  function blockFirstLineRect(index) {
    const block = blockRanges[index];
    if (!block || !textMap) return null;
    const startIdx = block.start;
    const endIdx = Math.min(block.start + 1, block.end - 1);
    if (endIdx < startIdx || !textMap.nodes[startIdx] || !textMap.nodes[endIdx]) return null;
    try {
      let range = iconRanges[index];
      if (!range) {
        range = document.createRange();
        range.setStart(textMap.nodes[startIdx], textMap.offsets[startIdx]);
        range.setEnd(textMap.nodes[endIdx], textMap.offsets[endIdx] + 1);
        iconRanges[index] = range;
      }
      const rects = range.getClientRects();
      const rect = rects && rects.length ? rects[0] : range.getBoundingClientRect();
      if (!rect || (!rect.width && !rect.height)) return null;
      return rect;
    } catch (error) {
      iconRanges[index] = null;
      return null;
    }
  }

  /**
   * 测量每个段落首行的文档坐标（只在排版变化时做一次）。
   * 位置用「文本左侧、段落首行垂直居中」的文档坐标（与滚动无关）；
   * 之后滚动页面只需按缓存坐标判断是否在视口附近，避免每帧对几百个段落做 Range 布局测量。
   */
  function measureIconPositions() {
    const scrollX = window.scrollX || window.pageXOffset || 0;
    const scrollY = window.scrollY || window.pageYOffset || 0;
    const positions = new Array(iconButtons.length).fill(null);
    for (let i = 0; i < iconButtons.length; i += 1) {
      if (!iconButtons[i]) continue;
      const rect = blockFirstLineRect(i);
      if (!rect || (!rect.width && !rect.height)) continue;
      const textLeft = rect.left + scrollX;
      const preferred = textLeft - ICON_SIZE - 6;
      let x;
      if (preferred >= 0) x = preferred;
      else if (textLeft >= ICON_SIZE + 2) x = 0;
      else x = textLeft + 4;
      const y = rect.top + scrollY + Math.max(0, (rect.height - ICON_SIZE) / 2);
      positions[i] = { x, y };
    }
    iconPositions = positions;
    iconLastMeasureAt = Date.now();
    try {
      iconLayoutKnownHeight = document.documentElement.scrollHeight || 0;
    } catch (error) {
      iconLayoutKnownHeight = 0;
    }
  }

  function positionBlockIcons() {
    if (!active || !iconLayer || !iconButtons.length) return;
    const now = Date.now();
    // 图片 / 懒加载内容可能改变排版：低频校验文档总高度，变了才重新测量（滚动本身不再触发强制布局）。
    if (iconPositions && now - iconLastMeasureAt > 2000) {
      let height = 0;
      try {
        height = document.documentElement.scrollHeight || 0;
      } catch (error) {
        height = 0;
      }
      if (height && height !== iconLayoutKnownHeight) measureIconPositions();
      else iconLastMeasureAt = now;
    }
    if (!iconPositions) measureIconPositions();
    if (!iconPositions) return;
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 800;
    const scrollY = window.scrollY || window.pageYOffset || 0;
    for (let i = 0; i < iconButtons.length; i += 1) {
      const button = iconButtons[i];
      if (!button) continue;
      const pos = iconPositions[i];
      // 离视口太远的段落不参与定位，滚动回来时再显示
      if (!pos || pos.y + ICON_SIZE < scrollY - 120 || pos.y > scrollY + viewportHeight + 120) {
        if (button.style.display !== 'none') button.style.display = 'none';
        continue;
      }
      const transform = `translate(${Math.round(pos.x)}px, ${Math.round(pos.y)}px)`;
      if (button.style.display === 'none') button.style.display = '';
      if (button.style.transform !== transform) button.style.transform = transform;
    }
  }

  function scheduleIconUpdate() {
    if (!active || iconUpdateScheduled) return;
    iconUpdateScheduled = true;
    window.requestAnimationFrame(() => {
      iconUpdateScheduled = false;
      positionBlockIcons();
    });
  }

  function updateBlockIconActive() {
    const activeBlock = state && state.chunk ? Number(state.chunk.blockIndex) : -1;
    for (let i = 0; i < iconButtons.length; i += 1) {
      const button = iconButtons[i];
      if (!button) continue;
      const current = i === activeBlock;
      button.classList.toggle('is-current', current);
      button.setAttribute('aria-current', current ? 'true' : 'false');
    }
  }

  function renderBlockIcons() {
    ensureIconLayer();
    iconRanges = [];
    const blocks = material && Array.isArray(material.blocks) ? material.blocks : [];
    const fragment = document.createDocumentFragment();
    iconButtons = blocks.map((block, index) => {
      if (!blockRanges[index]) return null;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'sbi-btn';
      button.dataset.blockIndex = String(index);
      // 不进入页面 Tab 顺序，避免给长文章插入几百个焦点停靠点
      button.tabIndex = -1;
      const preview = String((block && block.text) || '').replace(/\s+/g, ' ').trim();
      button.title = `从第 ${index + 1} 段开始朗读${preview ? `：${preview.length > 40 ? `${preview.slice(0, 40)}…` : preview}` : ''}`;
      button.setAttribute('aria-label', `从第 ${index + 1} 段开始朗读`);
      button.innerHTML = ICON_PLAY_SMALL + ICON_BARS_SMALL;
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!active) return;
        playFromBlock(index);
      });
      fragment.append(button);
      return button;
    });
    iconLayer.replaceChildren(fragment);
    iconPositions = null;
    updateBlockIconActive();
    positionBlockIcons();
    // 图片、字体等延迟加载会改变排版：稍后再补两次测量与定位
    window.setTimeout(() => {
      if (!active || !iconLayer) return;
      iconPositions = null;
      positionBlockIcons();
    }, 400);
    window.setTimeout(() => {
      if (!active || !iconLayer) return;
      iconPositions = null;
      positionBlockIcons();
    }, 1600);
  }

  /** 段落整体在视口中的范围（合并该段所有行），用于判断「用户正在看哪一段」。 */
  function blockFullRect(index) {
    const block = blockRanges[index];
    if (!block || !textMap) return null;
    const startIdx = block.start;
    const endIdx = block.end - 1;
    if (endIdx < startIdx || !textMap.nodes[startIdx] || !textMap.nodes[endIdx]) return null;
    try {
      const range = document.createRange();
      range.setStart(textMap.nodes[startIdx], textMap.offsets[startIdx]);
      range.setEnd(textMap.nodes[endIdx], textMap.offsets[endIdx] + 1);
      const rect = range.getBoundingClientRect();
      if (!rect || (!rect.width && !rect.height)) return null;
      return rect;
    } catch (error) {
      return null;
    }
  }

  /**
   * 用户「正在看」的段落下标：取视口里最靠上的、真正露出内容的段落。
   * - 用段落整体范围判断，长段落首行已滚出视口时仍然算它；
   * - 顶部只露出一条边（可见高度不足 MIN_VISIBLE）时跳过，避免选到已经读过的上一段；
   * - 视口里没有任何段落时，退回视口下方第一个段落。
   */
  const MIN_VISIBLE = 40;

  function firstVisibleBlockIndex() {
    if (!active || !blockRanges.length) return null;
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 800;
    let fallback = null;
    for (let i = 0; i < blockRanges.length; i += 1) {
      const rect = blockFullRect(i);
      if (!rect) continue;
      if (rect.top >= viewportHeight) {
        if (fallback === null) fallback = i;
        continue;
      }
      if (rect.bottom <= 0) continue;
      // 段落的开头就在视口里 → 就是它；只有尾巴在顶部露出一条边 → 视为已经读过，继续找下一段
      const visible = Math.min(rect.bottom, viewportHeight) - Math.max(rect.top, 0);
      if (rect.top >= 0 || visible >= MIN_VISIBLE) return i;
    }
    return fallback;
  }

  // -------------------------------------------------------------------------
  // 点击原文任意段落：从该段落开始朗读
  // -------------------------------------------------------------------------
  let pointerDownAt = null;

  function compactPositionAtPoint(x, y) {
    if (!textMap || !textMap.nodeStarts) return null;
    let range = null;
    try {
      if (typeof document.caretRangeFromPoint === 'function') {
        range = document.caretRangeFromPoint(x, y);
      } else if (typeof document.caretPositionFromPoint === 'function') {
        const position = document.caretPositionFromPoint(x, y);
        if (position) {
          range = document.createRange();
          range.setStart(position.offsetNode, position.offset);
        }
      }
    } catch (error) {
      range = null;
    }
    if (!range || !range.startContainer || range.startContainer.nodeType !== Node.TEXT_NODE) return null;
    const node = range.startContainer;
    if (!textMap.nodeStarts.has(node)) return null;
    const value = node.nodeValue || '';
    const limit = Math.max(0, Math.min(Number(range.startOffset) || 0, value.length));
    let offset = 0;
    for (let i = 0; i < limit; i += 1) {
      if (!/[\s\u200b-\u200d\ufeff]/.test(value[i])) offset += 1;
    }
    return textMap.nodeStarts.get(node) + offset;
  }

  function blockIndexAtPoint(x, y) {
    const position = compactPositionAtPoint(x, y);
    if (position === null) return null;
    let last = null;
    for (let i = 0; i < blockRanges.length; i += 1) {
      const block = blockRanges[i];
      if (!block) continue;
      if (position >= block.start && position < block.end) return i;
      if (position < block.start) return i;
      last = i;
    }
    return last;
  }

  function onReaderPointerDown(event) {
    if (!active) return;
    pointerDownAt = { x: event.clientX, y: event.clientY };
  }

  function onReaderPageClick(event) {
    if (!active || !state || !textMap || event.detail > 1) return;
    // 滚轮 / 触控板滚动过程中产生的误触点击（轻点、松手抖动）不当作「从这段开始朗读」，
    // 避免滑动页面时突然跳段或打断正在进行的朗读。
    if (Date.now() - lastScrollAt < 300) return;
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    if (host && (path.includes(host) || event.target === host)) return;
    if (iconHost && (path.includes(iconHost) || event.target === iconHost)) return;
    if (pointerDownAt) {
      const moved = Math.hypot(event.clientX - pointerDownAt.x, event.clientY - pointerDownAt.y);
      pointerDownAt = null;
      if (moved > 6) return; // 拖选文字时不触发跳转
    }
    const target = event.target instanceof Element ? event.target : null;
    if (target && target.closest('a,button,input,textarea,select,label,summary,[role="button"],[contenteditable="true"]')) return;
    const selection = window.getSelection ? window.getSelection() : null;
    if (selection && !selection.isCollapsed && selection.toString().trim()) return;
    const blockIndex = blockIndexAtPoint(event.clientX, event.clientY);
    if (blockIndex === null || blockIndex === undefined) return;
    playFromBlock(blockIndex);
  }

  // -------------------------------------------------------------------------
  // 状态与消息
  // -------------------------------------------------------------------------
  function applyState(next) {
    if (!next || typeof next !== 'object') return;
    if (!active) {
      pendingState = next;
      return;
    }
    if (next.active === false) {
      if (!next.sessionId || !sessionId || next.sessionId === sessionId) teardown();
      return;
    }
    if (next.sessionId && sessionId && next.sessionId !== sessionId) return;
    if (next.sessionId && !sessionId) sessionId = next.sessionId;
    sessionLost = false;
    state = next;
    updateHighlight();
    updateUiFromState();
  }

  function initPageReader(message) {
    teardown();
    material = message.material && typeof message.material === 'object' ? message.material : { blocks: [], title: '' };
    pageSettings = message.settings && typeof message.settings === 'object' ? message.settings : {};
    voices = Array.isArray(message.voices) ? message.voices : [];
    sessionId = String(message.sessionId || '');
    currentPrefetch = message.prefetch || null;
    active = true;
    minimized = false;
    buildBlockRanges();
    ensureUi();
    renderBlockIcons();
    currentRange = null;
    readRanges = [];
    lastHighlightKey = '';
    if (message.deferState) {
      // 起始段落由 Service Worker 决定（默认从视口内正在展示的段落起播）：
      // 此时先不应用任何状态，否则页面会被滚动到第 1 段，之后的「可见段落」查询就失效了。
      pendingState = null;
    } else if (message.state) {
      applyState(message.state);
    } else if (pendingState) {
      const queued = pendingState;
      pendingState = null;
      applyState(queued);
    } else {
      sendMessage({ type: 'VB_PAGE_REQUEST', action: 'getState' }).then((result) => {
        if (result && result.state) applyState(result.state);
      });
    }
    if (currentPrefetch) updatePrefetchChip();
  }

  function teardown() {
    active = false;
    material = null;
    pageSettings = null;
    voices = [];
    state = null;
    sessionLost = false;
    seeking = false;
    pendingState = null;
    sessionId = '';
    textMap = null;
    blockRanges = [];
    currentPrefetch = null;
    minimized = false;
    clearHighlights();
    destroyIconLayer();
    if (host) {
      try {
        host.remove();
      } catch (error) {
        // 忽略
      }
    }
    host = null;
    shadow = null;
    els = {};
    pointerDownAt = null;
  }

  function showFailureNotice(message) {
    teardown();
    try {
      const container = document.createElement('div');
      container.id = HOST_ID;
      container.setAttribute('data-shengyi-ui', 'true');
      const root = container.attachShadow({ mode: 'open' });
      applyShadowStyle(root);
      const wrap = document.createElement('div');
      wrap.className = 'spr-wrap';
      wrap.innerHTML = `
        <div class="spr-card spr-fail-card" role="alert">
          <div class="spr-fail-copy">
            <span class="spr-bars" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
            <span class="spr-fail-msg"></span>
          </div>
          <div class="spr-fail-actions">
            <button type="button" class="spr-ghost spr-fail-side">打开侧栏</button>
            <button type="button" class="spr-icon spr-close spr-fail-close" aria-label="关闭提示" title="关闭">${ICON_CLOSE}</button>
          </div>
        </div>
      `;
      root.append(wrap);
      (document.documentElement || document.body).append(container);
      host = container;
      const msgEl = wrap.querySelector('.spr-fail-msg');
      msgEl.textContent = message || '这块内容暂时无法在原文中朗读。';
      wrap.querySelector('.spr-fail-close').addEventListener('click', () => {
        if (host === container) {
          container.remove();
          host = null;
        }
      });
      wrap.querySelector('.spr-fail-side').addEventListener('click', async () => {
        const result = await sendMessage({ type: 'VB_PAGE_REQUEST', action: 'openSidePanel' });
        if (result && result.ok === false) {
          msgEl.textContent = '无法自动打开侧边栏，请右键扩展图标后选择「打开声译侧边栏」。';
        }
      });
    } catch (error) {
      // 忽略界面创建失败
    }
  }

  document.addEventListener('pointerdown', onReaderPointerDown, true);
  document.addEventListener('click', onReaderPageClick, true);

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') return undefined;
    switch (message.type) {
      case 'VB_PAGE_INIT':
        initPageReader(message);
        sendResponse({ ok: true });
        return false;
      case 'VB_PAGE_STATE':
        applyState(message.state);
        sendResponse({ ok: true });
        return false;
      case 'VB_PAGE_PREFETCH':
        currentPrefetch = message.state || null;
        updatePrefetchChip();
        sendResponse({ ok: true });
        return false;
      case 'VB_PAGE_FAILED':
        showFailureNotice(message.message || '');
        sendResponse({ ok: true });
        return false;
      case 'VB_PAGE_TEARDOWN':
        teardown();
        sendResponse({ ok: true });
        return false;
      case 'VB_PAGE_QUERY':
        if (message.action === 'ping') {
          // 供后台判断页面朗读条是否仍在：仍在则读到一半的会话可从备份恢复。
          sendResponse({ ok: true, active: Boolean(active && host && host.isConnected) });
          return false;
        }
        if (message.action === 'firstVisibleBlock') {
          const blockIndex = firstVisibleBlockIndex();
          sendResponse({ ok: true, blockIndex: Number.isInteger(blockIndex) ? blockIndex : null });
          return false;
        }
        sendResponse({ ok: false });
        return false;
      default:
        return undefined;
    }
  });
})();
