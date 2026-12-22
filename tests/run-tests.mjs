import assert from 'node:assert/strict';
import {
  detectLang, splitSentences, splitLongSentence, buildChunks, buildSentenceChunks, buildReadingChunks,
  measureText, parsePastedText, normalizeBlocks, shortHash, blocksToText, formatClock
} from '../extension/lib/text.js';
import {
  parseSegments, cleanModelOutput, chatCompletionsUrl, translateUnits, registerProvider,
  TranslationError, getBuiltinStatus, TARGET_LANGUAGES, engineLabel
} from '../extension/lib/providers.js';
import { buildVoiceGroups, mergeCatalog, previewTextForVoice, getVoice, optionLabel } from '../extension/lib/voices.js';
import {
  normalizeSettings, normalizeBridgeUrl, clampRate, toEdgeRate, applyManualSpeechChoice,
  AI_PRESETS, DEFAULT_SETTINGS, DEFAULT_LANGUAGE_RATES
} from '../extension/lib/settings.js';
import { makeAudioStorageKey } from '../extension/lib/audio-cache.js';
import {
  normalizeNotionId, toRichText, clipTitle, buildExcerptBlocks, notionCheckConnection,
  notionSaveExcerpt, notionCreateExcerptDatabase, buildVocabCardBlocks, NotionError, NOTION_VERSION
} from '../extension/lib/notion.js';
import {
  normalizeEnglishKey, createEmptyHistory, normalizeEnglishHistory, mergeNotionWordsIntoHistory,
  summarizeHistory, annotateCandidates, recordAnalysisInHistory, recordCardsSaved,
  buildEnglishPrompt, parseEnglishAnalysis, callEnglishAnalysis
} from '../extension/lib/english.js';
import {
  isRetryablePrefetchError, isPermanentPrefetchError, isSystemicPrefetchError,
  prefetchBackoffMs, prefetchWaitingDelayMs, prefetchWaitingMaxRounds, planBatchOutcome
} from '../extension/background/prefetch.js';
import {
  menuPrefersSelection, sessionSpeechForSettings, prefetchFocusIndex, orderedPrefetchTexts, startIndexForBlock
} from '../extension/background/page-session.js';

async function closeMockServer(server) {
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections?.();
  });
}

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('  ✓ ' + name);
  } catch (error) {
    failures.push({ name, error });
    console.error('  ✗ ' + name + '\n    ' + String(error && error.stack || error).split('\n').slice(0, 4).join('\n    '));
  }
}

console.log('\n[text.js]');
await test('detectLang：中文 / 英文 / 中英混排', () => {
  assert.equal(detectLang('让每一段文字，都有声音。'), 'zh');
  assert.equal(detectLang('Every paragraph deserves a voice.'), 'en');
  assert.equal(detectLang('这是 AI 时代，LLM 与 Agent 正在改变工作方式。'), 'zh');
  assert.equal(detectLang('Chrome extension uses edge-tts for speech; 中文 only appears rarely here.'), 'en');
});

await test('splitSentences：中英文句末标点与收尾引号', () => {
  assert.deepEqual(splitSentences('你好。今天天气很好！要出去走走吗？'), ['你好。', '今天天气很好！', '要出去走走吗？']);
  assert.deepEqual(
    splitSentences('Hello world. This is a test! Is it working? Yes.'),
    ['Hello world.', 'This is a test!', 'Is it working?', 'Yes.']
  );
  assert.deepEqual(splitSentences('他说：“走吧。”然后关上了门。'), ['他说：“走吧。”', '然后关上了门。']);
  assert.deepEqual(splitSentences('第一行\n第二行'), ['第一行', '第二行']);
});

await test('splitSentences：不拆小数、缩写、域名与首字母', () => {
  const result = splitSentences('Pi is 3.14 and e.g. this stays. Visit example.com for more. J. K. Rowling wrote it. Done.');
  assert.deepEqual(result, ['Pi is 3.14 and e.g. this stays.', 'Visit example.com for more.', 'J. K. Rowling wrote it.', 'Done.']);
});

await test('splitSentences：长段落里的缩写 / 首字母判断与短文本一致（尾部窗口优化）', () => {
  // 缩写与首字母都出现在远超窗口长度的前缀之后，行为应与短文本完全一致
  assert.deepEqual(splitSentences('x'.repeat(40) + ' mr. tail'), ['x'.repeat(40) + ' mr. tail']);
  assert.deepEqual(splitSentences('x'.repeat(40) + ' J. tail'), ['x'.repeat(40) + ' J. tail']);
  // 前缀刚好落在窗口边界上/下，结果不应改变
  for (const pad of [28, 29, 30, 31, 32, 33, 40]) {
    assert.deepEqual(splitSentences('x'.repeat(pad) + ' no. tail'), ['x'.repeat(pad) + ' no. tail']);
  }
  // 正常句末仍然要拆
  assert.deepEqual(splitSentences('x'.repeat(40) + ' tail. Next one.'), ['x'.repeat(40) + ' tail.', 'Next one.']);
});

await test('splitLongSentence：超长中文按逗号切分且不丢字', () => {
  const long = '这是一段很长的中文句子，'.repeat(12) + '结束。';
  const parts = splitLongSentence(long, 60);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((part) => part.length <= 60));
  assert.equal(parts.join(''), long);
});

await test('buildChunks：块与段落下标对齐、长度受限', () => {
  const blocks = [
    { type: 'h2', text: '第一节' },
    { type: 'p', text: '第一句。第二句！第三句？' },
    { type: 'p', text: 'A long English paragraph. '.repeat(14).trim() }
  ];
  const chunks = buildChunks(blocks, 80);
  assert.ok(chunks.length >= 3);
  assert.ok(chunks.every((chunk) => chunk.text.length <= 80));
  assert.equal(chunks[0].blockIndex, 0);
  assert.equal(chunks[0].text, '第一节');
  assert.ok(chunks.some((chunk) => chunk.blockIndex === 2));
  assert.deepEqual(chunks.map((c) => c.id), chunks.map((_, i) => i));
});

await test('buildChunks：空输入安全', () => {
  assert.deepEqual(buildChunks([], 100), []);
  assert.deepEqual(buildChunks([{ text: '   ' }, { text: '' }], 100), []);
  assert.deepEqual(splitSentences(''), []);
});

await test('buildReadingChunks：逐句拆分保留段落与句序号，超长句按长度切分', () => {
  const blocks = [
    { type: 'p', text: '你好。今天天气很好！要出去走走吗？' },
    { type: 'p', text: 'Hello world. Is this working? Yes.' }
  ];
  const sentences = buildReadingChunks(blocks, 'sentence', 80);
  assert.deepEqual(sentences.map((c) => c.text), ['你好。', '今天天气很好！', '要出去走走吗？', 'Hello world.', 'Is this working?', 'Yes.']);
  assert.deepEqual(sentences.map((c) => c.blockIndex), [0, 0, 0, 1, 1, 1]);
  assert.deepEqual(sentences.map((c) => c.sentenceIndex), [0, 1, 2, 0, 1, 2]);
  assert.deepEqual(sentences.map((c) => c.id), [0, 1, 2, 3, 4, 5]);

  const longSentence = '这是一段很长很长的句子，'.repeat(10) + '终于结束。';
  const pieces = buildSentenceChunks([{ type: 'p', text: longSentence }], 40);
  assert.ok(pieces.length > 1);
  assert.ok(pieces.every((c) => c.blockIndex === 0 && c.sentenceIndex === 0));
  assert.ok(pieces.every((c) => c.text.length <= 40));
  assert.equal(pieces.map((c) => c.text).join(''), longSentence);

  const paragraphs = buildReadingChunks(blocks, 'paragraph', 80);
  assert.equal(paragraphs.length, 2);
  assert.equal(paragraphs[0].blockIndex, 0);
  assert.equal(paragraphs[1].blockIndex, 1);
  assert.equal(paragraphs[0].sentenceIndex, undefined);
});

await test('measureText：字数与时长估算', () => {
  const zh = measureText([{ text: '让每一段文字，都有声音。' }]);
  assert.equal(zh.lang, 'zh');
  assert.equal(zh.unitLabel, '字');
  assert.equal(zh.unitCount, 12);
  const en = measureText([{ text: 'Every paragraph deserves a voice, and every voice deserves care.' }]);
  assert.equal(en.lang, 'en');
  assert.equal(en.unitLabel, '词');
  assert.equal(en.unitCount, 10);
  assert.ok(zh.minutes >= 1 && en.minutes >= 1);
});

await test('parsePastedText：Markdown 结构解析', () => {
  const raw = `# 标题一\n\n## 二级标题\n\n这是**第一段**，带有[链接](https://example.com)与 \`code\`。\n\n- 列表项一\n- 列表项二\n\n> 引用一句话。\n\n---\n\n普通段落\n第二行。`;
  const blocks = parsePastedText(raw);
  assert.deepEqual(blocks.map((b) => b.type), ['h1', 'h2', 'p', 'li', 'li', 'quote', 'p']);
  assert.equal(blocks[2].text, '这是第一段，带有链接与 code。');
  assert.equal(blocks[3].text, '列表项一');
  assert.equal(blocks[6].text, '普通段落第二行。');
});

