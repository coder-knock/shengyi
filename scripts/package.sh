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
# 只清理本脚本产出的 zip，不要连坐删掉 dist/ 里的单文件语音桥
# （那是 build-bridge.sh 的产物，两者互不依赖但共用 dist/ 目录）
rm -f "$DIST/shengyi-extension-$VERSION.zip" "$DIST/shengyi-complete-$VERSION.zip"
mkdir -p "$DIST"

# 扩展包：排除系统与编辑器杂项文件
(cd "$ROOT/extension" && zip -q -r "$DIST/shengyi-extension-$VERSION.zip" . \
  -x "*.DS_Store" -x "__MACOSX/*" -x "*.pyc")

# 完整工程包：排除 .git、缓存、截图与既有产物
# （保留 bridge/uv.lock，保证依赖版本可复现）
zip -q -r "$DIST/shengyi-complete-$VERSION.zip" \
  README.md LICENSE CONTRIBUTING.md CODE_OF_CONDUCT.md package.json esa.toml .gitignore .github extension bridge docs scripts tests preview release site \
  -x "*.DS_Store" -x "__MACOSX/*" -x "*/__pycache__/*" -x "*.pyc" -x "*/node_modules/*" \
  -x "*/.venv/*" -x "site/download/*" -x "site/docs/*" -x "site/assets/img/*"

# 物料包独立发给运营，避免把源代码或调试文件带入。
rm -f "$DIST/shengyi-brand-$VERSION.zip"
zip -q -r "$DIST/shengyi-brand-$VERSION.zip" release extension/icons -x "*.DS_Store"

echo "[声译] 打包完成 v$VERSION"
ls -lh "$DIST"
