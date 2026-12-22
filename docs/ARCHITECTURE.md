# 声译 v1.2.10 · 架构文档

> 本文档与 `docs/diagrams/shengyi-architecture.drawio` 保持同步。图中所有架构图均由 draw.io 绘制并导出为 PNG（非文本图）；修改图后请重新导出并覆盖 `docs/diagrams/*.png`。

- 可视化源文件：[`docs/diagrams/shengyi-architecture.drawio`](diagrams/shengyi-architecture.drawio)（3 个页面：总体架构 / 原文朗读与逐句标注 / 后台预朗诵与缓存管理）
- 生成脚本：[`docs/diagrams/build_diagrams.py`](diagrams/build_diagrams.py)

## 1. 总体架构

![声译总体架构与模块依赖](diagrams/01-overview.png)

### 1.1 六类运行上下文

| 上下文 | 入口文件 | 职责 | 生命周期 |
| --- | --- | --- | --- |
| Service Worker | `extension/background/service-worker.js` | 工具栏 / 右键菜单路由；消息总线；后台预朗诵；原文朗读会话与 Offscreen 调度；标签页关闭 / 跳转清理 | 事件驱动，可被浏览器休眠；状态写入 `chrome.storage.session` 后可恢复 |
| Sidepanel | `extension/sidepanel/sidepanel.html` + `sidepanel.js` | 侧边栏主界面：素材提取、播放器、翻译、对照视图、Notion 摘抄、英语词卡、设置、缓存管理；`?settings=1` 时作为独立设置窗口 | 侧边栏或独立设置窗口打开期间 |
| Offscreen 播放器 | `extension/offscreen/offscreen.html` + `offscreen.js` | 持有 `Audio` 播放原文朗读；按需向本地语音桥取音频并优先命中 IndexedDB 缓存；预取后 2 段 | 由 Service Worker 创建；暂停 30 秒空闲后可能被回收，可用会话重建 |
| Content Scripts | `extension/content/extractor.js`、`page-reader.js`、`page-reader.css` | 按需注入：正文提取；原文文本节点映射、Shadow DOM 朗读条、CSS Custom Highlight 高亮、点击段落 / 选段起播 | 随页面存活；关闭朗读条或页面跳转后清理 |
| Extension 页面 | `extension/welcome/*`、`extension/options/*` | 使用指南、示例文章、扩展选项入口（跳转到独立设置窗口） | 打开期间 |
| 本地语音桥 | `bridge/server.py` + `scripts/start-bridge.*` | `127.0.0.1:8765`：`/health`、`/voices`、`/synthesize`；调用 edge-tts 合成 MP3，带内存缓存、参数校验、CORS / Origin 白名单和一次自动重试 | 随终端进程存活 |

### 1.2 共享模块（`extension/lib/`）

| 模块 | 主要导出 | 说明 |
| --- | --- | --- |
| `text.js` | `detectLang`、`splitSentences`、`buildChunks`、`buildSentenceChunks`、`buildReadingChunks`、`parsePastedText`、`normalizeBlocks`、`shortHash` | 纯函数：语言检测、分句、按段 / 逐句分块、Markdown 粘贴解析、哈希 |
| `voices.js` | `CURATED_VOICES`、`mergeCatalog`、`optionLabel`、`getVoice` | 28 个精选音色 + 在线音色目录合并与标签 |
| `settings.js` | `DEFAULT_SETTINGS`、`normalizeSettings`、`loadSettings`、`saveSettings`、`clampRate`、`toEdgeRate`、`DEFAULT_LANGUAGE_VOICES` | 设置模型：分语言音色 / 语速、粒度、预朗诵、AI、Notion、翻译缓存 |
| `audio-cache.js` | `makeAudioStorageKey`、`getCachedAudio`、`putCachedAudio`、`getAudioCacheEntries`、`deleteCachedAudio`、`pruneAudioCache` | IndexedDB `shengyi-audio-v1`：语音缓存键、读写、元数据、统计、LRU 淘汰与按条删除 |
| `providers.js` | `translateUnits`、`testTranslation`、`registerProvider`、`chatCompletionsUrl`、`cleanModelOutput` | 翻译引擎注册表与适配器：Chrome 内置 / MyMemory / OpenAI 兼容；供翻译与英语学习复用 |
| `notion.js` | `notionCheckConnection`、`notionSaveExcerpt`、`notionCreateVocabDatabase`、`notionFetchVocabWords`、`notionSaveVocabCards`、`buildVocabCardBlocks` | Notion API 层：摘抄库、词卡库、文件上传、历史词查询 |
| `english.js` | `callEnglishAnalysis`、`parseEnglishAnalysis`、`buildEnglishPrompt`、`annotateCandidates`、`recordAnalysisInHistory`、`recordCardsSaved`、`mergeNotionWordsIntoHistory` | 英语学习：学习历史（`chrome.storage.local`）、陌生度标注、AI 提示词与解析、词卡流程 |

## 2. 原文朗读、逐句标注与段落选择

![原文朗读与逐句标注数据流](diagrams/02-inline-flow.png)

### 2.1 启动路径

