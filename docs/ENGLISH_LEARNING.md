# 英语学习方法、笔记方法与声译的 Notion 融合

> 本文把公开研究 / 教学资料里证据较扎实的英语学习法、笔记法，映射到声译 v1.2.0 的「英语词卡」功能（AI 短语分析、基于历史记录的生词识别、Notion 词卡库）。结论按证据强弱区分，不把社群经验当成定论。

## 1. 英语学习法：哪些值得放进产品

| 方法 | 关键做法 | 证据强度（简述） | 在声译中的落点 |
| --- | --- | --- | --- |
| 间隔重复（Spaced repetition） | 把复习分散到数天 / 数周，而不是集中突击；间隔约为目标保持期的 10–20% | 最扎实之一：多项元分析发现分散练习优于集中练习，二语词汇的延迟后测效应尤其明显（Cepeda et al., 2006；Kim & Webb, 2022；Dunlosky et al., 2013 将其与练习测验评为仅有的两项「高效用」方法） | 词卡属性「首次遇到 / 最近出现 / 出现次数 / 复习检查」，正文附 3 个间隔复习待办（今天 / 1–3 天后 / 7 天后）；`seenCount` 与 `cardCount` 记录历史 |
| 主动回忆 / 提取练习（Retrieval practice） | 合上答案，尝试从记忆里说出词义、搭配或造句；带反馈的提取效果更好 | 强：测试效应元分析稳定正向；Karpicke & Roediger (2008) 显示反复测试组一周后回忆约 80%，只测一次组约 33% | 词卡以「词卡 → 释义 / 例句 → 自测」呈现；Notion 待办用「遮住释义复述」「只看正面说搭配」「写进 3 个新句子」 |
| 可理解输入（i+1，95–98% 覆盖率） | 选材以「大部分都认识、只有少量生词」为准；泛读材料约 98% 已知词，听力 / 跟读约 95% | 中等偏上：覆盖率研究显示 95–98% 是理解与猜词的转折区（Hu & Nation, 2000；Liu & Nation, 1985）；但「纯输入足够」被二语习得研究否定，输入只是门槛 | AI 提示词要求「优先选择历史中未出现且略高于当前水平（CEFR 可选 A2–C1）的词」，避免推荐过难词或已掌握词 |
| 泛读（Extensive reading） | 大量、自选、不查词典地读略低于当前水平的材料，以速度和理解为主 | 中等：对阅读速度 / 理解效应较稳，对词汇量的效应小（Nakanishi, 2015 词汇 d≈0.18），需要长期积累 | 原文朗读帮助降低阅读阻力（边听边读、跟读），整篇可先「后台预朗诵」；不替代显性词卡学习 |
| 句子挖矿（Sentence mining）与语块（Lexical chunks） | 从真实语境里挑「只有 1 个新东西」的句子 / 搭配；卡片正面放完整语块，背面给在这个语境里的意思 | 社群实践 + 小型实验；研究不支持「句子卡一定优于词卡」，但句子 / 语块能同时学到搭配、介词、语域与用法 | AI 默认先抽 `phrases`（短语 / 搭配，4–10 个）再抽 `words`（3–10 个）；词卡含例句、搭配提示与「入选理由」；Notion 来源链接保留原句出处 |
| 影子跟读（Shadowing） | 听一段略快于自己、95% 听懂的短音频，边听边同步说；单段 4–5 次后换材料，录音回听 | 对发音可理解度、流利度 / 韵律有正向证据，但样本小、方法学限制多，对音段发音结论不一致 | 侧边栏与原文朗读支持 0.5×–2.0× 变速、任意段起播 / 选段；配合「英语词卡」里的例句听读；影子跟读本身仍需用户跟读并录音 |

### 1.1 一套可以落地的每日节奏（来自研究综述的常见建议）

