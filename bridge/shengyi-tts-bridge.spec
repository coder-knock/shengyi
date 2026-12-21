# -*- mode: python ; coding: utf-8 -*-
"""声译 · 语音桥单文件打包配置（PyInstaller）。

用法（推荐通过 uv 固定工具链）：
    uv run --project bridge pyinstaller --clean --noconfirm bridge/shengyi-tts-bridge.spec

产物：
    dist/shengyi-tts-bridge            （macOS / Linux）
    dist/shengyi-tts-bridge.exe        （Windows）

之所以走 spec 而不是命令行参数，是因为下面几件事必须稳定：
  1. certifi 的 CA 根证书要作为数据文件一起打包，否则 HTTPS 握手会失败；
  2. aiohttp 的 C 扩展与动态子模块需要显式声明，否则运行时才报 ImportError；
  3. 排除无关的重型依赖，控制单文件体积。
"""

import os
import sys
from pathlib import Path

from PyInstaller.utils.hooks import collect_data_files, collect_submodules

BRIDGE_DIR = Path(SPECPATH).resolve()
ENTRY = BRIDGE_DIR / "server.py"

IS_WINDOWS = sys.platform.startswith("win")
BINARY_NAME = "shengyi-tts-bridge.exe" if IS_WINDOWS else "shengyi-tts-bridge"

# --- 数据文件 -------------------------------------------------------------
datas = []
# CA 根证书：edge_tts 通过 certifi.where() 定位，必须随包分发。
datas += collect_data_files("certifi")
# edge_tts 自身若后续加入静态资源，这里会被自动收集。

# --- 隐藏导入 -------------------------------------------------------------
hiddenimports = []
# aiohttp 内部通过动态导入挑选传输层与解析器，静态分析抓不全。
hiddenimports += collect_submodules("aiohttp")
# edge_tts 的 VoicesManager / 列表逻辑在少数路径下动态引用。
hiddenimports += collect_submodules("edge_tts")

# --- 排除项 ---------------------------------------------------------------
excludes = [
    "tkinter",
    "matplotlib",
    "numpy",
    "pandas",
    "PIL",
    "IPython",
    "pytest",
    "setuptools",
    "pip",
    "wheel",
]

analysis = Analysis(
    [str(ENTRY)],
    pathex=[str(BRIDGE_DIR)],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=excludes,
    noarchive=False,
    optimize=0,
)

pyz = PYZ(analysis.pure)

exe = EXE(
    pyz,
    analysis.scripts,
    analysis.binaries,
    analysis.datas,
    [],
    name=BINARY_NAME,
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,          # UPX 压缩容易触发杀软误报，宁可多几 MB
    upx_exclude=[],
    runtime_tmpdir=None,
    console=True,       # 双击运行需要看到日志
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
