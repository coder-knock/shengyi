/* 声译 · 预览用 Mock（仅用于本地视觉 / 交互验收，不随扩展打包） */
(() => {
  const params = new URLSearchParams(location.search);
  const scenario = params.get('scenario') || 'article';
  const store = {
    vb_settings: {
      bridgeUrl: 'http://127.0.0.1:8765',
      provider: 'auto',
      autoExtract: true,
      autoVoice: true,
      rate: 1.0,
      openai: { presetId: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '', model: 'qwen2.5:7b', temperature: 0.2 }
    }
  };
  const sessionStore = {};
  let hasSelection = scenario !== 'noselect';
  let synthOffline = false;
  let notionRequests = [];
  let notionUploadSeq = 0;
  const messageListeners = [];

  function makeStorage(backing) {
    return {
      async get(keys) {
        if (typeof keys === 'string') return { [keys]: backing[keys] };
        if (Array.isArray(keys)) {
          const out = {};
          keys.forEach((k) => { if (k in backing) out[k] = backing[k]; });
          return out;
        }
        return { ...backing };
      },
      async set(obj) { Object.assign(backing, obj); },
      async remove(keys) {
        (Array.isArray(keys) ? keys : [keys]).forEach((k) => delete backing[k]);
      }
    };
  }

  const ARTICLE = {
    title: '慢一点读，才能听见文字里的声音',
    url: 'https://example.com/read-slowly',
    site: '声译 · 示例文章',
    blocks: [
      { type: 'h2', text: '我们读得太快，却记得太少' },
      { type: 'p', text: '信息像潮水一样涌来。大多数时候，我们并不是在读一篇文章，而是在扫过一行又一行的字，急着知道结论，急着翻到下一段。' },
      { type: 'p', text: '可真正留在心里的，往往不是那些被匆匆扫过的句子，而是某一段让你停下来、重新读了一遍的话。' },
      { type: 'quote', text: '朗读，是把眼睛的匆忙，换成耳朵的耐心。' },
      { type: 'h2', text: '让耳朵替你读完' },
      { type: 'p', text: '当文字被读出声，节奏就慢了下来。你会听见句子的呼吸，也会更容易发现作者藏在转折里的意思。' },
      { type: 'p', text: '声译用自然的语音把网页变成有声稿：中文可以用晓晓的温暖，英文可以交给 Aria 的清晰；遇到读不顺的地方，换一个音色，或者把语速调慢一点。' },
      { type: 'h2', text: '听不懂的地方，就翻译' },
      { type: 'p', text: '如果文章是英文，点一下「一键翻译」，对照着听完，再切到译文朗读。遇到不认识的词，也不必离开这一页。' },
      { type: 'li', text: '选一个舒服的音色，先试听一句。' },
      { type: 'li', text: '把语速调到能跟得上的位置。' },
      { type: 'li', text: '遇到长文，分段听，比一口气读完更容易记住。' },
      { type: 'p', text: '阅读从来不是比赛。慢一点，你听见的会更多。' }
    ]
  };

  const MIXED_ARTICLE = {
    ...ARTICLE,
    title: '慢一点读（中英混排示例）',
    blocks: [
      { type: 'h2', text: '我们读得太快，却记得太少' },
      { type: 'p', text: '信息像潮水一样涌来。大多数时候，我们并不是在读一篇文章，而是在扫过一行又一行的字，急着知道结论，急着翻到下一段。' },
      { type: 'quote', text: '朗读，是把眼睛的匆忙，换成耳朵的耐心。' },
      { type: 'p', text: 'Reading aloud trades the hurry of the eyes for the patience of the ears. When a sentence is spoken, you begin to hear its rhythm and its pauses.' },
      { type: 'h2', text: '让耳朵替你读完' },
      { type: 'p', text: '当文字被读出声，节奏就慢了下来。你会听见句子的呼吸，也会更容易发现作者藏在转折里的意思。' },
      { type: 'h2', text: 'A slower way to read' },
      { type: 'p', text: 'Listening to a long article in sections helps you notice what you usually skip when your eyes rush ahead of your attention.' },
      { type: 'p', text: '阅读从来不是比赛。慢一点，你听见的会更多。' }
    ]
  };
  const BASE_ARTICLE = scenario === 'mixed' ? MIXED_ARTICLE : ARTICLE;

  const TRANSLATIONS = {
    '我们读得太快，却记得太少': 'We read too fast, and remember too little',
    '信息像潮水一样涌来。大多数时候，我们并不是在读一篇文章，而是在扫过一行又一行的字，急着知道结论，急着翻到下一段。': 'Information pours in like a tide. Most of the time we are not really reading an article; we are skimming line after line, eager for the conclusion and eager to move on.',
    '可真正留在心里的，往往不是那些被匆匆扫过的句子，而是某一段让你停下来、重新读了一遍的话。': 'Yet what stays with us is rarely the sentences we rushed past. It is usually a passage that made us stop and read it once more.',
    '朗读，是把眼睛的匆忙，换成耳朵的耐心。': 'Reading aloud trades the hurry of the eyes for the patience of the ears.',
    '让耳朵替你读完': 'Let your ears finish the page',
    '当文字被读出声，节奏就慢了下来。你会听见句子的呼吸，也会更容易发现作者藏在转折里的意思。': 'When words are spoken aloud, the pace slows down. You begin to hear the breathing of each sentence, and it becomes easier to notice what the author hid inside a turn of phrase.',
    '声译用自然的语音把网页变成有声稿：中文可以用晓晓的温暖，英文可以交给 Aria 的清晰；遇到读不顺的地方，换一个音色，或者把语速调慢一点。': 'Shengyi turns web pages into spoken manuscripts with natural voices: warm Xiaoxiao for Chinese, clear Aria for English. If a passage feels off, try another voice or slow things down a little.',
    '听不懂的地方，就翻译': 'When a sentence escapes you, translate it',
    '如果文章是英文，点一下「一键翻译」，对照着听完，再切到译文朗读。遇到不认识的词，也不必离开这一页。': 'If the article is in English, click Translate once, listen side by side, then switch to the translation. You never have to leave the page to look up a word.',
    '选一个舒服的音色，先试听一句。': 'Pick a voice that feels comfortable and preview a single line.',
    '把语速调到能跟得上的位置。': 'Set the speaking rate to something you can follow.',
    '遇到长文，分段听，比一口气读完更容易记住。': 'For long reads, listening in sections helps you remember more than rushing through in one go.',
    '阅读从来不是比赛。慢一点，你听见的会更多。': 'Reading was never a race. Slow down, and you will hear more.'
  };

  if (params.get('pending') === 'extract') {
    sessionStore.vbPendingAction = {
      type: 'extract-page', preferSelection: true, text: '', tabId: 42,
      tabTitle: BASE_ARTICLE.title, tabUrl: BASE_ARTICLE.url, ts: Date.now()
    };
  }

  const SILENT_MP3 = 'SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjYzLjE2LjEwMAAAAAAAAAAAAAAA//OExAAAAAAAAAAAAEluZm8AAAAPAAAAqQAAMEgABgkMDhEUFRgbHSAjJCcqLS8yNTY5PD5BREVIS05QU1VXWl1eYWRmaWxtcHN2eHt+f4KFh4qNjpGUl5mcn6Cjpqiqra+ytba5vL/BxMfIy87Q09bX2t3g4uXo6ezv8fT3+Pv+AAAAAExhdmM2My4yNAAAAAAAAAAAAAAAAALzAAAAAAAAADBIoCb8ggAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA//M0xAAAAANIAAAAAExBTUU0LjFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xDsAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xHYAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xLEAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FNC4xVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//M0xMQAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV';
  function silentMp3Blob() {
    const binary = atob(SILENT_MP3);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: 'audio/mpeg' });
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  let extractorInjected = false;
  let extractCalls = 0;

  // ---------------------------------------------------------------------------
  // 模拟 Service Worker 的后台分段预朗诵（写入真实 IndexedDB，便于验证刷新后直接播放）
  // ---------------------------------------------------------------------------
  let mockPrefetch = null;
  let mockPrefetchTimer = null;

  function mockToEdgeRate(rate) {
    const value = Math.max(0.5, Math.min(2, Number(rate) || 1));
    const percent = Math.round((value - 1) * 100);
    return `${percent >= 0 ? '+' : ''}${percent}%`;
  }

  function mockPrefetchPublic(job) {
    if (!job) {
      return { status: 'idle', id: '', signature: '', voice: '', rate: 1, total: 0, done: 0, error: '', source: '', tabId: null, completedKeys: [], updatedAt: 0 };
    }
    return {
      status: job.status, id: job.id, signature: job.signature, voice: job.voice, rate: job.rate,
      total: job.total, done: job.done, error: job.error || '', source: job.source, tabId: job.tabId,
      completedKeys: job.completedKeys.slice(), updatedAt: job.updatedAt
    };
  }

  function broadcastMock(message) {
    messageListeners.forEach((fn) => {
      try { fn(message); } catch (error) { /* 忽略 */ }
    });
  }

  function scheduleMockPrefetchRun(entry) {
    if (!entry || mockPrefetch !== entry) return;
    const { job, queue, putCachedAudio } = entry;
    if (job.status !== 'running') return;
    const batch = queue.splice(0, 2);
    if (!batch.length) {
      job.status = 'done';
      job.updatedAt = Date.now();
      broadcastMock({ type: 'VB_PREFETCH_STATE', state: mockPrefetchPublic(job) });
      mockPrefetchTimer = null;
      return;
    }
    (async () => {
      for (const item of batch) {
        if (job.status !== 'running') return;
        try {
          await putCachedAudio(item.key, silentMp3Blob(), { text: item.text, voice: job.voice, rateToken: mockToEdgeRate(job.rate), site: job.site || '', url: job.url || '' });
        } catch (error) { /* 忽略缓存写入失败 */ }
        if (job.status !== 'running') return;
        if (!job.completedKeys.includes(item.key)) {
          job.completedKeys.push(item.key);
          job.done += item.count;
        }
      }
      job.updatedAt = Date.now();
      broadcastMock({ type: 'VB_PREFETCH_STATE', state: mockPrefetchPublic(job) });
      if (mockPrefetch !== entry) return;
      if (!queue.length) {
        job.status = 'done';
        job.updatedAt = Date.now();
        broadcastMock({ type: 'VB_PREFETCH_STATE', state: mockPrefetchPublic(job) });
        mockPrefetchTimer = null;
        return;
      }
      mockPrefetchTimer = setTimeout(() => scheduleMockPrefetchRun(entry), 220);
    })();
  }

  async function handleMockRuntimeMessage(message) {
    if (!message || typeof message !== 'object') return null;
    if (message.type === 'VB_PREFETCH_START') {
      const payload = message.payload || {};
      if (!Array.isArray(payload.texts) || !payload.texts.length) return { ok: false, state: mockPrefetchPublic(mockPrefetch && mockPrefetch.job) };
      if (mockPrefetch && mockPrefetch.job.signature === payload.signature && mockPrefetch.job.status === 'running') {
        return { ok: true, state: mockPrefetchPublic(mockPrefetch.job) };
      }
      if (mockPrefetchTimer) clearTimeout(mockPrefetchTimer);
      mockPrefetchTimer = null;
      let cache;
      try { cache = await import('/extension/lib/audio-cache.js'); } catch (error) { return { ok: false, state: null }; }
      const rateToken = mockToEdgeRate(payload.rate);
      const grouped = new Map();
      payload.texts.forEach((text) => {
        const value = String(text || '').trim();
        if (!value) return;
        const key = cache.makeAudioStorageKey(value, payload.voice, rateToken);
        const found = grouped.get(key);
        if (found) found.count += 1;
        else grouped.set(key, { key, text: value, count: 1 });
      });
      const items = Array.from(grouped.values());
      let cached = new Set();
      try { cached = new Set(await cache.getCachedAudioKeys()); } catch (error) { cached = new Set(); }
      const total = items.reduce((sum, item) => sum + item.count, 0);
      const done = items.reduce((sum, item) => sum + (cached.has(item.key) ? item.count : 0), 0);
      const pending = items.filter((item) => !cached.has(item.key));
      const job = {
        id: `mock-${Date.now()}`,
        signature: String(payload.signature || ''),
        voice: String(payload.voice || ''),
        rate: Number(payload.rate) || 1,
        total,
        done,
        completedKeys: items.filter((item) => cached.has(item.key)).map((item) => item.key),
        status: pending.length ? 'running' : 'done',
        error: '',
        source: payload.source === 'manual' ? 'manual' : 'auto',
        tabId: typeof payload.tabId === 'number' ? payload.tabId : null,
        site: typeof payload.site === 'string' ? payload.site : '',
        url: typeof payload.url === 'string' ? payload.url : '',
        updatedAt: Date.now()
      };
      const entry = { job, queue: pending, putCachedAudio: cache.putCachedAudio };
      mockPrefetch = entry;
      broadcastMock({ type: 'VB_PREFETCH_STATE', state: mockPrefetchPublic(job) });
      if (job.status === 'running') {
        mockPrefetchTimer = setTimeout(() => scheduleMockPrefetchRun(entry), 120);
      }
      return { ok: true, state: mockPrefetchPublic(job) };
    }
    if (message.type === 'VB_PREFETCH_BOOST') {
      return { ok: true, state: mockPrefetch ? mockPrefetchPublic(mockPrefetch.job) : mockPrefetchPublic(null) };
    }
    if (message.type === 'VB_PREFETCH_STOP') {
      const job = mockPrefetch && mockPrefetch.job;
      const raw = message.payload || {};
      const matches = job && (raw.all === true || raw.jobId === job.id || raw.signature === job.signature
        || (typeof raw.tabId === 'number' && job.tabId === raw.tabId)
        || (!raw.jobId && !raw.signature && typeof raw.tabId !== 'number' && !raw.all));
      if (matches && job.status === 'running') {
        job.status = 'stopped';
        job.updatedAt = Date.now();
        if (mockPrefetchTimer) clearTimeout(mockPrefetchTimer);
        mockPrefetchTimer = null;
        broadcastMock({ type: 'VB_PREFETCH_STATE', state: mockPrefetchPublic(job) });
      }
      return { ok: true, state: mockPrefetch ? mockPrefetchPublic(mockPrefetch.job) : mockPrefetchPublic(null) };
    }
    if (message.type === 'VB_PREFETCH_GET') {
      return { ok: true, state: mockPrefetch ? mockPrefetchPublic(mockPrefetch.job) : mockPrefetchPublic(null) };
    }
    if (message.type === 'VB_START_INLINE_FROM_PANEL') {
      return { ok: false, message: '预览环境不支持注入原网页，请在已安装的 Chrome 扩展中体验。' };
    }
    if (message.type === 'VB_PAGE_REQUEST') {
      if (message.action === 'stop') return { ok: true };
      return { ok: false, message: '预览环境不支持原网页朗读。' };
    }
    return null;
  }

  window.chrome = {
    runtime: {
      onMessage: { addListener(fn) { if (typeof fn === 'function') messageListeners.push(fn); } },
      sendMessage(message) { return handleMockRuntimeMessage(message); },
      getURL(path) { return '/' + path; },
      getManifest() { return { version: '1.0.0-preview' }; }
    },
    storage: {
      local: makeStorage(store),
      session: makeStorage(sessionStore)
    },
    tabs: {
      async query() {
        if (scenario === 'restricted') {
          return [{ id: 7, windowId: 1, active: true, url: 'chrome://extensions/', title: '扩展程序' }];
        }
        return [{ id: 42, windowId: 1, active: true, url: BASE_ARTICLE.url, title: BASE_ARTICLE.title }];
      },
      async get(tabId) {
        const tabs = await this.query();
        const found = tabs.find((tab) => tab.id === Number(tabId));
        if (!found) throw new Error('No tab with id: ' + tabId);
        return found;
      },
      async sendMessage(_tabId, message) {
        if (!message || message.type !== 'VB_EXTRACT') return null;
        if (!message.preferSelection) extractCalls += 1;
        await sleep(120);
        if (message.preferSelection) {
          if (!hasSelection) {
            return { ok: false, code: 'NO_SELECTION', message: '当前页面没有选中的文字，请先用鼠标选中一段内容。' };
          }
          return {
            ok: true, source: 'selection', title: BASE_ARTICLE.title, url: BASE_ARTICLE.url, site: BASE_ARTICLE.site,
            blocks: [{ type: 'p', text: '朗读，是把眼睛的匆忙，换成耳朵的耐心。' }], truncated: false
          };
        }
        return { ok: true, source: 'page', ...BASE_ARTICLE, truncated: false };
      },
      onActivated: { addListener() {} },
      onUpdated: { addListener() {} }
    },
    scripting: {
      async executeScript() { extractorInjected = true; return []; }
    }
  };

  // 预览里禁用真实内置翻译，保证走可复现的 Mock 链路
  try {
    Object.defineProperty(window, 'Translator', { value: undefined, configurable: true });
  } catch (error) {
    // 忽略
  }

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input && input.url ? input.url : String(input);
    const method = (init && init.method) || 'GET';

    // 模拟 Notion API：只用于本地预览 / 验收，不访问真实 Notion。
    if (url.includes('api.notion.com/v1')) {
      await sleep(180);
      const u = new URL(url);
      const pathName = u.pathname.replace(/^\/v1/, '');
      const headers = (init && init.headers) || {};
      let body = null;
      let isForm = false;
      if (init && init.body) {
        if (typeof init.body === 'string') {
          try { body = JSON.parse(init.body); } catch (error) { body = null; }
        } else {
          isForm = true;
          body = { formData: true };
        }
      }
      notionRequests.push({ method, path: pathName, body, isForm, token: headers.Authorization || headers.authorization || '' });
      const jsonResponse = (status, payload) => new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
      if ((headers.Authorization || '') === 'Bearer bad-token') {
        return jsonResponse(401, { object: 'error', status: 401, code: 'unauthorized', message: 'API token is invalid.' });
      }
      if (method === 'GET' && pathName === '/users/me') {
        return jsonResponse(200, { object: 'user', name: '声译测试集成', bot: { workspace_name: '示例工作区' } });
      }
      if (method === 'GET' && pathName.startsWith('/databases/')) {
        const id = pathName.split('/').pop();
        if (id === 'ffffffffffffffffffffffffffffffff') {
          return jsonResponse(404, { object: 'error', status: 404, code: 'object_not_found', message: 'Could not find database.' });
        }
        return jsonResponse(200, {
          object: 'database', id, url: `https://www.notion.so/${id}`,
          title: [{ type: 'text', text: { content: '声译摘抄' }, plain_text: '声译摘抄' }],
          properties: {
            '摘抄': { id: 'title', name: '摘抄', type: 'title', title: {} },
            '链接': { id: 'url', name: '链接', type: 'url', url: {} },
            '日期': { id: 'date', name: '日期', type: 'date', date: {} },
            '出处': { id: 'src', name: '出处', type: 'rich_text', rich_text: {} }
          }
        });
      }
      if (method === 'POST' && pathName === '/databases') {
        return jsonResponse(200, { object: 'database', id: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', url: 'https://www.notion.so/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' });
      }
      if (method === 'GET' && pathName.startsWith('/pages/')) {
        const id = pathName.split('/').pop();
        return jsonResponse(200, {
          object: 'page', id, url: `https://www.notion.so/${id}`,
          properties: { '名称': { id: 'title', type: 'title', title: [{ type: 'text', text: { content: '我的摘抄本' }, plain_text: '我的摘抄本' }] } }
        });
      }
      if (method === 'POST' && pathName === '/file_uploads') {
        notionUploadSeq += 1;
        return jsonResponse(200, { object: 'file_upload', id: `upload-${notionUploadSeq}`, status: 'pending' });
      }
      if (method === 'POST' && /^\/file_uploads\/[^/]+\/send$/.test(pathName)) {
        const uploadId = pathName.split('/')[2];
        return jsonResponse(200, { object: 'file_upload', id: uploadId, status: 'uploaded' });
      }
      if (method === 'GET' && pathName.startsWith('/file_uploads/')) {
        return jsonResponse(200, { object: 'file_upload', id: pathName.split('/').pop(), status: 'uploaded' });
      }
      if (method === 'POST' && /^\/databases\/[^/]+\/query$/.test(pathName)) {
        return jsonResponse(200, {
          object: 'list', has_more: false, next_cursor: null,
          results: [
            { object: 'page', id: 'existing-1', properties: { '词卡': { type: 'title', title: [{ plain_text: 'tide' }] } } }
          ]
        });
      }
      if (method === 'POST' && pathName === '/pages') {
        return jsonResponse(200, { object: 'page', id: 'cccccccccccccccccccccccccccccccc', url: 'https://www.notion.so/cccccccccccccccccccccccccccccccc' });
      }
      if (method === 'PATCH' && /^\/blocks\/[^/]+\/children$/.test(pathName)) {
        return jsonResponse(200, { object: 'list', results: (body && body.children) || [] });
      }
      return jsonResponse(404, { object: 'error', status: 404, code: 'object_not_found', message: `no mock for ${method} ${pathName}` });
    }

    // 预览用 AI 分析响应（OpenAI 兼容 /chat/completions）
    if (url.endsWith('/chat/completions') && method === 'POST') {
      await sleep(600);
      const content = JSON.stringify({
        phrases: [
          { text: 'make a decision', meaning: '做决定', example: 'She made a decision to slow down and listen.', note: '搭配：make / reach / take a decision；比单独背 decision 更实用', level: 'B1' },
          { text: 'pour in like a tide', meaning: '像潮水一样涌来', example: 'Information pours in like a tide.', note: 'pour in 表示大量涌入；可替换 flood in', level: 'B2' }
        ],
        words: [
          { word: 'tide', phonetic: '/taɪd/', partOfSpeech: 'n.', meaning: '潮水；潮流', example: 'Information pours in like a tide.', note: '搭配：a tide of information；记忆：潮起潮落', level: 'B2', reason: '历史中已出现，适合作为复习词' },
          { word: 'skim', phonetic: '/skɪm/', partOfSpeech: 'v.', meaning: '略读；快速浏览', example: 'We are skimming an article instead of reading it.', note: 'skim / scan 区别：skim 抓大意，scan 找细节', level: 'B2', reason: '描述阅读方式，高频且实用' },
          { word: 'rhythm', phonetic: '/ˈrɪðəm/', partOfSpeech: 'n.', meaning: '节奏；韵律', example: 'You begin to hear its rhythm and its pauses.', note: '搭配：sense of rhythm；拼写注意没有第二个 h 在中间', level: 'B1', reason: '文中核心概念，影响理解' }
        ]
      });
      return new Response(JSON.stringify({ id: 'mock-chat', choices: [{ message: { role: 'assistant', content } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    if (url.endsWith('/health')) {
      await sleep(40);
      return new Response(JSON.stringify({
        ok: true, service: 'shengyi-tts-bridge', version: '1.0.0', edge_tts: '7.4.2', port: 8765,
        cache: { entries: 12, bytes: 384000 }, voices_cached: scenario === 'catalog' ? 309 : 0
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    if (url.includes('/voices')) {
      await sleep(280);
      const extra = [
        { shortName: 'it-IT-ElsaNeural', gender: 'Female', locale: 'it-IT', personalities: ['Friendly'] },
        { shortName: 'pt-BR-FranciscaNeural', gender: 'Female', locale: 'pt-BR', personalities: ['Friendly'] },
        { shortName: 'en-IN-NeerjaNeural', gender: 'Female', locale: 'en-IN', personalities: ['Friendly'] },
        { shortName: 'zh-CN-XiaoxiaoNeural', gender: 'Female', locale: 'zh-CN', personalities: ['Warm'] }
      ];
      return new Response(JSON.stringify({ ok: true, count: 309, source: 'live', voices: extra }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      });
    }

    if (url.endsWith('/synthesize') && method === 'POST') {
      await sleep(260);
      if (synthOffline) throw new TypeError('Failed to fetch');
      return new Response(silentMp3Blob(), { status: 200, headers: { 'Content-Type': 'audio/mpeg', 'X-Cache': 'MOCK' } });
    }

    if (url.includes('api.mymemory.translated.net')) {
      await sleep(140);
      const q = new URL(url).searchParams.get('q') || '';
      const translatedText = TRANSLATIONS[q] || `Mock translation: ${q}`;
      return new Response(JSON.stringify({ responseStatus: 200, responseData: { translatedText } }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      });
    }

    return realFetch(input, init);
  };

  // 只读的预览辅助：便于截图脚本切换场景
  window.__shengyiPreview = {
    article: BASE_ARTICLE,
    translations: TRANSLATIONS,
    get extractCalls() { return extractCalls; },
    setSelection(value) { hasSelection = Boolean(value); },
    setSynthOffline(value) { synthOffline = Boolean(value); },
    get notionRequests() { return notionRequests; },
    resetNotionRequests() { notionRequests = []; notionUploadSeq = 0; },
    emit(pending) {
      messageListeners.forEach((fn) => fn({ type: 'VB_PENDING_ACTION', pending }));
    }
  };
})();
