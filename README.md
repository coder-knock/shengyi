# 声译 · 网页朗读与翻译 Chrome 扩展 v1.2.6

[![License: MIT](https://img.shields.io/badge/License-MIT-00D4FF.svg)](LICENSE)
[![Chrome MV3](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4.svg)](extension/manifest.json)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)
[![Issues](https://img.shields.io/badge/Issues-欢迎反馈-0E7490.svg)](https://github.com/coder-knock/shengyi/issues)

> 扩展内品牌名：**拿客声译（KNOCK · READ & TRANSLATE）**；本文档与代码路径沿用项目名「声译 / shengyi」。
> 已按 [MIT 协议](LICENSE) 开源，欢迎提 Issue 与 PR；参与方式见 [CONTRIBUTING.md](CONTRIBUTING.md)，深入说明见 [文档中心](docs/wiki/Home.md)。

> 让每一段文字，都有声音。  
> 点击工具栏图标，不打开侧边栏，直接在原网页中朗读并高亮当前段落 / 当前句。  
> 支持按段 / 逐句朗读、点击原文任意段落或「选段」起播、后台分段预朗诵（自动重试不断连）、Edge TTS 自然音色与 7 种语言各自的默认音色 / 语速；侧边栏保留一键翻译（可接任意 OpenAI 兼容大模型）、Notion 摘抄与 **英语词卡**（AI 分析短语、结合历史记录识别生词、生成间隔复习词卡）。
> 设置可从网页朗读条「设置」、右键「插件设置」、扩展选项页或侧边栏齿轮进入；语音 / 翻译缓存可在设置里逐条选择清除。

![原文朗读：在网页中高亮当前段落并显示朗读条](docs/inline-reading.png)

> 完整架构说明（含 draw.io 源图）见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)；英语学习方法与 Notion 词卡方法学见 [`docs/ENGLISH_LEARNING.md`](docs/ENGLISH_LEARNING.md)。
>
> 主页 <https://shengyi.coderknock.com> · 源码 <https://github.com/coder-knock/shengyi> · 文档 <docs/wiki/Home.md> · Wiki <https://github.com/coder-knock/shengyi/wiki>

![声译总体架构（draw.io 绘制）](docs/diagrams/01-overview.png)

## 1. 三步上手

### 1.1 启动本地语音服务

语音桥有两种形态，功能完全一致：

| 形态 | 适合谁 | 怎么做 |
| --- | --- | --- |
| **单文件版**（推荐） | 不想装 Python | 下载 `dist/shengyi-tts-bridge`（Windows 为 `.exe`），双击运行 |
| **源码版** | 想改代码、跟开发 | 装依赖后 `python3 bridge/server.py` |

**单文件版**（零依赖，约 11 MB）：

```bash
bash scripts/build-bridge.sh     # 需要 uv：curl -LsSf https://astral.sh/uv/install.sh | sh
./dist/shengyi-tts-bridge
```

**源码版**：

```bash
# uv（推荐，版本由 uv.lock 锁定）
uv sync --project bridge

# 或 pip
python3 -m pip install -r bridge/requirements.txt
```

在项目目录双击 `scripts/start-bridge.command`（macOS），或在终端执行：

```bash
./scripts/start-bridge.sh
```

启动脚本会**优先使用已构建的单文件程序**，没有才回落到源码版的 Python 解释器。

> 若报 `缺少依赖 edge-tts`，多半是 `python3` 指向的解释器与装依赖的那个不是同一个。
> 用下面这行确认到底哪个解释器装了 `edge-tts`：
>
> ```bash
> for p in "$(command -v python3)" /opt/homebrew/bin/python3 /usr/bin/python3; do
>   "$p" -c "import edge_tts" 2>/dev/null && echo "OK: $p"
> done
> ```
>
> 对命中的那个解释器装依赖即可（Homebrew 的 Python 受 PEP 668 保护，需加 `--user --break-system-packages`）：
>
> ```bash
> /opt/homebrew/bin/python3 -m pip install --user --break-system-packages -r bridge/requirements.txt
> ```

启动成功后会看到 `声译 · Edge TTS 语音桥` 横幅，侧边栏顶部状态变为「语音服务在线」。

**关于代理**：Edge 朗读服务走的是 `wss://` 长连接，国内网络直连常被重置。语音桥启动时会
自动探测可用代理（macOS 系统代理 → 通用代理环境变量 → Clash/Surge 常见端口），
逐个做真实合成验证，选第一个真正能用的，并在横幅的「代理」一行显示。
也可手动指定：

```bash
./dist/shengyi-tts-bridge --proxy http://127.0.0.1:7890   # 指定代理
./dist/shengyi-tts-bridge --proxy none                     # 强制直连
SHENGYI_TTS_PROXY=http://127.0.0.1:7890 ./dist/shengyi-tts-bridge   # 环境变量指定
```

若横幅显示「代理 直连」但合成报错，多半是代理软件没开「系统代理」开关，或端口不对，
用 `--proxy` 手动指定实际端口即可。

**代理中途失效也能自愈**：代理端口能连 ≠ 能真正转发长连接。桥在运行中检测到代理失效时，
会立刻改走直连并在后台重新探测其他代理——直连可用总比整条朗读链路瘫掉好。

### 1.2 加载扩展

1. 打开 `chrome://extensions`，开启右上角「开发者模式」。
2. 点「加载已解压的扩展程序」，选择本项目的 **`extension`** 文件夹（或解压 `shengyi-extension-1.2.6.zip` 后的文件夹）。
3. 首次安装会自动打开使用指南页 `welcome/welcome.html`；把它固定到工具栏，方便随时点击。
4. 修改任何文件后，在 `chrome://extensions` 的「声译」卡片点刷新按钮即可生效。

**打开插件设置（任选其一）**：

- 网页朗读条右上角点「设置」→ 弹出独立设置窗口（自动打开设置面板）；
- 右键网页 →「声译：插件设置（音色 / 语速 / 翻译 / 缓存）」；
- `chrome://extensions` → 声译详情 →「扩展程序选项」；
- 在侧边栏点右上角齿轮图标。

设置窗口包含 4 个标签：**语音服务**（语音桥地址、7 种语言各自的默认音色与默认语速、自动切换开关、音色库）、**翻译模型**（翻译引擎与 AI 大模型配置，英语词卡也复用这里的 AI 配置）、**Notion**（摘抄库 / 页面、词卡数据库）、**通用**（自动提取、后台预朗诵、缓存管理、指南）。

### 1.3 在网页上直接使用

- **点工具栏图标（默认：原文朗读）**：不打开侧边栏，直接在原始网页里提取正文（有选中文字先读选中），朗读并高亮当前段落；页面底部出现轻量朗读条。若浏览器暂时拦截自动发声，点一次播放键即可。
- **网页朗读条**：播放 / 暂停、上一句 / 下一句、进度条跳转、「按段 / 逐句」切换、语速、音色、预朗诵进度，以及「选段」「设置」「侧栏」「收起」「结束」。收起后变成小胶囊，不挡正文。
- **选择从哪一段开始**：① 直接点击原文任意段落，即从该段开始朗读（拖选文字、点击链接 / 按钮不会误触发）；② 点朗读条「选段」在段落列表中挑选（带编号与预览）；逐句模式下会从该段第一句开始。
- **原文标注**：当前段 / 当前句用青色高亮并自动滚到视野内；读过的内容保留很淡的标记，不修改网页正文 DOM。
- **后台分段预朗诵**：开始原文朗读或加载素材后，自动在后台按小批次把整篇语音合成到本机缓存；关闭侧栏、切到别的标签页、收起朗读条都会继续。偶发网络 / 朗读服务波动会自动重试（单段 3 次 + 整批 5 轮等待恢复），不再轻易显示「预存中断」。
- **右侧栏（翻译 / 设置 / 摘抄）**：
  - 网页朗读条点「侧栏」，或右键页面选「声译：打开侧边栏（翻译 / 设置 / 摘抄）」；
  - 侧边栏里可「提取本页 / 读选中 / 粘贴」，点「一键翻译」在「对照 / 仅译文 / 仅原文」间切换，并用「读原文 / 读译文」切换朗读语言；
  - 素材卡新增「原文朗读」按钮：在侧栏看完译文或调好音色语速后，一键回到原网页朗读并标注（连同逐句模式一起带过去）；
  - 「摘抄到 Notion」支持弹窗或选中网页文字后右键摘抄，可选附语音；
  - 「英语词卡」：AI 分析英文短语与生词，结合历史记录判断陌生 / 复习词，生成带例句、搭配、AI 解析与间隔复习清单的 Notion 词卡。
- **右键菜单**：`声译：在原文中朗读并标注`、`声译：在侧边栏朗读选中内容`、`声译：翻译选中内容`、`声译：摘抄选中内容到 Notion`、`声译：提取本页正文到侧边栏`、`声译：打开侧边栏（翻译 / 设置 / 摘抄）`。
- **快捷键**：侧边栏空格键播放 / 暂停；朗读条内按钮支持 Tab / Enter / 空格与 `:focus-visible` 焦点环。

完整指南见 `extension/welcome/welcome.html`，内置示例文章 `extension/welcome/demo-article.html` 可直接体验。

![原文逐句朗读：当前句单独高亮，朗读条可切按段 / 逐句](docs/inline-sentence.png)

## 2. 核心功能

| 模块 | 说明 |
| --- | --- |
| 语音合成 | 本地 Python 语音桥调用 `edge-tts` 返回 MP3；服务端 LRU 缓存 + 侧边栏内存缓存 + IndexedDB 持久缓存 |
| 音色 | 28 个精选音色（晓晓、云希、云扬、Aria、Andrew、Hollie…）；连接语音桥后可加载 300+ 在线音色（实测 309 个） |
| 语速 | 播放器 `0.50×–2.00×`、步进 `0.05×`，按百分比传给 Edge TTS（变速不变调）；播放中调整即从当前段重新合成 |
| 分语言语速 | 设置里可为中文、English、日本語、한국어、Français、Deutsch、Español 分别配置默认语速；切换素材或朗读语言时自动应用，也可关闭自动应用；播放器手动调速只影响当前素材，不覆盖语言默认值 |
| 原文朗读与标注 | 工具栏图标默认在原网页朗读；Shadow DOM 轻量朗读条 + CSS Custom Highlight API 高亮当前段 / 句与已读内容，不修改网页正文 DOM；由 Offscreen 后台播放器发声，不依赖侧边栏 |
| 逐句朗读 | 播放器与网页朗读条均可切「按段 / 逐句」；逐句模式每句单独合成、单独高亮，长句自动按长度再切分；保留当前段落位置，侧边栏逐句模式下正文按句拆分高亮 |
| 缓存管理 | 设置 → 通用 → 「管理语音缓存 / 管理翻译缓存」：按音色 / 目标语言筛选、搜索文本，逐条勾选删除，或二次确认清空本类全部；显示文本预览、音色、语速、大小、时间、目标语言与引擎 |
| 选段起播 | 点击原文任意段落或朗读条「选段」列表，从指定段落（逐句模式从该段首句）开始朗读；忽略拖选 / 链接 / 表单等交互 |
| 英语学习词卡 | AI 提取短语（语块）与高价值生词；基于本地历史与 Notion 词卡库判断新词 / 复习 / 已掌握；一键保存到「声译词卡」数据库（属性 + 例句 + 解析 + 3 个间隔复习 to_do） |
| 后台分段预朗诵 | 任务交给 Service Worker：按小批次（2 并发）合成整篇并写入 IndexedDB，进度与断点保存在 `chrome.storage.session`，Service Worker 被回收后可续跑；关闭侧栏 / 切标签页继续，可手动停止 / 继续 |
| 自动预生成窗口 | 播放时把「当前段之后 4 段」提到后台任务最前；同一段在播放、预朗诵、自动预生成之间共享一次合成，不重复请求；可在设置 → 通用关闭 |
| 同语言段提取 | 逐段识别中文 / 英文；混排素材默认只保留主语言段，并在素材卡显示 `中文段 n / English 段 n` 切换；朗读、预朗诵、自动预生成与翻译都只针对所选语言段，切换时自动换音色、换语速并重建队列 |
| 高亮与跳转 | 每段约 220 字符；播放时当前段 / 句青色高亮并滚到视野中间；支持进度条、上一段 / 下一段、暂停继续（复用已合成音频）；原文和侧边栏同步支持 |
| 一键翻译 | 自动引擎选择（Chrome 内置 / 免费在线兜底 / AI 大模型）；逐段对齐、智能分批、失败回退逐段、可取消、14 天段落缓存、术语表 / 风格提示；四种方式与自定义 Provider 见第 4 节 |
| 摘抄到 Notion | 支持数据库（每条摘抄一页）或页面（追加块）；自动识别标题 / 链接 / 日期 / 出处属性；可选附语音（逐段合成 MP3 → Notion File Upload API → `audio` 块）；支持用父页面一键新建「声译摘抄」数据库；密钥与草稿只在本机 |
| 界面与可访问性 | 深色 `#00D4FF` 设计；原生 `<dialog>` 设置 / 粘贴 / 摘抄弹窗；`role="switch"` 开关、原生滑块、`aria-live` 状态、`:focus-visible` 焦点环、`prefers-reduced-motion` 降级 |

## 3. 正文提取：只留下有意义的内容

参考用户提供的 `读译侧栏-Chrome插件-v0.3-修复版`，保留其最有效的判断——**只取浏览器真正渲染的内容（`innerText` / `getClientRects` / 计算样式）、语义容器优先、点击工具栏图标优先读选区**——并与原有容器打分、段落收集合并：

1. **只认浏览器真正渲染的内容**：`display:none`、`visibility:hidden`、`opacity:0`、`hidden`、`aria-hidden`、零高度容器、折叠面板、移动端隐藏副本全部跳过。
2. **语义容器打分**：在 `article`、`main`、`[role=main]`、`[itemprop=articleBody]` 及常见正文类名中，按「可见文字量 × (1 − 链接密度) + 段落数奖励 + 语义标签奖励」选正文容器。
3. **叶子级内容块**：只收集 `h1–h6 / p / li / blockquote / pre` 与文字块；保留文章容器内的 `header`（标题、导语），过滤站点页头、导航、侧栏、评论、广告、标签、作者栏、页脚。
4. **兼容不用 `<p>` 的页面**：`<div>文字<br><br>文字</div>`、纯 `<span>` 或自定义标签排版按渲染换行拆段；`<p>` 内的 `<br>` 也按段落处理。
5. **去重与降噪**：去掉与标题重复的 `h1`、重复段落（桌面 / 移动双份）、纯符号行、短 UI 文案、版权 / 分享 / 关注模板句，以及作者、日期、标签等元信息小块。
6. **兜底与上限**：全部段落不足时退回可见 `innerText` 逐行收集；最多 260 段 / 30,000 字，超出时在素材卡明确提示。

真实 Chrome DOM 中固定用例（`tests/fixtures/` + 示例文章）：

| 测试页 | 验证点 | 结果 |
| --- | --- | --- |
| `article-semantic.html` | 导语、正文、引用、列表保留；导航、面包屑、作者栏、隐藏副本、重复段、评论、侧栏、页脚剔除 | 11 段，全部为正文 |
| `div-br.html` | 无 `article` / `<p>`，用 `div + br` 分段；排除侧栏与隐藏广告 | 4 段完整正文 |
| `hidden-trap.html` | 隐藏 `article`、`aria-hidden` 零高度容器、`visibility:hidden` 段落、相关推荐 | 只保留 4 段可见内容 |
| `english-essay.html` | 英文文章；保留导语、`Mr. / 3.5` 等原写法；排除评论、侧栏、隐藏段落 | 12 段英文正文 |
| `welcome/demo-article.html` | 带站点页头、侧栏、标签的真实版式文章 | 22 段 / 1,076 字，标题不重复 |

**同语言段提取**在提取之后、朗读与翻译之前进行：按段落统计中文 / 英文，混排时默认选中主语言段（例如中文文章里的英文引语不会混进中文朗读），用户可点 `English 段` 切换整篇只处理英文段；翻译结果、预朗诵覆盖度、素材字数与预计时长都跟随所选语言段。

![中英混排示例：只处理中文段](docs/mixed.png)

**原文定位标注**：原文朗读不重新排版文章。在用户点击图标时才注入 `content/extractor.js` 与 `content/page-reader.js`，用 `TreeWalker` 把可见文本节点压成紧凑串并记录每个字符对应的（文本节点, 偏移），再逐段定位提取结果；朗读时用「CSS Custom Highlight API」给当前段 / 句与已读内容着色，只操作高亮注册表，不改写正文节点、不触发页面重排。

## 4. 原文朗读、逐句模式与后台预朗诵

### 4.1 原文朗读与网页标注

- **默认入口**：点击工具栏图标直接在原文中启动；有选中文字时读选区，否则提取整页正文。受限页面（`chrome://`、扩展商店、`file://`、PDF）自动回退到侧边栏。
- **从当前视口起播**：整页朗读时默认从**页面当前正在展示的那一段**开始（而不是永远从第一段开始），滚动到哪儿就从哪儿听；判定规则是「视口里最靠上、且开头就在视口内的段落」——长段落首行已滚出视口时仍算它，只在顶部露出尾巴的上一段会被跳过。读选区时仍从选区开头开始（页面上有选中文字时优先读选区）。
- **段落前的播放小图标**：每个可朗读段落前有一个半透明圆形播放键，鼠标悬停变亮，点击即从该段开始朗读；当前正在朗读的段落显示为动态声波图标。图标放在独立的 Shadow DOM 覆盖层里按文档坐标定位，**不修改网页正文 DOM**；它们不进入页面的 Tab 顺序（避免给长文章插入几百个焦点停靠点），键盘用户仍可用朗读条控制。直接点击段落文字同样可以起播。
- **原文定位**：把页面可见文本压成紧凑串并建立字符到 DOM 的映射；段落按提取顺序依次匹配，句子 / 长句片段在段内匹配。隐藏元素、站点导航、朗读条自身不参与映射。
- **标注方式**：`::highlight(shengyi-current)` 青色高亮当前段 / 句并加下划线，`::highlight(shengyi-read)` 保留很淡的已读标记；页面其余文字、排版与交互不受影响。
- **后台播放**：`offscreen/offscreen.html` 持有 `Audio`，向本地语音桥取音频并优先命中 IndexedDB 缓存；播放 / 暂停、上一句 / 下一句、进度、语速、音色与粒度全部经 Service Worker 转发。Offscreen 因空闲被浏览器回收后，Service Worker 用 `chrome.storage.session` 的会话（含当前段）自动重建，断点继续。
- **朗读条**：Shadow DOM 隔离样式，固定在页面底部；包含状态、进度条、播放控制、按段 / 逐句切换、语速、音色、预朗诵进度、侧栏入口、收起与结束。窄屏自动换行适配。
- **与侧边栏协同**：网页开始朗读时自动暂停侧边栏播放；在侧边栏点播放会结束原文朗读。标签页关闭或刷新时 Service Worker 自动清理会话、Offscreen 播放与后台任务。

### 4.2 逐句朗读模式

在侧栏的逐句模式下，点击原文或译文中的句子就能从该句起播，拖选文字不会触发播放。聚焦段落后按 Enter 从段首播放。进度条可用左右方向键逐片定位。点击顶栏「专注阅读」收起工具区，用 Esc 返回。


- **切换方式**：侧边栏播放器与网页朗读条都有「按段 / 逐句」分段按钮；选择会保存到设置并同步到原文朗读。切换时保持当前段落位置，重建队列并自动按新粒度启动后台预朗诵。
- **切原文 / 译文、切同语言段也保持位置**：在侧栏正在播放时切换「读原文 / 读译文」（或切换译文视图、中/英语言段筛选），会从**当前所在段落**继续朗读，而不是重置回第 1 段；按文字匹配不到时（换了语言段筛选）按进度比例估算落点。
- **分句规则**：复用 `splitSentences`（中英文句末标点、收尾引号、常见缩写、小数与域名保护）；单句超过 220 字符时按逗号 / 分号 / 空格再切分，同一句的多个片段共享 `sentenceIndex`，高亮整句。
- **高亮效果**：原文中只高亮当前句；侧边栏逐句模式下正文按句拆成 `.reader-sentence`，当前句加 `.is-reading-sentence` 高亮。翻译 / 译文朗读同样支持逐句。
- **预朗诵与缓存**：逐句模式下按句合成与缓存，与按段模式的缓存键不同（文本不同），互不误用。

![侧边栏逐句模式与句级高亮](docs/panel-sentence.png)

### 4.3 后台分段预朗诵与缓存

- **任务模型**：`background/prefetch.js` 在 Service Worker 中执行；把文本按「音色 + 语速」生成缓存键并去重计数，过滤掉已缓存内容后，每批 2 段并发合成、写入 IndexedDB，每批结束把进度写入 `chrome.storage.session` 并广播；`VB_PREFETCH_GET` 可随时恢复界面显示。
- **自动执行**：素材加载、原文朗读开始、切换语言段 / 译文 / 逐句 / 音色 / 语速后，自动启动或替换对应任务；关闭侧边栏、切到别的标签页或收起朗读条不会中断。Service Worker 被事件唤醒时自动续跑未完成任务。
- **可用性优化（重点）**：
  - 单段失败自动退避重试最多 3 次（700ms → 1800ms）；整批仍失败时进入 `waiting` 状态；期间任意一批成功即清零计数继续；成功片段不丢失；
  - **退避永不到顶**：节奏分两段——前 5 轮秒级（3s → 8s → 18s → 35s → 55s），之后转入分钟级慢档（2 → 5 → 10 分钟）并循环。旧实现第 5 轮后直接判 `error` 终态，而 `error` 任务在 SW 唤醒时不会被捡起，这就是「预存中断无法恢复」的根因；
  - **等待期间持续探活**：等待时另开固定 5 秒节奏的 `GET /health` 探活（开销远小于一次合成）。退避最慢会到 10 分钟一次，但探活始终高频——用户随手启动语音桥后 **5 秒内**就会继续合成，不必等满一个退避周期；
  - **等待定时器不被重置**：`scheduleWaitingResume()` 在目标时间未变时保持原定时器。侧边栏周期性发 `VB_PREFETCH_GET` 每次都会走到这里，若每次都先 clear 再重建，`setTimeout` 会被不断重置而永远不触发（`RETRY_ALARM` 也被连带清掉），侧边栏开着时恢复就彻底失效；
  - **系统性故障优先**：一批里同时出现网络错误与片段级错误时，只要本批没有任何成功，就按服务故障整批退避，不再把内容误判成毒丸丢弃；
  - **跳过可复活**：区分永久跳过（参数 / 鉴权类错误，重试无用）与暂时挂起（疑似毒丸）。暂时挂起的片段在服务恢复后重新排队再试一次；再次失败才永久跳过，避免真毒丸无限重试；
  - **`error` 也能恢复**：若任务判为 `error` 时仍有片段没合成，Service Worker 重新启动或 alarm 唤醒会把它重排进等待队列；
  - `waiting` 状态在侧边栏显示「预存暂时中断：…；正在自动重试（第 n 次），已缓存 x / y」，按钮变为「立即重试」，进度保留（不再直接显示「预存中断」）；原文朗读条显示「重试中 n」；
  - Service Worker 运行期每 20 秒调用扩展 API 保活并创建 `alarms` 心跳（`vb-prefetch-keepalive` / `vb-prefetch-retry`）；SW 被回收后由 alarms / 消息唤醒续跑；等待重试时记录新的 `bridgeUrl` 便于修复后立即恢复；
  - **毒丸片段隔离**：只要同一批里有片段合成成功，就说明服务本身可用——此时反复失败（连续 3 批）的片段会被单独挂起并记录原因，其余片段继续合成，不再因为一个坏片段把整篇拖成「预存中断」；其余片段完成后，暂时挂起的片段进入 `waiting`，探活成功或手动重试时再补齐；
  - 本地语音桥 `synthesize()` 对网络抖动 / 偶发无音频自动重试一次（约 450ms 间隔），明显参数错误不重试；单次超时直连 22s / 走代理 10s，客户端 28s；同一段文本的并发请求只真正合成一次（预朗诵与播放撞车时不重复打接口），同时合成上限 4 路，避免并发过高被微软限流。
  - **代理自愈**：代理端口通 ≠ 能真正转发长连接。走代理失败且判定为网络错误时，桥立刻改走直连重试（实测自愈耗时从 26s 降到 12s）；自动探测到的代理失效会被摘除并在后台重新探测其他代理，之后请求直接走直连（约 3s）；显式 `--proxy` 不自动摘除，只在单次请求内回退。
- **分段与可停止**：进度按批次更新（如 `4 / 8 段`），侧边栏可点「停止预朗诵」，朗读条显示「预存 x/y」/「重试中 n」；停止后保留已缓存内容，按钮变为「继续预朗诵」。
- **缓存键与写入**：`音色 | Edge 语速 | 文本长度 | 文本双哈希`；正常播放、音乐预取、后台预朗诵、Notion 附语音都会写入 `shengyi-audio-v1` IndexedDB（上限 500 条 / 60 MB，最久未用淘汰；设置 → 通用可查看条数 / 体积、一键清空）。Offscreen、侧边栏与 Service Worker 共用同一份 IndexedDB。
- **读取顺序**：内存 LRU（侧边栏 12 段 / Offscreen 10 段）→ IndexedDB → 本地语音桥；命中 IndexedDB 时不访问语音桥，断网或关闭 Python 终端后仍可播放已缓存内容。
- **并发去重**：同一段音频的并发请求在各自上下文共享一个 Promise（播放、预取、后台任务、Notion 合成）；后台与按需播放同时命中同一段时，后写入 IndexedDB 的会跳过已存在缓存。
- **预朗诵面板状态**：`预朗诵`（未缓存）→ `预朗诵中…`（后台任务，带进度条 + 停止）→ `直接播放`（全部预存）；失败时显示 `重试 / 继续预朗诵` 并保留已缓存部分。

![侧边栏后台分段预朗诵与原文朗读入口](docs/panel-background-prefetch.png)

### 4.4 分语言语速与自动预生成窗口

- 设置 → 语音服务 → 「分语言默认语速」为 7 种朗读语言分别保存 `0.50×–2.00×` 默认值；开关「切换语言时自动应用」默认开启。
- 切换素材、切换同语言段、切换「读原文 / 读译文」、自动朗读译文时，会同时应用该语言默认音色与默认语速。
- 播放器里的语速滑杆用于当前素材临时调速：松手后立即按新语速重新合成当前段；保存设置时只有当前语言默认值变化或刚开启自动应用才会覆盖当前临时语速。旧版本只有全局 `rate` 时，升级会继承为各语言默认值。
- 播放时 `boostBackgroundPrefetch` 把后面 4 段提到后台任务最前；原文播放器自身也会预取后 2 段。可在设置 → 通用关闭「后台自动分段预朗诵」。

![分语言默认语速设置](docs/settings-rates.png)

### 4.5 缓存管理（自行决定清除哪些）

- **入口**：设置 → 通用 → 「管理语音缓存」/「管理翻译缓存」打开缓存管理对话框（与设置弹窗叠加，关闭后回到设置，不丢未保存的修改）；设置本身可从网页朗读条「设置」、右键「插件设置」、扩展选项页打开。
- **语音缓存**：列出全部 IndexedDB 语音条目，按写入时间倒序；每条显示文本预览、音色、语速、大小与时间。可按音色筛选、搜索朗读文本；勾选单条 / 多条后点「删除所选 (n)」，或「清空本类全部」（需在 4 秒内再点一次确认）。删除时先暂停后台预朗诵任务，避免刚删掉的段落又被自动合成回来；同时清理内存缓存并通知 Offscreen。
- **翻译缓存**：按目标语言筛选、搜索原文 / 译文 / 引擎；每条显示译文预览、原文预览、目标语言、翻译引擎与时间。勾选后删除所选或二次确认清空；删除后立即重写 `chrome.storage.local`，重新翻译时会重新请求引擎。
- **元数据兼容**：新写入的语音缓存记录附带 `text / voice / rateToken`，翻译缓存附带 `source / target / targetLabel / engine / engineLabel`；升级前的旧缓存仍能按 key 识别音色与语速（旧语音显示「无文本预览」，旧译文归类为「历史缓存」），同样可以按条删除。
- **全选与筛选**：表头「全选当前筛选结果」只勾选当前筛选出的条目（部分选中显示半选态）；筛选变化不会丢失已勾选但被隐藏的条目，底部按钮始终显示本类已选总数。

![缓存管理：按音色筛选并逐条勾选删除语音缓存](docs/cache-manager.png)

![缓存管理：查看译文 / 原文预览与语言、引擎后选择删除](docs/cache-translate.png)

### 4.6 设置持久化（换网站 / 换素材不丢）

所有设置都保存在浏览器本地数据库 `chrome.storage.local`（键 `vb_settings`），不随标签页、网站或浏览器重启丢失：

- **手动调整立即落盘**：在朗读条或侧边栏里改的**语速、音色、逐句 / 按段**会立刻写回设置，并且**同时写入该语言的默认语速 / 默认音色**——否则换一篇素材时会被分语言默认值覆盖回旧值。
- **目标语言**：手动选过目标语言后会被记住（`targetLang` + `targetLangPinned`），之后换网站不再被自动推断覆盖；想恢复自动推断时清空即可（见设置 → 通用）。
- **设置弹窗保存不会误伤**：弹窗里没有的项（朗读粒度、目标语言）在保存时原样保留。
- 实测：在 A 站把语速改成 1.40×、音色改成云希、切到逐句，再到 B 站点朗读——朗读条直接是 1.40× / 云希 / 逐句。

## 5. 翻译引擎与扩展大模型

| 方式 | 是否需要配置 | 特点 |
| --- | --- | --- |
| 自动选择（默认） | 否 | Chrome 内置模型已就绪时离线翻译；否则自动用免费在线翻译并提示实际引擎 |
| 浏览器内置 | 否 | Chrome 138+ Translator API，本地模型免费、文本不出本机；首次需下载语言包 |
| 免费在线 | 否 | MyMemory 公共接口，无需账号；文本发第三方，匿名额度约每天 5,000 字符 |
| AI 大模型 | Base URL + 模型名（密钥多数必填） | OpenAI 兼容 `POST {Base URL}/chat/completions`；预设 DeepSeek、通义千问、Kimi、智谱 GLM、硅基流动、Ollama、自定义 |

- **段落对齐**：短段合并为一次请求（≤ 1600 字符、≤ 6 段），用 `<seg id="n">…</seg>` 要求逐段返回；不遵守标签格式时自动回退逐段请求；拒绝 `temperature` 的模型自动去掉参数重试；清理推理标签与代码围栏。
- **术语表 / 风格要求**：设置 → 翻译模型 → 附加提示词（≤ 500 字）。
- **错误与取消**：401/403 提示检查 API Key / 权限；404 提示检查地址与模型名；429 提示限流或额度；取消、切换素材、切换目标语言或语言段都会中止请求，晚到结果不写入界面。
- **代码级扩展**：在 `extension/lib/providers.js` 末尾用 `registerProvider(id, { label, description, translateBatch(texts, ctx) })` 注册即可，设置页「翻译方式」会自动多出一张引擎卡片。

- **AI 翻译并发**：按「≤6 段 / ≤1600 字符」分批后以 3 路并发请求，结果按原段落下标写回，长文翻译时间明显缩短；遇到 429 / 503 自动退避重试一次；内置翻译与免费在线翻译保持串行，避免触发免费接口限流。

## 6. Notion 摘抄与英语学习词卡

![摘抄到 Notion：已附语音保存](docs/notion.png)

### 6.1 连接方式

设置 → Notion：

1. 在 `notion.so/my-integrations` 新建内部集成，复制 Token（能力至少开启 Read content、Insert content、Update content）。
2. 在 Notion 目标数据库或页面右上角「…」→「连接」里添加你的集成（**必须**，否则 Notion API 返回 404）。
3. 粘贴 Token 与链接，点「测试连接」。可粘贴带标题 slug 的页面链接、带 `?v=` 视图参数的数据库链接或 32 位 ID，扩展会自动提取路径里的 32 位 ID。

目标类型二选一：

- **数据库（推荐）**：每条摘抄新建一页。自动识别第一个 `title`、`url`、`date` 属性以及名为「出处 / 来源 / source」的 `rich_text` 属性并写入对应列。
- **页面**：把摘抄内容追加到指定页面末尾。

没有现成数据库？在数据库模式把**父页面**链接粘到目标输入框，点「用上面的父页面新建『声译摘抄』数据库」，扩展会调用 `POST /v1/databases` 创建含「摘抄 / 链接 / 日期 / 出处」四列的数据库并自动填入 ID。

### 6.2 摘抄入口与内容

- 右侧栏「摘抄到 Notion」按钮：自动收集摘抄——侧栏朗读稿里的选区 → 当前网页的选区（通过提取器读取）→ 当前朗读段落 → 单段素材；都没有时打开空白输入框。
- 网页选中文字后右键 `声译：摘抄选中内容到 Notion`。
- 弹窗中可编辑摘抄（最多 4000 字）、备注（最多 1000 字），并用「同时附上语音」开关决定是否附语音；默认值来自设置里的「摘抄时默认附上语音」。
- 若尚未配置 Notion，弹窗会提示并可通过左下角「Notion 设置」跳到设置页；已填写的摘抄、备注与开关会作为草稿保留，保存设置后自动回到摘抄弹窗继续。

### 6.3 写入结构

- 数据库模式下页面属性：标题列 = 摘抄（超长截断到 1900 字 + 省略号）、链接列 = 当前页面 URL（若有）、日期列 = 保存时间、出处列 = 文章标题/站点；页面子块依次为 `quote`（完整摘抄）、`paragraph`（备注）、可选 `audio` 块、`bookmark`（来源链接）、`paragraph`（出处说明）。
- 页面模式追加：`quote` → 备注 → `audio` 块 → 来源书签 / 出处 → `divider`。
- **附语音**：按摘抄语言自动选默认音色（开启自动音色时：中文用中文默认音色、英文用英文默认音色），沿用当前语速；摘抄拆成 ≤ 220 字符片段（最多附前 8 段），先查内存 / IndexedDB 缓存，缺失才请求语音桥；每个 MP3 走 Notion File Upload API 三步：`POST /v1/file_uploads` → `POST /v1/file_uploads/{id}/send`（multipart）→ 状态确认，再以 `audio` 块（`type: "file_upload"`）附在摘抄页。上传较长时有进度条与「取消保存」。
- **失败处理**：401/403/404/429/5xx 与网络失败都会转成中文提示；失败不会留下半截摘抄页（先上传音频、后创建 / 追加内容），可点「重试保存」。

> Notion API 逻辑通过本地模拟服务验证了连接识别、数据库 / 页面保存、文件上传、错误映射与界面完整流程；**未使用真实 Notion Token 对真实工作区做过写入实测**，首次使用请先在自己的 Notion 里「测试连接」，再保存一条不附语音的摘抄确认。

### 6.4 英语学习：AI 短语分析、历史生词与词卡

> 方法学依据与参考来源见 [`docs/ENGLISH_LEARNING.md`](docs/ENGLISH_LEARNING.md)；流程与模块关系见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) 第 7 节。

- **打开方式**：侧边栏素材卡「英语词卡」。自动带入：侧边栏选区 → 网页英文选区 → 当前朗读英文段落 → 素材中的英文段落（最多 4000 字）。
- **AI 分析**：复用「设置 → 翻译模型」的 OpenAI 兼容配置（DeepSeek / 通义千问 / Kimi / 智谱 / 硅基流动 / 本地 Ollama 等）。提示词要求输出严格 JSON：4–10 个高价值短语（搭配 / 语块）+ 3–10 个单词，含释义、音标、词性、例句、搭配、记忆点、CEFR 级别与入选理由；把历史中已掌握 / 学习中 / 最近遇见的词表一并交给模型，避免重复教已会词、优先把学过但未掌握的词当复习。
- **基于历史记录判断陌生度**：本地 `vb_english_history` 保存每个词 / 短语的出现次数、首次 / 最近出现、制卡次数与状态；若已配置 Notion 词卡数据库，打开对话框时还会读取已有词卡标题并入历史。标注规则：`新词`（未出现）→ 默认勾选；`复习`（出现过或已有词卡）→ 默认勾选并标黄；`已掌握`（`known`）→ 默认不勾选。分析后自动更新历史出现次数。
- **词卡选择**：每张卡片显示短语 / 单词、陌生度、CEFR、音标、词性、释义、例句、搭配与 AI 解析；可逐条勾选、全选或反选；底部实时统计「已选 n / m 张 · 短语 · 单词 · 新词 · 复习 · 已掌握」。
- **保存到 Notion「声译词卡」**：
  - 设置 → Notion 新增「英语词卡数据库链接或 ID（可选）」；把已连接集成的父页面链接贴到上方目标输入框后，可点「用上方目标链接作为父页面新建『声译词卡』库」自动建库并填入；
  - 词卡库属性：词卡（title）、类型（短语 / 单词）、释义、音标、词性、例句、AI 解析、级别（A1–C2）、状态（新词 / 学习中 / 已掌握）、来源、来源链接、首次遇到、最近出现、出现次数、复习检查；每页正文含例句 quote、AI 解析、来源链接、以及「今天 / 1–3 天后 / 7 天后」3 个间隔复习 to_do；
  - 保存后更新本地历史状态为「学习中」并显示「打开 Notion 词卡库」链接；未配置词卡库时点保存会给出提示并自动打开 Notion 设置页，保存设置后回到词卡对话框继续保存。
- **方法学融合**：对应间隔重复 / 主动回忆（词卡属性 + 复习待办）、语块与句子挖矿（优先短语、保留例句与出处）、可理解输入（按 CEFR 与历史筛词）、卡片盒原子化（一卡一词 / 短语）与康奈尔式自测。
- **限制**：AI 分析质量取决于模型与提示词；Notion 词卡库按本扩展约定属性名读写；真实 Notion 工作区写入未做自动化实测（使用模拟 API 验证请求结构），首次使用请先用自己的 Token 建库并保存 1–2 张卡片确认；本地历史最多保留 600 条，Notion 历史每轮读取最多 200 条。

![英语词卡：AI 分析结果与历史陌生度标注](docs/english-cards.png)

## 7. 隐私、权限与安全

| 权限 | 用途 |
| --- | --- |
| `sidePanel` | 侧边栏主界面 |
| `storage` | 保存设置（含 AI / Notion 密钥）、翻译缓存、音色目录与一次性待处理动作 |
| `scripting` + `tabs` + `<all_urls>` | 仅在点击图标 / 提取本页 / 读选中 / 摘抄按钮时注入正文提取脚本；同时允许访问你配置的 AI 接口与 `api.notion.com` |
| `contextMenus` | 原文朗读 / 侧边栏朗读 / 翻译 / 摘抄 / 页面提取 / 打开侧边栏菜单 |
| `offscreen` | 原文朗读时在后台持有音频播放器（`offscreen/offscreen.html`），关闭侧边栏也能连续播放 |
| `alarms` | 后台预朗诵保活（`vb-prefetch-keepalive`）与等待重试唤醒（`vb-prefetch-retry`） |
| `options_ui`（manifest） | 扩展选项页 `options/options.html`，重定向到独立设置窗口模式 `sidepanel.html?settings=1` |

- **不常驻内容脚本**：`content/extractor.js` 与 `content/page-reader.js` 只在点击工具栏 / 右键「在原文中朗读并标注」时注入；提取脚本只读，标注层只添加一个 Shadow DOM 朗读条并通过 CSS Custom Highlight API 着色，不修改网页正文 DOM。
- **本地存储**：`chrome.storage.local` 保存设置（API Key、Notion Token 只在本机，不同步）、翻译缓存、音色目录；IndexedDB `shengyi-audio-v1` 保存朗读音频（最多 500 条 / 60 MB）；`chrome.storage.session` 暂存一次性动作、后台预朗诵任务与原文朗读会话（便于 Service Worker / Offscreen 恢复）；`chrome.storage.local` 的 `vb_english_history` 保存英语学习历史（最近 600 个词 / 短语）。没有统计 SDK，不后台采集。
- **数据去向**：朗读文本只发给本机语音桥并转发至微软 Edge 朗读服务；翻译文本只发给所选翻译引擎；摘抄文本、备注、来源链接与（勾选时的）音频只发往 `api.notion.com`。不勾选附语音时不会上传音频。
- **语音桥**：只监听 `127.0.0.1`，校验 Host 为回环地址、Origin 仅允许 `chrome-extension://`，拒绝所有网页来源；限制请求体（32 KB）与参数格式；无文件读写或任意 URL 代理。同时合成上限 4 路、同一段文本并发合并为一次合成，单连接读取超时 20 秒。未设配对码，对本机其它程序不设防；如需只允许自己的扩展，可启动前设置环境变量 `SHENGYI_ALLOWED_EXTENSIONS=<扩展ID>`（多个用逗号分隔），未设置时保持「任意扩展可调用」的兼容行为。
- **内容安全**：网页文本、译文、Notion 返回内容都经 `textContent` 写入；链接仅使用已知的 Notion 返回 URL / 当前页面 URL；扩展页 CSP 仅允许本地脚本。

## 8. 目录结构

```text
shengyi/
├── extension/                      # ← 在 chrome://extensions 里加载这一层
│   ├── manifest.json               # Manifest V3，v1.2.6（sidePanel / storage / scripting / tabs / contextMenus / offscreen / alarms）
│   ├── background/
│   │   ├── service-worker.js       # 工具栏 / 右键菜单 / 消息总线 / alarms 唤醒 / 生命周期清理
│   │   ├── prefetch.js             # 后台分段预朗诵（批次、单段重试、waiting 自动恢复、保活）
│   │   └── page-session.js         # 原文朗读会话、Offscreen 调度、选段 / 逐句 / 设置窗口 / 标签页清理
│   ├── content/
│   │   ├── extractor.js            # 按需注入的正文提取（可见性 + 语义容器打分 + 噪音过滤）
│   │   ├── page-reader.js          # 原文标注层（Shadow DOM 朗读条 + 选段列表 + 点击段落起播 + 文本映射）
│   │   └── page-reader.css         # ::highlight 高亮样式（insertCSS 注入）
│   ├── offscreen/                  # 原文朗读后台音频播放器（Audio + 缓存 + 预取后 2 段）
│   ├── lib/
│   │   ├── text.js                 # 分句 / 按段与逐句分块 / 语言检测 / Markdown 解析
│   │   ├── voices.js               # 28 个精选音色与分组
│   │   ├── settings.js             # 设置模型：分语言音色 / 语速、粒度、预朗诵、AI、Notion、缓存
│   │   ├── providers.js            # 翻译引擎注册表与适配器（OpenAI 兼容 / 内置 / 在线）
│   │   ├── audio-cache.js          # IndexedDB 语音缓存：键、元数据、列表、按条删除、淘汰
│   │   ├── notion.js               # Notion API：摘抄库、词卡库、历史词查询、词卡保存
│   │   └── english.js              # 英语学习：历史记录、陌生度标注、AI 提示词与解析、词卡流程
│   ├── sidepanel/                  # 侧边栏主界面（也承载 ?settings=1 独立设置窗口与缓存 / 词卡对话框）
│   ├── options/                    # 扩展选项入口（跳转到独立设置窗口）
│   ├── welcome/                    # 首次安装指南页与示例文章
│   ├── styles/theme.css
│   └── icons/                      # 16 / 48 / 128 PNG
├── bridge/                         # Edge TTS 本地语音桥（标准库 + edge-tts/aiohttp：并发合并、并发上限、代理自愈）
│   ├── server.py                   # 语音桥唯一实现（源码版与单文件版共用）
│   ├── pyproject.toml              # uv 依赖声明（运行时 + dev 工具链）
│   └── shengyi-tts-bridge.spec     # PyInstaller 打包规则（收集 CA 证书、aiohttp 子模块）
├── scripts/                        # start-bridge / build-bridge / build-preview / package / build-site / publish-wiki / verify-bridge
├── tests/                          # run-tests.mjs（55 项）/ test_bridge.py（33 项）/ fixtures
├── .github/                        # CI 工作流、Issue / PR 模板、SECURITY
├── LICENSE                         # MIT 协议
├── CONTRIBUTING.md                 # 贡献指南（分支 / 提交规范 / PR 流程 / 测试写法）
├── CODE_OF_CONDUCT.md              # 行为准则
├── preview/                        # 本地视觉验收 Mock（模拟预朗诵 / AI / Notion，不随扩展发布）
├── docs/
│   ├── wiki/                       # 文档中心（12 篇：安装 / 用法 / 设置 / 翻译 / Notion / 英语 / 缓存 / 架构 / 开发 / 贡献）
│   ├── ARCHITECTURE.md             # 架构文档（运行上下文 / 消息协议 / 存储 / 重试状态机 / 英语词卡）
│   ├── ENGLISH_LEARNING.md         # 英语学习法与笔记法研究综述 + Notion 融合说明
│   ├── DEPLOY.md                   # 主页部署手册（ESA 部署 / 证书 / DNS / 本地代理排查）
│   ├── diagrams/                   # draw.io 源文件 + 三张导出 PNG + 生成脚本
│   └── *.png                       # README 精选截图
└── shots/                          # 完整验收截图（不入 git）
```

代码结构说明：外部服务（Edge TTS、Notion、翻译模型、持久缓存）各自独立成模块；侧边栏只负责状态机与界面渲染，通过 `registerProvider` / 事件委托 / `<dialog>` 原生能力扩展；所有网络与存储调用都支持 `AbortSignal` 取消、失败兜底与明确的中文错误信息。

## 9. 本地开发与测试

本扩展不需要构建，改完文件后在 `chrome://extensions` 点刷新即可。

```bash
npm run test:all          # 全部测试：55 项逻辑 + 2 项品牌 + 33 项语音桥
npm run test:recovery     # 预朗诵重试与恢复的端到端验收（假语音桥驱动真实状态机）
npm run test:recovery:chrome  # 同上，但在真实 Chrome 里跑（需 CHROME_PATH 指向 Chrome）
npm run test              # 仅扩展逻辑与品牌测试
npm run test:bridge       # 仅语音桥测试

npm run preview           # 重新生成 preview/panel-preview.html 并启动 8090 静态服务
npm run package           # 打包 dist/shengyi-extension-<版本>.zip 与 shengyi-complete-<版本>.zip
bash scripts/publish-wiki.sh --push   # 把 docs/wiki/ 同步到 GitHub Wiki（需先在浏览器建过首个页面）
npm run bridge            # 启动本地语音桥（优先单文件版，回落 Python 源码版）
npm run bridge:build      # 构建单文件语音桥（uv + PyInstaller → dist/shengyi-tts-bridge）
npm run bridge:verify     # 端到端验收语音桥（健康 / 音色 / 真实合成 / 并发合并）

# 也可以直接运行（无需 npm）
node tests/run-tests.mjs
python3 tests/test_bridge.py
python3 scripts/build-preview.py
bash scripts/package.sh
# 打开 http://127.0.0.1:8090/preview/panel-preview.html
# 混排示例：.../panel-preview.html?scenario=mixed
```

交付前实测：

- **真实扩展环境（Chrome for Testing 156，加载 `extension/`）**：
  - 原文朗读：点击扩展页触发后，Service Worker 创建 Offscreen 播放器；测试文章页出现 Shadow DOM 朗读条、`CSS.highlights` 注册成功并高亮第一段（`shengyi-current` 文本与首段一致）；等待真实 Edge TTS 合成后状态变为「正在朗读」，无控制台错误。
  - 逐句模式：点击「逐句」后队列从 8 段变为 13 句，`shengyi-current` 高亮精确到第一句「信息像潮水一样涌来。」；播放中点「下一句」序号变为 2；朗读条可收起为胶囊并展开。
  - 后台分段预朗诵：原文会话 `/prefetch` 返回 `running, 2/8 → 4/8 → 8/8`；侧边栏实际加载时自动进入「预朗诵中…」并最终变为「直接播放」，Hint 显示「已预存 8 段 · 晓晓 · 1.00×」；切换逐句后自动按 13 句重建任务。
  - 侧边栏 → 原文：点素材卡「原文朗读」后提示「已回到原网页朗读并标注」，页面朗读条以逐句模式开始播放，侧边栏自身播放停止。
  - 设置与选项页（真实扩展）：`options/options.html` 重定向到 `sidepanel.html?settings=1&tab=voice` 并显示独立设置面板；7 个分语言默认音色下拉（zh 12 / en 10 / ja 2 / ko 1 / fr 1 / de 1 / es 1 个音色）与 7 个分语言语速滑杆；将中文音色改为云希、语速 1.20× 保存后，原文朗读条以 `zh-CN-YunxiNeural` 与 `1.2×` 启动；点击朗读条「设置」成功打开独立设置弹窗窗口；保存后设置窗口自动关闭。
  - 选段起播（真实扩展）：朗读条「选段」列出 8 个段落并可点击跳转；直接点击原文最后一段文字后，朗读跳转到第 8 / 8 段并高亮「阅读从来不是比赛…」；拖选与链接不会误触发。
  - 预朗诵可用性（真实扩展）：把任务指向不可用端口后约 2 秒内进入 `waiting`（`retryRound=1`，错误「无法连接本地语音服务…」而非直接中断）；不改签名改用可用语音桥再次触发后立即恢复并完成 `2/2`；`waiting` 状态保留进度与已缓存内容，支持「立即重试」。
  - 英语词卡（预览 Mock，真实 AI / Notion 请求结构）：带入英文段落（289 字，非中文）→ AI 返回 2 个短语 + 3 个单词共 5 张卡（新词 5）；第二次分析基于历史变为「复习 5」；未配置词卡库时提示并自动打开「设置 → Notion」；新建「声译词卡」库后保存 5 张卡成功，请求属性含 15 个字段（词卡 / 类型 / 释义 / 音标 / 词性 / 例句 / AI 解析 / 级别 / 状态 / 来源 / 来源链接 / 首次遇到 / 最近出现 / 出现次数 / 复习检查），正文子块为 `quote, paragraph, bulleted_list_item, heading_3, to_do × 3`；历史更新为「学习中 5」。
  - 缓存管理回归：预览端到端生成 13 条语音与 13 条翻译缓存；语音缓存按音色筛选、搜索「耳朵」得到 2 条、勾选删除 1 条后列表与计数同步减为 12，并提示「已删除 1 条语音缓存」；翻译缓存切换到翻译页签后显示译文 / 原文 / 语言 / 引擎，删除 1 条后设置摘要同步更新；「清空本类全部」进入二次确认并在切页签时自动复位；关闭缓存弹窗后设置弹窗仍保持打开。
  - 既有回归：语音服务检查在线（Edge TTS 7.4.2）；真实播放中英文 Edge TTS、真实 MyMemory 翻译、Notion 模拟保存、设置 4 标签与摘抄弹窗均无控制台错误。
- **预览 Mock 端到端**：后台分段预朗诵写入真实 IndexedDB；逐句切换、句级高亮、播放/暂停、刷新后「直接播放」与离线直读均通过；`node tests/run-tests.mjs` 55 项、`python3 tests/test_bridge.py` 33 项通过；预朗诵恢复验收 `node scripts/verify-prefetch-recovery.mjs` 通过（桥离线不判死 / 桥恢复自动继续 / 坏片段复活重试）。
- **正文提取**：四个 fixture 与示例文章在真实 Chrome DOM 中全部符合预期。
- **语音桥**：真实 Edge TTS 单段耗时随网络波动（实测约 1–13 秒），后台预朗诵、预取与并发去重可显著降低等待。

## 10. 已知限制

- Edge TTS 使用微软 Edge 在线朗读服务（社区项目 `edge-tts`），需要联网且非带 SLA 的官方生产 API；商业使用请确认条款或换官方服务。
- 语音桥需要保持终端开启；首次使用与缓存未命中的段落仍依赖语音桥；断网直读仅适用于已缓存的音频。侧边栏播放会随侧边栏关闭而停止；**原文朗读由 Offscreen 后台播放，关闭侧边栏或切到别的标签页仍会继续**；后台预朗诵在 Service Worker 存活期间持续，浏览器退出后未完成任务下次打开不自动恢复（已写入缓存的段落会保留）。
- 浏览器自动播放策略可能拦截「刚打开侧边栏时的自动朗读」，此时点一次播放键即可。
- 「后台预朗诵」会自动合成整篇，并发请求会占用更多本机与微软服务连接；可在设置关闭「后台自动分段预朗诵」或随时点「停止预朗诵」。首次播放的第一段仍需等待一次合成（可在素材加载后稍等后台预存）；超长文（3 万字上限）后台合成时间取决于网络。
- 同语言段提取目前按中文 / 英文两类逐段判断；混合在同一段里的中英句不会被拆开（会按该段占多数的语言判定）。日、韩、法、德、西目前仅作为翻译目标语言与默认识别语速配置，不做同语言段筛选。
- Notion 集成未用真实工作区做过写入实测；集成必须被邀请连接目标数据库 / 父页面；一次摘抄最多附 8 段语音（约 1,700 字以内）；Free 工作区的上传大小限制以 Notion 当前策略为准。富文本格式（加粗、链接等）不会写入 Notion，统一保存为纯文本引用块。
- 原文朗读在 `chrome://`、扩展商店页、`file://`、PDF 等受限页面会回退到侧边栏；不支持跨域 iframe 内文字的直接标注；动态加载 / 虚拟列表页面中尚未渲染的段落无法高亮，提取时以当时可见内容为准。
- Chrome 内置翻译需要 Chrome 138+ 且语言包可下载；其他源语言（非中 / 英）建议用 AI 大模型或免费在线。MyMemory 额度、速度与可用性不受控制。
- AI 翻译质量取决于模型与提示词，数字、代码与专有名词请校对。
- 英语词卡需要先在「设置 → 翻译模型」配置可用的 OpenAI 兼容接口；英语分析不保证 AI 每次返回的短语 / 生词都最适合你，请按需勾选。Notion 词卡库由扩展按约定属性创建；如果你改属性名，保存可能失败。真实 Notion 工作区写入未做自动化实测，请先用 1–2 张卡验证。本地学习历史仅保存在当前浏览器，换设备依赖 Notion 词卡库历史合并（每次最多读取 200 条）。
- 后台预朗诵的自动重试**不会用完**：退避前 5 轮秒级、之后转入分钟级慢档并循环，只要任务没被手动停止就会一直重试，语音桥恢复后自动继续合成剩余段落；个别片段确实合成不出来时会被暂时挂起并在服务恢复后重试一次，仍失败才永久跳过（不会中断整篇）；浏览器关闭后未完成任务不会在下次打开时自动继续（已写入缓存的片段保留）。

## 11. 开源与贡献

本项目按 **[MIT 协议](LICENSE)** 开源（© 2026 声译 / 拿客声译 contributors）：可自由使用、修改、再分发与商用，只需保留版权与许可声明。

### 11.1 参与方式

| 途径 | 入口 |
| --- | --- |
| 提问与讨论 | [Discussions](https://github.com/coder-knock/shengyi/discussions) |
| 报告 Bug / 提需求 | [Issues](https://github.com/coder-knock/shengyi/issues)（有 Bug / 功能两个模板） |
| 提交代码 | [CONTRIBUTING.md](CONTRIBUTING.md)（分支命名、提交规范、PR 流程、测试写法） |
| 行为准则 | [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) |
| 安全问题 | [.github/SECURITY.md](.github/SECURITY.md)（**请勿公开 Issue 报告**，用仓库的私密漏洞报告入口） |

### 11.2 开发约定

- **不污染网页 DOM**：标注层使用 Shadow DOM + CSS Custom Highlight API，不往正文插节点。
- **纯逻辑放 `lib/`**：`lib/` 下的模块不依赖 `chrome.*`，可单独单测。
- **网络请求可取消**：统一 `AbortSignal.timeout()` / `AbortController`。
- **新增功能必须带单测**：修 bug 请先写一个能复现的失败测试。
- **不引入硬编码密钥**：API Key、Notion Token 一律由用户在设置里填。

### 11.3 隐私红线（PR 硬性约束）

- ❌ 不新增统计 / 埋点 / 后台上报 SDK
- ❌ 不把用户选中的网页内容、阅读历史、密钥发往第三方（除用户主动配置的翻译模型与 Notion）
- ❌ 不在仓库里出现真实密钥、Token 或用户数据
- ❌ 语音桥只监听回环地址，且校验 `Host` 与 `Origin`

CI 会在每次 PR 上自动跑单元测试、语法检查、凭据扫描与打包校验。

---

### 4.7 语音桥的并发与性能

| 优化点 | 做法 | 效果 |
| --- | --- | --- |
| 共享事件循环 | 单一后台 asyncio 循环 + 按代理分组的共享 `aiohttp` 连接器 | DNS 解析从「每段一次」降为「每进程一次」；不再每次请求新建 loop 与连接器 |
| 音色列表合并 | 并发 `/voices` 只发一次网络请求，其余共享结果 | 6 个并发请求：22391 ms → **4141 ms**（约 5.4×），网络调用减少 6 倍 |
| 失败重试 | 领头的抓取失败时，等待者依次接手重试（最多两轮） | 一次网络抖动不会让所有并发请求一起退化到兜底列表 |
| 有界线程池 | HTTP 处理线程固定 16 个，超出排队 | HTTP/1.1 keep-alive 下线程不再无限增长 |
| 关闭 Nagle | `disable_nagle_algorithm = True` | 小响应（`/health`）少等一个 RTT |
| 合并时序 | 先 `event.set()` 再移出登记表 | 唤醒与移出之间到达的请求能复用结果，不会重复合成 |

实测：`/health` p50 **0.444 ms → 0.381 ms**，缓存命中 p50 **0.268 ms → 0.246 ms**。
（端到端合成耗时仍由微软服务端主导，占总耗时 99.9%。）

## 12. 参考

- 正文提取的可见性判断与「点击工具栏图标优先读选区」交互，参考了用户提供的 `读译侧栏-Chrome插件-v0.3-修复版`：`innerText` + `getClientRects` + 计算样式判断可见性、语义容器优先、`innerText` 兜底。原项目未包含在本仓库，仅借鉴思路并重写实现。
- 项目内文档：[文档中心](docs/wiki/Home.md)（线上 <https://shengyi.coderknock.com/docs/>）· [架构文档](docs/ARCHITECTURE.md)（图中所有架构图均由 draw.io 绘制，源文件 `docs/diagrams/shengyi-architecture.drawio`）· [主页部署手册](docs/DEPLOY.md)· [英语学习方法与 Notion 词卡](docs/ENGLISH_LEARNING.md)。
- 浏览器能力：[Chrome Side Panel API](https://developer.chrome.com/docs/extensions/reference/api/sidePanel) · [Chrome Offscreen API](https://developer.chrome.com/docs/extensions/reference/api/offscreen) · [Chrome Alarms API](https://developer.chrome.com/docs/extensions/reference/api/alarms) · [CSS Custom Highlight API](https://developer.mozilla.org/docs/Web/API/CSS_Custom_Highlight_API) · [Chrome Translator API](https://developer.chrome.com/docs/ai/translator-api)。
- 服务与学习法来源：[edge-tts](https://github.com/rany2/edge-tts) · [Notion API](https://developers.notion.com/reference/intro) · [Edgepedia: Spacing effect](https://www.edgepedia.org/spacing-effect) · [Lexpad: Sentence mining](https://lexpad.app/guides/sentence-mining) · [Zettelkasten 入门](https://zettelkasten.de/introduction/) · [Notion Cornell Notes 模板](https://www.notion.com/da/templates/cornell-notes-2026)；完整列表见 `docs/ENGLISH_LEARNING.md`。

---

声译 v1.2.6 · 本地优先的网页朗读与翻译扩展。让每一段文字，都有声音。

开源许可：[MIT](LICENSE) © 2026 声译 / 拿客声译 contributors
