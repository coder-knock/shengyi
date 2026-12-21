#!/usr/bin/env python3
"""声译 · Edge TTS 本地语音桥。

只监听本机回环地址，为「声译」Chrome 扩展提供：
  GET  /health      健康检查
  GET  /voices      音色列表（在线拉取，带缓存）
  POST /synthesize  {text, voice, rate, pitch} -> audio/mpeg

依赖：Python 3.9+ 与 edge-tts>=7.0.0（见 requirements.txt）。
"""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import queue
import re
import socket
import urllib.parse
import subprocess
import sys
import threading
import time
import traceback
from collections import OrderedDict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, Optional, Tuple

VERSION = "1.0.0"
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8765

# PyInstaller 冻结运行标记：单文件程序里 sys.frozen 为 True，
# 此时不能假设解释器、pip 或源码目录存在。
IS_FROZEN = bool(getattr(sys, "frozen", False))


def _repair_certifi_path() -> None:
    """修正冻结运行下的 CA 根证书路径。

    edge_tts 在 import 期就用 certifi.where() 创建 SSL 上下文，
    而 PyInstaller 把证书解包到 sys._MEIPASS 下，certifi 默认指向源码目录会失败。
    这里必须在 import edge_tts 之前执行。
    """
    if not IS_FROZEN:
        return
    try:
        import certifi
    except ImportError:  # pragma: no cover - certifi 是 edge-tts 的硬依赖
        return
    bundle = getattr(sys, "_MEIPASS", "")
    if not bundle:
        return
    candidates = [
        os.path.join(bundle, "certifi", "cacert.pem"),
        os.path.join(bundle, "cacert.pem"),
    ]
    for candidate in candidates:
        if os.path.exists(candidate):
            try:
                certifi.where = lambda _p=candidate: _p
                certifi.core.where = lambda _p=candidate: _p  # type: ignore[attr-defined]
            except Exception:  # pragma: no cover
                pass
            return


_repair_certifi_path()

try:
    import edge_tts
except ImportError:  # pragma: no cover - 启动时直接提示
    if IS_FROZEN:
        sys.stderr.write("\n[声译] 单文件程序缺少 edge-tts 组件，请重新构建语音桥。\n\n")
    else:
        sys.stderr.write(
            "\n[声译] 缺少依赖 edge-tts。请先运行：\n"
            "  python3 -m pip install -r bridge/requirements.txt\n\n"
        )
    raise SystemExit(1)

try:
    _EDGE_TTS_VERSION = getattr(edge_tts, "__version__", "unknown")
except Exception:  # pragma: no cover
    _EDGE_TTS_VERSION = "unknown"

VERBOSE = False
STARTED_AT = time.time()
PORT = DEFAULT_PORT
MAX_TEXT_CHARS = 2500
MAX_BODY_BYTES = 32 * 1024
# 同时向微软朗读服务发起的合成上限：预朗诵默认 2 并发，留出余量又避免被限流。
MAX_CONCURRENT_SYNTH = 4
# HTTP 处理线程池大小：HTTP/1.1 keep-alive 会让线程随连接驻留，需要有上限。
MAX_HTTP_WORKERS = 16
# 单个连接读取请求体的最长等待时间，避免慢客户端长期占住工作线程。
SOCKET_TIMEOUT_SECONDS = 20
# 建连超时：走代理时更短——代理端口通不代表能转发，收紧后能更快切回直连。
PROXY_CONNECT_TIMEOUT = 6
DIRECT_CONNECT_TIMEOUT = 10
# 单次合成的整体超时预算（秒）。走代理时更短：代理卡死要尽快切回直连。
SYNTH_TIMEOUT = 22
PROXY_SYNTH_TIMEOUT = 10
VOICE_RE = re.compile(r"^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,24}){2,4}$")
RATE_RE = re.compile(r"^([+-]?)(\d{1,3})%$")
PITCH_RE = re.compile(r"^([+-]?)(\d{1,3})Hz$")
SPEECH_CONTENT_RE = re.compile(r"[A-Za-z0-9\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]")
CONTROL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")

# 可选的扩展 ID 白名单：设置 SHENGYI_ALLOWED_EXTENSIONS=id1,id2 后，只有这些扩展能调用本服务。
ALLOWED_EXTENSIONS = {
    value.strip().lower()
    for value in (os.environ.get("SHENGYI_ALLOWED_EXTENSIONS") or "").split(",")
    if value.strip()
}

_SYNTH_SEMAPHORE = threading.Semaphore(MAX_CONCURRENT_SYNTH)
# 同一段文本（音色 / 语速 / 音调相同）的并发请求合并成一次合成，避免重复打微软接口。
_INFLIGHT: "Dict[str, threading.Event]" = {}
_INFLIGHT_LOCK = threading.Lock()
_INFLIGHT_RESULTS: "Dict[str, Tuple[Optional[bytes], Optional[BaseException]]]" = {}

# ---------------------------------------------------------------------------
# 代理
# ---------------------------------------------------------------------------
# Edge 朗读服务走的是 wss:// 长连接。国内网络直连经常被重置，必须经过系统代理
# （macOS 的 HTTP/HTTPS/SOCKS 代理通常指向 Clash / Surge 等本地客户端）。
#
# 关键点：不能只看「代理配置里写了什么」就认定能用。有的代理只放行普通 HTTP，
# 转发 WebSocket 时会被中断。因此这里收集一批候选代理，逐个做真实合成探测，
# 选第一个真正能拿到音频字节的。
PROXY: Optional[str] = None
_PROXY_RESOLVED = False
# 代理探测在后台线程里进行，用这个事件通知主线程结果就绪。
_PROXY_EVENT = threading.Event()
# 主线程最多为代理探测等待多久（秒）。超时则先用直连，不让首次合成被完全阻塞。
_PROXY_WAIT_MAX = 3.0
# 代理在真实合成中失效后置位：期间一律走直连，直到后台重新探测到可用代理。
_PROXY_DISABLED = False
# 代理是否由用户显式指定（--proxy / 环境变量）。显式指定的代理不自动摘除。
_PROXY_EXPLICIT = False
# 保护代理状态的读写，避免多线程同时改 PROXY / _PROXY_DISABLED。
_PROXY_STATE_LOCK = threading.Lock()