1. **工具栏图标**（`chrome.action.onClicked`）：默认调用 `startInlineReading(tab, { preferSelection: true })`，受限页面（`chrome://`、扩展商店、`file://`、PDF）同步回退到旧侧边栏流程（`openSidePanelWithPending`）。
2. **右键菜单**「声译：在原文中朗读并标注」或侧边栏素材卡「原文朗读」走同一入口；侧边栏入口通过 `VB_START_INLINE_FROM_PANEL` 携带 `tabId`。
3. `startInlineReading` 注入 `content/extractor.js` 与 `content/page-reader.js`、插入 `content/page-reader.css`，发送 `VB_EXTRACT`（优先选区，失败回退整页），构造 `pageSession` 写入 `chrome.storage.session`。
4. 向网页发送 `VB_PAGE_INIT`（段落、音色列表、粒度）与首帧 `VB_PAGE_STATE`，再通过 `VB_OFFSCREEN_LOAD` 启动 Offscreen 播放器；如开启自动预朗诵，同时启动 `prefetch.js` 任务。

### 2.2 原文映射与高亮（不修改正文 DOM）

- `page-reader.js` 用 `TreeWalker` 遍历 `document.body` 中可见文本节点（跳过脚本、样式、`aria-hidden`、隐藏元素、朗读条自身和不可见文本），压缩空白后得到 `compact` 字符串，并记录每个字符对应的 `(textNode, offset)` 以及每个节点的 `nodeStarts`。
- `buildBlockRanges()` 按文章顺序把 `material.blocks` 的紧凑文本依次匹配到 `compact`；`rangeForChunk(chunk)` 在所属段落区间内定位句子 / 长句片段并构造 `Range`。
- 通过 CSS Custom Highlight API 注册 `shengyi-current`（当前段 / 句）与 `shengyi-read`（已读片段，最多 160 个 Range）；`page-reader.css` 通过 `chrome.scripting.insertCSS` 注入，不依赖页面 CSP。
- 朗读条使用 open Shadow DOM + 构造样式表（`CSSStyleSheet.replaceSync`）隔离样式；不修改正文节点、不引入全局 CSS 污染。

### 2.3 逐句模式与选段起播

- `settings.granularity`（`paragraph` / `sentence`）驱动 `buildReadingChunks()`：逐句模式每句一个片段（超过 220 字符再按标点切分，片段共享 `sentenceIndex`），回到当前段落的 `blockIndex` 位置重建队列。
- 选段起播有两条路径：
  1. **段落前的播放小图标**：`content/page-reader.js` 维护一个独立的 Shadow DOM 覆盖层（`#shengyi-block-icons`），为每个能在页面上定位的段落生成一个圆形播放键；用段落首行 `Range` 的矩形按文档坐标绝对定位（`measureIconPositions()` 只在排版变化时测量一次并缓存，滚动时仅按缓存坐标判断视口附近显隐，不再逐段强制布局），缩放 / 字体与延迟图片加载后重新测量，离视口较远的段落先隐藏。点击发送 `VB_PAGE_REQUEST { action:'player', op:'startFromBlock', blockIndex }`（滚动后 300ms 内的误触点击忽略，不打断当前朗读）；当前朗读中的段落标记为 `is-current`（声波图标）。
  2. 原文任意段落点击：`onReaderPageClick` 用 `caretRangeFromPoint` 把点击位置换算成紧凑字符位置 → 对应 `blockIndex` → 同样调用 `startFromBlock`。
- **默认从可见段落起播**：`startInlineReading()` 先发 `VB_PAGE_INIT { deferState: true }`（标注层建好段落映射但不应用状态，避免页面先被滚动到第 1 段），再查询 `VB_PAGE_QUERY { action:'firstVisibleBlock' }`，把返回的 `blockIndex` 换算成片段下标作为 `startIndex`。标注层用段落整体范围（`blockFullRect`）判断：取视口里最靠上、且开头就在视口内的段落；只在顶部露出尾巴的上一段跳过；读选区时固定从第 1 段开始。
- Service Worker 的 `dispatchPlayerOp('startFromBlock')` 找到该段第一个片段（逐句模式即第一句），更新 `session.currentIndex`，让 Offscreen `seek` 并自动播放，同时把后续 4 段加入后台预朗诵 `urgent` 队列。
- `onReaderPageClick` 会跳过链接、按钮、表单、可编辑区域，并忽略拖选（pointerdown 与 click 位移 > 6px）和双击，避免干扰页面正常交互。

### 2.4 音频来源与失败恢复

| 层级 | 位置 | 容量 / 作用 |
| --- | --- | --- |
| 1 | 各上下文内存 LRU | 侧边栏 12 段、Offscreen 10 段；减少重复解码 / 复制 |
| 2 | IndexedDB `shengyi-audio-v1` | 500 条 / 60 MB；跨侧边栏、Offscreen、Service Worker 共享；断网或语音桥离线仍可播放 |
| 3 | 本地语音桥 `POST /synthesize` | Edge TTS；服务端内存缓存 + 单次自动重试；浏览器侧同时有超时保护 |

