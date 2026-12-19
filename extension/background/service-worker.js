// 声译 · MV3 Service Worker
// 职责：打开侧边栏、注册右键菜单并把选区动作转交给侧边栏。
// 注意：Service Worker 随时可能休眠，所有状态都放进 chrome.storage。

const MENU_READ = 'vb-read-selection';
const MENU_TRANSLATE = 'vb-translate-selection';
const MENU_PAGE = 'vb-extract-page';
const MENU_NOTION = 'vb-notion-excerpt';
const PENDING_KEY = 'vbPendingAction';

async function configureSidePanel() {
  // 由 action.onClicked 自己调用 sidePanel.open()，这样可以同时把「提取当前页」的指令
  // 可靠地送给已打开的侧边栏；因此关闭 Chrome 的自动打开行为。
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
  } catch (error) {
    console.warn('[声译] 侧边栏行为配置失败：', error);
  }
}

/** 点击工具栏图标：有选中文字就读取选区，否则读取当前页正文，并让侧栏立即开始处理。 */
chrome.action.onClicked.addListener((tab) => {
  if (!tab || typeof tab.windowId !== 'number') return;
  const pending = {
    type: 'extract-page',
    preferSelection: true,
    text: '',
    tabId: tab.id ?? null,
    tabTitle: tab.title || '',
    tabUrl: tab.url || '',
    ts: Date.now()
  };

  // sidePanel.open 必须在用户手势的同步阶段调用。
  chrome.sidePanel.open({ windowId: tab.windowId }).catch((error) => {
    console.warn('[声译] 打开侧边栏失败：', error);
  });

  // 先存待处理动作：侧栏若尚未加载，初始化时会读取并执行。
  chrome.storage.session.set({ [PENDING_KEY]: pending }).catch((error) => {
    console.warn('[声译] 保存待处理动作失败：', error);
  });

  // 侧栏若已经打开，直接通过广播触发；两边通过 ts 去重。
  chrome.runtime.sendMessage({ type: 'VB_PENDING_ACTION', pending }).catch(() => {
    // 没有接收方（侧栏未打开）属于正常情况。
  });
});

function ensureContextMenus() {
  chrome.contextMenus.removeAll(() => {
    // 读取 lastError 以避免未捕获的 runtime.lastError 日志。
    void chrome.runtime.lastError;
    chrome.contextMenus.create({
      id: MENU_READ,
      title: '声译：朗读选中内容',
      contexts: ['selection']
    });
    chrome.contextMenus.create({
      id: MENU_TRANSLATE,
      title: '声译：翻译选中内容',
      contexts: ['selection']
    });
    chrome.contextMenus.create({
      id: MENU_PAGE,
      title: '声译：提取本页正文并朗读',
      contexts: ['page']
    });
    chrome.contextMenus.create({
      id: MENU_NOTION,
      title: '声译：摘抄选中内容到 Notion',
      contexts: ['selection']
    });
  });
}

chrome.runtime.onInstalled.addListener(async (details) => {
  try {
    await configureSidePanel();
  } catch (error) {
    console.error('[声译] 配置侧边栏失败：', error);
  }
  ensureContextMenus();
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
  try {
    await configureSidePanel();
  } catch (error) {
    console.error('[声译] 启动时配置侧边栏失败：', error);
  }
  ensureContextMenus();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_READ && info.menuItemId !== MENU_TRANSLATE && info.menuItemId !== MENU_PAGE && info.menuItemId !== MENU_NOTION) return;
  if (!tab || typeof tab.windowId !== 'number') return;

  const pending = {
    type: info.menuItemId === MENU_READ ? 'read-selection'
      : info.menuItemId === MENU_TRANSLATE ? 'translate-selection'
        : info.menuItemId === MENU_NOTION ? 'notion-excerpt'
          : 'extract-page',
    preferSelection: false,
    text: String(info.selectionText || '').trim(),
    tabId: tab.id ?? null,
    tabTitle: tab.title || '',
    tabUrl: info.pageUrl || tab.url || '',
    ts: Date.now()
  };
  if (pending.type !== 'extract-page' && !pending.text) return;

  // 先写入待处理动作，再打开侧边栏：侧边栏初始化时会读取并消费它。
  // 若侧边栏已经打开，下面的广播会被现有页面接收，两边通过 ts 去重。
  chrome.storage.session.set({ [PENDING_KEY]: pending }).catch((error) => {
    console.warn('[声译] 保存待处理动作失败：', error);
  });

  // 必须在用户手势的同步阶段调用 open。
  chrome.sidePanel.open({ windowId: tab.windowId }).catch((error) => {
    console.warn('[声译] 打开侧边栏失败：', error);
  });

  chrome.runtime.sendMessage({ type: 'VB_PENDING_ACTION', pending }).catch(() => {
    // 侧边栏尚未加载时没有接收方，属于正常情况。
  });
});

// 欢迎页/设置页可询问扩展版本等只读信息。
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'VB_PING') {
    sendResponse({ ok: true, version: chrome.runtime.getManifest().version });
  }
});
