#!/bin/sh
# 声译 · 启动本地 Edge TTS 语音桥（终端通用入口）
#
# 优先使用已构建的单文件程序（无需 Python 环境）：
#   dist/shengyi-tts-bridge        macOS / Linux
#   dist/shengyi-tts-bridge.exe    Windows
# 若没有单文件产物，则回落到本机已安装 edge-tts 的 Python 解释器。
set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$ROOT"

# 1) 单文件版
for candidate in \
  "$ROOT/dist/shengyi-tts-bridge" \
  "$ROOT/dist/shengyi-tts-bridge.exe"; do
  if [ -x "$candidate" ]; then
    exec "$candidate" "$@"
  fi
done

# 2) 源码版：找一个装好 edge-tts 的解释器
PY=""
for candidate in "${SHENGYI_PYTHON:-}" "$(command -v python3 2>/dev/null || true)" "$HOME/.workbuddy/binaries/python/envs/default/bin/python3" "/opt/homebrew/bin/python3" "/usr/local/bin/python3" "/usr/bin/python3"; do
  [ -n "$candidate" ] && [ -x "$candidate" ] || continue
  if "$candidate" -c "import edge_tts" >/dev/null 2>&1; then
    PY="$candidate"
    break
  fi
done

if [ -z "$PY" ]; then
  echo "未找到可用的语音桥。请任选其一：" >&2
  echo "  A) 构建单文件版（无需 Python）：bash scripts/build-bridge.sh" >&2
  echo "  B) 安装依赖用源码版：python3 -m pip install -r bridge/requirements.txt" >&2
  exit 1
fi

exec "$PY" bridge/server.py "$@"