- Offscreen 因 `AUDIO_PLAYBACK` 空闲被回收时，Service Worker 通过 `restoreOffscreen(session)` 用 `storage.session` 中的会话、队列与 `currentIndex` 重建播放器；暂停中点击继续可无缝恢复。`startIndex` 由调用方放在消息顶层，`loadSession()` 优先读取它，**保证恢复后停在原段落而不是退回第 1 段**（实测：销毁 Offscreen 后恢复，修复前回到第 1 段，修复后保持第 4 段）。
- **会话备份恢复**：`saveSession()` 把当前会话同步镜像到 `chrome.storage.local` 的 `vbPageSessionBackup`；`storage.session` 被清空（扩展重载 / 更新 / 浏览器重启）时，`ensurePageSession()` 读取备份并校验：24 小时内、标签页仍在且同路径、页面内容脚本有响应（`VB_PAGE_QUERY action=ping`）。通过后按真实 Offscreen 快照（`VB_OFFSCREEN_QUERY`）对齐进度与播放态；播放器已不在则 `restoreOffscreen` 重建为暂停态并推送 `VB_PAGE_STATE`，不会误报「会话已结束」。恢复后首次 `toggle` / `pause` 在确认无真实播放时只返回已暂停（返回 `recovered: true, paused: true`），不突然外放；点 `play` 从原 `currentIndex` 继续。备份在 `stopPageSession` / 切页 / 关闭标签页时删除，过期或朗读条不在时由恢复流程或启动清理（`prunePageSessionBackup`）丢弃；`getSession()` 读取 `storage.session` 偶发异常时不再缓存 `null`。
- 暂停状态下切换音色 / 语速同样会丢弃旧音频并按新设置重新合成（`setRate` / `setVoice`），避免点播放时复用旧音色的缓存音频。
- 侧边栏与原文朗读互斥：原文开始播放时广播 `VB_PAGE_STARTED` 暂停侧边栏播放器；侧边栏 `playIndex()` 发送 `VB_PAGE_REQUEST action=stop` 结束原文会话。
- 标签页 `onRemoved` / `onUpdated(status=loading)` 会清理会话、停止 Offscreen 与该标签页的后台预朗诵任务；单页应用路由切换（`onUpdated` 带来 `changeInfo.url` 且协议 + 域名 + 路径变化）同样会结束会话并收起原文标注层，避免高亮落在已经替换掉的正文上。
- **分块记忆化**：Offscreen 播放期间每 0.2 秒上报一次状态，`combinedState()` 每次都要用到当前片段与总数；`buildChunksForSession()` 用 `WeakMap` 按「会话对象 + 粒度 + 段落数组」缓存分块结果（3 万字文本每次重建约 2.5 ms），段落数组被整体替换时自动失效，避免播放期间反复重新分句。

## 3. 消息协议

### 3.1 预朗诵与缓存

| 类型 | 方向 | 载荷 | 说明 |
| --- | --- | --- | --- |
| `VB_PREFETCH_START` | Sidepanel / 扩展页 → SW；SW → Offscreen（仅广播状态） | `{ signature, voice, rate, bridgeUrl, texts, source, tabId }` | 启动或替换任务；同 signature 且 running 时复用，waiting 时立即重试 |
| `VB_PREFETCH_BOOST` | Sidepanel → SW | `{ signature, keys }` | 把播放位置之后的 4 段提升到 `urgent` |
| `VB_PREFETCH_STOP` | Sidepanel / 标签页清理 → SW | `{ signature?, jobId?, tabId?, all? }` | 停止 running / waiting 任务，保留已缓存内容 |
| `VB_PREFETCH_GET` | Sidepanel → SW | 无 | 读取当前任务快照；必要时续跑 |
| `VB_PREFETCH_STATE` | SW → 侧边栏 / 扩展页 | `{ state }` | 任务状态、进度、completedKeys、错误、retryAt / retryRound 等 |
| `VB_PAGE_PREFETCH` | SW → 内容脚本 | `{ state }` | 原文朗读条显示预存进度 / 重试中 |
| `VB_AUDIO_CACHE_CLEARED` | Sidepanel → Offscreen | `{ keys?, all? }` | 清理 Offscreen 内存缓存 |

### 3.2 原文朗读

| 类型 | 方向 | 载荷 | 说明 |
| --- | --- | --- | --- |
| `VB_EXTRACT` | SW → Content | `{ preferSelection }` | 提取选区或整页正文 |
| `VB_PAGE_INIT` | SW → Content | `{ sessionId, material, settings, voices }` | 初始化标注层、朗读条、选段列表 |
| `VB_PAGE_STATE` | SW → Content | `{ state }` | 播放状态 / 当前片段 / 粒度 / 错误 |
| `VB_PAGE_PREFETCH` | SW → Content | `{ state }` | 后台预朗诵进度 |
| `VB_PAGE_FAILED` | SW → Content | `{ message }` | 提取失败提示条（可打开侧栏） |
| `VB_PAGE_TEARDOWN` | SW → Content | 无 | 移除朗读条与高亮 |
| `VB_PAGE_REQUEST` | Content / 扩展页 → SW | `{ action: 'player' | 'getState' | 'openSettings' | 'openSidePanel' | 'stop', op?, ... }` | 朗读条控制、设置窗口、侧栏入口 |
| `VB_START_INLINE_FROM_PANEL` | Sidepanel → SW | `{ tabId }` | 从侧栏回到原网页朗读标注 |
| `VB_PAGE_STARTED` | SW → 扩展页 | `{ tabId, sessionId }` | 通知侧栏暂停自身播放 |
| `VB_PAGE_EVENT` | Offscreen → SW | `{ state }` | 播放器事件（loading / playing / currentIndex / time / error…） |
| `VB_OFFSCREEN_LOAD` / `VB_OFFSCREEN_CONTROL` | SW → Offscreen | `{ session, startIndex, autoPlay }` / `{ op, ... }` | 加载会话与播放控制：`toggle/play/pause/prev/next/seek/setRate/setVoice/setQueue/stop` |
| `VB_OFFSCREEN_QUERY` | SW → Offscreen | 无 | 查询当前 Offscreen 快照 |

