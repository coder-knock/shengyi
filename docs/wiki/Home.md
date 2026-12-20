# 声译（拿客声译）Wiki

> **让每一段文字，都有声音。**

声译（扩展内品牌名：**拿客声译 / KNOCK · READ & TRANSLATE**）是一个 Chrome 扩展（Manifest V3）。点击工具栏图标，**不打开侧边栏**，直接在原网页中朗读并高亮当前段落 / 当前句。

| 入口 | 地址 |
| --- | --- |
| 主页 | <https://shengyi.coderknock.com> |
| 源码仓库 | <https://github.com/coder-knock/shengyi> |
| Issues | <https://github.com/coder-knock/shengyi/issues> |
| Discussions | <https://github.com/coder-knock/shengyi/discussions> |
| 文档中心 | [docs/wiki/](https://github.com/coder-knock/shengyi/tree/main/docs/wiki) |
| GitHub Wiki | <https://github.com/coder-knock/shengyi/wiki> |
| 许可证 | [MIT](https://github.com/coder-knock/shengyi/blob/main/LICENSE) |

## 隐私承诺

- 无统计 SDK、无后台上报、无遥测
- 语音合成在本机完成（Edge TTS 走本地桥服务）
- API Key、Notion Token、阅读历史只存在你自己的浏览器里
- 不把网页内容发往第三方（除你主动配置的翻译模型与 Notion）

## 文档目录

> 这些页面同时存在于**本仓库的 `docs/wiki/`** 与 **GitHub Wiki**。
> 仓库内版本可用 GitHub 原生 Markdown 渲染、支持站内搜索与版本历史；
> Wiki 版本链接更短，适合直接分享。

### 开始使用

- **[安装与语音桥](安装与语音桥.md)** — 三步跑起来，语音桥怎么工作
- **[基本用法](基本用法.md)** — 朗读、逐句、翻译、摘抄、词卡的实际操作
- **[设置说明](设置说明.md)** — 每个设置项的含义与推荐配置
- **[常见问题](常见问题.md)** — 装不上、没声音、预存中断等问题的排查

### 进阶

- **[翻译引擎](翻译引擎.md)** — 内置翻译 / 免费在线 / OpenAI 兼容大模型
- **[Notion 集成](Notion集成.md)** — 摘抄库与词卡库的搭建
- **[英语学习工作流](英语学习工作流.md)** — 句子挖掘、生词识别、间隔复习
- **[缓存管理](缓存管理.md)** — 预朗诵、语音缓存、清理策略

### 开发

- **[架构总览](架构总览.md)** — 模块划分与运行时上下文
- **[开发指南](开发指南.md)** — 目录结构、测试、构建、打包
- **[贡献指南](贡献指南.md)** — 分支、提交、PR、隐私红线

## 三分钟速览

```bash
git clone https://github.com/coder-knock/shengyi.git
cd shengyi
python3 -m pip install -r bridge/requirements.txt   # 只需一次
./scripts/start-bridge.sh                            # 启动语音桥（保持窗口开启）
```

然后在 `chrome://extensions` 打开「开发者模式」→「加载已解压的扩展程序」→ 选择项目里的 `extension/` 目录。

打开任意一篇英文文章，点工具栏上的声译图标——朗读条会出现在页面顶部，当前段落高亮，开始朗读。

## 特性一览

| 能力 | 说明 |
| --- | --- |
| 原文朗读 | 在网页里朗读并高亮当前段落 / 当前句，不遮挡正文 |
| 从视口起播 | 默认从你**正在看的那一段**开始，滚动到哪儿就从哪儿听 |
| 段落播放图标 | 每段前有一个半透明播放键，点击从该段起播 |
| 逐句模式 | 按句朗读，逐句高亮 |
| 后台预朗诵 | 分段后台合成整篇，播完即缓存，之后点开就出声 |
| 音色与语速 | Edge TTS 28 个精选音色，7 种语言各自默认音色与语速 |
| 一键翻译 | 内置翻译 / 免费在线翻译 / 任意 OpenAI 兼容大模型 |
| Notion 摘抄 | 好词好句存进 Notion，可附语音 |
| 英语词卡 | AI 分析短语、结合历史识别生词、生成间隔复习词卡 |
| 缓存管理 | 逐条查看与删除语音缓存，自行决定清哪些 |

---

本页内容如有出入，以 [仓库 README](https://github.com/coder-knock/shengyi/blob/main/README.md) 与 `docs/ARCHITECTURE.md` 为准。