await test('parsePastedText：空文本与超长单段', () => {
  assert.deepEqual(parsePastedText('   \n\n '), []);
  const long = '这是一句很长的测试文本。'.repeat(120);
  const blocks = parsePastedText(long);
  assert.ok(blocks.length > 1);
  assert.ok(blocks.every((b) => b.text.length <= 1400));
  assert.equal(blocks.map((b) => b.text).join(''), long);
});

await test('normalizeBlocks / blocksToText / shortHash / formatClock', () => {
  const normalized = normalizeBlocks([{ type: 'weird', text: '  hello   world  ' }, null, { type: 'h2', text: 'Title' }]);
  assert.deepEqual(normalized, [{ type: 'p', text: 'hello world' }, { type: 'h2', text: 'Title' }]);
  assert.equal(blocksToText(normalized), 'hello world\n\nTitle');
  assert.equal(shortHash('hello'), shortHash('hello'));
  assert.notEqual(shortHash('hello'), shortHash('hello!'));
  assert.match(shortHash('hello'), /^[0-9a-f]{8}$/);
  assert.equal(formatClock(0), '0:00');
  assert.equal(formatClock(125), '2:05');
});

console.log('\n[providers.js]');
await test('parseSegments：完整标签 / 乱序 / 缺失 / 重复 / 代码围栏', () => {
  assert.deepEqual(parseSegments('<seg id="0">你好</seg>\n<seg id="1">世界</seg>', 2), ['你好', '世界']);
  assert.deepEqual(parseSegments('```\n<seg id="1">B</seg>\n<seg id="0">A</seg>\n```', 2), ['A', 'B']);
  assert.equal(parseSegments('<seg id="0">A</seg>', 2), null);
  assert.equal(parseSegments('<seg id="0">A</seg><seg id="0">B</seg>', 2), null);
  assert.equal(parseSegments('<seg id="0"></seg><seg id="1">B</seg>', 2), null);
  assert.equal(parseSegments('A\nB', 2), null);
});

await test('cleanModelOutput：推理标签与围栏', () => {
  const thinkOpen = '<' + 'think>';
  const thinkClose = '<' + '/think>';
  assert.equal(cleanModelOutput(thinkOpen + 'let me think' + thinkClose + 'Hello'), 'Hello');
  assert.equal(cleanModelOutput('```text\n你好\n```'), '你好');
  assert.equal(cleanModelOutput('  plain  '), 'plain');
});

await test('chatCompletionsUrl：自动补全路径', () => {
  assert.equal(chatCompletionsUrl('https://api.openai.com/v1'), 'https://api.openai.com/v1/chat/completions');
  assert.equal(chatCompletionsUrl('https://api.openai.com/v1/'), 'https://api.openai.com/v1/chat/completions');
  assert.equal(chatCompletionsUrl('https://x.test/v1/chat/completions'), 'https://x.test/v1/chat/completions');
  assert.equal(chatCompletionsUrl('  '), '');
});

await test('registerProvider：自定义适配器可被自动流程调用', async () => {
  const calls = [];
  registerProvider('mock-echo', {
    label: '测试引擎',
    async translateBatch(texts, ctx) {
      calls.push({ n: texts.length, target: ctx.target, hadProgress: typeof ctx.onProgress === 'function' });
      ctx.onProgress(1);
      ctx.onProgress(2);
      return texts.map((text, i) => `[${ctx.target}:${i}] ${text}`);
    }
  });
  assert.equal(engineLabel('mock-echo', {}), '测试引擎');
  const settings = normalizeSettings({ provider: 'mock-echo', customPrompt: '术语表：Agent 保留原文' });
  const result = await translateUnits(['Alpha', 'Beta', 'Alpha'], { target: 'zh-CN', settings, cache: null });
  assert.equal(result.engine, 'mock-echo');
  assert.equal(result.engineLabel, '测试引擎');
  assert.deepEqual(result.translations, ['[zh-CN:0] Alpha', '[zh-CN:1] Beta', '[zh-CN:0] Alpha']);
  assert.deepEqual(calls, [{ n: 2, target: 'zh-CN', hadProgress: true }]);
});

await test('translateUnits：缓存命中与去重', async () => {
  let calls = 0;
  registerProvider('mock-count', {
    label: '计数器',
    async translateBatch(texts, ctx) {
      calls += 1;
      return texts.map((text) => '译:' + text);
    }
  });
  const store = new Map();
  const cache = { get: (key) => store.get(key), set: (key, value) => store.set(key, value) };
  const settings = normalizeSettings({ provider: 'mock-count' });
  const first = await translateUnits(['One', 'Two', 'One'], { target: 'zh-CN', settings, cache });
  assert.equal(first.cachedCount, 0);
  assert.equal(calls, 1);
  assert.equal(store.size, 2);
  const second = await translateUnits(['One', 'Two', 'Three'], { target: 'zh-CN', settings, cache });
  assert.equal(second.cachedCount, 2);
  assert.equal(second.translations[2], '译:Three');
  assert.equal(calls, 2);
});

await test('translateUnits：原文与目标语言相同直接报错', async () => {
  const settings = normalizeSettings({ provider: 'mock-count' });
  await assert.rejects(
    () => translateUnits(['让每一段文字都有声音。'], { target: 'zh-CN', settings }),
    (error) => error instanceof TranslationError && error.code === 'SAME_LANGUAGE'
  );
});

await test('translateUnits：显式选择 openai 但缺少配置时给出明确提示', async () => {
  const settings = normalizeSettings({ provider: 'openai', openai: { baseUrl: '', model: '' } });
  await assert.rejects(
    () => translateUnits(['Hello world'], { target: 'zh-CN', settings }),
    (error) => error instanceof TranslationError && /AI 接口地址|Base URL/.test(error.message)
  );
});

await test('translateUnits：AbortSignal 取消', async () => {
  registerProvider('mock-abort', {
    label: '取消测试',
    async translateBatch() {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    }
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => translateUnits(['Hello'], { target: 'zh-CN', settings: normalizeSettings({ provider: 'mock-abort' }), signal: controller.signal }),
    (error) => error && error.name === 'AbortError'
  );
});

await test('getBuiltinStatus：无 Translator 时优雅降级', async () => {
  const status = await getBuiltinStatus();
  assert.equal(status.supported, false);
  assert.equal(status.state, 'unsupported');
});

// ---- OpenAI 兼容适配器：用本机临时 HTTP 服务模拟模型网关 ----
const { createServer } = await import(process.argv.includes('--memory') ? './memory-http.mjs' : 'node:http');
let gatewayMode = 'tags';
let gatewayRequests = [];
let gatewayInflight = 0;
let gatewayPeak = 0;
let gatewayRateLimitCalls = 0;
const gateway = createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => {
    let body = {};
    try { body = JSON.parse(raw); } catch (error) { body = {}; }
    gatewayRequests.push({ url: req.url, headers: req.headers, body });
    const user = (body.messages || []).find((m) => m.role === 'user')?.content || '';
    const send = (status, payload) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    if (gatewayMode === 'temperature-retry' && 'temperature' in body) {
      send(400, { error: { message: 'temperature is unsupported for this model' } });
      return;
    }
    if (gatewayMode === 'tags') {
      const segs = [...user.matchAll(/<seg id="(\d+)">([\s\S]*?)<\/seg>/g)];
      if (segs.length > 0) {
        const content = segs.map((m) => `<seg id="${m[1]}">译:${m[2]}</seg>`).join('\n');
        send(200, { choices: [{ message: { content } }] });
      } else {
        send(200, { choices: [{ message: { content: '译:' + user } }] });
      }
      return;
    }
    if (gatewayMode === 'slow') {
      // 模拟慢模型：用于验证多批次并发与段落对齐。
      gatewayInflight += 1;
      gatewayPeak = Math.max(gatewayPeak, gatewayInflight);
      setTimeout(() => {
        gatewayInflight -= 1;
        const segs = [...user.matchAll(/<seg id="(\d+)">([\s\S]*?)<\/seg>/g)];
        const content = segs.length > 0
          ? segs.map((m) => `<seg id="${m[1]}">译:${m[2]}</seg>`).join('\n')
          : '译:' + user;
        send(200, { choices: [{ message: { content } }] });
      }, 120);
      return;
    }
    if (gatewayMode === 'rate-limit') {
      // 第一次请求返回 429，验证自动退避重试。
      gatewayRateLimitCalls += 1;
      if (gatewayRateLimitCalls === 1) {
        send(429, { error: { message: 'rate limited' } });
        return;
      }
      const segs = [...user.matchAll(/<seg id="(\d+)">([\s\S]*?)<\/seg>/g)];
      const content = segs.length > 0
        ? segs.map((m) => `<seg id="${m[1]}">译:${m[2]}</seg>`).join('\n')
        : '译:' + user;
      send(200, { choices: [{ message: { content } }] });
      return;
    }
    if (gatewayMode === 'plain') {
      // 模拟不遵守标签格式的模型：批量请求返回普通文本，单段请求正常返回。
      send(200, { choices: [{ message: { content: user.includes('<seg') ? '未按格式返回的批量结果' : '单段译文：' + user } }] });
      return;
    }
    if (gatewayMode === 'temperature-retry') {
      send(200, { choices: [{ message: { content: '温度兼容：' + user } }] });
      return;
    }
    send(500, { error: { message: 'unexpected' } });
  });
});
await new Promise((resolve) => gateway.listen(0, '127.0.0.1', resolve));
const gatewayPort = gateway.address().port;
const gatewaySettings = (extra = {}) => normalizeSettings({
  provider: 'openai',
  openai: { presetId: 'custom', baseUrl: `http://127.0.0.1:${gatewayPort}/v1`, apiKey: 'test-key', model: 'mock-model', temperature: 0.2 },
  ...extra
});

