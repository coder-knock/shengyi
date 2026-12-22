// 使用真实侧栏 HTML、入口和预览网关。模拟浏览器媒体接口，不产生声音。
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { installFakeIndexedDB } from '../scripts/fake-indexeddb.mjs';

const { parseHTML } = createRequire(import.meta.url)('linkedom');
const { window } = parseHTML(readFileSync('extension/sidepanel/sidepanel.html', 'utf8'));
const { document, Element, HTMLElement, Event, HTMLInputElement } = window;
let highlighted;
let selection = null;
let plays = 0;

Element.prototype.scrollIntoView = function () { highlighted = this; };
Object.defineProperty(window.HTMLSelectElement.prototype, 'value', {
  configurable: true,
  get() { return this._value || ''; },
  set(x) { this._value = x; }
});

class Audio extends EventTarget {
  readyState = 0;
  play() { this.readyState = 2; plays++; return Promise.resolve(); }
  load() {}
  pause() {}
  removeAttribute() { this.src = ''; this.readyState = 0; }
}

Object.assign(globalThis, { window, document, Element, HTMLElement, HTMLInputElement, Audio, location: { search: '' } });
window.matchMedia = () => ({ matches: true });
window.getSelection = () => selection;
installFakeIndexedDB();
// linkedom 没有实现原生 <dialog> 的 showModal/close/open：补一个最小可用版本，便于验收弹窗流程。
document.querySelectorAll('dialog').forEach((dialog) => {
  dialog.showModal = function () { this.setAttribute('open', ''); };
  dialog.close = function (value) {
    if (!this.hasAttribute('open')) return;
    this.removeAttribute('open');
    if (value !== undefined) this.returnValue = String(value);
    this.dispatchEvent(new window.Event('close'));
  };
  Object.defineProperty(dialog, 'open', {
    configurable: true,
    get() { return this.hasAttribute('open'); },
    set(value) {
      if (value) this.setAttribute('open', '');
      else this.removeAttribute('open');
    }
  });
});
await import('../preview/mock-chrome.js');
const settings = await chrome.storage.local.get('vb_settings');
Object.assign(settings.vb_settings, { autoPregen: false, autoReadTranslation: false });
const $ = selector => document.querySelector(selector);
async function check(fn) {
  for (let i = 0; i < 100; i++) {
    if (fn()) return;
    await wait(50);
  }
  throw Error('等待超时 ' + fn + ' ' + $('#player-status-text').textContent);
}

