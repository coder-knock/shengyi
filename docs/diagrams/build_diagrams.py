#!/usr/bin/env python3
"""生成声译 v1.2.0 的 draw.io 架构图源文件（docs/diagrams/shengyi-architecture.drawio）。

修改架构后：python3 docs/diagrams/build_diagrams.py
再导出 PNG（macOS 已安装 draw.io 时）：
  /Applications/draw.io.app/Contents/MacOS/draw.io -x -f png -p 0 -s 2 -o docs/diagrams/01-overview.png docs/diagrams/shengyi-architecture.drawio
"""
from pathlib import Path
from xml.sax.saxutils import escape

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "shengyi-architecture.drawio"

BG = "#F5F8FB"
NAVY = "#0E2A42"
NAVY_2 = "#123753"
CYAN = "#00A9D6"
CYAN_LIGHT = "#E6F7FC"
INK = "#102A3C"
MUTED = "#5C7385"
LINE = "#9DB7C9"


def rich(text: str) -> str:
    return escape(str(text)).replace("\n", "&lt;br&gt;")


class Page:
    def __init__(self, pid: str, name: str, width=1500, height=1000):
        self.pid = pid
        self.name = name
        self.width = width
        self.height = height
        self.cells = []
        self.n = 0

    def next_id(self, prefix="c"):
        self.n += 1
        return f"{prefix}{self.n}"

    def add(self, value, style, x=None, y=None, w=None, h=None, cid=None):
        cid = cid or self.next_id()
        if x is None:
            self.cells.append(f'        <mxCell id="{cid}" value="{rich(value)}" style="{style}" vertex="1" parent="1" />')
            return cid
        self.cells.append(
            f'        <mxCell id="{cid}" value="{rich(value)}" style="{style}" vertex="1" parent="1">\n'
            f'          <mxGeometry x="{x}" y="{y}" width="{w}" height="{h}" as="geometry" />\n'
            f'        </mxCell>'
        )
        return cid

    def title(self, text, subtitle=""):
        self.add(text, f"text;html=1;strokeColor=none;fillColor=none;align=left;verticalAlign=middle;whiteSpace=wrap;fontSize=26;fontStyle=1;fontColor={INK};fontFamily=Helvetica;", 40, 22, 1350, 40)
        if subtitle:
            self.add(subtitle, f"text;html=1;strokeColor=none;fillColor=none;align=left;verticalAlign=middle;whiteSpace=wrap;fontSize=13;fontColor={MUTED};fontFamily=Helvetica;", 42, 62, 1400, 26)

    def box(self, cid, x, y, w, h, title, lines=None, kind="navy", align="left", font_size=13, title_size=None, extra=""):
        lines = lines or []
        font_size = min(font_size, 11.5)
        title_size = title_size or font_size + 1
        if kind == "navy":
            fill, stroke, color = NAVY, CYAN, "#F2FBFF"
        elif kind == "navy2":
            fill, stroke, color = NAVY_2, "#7FD9F0", "#EAF7FD"
        elif kind == "cyan":
            fill, stroke, color = CYAN_LIGHT, CYAN, INK
        elif kind == "light":
            fill, stroke, color = "#FFFFFF", LINE, INK
        elif kind == "soft":
            fill, stroke, color = "#EEF4F8", LINE, INK
        elif kind == "storage":
            fill, stroke, color = "#EEF2FF", "#7C8CF8", "#1E2A5A"
        elif kind == "external":
            fill, stroke, color = "#FFF3E6", "#E6A23C", "#5A3A12"
        elif kind == "green":
            fill, stroke, color = "#EAF7EF", "#38A169", "#1E4D34"
        elif kind == "gold":
            fill, stroke, color = "#FFF9DB", "#D4A017", "#5A4500"
        else:
            fill, stroke, color = "#FFFFFF", LINE, INK

        body = f"<b>{title}</b>"
        if lines:
            body += "<br>" + "<br>".join(lines)
        style = (
            f"rounded=1;whiteSpace=wrap;html=1;arcSize=12;fillColor={fill};strokeColor={stroke};strokeWidth=1.5;"
            f"fontColor={color};fontFamily=Helvetica;fontSize={font_size};align={align};verticalAlign=middle;"
            f"spacingLeft=12;spacingRight=10;spacingTop=6;spacingBottom=6;{extra}"
        )
        # title and lines share font size; allow title emphasis via HTML
        return self.add(body, style, x, y, w, h, cid)

    def panel(self, cid, x, y, w, h, title, kind="soft"):
        if kind == "soft":
            fill, stroke, color = "#F9FCFE", "#B8CCDA", "#33556B"
        elif kind == "warm":
            fill, stroke, color = "#FFFCF6", "#EBD3AE", "#7A5A2B"
        elif kind == "cool":
            fill, stroke, color = "#F6FAFF", "#C4D4F2", "#34518A"
        else:
            fill, stroke, color = "#FFFFFF", LINE, INK
        style = (
            f"rounded=1;whiteSpace=wrap;html=1;arcSize=5;dashed=1;dashPattern=6 4;fillColor={fill};strokeColor={stroke};"
            f"fontColor={color};fontFamily=Helvetica;fontSize=13;fontStyle=1;align=left;verticalAlign=top;"
            f"spacingLeft=14;spacingTop=8;"
        )
        return self.add(title, style, x, y, w, h, cid)

    def text(self, cid, x, y, w, h, value, size=12, color=INK, bold=False, align="left", extra=""):
        style = (
            f"text;html=1;strokeColor=none;fillColor=none;whiteSpace=wrap;align={align};verticalAlign=middle;"
            f"fontFamily=Helvetica;fontSize={size};fontColor={color};fontStyle={1 if bold else 0};{extra}"
        )
        return self.add(value, style, x, y, w, h, cid)

    def pill(self, cid, x, y, w, h, label, kind="cyan"):
        if kind == "cyan":
            fill, stroke, color = "#DDF5FC", "#7CCBE0", "#0B5B70"
        elif kind == "green":
            fill, stroke, color = "#E5F5EC", "#7BC49A", "#1E5A3A"
        elif kind == "gold":
            fill, stroke, color = "#FFF4D6", "#E2BE62", "#6B4E05"
        else:
            fill, stroke, color = "#F1F5F8", "#B8CCDA", "#33556B"
        style = (
            f"rounded=1;whiteSpace=wrap;html=1;arcSize=50;fillColor={fill};strokeColor={stroke};"
            f"fontColor={color};fontFamily=Helvetica;fontSize=11;fontStyle=1;align=center;verticalAlign=middle;"
        )
        return self.add(label, style, x, y, w, h, cid)

    def edge(self, cid, src, tgt, label="", color=CYAN, width=1.8, dashed=False, bi=False, points=None,
             exit_xy=None, entry_xy=None, label_pos=None, extra=""):
        style = (
            f"edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=1;strokeColor={color};"
            f"strokeWidth={width};endArrow=block;endFill=1;endSize=7;fontSize=11;fontColor=#1F5166;fontFamily=Helvetica;"
            f"labelBackgroundColor={BG};"
        )
        if dashed:
            style += "dashed=1;dashPattern=4 3;"
        if bi:
            style += "startArrow=block;startFill=1;startSize=6;"
        if exit_xy:
            style += f"exitX={exit_xy[0]};exitY={exit_xy[1]};exitDx=0;exitDy=0;"
        if entry_xy:
            style += f"entryX={entry_xy[0]};entryY={entry_xy[1]};entryDx=0;entryDy=0;"
        style += extra
        if points:
            pts = "".join(f'<mxPoint x="{px}" y="{py}" />' for px, py in points)
            geo = f'<mxGeometry relative="1" as="geometry"><Array as="points">{pts}</Array></mxGeometry>'
        else:
            geo = '<mxGeometry relative="1" as="geometry" />'
        self.cells.append(
            f'        <mxCell id="{cid}" value="{rich(label)}" style="{style}" edge="1" parent="1" source="{src}" target="{tgt}">\n'
            f'          {geo}\n'
            f'        </mxCell>'
        )
        return cid

    def xml(self):
        return (
            f'  <diagram id="{self.pid}" name="{escape(self.name)}">\n'
            f'    <mxGraphModel dx="1400" dy="900" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" '
            f'fold="1" page="1" pageScale="1" pageWidth="{self.width}" pageHeight="{self.height}" background="{BG}" math="0" shadow="0">\n'
            f'      <root>\n'
            f'        <mxCell id="0" />\n'
            f'        <mxCell id="1" parent="0" />\n'
            + "\n".join(self.cells) + "\n"
            f'      </root>\n'
            f'    </mxGraphModel>\n'
            f'  </diagram>'
        )