def _normalize_proxy(value: str) -> str:
    value = value.strip()
    if not value.startswith(("http://", "https://", "socks5://", "socks5h://")):
        value = "http://" + value
    return value


def _env_proxy_candidates() -> list:
    """从环境变量收集候选代理。

    SHENGYI_TTS_PROXY 永远是最高优先级；通用代理环境变量放在系统代理之后
    （见 _probe_candidates 的顺序说明），避免被容器/沙箱注入的变量带偏。
    """
    out = []
    explicit = (os.environ.get("SHENGYI_TTS_PROXY") or "").strip()
    if explicit and explicit.lower() not in ("0", "false", "off", "none", "direct"):
        out.append(_normalize_proxy(explicit))
    return out


def _generic_env_proxy_candidates() -> list:
    """通用代理环境变量（HTTP_PROXY / HTTPS_PROXY 等）。"""
    out = []
    for name in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"):
        value = (os.environ.get(name) or "").strip()
        if value and value.lower() not in ("0", "false", "off", "none", "direct"):
            out.append(_normalize_proxy(value))
    return out


def _scutil_proxy_candidates() -> list:
    """从 macOS 系统代理设置收集候选（scutil --proxy）。"""
    if sys.platform != "darwin":
        return []
    out = []
    try:
        out_text = subprocess.run(
            ["scutil", "--proxy"], capture_output=True, text=True, timeout=3
        ).stdout
    except Exception:
        return []
    if not out_text:
        return []

    http_host = http_port = ""
    https_host = https_port = ""
    socks_host = socks_port = ""
    for line in out_text.splitlines():
        line = line.strip()
        if ":" not in line:
            continue
        key, _, value = line.partition(":")
        key = key.strip()
        value = value.strip()
        if not value:
            continue
        if key == "HTTPProxy":
            http_host = value
        elif key == "HTTPPort":
            http_port = value
        elif key == "HTTPSProxy":
            https_host = value
        elif key == "HTTPSPort":
            https_port = value
        elif key == "SOCKSProxy":
            socks_host = value
        elif key == "SOCKSPort":
            socks_port = value

    if https_host and https_port:
        out.append("http://{}:{}".format(https_host, https_port))
    if http_host and http_port:
        out.append("http://{}:{}".format(http_host, http_port))
    if socks_host and socks_port:
        out.append("socks5://{}:{}".format(socks_host, socks_port))
    return out


def _common_port_candidates() -> list:
    """常见本地代理端口兜底（Clash / Surge / V2Ray / shadowsocks 默认值）。"""
    out = []
    for port in (7890, 7897, 1087, 1080, 10809, 10808, 8080, 6152, 6153, 8888, 29290):
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.25):
                out.append("http://127.0.0.1:{}".format(port))
        except OSError:
            continue
    return out


def _probe_candidates() -> list:
    """收集所有候选代理，去重后返回（不含直连）。

    顺序：显式环境变量 -> macOS 系统代理 -> 通用代理环境变量 -> 常见本地端口。
    系统代理排在通用环境变量之前，因为 Clash / Surge 的「系统代理」开关才是
    浏览器实际走的路径，也最可能是真正能转发长连接的通道。
    """
    out = []
    seen = set()
    groups = [
        _env_proxy_candidates(),
        _scutil_proxy_candidates(),
        _generic_env_proxy_candidates(),
        _common_port_candidates(),
    ]
    for group in groups:
        for candidate in group:
            if candidate in seen:
                continue
            seen.add(candidate)
            out.append(candidate)
    return out


def _proxy_reachable(proxy: Optional[str], timeout: float = 0.4) -> bool:
    """快速判断代理端口是否可连。

    这只是「粗筛」：端口通不等于能真正转发语音合成的数据帧，
    所以它只用于把明显不可用的候选快速排除，避免把宝贵的启动时间
    浪费在必然失败的完整合成验证上。
    """
    if not proxy:
        return False
    url = proxy.replace("socks5h://", "socks5://")
    parsed = urllib.parse.urlparse(url if "//" in url else "//" + url)
    host = parsed.hostname or "127.0.0.1"
    port = parsed.port or (1080 if parsed.scheme.startswith("socks") else 80)
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def _proxy_works(proxy: Optional[str]) -> bool:
    """实测该代理能否真正完成一次语音合成。

    不能只看握手：有的代理能完成 TLS + WebSocket 升级（服务端返回 403），
    却会在后续数据帧上把连接掐断。只有真正拿到音频字节才算可用。

    代价较高（一次完整合成约 2~15 秒），所以只在后台探测线程里调用，
    绝不放在服务启动路径上。
    """
    import asyncio as _asyncio

    async def _probe() -> bool:
        try:
            # 文本很短，把流消费完，让 edge_tts 正常收尾关闭 session。
            # connect_timeout 收紧、max_retries=1：探测一个死代理不该耗掉 20 多秒，
            # 否则候选列表越长，整体探测时间越不可控。
            communicate = edge_tts.Communicate(
                "a",
                "zh-CN-XiaoxiaoNeural",
                proxy=proxy,
                connect_timeout=PROXY_CONNECT_TIMEOUT,
                max_retries=1,
            )
            got_audio = False
            async for chunk in communicate.stream():
                if chunk.get("type") == "audio" and chunk.get("data"):
                    got_audio = True
            return got_audio
        except Exception:
            return False

    try:
        return _asyncio.run(_probe())
    except Exception:
        return False


