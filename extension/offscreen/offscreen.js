// 声译 · Offscreen 后台播放器
// 原文朗读模式不依赖侧边栏：由这里持有 Audio、按需向本地语音桥取音频（优先 IndexedDB 缓存），
// 并把播放进度、当前句/段、错误状态通过 VB_PAGE_EVENT 发给 Service Worker，再转发给网页里的标注层。

import {
  makeAudioStorageKey, getCachedAudio, putCachedAudio
} from '../lib/audio-cache.js';
import { clampRate, normalizeBridgeUrl, toEdgeRate, bridgeAddressSpace } from '../lib/settings.js';
import { reportDiag } from '../lib/diag.js';

const audio = new Audio();
audio.preload = 'auto';

const memoryCache = new Map();
const MEMORY_LIMIT = 10;
const inFlight = new Map();
const REQUEST_TIMEOUT_MS = 45000;

const state = {
  active: false,
  sessionId: '',
  tabId: null,
  chunks: [],
  voice: '',
  rate: 1,
  bridgeUrl: 'http://127.0.0.1:8765',
  granularity: 'paragraph',
  site: '',
  url: '',
  currentIndex: 0,
  audioIndex: -1,
  hasStarted: false,
  playing: false,
  loading: false,
  finished: false,
  error: '',
  time: 0,
  duration: 0,
  audioToken: 0,
  audioUrl: null,
  lastEmitAt: 0
};

function clampIndex(value, total) {
  const number = Number(value);
  if (!Number.isFinite(number) || total <= 0) return 0;
  return Math.max(0, Math.min(total - 1, Math.floor(number)));
}

function audioKey(text, voice, rate) {
  return makeAudioStorageKey(text, voice, toEdgeRate(rate));
}

function rememberBlob(key, blob) {
  memoryCache.delete(key);
  memoryCache.set(key, blob);
  while (memoryCache.size > MEMORY_LIMIT) {
    memoryCache.delete(memoryCache.keys().next().value);
  }
}

function explainAudioError(error) {
  const code = error && error.code;
  const message = String((error && error.message) || error || '');
  if (code === 'BRIDGE_OFFLINE' || /Failed to fetch|NetworkError|Load failed/i.test(message)) {
    return '无法连接本地语音服务，请先启动语音桥';
  }
  if (code === 'TTS_TIMEOUT' || /超时/.test(message)) return '语音合成超时，请检查网络后重试';
  if (message && message.length <= 120) return message;
  return '语音合成失败，请稍后重试';
}

async function requestBridge(text, voice, rate, { background = false } = {}) {
  const options = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    body: JSON.stringify({ text, voice, rate: toEdgeRate(rate), pitch: '+0Hz' })
  };
  // 预取后面几段属于后台请求：降低优先级，不和当前正在播放的这一段抢带宽。
  if (background) options.priority = 'low';
  const addressSpace = bridgeAddressSpace(state.bridgeUrl);
  if (addressSpace) options.targetAddressSpace = addressSpace;

  let response;
  try {
    response = await fetch(`${state.bridgeUrl}/synthesize`, options);
  } catch (error) {
    if (error && error.name === 'TimeoutError') {
      const timeoutError = new Error('语音合成超时');
      timeoutError.code = 'TTS_TIMEOUT';
      throw timeoutError;
    }
    const networkError = new Error('Failed to fetch');
    networkError.code = 'BRIDGE_OFFLINE';
    throw networkError;
  }

  if (!response.ok) {
    let message = `语音合成失败（${response.status}）`;
    let code = 'TTS_FAILED';
    try {
      const data = await response.json();
      if (data && data.message) message = data.message;
      if (data && data.error) code = data.error;
    } catch (error) {
      // 保留默认提示
    }
    const serverError = new Error(message);
    serverError.code = code;
    throw serverError;
  }

  const blob = await response.blob();
  if (!blob || !blob.size) throw new Error('语音服务返回了空音频');
  return blob;
}

