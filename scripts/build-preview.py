#!/usr/bin/env python3
"""声译 · 生成本地预览页（Mock 数据，不启动扩展）。

把 `extension/sidepanel/sidepanel.html` 复制成 `preview/panel-preview.html`，
并注入 `<base>` 与 `preview/mock-chrome.js`，这样在浏览器里直接打开就能调试
侧边栏的 CSS / 交互，而不需要每次都重新加载扩展。

用法：
    python3 scripts/build-preview.py
    python3 -m http.server 8090
    # 打开 http://127.0.0.1:8090/preview/panel-preview.html
"""
from __future__ import annotations

import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SOURCE = ROOT / "extension" / "sidepanel" / "sidepanel.html"
TARGET = ROOT / "preview" / "panel-preview.html"

BASE_TAG = '<base href="/extension/sidepanel/">'
MODULE_TAG = '<script type="module" src="./sidepanel.js"></script>'
MOCK_TAGS = '<script src="/preview/mock-chrome.js"></script>\n  <script type="module" src="./sidepanel.js"></script>'


def main() -> int:
    if not SOURCE.exists():
        sys.stderr.write("[声译] 找不到 {}\n".format(SOURCE))
        return 1

    html = SOURCE.read_text(encoding="utf-8")
    if "<head>" not in html:
        sys.stderr.write("[声译] sidepanel.html 缺少 <head>，无法注入 base\n")
        return 1
    if MODULE_TAG not in html:
        sys.stderr.write("[声译] sidepanel.html 里的入口脚本标签已变化，请同步更新本脚本\n")
        return 1

    html = html.replace("<head>", "<head>\n  " + BASE_TAG, 1)
    html = html.replace(MODULE_TAG, MOCK_TAGS, 1)

    TARGET.parent.mkdir(parents=True, exist_ok=True)
    TARGET.write_text(html, encoding="utf-8")
    print("[声译] 已生成预览页：{}（{} 字符）".format(TARGET.relative_to(ROOT), len(html)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