- **早晨 / 通勤**：先清到期复习（5–15 分钟），用词卡 / Notion 词卡库自测，不先堆新卡。
- **午间泛读**：选 95–99% 认识的材料读 15 分钟，不查词典；用声译原文朗读把速度带起来，遇到「只卡在一个词 / 短语」的句子再用英语词卡分析。
- **晚上挖矿 + 产出**：AI 分析 1 段 → 只保留 3–8 张词卡；保存到 Notion 后按待办清单做 1 轮口头复述 / 造句。
- **每周**：回看 Notion 词卡库里「状态 = 新词 / 学习中」的词，闭卷自测一次；状态改为「已掌握」的可以降低复习频率。
- **比例提示**：新卡数量以「复习队列能清空」为上限；宁少勿多。研究里间隔与提取练习的收益依赖复习真的发生。

## 2. 笔记方法：从「抄下来」到「能想出来」

| 方法 | 核心步骤 | 在声译 / Notion 中的映射 |
| --- | --- | --- |
| 康奈尔笔记法（Cornell Notes） | Record 记录 → Reduce 提炼线索 / 问题 → Recite 遮住笔记用自己的话复述 → Reflect 反思 → Review 定期复习 | 词卡属性把「词 / 释义 / 例句 / AI 解析」拆开；正文的「间隔复习」待办就是 Cue / Recite / Review 的数字化：遮住释义、看正面说搭配、写进新句子 |
| 卡片盒笔记法（Zettelkasten） | 原子化：一张卡只表达一个想法；用自己的话写；双向链接让知识形成网络 | 每个词 / 短语单独一页词卡（一卡一义）；「类型」「来源」「级别」便于筛；可在 Notion 数据库里用 Relation 关联到摘抄页、主题页，形成「词 ↔ 原句 ↔ 主题」网络 |
| 渐进式总结（Progressive summarization） | 捕获 → 粗体 / 高亮 → 用自己的话写执行摘要；只在需要时加工 | 摘抄库保存原文与语音；英语词卡只保留 AI 筛出的短语 / 生词，用户在 Notion 里把 `AI 解析` 改成自己的话，逐步沉淀 |
| SQ3R / 问题导向阅读 | Survey → Question → Read → Recite → Review；带着问题读 | 「目标水平」+ AI 生成的 `reason`（入选理由）促使带着问题读；复习时看词卡正面回想例句语境 |
| PARA / 第二大脑 | Projects / Areas / Resources / Archive 组织资料；Capture → Organize → Distill → Express | Notion 设置里把「声译摘抄」与「声译词卡」按项目 / 主题放入 PARA；词卡是 Express 的最小积木（可写成句子卡片、口语稿） |

> 参考：Zettelkasten 原子化与「Collector's Fallacy」讨论（zettelkasten.de）；Notion 的 Cornell Notes / Knowledge OS 模板说明（SQ3R + Cornell + 卡片盒的组合）；Cornell 方法回顾（Notion 博客）。

## 3. 声译的 AI 分析与历史记录设计

### 3.1 一次分析的流程

1. 用户打开「英语词卡」，声译优先带入英文选区 / 当前英文段落 / 素材里的英文段落（最多 4000 字）。
2. 声译读取本地 `vb_english_history`，如已配置 Notion 词卡库则拉取现有词卡标题并入历史（最多 200 条）。
3. 点击「AI 分析短语与生词」：把 CEFR 目标水平、已掌握 / 学习中 / 最近遇见词表与英文段落送入 OpenAI 兼容接口，要求只输出 JSON：`phrases[]`（4–10 个）与 `words[]`（3–10 个），每项含释义、例句、搭配 / 记忆点与入选理由。
4. 解析结果后按历史标注陌生度：
   - `新词`：历史从未出现；
   - `复习`：历史出现过（或曾做过词卡 / 来自 Notion 词卡库），但未标记已掌握；
   - `已掌握`：历史 `status = known`，默认不勾选保存。
5. 用户勾选想保留的卡片 → 保存到 Notion「声译词卡」数据库；同时更新历史（`seenCount`、`cardCount`、`status = learning`）。

### 3.2 「声译词卡」Notion 数据库结构

