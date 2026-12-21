#!/usr/bin/env bash
# 声译 · 一键打包
#   dist/shengyi-extension-<版本>.zip  仅扩展目录（可直接「加载已解压的扩展程序」或上传商店）
#   dist/shengyi-complete-<版本>.zip   完整工程（扩展 + 语音桥 + 文档 + 测试 + 脚本）
#
# 用法：bash scripts/package.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

VERSION="$(python3 -c "import json,pathlib;print(json.loads(pathlib.Path('extension/manifest.json').read_text(encoding='utf-8'))['version'])")"
DIST="$ROOT/dist"
rm -rf "$DIST"
mkdir -p "$DIST"

# 扩展包：排除系统与编辑器杂项文件
(cd "$ROOT/extension" && zip -q -r "$DIST/shengyi-extension-$VERSION.zip" . \
  -x "*.DS_Store" -x "__MACOSX/*" -x "*.pyc")

# 完整工程包：排除 .git、缓存、截图与既有产物
# （保留 bridge/uv.lock，保证依赖版本可复现）
zip -q -r "$DIST/shengyi-complete-$VERSION.zip" \
  README.md package.json extension bridge docs scripts tests preview \
  -x "*.DS_Store" -x "__MACOSX/*" -x "*/__pycache__/*" -x "*.pyc" -x "*/node_modules/*" \
  -x "*/.venv/*"

echo "[声译] 打包完成 v$VERSION"
ls -lh "$DIST"