def page_overview():
    p = Page("overview", "1. 总体架构与模块依赖", 1500, 1020)
    p.title("声译 v1.2.0 · 总体架构与模块依赖",
            "Chrome 扩展（Manifest V3）的六类运行上下文 + 本地语音桥 + 可选外部服务；箭头表示主要调用 / 消息方向")

    p.pill("p_entry", 40, 94, 150, 24, "用户入口")

    # 顶部用户入口（位置与下面的上下文对齐，减少连线交叉）
    e_panel = p.box("e_panel", 66, 128, 274, 58, "侧边栏 / 欢迎页", ["翻译 · 设置 · 摘抄 · 缓存管理 · 使用指南"], "cyan", font_size=12, align="center")
    e_toolbar = p.box("e_toolbar", 430, 128, 230, 58, "工具栏图标", ["默认：原文朗读（选区优先）"], "cyan", font_size=12, align="center")
    e_menu = p.box("e_menu", 680, 128, 260, 58, "右键菜单", ["原文标注 / 侧栏 / 翻译 / 摘抄"], "cyan", font_size=12, align="center")

    # Chrome 扩展容器
    p.panel("ext_container", 40, 210, 1110, 704, "", "soft")
    p.text("ext_label", 776, 218, 350, 22, "Chrome 扩展（extension/） · 本地脚本、无构建", size=11.5, color="#33556B", bold=True, extra="align=right;")

    sw = p.box("sw", 390, 252, 360, 148, "Service Worker  background/service-worker.js",
               ["· 工具栏 / 右键菜单路由 · 待处理动作", "· 消息路由：VB_PREFETCH_* / VB_PAGE_*", "· 标签页关闭 / 跳转清理 · 唤醒续跑", "· 子模块：prefetch.js · page-session.js"],
               "navy", font_size=12.5)

    side = p.box("sidepanel", 66, 468, 310, 152, "Sidepanel 侧边栏  sidepanel/",
                 ["· 状态机 · 朗读稿 / 逐句拆分 · 播放器", "· 一键翻译（Provider 可扩展）", "· Notion 摘抄 · 缓存管理对话框", "· 设置：音色 / 语速 / 预朗诵 / AI"],
                 "navy", font_size=12)
    off = p.box("offscreen", 400, 468, 310, 152, "Offscreen 播放器",
                ["· offscreen/offscreen.js · 持有 Audio", "· 内存 LRU → IndexedDB → 语音桥", "· 按需合成 + 预取后 2 段", "· VB_PAGE_EVENT 状态回传 SW"],
                "navy", font_size=12)
    content = p.box("content", 740, 468, 340, 152, "Content Scripts（按需注入）",
                    ["· extractor.js：可见性 + 语义容器打分提取", "· page-reader.js：文本映射 + 原文朗读条", "· page-reader.css：Custom Highlight 高亮", "· 不修改网页正文 DOM、不常驻"],
                    "cyan", font_size=11.5)

    libs = p.box("libs", 66, 660, 620, 112, "共享纯逻辑模块  extension/lib/（Sidepanel / Offscreen / SW 按需 import）",
                 ["text.js 分句 / 按段与逐句分块 / 语言检测　·　voices.js 28 个精选音色",
                  "settings.js 设置模型 + toEdgeRate　·　audio-cache.js 缓存 + 元数据",
                  "providers.js 翻译注册表（内置 / MyMemory / OpenAI）　·　notion.js Notion API"],
                 "soft", font_size=11.5)
    rules = p.box("rules", 704, 660, 416, 112, "通信与状态规则",
                  ["扩展页 / Offscreen ↔ SW：runtime 消息",
                   "SW ↔ 内容脚本：chrome.tabs.sendMessage",
                   "会话 / 任务：storage.session（SW 重启可恢复）",
                   "音频缓存：IndexedDB · 设置 / 译文：storage.local"],
                  "soft", font_size=11.5)

    p.text("legend1", 66, 790, 1060, 22,
           "数据流：实线 = 运行时调用 / 消息；虚线 = 共享依赖或按需读取。", size=11.5, color=MUTED)
    p.text("legend2", 66, 814, 1060, 22,
           "安全边界：仅注入本地脚本；网页文本均以 textContent 写入；语音桥只监听 127.0.0.1 并校验 Origin。", size=11.5, color=MUTED)
    p.text("legend3", 66, 838, 1060, 40,
           "版本：v1.2.0　·　Manifest V3　·　Chrome 116+（offscreen / CSS Custom Highlight API）　·　源码：extension/ · bridge/ · tests/ · docs/",
           size=11.5, color=MUTED)

    # 右侧：浏览器能力与外部依赖
    p.pill("p_right", 1190, 94, 210, 24, "浏览器能力与外部依赖")
    p.box("platform", 1190, 210, 270, 170, "Chrome 平台能力",
          ["chrome.storage.local / session", "chrome.tabs / sidePanel / scripting", "chrome.offscreen（后台音频）", "chrome.contextMenus"],
          "storage", font_size=12)
    p.box("bridge", 1190, 420, 270, 112, "本地语音桥  bridge/server.py",
          ["127.0.0.1:8765 · Edge TTS", "POST /synthesize · GET /health /voices", "校验 Host + Origin（仅扩展来源）"],
          "external", font_size=12)
    p.box("external", 1190, 562, 270, 148, "外部服务（按需 / 可选）",
          ["Edge TTS 在线朗读（经本地语音桥）", "翻译：Chrome 内置 / MyMemory / AI 兼容接口", "Notion API：摘抄、文件上传"],
          "external", font_size=12)
    p.box("idb", 1190, 740, 270, 110, "IndexedDB 语音缓存",
          ["shengyi-audio-v1 · 500 条 / 60 MB", "key = 音色 | 语速 | 长度 | 双哈希", "SW / Offscreen / Sidepanel 共享"],
          "storage", font_size=12)

    # 入口 → 对应上下文
    p.edge("a1", "e_panel", "sidepanel", "打开 / 操作", exit_xy=(0.2, 1), entry_xy=(0.16, 0))
    p.edge("a2", "e_toolbar", "sw", "点击", exit_xy=(0.5, 1), entry_xy=(0.43, 0))
    p.edge("a3", "e_menu", "sw", "菜单动作", exit_xy=(0.12, 1), entry_xy=(0.92, 0))

    # 扩展内部消息（统一从 SW 向下分发到三类上下文）
    p.edge("m1", "sw", "sidepanel", "runtime 消息", bi=True, exit_xy=(0.08, 1), entry_xy=(0.7, 0),
           points=[(419, 446), (283, 446)])
    p.edge("m2", "sw", "offscreen", "Offscreen 调度", bi=True, exit_xy=(0.5, 1), entry_xy=(0.5, 0))
    p.edge("m3", "sw", "content", "tabs / VB_PAGE_*", bi=True, exit_xy=(0.92, 1), entry_xy=(0.45, 0),
           points=[(721, 446), (893, 446)])
    p.edge("m4", "sidepanel", "libs", "imports", exit_xy=(0.45, 1), entry_xy=(0.15, 0), color="#7A93A6", dashed=True, width=1.4)
    p.edge("m5", "offscreen", "libs", "imports", exit_xy=(0.55, 1), entry_xy=(0.75, 0), color="#7A93A6", dashed=True, width=1.4)

    # 扩展容器 → 平台 / 外部服务（关系在右侧模块内说明，避免长标签遮挡）
    p.edge("x1", "ext_container", "platform", "", color="#5B74C8", exit_xy=(1, 0.085), entry_xy=(0, 0.35))
    p.edge("x2", "ext_container", "bridge", "", color="#C77A18", exit_xy=(1, 0.37), entry_xy=(0, 0.45))
    p.edge("x3", "ext_container", "external", "", color="#C77A18", exit_xy=(1, 0.57), entry_xy=(0, 0.4), dashed=True)
    p.edge("x4", "ext_container", "idb", "", color="#5B74C8", exit_xy=(1, 0.82), entry_xy=(0, 0.5))
    p.edge("x5", "bridge", "external", "", color="#C77A18", exit_xy=(0.5, 1), entry_xy=(0.5, 0))
    return p


