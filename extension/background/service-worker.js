// 声译 · MV3 Service Worker
// 职责：
//   1. 点击工具栏图标：默认直接在原网页中朗读并标注（原文朗读），受限页面回退到侧边栏；
//   2. 右键菜单：原文标注朗读 / 侧边栏朗读 / 翻译 / 摘抄到 Notion；
//   3. 调度后台分段预朗诵（prefetch.js）、原文朗读会话与 Offscreen 播放器（page-session.js）。

import {
  handlePrefetchStart, handlePrefetchBoost, handlePrefetchStop, handlePrefetchGet, resumePrefetch,
  handlePrefetchAlarm
} from './prefetch.js';
import {
  startInlineReading, startInlineFromPanel, stopPageSession, handlePageRequest, handleOffscreenState,
  getPageSession, initPageSessionHost, isRestrictedUrl, menuPrefersSelection, prunePageSessionBackup
} from './page-session.js';
import { recordDiag } from '../lib/diag.js';

const MENU_READ = 'vb-read-selection';
const MENU_TRANSLATE = 'vb-translate-selection';
const MENU_PAGE = 'vb-extract-page';
const MENU_NOTION = 'vb-notion-excerpt';
const MENU_INLINE = 'vb-read-inline';
const MENU_SIDEPANEL = 'vb-open-sidepanel';
const MENU_SETTINGS = 'vb-open-settings';
const PENDING_KEY = 'vbPendingAction';

async function configureSidePanel() {
  // 由 action.onClicked / contextMenus 自己调用 sidePanel.open()，这样可以同时把「提取当前页」
  // 的指令可靠地送给侧边栏；因此关闭 Chrome 的自动打开行为。
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
  } catch (error) {
    console.warn('[声译] 侧边栏行为配置失败：', error);
  }
}

function makePending(tab, overrides = {}) {
  return {
    type: 'extract-page',
    preferSelection: false,
    text: '',
    tabId: tab && typeof tab.id === 'number' ? tab.id : null,
    tabTitle: (tab && tab.title) || '',
    tabUrl: (tab && tab.url) || '',
    ts: Date.now(),
    ...overrides
  };
}

/** 打开侧边栏并投递待处理动作；onClicked / contextMenus 同步调用 open 以满足用户手势要求。 */
function openSidePanelWithPending(tab, pending) {
  if (!tab || typeof tab.windowId !== 'number') return;
  chrome.storage.session.set({ [PENDING_KEY]: pending }).catch((error) => {
    console.warn('[声译] 保存待处理动作失败：', error);
  });
  chrome.sidePanel.open({ windowId: tab.windowId }).catch((error) => {
    console.warn('[声译] 打开侧边栏失败：', error);
  });
  chrome.runtime.sendMessage({ type: 'VB_PENDING_ACTION', pending }).catch(() => {
    // 没有接收方（侧栏未打开）属于正常情况。
  });
}

function openSidePanel(tab) {
  if (!tab || typeof tab.windowId !== 'number') return;
  chrome.sidePanel.open({ windowId: tab.windowId }).catch((error) => {
    console.warn('[声译] 打开侧边栏失败：', error);
  });
}

/** 打开独立设置窗口（不改动当前网页，不强制占用侧边栏）。 */
async function openSettingsWindow(tab = null) {
  const url = chrome.runtime.getURL('sidepanel/sidepanel.html?settings=1&tab=voice');
  try {
    if (chrome.windows && typeof chrome.windows.create === 'function') {
      const options = { url, type: 'popup', width: 480, height: 920, focused: true };
      if (tab && typeof tab.windowId === 'number') {
        try {
          const current = await chrome.windows.get(tab.windowId);
          if (current && typeof current.left === 'number' && typeof current.width === 'number') {
            options.left = Math.max(0, Math.round(current.left + current.width - options.width - 24));
            options.top = Math.round((current.top || 0) + 48);
          }
        } catch (error) {
          // 使用默认居中位置
        }
      }
      await chrome.windows.create(options);
      return;
    }
    await chrome.tabs.create({ url });
  } catch (error) {
    try {
      await chrome.tabs.create({ url });
    } catch (fallbackError) {
      console.warn('[声译] 无法打开设置窗口：', fallbackError);
    }
  }
}

