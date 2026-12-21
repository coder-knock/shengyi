// 站点识别复用验收：模拟「再次打开同一网站」时，尊重缓存有效期直接复用
// 上次的正文朗读稿与语言段选择，不再重新提取 / 重新识别，也不重复调用语音桥。
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { installFakeIndexedDB } from '../scripts/fake-indexeddb.mjs';

const { parseHTML } = createRequire(import.meta.url)('linkedom');
const { window } = parseHTML(readFileSync('extension/sidepanel/sidepanel.html', 'utf8'));
const { document, Element, HTMLElement, Event, HTMLInputElement } = window;
let selection = null;

Element.prototype.scrollIntoView = function () {};
Object.defineProperty(window.HTMLSelectElement.prototype, 'value', {
  configurable: true,
  get() { return this._value || ''; },
  set(value) { this._value = value; }
});

class Audio extends EventTarget {
  readyState = 0;
  play() { this.readyState = 2; return Promise.resolve(); }
  load() {}
  pause() {}
  removeAttribute() { this.src = ''; this.readyState = 0; }
}

Object.assign(globalThis, { window, document, Element, HTMLElement, HTMLInputElement, Audio, location: { search: '' } });
window.matchMedia = () => ({ matches: true });
window.getSelection = () => selection;
installFakeIndexedDB();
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
    set(value) { if (value) this.setAttribute('open', ''); else this.removeAttribute('open'); }
  });
});
await import('../preview/mock-chrome.js');
const settings = await chrome.storage.local.get('vb_settings');
Object.assign(settings.vb_settings, { autoPregen: false, autoReadTranslation: false });

const $ = (selector) => document.querySelector(selector);
async function check(fn, label) {
  for (let i = 0; i < 120; i += 1) {
    if (fn()) return;
    await wait(50);
  }
  throw new Error('等待超时：' + label);
}

// 预置「上次访问同一站点」留下的缓存：混排的中文 / English 朗读稿 + 记住的 English 段筛选。
const savedAt = Date.now() - 30 * 1000;
const cachedBlocks = [
  { type: 'p', text: '这是缓存里的中文段落一，内容足够长以便被识别为中文。' },
  { type: 'p', text: '这是缓存里的中文段落二，内容足够长以便被识别为中文。' },
  { type: 'p', text: 'This is the cached English paragraph used to verify the remembered language filter.' }
];
await chrome.storage.local.set({
  vb_site_profiles: {
    version: 1,
    sites: {
      'example.com': {
        host: 'example.com',
        name: '缓存站点',
        lang: 'zh',
        summary: { zh: { count: 2, chars: 48 }, en: { count: 1, chars: 80 } },
        filter: 'en',
        version: 1,
        updatedAt: savedAt
      }
    }
  },
  vb_site_materials: {
    version: 1,
    pages: {
      'https://example.com/read-slowly': {
        url: 'https://example.com/read-slowly',
        host: 'example.com',
        site: '缓存站点',
        title: '缓存里的文章',
        blocks: cachedBlocks,
        truncated: false,
        chars: 128,
        savedAt,
        version: 1
      }
    }
  }
});

await import('../extension/sidepanel/sidepanel.js');
await check(() => $('.reader-block-body'), '复用缓存的朗读稿渲染');

// 1) 没有重新调用正文提取
assert.equal(window.__shengyiPreview.extractCalls, 0, '同一页面应复用缓存，不再提取正文');
assert.equal($('#material-title').textContent, '缓存里的文章');
assert.match($('#material-byline').textContent, /已复用上次识别/);
console.log('✓ 再次打开同一网站：复用页面朗读稿缓存，不重新提取正文');

// 2) 沿用站点记住的语言段筛选：只显示 English 段
assert.equal($('#lang-filter').hidden, false);
assert.ok($('.lang-chip[data-lang="en"]').classList.contains('is-active'), '应沿用站点记住的 English 段');
assert.match($('#lang-filter-note').textContent, /已沿用本站上次选择：English 段/);
const bodies = [...document.querySelectorAll('.reader-block-body')];
assert.equal(bodies.length, 1, '只应渲染 English 段');
assert.match(bodies[0].textContent, /cached English paragraph/);
console.log('✓ 沿用站点记住的「同语言段」选择，只渲染并朗读 English 段');

// 3) 在页面上切换语言段：写回站点画像，下次继续沿用
$('.lang-chip[data-lang="zh"]').click();
await wait(150);
let stored = await chrome.storage.local.get('vb_site_profiles');
assert.equal(stored.vb_site_profiles.sites['example.com'].filter, 'zh');
assert.equal(document.querySelectorAll('.reader-block-body').length, 2);
console.log('✓ 切换语言段会写回站点画像，下次打开继续复用');

// 4) 手动点「提取本页」：强制重新识别并刷新该站点的朗读稿缓存
$('#extract-btn').click();
await check(() => $('#material-title').textContent.includes('慢一点读'), '手动提取本页');
assert.equal(window.__shengyiPreview.extractCalls, 1, '手动「提取本页」应强制重新提取');
stored = await chrome.storage.local.get(['vb_site_profiles', 'vb_site_materials']);
const refreshed = stored.vb_site_materials.pages['https://example.com/read-slowly'];
assert.equal(refreshed.title, '慢一点读，才能听见文字里的声音');
assert.equal(refreshed.blocks.length, 13);
assert.equal(refreshed.site, '声译 · 示例文章');
assert.equal(refreshed.blocks[0].text, window.__shengyiPreview.article.blocks[0].text);
assert.equal($('#material-byline').textContent.includes('已复用上次识别'), false);
console.log('✓ 手动「提取本页」强制刷新并更新站点朗读稿缓存');

process.exit(0);
