#!/usr/bin/env bash
# 声译主页 · 组装静态站点产物（site/）
#
#   site/index.html / assets/site.css / llms.txt / robots.txt   ← 仓库里维护
#   site/assets/img/*.png                                        ← 从 docs/ 拷贝（产品截图）
#   site/download/*.zip                                           ← 从 dist/ 拷贝（可下载的安装包）
#
# 用法：bash scripts/build-site.sh
# 之后：esa-cli deploy --assets ./site --environment production --skip-update-check
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

log() { printf '\n──── %s ────\n' "$1"; }
ok() { printf '   ✅ %s\n' "$1"; }
die() { printf '\n❌ %s\n\n' "$1" >&2; exit 1; }

VERSION="$(python3 -c "import json,pathlib;print(json.loads(pathlib.Path('extension/manifest.json').read_text(encoding='utf-8'))['version'])")"

log "1) 准备截图与图标"
mkdir -p site/assets/img site/download
for shot in inline-reading panel-background-prefetch english-cards cache-manager mixed; do
  [ -f "docs/$shot.png" ] || die "缺少截图 docs/$shot.png"
  cp "docs/$shot.png" "site/assets/img/$shot.png"
done
cp extension/icons/knock-voice.svg site/assets/knock-voice.svg
ok "截图与图标就绪"

log "2) 准备下载包"
[ -f "dist/shengyi-extension-$VERSION.zip" ] || bash scripts/package.sh
cp "dist/shengyi-extension-$VERSION.zip" "site/download/"
cp "dist/shengyi-complete-$VERSION.zip" "site/download/"
ok "下载包就绪（v$VERSION）"

log "3) 生成文档站"
if [ -f scripts/build-docs.mjs ]; then
  node scripts/build-docs.mjs || die "文档站生成失败"
else
  echo "   (跳过：未找到 scripts/build-docs.mjs)"
fi

log "4) 校验产物"
[ -f site/index.html ] || die "缺少 site/index.html"
[ -f site/llms.txt ] || die "缺少 site/llms.txt"
[ -f site/docs/home.html ] || die "缺少 site/docs/home.html（文档站未生成）"
grep -q "shengyi-extension-$VERSION.zip" site/index.html || die "首页没有指向当前版本的扩展包（v$VERSION），请先更新 site/index.html"
grep -q "shengyi-complete-$VERSION.zip" site/index.html || die "首页没有指向当前版本的完整包（v$VERSION），请先更新 site/index.html"
ok "首页链接与当前版本一致（v$VERSION）"

printf '\n✅ 站点产物就绪：%s\n' "site/"
du -sh site