async function fetchAudioBlob(text, voice, rate, { background = false } = {}) {
  const key = audioKey(text, voice, rate);
  if (memoryCache.has(key)) {
    const cached = memoryCache.get(key);
    memoryCache.delete(key);
    memoryCache.set(key, cached);
    return cached;
  }

  if (inFlight.has(key)) return inFlight.get(key);

  const task = (async () => {
    try {
      const cached = await getCachedAudio(key).catch(() => null);
      if (cached) {
        rememberBlob(key, cached);
        return cached;
      }
      const blob = await requestBridge(text, voice, rate, { background });
      rememberBlob(key, blob);
      putCachedAudio(key, blob, {
        text, voice, rateToken: toEdgeRate(rate), site: state.site || '', url: state.url || ''
      }).catch(() => {});
      return blob;
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, task);
  return task;
}

function snapshot() {
  const chunk = state.chunks[state.currentIndex] || null;
  return {
    active: state.active,
    sessionId: state.sessionId,
    tabId: state.tabId,
    playing: state.playing,
    loading: state.loading,
    finished: state.finished,
    hasStarted: state.hasStarted,
    currentIndex: state.currentIndex,
    total: state.chunks.length,
    chunk: chunk
      ? {
        text: String(chunk.text || ''),
        blockIndex: Number(chunk.blockIndex) || 0,
        sentenceIndex: Number.isInteger(chunk.sentenceIndex) ? chunk.sentenceIndex : null
      }
      : null,
    voice: state.voice,
    rate: state.rate,
    granularity: state.granularity,
    time: Number.isFinite(state.time) ? state.time : 0,
    duration: Number.isFinite(state.duration) ? state.duration : 0,
    error: state.error || ''
  };
}

function emit() {
  state.lastEmitAt = Date.now();
  chrome.runtime.sendMessage({ type: 'VB_PAGE_EVENT', state: snapshot() }).catch(() => {});
}

function releaseAudio() {
  try {
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  } catch (error) {
    // 忽略
  }
  if (state.audioUrl) {
    try {
      URL.revokeObjectURL(state.audioUrl);
    } catch (error) {
      // 忽略
    }
    state.audioUrl = null;
  }
  state.audioIndex = -1;
  state.time = 0;
  state.duration = 0;
}

function prefetchNext(index) {
  if (!state.active) return;
  for (let offset = 1; offset <= 2; offset += 1) {
    const chunk = state.chunks[index + offset];
    if (!chunk || !chunk.text) continue;
    const key = audioKey(chunk.text, state.voice, state.rate);
    if (memoryCache.has(key) || inFlight.has(key)) continue;
    fetchAudioBlob(chunk.text, state.voice, state.rate, { background: true }).catch(() => {});
  }
}

async function playIndex(index, autoPlay = true) {
  if (!state.active || !state.chunks.length) return;
  const targetIndex = clampIndex(index, state.chunks.length);
  const chunk = state.chunks[targetIndex];
  if (!chunk) return;

  const token = ++state.audioToken;
  releaseAudio();
  state.currentIndex = targetIndex;
  state.hasStarted = true;
  state.finished = false;
  state.error = '';
  state.loading = true;
  state.playing = false;
  emit();

  let blob;
  try {
    blob = await fetchAudioBlob(chunk.text, state.voice, state.rate);
  } catch (error) {
    if (token !== state.audioToken) return;
    state.loading = false;
    state.playing = false;
    state.error = explainAudioError(error);
    reportDiag({
      level: 'error', source: 'offscreen', event: 'tts_fetch_failed',
      message: String((error && error.message) || error),
      data: { index: targetIndex, code: error && error.code, voice: state.voice, rate: state.rate }
    });
    emit();
    return;
  }
  if (token !== state.audioToken || !state.active) return;

  const url = URL.createObjectURL(blob);
  state.audioUrl = url;
  state.audioIndex = targetIndex;
  audio.src = url;
  state.loading = false;
  prefetchNext(targetIndex);

  if (!autoPlay) {
    state.playing = false;
    emit();
    return;
  }

  state.playing = true;
  emit();
  try {
    await audio.play();
  } catch (error) {
    if (token !== state.audioToken) return;
    state.playing = false;
    if (error && error.name === 'AbortError') {
      // 被新的播放 / 暂停打断：必须同步一次状态，否则界面会停在「正在朗读」而音频已停。
      emit();
      return;
    }
    state.error = error && error.name === 'NotAllowedError'
      ? '浏览器需要一次点击才能播放，请再点一次播放键'
      : `播放失败：${(error && error.message) || '未知错误'}`;
    reportDiag({
      level: 'error', source: 'offscreen', event: 'audio_play_failed',
      message: `${(error && error.name) || 'Error'}: ${(error && error.message) || ''}`,
      data: { index: targetIndex, readyState: audio.readyState, networkState: audio.networkState }
    });
    emit();
  }
}

function seekPausedTo(index) {
  if (!state.active || !state.chunks.length) return;
  state.audioToken += 1;
  releaseAudio();
  state.currentIndex = clampIndex(index, state.chunks.length);
  state.hasStarted = true;
  state.loading = false;
  state.playing = false;
  state.finished = false;
  state.error = '';
  emit();
}

async function togglePlayback() {
  if (!state.active || !state.chunks.length) return;
  if (state.loading) {
    state.audioToken += 1;
    releaseAudio();
    state.loading = false;
    state.playing = false;
    emit();
    return;
  }
  if (state.playing) {
    audio.pause();
    state.playing = false;
    emit();
    return;
  }

  const canReuse = Boolean(audio.src) && state.audioIndex === state.currentIndex
    && audio.readyState >= 2 && !audio.ended && !state.finished;
  if (canReuse) {
    state.playing = true;
    state.error = '';
    emit();
    try {
      await audio.play();
    } catch (error) {
      if (error && error.name === 'AbortError') {
        // 播放刚开始就被暂停 / 切段打断：把 playing 复位并下发，别让朗读条停在暂停图标。
        if (state.playing) {
          state.playing = false;
          emit();
        }
        return;
      }
      state.playing = false;
      state.error = error && error.name === 'NotAllowedError'
        ? '浏览器需要一次点击才能播放，请再点一次播放键'
        : `播放失败：${(error && error.message) || '未知错误'}`;
      reportDiag({
        level: 'warn', source: 'offscreen', event: 'audio_resume_play_failed',
        message: `${(error && error.name) || 'Error'}: ${(error && error.message) || ''}`,
        data: { index: state.currentIndex }
      });
      emit();
    }
    return;
  }

  const index = state.finished ? 0 : state.currentIndex;
  await playIndex(index, true);
}

function pausePlayback() {
  if (!state.playing) return;
  audio.pause();
  state.playing = false;
  emit();
}

async function goNext() {
  if (!state.active || !state.chunks.length) return;
  const target = state.currentIndex + 1;
  if (target >= state.chunks.length) return;
  if (state.playing || state.loading) await playIndex(target, true);
  else seekPausedTo(target);
}

async function goPrev() {
  if (!state.active || !state.chunks.length) return;
  const active = state.playing || state.loading;
  if (active && !state.loading && audio.src && audio.currentTime > 3) {
    try {
      audio.currentTime = 0;
    } catch (error) {
      // 忽略
    }
    return;
  }
  const target = state.currentIndex - 1;
  if (target < 0) return;
  if (active) await playIndex(target, true);
  else seekPausedTo(target);
}

async function seekToIndex(index, autoplay = false) {
  if (!state.active || !state.chunks.length) return;
  const target = clampIndex(index, state.chunks.length);
  if (autoplay || state.playing || state.loading) await playIndex(target, true);
  else seekPausedTo(target);
}

async function setRate(nextRate) {
  if (!state.active) return;
  const rate = clampRate(nextRate);
  if (Math.abs(rate - state.rate) < 1e-9) return;
  const wasActive = state.playing || state.loading;
  const index = state.currentIndex;
  state.rate = rate;
  // 暂停状态下也要丢掉旧音频并按新语速重新合成，否则点播放会复用旧语速的缓存音频。
  if (wasActive) await playIndex(index, true);
  else if (state.hasStarted && audio.src) await playIndex(index, false);
  else emit();
}

async function setVoice(nextVoice) {
  if (!state.active) return;
  const voice = String(nextVoice || '').trim();
  if (!voice || voice === state.voice) return;
  const wasActive = state.playing || state.loading;
  const index = state.currentIndex;
  state.voice = voice;
  // 同上：暂停时切换音色也必须重新合成，避免播放旧音色的音频。
  if (wasActive) await playIndex(index, true);
  else if (state.hasStarted && audio.src) await playIndex(index, false);
  else emit();
}

async function setQueue(message) {
  state.audioToken += 1;
  releaseAudio();
  state.chunks = Array.isArray(message.chunks) ? message.chunks.filter((chunk) => chunk && chunk.text) : [];
  state.granularity = message.granularity === 'sentence' ? 'sentence' : 'paragraph';
  state.currentIndex = clampIndex(message.startIndex, state.chunks.length);
  state.hasStarted = false;
  state.playing = false;
  state.loading = false;
  state.finished = false;
  state.error = '';
  if (message.autoPlay && state.chunks.length) {
    await playIndex(state.currentIndex, true);
  } else {
    emit();
  }
}

function loadSession(message) {
  const session = message && message.session ? message.session : message;
  state.audioToken += 1;
  releaseAudio();
  state.active = true;
  state.sessionId = String(session.sessionId || session.id || '');
  startWatchdog();
  state.tabId = typeof session.tabId === 'number' ? session.tabId : null;
  state.chunks = Array.isArray(session.chunks) ? session.chunks.filter((chunk) => chunk && chunk.text) : [];
  state.voice = String(session.voice || '');
  state.rate = clampRate(session.rate);
  state.bridgeUrl = normalizeBridgeUrl(session.bridgeUrl || 'http://127.0.0.1:8765');
  state.granularity = session.granularity === 'sentence' ? 'sentence' : 'paragraph';
  state.site = typeof session.site === 'string' ? session.site.slice(0, 120) : '';
  state.url = typeof session.url === 'string' ? session.url.slice(0, 400) : '';
  // startIndex 由调用方放在消息顶层（恢复会话时尤其重要，否则会退回第 1 段）
  const startIndex = message && message.startIndex !== undefined ? message.startIndex : session.startIndex;
  state.currentIndex = clampIndex(startIndex, state.chunks.length);
  state.hasStarted = false;
  state.playing = false;
  state.loading = false;
  state.finished = false;
  state.error = '';
  if (message.autoPlay && state.chunks.length) {
    playIndex(state.currentIndex, true);
  } else {
    emit();
  }
}

function stopPlayback() {
  state.audioToken += 1;
  releaseAudio();
  state.active = false;
  state.chunks = [];
  state.playing = false;
  state.loading = false;
  state.finished = false;
  state.error = '';
  state.sessionId = '';
  emit();
}

// 音频事件
audio.addEventListener('ended', () => {
  if (!state.active || state.loading) return;
  if (state.currentIndex + 1 < state.chunks.length) {
    playIndex(state.currentIndex + 1, true);
    return;
  }
  state.playing = false;
  state.loading = false;
  state.finished = true;
  state.time = state.duration;
  emit();
});

// 外部暂停（滚动页面、浏览器媒体干预、系统打断等）不是用户按的暂停：
// 朗读不能因此中断，更不能让界面停在「正在朗读」而实际没有声音。
// 暂停事件到达时若状态仍是 playing / 非 loading（说明不是扩展内部 releaseAudio / toggle / pause 发起）：
// 1) 立刻尝试继续播放（和 NoPause 类工具同思路，滚动页面不打断朗读）；
// 2) 浏览器拒绝（如需要用户手势）或短时间反复被打断，则同步成「已暂停 + 提示」，界面不再假装在朗读。
let externalResumeInFlight = false;
let externalPauseAt = [];
const EXTERNAL_PAUSE_WINDOW_MS = 10000;
const EXTERNAL_PAUSE_LIMIT = 8;

function handleExternalPause(cause) {
  if (!state.active || state.loading || !state.playing || audio.ended) return;
  const now = Date.now();
  externalPauseAt = externalPauseAt.filter((t) => now - t < EXTERNAL_PAUSE_WINDOW_MS);
  externalPauseAt.push(now);
  if (externalPauseAt.length > EXTERNAL_PAUSE_LIMIT) {
    if (externalResumeInFlight) return;
    state.playing = false;
    state.error = '朗读被浏览器反复暂停，请稍后点播放键继续';
    reportDiag({
      level: 'error', source: 'offscreen', event: 'audio_pause_storm',
      message: '短时间内外部分断了太多次朗读，已暂停避免空转',
      data: { index: state.currentIndex, count: externalPauseAt.length, windowMs: EXTERNAL_PAUSE_WINDOW_MS, cause }
    });
    emit();
    return;
  }
  if (externalResumeInFlight) return;
  externalResumeInFlight = true;
  const token = state.audioToken;
  reportDiag({
    level: 'warn', source: 'offscreen', event: 'audio_paused_external',
    message: '朗读中音频被外部暂停（非扩展发起），已尝试自动继续',
    data: { index: state.currentIndex, cause, readyState: audio.readyState, networkState: audio.networkState }
  });
  audio.play().then(() => {
    if (token === state.audioToken && state.active && state.playing) {
      reportDiag({
        level: 'info', source: 'offscreen', event: 'audio_resumed_external',
        message: '已自动继续被外部暂停的朗读',
        data: { index: state.currentIndex, cause }
      });
    }
  }).catch((error) => {
    if (token !== state.audioToken || !state.playing || !state.active) return;
    state.playing = false;
    state.error = error && error.name === 'NotAllowedError'
      ? '浏览器暂停了朗读，请再点一次播放键'
      : '朗读被暂停，请再点一次播放键';
    reportDiag({
      level: 'error', source: 'offscreen', event: 'audio_resume_external_failed',
      message: `${(error && error.name) || 'Error'}: ${(error && error.message) || ''}`,
      data: { index: state.currentIndex, cause }
    });
    emit();
  }).finally(() => {
    externalResumeInFlight = false;
  });
}

audio.addEventListener('pause', () => {
  if (!state.active || state.loading || !state.playing || audio.ended) return;
  handleExternalPause('pause-event');
});

audio.addEventListener('timeupdate', () => {
  if (!state.active || state.loading) return;
  state.time = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
  if (Date.now() - state.lastEmitAt < 220) return;
  emit();
});

audio.addEventListener('durationchange', () => {
  if (!state.active) return;
  state.duration = Number.isFinite(audio.duration) ? audio.duration : 0;
  if (!state.loading) emit();
});

audio.addEventListener('error', () => {
  if (!state.active || state.loading || !audio.src) return;
  state.playing = false;
  state.loading = false;
  state.error = '音频播放失败，请重试';
  reportDiag({
    level: 'error', source: 'offscreen', event: 'audio_element_error',
    message: audio.error ? `MediaError ${audio.error.code}: ${audio.error.message || ''}` : '音频元素错误',
    data: { index: state.currentIndex, readyState: audio.readyState, networkState: audio.networkState }
  });
  emit();
});

// ---------------------------------------------------------------------------
// 播放健康检查（看门狗）
// 捕获「界面显示正在朗读，但实际没有声音」的状态漂移，并尽量自愈：
// 1) state.playing=true 但 audio.paused —— 系统 / 浏览器把媒体暂停了；
// 2) 播放进度超过 12 秒不前进 —— 解码 / 缓冲卡住。
// 每次异常都会记入诊断日志（设置 → 通用 → 导出诊断日志）。
// ---------------------------------------------------------------------------
const WATCHDOG_INTERVAL_MS = 2500;
let watchdogTimer = null;
let lastAdvanceAt = 0;
let lastAdvanceTime = -1;
let lastRecoveryAt = 0;

function resetWatchdogState() {
  lastAdvanceAt = 0;
  lastAdvanceTime = -1;
}

function startWatchdog() {
  if (watchdogTimer) return;
  resetWatchdogState();
  watchdogTimer = setInterval(runWatchdog, WATCHDOG_INTERVAL_MS);
}

function runWatchdog() {
  if (!state.active) {
    resetWatchdogState();
    return;
  }
  if (!state.playing || state.loading || !audio.src) {
    resetWatchdogState();
    return;
  }
  const now = Date.now();
  const time = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;

  // 情况零：状态仍是「正在朗读」，但音频元素已经自然播完（ended 事件丢失 / 被中断）
  if (audio.paused && audio.ended) {
    resetWatchdogState();
    if (state.currentIndex + 1 < state.chunks.length) {
      reportDiag({
        level: 'warn', source: 'offscreen', event: 'audio_ended_stall',
        message: '音频已播完但队列没有前进，自动续读下一段',
        data: { index: state.currentIndex }
      });
      playIndex(state.currentIndex + 1, true).catch(() => {});
    } else {
      state.playing = false;
      state.loading = false;
      state.finished = true;
      state.time = Number.isFinite(audio.duration) ? audio.duration : state.time;
      emit();
    }
    return;
  }

  // 情况一：会话认为正在朗读，但音频被暂停（或未真正开始播放）
  if (audio.paused && !audio.ended) {
    resetWatchdogState();
    // 外部暂停监听已立刻尝试续播：不要重复 play() 与重复记日志。
    if (externalResumeInFlight) return;
    reportDiag({
      level: 'error', source: 'offscreen', event: 'audio_paused_drift',
      message: '状态显示正在朗读，但音频实际处于暂停',
      data: { index: state.currentIndex, readyState: audio.readyState, networkState: audio.networkState, duration: audio.duration }
    });
    if (now - lastRecoveryAt > 6000) {
      lastRecoveryAt = now;
      const token = state.audioToken;
      audio.play().then(() => {
        if (token === state.audioToken && state.active && state.playing) {
          reportDiag({ level: 'info', source: 'offscreen', event: 'audio_resumed', message: '已自动恢复被暂停的音频' });
        }
      }).catch((error) => {
        if (token !== state.audioToken || !state.active) return;
        state.playing = false;
        state.loading = false;
        state.error = error && error.name === 'NotAllowedError'
          ? '浏览器暂停了声音，请再点一次播放键'
          : '声音意外中断，请再点一次播放键';
        reportDiag({
          level: 'error', source: 'offscreen', event: 'audio_resume_failed',
          message: String((error && error.message) || error),
          data: { index: state.currentIndex, name: error && error.name }
        });
        emit();
      });
    }
    return;
  }

  // 情况二：播放进度不前进（卡缓冲 / 解码失败）
  if (time > lastAdvanceTime + 0.01) {
    lastAdvanceTime = time;
    lastAdvanceAt = now;
    return;
  }
  if (!lastAdvanceAt) {
    lastAdvanceAt = now;
    return;
  }
  if (now - lastAdvanceAt < 12000) return;
  lastAdvanceAt = now;
  reportDiag({
    level: 'error', source: 'offscreen', event: 'audio_stall',
    message: '音频进度超过 12 秒没有前进',
    data: { index: state.currentIndex, currentTime: time, readyState: audio.readyState, networkState: audio.networkState }
  });
  if (now - lastRecoveryAt > 20000) {
    lastRecoveryAt = now;
    playIndex(state.currentIndex, true).catch(() => {});
  }
}

// 消息入口
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return undefined;

  if (message.type === 'VB_OFFSCREEN_QUERY') {
    sendResponse({ ok: true, state: snapshot() });
    return false;
  }

  if (message.type === 'VB_AUDIO_CACHE_CLEARED') {
    if (message.all) memoryCache.clear();
    else if (Array.isArray(message.keys)) {
      message.keys.forEach((key) => memoryCache.delete(key));
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'VB_OFFSCREEN_LOAD') {
    loadSession(message);
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'VB_OFFSCREEN_CONTROL') {
    const op = message.op;
    const run = async () => {
      switch (op) {
        case 'toggle':
          await togglePlayback();
          break;
        case 'play':
          if (!state.playing && !state.loading) await togglePlayback();
          break;
        case 'pause':
          pausePlayback();
          break;
        case 'next':
          await goNext();
          break;
        case 'prev':
          await goPrev();
          break;
        case 'seek':
          await seekToIndex(message.index, Boolean(message.autoplay));
          break;
        case 'setRate':
          await setRate(message.rate);
          break;
        case 'setVoice':
          await setVoice(message.voice);
          break;
        case 'setQueue':
          await setQueue(message);
          break;
        case 'stop':
          stopPlayback();
          break;
        default:
          break;
      }
    };
    run().catch((error) => {
      state.error = explainAudioError(error);
      state.loading = false;
      state.playing = false;
      reportDiag({
        level: 'error', source: 'offscreen', event: 'control_failed',
        message: String((error && error.message) || error),
        data: { op: message.op, index: message.index, rate: message.rate, voice: message.voice }
      });
      emit();
    });
    sendResponse({ ok: true });
    return false;
  }

  return undefined;
});