`op` 支持：`toggle`、`play`、`pause`、`prev`、`next`、`seek`、`startFromBlock`、`setRate`、`setVoice`、`setGranularity`、`stop`。

### 3.3 设置 / 词典 / 其他

| 类型 | 说明 |
| --- | --- |
| `VB_PENDING_ACTION` | 侧边栏右键 / 旧流程的一次性动作（选区朗读、翻译、摘抄、提取正文） |
| `VB_PING` | 欢迎页 / 首次安装检测扩展版本 |
| `chrome.alarms`：`vb-prefetch-keepalive` / `vb-prefetch-retry` | 长任务保活与等待重试唤醒 |

## 4. 存储设计

| 存储 | 键 / 库 | 内容 | 读写方 |
| --- | --- | --- | --- |
| `chrome.storage.local` | `vb_settings` | 设置（分语言音色 / 语速、autoPregen、granularity、targetLang / targetLangPinned、AI、Notion 等） | Sidepanel / SW / 设置窗口 |
|  | `vb_translation_cache` | `{ key: { v, t, source?, target?, targetLabel?, engine?, engineLabel?, site?, url? } }`，最多 400 条 / 14 天 | Sidepanel |
|  | `vb_voice_catalog` | `{ fetchedAt, voices }` 在线音色缓存 | Sidepanel / SW |
|  | `vb_english_history` | `{ version, words: { key: { text, kind, meaning, level, status, firstSeenAt, lastSeenAt, seenCount, cardCount, lastSource } }, updatedAt }` 最多 600 条 | Sidepanel / 英语词卡 |
|  | `vb_english_analysis_cache` | `{ version, entries: { key: { textPreview, level, model, baseUrl, source, analysis: { phrases, words }, savedAt } } }`，最多 40 条 / 30 天；key 含文本指纹 + 模型 / 接口 / 水平 / 提示词版本 | Sidepanel / 英语词卡 |
|  | `vb_site_profiles` | `{ version, sites: { host: { host, name, lang, summary: { zh, en }, filter, version, updatedAt } } }`，最多 150 个站点；站点语言识别画像 + 记住的同语言段 | Sidepanel |
|  | `vb_site_materials` | `{ version, pages: { url: { url, host, site, title, blocks, truncated, chars, savedAt, version } } }`，最多 40 篇 / 约 12 万字 / 24 小时过期 | Sidepanel |
|  | `vbPageSessionBackup` | `{ savedAt, session }` 当前原文朗读会话的临时镜像（`storage.session` 被清空后恢复用；停止 / 换页即删，24 小时过期，启动清理） | SW |
|  | `vb_diag_log` | 异常诊断日志环形数组（最多 300 条：`{ t, level, source, event, message?, data? }`；自动屏蔽 `sk-` / `ntn_` / `ghp_` 等密钥格式，不记录正文） | SW / Sidepanel / Offscreen / Page |
| `chrome.storage.session` | `vbPendingAction` | 一次性动作（右键 / 图标） | SW / Sidepanel |
|  | `vbPrefetchJob` | 预朗诵任务进度（completed、skipped、deferred、revived、skipNotes、failCounts、urgent、cursor、retryRound、retryAt、lastSuccessAt…），**不含片段文本** | SW |
|  | `vbPrefetchItems` | 预朗诵片段列表 `{ id, items }`，仅在创建任务时写一次 | SW |
|  | `vbPageSession` | 原文朗读会话（blocks、granularity、voice、rate、currentIndex…） | SW |
| IndexedDB | `shengyi-audio-v1` / `audio` | `key → { blob, bytes, savedAt, text?, voice?, rateToken? }` | SW / Offscreen / Sidepanel |

**设置持久化**：界面上的手动调整（语速 / 音色 / 逐句 / 目标语言）都会立即写回 `vb_settings`；语速与音色通过纯函数 `applyManualSpeechChoice()` 同时写入全局值与该语言的默认值（`languageRates[lang]` / `languageVoices[lang]`），避免加载新素材或换网站时被分语言默认值覆盖；目标语言用 `targetLang` + `targetLangPinned` 记住用户的选择。

**语音缓存键**：`makeAudioStorageKey(text, voice, toEdgeRate(rate)) = 音色 | 语速百分比 | 文本长度 | 文本双哈希`，避免不同音色 / 语速 / 文本误用。

