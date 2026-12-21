#!/usr/bin/env bash
# 声译 · 构建单文件语音桥（uv + PyInstaller）
#
#   dist/shengyi-tts-bridge          macOS / Linux 可执行文件
#   dist/shengyi-tts-bridge.exe      Windows 可执行文件
#
# 用法：
#   bash scripts/build-bridge.sh              # 按当前平台构建
#   bash scripts/build-bridge.sh --clean      # 清掉缓存重新构建
#
# 依赖：uv（https://docs.astral.sh/uv/）。若未安装：curl -LsSf https://astral.sh/uv/install.sh | sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

log() { printf '\n──── %s ────\n' "$1"; }
ok() { printf '   ✅ %s\n' "$1"; }
die() { printf '\n❌ %s\n\n' "$1" >&2; exit 1; }

CLEAN=0
for arg in "$@"; do
  case "$arg" in
    --clean) CLEAN=1 ;;
    *) die "未知参数：$arg" ;;
  esac
done

command -v uv >/dev/null 2>&1 || die "未找到 uv。请先安装：curl -LsSf https://astral.sh/uv/install.sh | sh"
ok "uv $(uv --version | awk '{print $2}')"

# 统一走官方 PyPI：uv.lock 里记录的是索引地址，各人本机配置可能指向不同镜像，
# 显式指定可以保证任何机器上的构建结果一致。
export UV_DEFAULT_INDEX="${UV_DEFAULT_INDEX:-https://pypi.org/simple}"
export UV_INDEX_URL="$UV_DEFAULT_INDEX"

log "1) 同步依赖（uv.lock 锁定版本，保证可复现）"
if [ "$CLEAN" -eq 1 ]; then
  rm -rf "$ROOT/.build/pyinstaller"
  uv sync --project bridge --reinstall
else
  uv sync --project bridge
fi
ok "依赖就绪：edge-tts / aiohttp / pyinstaller"

log "2) 打包单文件可执行程序"
uv run --project bridge pyinstaller \
  --distpath "$ROOT/dist" \
  --workpath "$ROOT/.build/pyinstaller" \
  --clean \
  --noconfirm \
  bridge/shengyi-tts-bridge.spec

log "3) 校验产物"
BIN="$ROOT/dist/shengyi-tts-bridge"
[ -f "$BIN" ] || BIN="$ROOT/dist/shengyi-tts-bridge.exe"
[ -f "$BIN" ] || die "未找到构建产物"

chmod +x "$BIN" 2>/dev/null || true
"$BIN" --version || die "产物无法执行"

SIZE="$(du -h "$BIN" | awk '{print $1}')"
ok "产物：$BIN（$SIZE）"

printf '\n✅ 单文件语音桥构建完成\n'
printf '   macOS / Linux 直接运行该文件；Windows 运行同名 .exe。\n'
printf '   无需安装 Python，无需 pip install。\n'
printf '   首次合成仍需本机可访问微软朗读服务（或配置代理）。\n\n'