def _probe_proxy_background() -> None:
    """后台线程：逐个验证候选代理，选出第一个真正可用的。

    设计要点：
    - 先用廉价的 TCP 粗筛排除掉不可连的候选；
    - 只有粗筛通过的候选才做昂贵的完整合成验证；
    - 全部在守护线程里跑，服务启动不等待它。
    """
    global PROXY, _PROXY_RESOLVED
    if _PROXY_RESOLVED:
        return
    chosen = _pick_working_proxy()
    PROXY = chosen
    _PROXY_RESOLVED = True
    _PROXY_EVENT.set()
    if VERBOSE:
        sys.stderr.write(
            "[proxy] 使用代理：{}\n".format(chosen) if chosen else "[proxy] 未找到可用代理，尝试直连\n"
        )


def _pick_working_proxy() -> Optional[str]:
    """逐个验证候选代理，返回第一个能真正完成合成的地址；都不行则返回 None。"""
    for candidate in _probe_candidates():
        if not _proxy_reachable(candidate):
            continue
        if _proxy_works(candidate):
            return candidate
    return None


def _reprobe_proxy_background() -> None:
    """后台线程：代理在真实合成中失效后，重新挑一个可用的代理。

    挑到新代理就恢复走代理；依然没有可用代理就保持直连。
    """
    global PROXY, _PROXY_DISABLED
    chosen = _pick_working_proxy()
    with _PROXY_STATE_LOCK:
        if chosen:
            PROXY = chosen
            _PROXY_DISABLED = False
            if VERBOSE:
                sys.stderr.write("[proxy] 已切换到代理：{}\n".format(chosen))
        else:
            _PROXY_DISABLED = True
            if VERBOSE:
                sys.stderr.write("[proxy] 未找到其他可用代理，继续直连\n")


def _demote_proxy(proxy: Optional[str]) -> None:
    """代理在真实合成中失败时的处置。

    只自动摘除「探测出来的」代理：显式 --proxy 是用户的明确选择，
    仍然保留，只在单次请求内回退直连。

    摘除后会在后台重新探测其他代理；探到就把通道切回去，
    探不到就保持直连——直连可用总比整条链路瘫掉好。
    """
    global _PROXY_DISABLED
    if not proxy or _PROXY_EXPLICIT:
        return
    with _PROXY_STATE_LOCK:
        if _PROXY_DISABLED:
            return
        _PROXY_DISABLED = True
    if VERBOSE:
        sys.stderr.write(
            "[proxy] {} 合成失败，暂时改用直连并重新探测其他代理\n".format(proxy)
        )
    threading.Thread(target=_reprobe_proxy_background, name="proxy-reprobe", daemon=True).start()


def resolve_proxy() -> Optional[str]:
    """返回本次进程使用的代理地址，None 表示直连。

    若后台探测尚未完成，最多等待 _PROXY_WAIT_MAX 秒；超时则先用直连，
    让首次合成不至于被代理探测完全阻塞（后台线程随后会纠正结果）。

    若此前判定代理失效（_PROXY_DISABLED），返回 None 走直连，
    直到后台重新探测到可用代理为止。
    """
    global PROXY, _PROXY_RESOLVED
    if not _PROXY_RESOLVED:
        _PROXY_EVENT.wait(timeout=_PROXY_WAIT_MAX)
    if _PROXY_DISABLED:
        return None
    return PROXY


def start_proxy_probe() -> None:
    """启动后台代理探测线程（服务启动时调用，不阻塞启动）。"""
    if _PROXY_RESOLVED:
        return
    thread = threading.Thread(target=_probe_proxy_background, name="proxy-probe", daemon=True)
    thread.start()



def set_proxy(value: Optional[str]) -> None:
    """显式设置代理（--proxy / 环境变量），覆盖自动探测结果。

    传入 none / off / direct / 直连 表示强制直连。

    显式指定的代理会被标记为「用户选择」，即使运行中失效也不会被自动摘除，
    只在单次请求内回退直连——尊重用户的显式意图。
    """
    global PROXY, _PROXY_RESOLVED, _PROXY_DISABLED, _PROXY_EXPLICIT
    if value:
        value = value.strip()
        if value.lower() in ("none", "off", "direct", "直连", "0", "false"):
            value = None
        elif not value.startswith(("http://", "https://", "socks5://", "socks5h://")):
            value = "http://" + value
    with _PROXY_STATE_LOCK:
        PROXY = value or None
        _PROXY_RESOLVED = True
        _PROXY_DISABLED = False
        _PROXY_EXPLICIT = True
    _PROXY_EVENT.set()


# 仅作为音色列表接口暂时不可用时的兜底，不参与合成。
FALLBACK_VOICES = [
    {"shortName": "zh-CN-XiaoxiaoNeural", "gender": "Female", "locale": "zh-CN", "personalities": ["Warm"]},
    {"shortName": "zh-CN-YunxiNeural", "gender": "Male", "locale": "zh-CN", "personalities": ["Lively"]},
    {"shortName": "zh-CN-XiaoyiNeural", "gender": "Female", "locale": "zh-CN", "personalities": ["Lively"]},
    {"shortName": "zh-CN-YunjianNeural", "gender": "Male", "locale": "zh-CN", "personalities": ["Passion"]},
    {"shortName": "zh-CN-YunyangNeural", "gender": "Male", "locale": "zh-CN", "personalities": ["Professional"]},
    {"shortName": "en-US-AriaNeural", "gender": "Female", "locale": "en-US", "personalities": ["Positive", "Confident"]},
    {"shortName": "en-US-AndrewNeural", "gender": "Male", "locale": "en-US", "personalities": ["Warm", "Confident"]},
    {"shortName": "en-US-AvaMultilingualNeural", "gender": "Female", "locale": "en-US", "personalities": ["Expressive"]},
    {"shortName": "en-US-EmmaMultilingualNeural", "gender": "Female", "locale": "en-US", "personalities": ["Cheerful"]},
    {"shortName": "en-GB-SoniaNeural", "gender": "Female", "locale": "en-GB", "personalities": ["Friendly"]},
    {"shortName": "en-GB-RyanNeural", "gender": "Male", "locale": "en-GB", "personalities": ["Friendly"]},
]


