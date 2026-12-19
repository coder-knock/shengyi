// 声译 · 扩展选项入口：复用侧边栏设置面板，以独立设置窗口打开。
(function openSettingsPage() {
  var url = chrome.runtime.getURL('sidepanel/sidepanel.html?settings=1&tab=voice');
  window.location.replace(url);
})();