function canRunInline(tab) {
  const url = String((tab && tab.url) || '');
  if (!url || isRestrictedUrl(url)) return false;
  if (/^file:/i.test(url)) return false;
  if (/\.pdf($|[?#])/i.test(url)) return false;
  return true;
}

/** 点击工具栏图标：直接在原始网页中朗读并标注；受限页面回退到侧边栏。 */
chrome.action.onClicked.addListener((tab) => {
  if (!tab || typeof tab.windowId !== 'number') return;
  if (!canRunInline(tab)) {
    openSidePanelWithPending(tab, makePending(tab, { preferSelection: true }));
    return;
  }
  startInlineReading(tab, { preferSelection: true }).then((result) => {
    if (result && result.ok) return;
    // 页面上已经显示失败提示条（可点「打开侧栏」）；这里不再强行打开侧边栏。
  }).catch((error) => {
    console.warn('[声译] 原文朗读启动失败：', error);
  });
});

function ensureContextMenus() {
  chrome.contextMenus.removeAll(() => {
    // 读取 lastError 以避免未捕获的 runtime.lastError 日志。
    void chrome.runtime.lastError;
    chrome.contextMenus.create({
      id: MENU_INLINE,
      title: '声译：在原文中朗读并标注',
      contexts: ['page', 'selection']
    });
    chrome.contextMenus.create({
      id: MENU_READ,
      title: '声译：在侧边栏朗读选中内容',
      contexts: ['selection']
    });
    chrome.contextMenus.create({
      id: MENU_TRANSLATE,
      title: '声译：翻译选中内容',
      contexts: ['selection']
    });
    chrome.contextMenus.create({
      id: MENU_NOTION,
      title: '声译：摘抄选中内容到 Notion',
      contexts: ['selection']
    });
    chrome.contextMenus.create({
      id: MENU_PAGE,
      title: '声译：提取本页正文到侧边栏',
      contexts: ['page']
    });
    chrome.contextMenus.create({
      id: MENU_SIDEPANEL,
      title: '声译：打开侧边栏（翻译 / 设置 / 摘抄）',
      contexts: ['page']
    });
    chrome.contextMenus.create({
      id: MENU_SETTINGS,
      title: '声译：插件设置（音色 / 语速 / 翻译 / 缓存）',
      contexts: ['page']
    });
  });
}

chrome.runtime.onInstalled.addListener(async (details) => {
  recordDiag({
    level: 'info',
    source: 'sw',
    event: 'installed',
    message: `扩展${details && details.reason === 'update' ? '更新' : '安装'}：v${chrome.runtime.getManifest().version}`,
    data: { reason: details && details.reason, previousVersion: details && details.previousVersion }
  });
  try {
    await configureSidePanel();
  } catch (error) {
    console.error('[声译] 配置侧边栏失败：', error);
  }
  ensureContextMenus();
  resumePrefetch().catch(() => {});
  if (details.reason === 'install') {
    // 首次安装时打开使用指南，方便启动本地语音桥。
    try {
      await chrome.tabs.create({ url: chrome.runtime.getURL('welcome/welcome.html') });
    } catch (error) {
      console.warn('[声译] 无法自动打开使用指南：', error);
    }
  }
});

chrome.runtime.onStartup.addListener(async () => {
  recordDiag({ level: 'info', source: 'sw', event: 'startup', message: `浏览器启动，扩展 v${chrome.runtime.getManifest().version}` });
  try {
    await configureSidePanel();
  } catch (error) {
    console.error('[声译] 启动时配置侧边栏失败：', error);
  }
  ensureContextMenus();
  resumePrefetch().catch(() => {});
  prunePageSessionBackup().catch(() => {});
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab || typeof tab.windowId !== 'number') return;

  if (info.menuItemId === MENU_SIDEPANEL) {
    openSidePanel(tab);
    return;
  }

  if (info.menuItemId === MENU_SETTINGS) {
    openSettingsWindow().catch(() => {});
    return;
  }

  if (info.menuItemId === MENU_INLINE) {
    const preferSelection = menuPrefersSelection(info);
    if (!canRunInline(tab)) {
      openSidePanelWithPending(tab, makePending(tab, { preferSelection }));
      return;
    }
    // 只有右键确实落在选区上才优先读选区；page 上下文里即使页面残留着旧选区，
    // 也按整页从当前视口段落起播，避免看起来「跳回第一段」。
    startInlineReading(tab, { preferSelection }).catch(() => {});
    return;
  }

  if (info.menuItemId !== MENU_READ && info.menuItemId !== MENU_TRANSLATE && info.menuItemId !== MENU_PAGE && info.menuItemId !== MENU_NOTION) return;

  const pending = makePending(tab, {
    type: info.menuItemId === MENU_READ ? 'read-selection'
      : info.menuItemId === MENU_TRANSLATE ? 'translate-selection'
        : info.menuItemId === MENU_NOTION ? 'notion-excerpt'
          : 'extract-page',
    preferSelection: false,
    text: String(info.selectionText || '').trim(),
    tabUrl: info.pageUrl || tab.url || ''
  });
  if (pending.type !== 'extract-page' && !pending.text) return;

  // 先写入待处理动作，再打开侧边栏：侧边栏初始化时会读取并消费它。
  // 若侧边栏已经打开，下面的广播会被现有页面接收，两边通过 ts 去重。
  openSidePanelWithPending(tab, pending);
});

// 消息路由：预朗诵任务、原文朗读会话、Offscreen 事件与 Ping
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return undefined;

  if (message.type === 'VB_PING') {
    sendResponse({ ok: true, version: chrome.runtime.getManifest().version });
    return false;
  }

  // 内容脚本 / Offscreen 上报的诊断日志：由 Service Worker 统一合并写入 storage.local。
  if (message.type === 'VB_DIAG_LOG') {
    recordDiag(message.entry);
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'VB_PREFETCH_START') {
    handlePrefetchStart(message.payload)
      .then((result) => sendResponse(result))
      .catch((error) => sendResponse({ ok: false, state: null, message: String((error && error.message) || error) }));
    return true;
  }

  if (message.type === 'VB_PREFETCH_BOOST') {
    handlePrefetchBoost(message.payload)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === 'VB_PREFETCH_STOP') {
    handlePrefetchStop(message.payload)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === 'VB_PREFETCH_GET') {
    handlePrefetchGet()
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false, state: null }));
    return true;
  }

  if (message.type === 'VB_PAGE_REQUEST') {
    handlePageRequest(message, sender)
      .then((result) => sendResponse(result))
      .catch((error) => sendResponse({ ok: false, message: String((error && error.message) || error) }));
    return true;
  }

  if (message.type === 'VB_START_INLINE_FROM_PANEL') {
    startInlineFromPanel(message.tabId ?? null)
      .then((result) => sendResponse(result))
      .catch((error) => sendResponse({ ok: false, message: String((error && error.message) || error) }));
    return true;
  }

  if (message.type === 'VB_PAGE_EVENT') {
    handleOffscreenState(message.state)
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  return undefined;
});

// chrome.alarms：定时唤醒 Service Worker，续跑等待重试 / 因休眠中断的后台预朗诵。
if (chrome.alarms && chrome.alarms.onAlarm) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (!alarm || !['vb-prefetch-keepalive', 'vb-prefetch-retry'].includes(alarm.name)) return;
    handlePrefetchAlarm(alarm.name).catch(() => {});
  });
}

// 标签页关闭 / 跳转清理原文朗读会话与后台预朗诵；Service Worker 被唤醒时续跑未完成任务。
initPageSessionHost();
resumePrefetch().catch(() => {});