| 属性 | 类型 | 用途 |
| --- | --- | --- |
| 词卡 | title | 单词 / 短语 |
| 类型 | select | 短语 / 单词 |
| 释义 / 音标 / 词性 / 例句 / AI 解析 | rich_text | 词卡正面 / 背面；可直接改成你自己的话 |
| 级别 | select | A1–C2（AI 估计，便于按水平筛选） |
| 状态 | select | 新词 / 学习中 / 已掌握（Notion 视图按此做复习队列） |
| 来源 / 来源链接 | rich_text / url | 原句出处，方便回看语境 |
| 首次遇到 / 最近出现 / 出现次数 / 复习检查 | date / number / checkbox | 支撑基于历史记录的筛选与间隔复习 |

每张词卡页面正文还包含：例句 quote、AI 解析 paragraph、来源链接 bulleted_list_item、以及 3 个未勾选的间隔复习待办（今天 / 1–3 天后 / 7 天后）。

### 3.3 实践建议

- **每日新卡上限 5–12 张**：词卡的价值在复习，不在数量；AI 每次返回 3–10 个单词 + 4–10 个短语，勾选最值得的几张即可。
- **优先「短语」**：`make a decision` 这类语块比孤立单词更容易直接用于口语写作。
- **把 AI 解析改写成自己的话**：符合卡片盒「用自己的话写」与渐进式总结；下次复习更有效。
- **在 Notion 里建立视图**：`状态 = 新词`（Inbox）、`状态 = 学习中 + 最近出现 > 7 天前`（复习队列）、`级别 = B2`（按难度筛选）、`类型 = 短语`（搭配库）。
- **导入 Notion 历史**：配置词卡数据库后，声译打开对话框会自动读取已有词卡标题作为历史，换设备也能继续识别熟悉词（当前合并上限约 200 条）。

## 4. 参考来源

- Spaced repetition / spacing effect：Edgepedia 综述（https://www.edgepedia.org/spacing-effect）；Kim & Webb (2022) 二语学习间隔效应元分析（经上述综述与 Memormore 汇总引用，https://memormore.app/blogs/spaced-repetition-research）。
- 句子挖矿与语境词卡：Lexpad 指南（https://lexpad.app/guides/sentence-mining）；Radicard 研究回顾（https://radicard.iranimij.net/blog/sentence-mining-vocabulary）。
- 95–98% 可理解输入：Gianfranco Conti 综述（https://gianfrancoconti.com/2025/02/）；J-Compass 输入阈值（https://j-compass.com/zh-TW/docs/japanese-learning/study-methodology/comprehensible-input/comprehension-threshold）。
- Shadowing 系统综述（Whitworth, 2024，牛津）：https://ora.ox.ac.uk/objects/uuid:3104cae1-3a6b-400a-b173-de44384238d2。
- Cornell Notes 模板与步骤：Notion Student Cornell Notes System（https://www.notion.com/ar/templates/student-cornell-notes-system）；Notion 博客（https://sthkae0225@notion.com/ja/blog/cornell-notes）；Notion Cornell Notes System 2026（https://www.notion.com/da/templates/cornell-notes-2026）。
- Zettelkasten：Introduction（https://zettelkasten.de/introduction/）；Getting Started（https://zettelkasten.de/overview/）；Atomic Note-Taking Guide（https://zettelkasten.de/atomicity/guide/）；与第二大脑结合（https://zettelkasten.de/posts/building-a-second-brain-and-zettelkasten/）。
- Notion 知识管理模板：阅读笔记与知识系统 Knowledge OS（https://www.notion.com/da/templates/knowledge-os-127）。
- 通用笔记法比较：Jeff Su / Clair Mind wiki（https://www.clairmind.ai/wiki/note-taking-methods）；Lynote 10 种方法（https://lynote.ai/zh/blog/note-taking-methods）。

> 说明：以上为 2026-12 联网检索到的公开资料摘要；研究结论以群体平均与特定材料 / 测试条件为前提，个体差异较大。声译的 AI 提示词与词卡结构参考这些原则，但不承诺具体学习效果。