# ---------------------------------------------------------------------------
# 缓存
# ---------------------------------------------------------------------------
class TTSCache:
    """线程安全的音频 LRU 缓存，限制条目数与总字节数。"""

    def __init__(self, max_entries: int = 64, max_bytes: int = 24 * 1024 * 1024) -> None:
        self._data: "OrderedDict[str, bytes]" = OrderedDict()
        self._bytes = 0
        self._max_entries = max_entries
        self._max_bytes = max_bytes
        self._lock = threading.Lock()

    def get(self, key: str) -> Optional[bytes]:
        with self._lock:
            value = self._data.get(key)
            if value is None:
                return None
            self._data.move_to_end(key)
            return value

    def put(self, key: str, value: bytes) -> None:
        if len(value) > self._max_bytes:
            return
        with self._lock:
            old = self._data.pop(key, None)
            if old is not None:
                self._bytes -= len(old)
            self._data[key] = value
            self._bytes += len(value)
            while len(self._data) > self._max_entries or self._bytes > self._max_bytes:
                _, dropped = self._data.popitem(last=False)
                self._bytes -= len(dropped)

    def stats(self) -> Dict[str, int]:
        with self._lock:
            return {"entries": len(self._data), "bytes": self._bytes}


class _VoiceFetch:
    """一次音色列表抓取的结果句柄，供并发请求共享。"""

    __slots__ = ("event", "voices", "error")

    def __init__(self) -> None:
        self.event = threading.Event()
        self.voices: Optional[Tuple[list, bool]] = None
        self.error: Optional[BaseException] = None


class VoiceCache:
    """音色列表缓存，避免每次打开设置都访问网络。

    并发请求合并：多个请求同时问「音色列表」时，只发一次网络请求，
    其余等待同一个结果（与音频合成的合并策略一致）。
    """

    def __init__(self, ttl_seconds: int = 6 * 3600) -> None:
        self._ttl = ttl_seconds
        self._data: Optional[Tuple[float, list]] = None
        self._lock = threading.Lock()
        self._inflight: Optional[_VoiceFetch] = None

    def get(self, refresh: bool = False) -> Optional[Tuple[list, bool]]:
        """取音色列表。

        并发请求会合并成一次网络抓取；若这次抓取失败，等待者会依次接手重试
        （最多两轮），避免「一次网络抖动让所有并发请求一起退化到兜底列表」。
        """
        for _attempt in range(2):
            with self._lock:
                if not refresh and self._data is not None and time.time() - self._data[0] < self._ttl:
                    return list(self._data[1]), False
                # 已有请求在取音色：直接等它的结果，不重复打网络
                if self._inflight is not None:
                    waiter = self._inflight
                    owner = False
                else:
                    waiter = _VoiceFetch()
                    self._inflight = waiter
                    owner = True

            if not owner:
                waiter.event.wait(timeout=30)
                if waiter.voices is not None:
                    return list(waiter.voices[0]), waiter.voices[1]
                # 前一个抓取失败了：轮到自己接手再试一次
                continue

            try:
                result = self._fetch(waiter)
            except Exception as exc:
                waiter.error = exc
                if VERBOSE:
                    sys.stderr.write("[voices] fallback: {}\n".format(exc))
                result = self._fallback()
            finally:
                with self._lock:
                    if self._inflight is waiter:
                        self._inflight = None
                waiter.event.set()
            return result
        return self._fallback()

    def _fetch(self, waiter: _VoiceFetch) -> Tuple[list, bool]:
        proxy = resolve_proxy()

        async def _list(target_proxy: Optional[str]) -> list:
            connector = await ASYNC._connector_for(target_proxy)
            return await edge_tts.list_voices(connector=connector, proxy=target_proxy)

        try:
            raw = ASYNC.run(lambda: _with_timeout(_list(proxy), 25), timeout=28)
        except Exception as exc:
            # 走代理失败时用直连再试一次：代理端口通 ≠ 能真正转发请求。
            if proxy and _is_network_error(exc):
                _demote_proxy(proxy)
                raw = ASYNC.run(lambda: _with_timeout(_list(None), 25), timeout=28)
            else:
                raise
        voices = []
        for item in raw:
            voices.append(
                {
                    "shortName": item.get("ShortName", ""),
                    "gender": item.get("Gender", ""),
                    "locale": item.get("Locale", ""),
                    "friendlyName": item.get("FriendlyName", ""),
                    "personalities": (item.get("VoiceTag") or {}).get("VoicePersonalities") or [],
                }
            )
        voices = [v for v in voices if v["shortName"]]
        if not voices:
            raise RuntimeError("empty voice list")
        with self._lock:
            self._data = (time.time(), voices)
        waiter.voices = (list(voices), True)
        return list(voices), True

    def _fallback(self) -> Tuple[list, bool]:
        """网络失败时退回兜底或旧缓存。"""
        with self._lock:
            if self._data is not None:
                return list(self._data[1]), False
        return [dict(v) for v in FALLBACK_VOICES], False

    def count(self) -> int:
        with self._lock:
            return len(self._data[1]) if self._data else 0


TTS_CACHE = TTSCache()
VOICE_CACHE = VoiceCache()