await test('OpenAI 兼容：按 <seg> 标签批量翻译并正确携带鉴权与路径', async () => {
  gatewayMode = 'tags';
  gatewayRequests = [];
  const result = await translateUnits(['First block', 'Second block'], { target: 'zh-CN', settings: gatewaySettings(), cache: null });
  assert.deepEqual(result.translations, ['译:First block', '译:Second block']);
  assert.equal(result.engine, 'openai');
  assert.match(result.engineLabel, /AI · mock-model/);
  assert.equal(gatewayRequests.length, 1);
  assert.equal(gatewayRequests[0].url, '/v1/chat/completions');
  assert.equal(gatewayRequests[0].headers.authorization, 'Bearer test-key');
  assert.equal(gatewayRequests[0].body.model, 'mock-model');
  assert.equal(gatewayRequests[0].body.temperature, 0.2);
  assert.match(gatewayRequests[0].body.messages[0].content, /Simplified Chinese/);
});

await test('OpenAI 兼容：模型不遵守标签格式时自动回退为逐段翻译', async () => {
  gatewayMode = 'plain';
  gatewayRequests = [];
  const result = await translateUnits(['Alpha', 'Beta'], { target: 'zh-CN', settings: gatewaySettings(), cache: null });
  assert.deepEqual(result.translations, ['单段译文：Alpha', '单段译文：Beta']);
  assert.equal(gatewayRequests.length, 3); // 1 次批量 + 2 次单段回退
});

await test('OpenAI 兼容：模型拒绝 temperature 时自动去掉参数重试', async () => {
  gatewayMode = 'temperature-retry';
  gatewayRequests = [];
  const result = await translateUnits(['One block only'], { target: 'zh-CN', settings: gatewaySettings(), cache: null });
  assert.deepEqual(result.translations, ['温度兼容：One block only']);
  assert.equal(gatewayRequests.length, 2);
  assert.equal(gatewayRequests[0].body.temperature, 0.2);
  assert.equal('temperature' in gatewayRequests[1].body, false);
});

await test('OpenAI 兼容：长文多批次小并发翻译，段落顺序与对齐不变', async () => {
  gatewayMode = 'slow';
  gatewayRequests = [];
  gatewayInflight = 0;
  gatewayPeak = 0;
  const texts = Array.from({ length: 14 }, (_, i) => `Paragraph number ${i + 1}`);
  const progress = [];
  const result = await translateUnits(texts, {
    target: 'zh-CN',
    settings: gatewaySettings(),
    cache: null,
    onProgress: (info) => progress.push(info.done)
  });
  assert.deepEqual(result.translations, texts.map((text) => '译:' + text));
  assert.ok(gatewayPeak >= 2, `应当并发执行多个批次，实际峰值 ${gatewayPeak}`);
  assert.ok(gatewayPeak <= 3, `并发不应超过上限 3，实际峰值 ${gatewayPeak}`);
  assert.equal(progress[progress.length - 1], texts.length);
});

await test('OpenAI 兼容：遇到 429 限流自动退避重试一次', async () => {
  gatewayMode = 'rate-limit';
  gatewayRequests = [];
  gatewayRateLimitCalls = 0;
  const result = await translateUnits(['Rate limited block'], { target: 'zh-CN', settings: gatewaySettings(), cache: null });
  assert.deepEqual(result.translations, ['译:Rate limited block']);
  assert.equal(gatewayRequests.length, 2, '应当重试一次');
});

await test('OpenAI 兼容：401 鉴权失败给出可操作提示', async () => {
  const server = createServer((req, res) => {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Incorrect API key provided' } }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = server.address().port;
    const settings = normalizeSettings({ provider: 'openai', openai: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'bad', model: 'mock-model' } });
    await assert.rejects(
      () => translateUnits(['Hello'], { target: 'zh-CN', settings, cache: null }),
      (error) => error instanceof TranslationError && error.code === 'AI_AUTH' && /API Key/.test(error.message) && /Incorrect API key/.test(error.message)
    );
  } finally {
    await closeMockServer(server);
  }
});

await test('OpenAI 兼容：请求可以在进行中被 AbortSignal 取消', async () => {
  const server = createServer(() => { /* 故意不响应，等待客户端取消 */ });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = server.address().port;
    const settings = normalizeSettings({ provider: 'openai', openai: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'k', model: 'slow-model' } });
    const controller = new AbortController();
    const pending = translateUnits(['Hello'], { target: 'zh-CN', settings, signal: controller.signal, cache: null });
    setTimeout(() => controller.abort(), 80);
    let watchdog;
    try {
      await assert.rejects(() => Promise.race([pending, new Promise((_, reject) => { watchdog = setTimeout(() => reject(new Error('取消未及时完成')), 2000); })]), (error) => error && error.name === 'AbortError');
    } finally {
      clearTimeout(watchdog);
    }
  } finally {
    await closeMockServer(server);
  }
});

await closeMockServer(gateway);

console.log('\n[预朗诵缓存键 / 分语言语速 / 同语言切分]');
await test('makeAudioStorageKey：同文本、音色、语速稳定，任一变化生成新键', () => {
  const base = makeAudioStorageKey('让每一段文字都有声音。', 'zh-CN-XiaoxiaoNeural', '+0%');
  assert.equal(base, makeAudioStorageKey('让每一段文字都有声音。', 'zh-CN-XiaoxiaoNeural', '+0%'));
  assert.notEqual(base, makeAudioStorageKey('让每一段文字都有声音。', 'zh-CN-YunxiNeural', '+0%'));
  assert.notEqual(base, makeAudioStorageKey('让每一段文字都有声音。', 'zh-CN-XiaoxiaoNeural', '+20%'));
  assert.notEqual(base, makeAudioStorageKey('让每一段文字都有声音！', 'zh-CN-XiaoxiaoNeural', '+0%'));
  assert.ok(base.startsWith('zh-CN-XiaoxiaoNeural|+0%|'));
  assert.equal(base.split('|').length, 4);
});

await test('分语言默认语速：读取、裁剪、旧设置迁移', () => {
  const defaults = normalizeSettings({});
  assert.deepEqual(defaults.languageRates, DEFAULT_LANGUAGE_RATES);
  assert.equal(defaults.autoRateByLanguage, true);
  assert.equal(defaults.autoPregen, true);
  assert.deepEqual(defaults.notion, { token: '', targetType: 'database', targetId: '', attachAudio: true, vocabTargetId: '' });

  const custom = normalizeSettings({ languageRates: { zh: 0.8, en: 1.25, ja: 9, ko: '0.2', fr: 'abc' } });
  assert.equal(custom.languageRates.zh, 0.8);
  assert.equal(custom.languageRates.en, 1.25);
  assert.equal(custom.languageRates.ja, 2);
  assert.equal(custom.languageRates.ko, 0.5);
  assert.equal(custom.languageRates.fr, 1);
  assert.equal(custom.languageRates.es, 1);

  // 旧版本只有全局 rate 时，各语言默认语速继承它，避免升级后语速突然变化。
  const legacy = normalizeSettings({ rate: 1.3, autoRateByLanguage: false, autoPregen: false });
  assert.equal(legacy.rate, 1.3);
  assert.equal(legacy.languageRates.zh, 1.3);
  assert.equal(legacy.languageRates.en, 1.3);
  assert.equal(legacy.autoRateByLanguage, false);
  assert.equal(legacy.autoPregen, false);

  const notion = normalizeSettings({ notion: { token: '  ntn_abc  ', targetType: 'page', targetId: ' abc ', attachAudio: false } });
  assert.deepEqual(notion.notion, { token: 'ntn_abc', targetType: 'page', targetId: 'abc', attachAudio: false, vocabTargetId: '' });
  assert.equal(normalizeSettings({ notion: { targetType: 'weird' } }).notion.targetType, 'database');
});

