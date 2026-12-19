#!/bin/sh
# 声译 · 启动本地 Edge TTS 语音桥（终端通用入口）
set -eu
ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$ROOT"

PY=""
for candidate in "${SHENGYI_PYTHON:-}" "$(command -v python3 2>/dev/null || true)" "$HOME/.workbuddy/binaries/python/envs/default/bin/python3" "/opt/homebrew/bin/python3" "/usr/local/bin/python3" "/usr/bin/python3"; do
  [ -n "$candidate" ] && [ -x "$candidate" ] || continue
  if "$candidate" -c "import edge_tts" >/dev/null 2>&1; then
    PY="$candidate"
    break
  fi
done

if [ -z "$PY" ]; then
  echo "未找到已安装 edge-tts 的 Python。请先执行：python3 -m pip install -r bridge/requirements.txt" >&2
  exit 1
fi

exec "$PY" bridge/server.py "$@"