# ---------------------------------------------------------------------------
# 共享异步运行时
# ---------------------------------------------------------------------------
# 之前的做法是每个合成请求各自 asyncio.run()：每次都新建 event loop、
# 新建 aiohttp 连接器，DNS 解析结果无法在请求之间复用。
# 改为「一个后台事件循环 + 按代理分组共享连接器」之后：
#   - DNS 解析走连接器缓存（speech.platform.bing.com 只解析一次）；
#   - 事件循环只建一次，省去每请求的 loop 创建与销毁；
#   - 所有 aiohttp 回调集中在一个线程，减少 GIL 竞争与跨线程唤醒开销。
class AsyncRuntime:
    """单例：后台事件循环 + 共享 aiohttp 连接器（按代理分组）。"""

    def __init__(self) -> None:
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._thread: Optional[threading.Thread] = None
        self._connectors: Dict[str, Any] = {}
        self._lock = threading.Lock()

    # -- 生命周期 ----------------------------------------------------------
    def _ensure_loop(self) -> asyncio.AbstractEventLoop:
        with self._lock:
            if self._loop is not None:
                return self._loop
            loop = asyncio.new_event_loop()
            self._loop = loop
            thread = threading.Thread(target=self._run_loop, args=(loop,), name="tts-async", daemon=True)
            thread.start()
            self._thread = thread
            return loop

    @staticmethod
    def _run_loop(loop: asyncio.AbstractEventLoop) -> None:
        asyncio.set_event_loop(loop)
        try:
            loop.run_forever()
        finally:
            try:
                loop.run_until_complete(loop.shutdown_asyncgens())
            except Exception:
                pass
            loop.close()

    def shutdown(self) -> None:
        with self._lock:
            loop = self._loop
            self._loop = None
            self._thread = None
            self._connectors = {}
        if loop is not None:
            try:
                loop.call_soon_threadsafe(loop.stop)
            except RuntimeError:
                pass

    # -- 连接器 ------------------------------------------------------------
    async def _connector_for(self, proxy: Optional[str]) -> Any:
        """按代理取（或建）共享连接器。

        代理变了必须换连接器：连接池里的连接是连到某个代理的，
        复用旧代理的连接会导致请求走错通道。
        """
        import aiohttp

        key = proxy or ""
        connector = self._connectors.get(key)
        if connector is not None and not connector.closed:
            return connector
        connector = aiohttp.TCPConnector(
            limit=MAX_CONCURRENT_SYNTH * 2,
            limit_per_host=MAX_CONCURRENT_SYNTH * 2,
            ttl_dns_cache=300,
            use_dns_cache=True,
            enable_cleanup_closed=True,
        )
        self._connectors[key] = connector
        return connector

    # -- 对外接口 ----------------------------------------------------------
    def run(self, factory: Any, timeout: float) -> Any:
        """在共享事件循环上执行一个协程工厂，超时则取消。

        factory 是一个无参可调用对象，返回待执行的协程；
        把它放在循环内构造，可以确保协程在正确的事件循环里创建。
        """
        loop = self._ensure_loop()
        future = asyncio.run_coroutine_threadsafe(self._guarded(factory), loop)
        try:
            return future.result(timeout=timeout)
        except BaseException:
            future.cancel()
            raise

    @staticmethod
    async def _guarded(factory: Any) -> Any:
        return await factory()


ASYNC = AsyncRuntime()


# ---------------------------------------------------------------------------
# 业务逻辑
# ---------------------------------------------------------------------------
async def _with_timeout(coro: Any, seconds: float) -> Any:
    return await asyncio.wait_for(coro, timeout=seconds)


async def _synthesize_async(text: str, voice: str, rate: str, pitch: str, proxy: Optional[str]) -> bytes:
    connector = await ASYNC._connector_for(proxy)
    communicate = edge_tts.Communicate(
        text,
        voice,
        rate=rate,
        pitch=pitch,
        proxy=proxy,
        connector=connector,
        # edge_tts 默认 connect_timeout=10 + max_retries=2：死代理要耗 20 多秒才报错，
        # 期间用户干等。收紧到 6 秒 / 不重试，让「代理失效 → 改走直连」更快发生。
        connect_timeout=PROXY_CONNECT_TIMEOUT if proxy else DIRECT_CONNECT_TIMEOUT,
        max_retries=1,
    )
    buffer = bytearray()
    async for chunk in communicate.stream():
        if chunk.get("type") == "audio" and chunk.get("data"):
            buffer.extend(chunk["data"])
    return bytes(buffer)


def _is_network_error(exc: BaseException) -> bool:
    """判断异常是否属于「链路/网络」类错误（值得换通道重试）。"""
    lowered = (type(exc).__name__ + " " + str(exc)).lower()
    return any(
        token in lowered
        for token in (
            "timeout", "connect", "proxy", "dns", "ssl", "socket", "reset", "refused", "unreachable",
        )
    )


def synthesize(text: str, voice: str, rate: str, pitch: str) -> bytes:
    """调用 Edge TTS 合成音频。

    自愈策略（按顺序）：
    1. 走当前选定的通道（代理优先）合成；
    2. 若是网络类错误且当时走了代理 → 立刻用直连重试一次
       （代理端口还开着不代表能真正转发长连接，直连常常反而可用）；
    3. 直连也不行 → 按原逻辑再做一次整体重试，覆盖瞬时抖动。

    代理失败时会通知代理管理器摘除该代理，后台重新探测可用通道。
    """
    last_error: Optional[BaseException] = None

    for attempt in range(2):
        proxy = resolve_proxy()
        try:
            # 走代理时整体超时给得更短：代理端口通不代表能真正转发，
            # 卡死时要尽快切回直连，而不是让用户干等 20 多秒。
            budget = PROXY_SYNTH_TIMEOUT if proxy else SYNTH_TIMEOUT
            audio = ASYNC.run(
                lambda: _with_timeout(_synthesize_async(text, voice, rate, pitch, proxy), budget),
                timeout=budget + 3,
            )
            if audio:
                return audio
            last_error = RuntimeError("No audio was received.")
        except Exception as exc:  # noqa: BLE001 - 统一交给上层 friendly_tts_error 映射
            last_error = exc
            lowered = (type(exc).__name__ + " " + str(exc)).lower()
            # 明显的参数 / 音色错误不重试，避免无意义等待
            if any(token in lowered for token in ("invalid", "unsupported", "not found", "400")):
                break
            # 走了代理却因网络失败：摘除代理并立刻用直连再试一次。
            # 这一步是可用性的关键：代理「端口通」不等于「能转发长连接」。
            if proxy and _is_network_error(exc):
                _demote_proxy(proxy)
                try:
                    audio = ASYNC.run(
                        lambda: _with_timeout(_synthesize_async(text, voice, rate, pitch, None), SYNTH_TIMEOUT),
                        timeout=SYNTH_TIMEOUT + 3,
                    )
                    if audio:
                        return audio
                    last_error = RuntimeError("No audio was received.")
                except Exception as direct_exc:  # noqa: BLE001
                    last_error = direct_exc
        if attempt < 1:
            time.sleep(0.45)
    if last_error is not None:
        raise last_error
    raise RuntimeError("No audio was received.")