console.log('\n[notion.js]');
await test('normalizeNotionId：链接、视图参数、UUID 与非法输入', () => {
  const hex = '0123456789abcdef0123456789abcdef';
  const uuid = '01234567-89ab-cdef-0123-456789abcdef';
  assert.equal(normalizeNotionId(hex), hex);
  assert.equal(normalizeNotionId(uuid), hex);
  assert.equal(normalizeNotionId(`https://www.notion.so/workspace/Reading-Notes-${hex}?pvs=4`), hex);
  assert.equal(normalizeNotionId(`https://www.notion.so/workspace/${uuid}`), hex);
  // 数据库视图链接：路径里是数据库 ID，?v= 是视图 ID，应取路径里的数据库 ID。
  assert.equal(normalizeNotionId(`https://www.notion.so/ws/My-DB-${hex}?v=ffffffffffffffffffffffffffffffff`), hex);
  assert.equal(normalizeNotionId('not-a-notion-link'), '');
  assert.equal(normalizeNotionId(''), '');
  assert.equal(normalizeNotionId('https://example.com/no-id'), '');
});

await test('toRichText / clipTitle：Notion 单对象 2000 字符限制与超长截断', () => {
  const text = '好句'.repeat(1300); // 2600 字符
  const rich = toRichText(text, 1800);
  assert.equal(rich.length, 2);
  assert.equal(rich[0].text.content.length, 1800);
  assert.equal(rich[1].text.content.length, 800);
  assert.equal(rich.map((r) => r.text.content).join(''), text);
  assert.deepEqual(toRichText(''), []);
  const longTitle = clipTitle('字'.repeat(2500), 1900);
  assert.equal(Array.from(longTitle).length, 1900);
  assert.ok(longTitle.endsWith('…'));
});

await test('buildExcerptBlocks：引用、备注、语音、出处书签与分隔线', () => {
  const audioBlock = { object: 'block', type: 'audio', audio: { type: 'file_upload', file_upload: { id: 'u1' } } };
  const blocks = buildExcerptBlocks({
    text: '好句一句。',
    note: '很打动我',
    source: { title: '示例文章', site: '示例站', url: 'https://example.com/post' },
    audioBlocks: [audioBlock],
    divider: true
  });
  assert.deepEqual(blocks.map((b) => b.type), ['quote', 'paragraph', 'audio', 'bookmark', 'paragraph', 'divider']);
  assert.equal(blocks[0].quote.rich_text[0].text.content, '好句一句。');
  assert.equal(blocks[1].paragraph.rich_text[0].text.content, '备注：');
  assert.equal(blocks[1].paragraph.rich_text[1].text.content, '很打动我');
  assert.equal(blocks[3].bookmark.url, 'https://example.com/post');
  assert.match(blocks[4].paragraph.rich_text[0].text.content, /出处：示例文章 · 示例站/);
  const noUrl = buildExcerptBlocks({ text: '本地摘抄', source: { title: '粘贴素材', site: '本地' } });
  assert.deepEqual(noUrl.map((b) => b.type), ['quote', 'paragraph']);
});

// ---- 模拟 Notion API（本地 HTTP 服务） ----
const NOTION_DB_ID = 'aaaaaaaabbbbbbbbccccccccdddddddd';
const NOTION_PAGE_ID = '11111111222222223333333344444444';
const NOTION_CREATED_DB = '99999999888888887777777766666666';
let notionRequests = [];
let notionTokenValid = true;
const notionServer = createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const pathname = url.pathname.replace(/^\/v1/, '');
    let json = null;
    try { json = raw && (req.headers['content-type'] || '').includes('application/json') ? JSON.parse(raw) : null; } catch (error) { json = null; }
    notionRequests.push({ method: req.method, path: pathname, headers: req.headers, body: json, rawLength: raw.length });
    const send = (status, payload) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    if (req.headers.authorization !== 'Bearer good-token' || !notionTokenValid) {
      send(401, { object: 'error', status: 401, code: 'unauthorized', message: 'API token is invalid.' });
      return;
    }
    if (req.headers['notion-version'] !== NOTION_VERSION) {
      send(400, { object: 'error', status: 400, code: 'validation_error', message: 'invalid notion version' });
      return;
    }
    const key = `${req.method} ${pathname}`;
    if (key === 'GET /users/me') {
      send(200, { object: 'user', id: 'bot-1', name: '声译测试集成', bot: { workspace_name: '测试工作区' } });
      return;
    }
    if (key === `GET /databases/${NOTION_DB_ID}`) {
      send(200, {
        object: 'database', id: NOTION_DB_ID, url: `https://www.notion.so/${NOTION_DB_ID}`,
        title: [{ type: 'text', text: { content: '声译摘抄' }, plain_text: '声译摘抄' }],
        properties: {
          '摘抄': { id: 'title', name: '摘抄', type: 'title', title: {} },
          '链接': { id: 'link', name: '链接', type: 'url', url: {} },
          '日期': { id: 'date', name: '日期', type: 'date', date: {} },
          '出处': { id: 'src', name: '出处', type: 'rich_text', rich_text: {} }
        }
      });
      return;
    }
    if (key === `GET /databases/${NOTION_CREATED_DB}`) {
      send(200, {
        object: 'database', id: NOTION_CREATED_DB, url: `https://www.notion.so/${NOTION_CREATED_DB}`,
        title: [{ type: 'text', text: { content: '声译摘抄' }, plain_text: '声译摘抄' }],
        properties: { '摘抄': { type: 'title', title: {} } }
      });
      return;
    }
    if (key === `GET /databases/${'f'.repeat(32)}`) {
      send(404, { object: 'error', status: 404, code: 'object_not_found', message: 'Could not find database.' });
      return;
    }
    if (key === 'POST /databases') {
      if (!json || !json.parent || json.parent.type !== 'page_id' || !/^[0-9a-f]{32}$/.test(json.parent.page_id) || !json.properties || !json.properties['摘抄']) {
        send(400, { object: 'error', status: 400, code: 'validation_error', message: 'body failed validation: parent and properties required' });
        return;
      }
      send(200, { object: 'database', id: NOTION_CREATED_DB, url: `https://www.notion.so/${NOTION_CREATED_DB}`, title: json.title });
      return;
    }
    if (key === `GET /pages/${NOTION_PAGE_ID}`) {
      send(200, {
        object: 'page', id: NOTION_PAGE_ID, url: `https://www.notion.so/${NOTION_PAGE_ID}`,
        properties: { '名称': { id: 'title', type: 'title', title: [{ type: 'text', text: { content: '我的摘抄本' }, plain_text: '我的摘抄本' }] } }
      });
      return;
    }
    if (key === 'POST /file_uploads') {
      send(200, { object: 'file_upload', id: 'upload-1', status: 'pending', upload_url: 'https://upload.example/upload-1' });
      return;
    }
    if (key === 'POST /file_uploads/upload-1/send') {
      if (!(req.headers['content-type'] || '').startsWith('multipart/form-data')) {
        send(400, { object: 'error', status: 400, code: 'validation_error', message: 'multipart required' });
        return;
      }
      send(200, { object: 'file_upload', id: 'upload-1', status: 'uploaded' });
      return;
    }
    if (key === 'POST /pages') {
      send(200, { object: 'page', id: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', url: 'https://www.notion.so/eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' });
      return;
    }
    if (key === `PATCH /blocks/${NOTION_PAGE_ID}/children`) {
      send(200, { object: 'list', results: (json && json.children) || [] });
      return;
    }
    send(404, { object: 'error', status: 404, code: 'object_not_found', message: `no mock for ${key}` });
  });
});
await new Promise((resolve) => notionServer.listen(0, '127.0.0.1', resolve));
const notionBase = `http://127.0.0.1:${notionServer.address().port}/v1`;
const notionConfig = (extra = {}) => ({ token: 'good-token', targetType: 'database', targetId: NOTION_DB_ID, ...extra });

await test('Notion：测试连接识别工作区、数据库标题与属性', async () => {
  notionTokenValid = true; notionRequests = [];
  const result = await notionCheckConnection(notionConfig(), { baseUrl: notionBase });
  assert.equal(result.ok, true);
  assert.equal(result.workspace, '测试工作区');
  assert.equal(result.targetTitle, '声译摘抄');
  assert.deepEqual(result.schema, { titleProp: '摘抄', urlProp: '链接', dateProp: '日期', sourceProp: '出处' });
  assert.equal(notionRequests[0].headers['notion-version'], NOTION_VERSION);
  assert.equal(notionRequests[0].headers.authorization, 'Bearer good-token');

  const pageResult = await notionCheckConnection(notionConfig({ targetType: 'page', targetId: `https://www.notion.so/My-Notes-${NOTION_PAGE_ID}` }), { baseUrl: notionBase });
  assert.equal(pageResult.targetTitle, '我的摘抄本');
  assert.equal(pageResult.targetType, 'page');
});

