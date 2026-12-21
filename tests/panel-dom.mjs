// 使用真实侧栏 HTML、入口和预览网关。模拟浏览器媒体接口，不产生声音。
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { installFakeIndexedDB } from '../scripts/fake-indexeddb.mjs';

const { parseHTML } = createRequire(import.meta.url)('linkedom');
const { window } = parseHTML(readFileSync('extension/sidepanel/sidepanel.html', 'utf8'));
const { document, Element, HTMLElement, Event } = window;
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

Object.assign(globalThis, { window, document, Element, HTMLElement, Audio, location: { search: '' } });
window.matchMedia = () => ({ matches: true });
window.getSelection = () => selection;
installFakeIndexedDB();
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
}

run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