def normalize_rate(value: Any) -> str:
    if value in (None, ""):
        return "+0%"
    match = RATE_RE.match(str(value).strip())
    if not match:
        raise ValueError("语速格式应为 +0%、-20% 或 +50%")
    amount = int(match.group(2)) * (-1 if match.group(1) == "-" else 1)
    if amount < -90 or amount > 100:
        raise ValueError("语速需在 -90% 到 +100% 之间")
    return "{:+d}%".format(amount)


def normalize_pitch(value: Any) -> str:
    if value in (None, ""):
        return "+0Hz"
    match = PITCH_RE.match(str(value).strip())
    if not match:
        raise ValueError("音调格式应为 +0Hz 或 -5Hz")
    amount = int(match.group(2)) * (-1 if match.group(1) == "-" else 1)
    if amount < -50 or amount > 50:
        raise ValueError("音调需在 -50Hz 到 +50Hz 之间")
    return "{:+d}Hz".format(amount)


def sanitize_text(value: Any) -> str:
    if not isinstance(value, str):
        raise ValueError("text 必须是字符串")
    text = CONTROL_RE.sub(" ", value).strip()
    if not text:
        raise ValueError("朗读文本不能为空")
    if len(text) > MAX_TEXT_CHARS:
        raise ValueError("单次朗读文本不能超过 {} 个字符".format(MAX_TEXT_CHARS))
    if not SPEECH_CONTENT_RE.search(text):
        raise ValueError("文本中没有可朗读的内容")
    return text


def cache_key(text: str, voice: str, rate: str, pitch: str) -> str:
    raw = "|".join((voice, rate, pitch, text)).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


class _InFlight:
    """同 key 并发请求的合并句柄：首个请求负责合成，其余请求等待并复用结果。"""

    __slots__ = ("event", "audio", "error")

    def __init__(self) -> None:
        self.event = threading.Event()
        self.audio: Optional[bytes] = None
        self.error: Optional[BaseException] = None


def synthesize_coalesced(key: str, text: str, voice: str, rate: str, pitch: str) -> Tuple[bytes, bool]:
    """合成音频，返回 (音频, 是否命中缓存)。

    - 命中内存缓存直接返回；
    - 同一 key 的并发请求只真正合成一次（预朗诵与播放同时要同一段时不会重复打接口）；
    - 同时合成数量受 MAX_CONCURRENT_SYNTH 限制，避免并发过高被微软限流。
    """
    cached = TTS_CACHE.get(key)
    if cached is not None:
        return cached, True

    with _INFLIGHT_LOCK:
        entry = _INFLIGHT.get(key)
        owner = entry is None
        if owner:
            entry = _InFlight()
            _INFLIGHT[key] = entry

    assert entry is not None
    if not owner:
        if not entry.event.wait(timeout=75):
            raise RuntimeError("语音合成排队超时，请稍后重试")
        if entry.error is not None:
            raise entry.error
        if entry.audio:
            return entry.audio, True
        raise RuntimeError("No audio was received.")

    try:
        with _SYNTH_SEMAPHORE:
            audio = synthesize(text, voice, rate, pitch)
        if not audio:
            raise RuntimeError("No audio was received.")
        TTS_CACHE.put(key, audio)
        entry.audio = audio
        return audio, False
    except BaseException as exc:  # noqa: BLE001 - 交给上层统一映射成中文提示
        entry.error = exc
        raise
    finally:
        # 先唤醒等待者、再移出登记表：这样在「唤醒」与「移出」之间到达的新请求
        # 仍能挂到同一个句柄上直接复用结果，而不是又合成一遍。
        entry.event.set()
        with _INFLIGHT_LOCK:
            _INFLIGHT.pop(key, None)


def friendly_tts_error(exc: BaseException) -> Tuple[str, str]:
    """返回 (错误代码, 面向用户的中文说明)。"""
    if isinstance(exc, asyncio.TimeoutError):
        return "TTS_TIMEOUT", "语音合成超时，请检查网络后重试"
    name = type(exc).__name__
    message = str(exc)
    lowered = (name + " " + message).lower()
    if "noaudio" in lowered or "no audio" in lowered:
        return "TTS_NO_AUDIO", "微软朗读服务没有返回音频，请更换音色或稍后重试"
    if "connect" in lowered or "timeout" in lowered or "dns" in lowered or "ssl" in lowered or "proxy" in lowered:
        return "TTS_NETWORK", "无法连接微软 Edge 朗读服务，请检查网络后重试"
    if "403" in lowered or "401" in lowered or "forbidden" in lowered:
        return "TTS_BLOCKED", "朗读服务拒绝了请求（可能因网络或服务策略变化），请稍后重试或更新 edge-tts"
    return "TTS_FAILED", "语音合成失败：{}".format((message or name)[:160])