await test('Notion：数据库模式保存摘抄（属性映射、引用、备注、书签、音频上传）', async () => {
  notionTokenValid = true; notionRequests = [];
  const audioBlob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/mpeg' });
  const result = await notionSaveExcerpt({
    config: notionConfig(),
    text: '朗读，是把眼睛的匆忙，换成耳朵的耐心。',
    note: '适合抄在扉页',
    source: { title: '慢一点读', site: '声译周刊', url: 'https://example.com/read' },
    audioFiles: [{ blob: audioBlob, filename: 'shengyi-1.mp3', caption: '声译朗读 · 晓晓 · 1.00×' }],
    baseUrl: notionBase,
    onProgress: () => {}
  });
  assert.equal(result.ok, true);
  assert.equal(result.targetType, 'database');
  assert.equal(result.audioCount, 1);
  assert.equal(result.url, 'https://www.notion.so/eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee');

  const keys = notionRequests.map((r) => `${r.method} ${r.path}`);
  assert.deepEqual(keys, [
    'POST /file_uploads',
    'POST /file_uploads/upload-1/send',
    `GET /databases/${NOTION_DB_ID}`,
    'POST /pages'
  ]);
  assert.equal(notionRequests[0].body.mode, 'single_part');
  assert.equal(notionRequests[0].body.filename, 'shengyi-1.mp3');
  assert.equal(notionRequests[0].body.content_type, 'audio/mpeg');
  assert.ok(notionRequests[1].rawLength > 50);

  const pageBody = notionRequests[3].body;
  assert.equal(pageBody.parent.database_id, NOTION_DB_ID);
  assert.equal(pageBody.properties['摘抄'].title[0].text.content, '朗读，是把眼睛的匆忙，换成耳朵的耐心。');
  assert.equal(pageBody.properties['链接'].url, 'https://example.com/read');
  assert.equal(pageBody.properties['出处'].rich_text[0].text.content, '慢一点读 · 声译周刊');
  assert.match(pageBody.properties['日期'].date.start, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(pageBody.children.map((b) => b.type), ['quote', 'paragraph', 'audio', 'bookmark', 'paragraph']);
  assert.equal(pageBody.children[2].audio.type, 'file_upload');
  assert.equal(pageBody.children[2].audio.file_upload.id, 'upload-1');
  assert.equal(pageBody.children[2].audio.caption[0].text.content, '声译朗读 · 晓晓 · 1.00×');
  assert.equal(pageBody.children[3].bookmark.url, 'https://example.com/read');
});

await test('Notion：页面模式无语音追加摘抄块', async () => {
  notionTokenValid = true; notionRequests = [];
  const result = await notionSaveExcerpt({
    config: notionConfig({ targetType: 'page', targetId: NOTION_PAGE_ID }),
    text: 'Reading was never a race.',
    note: '',
    source: { title: 'Demo', site: 'example.com', url: '' },
    audioFiles: [],
    baseUrl: notionBase
  });
  assert.equal(result.ok, true);
  assert.equal(result.targetType, 'page');
  assert.equal(result.audioCount, 0);
  assert.equal(result.url, `https://www.notion.so/${NOTION_PAGE_ID}`);
  assert.deepEqual(notionRequests.map((r) => `${r.method} ${r.path}`), [`PATCH /blocks/${NOTION_PAGE_ID}/children`]);
  const children = notionRequests[0].body.children;
  assert.deepEqual(children.map((b) => b.type), ['quote', 'paragraph', 'divider']);
  assert.match(children[1].paragraph.rich_text[0].text.content, /出处：Demo · example.com/);
});

await test('Notion：在父页面下新建摘抄数据库', async () => {
  notionTokenValid = true; notionRequests = [];
  const created = await notionCreateExcerptDatabase({ token: 'good-token' }, `https://www.notion.so/Parent-${NOTION_PAGE_ID}`, { baseUrl: notionBase });
  assert.equal(created.id, NOTION_CREATED_DB);
  assert.equal(created.title, '声译摘抄');
  const body = notionRequests[0].body;
  assert.equal(notionRequests[0].path, '/databases');
  assert.equal(body.parent.page_id, NOTION_PAGE_ID);
  assert.equal(body.title[0].text.content, '声译摘抄');
  assert.deepEqual(Object.keys(body.properties), ['摘抄', '链接', '日期', '出处']);
});

await test('Notion：鉴权失败 / 对象不存在给出可操作的中文提示', async () => {
  notionRequests = [];
  await assert.rejects(
    () => notionCheckConnection(notionConfig({ token: 'bad-token' }), { baseUrl: notionBase }),
    (error) => error instanceof NotionError && error.code === 'NOTION_AUTH' && /Token/.test(error.message)
  );
  await assert.rejects(
    () => notionSaveExcerpt({ config: notionConfig({ targetId: 'f'.repeat(32) }), text: '好句', baseUrl: notionBase }),
    (error) => error instanceof NotionError && error.code === 'NOTION_NOT_FOUND' && /连接/.test(error.message)
  );
  await assert.rejects(
    () => notionSaveExcerpt({ config: { token: '', targetType: 'database', targetId: NOTION_DB_ID }, text: '好句', baseUrl: notionBase }),
    (error) => error instanceof NotionError && error.code === 'NOTION_CONFIG'
  );
  await assert.rejects(
    () => notionSaveExcerpt({ config: notionConfig(), text: '   ', baseUrl: notionBase }),
    (error) => error instanceof NotionError && error.code === 'NOTION_EMPTY'
  );
});

await closeMockServer(notionServer);

console.log('\n[voices.js]');
await test('voice groups：常用音色覆盖中英文并分组', () => {
  const groups = buildVoiceGroups();
  const labels = groups.map((g) => g.label);
  assert.ok(labels.includes('中文 · 普通话'));
  assert.ok(labels.includes('English · 美式'));
  assert.ok(groups.find((g) => g.locale === 'zh-CN').voices.length >= 8);
  const aria = getVoice('en-US-AriaNeural');
  assert.equal(aria.name, 'Aria');
  assert.match(optionLabel(aria), /Aria · 清晰亲和/);
  assert.match(previewTextForVoice('zh-CN-XiaoxiaoNeural'), /声译/);
  assert.match(previewTextForVoice('en-US-AriaNeural'), /Hi, I'm Shengyi/);
});

await test('mergeCatalog：在线音色去重合并且不覆盖常用音色说明', () => {
  const merged = mergeCatalog([
    { shortName: 'zh-CN-XiaoxiaoNeural', gender: 'Female', locale: 'zh-CN' },
    { shortName: 'it-IT-ElsaNeural', gender: 'Female', locale: 'it-IT' },
    { ShortName: 'pt-BR-FranciscaNeural', Gender: 'Female', Locale: 'pt-BR' }
  ]);
  assert.equal(merged.filter((v) => v.shortName === 'zh-CN-XiaoxiaoNeural').length, 1);
  assert.ok(merged.some((v) => v.shortName === 'it-IT-ElsaNeural'));
  assert.ok(merged.some((v) => v.shortName === 'pt-BR-FranciscaNeural'));
  assert.ok(merged.length >= 30);
});

console.log('\n[settings.js]');
await test('normalizeSettings：默认值、裁剪与容错', () => {
  const defaults = normalizeSettings({});
  assert.deepEqual(defaults, DEFAULT_SETTINGS);
  const custom = normalizeSettings({ rate: 9, provider: 'bogus', bridgeUrl: '127.0.0.1:9000/', openai: { temperature: 7 } });
  assert.equal(custom.rate, 2);
  // 未内置的 Provider ID 原样保留，方便 registerProvider 注册自定义引擎。
  assert.equal(custom.provider, 'bogus');
  assert.equal(custom.bridgeUrl, 'http://127.0.0.1:9000');
  assert.equal(custom.openai.temperature, 1.5);
  assert.equal(clampRate('abc'), 1);
  assert.equal(clampRate(0.1), 0.5);
  assert.equal(normalizeBridgeUrl(''), 'http://127.0.0.1:8765');
  assert.ok(AI_PRESETS.some((p) => p.id === 'deepseek'));
  // 朗读粒度：默认按段，可切逐句，非法值回退按段。
  assert.equal(defaults.granularity, 'paragraph');
  assert.equal(normalizeSettings({ granularity: 'sentence' }).granularity, 'sentence');
  assert.equal(normalizeSettings({ granularity: 'word' }).granularity, 'paragraph');
  // 语速转换：与 Edge TTS 百分比参数一致。
  assert.equal(toEdgeRate(1), '+0%');
  assert.equal(toEdgeRate(1.25), '+25%');
  assert.equal(toEdgeRate(0.8), '-20%');
  assert.equal(toEdgeRate(5), '+100%');
  // 分语言默认音色：7 种语言各有默认值，旧设置中的 voiceZh / voiceEn 自动迁移。
  assert.equal(defaults.languageVoices.zh, defaults.voiceZh);
  assert.equal(defaults.languageVoices.en, defaults.voiceEn);
  assert.equal(defaults.languageVoices.ja, 'ja-JP-NanamiNeural');
  assert.equal(defaults.languageVoices.es, 'es-ES-ElviraNeural');
  const customVoices = normalizeSettings({ voiceZh: 'zh-CN-YunxiNeural', languageVoices: { ja: 'ja-JP-KeitaNeural' } });
  assert.equal(customVoices.voiceZh, 'zh-CN-YunxiNeural');
  assert.equal(customVoices.languageVoices.zh, 'zh-CN-YunxiNeural');
  assert.equal(customVoices.languageVoices.ja, 'ja-JP-KeitaNeural');
  assert.equal(customVoices.languageVoices.en, defaults.voiceEn);
  assert.equal(customVoices.voiceEn, customVoices.languageVoices.en);
});



await test('设置：手动选择的语速 / 音色同时写入该语言默认值（换网站后不丢）', () => {
  const base = normalizeSettings({ rate: 1, languageRates: { zh: 1, en: 1 }, voice: 'zh-CN-XiaoxiaoNeural' });
  const afterRate = applyManualSpeechChoice(base, 'zh', { rate: 1.4 });
  assert.equal(afterRate.rate, 1.4);
  assert.equal(afterRate.languageRates.zh, 1.4);
  assert.equal(afterRate.languageRates.en, 1, '不应影响其它语言');
  assert.equal(base.rate, 1, '不修改入参');
  assert.equal(base.languageRates.zh, 1);

  const afterVoice = applyManualSpeechChoice(base, 'en', { voice: 'en-US-AndrewNeural' });
  assert.equal(afterVoice.voice, 'en-US-AndrewNeural');
  assert.equal(afterVoice.languageVoices.en, 'en-US-AndrewNeural');
  assert.equal(afterVoice.languageVoices.zh, base.languageVoices.zh, '不应影响其它语言');

  // 同时给语速与音色
  const both = applyManualSpeechChoice(base, 'ja', { rate: 0.8, voice: 'ja-JP-NanamiNeural' });
  assert.equal(both.rate, 0.8);
  assert.equal(both.languageRates.ja, 0.8);
  assert.equal(both.languageVoices.ja, 'ja-JP-NanamiNeural');

  // 空选择与非法值不应污染设置
  const untouched = applyManualSpeechChoice(base, 'zh', {});
  assert.equal(untouched.rate, base.rate);
  assert.deepEqual(untouched.languageRates, base.languageRates);
  const noLang = applyManualSpeechChoice(base, '', { rate: 1.2 });
  assert.equal(noLang.rate, 1.2);
  assert.deepEqual(noLang.languageRates, base.languageRates, '没有语言时不写分语言默认值');
});

await test('设置：目标语言与固定标记可持久化并原样读回', () => {
  const defaults = normalizeSettings({});
  assert.equal(defaults.targetLang, '');
  assert.equal(defaults.targetLangPinned, false);
  const saved = normalizeSettings({ targetLang: 'ja', targetLangPinned: true, granularity: 'sentence' });
  assert.equal(saved.targetLang, 'ja');
  assert.equal(saved.targetLangPinned, true);
  assert.equal(saved.granularity, 'sentence');
  // 未固定时不应因为残留值而误用
  const loose = normalizeSettings({ targetLang: 'ja' });
  assert.equal(loose.targetLangPinned, false);
});

console.log('\n[prefetch.js]');
await test('预朗诵重试策略：可重试错误与退避时间', () => {
  assert.equal(isRetryablePrefetchError({ code: 'BRIDGE_OFFLINE' }), true);
  assert.equal(isRetryablePrefetchError({ code: 'TTS_NO_AUDIO' }), true);
  assert.equal(isRetryablePrefetchError({ code: 'TTS_TIMEOUT' }), true);
  assert.equal(isRetryablePrefetchError({ status: 429 }), true);
  assert.equal(isRetryablePrefetchError({ status: 503 }), true);
  assert.equal(isRetryablePrefetchError({ status: 400, code: 'INVALID_PARAM' }), false);
  assert.equal(isRetryablePrefetchError({ status: 401 }), false);
  assert.equal(prefetchBackoffMs(1), 700);
  assert.equal(prefetchBackoffMs(2), 1800);
  assert.equal(prefetchBackoffMs(9), 1800);
});

await test('预朗诵错误分类：永久错误 / 系统性错误 / 片段级错误', () => {
  assert.equal(isPermanentPrefetchError({ status: 400 }), true);
  assert.equal(isPermanentPrefetchError({ status: 413 }), true);
  assert.equal(isPermanentPrefetchError({ status: 500 }), false);
  assert.equal(isSystemicPrefetchError({ code: 'BRIDGE_OFFLINE' }), true);
  assert.equal(isSystemicPrefetchError({ code: 'TTS_TIMEOUT' }), true);
  assert.equal(isSystemicPrefetchError({ code: 'TTS_NETWORK' }), true);
  assert.equal(isSystemicPrefetchError({ status: 429 }), true);
  assert.equal(isSystemicPrefetchError(new Error('Failed to fetch')), true);
  // 片段自身的问题（参数错误、微软对这段文本没返回音频）不算系统性故障
  assert.equal(isSystemicPrefetchError({ code: 'TTS_NO_AUDIO', status: 502 }), false);
  assert.equal(isSystemicPrefetchError({ code: 'INVALID_PARAM', status: 400 }), false);
});

await test('预朗诵毒丸隔离：服务可用时只跳过坏片段，不中断整篇', () => {
  const bad = { key: 'k-bad', text: '坏片段' };
  const itemError = { code: 'TTS_NO_AUDIO', status: 502 };
  const first = planBatchOutcome({ failures: [{ item: bad, error: itemError }], successCount: 1, failCounts: {} });
  assert.equal(first.systemic, null);
  assert.equal(first.skip.length, 0);
  assert.equal(first.counts['k-bad'], 1);

  const second = planBatchOutcome({ failures: [{ item: bad, error: itemError }], successCount: 1, failCounts: first.counts });
  assert.equal(second.skip.length, 0);
  assert.equal(second.counts['k-bad'], 2);

  const third = planBatchOutcome({ failures: [{ item: bad, error: itemError }], successCount: 1, failCounts: second.counts });
  assert.equal(third.systemic, null);
  assert.deepEqual(third.skip.map((entry) => entry.item.key), ['k-bad']);

  // 不可重试的参数错误立即跳过
  const permanent = planBatchOutcome({
    failures: [{ item: bad, error: { status: 400, code: 'INVALID_PARAM' } }],
    successCount: 1
  });
  assert.equal(permanent.systemic, null);
  assert.equal(permanent.skip.length, 1);

  // 成功过的片段会清零失败计数（由调用方删除键，这里验证不会误跳过新片段）
  const other = { key: 'k-other', text: '另一段' };
  const fresh = planBatchOutcome({ failures: [{ item: other, error: itemError }], successCount: 1, failCounts: { 'k-bad': 5 } });
  assert.equal(fresh.skip.length, 0);
  assert.equal(fresh.counts['k-other'], 1);
});

await test('预朗诵毒丸隔离：语音桥离线等系统性故障仍然整批退避', () => {
  const item = { key: 'k1', text: '片段' };
  const offline = planBatchOutcome({
    failures: [{ item, error: { code: 'BRIDGE_OFFLINE' } }],
    successCount: 0
  });
  assert.equal(offline.systemic.code, 'BRIDGE_OFFLINE');
  assert.equal(offline.skip.length, 0);

  // 长时间没有任何片段成功时，片段级错误也按系统性故障处理，避免整篇被逐个跳过
  const noRecentSuccess = planBatchOutcome({
    failures: [{ item, error: { code: 'TTS_NO_AUDIO', status: 502 } }],
    successCount: 0,
    lastSuccessAt: Date.now() - 10 * 60 * 1000
  });
  assert.equal(noRecentSuccess.systemic.code, 'TTS_NO_AUDIO');
  assert.equal(noRecentSuccess.skip.length, 0);

  // 最近成功过 → 允许按片段处理（最后一段单独失败不会被当成服务挂了）
  const recent = planBatchOutcome({
    failures: [{ item, error: { code: 'TTS_NO_AUDIO', status: 502 } }],
    successCount: 0,
    lastSuccessAt: Date.now() - 5000
  });
  assert.equal(recent.systemic, null);
  assert.equal(recent.counts.k1, 1);
});

await test('预朗诵退避节奏：快档之后转入慢档且永不到顶', () => {
  // 前 5 轮是秒级快档
  assert.equal(prefetchWaitingDelayMs(1), 3000);
  assert.equal(prefetchWaitingDelayMs(2), 8000);
  assert.equal(prefetchWaitingDelayMs(3), 18000);
  assert.equal(prefetchWaitingDelayMs(4), 35000);
  assert.equal(prefetchWaitingDelayMs(5), 55000);
  // 之后转入分钟级慢档
  assert.equal(prefetchWaitingDelayMs(6), 120000);
  assert.equal(prefetchWaitingDelayMs(7), 300000);
  assert.equal(prefetchWaitingDelayMs(8), 600000);
  // 再往后循环使用最后一档 —— 关键：永远返回有限值，不存在「轮次用完就放弃」
  assert.equal(prefetchWaitingDelayMs(9), 600000);
  assert.equal(prefetchWaitingDelayMs(50), 600000);
  assert.equal(prefetchWaitingDelayMs(1000), 600000);
  // 非法输入兜底到第一档
  assert.equal(prefetchWaitingDelayMs(0), 3000);
  assert.equal(prefetchWaitingDelayMs(-3), 3000);
  assert.equal(prefetchWaitingDelayMs(NaN), 3000);
  assert.ok(prefetchWaitingMaxRounds() > 0);
});

await test('预朗诵整批失败时系统性故障优先，不会被当成毒丸丢弃', () => {
  const item = { key: 'k1', text: '片段' };
  // 一批里同时有网络错误和片段级错误，且本批一个都没成功：
  // 旧实现在这里会走片段分支、丢弃网络错误，把内容当成毒丸永久跳过。
  const mixed = planBatchOutcome({
    failures: [
      { item, error: { code: 'TTS_NETWORK', status: 502 } },
      { item: { key: 'k2', text: '另一段' }, error: { code: 'TTS_NO_AUDIO', status: 502 } }
    ],
    successCount: 0,
    lastSuccessAt: Date.now() - 2000
  });
  assert.equal(mixed.systemic.code, 'TTS_NETWORK', '网络故障应优先作为系统性原因');
  assert.equal(mixed.skip.length, 0, '本批全失败时不应跳过任何片段');

  // 本批有成功 → 服务确实健康，片段级错误照旧按毒丸处理
  const healthy = planBatchOutcome({
    failures: [{ item: { key: 'k2', text: '另一段' }, error: { code: 'TTS_NO_AUDIO', status: 502 } }],
    successCount: 1
  });
  assert.equal(healthy.systemic, null);
  assert.equal(healthy.counts.k2, 1);
});

await test('预朗诵跳过区分永久与暂时：参数错误永久跳过，毒丸暂时挂起', () => {
  const bad = { key: 'k-bad', text: '坏片段' };
  const itemError = { code: 'TTS_NO_AUDIO', status: 502 };

  // 参数错误：重试无用，永久跳过
  const permanent = planBatchOutcome({
    failures: [{ item: bad, error: { status: 400, code: 'INVALID_PARAM' } }],
    successCount: 1
  });
  assert.equal(permanent.skip.length, 1);
  assert.equal(permanent.skip[0].permanent, true, '参数错误应标记为永久跳过');

  // 毒丸：只是暂时挂起，服务恢复后要能回来重试
  const third = planBatchOutcome({
    failures: [{ item: bad, error: itemError }],
    successCount: 1,
    failCounts: { 'k-bad': 2 }
  });
  assert.equal(third.skip.length, 1);
  assert.equal(third.skip[0].permanent, false, '毒丸应标记为暂时挂起，而不是永久丢弃');
});

console.log('\n[english.js]');
await test('normalizeEnglishKey：大小写、标点、撇号与空格归一', () => {
  assert.equal(normalizeEnglishKey('  Make a Decision! '), 'make a decision');
  assert.equal(normalizeEnglishKey('Don’t   give up'), "don't give up");
  assert.equal(normalizeEnglishKey('well-known'), 'well known');
  assert.equal(normalizeEnglishKey('...'), '');
});

await test('英语学习历史：陌生 → 复习 → 已掌握，并合并 Notion 历史词', () => {
  let history = createEmptyHistory();
  const analysis = {
    phrases: [{ text: 'make a decision', meaning: '做决定', example: 'She made a decision.', level: 'b1' }],
    words: [{ word: 'tide', meaning: '潮水', level: 'B2' }, { word: 'skim', meaning: '略读' }]
  };
  const first = annotateCandidates(analysis, history);
  assert.equal(first.length, 3);
  assert.ok(first.every((item) => item.status === 'new'));
  assert.equal(first[0].kind, 'phrase');
  assert.equal(first[0].level, 'B1');

  history = recordAnalysisInHistory(history, first, { sourceTitle: 'Test Article' });
  assert.equal(Object.keys(history.words).length, 3);
  assert.equal(history.words.tide.seenCount, 1);

  const second = annotateCandidates(analysis, history);
  assert.ok(second.every((item) => item.status === 'review'));
  assert.equal(second.find((item) => item.key === 'tide').exposures, 2);

  history.words.tide.status = 'known';
  const third = annotateCandidates(analysis, history);
  assert.equal(third.find((item) => item.key === 'tide').status, 'known');
  assert.equal(third.find((item) => item.key === 'skim').status, 'review');

  const merged = mergeNotionWordsIntoHistory(history, ['make a decision', 'reluctant']);
  assert.equal(merged.words.reluctant.status, 'learning');
  assert.equal(merged.words.reluctant.cardCount, 1);
  assert.equal(merged.words.tide.status, 'known');
  assert.equal(summarizeHistory(merged).mastered.includes('tide'), true);
  assert.equal(summarizeHistory(merged).learning.includes('reluctant'), true);

  history = recordCardsSaved(history, [third[1], third[2]], { sourceTitle: 'Test Article' });
  assert.equal(history.words.skim.cardCount, 1);
  assert.equal(history.words.skim.status, 'learning');
  assert.equal(history.words.tide.status, 'known');
});

await test('buildEnglishPrompt / parseEnglishAnalysis：提示词包含历史与 JSON 结构，解析容错', () => {
  const history = recordAnalysisInHistory(createEmptyHistory(), [
    { text: 'tide', kind: 'word', meaning: '潮水' },
    { text: 'make a decision', kind: 'phrase', meaning: '做决定' }
  ]);
  history.words.tide.status = 'known';
  const prompt = buildEnglishPrompt({ text: 'Information pours in like a tide.', history, level: 'b2' });
  assert.ok(prompt.system.includes('JSON'));
  assert.ok(prompt.user.includes('CEFR B2'));
  assert.ok(prompt.user.includes('tide'));
  assert.ok(prompt.user.includes('make a decision'));

  const parsed = parseEnglishAnalysis('```json\n{"phrases":[{"text":"make a decision","meaning":"做决定","level":"b1"}],"words":[{"word":"reluctant","phonetic":"/rɪˈlʌktənt/","meaning":"不情愿的","level":"C2"}]}\n```');
  assert.equal(parsed.phrases.length, 1);
  assert.equal(parsed.phrases[0].level, 'B1');
  assert.equal(parsed.words[0].phonetic, '/rɪˈlʌktənt/');
  assert.equal(parsed.words[0].partOfSpeech, '');
  // 去重与空项过滤
  const dedup = parseEnglishAnalysis('{"phrases":[{"text":"make a decision"},{"text":"Make a Decision!"}],"words":[{"word":""},{"word":"tide"}]}');
  assert.equal(dedup.phrases.length, 1);
  assert.equal(dedup.words.length, 1);
  assert.throws(() => parseEnglishAnalysis('not json at all'), /JSON/);
  assert.throws(() => parseEnglishAnalysis('{"phrases":[],"words":[]}'), /没有返回/);
});

await test('callEnglishAnalysis：OpenAI 兼容请求与错误映射', async () => {
  const originalFetch = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (url, init) => {
    captured = { url, body: JSON.parse(init.body), headers: init.headers };
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"phrases":[{"text":"make a decision","meaning":"做决定"}],"words":[{"word":"tide","meaning":"潮水"}]}' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const result = await callEnglishAnalysis({
      settings: normalizeSettings({ openai: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', apiKey: '' } }),
      text: 'Information pours in like a tide.', history: createEmptyHistory(), level: 'B1'
    });
    assert.equal(result.phrases.length, 1);
    assert.equal(result.words[0].text, 'tide');
    assert.equal(captured.url, 'http://127.0.0.1:11434/v1/chat/completions');
    assert.equal(captured.body.model, 'qwen2.5:7b');
    assert.equal(captured.body.messages.length, 2);
    assert.equal(captured.headers.Authorization, undefined);

    await assert.rejects(
      () => callEnglishAnalysis({ settings: normalizeSettings({ openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', apiKey: '' } }), text: 'Hello world.', history: createEmptyHistory() }),
      /还没有配置 AI 大模型/
    );
    await assert.rejects(
      () => callEnglishAnalysis({ settings: normalizeSettings({ openai: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b' } }), text: '你好，世界。', history: createEmptyHistory() }),
      /英文内容/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await test('buildVocabCardBlocks：例句、AI 解析、来源链接与间隔复习清单', () => {
  const blocks = buildVocabCardBlocks({
    text: 'make a decision', meaning: '做决定', example: 'She made a decision to listen.',
    note: '搭配：make / reach a decision', reason: '高频搭配', status: 'new'
  }, { title: 'Test Article', url: 'https://example.com/post' });
  const types = blocks.map((block) => block.type);
  assert.deepEqual(types.slice(0, 2), ['quote', 'paragraph']);
  assert.ok(types.includes('bulleted_list_item'));
  assert.ok(types.includes('heading_3'));
  assert.equal(types.filter((type) => type === 'to_do').length, 3);
  const sourceBlock = blocks.find((block) => block.type === 'bulleted_list_item');
  assert.ok(sourceBlock.bulleted_list_item.rich_text.some((item) => item.text && item.text.link && item.text.link.url === 'https://example.com/post'));
  assert.ok(blocks.filter((block) => block.type === 'to_do').every((block) => block.to_do.checked === false));
});

await test('原文朗读右键菜单：只有右键落在选区上才优先读选区', () => {
  // page 上下文：Chrome 不带 selectionText；页面里残留的旧选区不应被当作朗读内容
  assert.equal(menuPrefersSelection({ menuItemId: 'vb-read-inline' }), false);
  assert.equal(menuPrefersSelection({ menuItemId: 'vb-read-inline', selectionText: '' }), false);
  assert.equal(menuPrefersSelection({ menuItemId: 'vb-read-inline', selectionText: '   ' }), false);
  // selection 上下文：带 selectionText，才优先读选区
  assert.equal(menuPrefersSelection({ menuItemId: 'vb-read-inline', selectionText: 'hello' }), true);
  // 容错
  assert.equal(menuPrefersSelection(null), false);
  assert.equal(menuPrefersSelection(undefined), false);
});

await test('原文朗读会话：设置变化时按当前语种重新取分语言语速与音色', () => {
  const settings = normalizeSettings({
    rate: 1,
    autoVoice: true,
    autoRateByLanguage: true,
    languageRates: { zh: 1.3, en: 0.8, ja: 1, ko: 1, fr: 1, de: 1, es: 1 },
    languageVoices: { zh: 'zh-CN-YunxiNeural', en: 'en-US-GuyNeural' }
  });
  const enSession = { lang: 'en', voice: 'en-US-AriaNeural', rate: 1 };
  const en = sessionSpeechForSettings(enSession, settings);
  assert.equal(en.rate, 0.8);
  assert.equal(en.voice, 'en-US-GuyNeural');
  const zhSession = { lang: 'zh', voice: 'zh-CN-XiaoxiaoNeural', rate: 1 };
  assert.equal(sessionSpeechForSettings(zhSession, settings).rate, 1.3);
  // 关闭「切换语言时自动应用」：保留会话当前值，不覆盖朗读条上的手动调整
  const manual = normalizeSettings({
    rate: 1,
    autoVoice: false,
    autoRateByLanguage: false,
    languageRates: { zh: 1.3, en: 0.8 },
    languageVoices: { zh: 'zh-CN-YunxiNeural', en: 'en-US-GuyNeural' }
  });
  const kept = sessionSpeechForSettings(enSession, manual);
  assert.equal(kept.rate, 1);
  assert.equal(kept.voice, 'en-US-AriaNeural');
});

await test('原文朗读重启：按停止时的段落定位起始 chunk', () => {
  const chunks = [
    { text: 'A1', blockIndex: 0 },
    { text: 'A2', blockIndex: 0 },
    { text: 'B1', blockIndex: 1 },
    { text: 'B2', blockIndex: 1 },
    { text: 'C1', blockIndex: 2 },
    { text: 'C2', blockIndex: 2 }
  ];
  assert.equal(startIndexForBlock(chunks, 0), 0);
  assert.equal(startIndexForBlock(chunks, 1), 2, '第 2 段对应第一个 blockIndex>=1 的 chunk');
  assert.equal(startIndexForBlock(chunks, 2), 4);
  assert.equal(startIndexForBlock(chunks, 99), 0, '越界段落回退到开头');
  assert.equal(startIndexForBlock(chunks, -3), 0);
  assert.equal(startIndexForBlock(chunks, null), 0);
  assert.equal(startIndexForBlock([], 2), 0);
  // 段落被拆成多个 chunk 时仍从该段第一个 chunk 开始
  const split = [{ text: 'A', blockIndex: 0 }, { text: 'B1', blockIndex: 1 }, { text: 'B2', blockIndex: 1 }, { text: 'C', blockIndex: 2 }];
  assert.equal(startIndexForBlock(split, 1), 1);
  assert.equal(startIndexForBlock(split, 2), 3);
});

await test('原文朗读朗读条：会话失效时会清除假播放态并可从当前段重启', async () => {
  // 源码级回归：后台必须用 NO_SESSION 标记会话已结束，朗读条必须把 playing/loading 复位并支持 restart。
  const { readFileSync } = await import('node:fs');
  const bg = readFileSync('extension/background/page-session.js', 'utf8');
  const page = readFileSync('extension/content/page-reader.js', 'utf8');
  assert.match(bg, /code:\s*'NO_SESSION'/);
  assert.match(bg, /action === 'restart'[\s\S]{0,900}startInlineReading\(tab,\s*\{\s*preferSelection:\s*false,\s*startBlockIndex/);
  assert.match(page, /function markSessionLost[\s\S]{0,500}playing:\s*false[\s\S]{0,80}loading:\s*false/);
  assert.match(page, /if \(result && result\.code === 'NO_SESSION'\)\s*\{?\s*markSessionLost\(message\)/);
  assert.match(page, /function restartReading[\s\S]{0,500}action: 'restart'/);
  assert.match(page, /if \(sessionLost\)\s*\{[\s\S]{0,80}restartReading\(currentBlockIndex\(\)\)/);
});

await test('原文朗读播放：滚动 / 系统外部暂停时自动续播，失败则同步已暂停，不留在假播放态', async () => {
  const { readFileSync } = await import('node:fs');
  const off = readFileSync('extension/offscreen/offscreen.js', 'utf8');
  const page = readFileSync('extension/content/page-reader.js', 'utf8');
  // 外部暂停（pause 事件且状态仍为 playing/loading=false）→ 自动续播；失败或风暴 → 同步 paused + 提示
  assert.match(off, /audio\.addEventListener\('pause',[\s\S]{0,220}handleExternalPause\(/);
  assert.match(off, /function handleExternalPause[\s\S]{0,260}state\.active \|\| state\.loading \|\| !state\.playing/);
  assert.match(off, /event:\s*'audio_paused_external'/);
  assert.match(off, /event:\s*'audio_resumed_external'/);
  assert.match(off, /event:\s*'audio_resume_external_failed'[\s\S]{0,500}emit\(\)/);
  assert.match(off, /event:\s*'audio_pause_storm'/);
  // 状态漂移：ended 卡住要续读下一段；AbortError 必须 emit，不能静默停在「正在朗读」
  assert.match(off, /event:\s*'audio_ended_stall'[\s\S]{0,220}playIndex\(state\.currentIndex \+ 1, true\)/);
  const abortBranches = off.match(/error\.name === 'AbortError'\)\s*\{[\s\S]{0,240}/g) || [];
  assert.ok(abortBranches.length >= 2, '应处理 playIndex 与 togglePlayback 的 AbortError');
  abortBranches.forEach((block) => assert.match(block, /emit\(\)/, 'AbortError 分支必须同步状态给朗读条'));
  // 滚动页面：图标用缓存坐标轻量定位（滚动帧不再逐段做 Range 布局测量）；滚动中的误触点击不跳段
  const positionFn = page.match(/function positionBlockIcons\(\)[\s\S]*?\n  \}/);
  assert.ok(positionFn, '缺少 positionBlockIcons');
  assert.ok(!/blockFirstLineRect\(/.test(positionFn[0]), '滚动定位不应逐段强制测量布局');
  assert.match(page, /function measureIconPositions\(\)[\s\S]{0,900}iconPositions = positions/);
  assert.match(page, /function onReaderScroll\(\)[\s\S]{0,120}lastScrollAt = Date\.now\(\)/);
  assert.match(page, /Date\.now\(\) - lastScrollAt < 300/);
});

await test('原文朗读预朗诵顺序：从当前段落起向后优先，再补前面的段落', () => {
  const chunks = [
    { text: 'A1', blockIndex: 0 },
    { text: 'A2', blockIndex: 0 },
    { text: 'B1', blockIndex: 1 },
    { text: 'B2', blockIndex: 1 },
    { text: 'C1', blockIndex: 2 },
    { text: 'C2', blockIndex: 2 }
  ];
  // 逐句模式下当前停在第 2 段第 2 句 → 预朗诵仍从第 2 段开头（B1）起，先向后（C 段）再回头补 A 段
  assert.equal(prefetchFocusIndex({ currentIndex: 3 }, chunks), 2);
  assert.deepEqual(orderedPrefetchTexts({ currentIndex: 3 }, chunks), ['B1', 'B2', 'C1', 'C2', 'A1', 'A2']);
  // 当前正好在第 1 段：保持原顺序
  assert.deepEqual(orderedPrefetchTexts({ currentIndex: 0 }, chunks), ['A1', 'A2', 'B1', 'B2', 'C1', 'C2']);
  // 当前在最末段：只补前面的段落
  assert.deepEqual(orderedPrefetchTexts({ currentIndex: 5 }, chunks), ['C1', 'C2', 'A1', 'A2', 'B1', 'B2']);
  // 越界与空输入容错
  assert.equal(prefetchFocusIndex({ currentIndex: 99 }, chunks), 4);
  assert.equal(prefetchFocusIndex(null, chunks), 0);
  assert.deepEqual(orderedPrefetchTexts({ currentIndex: 0 }, []), []);
});

console.log(`\n结果：${passed} 项通过，${failures.length} 项失败`);
if (failures.length) process.exit(1);