def page_inline():
    p = Page("inline-flow", "2. 原文朗读与逐句标注", 1500, 1000)
    p.title("原文朗读与逐句标注 · 端到端数据流",
            "点击工具栏图标即可在原文中朗读；不打开侧边栏，网页只增加 Shadow DOM 朗读条与 CSS 高亮，不改写正文节点")

    # lanes / columns
    p.panel("lane1", 40, 104, 320, 760, "① 触发与任务准备")
    p.panel("lane2", 390, 104, 360, 760, "② 原文标注层  content/page-reader.js")
    p.panel("lane3", 780, 104, 350, 760, "③ 后台播放与状态总线  SW + Offscreen")
    p.panel("lane4", 1160, 104, 300, 760, "④ 逐句切换与退出")

    # Column 1
    c1_1 = p.box("i_trigger", 64, 150, 272, 88, "用户触发",
                 ["工具栏图标（有选区优先读选区）", "右键「在原文中朗读并标注」", "侧边栏素材卡「原文朗读」"],
                 "cyan", font_size=12)
    c1_2 = p.box("i_sw_start", 64, 270, 272, 96, "SW · startInlineReading(tab)",
                 ["判断受限页面（chrome:// / PDF / file / 商店）", "受限 → 回退侧边栏；正常 → 继续"],
                 "navy", font_size=12)
    c1_3 = p.box("i_inject", 64, 398, 272, 118, "注入脚本并提取正文",
                 ["insertCSS(page-reader.css)", "executeScript(extractor.js, page-reader.js)", "tabs.sendMessage VB_EXTRACT", "优先选区 → 无选区回退整页正文"],
                 "light", font_size=12)
    c1_4 = p.box("i_session", 64, 548, 272, 132, "建立朗读会话 pageSession",
                 ["blocks / lang / source / truncated", "granularity（按段 / 逐句）", "voice / rate / bridgeUrl", "→ chrome.storage.session 持久化"],
                 "navy", font_size=12)
    c1_note = p.box("i_voice", 64, 712, 272, 112, "默认值选择",
                    ["include: 原语言自动选音色与语速", "autoVoice → 中文晓晓 / 英文 Aria", "autoRateByLanguage → 对应语言默认语速", "逐句 / 按段来自设置 granularity"],
                    "soft", font_size=11.5)

    # Column 2
    c2_1 = p.box("i_init", 414, 150, 312, 96, "页面初始化 VB_PAGE_INIT",
                 ["material（原文段落）· voices 列表", "TreeWalker 可见文本 → 紧凑串", "记录 字符 → (文本节点, 偏移) 映射"],
                 "cyan", font_size=12)
    c2_2 = p.box("i_ui", 414, 272, 312, 114, "Shadow DOM 朗读条",
                 ["播放 / 暂停 · 上一句 / 下一句 · 进度", "按段 / 逐句 · 语速 · 音色", "预存 x/y · 侧栏 · 收起 · 结束", "独立样式，不污染网页 CSS"],
                 "light", font_size=12)
    c2_3 = p.box("i_highlight", 414, 414, 312, 124, "原文高亮（不改正文 DOM）",
                 ["rangeForChunk(blockIndex, sentenceIndex)", "CSS.highlights.set('shengyi-current')", "已读片段累积到 'shengyi-read'（≤160）", "当前段 / 句自动滚入视野"],
                 "green", font_size=12)
    c2_4 = p.box("i_interact", 414, 566, 312, 112, "页面交互 → VB_PAGE_REQUEST",
                 ["player: toggle / prev / next / seek", "setRate / setVoice / setGranularity", "openSidePanel · stop", "收起仅隐藏控制区，高亮继续"],
                 "soft", font_size=12)
    c2_note = p.box("i_map", 414, 704, 312, 120, "定位策略与降级",
                    ["段落按提取顺序依次匹配，句子在段内匹配", "隐藏元素 / 导航 / 朗读条自身不参与映射", "未命中时只更新朗读条，不清空已有高亮", "不支持 Highlight API 时退化为仅显示控制条"],
                    "soft", font_size=11.5)

    # Column 3
    c3_1 = p.box("i_route", 804, 150, 302, 104, "SW · dispatchPlayerOp",
                 ["校验会话 · 归一化 index / rate / voice", "setGranularity → buildReadingChunks(220)", "setRate / setVoice 重载当前段（保留播放态）", "seek / next 后把后 4 段提前预取"],
                 "navy", font_size=12)
    c3_2 = p.box("i_offscreen", 804, 280, 302, 120, "Offscreen · Audio 播放器",
                 ["VB_OFFSCREEN_LOAD / CONTROL", "内存 LRU（10）→ IndexedDB → 语音桥", "prefetchNext：提前取后 2 段", "失败 → error 返回网页显示中文提示", "暂停 >30s 被回收 → SW 自动重建"],
                 "navy", font_size=12)
    c3_3 = p.box("i_state", 804, 428, 302, 116, "状态回传 VB_PAGE_EVENT",
                 ["loading / playing / currentIndex / chunk", "error / time / duration", "SW → 更新 pageSession + 转发 VB_PAGE_STATE", "tabs.sendMessage → page-reader.js"],
                 "cyan", font_size=12)
    c3_4 = p.box("i_cache", 804, 572, 302, 112, "音频来源优先级",
                 ["1. 内存 LRU（每个上下文）", "2. IndexedDB shengyi-audio-v1", "3. POST /synthesize → 本地语音桥", "命中缓存不访问语音桥（可离线播放）"],
                 "soft", font_size=12)
    c3_note = p.box("i_sidebar_sync", 804, 710, 302, 114, "与侧边栏播放互斥",
                    ["原文播放开始 → runtime 广播 VB_PAGE_STARTED", "侧边栏若在响 → 暂停自身播放器", "侧边栏点击播放 → 发 stop 结束原文会话", "避免两路音频同时出声"],
                    "soft", font_size=11.5)

    # Column 4
    c4_1 = p.box("i_sentence", 1184, 150, 252, 132, "逐句切换路径",
                 ["点击「逐句」", "→ setGranularity('sentence')", "记录当前 blockIndex", "→ buildReadingChunks(sentence)", "→ Offscreen setQueue（保留播放态）"],
                 "gold", font_size=12)
    c4_2 = p.box("i_sentence_ui", 1184, 306, 252, 122, "句级高亮",
                 ["chunk = { text, blockIndex, sentenceIndex }", "长句 >220 字再切分，片段共享句序号", "原文只高亮当前句；侧栏逐句模式按句拆分", "翻译后读译文同样逐句生效"],
                 "light", font_size=12)
    c4_3 = p.box("i_cleanup", 1184, 456, 252, 138, "退出与清理",
                 ["朗读条关闭 / stop", "标签页关闭 / 刷新（onRemoved/onUpdated）", "→ stopPageSession", "→ Offscreen stop + VB_PAGE_TEARDOWN", "→ 停止该标签页的后台预朗诵任务"],
                 "soft", font_size=12)
    c4_4 = p.box("i_errors", 1184, 622, 252, 130, "失败与恢复",
                 ["语音桥离线 → 「先启动语音桥」", "提取过短 → 页面提示条 + 打开侧栏入口", "Offscreen 缺失 → 用 session 当前段重建", "SW 被回收 → 事件唤醒后继续"],
                 "soft", font_size=12)

    # arrows col1
    p.edge("f1", "i_trigger", "i_sw_start", "点击 / 消息", exit_xy=(0.5, 1), entry_xy=(0.5, 0))
    p.edge("f2", "i_sw_start", "i_inject", "非受限页面", exit_xy=(0.5, 1), entry_xy=(0.5, 0))
    p.edge("f3", "i_inject", "i_session", "VB_EXTRACT ok", exit_xy=(0.5, 1), entry_xy=(0.5, 0))
    # across col1 -> col2 and col3
    p.edge("f4", "i_inject", "i_init", "VB_PAGE_INIT\n(material, voices)", exit_xy=(1, 0.78), entry_xy=(0, 0.25), points=[(366, 490), (366, 174)])
    p.edge("f5", "i_session", "i_route", "VB_OFFSCREEN_LOAD\n+ VB_PAGE_STATE", exit_xy=(1, 0.3), entry_xy=(0, 0.3), points=[(374, 588), (374, 700), (770, 700), (770, 181)])
    p.edge("f6", "i_ui", "i_interact", "按钮事件", exit_xy=(0.5, 1), entry_xy=(0.5, 0))
    p.edge("f7", "i_interact", "i_route", "VB_PAGE_REQUEST", exit_xy=(1, 0.35), entry_xy=(0, 0.72), points=[(752, 605), (752, 225)])
    p.edge("f8", "i_route", "i_offscreen", "VB_OFFSCREEN_CONTROL", exit_xy=(0.5, 1), entry_xy=(0.5, 0))
    p.edge("f9", "i_offscreen", "i_state", "播放 / 合成事件", exit_xy=(0.5, 1), entry_xy=(0.5, 0))
    p.edge("f10", "i_state", "i_highlight", "VB_PAGE_STATE\n(当前段 / 句)", exit_xy=(0, 0.5), entry_xy=(1, 0.62), points=[(772, 486), (772, 491), (754, 491)], color="#1F8F69")
    p.edge("f11", "i_state", "i_ui", "状态同步\n(控制条 / 进度 / 按钮)", exit_xy=(0, 0.18), entry_xy=(1, 0.35), points=[(752, 449), (752, 312)], color="#1F8F69")
    p.edge("f12", "i_highlight", "i_offscreen", "播放时自动滚动", exit_xy=(1, 0.25), entry_xy=(0, 0.25), points=[(752, 445), (752, 415), (790, 415), (790, 310)], color="#7A93A6", dashed=True, width=1.4) if False else None
    p.edge("f13", "i_sentence", "i_route", "setGranularity", exit_xy=(0, 0.3), entry_xy=(0.82, 0), points=[(1150, 190), (1150, 110), (1052, 110), (1052, 142)], color="#B8860B")
    p.edge("f14", "i_sentence", "i_sentence_ui", "Queued → 新 chunk 回传", exit_xy=(0.5, 1), entry_xy=(0.5, 0), color="#B8860B")
    p.edge("f15", "i_cleanup", "i_state", "停止 / 销毁", exit_xy=(0, 0.5), entry_xy=(1, 0.78), points=[(1148, 525), (1148, 518)], color="#B85C5C", dashed=True)
    return p


