// 声译 · 使用指南页逻辑：实时检测语音服务与翻译能力、复制命令、打开示例文章。

import { loadSettings } from '../lib/settings.js';
import { getBuiltinStatus } from '../lib/providers.js';

const ttsLive = document.getElementById('tts-live');
const ttsLiveText = document.getElementById('tts-live-text');
const translateLive = document.getElementById('translate-live');
const translateLiveText = document.getElementById('translate-live-text');
const stepTtsStatus = document.getElementById('step-tts-status');

function setChip(el, textEl, tone, text) {
  el.className = `live-chip is-${tone}`;
  textEl.textContent = text;
}

async function checkTts() {
  setChip(ttsLive, ttsLiveText, 'checking', '正在检查语音服务…');
  if (stepTtsStatus) {
    stepTtsStatus.className = 'step-status';
    stepTtsStatus.textContent = '正在检查语音服务…';
  }

  let base = 'http://127.0.0.1:8765';
  try {
    const settings = await loadSettings();
    base = settings.bridgeUrl || base;
  } catch (error) {
    // 使用默认地址继续探测
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 3200);
  try {
    const response = await fetch(`${base}/health`, { signal: controller.signal, cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (!data || data.ok !== true) throw new Error('服务返回异常');
    const version = data.edge_tts ? `Edge TTS ${data.edge_tts}` : 'Edge TTS';
    setChip(ttsLive, ttsLiveText, 'ok', `语音服务在线 · ${version}`);
    ttsLive.title = `${base} · 点击重新检测`;
    if (stepTtsStatus) {
      stepTtsStatus.className = 'step-status is-ok';
      stepTtsStatus.textContent = `已连接 · ${version} · 可以开始朗读了。`;
    }
  } catch (error) {
    const reason = error && error.name === 'AbortError' ? '连接超时' : '未连接';
    setChip(ttsLive, ttsLiveText, 'bad', `语音服务${reason} · 点击重试`);
    ttsLive.title = '请先在项目目录运行 scripts/start-bridge.command，再点这里重试';
    if (stepTtsStatus) {
      stepTtsStatus.className = 'step-status is-bad';
      stepTtsStatus.textContent = '未连接：请先运行启动脚本（地址 ' + base + '），再点上方「语音服务」重试。';
    }
  } finally {
    window.clearTimeout(timer);
  }
}

async function checkTranslate() {
  setChip(translateLive, translateLiveText, 'checking', '正在检查翻译能力…');
  try {
    const status = await getBuiltinStatus();
    if (status.supported && status.state === 'available') {
      setChip(translateLive, translateLiveText, 'ok', '翻译就绪 · 内置离线模型');
    } else if (status.supported && (status.state === 'downloadable' || status.state === 'downloading')) {
      setChip(translateLive, translateLiveText, 'warn', '内置模型待下载 · 自动用免费在线');
      translateLive.title = '首次使用「浏览器内置翻译」会下载语言包；在此之前自动模式会使用免费在线翻译，也可以直接在设置里接入 AI 大模型。';
    } else if (status.supported) {
      setChip(translateLive, translateLiveText, 'warn', '翻译就绪 · 自动用免费在线，可接 AI 大模型');
    } else {
      setChip(translateLive, translateLiveText, 'ok', '翻译就绪 · 免费在线 + 可配置 AI 大模型');
    }
  } catch (error) {
    setChip(translateLive, translateLiveText, 'ok', '翻译就绪 · 自动选择免费在线或 AI 大模型');
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (error) {
    try {
      const helper = document.createElement('textarea');
      helper.value = text;
      helper.setAttribute('readonly', '');
      helper.className = 'visually-hidden';
      document.body.append(helper);
      helper.select();
      const ok = document.execCommand('copy');
      helper.remove();
      return ok;
    } catch (fallbackError) {
      return false;
    }
  }
}

function bindCopyButtons() {
  document.querySelectorAll('.copy-btn[data-copy-target]').forEach((button) => {
    const original = button.textContent;
    let timer = 0;
    button.addEventListener('click', async () => {
      const target = document.getElementById(button.dataset.copyTarget);
      if (!target) return;
      const ok = await copyText(target.textContent.trim());
      window.clearTimeout(timer);
      button.textContent = ok ? '已复制' : '复制失败';
      if (ok) button.setAttribute('aria-label', '已复制启动命令');
      timer = window.setTimeout(() => {
        button.textContent = original;
        button.setAttribute('aria-label', '复制启动命令');
      }, 1800);
    });
  });
}

function openDemo() {
  let url = './demo-article.html';
  if (globalThis.chrome && chrome.runtime && typeof chrome.runtime.getURL === 'function') {
    try {
      url = chrome.runtime.getURL('welcome/demo-article.html');
    } catch (error) {
      // 非扩展环境保留相对地址
    }
  }
  if (globalThis.chrome && chrome.tabs && typeof chrome.tabs.create === 'function') {
    chrome.tabs.create({ url }).catch(() => {
      window.open(url, '_blank', 'noopener');
    });
  } else {
    window.open(url, '_blank', 'noopener');
  }
}

function bindDemoButtons() {
  ['open-demo-btn', 'nav-open-demo'].forEach((id) => {
    const button = document.getElementById(id);
    if (button) button.addEventListener('click', openDemo);
  });
}

function showVersion() {
  try {
    const version = chrome.runtime.getManifest().version;
    const el = document.getElementById('version-text');
    if (el && version) el.textContent = version;
  } catch (error) {
    // 保留默认版本号
  }
}

function init() {
  showVersion();
  bindCopyButtons();
  bindDemoButtons();
  ttsLive.addEventListener('click', checkTts);
  translateLive.addEventListener('click', checkTranslate);
  checkTts();
  checkTranslate();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkTts();
  });
}

init();
