#!/bin/zsh
# 声译 · 启动本地 Edge TTS 语音桥（macOS 双击运行）
# 会自动寻找已经安装 edge-tts 的 Python 解释器。
cd "$(dirname "$0")/.." || exit 1

CANDIDATES=(
  "$SHENGYI_PYTHON"
  "$(command -v python3 2>/dev/null)"
  "$HOME/.workbuddy/binaries/python/envs/default/bin/python3"
  "/opt/homebrew/bin/python3"
  "/usr/local/bin/python3"
  "/usr/bin/python3"
  "$(command -v python3.13 2>/dev/null)"
  "$(command -v python3.12 2>/dev/null)"
  "$(command -v python3.11 2>/dev/null)"
)

PY=""
for candidate in "${CANDIDATES[@]}"; do
  [ -n "$candidate" ] && [ -x "$candidate" ] || continue
  if "$candidate" -c "import edge_tts" >/dev/null 2>&1; then
    PY="$candidate"
    break
  fi
done

if [ -z "$PY" ]; then
  echo ""
  echo "  未找到已安装 edge-tts 的 Python。"
  echo "  请先执行：  python3 -m pip install -r bridge/requirements.txt"
  echo "  然后重新双击本脚本。"
  echo ""
  read -r "?按回车键退出…"
  exit 1
fi

exec "$PY" bridge/server.py "$@"