def page_prefetch():
    p = Page("prefetch-cache", "3. 后台预朗诵与缓存管理", 1500, 1000)
    p.title("后台分段预朗诵与缓存管理 · 流程与状态",
            "预朗诵任务在 Service Worker 中按批执行、可续跑、可停止；缓存管理让用户按音色 / 语言筛选并逐条选择删除")

    p.panel("panel_a", 40, 102, 1420, 468, "A. 后台分段预朗诵（Service Worker · 不依赖侧边栏是否打开）")
    a1 = p.box("pf_trigger", 66, 150, 236, 120, "自动 / 手动触发",
               ["素材加载完成", "原文朗读开始 / 切换粒度", "切换译文 · 音色 · 语速", "手动点「预朗诵」"],
               "cyan", font_size=12)
    a2 = p.box("pf_init", 332, 150, 250, 120, "初始化任务",
               ["VB_PREFETCH_START", "signature：音色|语速|粒度|哈希", "texts 去重 → items + count", "IDB 预填 completed / done"],
               "navy", font_size=10.8)
    a3 = p.box("pf_loop", 612, 150, 300, 120, "批次循环（每批 2 并发）",
               ["pickBatch：urgent 后 4 段优先", "＋ cursor 顺序取未完成项", "已缓存 → 跳过合成", "未命中 → POST /synthesize"],
               "navy", font_size=10.8)
    a4 = p.box("pf_save", 942, 150, 270, 120, "写入缓存与持久化",
               ["putCachedAudio(key, blob)", "meta：text / voice / rateToken", "completed / done / cursor", "storage.session 保存快照"],
               "navy", font_size=10.8)
    a5 = p.box("pf_result", 1242, 150, 192, 120, "状态与广播",
               ["done / error / stopped", "STATE → 侧栏", "PAGE_PREFETCH → 网页", "保活 API 每 20s"],
               "green", font_size=10.8)

    a_note1 = p.box("pf_side", 66, 318, 560, 122, "侧边栏消费方：素材卡预朗诵面板",
                    ["读取 VB_PREFETCH_STATE / GET；按 signature 匹配当前队列",
                     "预朗诵中…（covered / total + 停止）→ 直接播放",
                     "停止时记录 suppressedSignature，避免自动重启；可继续预朗诵",
                     "自动预生成：播放时把后 4 段加入 urgent"],
                    "soft", font_size=12)
    a_note2 = p.box("pf_page", 660, 318, 362, 122, "网页原文朗读消费方",
                    ["朗读条显示「预存 x/y」/「已预存」/「中断」",
                     "按任务 tabId 由 SW 推送到对应页面",
                     "Offscreen 自身预取后 2 段，共享缓存键",
                     "无需等整篇预存完成即可开始播放",
                     "预朗诵失败不打断播放，可重试"],
                    "soft", font_size=12)
    a_note3 = p.box("pf_recover", 1060, 318, 374, 122, "续跑与清理策略",
                    ["任务存于 storage.session，可跨 SW 重启恢复",
                     "SW 唤醒 / onStartup / GET 时 resumePrefetch()",
                     "新 signature 替换旧任务：旧循环检测 token 退出",
                     "标签页关闭 / 跳转 / 停止：标记 stopped",
                     "完成后 pruneAudioCache（LRU：500 条 / 60 MB）"],
                    "soft", font_size=12)
    p.box("pf_formula", 66, 470, 1368, 64, "缓存键与写入顺序",
          ["key = makeAudioStorageKey(text, voice, toEdgeRate(rate)) = 音色 | 语速百分比 | 文本长度 | 文本双哈希　→　同一段在播放 / 预朗诵 / 自动预生成 / 原文朗读 / Notion 附语音之间复用同一份缓存",
           "单次请求超时 45s；HTTP 错误或连接失败 → 任务置 error 并保留已缓存进度；停止 / 替换任务只取消后续批次，不浪费已发出的合成请求"],
          "light", font_size=11.5)

    p.panel("panel_b", 40, 592, 1420, 356, "B. 缓存管理（设置 → 通用 → 管理语音缓存 / 管理翻译缓存）", "warm")
    b1 = p.box("cm_open", 66, 640, 210, 112, "打开缓存管理对话框",
               ["openCacheManager(audio / translate)", "与设置弹窗叠加（原生 dialog）", "重置勾选、筛选与二次确认"],
               "cyan", font_size=10.8)
    b2 = p.box("cm_load", 302, 640, 300, 112, "读取缓存与元数据",
               ["语音 getAudioCacheEntries()", "→ text / voice / rateToken / 大小 / 时间", "翻译 collectTranslationCacheEntries()", "→ 译文 / 原文 / 语言 / 引擎 / 时间"],
               "light", font_size=10.8)
    b3 = p.box("cm_filter", 632, 640, 270, 112, "筛选与勾选",
               ["按音色 / 目标语言筛选 + 文本搜索", "表头「全选当前筛选结果」支持半选态", "逐条复选框；筛选变化不丢失已选项", "底部实时显示「删除所选 (n)」"],
               "light", font_size=10.8)
    b4 = p.box("cm_delete", 932, 640, 270, 112, "按条删除 / 清空本类",
               ["语音：deleteCachedAudio(keys)", "翻译：删除 state.cache[key] + 重写存储", "「清空本类全部」需 4 秒内二次确认", "刷新列表、汇总、预朗诵覆盖度与设置页摘要"],
               "gold", font_size=10.8)
    b5 = p.box("cm_guard", 1232, 640, 202, 112, "一致性保护",
               ["删除前停止预朗诵并抑制签名", "清理内存缓存与 persistedKeys", "通知 Offscreen 清内存缓存", "旧缓存兼容：仅有音色 / 语速"],
               "soft", font_size=10.5)
    b_note = p.box("cm_storage", 66, 786, 1368, 124, "存储结构与兼容",
                   ["语音缓存记录（IndexedDB shengyi-audio-v1）：{ blob, bytes, savedAt, text, voice, rateToken }；旧记录缺少 text / voice / rateToken 时从缓存键解析音色与语速，界面提示「无文本预览」",
                    "翻译缓存记录（chrome.storage.local vb_translation_cache）：{ v, t, source, target, targetLabel, engine, engineLabel }；旧记录缺少元数据时仍可按条删除，界面显示「历史缓存」",
                    "删除后：下次朗读 / 翻译会按需重新合成 / 请求；未删除的条目保持原样；当前正在播放的音频已加载到内存，不会被打断",
                    "最大保留：语音 500 条 / 60 MB（最久未用淘汰）；翻译 400 条 / 14 天过期"],
                   "soft", font_size=11)

    p.edge("g1", "pf_trigger", "pf_init", "VB_PREFETCH_START", exit_xy=(1, 0.5), entry_xy=(0, 0.5))
    p.edge("g2", "pf_init", "pf_loop", "status = running", exit_xy=(1, 0.5), entry_xy=(0, 0.5))
    p.edge("g3", "pf_loop", "pf_save", "每批 2 段完成", exit_xy=(1, 0.5), entry_xy=(0, 0.5))
    p.edge("g4", "pf_save", "pf_result", "落盘并广播", exit_xy=(1, 0.5), entry_xy=(0, 0.5))
    p.edge("g5", "pf_save", "pf_loop", "下一批（urgent + cursor）", exit_xy=(0.5, 1), entry_xy=(0.5, 1),
           points=[(1077, 296), (762, 296)], dashed=True, width=1.6)
    p.edge("g6", "pf_result", "pf_recover", "error / stopped / 切标签", exit_xy=(0.5, 1), entry_xy=(0.82, 0),
           points=[(1338, 286), (1367, 286)], color="#7A93A6", dashed=True, width=1.4)
    p.edge("g7", "pf_init", "pf_side", "广播快照", exit_xy=(0.2, 1), entry_xy=(0.28, 0), points=[(382, 300), (223, 300)], color="#1F8F69", dashed=True, width=1.4)
    p.edge("g8", "pf_result", "pf_page", "tabId 匹配时推送", exit_xy=(0.25, 1), entry_xy=(0.86, 0), points=[(1290, 302), (971, 302)], color="#1F8F69", dashed=True, width=1.4)

    p.edge("h1", "cm_open", "cm_load", "打开时异步读取", exit_xy=(1, 0.5), entry_xy=(0, 0.5))
    p.edge("h2", "cm_load", "cm_filter", "标准化列表 + 选项", exit_xy=(1, 0.5), entry_xy=(0, 0.5))
    p.edge("h3", "cm_filter", "cm_delete", "点击删除 / 清空", exit_xy=(1, 0.5), entry_xy=(0, 0.5))
    p.edge("h4", "cm_delete", "cm_guard", "更新缓存与界面", exit_xy=(1, 0.5), entry_xy=(0, 0.5))
    p.edge("h5", "cm_delete", "cm_load", "refreshCacheManager()", exit_xy=(0.5, 1), entry_xy=(0.5, 1),
           points=[(1067, 768), (452, 768)], dashed=True, width=1.6)
    return p


def main():
    pages = [page_overview(), page_inline(), page_prefetch()]
    xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<mxfile host="app.diagrams.net" modified="2026-12-19T19:40:00.000Z" agent="shengyi-build-diagrams" version="24.7.17" type="device">\n'
        + "\n".join(page.xml() for page in pages) + "\n"
        "</mxfile>\n"
    )
    OUT.write_text(xml, encoding="utf-8")
    print(f"wrote {OUT} ({len(xml)} bytes, {len(pages)} pages)")


if __name__ == "__main__":
    main()