## 5. 后台分段预朗诵与可用性设计

![后台预朗诵与缓存管理流程](diagrams/03-prefetch-cache.png)

### 5.1 状态机

| 状态 | 含义 | 进入条件 | 退出 |
| --- | --- | --- | --- |
| `running` | 正在按批（2 并发）合成 | `VB_PREFETCH_START` 且存在未缓存文本；或 waiting 自动恢复 / 手动立即重试 | 全部完成或全部永久跳过 → `done`；系统性失败 → `waiting`；全部片段都无法合成 → `error`；停止 → `stopped` |
| `waiting` | 临时中断，等待自动重试 | 整批都失败且属于系统性故障（语音桥离线、网络、超时、限流），或长时间没有任何片段成功 | 定时器 / alarm 到点且语音桥在线 → `running`；桥仍离线则继续 `waiting`；用户「立即重试」→ `running`；「停止预朗诵」→ `stopped` |
| `done` | 队列清空（全部已缓存，坏片段已被永久跳过） | 没有待合成片段 | 新任务替换 |
| `stopped` | 用户停止或标签页清理 | `VB_PREFETCH_STOP`（按签名 / 任务 ID / 标签页） | 手动「继续预朗诵」/ 新任务 |
| `error` | 不可恢复 | 所有片段都被判定无法合成（一条都没成功）；或返回不可重试的参数 / 鉴权错误 | 手动重试 / 新任务；**若仍有片段未完成，SW 启动或 alarm 唤醒时会自动重排回 `waiting`** |

- **单段重试**：每段内部最多 3 次尝试，退避 `700ms → 1800ms`；成功即写入 IndexedDB 并标记 `completed`。
- **等待恢复（永不到顶）**：批失败后先走秒级快档 `3s → 8s → 18s → 35s → 55s`（5 轮），之后转入分钟级慢档 `2min → 5min → 10min` 并循环使用。旧实现只有 5 档，第 6 次失败即置 `error` 终态，而 `error` 任务在 `resumePrefetch()` / `handlePrefetchAlarm()` 里都不会被捡起 —— 这正是「预存中断无法恢复」的根因。现在 `waiting` 不会自然变成 `error`，任务始终保留自己恢复的可能。
- **等待期间持续探活**：退避节奏最慢会到 10 分钟一次，但「语音桥什么时候启动」不可预测 —— 等待期间另开固定 5 秒节奏的 `GET {bridgeUrl}/health` 探活（2.5 秒超时，开销远小于一次完整合成）。探活发现桥在线 → 立即走 `resumeWaitingJob({ immediate: true })` 恢复合成；桥仍离线 → 保持 `waiting`，继续按退避节奏探。实测：旧版桥恢复后永不恢复（`error` 终态），新版 **5 秒内**自动续上。
- **等待定时器不被重置**：`scheduleWaitingResume()` 在目标时间点未变时**保持原定时器**。侧边栏会周期性发 `VB_PREFETCH_GET`，每次都会走到这里；旧实现每次都先 `clearWaitingTimer()` 再重建，而它会连带清掉 `RETRY_ALARM`，于是 `setTimeout` 被不断重置、永远等不到触发点（`chrome.alarms` 也被推到 15 秒后反复重建）—— 侧边栏开着时恢复彻底失效。现在用 `waitingTargetAt` 判断是否需要重新调度。
- **毒丸片段隔离**（`planBatchOutcome()`，纯函数可单测）：先区分「系统性故障」（`BRIDGE_OFFLINE` / `TTS_TIMEOUT` / `TTS_NETWORK` / `TTS_BLOCKED` / 408 / 429 / 网络错误消息）与「片段级故障」（400 系列参数错误、`TTS_NO_AUDIO`、`TTS_FAILED`）。
  - **系统性故障优先**：只要本批出现过系统性错误**且本批没有任何成功**，就整批退避 —— 旧实现在「同批混有片段级错误」时会走片段分支、丢弃网络错误，把内容误判成毒丸逐段丢弃。
  - **跳过可复活**：区分永久跳过（参数 / 鉴权类错误，重试无用）与暂时挂起（疑似毒丸）。暂时挂起的片段记在 `deferred`，服务恢复后 `reviveDeferredItems()` 把它放回队列并清零失败计数；再次失败才永久跳过（`ITEM_PERMANENT_SKIP_ROUNDS = 12`），避免真毒丸无限重试拖住整篇。
