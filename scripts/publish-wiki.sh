#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 发布文档到 GitHub Wiki
#
# 背景：GitHub 没有 Wiki 写入 REST/GraphQL API（已核对官方 OpenAPI 规范：
# 0 个 wiki 路径），`.wiki.git` 远端也**只在浏览器里创建首个页面后**才存在。
# 因此本脚本的使用前提是：仓库的 Wiki 页面已存在至少一页
# （https://github.com/coder-knock/shengyi/wiki 能打开并显示页面列表）。
#
# 用法：
#   bash scripts/publish-wiki.sh              # 预览将要推送的页面
#   bash scripts/publish-wiki.sh --push       # 真正推送到 GitHub Wiki
#
# 页面源：docs/wiki/*.md（与仓库内文档同源，改这里再推送即可）
# ---------------------------------------------------------------------------
set -euo pipefail

REPO_OWNER="coder-knock"
REPO_NAME="shengyi"
WIKI_REMOTE="https://github.com/${REPO_OWNER}/${REPO_NAME}.wiki.git"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC_DIR="${ROOT_DIR}/docs/wiki"
WORK_DIR="${TMPDIR:-/tmp}/shengyi-wiki-publish"

MODE="${1:-preview}"

echo "==> 页面源目录：${SRC_DIR}"
if [ ! -d "${SRC_DIR}" ]; then
  echo "✗ 找不到 ${SRC_DIR}" >&2
  exit 1
fi

PAGE_COUNT=$(find "${SRC_DIR}" -maxdepth 1 -name '*.md' | wc -l | tr -d ' ')
echo "==> 共 ${PAGE_COUNT} 个页面"

# 检查 wiki 远端是否已存在（不存在说明还没有人在浏览器里创建首个页面）
echo "==> 检查 Wiki 远端…"
if git ls-remote "${WIKI_REMOTE}" >/dev/null 2>&1; then
  echo "    ✓ Wiki 远端已就绪"
  WIKI_READY=1
else
  echo "    ✗ Wiki 远端不存在"
  echo ""
  echo "  GitHub 不提供 Wiki 写入 API，Wiki 仓库必须先由人在浏览器里创建首个页面："
  echo "    1) 打开 https://github.com/${REPO_OWNER}/${REPO_NAME}/wiki"
  echo "    2) 点「Create the first page」，标题填 Home，正文随意（例如：初始化）"
  echo "    3) 回到这里重新执行：bash scripts/publish-wiki.sh --push"
  echo ""
  WIKI_READY=0
fi

if [ "${MODE}" != "--push" ]; then
  echo ""
  echo "==> 预览（--push 才会真正推送）："
  find "${SRC_DIR}" -maxdepth 1 -name '*.md' -exec basename {} .md \; | sort | sed 's/^/    /'
  exit 0
fi

if [ "${WIKI_READY}" != "1" ]; then
  echo "✗ Wiki 远端未就绪，已中止推送。" >&2
  exit 1
fi

echo "==> 准备本地 wiki 工作副本…"
rm -rf "${WORK_DIR}"
mkdir -p "${WORK_DIR}"
cd "${WORK_DIR}"
git init -q .
# GitHub Wiki 使用 master 分支作为默认分支
git checkout -q -b master 2>/dev/null || true
# 以 wiki 远端为准，保留远端已有页面
if git ls-remote --heads "${WIKI_REMOTE}" master | grep -q .; then
  git remote add origin "${WIKI_REMOTE}"
  git fetch -q origin master
  git reset -q --hard origin/master
  git remote remove origin
fi

# 同步页面（删除本地残留的、远端已不存在的页面）
cp "${SRC_DIR}"/*.md ./
for f in *.md; do
  [ -f "${f}" ] || continue
done
# 移除本地存在但源目录没有的页面
for f in *.md; do
  if [ -f "$f" ] && [ ! -f "${SRC_DIR}/$(basename "$f")" ]; then
    rm -f "$f"
    echo "    - 删除已下线的页面：$(basename "$f")"
  fi
done

git add -A
if git diff --cached --quiet; then
  echo "✓ Wiki 已是最新，无需推送。"
  exit 0
fi

git -c user.name="${GIT_AUTHOR_NAME:-coder-knock}" \
    -c user.email="${GIT_AUTHOR_EMAIL:-coder-knock@users.noreply.github.com}" \
    commit -q -m "docs: 同步 Wiki 页面（${PAGE_COUNT} 篇）"

echo "==> 推送到 ${WIKI_REMOTE} …"
git remote add origin "${WIKI_REMOTE}"
git push origin master:master
echo ""
echo "✓ 已发布：https://github.com/${REPO_OWNER}/${REPO_NAME}/wiki"