# ---------------------------------------------------------------------------
# HTTP 层
# ---------------------------------------------------------------------------
class BridgeHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "ShengyiVoiceBridge/" + VERSION
    sys_version = ""
    timeout = SOCKET_TIMEOUT_SECONDS
    # 关闭 Nagle 算法：/health 这类小响应会被拆成多个 TCP 段，
    # 开着 Nagle 会为了凑满 MSS 而多等一个 RTT（实测可差几毫秒）。
    disable_nagle_algorithm = True

    # -- 基础工具 ----------------------------------------------------------
    def log_message(self, fmt: str, *args: Any) -> None:
        if VERBOSE:
            sys.stderr.write("[{}] {}\n".format(self.log_date_time_string(), fmt % args))

    def _host_ok(self) -> bool:
        host = (self.headers.get("Host") or "").strip().lower()
        hostname = host.split(":")[0].strip("[]")
        return hostname in ("127.0.0.1", "localhost", "::1")

    def _origin(self) -> Optional[str]:
        origin = self.headers.get("Origin")
        return origin.strip() if origin else None

    def _origin_allowed(self, origin: Optional[str]) -> bool:
        # 允许扩展页面（chrome-extension://）与无 Origin 的本机工具（curl 等）；
        # 拒绝普通网页的跨域调用，避免任意网站驱动本机合成服务。
        if origin is None:
            return True
        for prefix in ("chrome-extension://", "extension://"):
            if origin.startswith(prefix):
                if not ALLOWED_EXTENSIONS:
                    return True
                return origin[len(prefix):].strip().lower() in ALLOWED_EXTENSIONS
        return False

    def _cors_headers(self, origin: Optional[str]) -> None:
        if origin:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Max-Age", "600")

    def _send_json(self, status: int, payload: Dict[str, Any], origin: Optional[str] = None) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self._cors_headers(origin)
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _error(self, status: int, code: str, message: str, origin: Optional[str] = None) -> None:
        self._send_json(status, {"ok": False, "error": code, "message": message}, origin)

    def _base_headers(self) -> bool:
        """校验 Host / Origin，返回是否可继续。"""
        if not self._host_ok():
            self._send_json(403, {"ok": False, "error": "FORBIDDEN_HOST", "message": "仅允许通过 127.0.0.1 或 localhost 访问"})
            return False
        origin = self._origin()
        if not self._origin_allowed(origin):
            self._error(403, "FORBIDDEN_ORIGIN", "此服务只接受浏览器扩展或本机工具的请求", None)
            return False
        return True

    def _origin_ok(self) -> Optional[str]:
        origin = self._origin()
        return origin if self._origin_allowed(origin) else None

    # -- 路由 --------------------------------------------------------------
    def do_OPTIONS(self) -> None:  # noqa: N802
        origin = self._origin()
        if not self._host_ok() or not self._origin_allowed(origin):
            self._error(403, "FORBIDDEN_ORIGIN", "跨域来源不被允许", None)
            return
        self.send_response(204)
        self.send_header("Content-Length", "0")
        self._cors_headers(origin)
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        if not self._base_headers():
            return
        origin = self._origin_ok()
        path = self.path.split("?", 1)[0]
        if path == "/health":
            stats = TTS_CACHE.stats()
            self._send_json(
                200,
                {
                    "ok": True,
                    "service": "shengyi-tts-bridge",
                    "version": VERSION,
                    "edge_tts": _EDGE_TTS_VERSION,
                    "python": sys.version.split()[0],
                    "mode": "standalone" if IS_FROZEN else "source",
                    "port": PORT,
                    "uptime_s": round(time.time() - STARTED_AT, 1),
                    "cache": stats,
                    "voices_cached": VOICE_CACHE.count(),
                },
                origin,
            )
            return
        if path == "/voices":
            refresh = "refresh=1" in self.path or "refresh=true" in self.path
            started = time.time()
            voices, fresh = VOICE_CACHE.get(refresh=refresh)
            payload: Dict[str, Any] = {
                "ok": True,
                "count": len(voices),
                "source": "live" if fresh else "fallback",
                "elapsed_ms": int((time.time() - started) * 1000),
                "voices": voices,
            }
            if not fresh:
                payload["warning"] = "未能从微软服务获取最新音色列表，已返回内置常用音色"
            self._send_json(200, payload, origin)
            return
        if path == "/":
            self._send_json(
                200,
                {
                    "ok": True,
                    "service": "shengyi-tts-bridge",
                    "version": VERSION,
                    "endpoints": ["GET /health", "GET /voices", "POST /synthesize"],
                },
                origin,
            )
            return
        self._error(404, "NOT_FOUND", "接口不存在", origin)

    def do_POST(self) -> None:  # noqa: N802
        origin = self._origin_ok() if self._origin_allowed(self._origin()) else None
        if not self._base_headers():
            return
        path = self.path.split("?", 1)[0]
        if path != "/synthesize":
            self._error(404, "NOT_FOUND", "接口不存在", origin)
            return
        try:
            length = int(self.headers.get("Content-Length") or "0")
        except ValueError:
            length = -1
        if length <= 0:
            self._error(400, "EMPTY_BODY", "请求体不能为空", origin)
            return
        if length > MAX_BODY_BYTES:
            self._error(413, "BODY_TOO_LARGE", "请求体过大", origin)
            return
        try:
            raw = self.rfile.read(length)
            payload = json.loads(raw.decode("utf-8"))
            if not isinstance(payload, dict):
                raise ValueError("JSON 必须是对象")
        except Exception:
            self._error(400, "INVALID_JSON", "请求体不是合法的 JSON", origin)
            return

        text = ""
        try:
            text = sanitize_text(payload.get("text"))
            voice = str(payload.get("voice") or "").strip()
            if not VOICE_RE.match(voice):
                raise ValueError("音色名称格式不正确")
            rate = normalize_rate(payload.get("rate"))
            pitch = normalize_pitch(payload.get("pitch"))
        except ValueError as exc:
            self._error(400, "INVALID_PARAM", str(exc), origin)
            return

        key = cache_key(text, voice, rate, pitch)
        started = time.time()
        try:
            audio, cache_hit = synthesize_coalesced(key, text, voice, rate, pitch)
        except Exception as exc:
            if VERBOSE:
                traceback.print_exc()
            code, message = friendly_tts_error(exc)
            status = 504 if code == "TTS_TIMEOUT" else 502
            if code == "TTS_TIMEOUT":
                message = "语音合成超时，请检查网络后重试"
            self._error(status, code, message, origin)
            return

        if VERBOSE:
            sys.stderr.write(
                "[synth] {} chars voice={} rate={} -> {} bytes in {:.0f} ms ({})\n".format(
                    len(text), voice, rate, len(audio), (time.time() - started) * 1000,
                    "HIT" if cache_hit else "MISS",
                )
            )
        self._send_audio(audio, origin, "HIT" if cache_hit else "MISS")

    def _send_audio(self, audio: bytes, origin: Optional[str], cache_state: str) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "audio/mpeg")
        self.send_header("Content-Length", str(len(audio)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Cache", cache_state)
        self._cors_headers(origin)
        self.end_headers()
        try:
            self.wfile.write(audio)
        except (BrokenPipeError, ConnectionResetError):
            pass


class BridgeServer(ThreadingHTTPServer):
    """有界线程池的 HTTP 服务器。

    标准库的 ThreadingHTTPServer 是「一个连接一个线程」且不设上限：
    HTTP/1.1 keep-alive 会让线程随连接长期驻留，连接一多就无限增长。
    这里改成固定大小的线程池，超出的连接排队等待空闲线程。
    """

    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        self._max_workers = int(kwargs.pop("max_workers", MAX_HTTP_WORKERS))
        self._jobs: "queue.Queue[Optional[Tuple[Any, Any]]]" = queue.Queue()
        self._workers: list[threading.Thread] = []
        self._started = False
        super().__init__(*args, **kwargs)
        self.timeout = SOCKET_TIMEOUT_SECONDS

    # -- 线程池 ------------------------------------------------------------
    def _ensure_pool(self) -> None:
        if self._started:
            return
        self._started = True
        for index in range(self._max_workers):
            worker = threading.Thread(target=self._worker_loop, name="bridge-http-{}".format(index), daemon=True)
            worker.start()
            self._workers.append(worker)

    def _worker_loop(self) -> None:
        while True:
            item = self._jobs.get()
            if item is None:
                return
            request, client_address = item
            try:
                self.finish_request(request, client_address)
            except Exception:
                self.handle_error(request, client_address)
            finally:
                self.shutdown_request(request)

    def process_request(self, request: Any, client_address: Any) -> None:
        # 覆写标准实现：不再「每连接起一个线程」，改为投递到固定线程池。
        self._ensure_pool()
        self._jobs.put((request, client_address))

    def server_close(self) -> None:
        super().server_close()
        for _ in self._workers:
            self._jobs.put(None)
        self._workers = []


# ---------------------------------------------------------------------------
# 启动
# ---------------------------------------------------------------------------
def print_banner(host: str, port: int) -> None:
    print("")
    print("  声译 · Edge TTS 语音桥 v{}".format(VERSION))
    print("  ------------------------------------------------")
    print("  地址    http://{}:{}".format(host, port))
    print("  依赖    edge-tts {}".format(_EDGE_TTS_VERSION))
    if IS_FROZEN:
        print("  形态    单文件版（无需安装 Python）")
    else:
        print("  形态    源码版（Python {}）".format(sys.version.split()[0]))
    print("  代理    {}".format(PROXY or "直连"))
    print("  范围    仅监听本机，供「声译」Chrome 扩展调用")
    print("  停止    按 Ctrl+C")
    print("  保持此窗口开启，回到 Chrome 侧边栏即可开始朗读。")
    print("", flush=True)


def main(argv: Optional[list] = None) -> int:
    global VERBOSE, PORT
    parser = argparse.ArgumentParser(description="声译 Edge TTS 本地语音桥")
    parser.add_argument("--host", default=DEFAULT_HOST, help="监听地址（默认 127.0.0.1，不建议修改）")
    parser.add_argument("--port", type=int, default=int(os.environ.get("SHENGYI_TTS_PORT", DEFAULT_PORT)), help="监听端口（默认 8765）")
    parser.add_argument("--verbose", action="store_true", help="输出每次合成与请求日志")
    parser.add_argument(
        "--proxy",
        default=None,
        help="合成用代理，如 http://127.0.0.1:7890；默认自动探测系统代理，直连可传 none",
    )
    parser.add_argument("--version", action="store_true", help="打印版本后退出")
    args = parser.parse_args(argv)

    if args.version:
        shape = "standalone" if IS_FROZEN else "source"
        print(
            "shengyi-tts-bridge {} (edge-tts {}, {}, python {})".format(
                VERSION, _EDGE_TTS_VERSION, shape, sys.version.split()[0]
            )
        )
        return 0

    VERBOSE = bool(args.verbose)
    PORT = args.port

    # 代理：--proxy none 表示强制直连；--proxy <地址> 表示指定；未给则自动探测。
    if args.proxy is not None and args.proxy.strip().lower() in ("none", "off", "direct", "直连"):
        set_proxy(None)
    elif args.proxy:
        set_proxy(args.proxy)
    else:
        # 代理探测放到后台线程：完整合成验证一次要 2~15 秒，
        # 放在启动路径上会让「启动语音桥」看起来像卡住了。
        start_proxy_probe()
    if args.host not in ("127.0.0.1", "localhost"):
        sys.stderr.write("[声译] 为安全起见，只允许监听 127.0.0.1 或 localhost。\n")
        return 2

    try:
        server = BridgeServer((args.host, PORT), BridgeHandler)
    except OSError as exc:
        if getattr(exc, "errno", None) in (48, 98, 10048):
            restart_hint = (
                "shengyi-tts-bridge --port 8766"
                if IS_FROZEN
                else "python3 bridge/server.py --port 8766"
            )
            sys.stderr.write(
                "\n[声译] 端口 {} 已被占用：可能语音桥已经在运行。\n"
                "  可在终端执行  curl http://127.0.0.1:{}/health  检查；\n"
                "  或换端口启动：{}（并在扩展设置里同步修改地址）。\n\n".format(PORT, PORT, restart_hint)
            )
            return 1
        raise

    print_banner(args.host, PORT)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[声译] 语音桥已停止。")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