- **保活与唤醒**：运行期间每 20 秒调用扩展 API 保活，并创建 1 分钟周期的 `vb-prefetch-keepalive` alarm；等待期间使用 timeout（短等待）+ `vb-prefetch-retry` alarm（长等待）+ 保活 interval；Service Worker 重启时 `resumePrefetch()` 恢复 running / waiting 任务。
- **服务端可用性**：语音桥 `synthesize()` 对网络抖动 / 偶发无音频自动重试一次（约 450ms 间隔），明显参数 / 音色错误不重试；服务端单次超时直连 22s / 走代理 10s，与浏览器 28s 超时配合，避免请求无限挂起。
- **代理自愈**：核心认知是「代理端口能连 ≠ 能真正转发长连接」——有的代理 TCP 通、CONNECT 也通，却会在 TLS 握手或数据帧阶段卡死。因此：① 走代理失败且判定为网络错误时，立刻用直连重试一次（实测自愈 26s → 12s）；② 自动探测到的代理失效会被摘除（`_PROXY_DISABLED`），后台重新探测其他代理，探到就切回、探不到就保持直连，之后请求直接走直连（约 3s）；③ 显式 `--proxy` / `SHENGYI_TTS_PROXY` 标记为「用户选择」，不自动摘除，只在单次请求内回退直连。
- **并发合并与上限**：`synthesize_coalesced()` 对同一缓存键的并发请求只真正合成一次（预朗诵与播放同时要同一段时不会重复打接口），等待者复用首个请求的结果；全局信号量把同时合成数限制在 4 路以内，避免并发过高被微软限流；单连接读取超时 20 秒。
- **共享异步运行时**：`AsyncRuntime` 单例维护一个后台事件循环与按代理分组的 `aiohttp` 连接器（DNS 缓存 300 秒）。原先每个合成请求各自 `asyncio.run()`，会新建 loop 与连接器，DNS 结果无法复用；现在整进程只解析一次 `speech.platform.bing.com`。代理变化时切换到另一组连接器（连接池里的连接是连到某个代理的，不能跨代理复用）。
- **音色列表并发合并**：`VoiceCache` 用 `_VoiceFetch` 句柄合并并发请求；领头的抓取失败时，等待者依次接手重试（最多两轮），避免一次网络抖动让所有并发请求一起退化到兜底列表。实测 6 个并发请求从 6 次网络抓取降到 1 次，墙钟 22391 ms → 4141 ms。
- **有界 HTTP 线程池**：`BridgeServer` 改为固定 16 个工作线程 + 队列，`ThreadingHTTPServer` 原先是「一连接一线程」且无上限，HTTP/1.1 keep-alive 会让线程随连接长期驻留。
- **合并时序**：`_INFLIGHT` 的等待者先被 `event.set()` 唤醒、再移出登记表，唤醒与移出之间到达的新请求能挂到同一句柄复用结果。
- **两种分发形态**：`bridge/server.py` 是唯一实现。源码版直接 `python3 bridge/server.py` 运行；单文件版由 `bridge/shengyi-tts-bridge.spec` 用 PyInstaller 冻结成零依赖可执行程序。冻结模式下的差异集中在四处：CA 根证书路径（`sys._MEIPASS`）、依赖缺失提示、启动横幅与端口占用提示、`/health` 的 `mode` 字段（`standalone` / `source`）。`bridge/pyproject.toml` 声明依赖、`uv.lock` 锁定版本，保证构建可复现。
- **代理探测后台化**：`resolve_proxy()` 不再阻塞服务启动。代理可用性验证需要真做一次完整语音合成（实测 2~15 秒），原先放在启动路径上会让「启动语音桥」看起来像卡死。现在改为：启动时用廉价 TCP 粗筛（0.4 秒超时）排除不可连的候选，再由守护线程对存活候选做完整合成验证；主线程最多等待 3 秒，超时先用直连，保证首次合成不被完全阻塞。实测启动耗时从 4~14 秒降到约 160 毫秒。
- **可选扩展白名单**：设置环境变量 `SHENGYI_ALLOWED_EXTENSIONS` 后，只有名单内的扩展 ID 能调用语音桥；未设置时保持「任意 `chrome-extension://` 来源可调用」的兼容行为。
- **界面表现**：侧边栏 `waiting` 状态显示「预存暂时中断：…；正在自动重试（第 n 次）…」，按钮变为「立即重试」，进度与已缓存数量保留；原文朗读条显示「重试中 n/5」。

## 6. 缓存管理

- 入口：设置 → 通用 → 「管理语音缓存 / 管理翻译缓存 / 管理站点缓存」，与设置弹窗叠加（原生 `<dialog>` 支持多层模态）；同一对话框四个页签：语音缓存 / 翻译缓存 / 站点识别 / AI 分析，各自有「全选当前筛选结果」、删除所选与二次确认清空本类全部。
- **站点识别缓存**（`lib/site-cache.js`）：
  - 站点语言画像 `vb_site_profiles`：每次页面提取后按 `hostname` 记录主语言、中文 / English 段统计与当前同语言段筛选（`upsertSiteProfile`）；下次同一网站打开时 `resolveSiteFilter()` 优先返回记忆的语言段（仅当本页仍有该语言段），否则回退默认推断。用户在素材卡切换语言段（`switchSourceLangFilter`）会立即写回画像。识别版本 `RECOGNITION_VERSION` 变化时旧画像失效。
  - 页面朗读稿 `vb_site_materials`：自动提取（侧栏打开自动提取 / 工具栏图标 / 选区无选中回退整页）时先按 URL 查缓存，`isMaterialReusable()`（版本 + 24 小时 TTL）命中就复用段落、跳过正文提取与语言识别，素材卡显示「已复用上次识别」；手动点「提取本页 / 重新提取」传 `force: true` 强制重新提取并刷新缓存。缓存按条数（40）、总字数（约 12 万）裁剪，过期条目在规范化时直接丢弃。
  - 清理时删除 `site:<host>` 会同时删除该站点下的 `page:<url>` 朗读稿；只删 `page:<url>` 则保留站点画像。