async function run() {
  await import('../extension/sidepanel/sidepanel.js');
  await check(() => $('.reader-block-body'));
  assert.equal($('#focus-reader').hidden, false);
  $('#focus-reader').click();
  assert.ok($('#app').classList.contains('is-focused'));
  document.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  assert.equal($('#focus-reader').getAttribute('aria-pressed'), 'false');
  console.log('✓ 自动提取、专注阅读与 Esc 退出');

  $('[data-granularity=sentence]').click();
  const second = $('[data-block-index="1"] [data-sentence-index="1"]');
  selection = { isCollapsed: false, containsNode: () => true };
  second.click();
  assert.equal(highlighted, undefined);
  selection = null;
  second.click();
  assert.equal(highlighted, second);
  $('#play-btn').click();
  await wait(360);
  assert.equal(plays, 0);
  console.log('✓ 选文不触发播放，点击第二句精确定位，取消后迟到的音频不会自动播放');

  const seek = $('#seek-range');
  seek.value = '4';
  seek.dispatchEvent(new Event('input'));
  assert.match($('#player-chunk-info').textContent, /第 5 /);
  seek.dispatchEvent(new Event('change'));
  assert.match($('#player-status-text').textContent, /已定位/);
  assert.equal(plays, 0);
  $('#translate-btn').click();
  await check(() => $('.is-translation'));
  const translated = $('[data-block-index="1"] .is-translation [data-sentence-index="1"]');
  assert.ok(translated);
  translated.click();
  await check(() => plays === 1);
  assert.equal($('.is-reading-sentence').textContent, translated.textContent);
  console.log('✓ 暂停拖动、双语翻译、切换到译文第二句起播');

  // 切回原文：应保持在当前段落（不是把进度打回第 1 段）
  const beforeSwitch = $('#player-chunk-info').textContent;
  $('.side-btn[data-read-side="source"]').click();
  await check(() => $('.is-reading-sentence'));
  assert.match($('#player-chunk-info').textContent, /第 2 \/ 17 句/, `切回原文应保持同一段落（切换前 ${beforeSwitch}）`);
  assert.equal($('.is-reading-sentence').dataset.sentenceIndex, '0');
  console.log('✓ 切换原文/译文保持当前段落位置');

  // 在译文句子处切回原文后，再点原文句子并切译文：仍从同段开始
  $('[data-block-index="3"] [data-sentence-index="0"]').click();
  await wait(200);
  assert.match($('#player-chunk-info').textContent, /第 5 \/ 17 句/);
  $('.side-btn[data-read-side="translation"]').click();
  await check(() => $('.is-reading-sentence') && $('.side-btn[data-read-side="translation"]').classList.contains('is-active'));
  const afterSwitch = $('#player-chunk-info').textContent;
  assert.doesNotMatch(afterSwitch, /第 1 \//, '切到译文不应回到第 1 段');
  console.log('✓ 点击原文句子后切换译文仍保持段落');

  // -----------------------------------------------------------------------
  // 站点识别缓存 / 英语 AI 分析复用 / 缓存管理
  // -----------------------------------------------------------------------
  const siteStore = await chrome.storage.local.get(['vb_site_profiles', 'vb_site_materials']);
  const profile = siteStore.vb_site_profiles && siteStore.vb_site_profiles.sites['example.com'];
  assert.ok(profile, '提取后应写入站点语言识别画像');
  assert.equal(profile.lang, 'zh');
  assert.equal(profile.summary.zh.count, 13);
  const material = siteStore.vb_site_materials && siteStore.vb_site_materials.pages['https://example.com/read-slowly'];
  assert.ok(material, '提取后应写入页面朗读稿缓存');
  assert.equal(material.blocks.length, 13);
  assert.equal(material.site, '声译 · 示例文章');
  console.log('✓ 提取后自动写入站点语言识别画像与页面朗读稿缓存');

  // 英语 AI 分析：首次调用模型并写缓存，再次分析直接复用，不重复调用模型
  $('#english-card-btn').click();
  await check(() => $('#english-dialog').hasAttribute('open'));
  const englishInput = $('#english-text');
  englishInput.value = 'Information pours in like a tide. We are skimming an article instead of reading it.';
  englishInput.dispatchEvent(new Event('input', { bubbles: true }));
  const analyzeBtn = $('#english-analyze-btn');
  analyzeBtn.click();
  await check(() => document.querySelectorAll('.english-result-card').length > 0);
  const firstCardCount = document.querySelectorAll('.english-result-card').length;
  assert.ok(firstCardCount >= 5, '模拟 AI 应返回短语与单词');
  let englishStore = await chrome.storage.local.get('vb_english_analysis_cache');
  let englishEntries = Object.values((englishStore.vb_english_analysis_cache || {}).entries || {});
  assert.equal(englishEntries.length, 1);
  assert.equal(englishEntries[0].source.site, '声译 · 示例文章');

  // 设置与文本未变：再点「AI 分析」直接复用缓存
  analyzeBtn.click();
  await check(() => $('#english-status').textContent.includes('已复用'));
  assert.equal(document.querySelectorAll('.english-result-card').length, firstCardCount);
  assert.equal($('#english-reanalyze-btn').hidden, false);
  englishStore = await chrome.storage.local.get('vb_english_analysis_cache');
  assert.equal(Object.keys(englishStore.vb_english_analysis_cache.entries).length, 1);
  console.log('✓ 英语 AI 分析：同文本同设置复用缓存，并显示「重新分析」');

  // 重新分析：忽略缓存重新调用模型并更新同一条缓存
  $('#english-reanalyze-btn').click();
  await check(() => $('#english-status').textContent.includes('已重新分析'));
  englishStore = await chrome.storage.local.get('vb_english_analysis_cache');
  assert.equal(Object.keys(englishStore.vb_english_analysis_cache.entries).length, 1);

  // 切换目标水平 → 缓存键变化，需要重新生成
  const levelSelect = $('#english-level');
  levelSelect.value = 'B2';
  levelSelect.dispatchEvent(new Event('change', { bubbles: true }));
  analyzeBtn.click();
  await wait(120);
  let levelEntryCount = 1;
  for (let i = 0; i < 80 && levelEntryCount < 2; i += 1) {
    await wait(50);
    englishStore = await chrome.storage.local.get('vb_english_analysis_cache');
    levelEntryCount = Object.keys((englishStore.vb_english_analysis_cache || {}).entries || {}).length;
  }
  assert.equal(levelEntryCount, 2, '切换目标水平后应生成新的缓存条目');
  $('#english-dialog').querySelector('[data-close-dialog]').click();
  assert.equal($('#english-dialog').hasAttribute('open'), false);
  console.log('✓ 英语 AI 分析：重新分析更新缓存，改目标水平后重新生成新条目');

  // 缓存管理：站点识别页签展示画像与朗读稿，可逐条删除 / 清空全部
  await chrome.storage.local.set({
    vb_diag_log: [{ t: Date.now(), level: 'error', source: 'offscreen', event: 'audio_paused_drift', message: '状态显示正在朗读，但音频实际处于暂停' }]
  });
  $('#open-settings').click();
  $('#tab-general').click();
  await check(() => $('#site-cache-info').textContent.includes('1 个站点'));
  await check(() => $('#diag-info').textContent.includes('本地已记录 1 条'));
  assert.match($('#diag-info').textContent, /异常 1/);
  assert.ok($('#diag-export-btn'));
  $('#diag-clear-btn').click();
  await check(() => $('#diag-info').textContent.includes('尚未记录'));
  const diagAfterClear = await chrome.storage.local.get('vb_diag_log');
  assert.equal(diagAfterClear.vb_diag_log, undefined);
  console.log('✓ 设置通用页：异常诊断日志计数与清空');
  $('#manage-site-cache-btn').click();
  await check(() => document.querySelectorAll('#cache-site-list .cache-row').length === 2);
  assert.equal($('#cache-tab-site-count').textContent, '2');
  assert.equal($('#cache-panel-site').hidden, false);
  assert.equal($('#cache-panel-audio').hidden, true);
  const materialRow = document.querySelector('#cache-site-list .cache-row[data-key^="page:"]');
  assert.ok(materialRow);
  assert.match(materialRow.textContent, /页面朗读稿/);
  assert.match(materialRow.textContent, /13 段/);
  // 只勾选页面朗读稿并删除 → 站点画像保留
  const materialCheckbox = materialRow.querySelector('input[type="checkbox"]');
  materialCheckbox.checked = true;
  materialCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
  $('#cache-delete-selected-btn').click();
  await check(() => document.querySelectorAll('#cache-site-list .cache-row').length === 1);
  const siteAfter = await chrome.storage.local.get(['vb_site_profiles', 'vb_site_materials']);
  assert.ok(siteAfter.vb_site_profiles.sites['example.com']);
  assert.deepEqual(siteAfter.vb_site_materials.pages, {});
  console.log('✓ 缓存管理：站点识别页签逐条删除页面朗读稿，站点画像保留');

  // AI 分析页签：按站点筛选 + 删除一条 + 清空本类全部
  $('#cache-tab-english').click();
  await check(() => document.querySelectorAll('#cache-english-list .cache-row').length === 2);
  const englishSiteOptions = [...$('#cache-english-site-filter').querySelectorAll('option')].map((option) => option.textContent);
  assert.ok(englishSiteOptions.some((label) => label.includes('声译 · 示例文章')));
  const firstEnglishRow = document.querySelector('#cache-english-list .cache-row');
  const englishCheckbox = firstEnglishRow.querySelector('input[type="checkbox"]');
  englishCheckbox.checked = true;
  englishCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
  $('#cache-delete-selected-btn').click();
  await check(() => document.querySelectorAll('#cache-english-list .cache-row').length === 1);
  $('#cache-clear-all-btn').click();
  $('#cache-clear-all-btn').click();
  await check(() => document.querySelectorAll('#cache-english-list .cache-row').length === 0);
  await wait(100);
  englishStore = await chrome.storage.local.get('vb_english_analysis_cache');
  assert.deepEqual(englishStore.vb_english_analysis_cache.entries, {});
  console.log('✓ 缓存管理：AI 分析页签按站点筛选，删除所选与二次确认清空全部');

  // 语音缓存条目带站点标签（此前播放 / 翻译时已写入）
  $('#cache-tab-audio').click();
  await wait(120);
  assert.match($('#cache-audio-list').textContent, /站点：声译 · 示例文章/);
  console.log('✓ 缓存管理：语音缓存条目显示站点归属');
}

run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
