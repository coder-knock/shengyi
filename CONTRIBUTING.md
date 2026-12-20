# Contributing to 声译（拿客声译）

感谢你愿意为声译出一份力。这个项目是一个**本地优先**的 Chrome 扩展：朗读在原文里发生，语音合成跑在本机桥服务里，你的密钥和阅读记录只留在你自己的浏览器里。

无论你是想修一个 bug、加一个音色、加一个翻译引擎，还是想把这套方法用在自己的阅读场景里，都欢迎提交 PR。

- 许可证：[MIT](LICENSE)
- 行为准则：[Code of Conduct](CODE_OF_CONDUCT.md)
- 安全问题：[Security Policy](.github/SECURITY.md)
- 更完整的说明见项目 [Wiki](https://github.com/coder-knock/shengyi/wiki)

---

## 1. 快速开始

```bash
git clone https://github.com/coder-knock/shengyi.git
cd shengyi

# 逻辑与品牌测试（不需要任何依赖）
npm test

# 语音桥测试（需要 Python 3.9+）
python3 -m pip install -r bridge/requirements.txt
npm run test:bridge

# 全部测试
npm run test:all

# 本地预览（Mock 数据，不启动扩展）
npm run preview
# 打开 http://127.0.0.1:8090/preview/panel-preview.html
```

扩展本身**不需要构建步骤**：`extension/` 目录就是可以直接加载的产物。改完代码在 `chrome://extensions` 点一次「重新加载」即可看到效果。

---

## 2. 代码结构速览

| 目录 | 职责 |
| --- | --- |
| `extension/background/` | Service Worker：消息总线、后台预朗诵、原文朗读会话 |
| `extension/content/` | 按需注入的正文提取 + 原文标注层（Shadow DOM） |
| `extension/offscreen/` | 后台音频播放器（脱离侧边栏，播放不中断） |
| `extension/lib/` | 纯逻辑模块：分句、设置、翻译引擎、语音缓存、Notion、英语学习 |
| `extension/sidepanel/` | 侧边栏主界面（也承载独立设置窗口） |
| `bridge/` | Edge TTS 本地语音桥（Python 标准库 + edge-tts） |
| `tests/` | 单元测试与固定素材 |
| `docs/` | 架构文档、英语学习研究、draw.io 图 |

设计上有几条约定，改动时请遵守：

1. **不污染网页 DOM**：标注层用 Shadow DOM + CSS Custom Highlight API，绝不往正文里插节点。
2. **纯逻辑放 `lib/`**：`lib/` 里的模块不依赖 `chrome.*`，可以单独单测。
3. **所有网络请求可取消**：统一用 `AbortSignal.timeout()` 或 `AbortController`。
4. **中文错误提示**：面向用户的报错要说清「发生了什么 + 怎么办」。
5. **不引入硬编码密钥**：API Key、Notion Token 一律由用户在设置里填，存在 `chrome.storage.local`。

---

## 3. 提交规范

分支命名：

| 类型 | 示例 |
| --- | --- |
| 功能 | `feat/sentence-mode` |
| 修复 | `fix/prefetch-race` |
| 文档 | `docs/architecture` |
| 重构 | `refactor/split-sidepanel` |
| 杂项 | `chore/bump-deps` |

提交信息（Conventional Commits）：

```
<type>(<scope>): <简短描述>

<可选正文：为什么改、怎么改的、影响什么>

<可选脚注：Closes #123>
```

例子：

```
fix(prefetch): 单个片段失败不再中断整篇预朗诵

只要同一批里有片段合成成功，就说明语音服务本身可用。
此时反复失败的片段单独跳过并记录原因，其余继续合成。

Closes #88
```

---

## 4. Pull Request 流程

1. **先开 Issue**（可选但推荐）：大的改动先讨论方向，避免白做。
2. **从 main 切分支**：`git checkout -b feat/your-feature`
3. **写代码 + 写测试**：新增功能必须带单测；修 bug 请先写一个能复现的失败测试。
4. **跑通全部测试**：`npm run test:all`
5. **同步文档**：改了行为就改 `README.md` / `docs/ARCHITECTURE.md`；改了设置项记得更新设置页。
6. **提交 PR**：填好模板里的「改了什么 / 怎么验证 / 截图」。
7. **等待评审**：维护者可能提修改意见，2～3 个工作日内回复；`main` 的 PR 请在 CI 通过后再合。

### PR 硬性要求

- [ ] `npm run test:all` 全部通过
- [ ] 新增/修改的逻辑有对应单测
- [ ] 没有把任何密钥、Token、本地绝对路径提交进代码
- [ ] 用户可见的行为变化已同步到 README 或架构文档
- [ ] 界面改动附了截图（改动了 `sidepanel/` 或 `content/` 时）

---

## 5. 测试怎么写

测试用 Node 内置的 `node:test` + `node:assert`，不需要额外依赖：

```js
import assert from 'node:assert/strict';
import { splitSentences } from '../extension/lib/text.js';

await test('splitSentences：不拆小数与缩写', () => {
  assert.deepEqual(splitSentences('Pi is 3.14. Done.'), ['Pi is 3.14.', 'Done.']);
});
```

规则：

- 每个 `await test('描述', () => {...})` 只测一件事，描述用中文写清行为。
- 语音桥测试用 `unittest`（`tests/test_bridge.py`）。
- 涉及界面的改动，走 `npm run preview` 的 Mock 页做视觉验收。

---

## 6. 怎么提 Issue

选对应模板，标题写成「[模块] 一句话描述问题」。

- **Bug**：请附上 Chrome 版本、操作系统、复现步骤、报错截图，以及是否与语音桥有关（`curl http://127.0.0.1:8765/health` 的输出）。
- **功能**：说清使用场景，比「加个按钮」更有帮助。
- **翻译引擎 / 音色 / Notion 接入**：先看 Wiki 的对应页面，避免重复。

---

## 7. 隐私红线

这个项目承诺「本地优先」，任何 PR 都不得破坏它：

- ❌ 不新增任何统计 / 埋点 / 后台采集 SDK
- ❌ 不把用户选中的网页内容、阅读历史、密钥发往第三方（除用户主动配置的翻译模型与 Notion）
- ❌ 不在仓库里出现真实密钥、Token 或用户数据
- ❌ 语音桥只监听回环地址，且校验 Host 与 Origin

如果你要加一个会联网的功能，请在 PR 描述里写明：发往哪里、发什么、能不能关掉。

---

## 8. 认领任务

Issue 标签 `good first issue` / `help wanted` 的都可以直接开工。在 Issue 下留言「我来处理」即可认领，避免多人重复。

---

## 9. 联系

- 讨论与提问：[Discussions](https://github.com/coder-knock/shengyi/discussions)
- 主页：<https://shengyi.coderknock.com>

再次感谢你的贡献。