- **英语 AI 分析缓存**（`lib/english.js`）：`englishAnalysisCacheKey()` = 文本指纹 + `englishAnalysisIdentity()`（接口 URL、模型、目标水平、提示词版本）；设置未变时 `analyzeEnglishText()` 直接复用缓存结果，`annotateCandidates()` 仍用当前学习历史重新标注陌生度且不重复累计历史；命中时显示「已复用 … 的 AI 分析结果」并露出「重新分析」按钮（`force: true` 忽略缓存重新调用并覆盖同一条）；换模型 / 接口 / 水平后键变化自动重新生成。学习历史**不**进入缓存键，避免分析一次就更新历史导致缓存永远不命中。
- 语音缓存列表读取 `getAudioCacheEntries()`：按 `savedAt` 倒序，显示文本预览、站点归属、音色、语速、大小、时间；可按站点 / 音色筛选、搜索文本、全选当前筛选结果、半选态提示、逐条勾选删除或二次确认清空本类全部。语音条目记录 `site/url` 仅用于管理筛选，不参与缓存键；预朗诵（`prefetch.js` 的 job 携带 `site/url` 并在 `putCachedAudio` 写入）、Offscreen 播放器、侧边栏播放/翻译请求三条写入路径都会带上站点。
- 删除语音缓存前先停止当前后台预朗诵任务并记录 `suppressedSignature`，避免已删除片段被自动重新合成；同步清理 `state.persistedKeys`、`audioCache` 内存缓存，并通知 Offscreen 清理内存 LRU。
- 翻译缓存列出有效（14 天内）条目：译文预览、原文预览（新记录附带）、站点归属、目标语言、引擎、时间；可按站点 / 语言筛选 / 搜索；删除后立即 `saveTranslationCache(state.cache)` 重写 `chrome.storage.local`。
- 兼容旧缓存：旧语音记录缺少 `text/voice/rateToken` 时从缓存键解析音色与语速并提示无文本预览（站点显示「未标注」）；旧译文记录缺少元数据时归类为「历史缓存」，仍可按条删除。

## 7. 英语学习与 Notion 词卡流程

- 入口：侧边栏素材卡「英语词卡」→ `english-dialog`。文本优先级：侧边栏选区 → 网页英文选区（`VB_EXTRACT`）→ 当前朗读英文段落 → 素材中的英文段落。
- 历史记录：本地 `vb_english_history` 保存曾分析 / 制卡的词与短语；若配置了词卡数据库，打开对话框时通过 `notionFetchVocabWords()` 拉取 Notion 词卡标题并入本地历史（每页 100 条、最多 2 页）。已掌握（`known`）跳过，已出现（`review`）作为复习词，未出现为 `new`。
- AI 分析：`callEnglishAnalysis()` 使用设置里的 OpenAI 兼容配置（`baseUrl/model/apiKey`，本地 Ollama 可无 Key）；`buildEnglishPrompt()` 注入 CEFR 目标水平、已掌握 / 学习中 / 最近遇见词表与严格 JSON 输出要求；`parseEnglishAnalysis()` 容错代码围栏、前后说明、去重和字段长度；失败（401/404/429/网络 / 非法 JSON）映射为中文提示。分析结果写入 `vb_english_analysis_cache`：同文本 + 同设置（接口 / 模型 / 水平 / 提示词版本）再次分析直接复用缓存，不重复调用模型也不重复累计学习历史；复用时仍按当前历史重新标注陌生度；「重新分析」或被清理后重新生成。缓存条目保留来源标题 / 站点，供缓存管理按站点筛除。
- 结果选择：短语与单词卡片显示类型（短语 / 单词）、陌生度（新词 / 复习 / 已掌握）、CEFR、音标、词性、释义、例句与 AI 解析；默认勾选非已掌握项，可逐条或全选调整。
- 保存到 Notion：`notionSaveVocabCards()` 逐张 `POST /pages` 到「声译词卡」数据库，属性含词卡（title）、类型、释义、音标、词性、例句、AI 解析、级别、状态、来源、来源链接、首次遇到、最近出现、出现次数、复习检查；正文块依次为例句 quote、AI 解析 paragraph、来源链接 bulleted_list_item、间隔复习 heading + 3 个 to_do 清单。
- 历史更新：分析时 `recordAnalysisInHistory()` 增加出现次数；保存后 `recordCardsSaved()` 增加 `cardCount` 并把非已掌握词标记为 `learning`。
- 详细方法学依据与 Notion 使用建议见 [`docs/ENGLISH_LEARNING.md`](ENGLISH_LEARNING.md)。

### 异常诊断与播放看门狗

- **本地诊断日志（`lib/diag.js`）**：`chrome.storage.local` 键 `vb_diag_log` 保存最近 300 条关键事件与异常（环形覆盖）。SW、Offscreen、Sidepanel 用 `recordDiag()` 批量写入（error 级立即落盘）；内容脚本经 `VB_DIAG_LOG` 消息交给 SW 统一落盘；`normalizeDiagEntry()` 会截断超长消息并屏蔽 `sk-` / `ntn_` / `ghp_` / `Bearer` 等密钥格式。日志只在本机，设置 → 通用 → 「异常诊断与上报」可查看计数、导出 JSON（含扩展版本、环境、当前原文朗读会话摘要、预朗诵进度摘要）或清空。
- **记录点**：扩展安装 / 更新 / 启动；原文朗读开始（语言、音色、语速、粒度、起始索引、来源）；播放指令（`player_op`）及失败 / 异常；Offscreen 恢复；播放器上报的 `error`；Offscreen 合成、播放、音频错误、控制指令异常；页面侧消息失败。
- **外部暂停自动续播（offscreen.js）**：`audio` 的 `pause` 事件在 `active && playing && !loading && !ended` 时到达，说明不是扩展内部发起的暂停（滚动页面、浏览器媒体干预、系统打断等）→ 记录 `audio_paused_external` 并立刻 `audio.play()` 续播（成功记 `audio_resumed_external`）；若 `play()` 被拒（如 `NotAllowedError`）则置 `playing=false` 并推送「请再点一次播放键」（`audio_resume_external_failed`），10 秒内被中断超过 8 次则停止空转并提示（`audio_pause_storm`）。`playIndex` / `togglePlayback` 的 `AbortError` 分支也会 `emit()`，避免界面停在「正在朗读」而音频已停。
- **播放看门狗（offscreen.js，每 2.5 秒）**：会话 `playing=true` 且非 loading 时核对真实音频：
  - `audio.paused && audio.ended`（自然播完但 `ended` 事件没推进队列）→ 记录 `audio_ended_stall`，自动 `playIndex(currentIndex + 1, true)` 或标记读完；
  - `audio.paused` 但状态在播（外部暂停监听未覆盖的情况）→ 记录 `audio_paused_drift`，自动 `audio.play()` 恢复（记录 `audio_resumed`）；失败则停下并提示“请再点一次播放键”（`audio_resume_failed`）。
  - 播放进度超过 12 秒未前进（解码 / 缓冲卡住）→ 记录 `audio_stall`，间隔 ≥20 秒时重载当前段重试。
  - 页面朗读条在扩展更新 / 重载后若上下文失效，`sendMessage` 失败会触发 `handleDeadContext()` 移除僵尸条并提示刷新页面。

## 8. 权限、安全与测试

- 权限：`sidePanel`、`storage`、`scripting`、`tabs`、`contextMenus`、`offscreen`、`alarms`；`host_permissions: <all_urls>` 用于页面提取与本地语音桥 / 翻译 / Notion 请求。
- 本地语音桥只监听 `127.0.0.1`，校验 `Host` 为回环地址且 `Origin` 为 `chrome-extension://`（或无 Origin 的本机工具），拒绝网页来源；限制请求体、文本长度与参数格式。
- 所有来自网页 / AI / Notion 的文本通过 `textContent` 写入；链接只使用已知的 Notion 返回 URL 或当前页面 URL；扩展页 CSP 仅允许本地脚本。
- 自动化验证：`node tests/run-tests.mjs`（61 项，含纯逻辑、英语分析 / 历史、词卡块、预朗诵重试策略与当前段落起播顺序、右键菜单选区判定、原文朗读会话设置合并）、`node --test tests/*.test.mjs`（29 项，含站点缓存、AI 分析缓存与诊断日志去敏 / 环形上限 / 报告结构）、`python3 tests/test_bridge.py`（33 项）、`node scripts/verify-prefetch-recovery.mjs`（预朗诵重试与恢复的端到端验收：用可切换状态的假语音桥驱动真实后台状态机，验证「桥离线 → 持续退避不被判死」「桥恢复 → 自动继续合成」「坏片段挂起 → 恢复后复活重试」）；真实 Chrome for Testing 加载扩展验证原文朗读 / 选段 / 逐句 / 后台预朗诵 / 设置窗口 / 缓存管理（见 `README.md` 第 9 节）。

## 9. 修改架构图

```bash
# 1) 修改 docs/diagrams/build_diagrams.py 中的页面与文案后重新生成 .drawio
python3 docs/diagrams/build_diagrams.py

# 2) 使用 draw.io 桌面版命令行导出三张 PNG（导出尺寸 2x）
DRAWIO="/Applications/draw.io.app/Contents/MacOS/draw.io"
"$DRAWIO" --no-sandbox --disable-gpu -x -f png -p 1 -s 2 -o docs/diagrams/01-overview.png docs/diagrams/shengyi-architecture.drawio
"$DRAWIO" --no-sandbox --disable-gpu -x -f png -p 2 -s 2 -o docs/diagrams/02-inline-flow.png docs/diagrams/shengyi-architecture.drawio
"$DRAWIO" --no-sandbox --disable-gpu -x -f png -p 3 -s 2 -o docs/diagrams/03-prefetch-cache.png docs/diagrams/shengyi-architecture.drawio
```

也可以直接用 draw.io 打开 `docs/diagrams/shengyi-architecture.drawio` 手动编辑，再导出覆盖 PNG。
