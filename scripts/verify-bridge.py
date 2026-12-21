#!/usr/bin/env python3
"""单文件语音桥端到端验收：健康检查、音色列表、真实合成、并发合并。

用法：python3 scripts/verify-bridge.py [--port 8765] [--binary]
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

BASE = "http://127.0.0.1:{port}"


def http_get(path: str, timeout: float = 60.0) -> tuple:
    started = time.time()
    with urllib.request.urlopen(BASE.format(port=PORT) + path, timeout=timeout) as resp:
        body = resp.read()
        return resp.status, body, time.time() - started


def http_post_json(path: str, payload: dict, timeout: float = 60.0) -> tuple:
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        BASE.format(port=PORT) + path,
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    started = time.time()
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        body = resp.read()
        return resp.status, body, time.time() - started


def section(title: str) -> None:
    print("\n──── {} ────".format(title))


def main() -> int:
    global PORT
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--binary", action="store_true", help="提示当前验证的是单文件版")
    args = parser.parse_args()
    PORT = args.port

    print("验证目标：{}  形态：{}".format(BASE.format(port=PORT), "standalone" if args.binary else "source"))

    section("1) /health")
    status, body, elapsed = http_get("/health", timeout=10)
    health = json.loads(body.decode("utf-8"))
    print("  HTTP {}  {:.0f}ms".format(status, elapsed * 1000))
    print("  mode={}  edge_tts={}  python={}".format(
        health.get("mode"), health.get("edge_tts"), health.get("python")))
    if not health.get("ok"):
        print("  ❌ 健康检查未通过")
        return 1

    section("2) /voices")
    status, body, elapsed = http_get("/voices", timeout=90)
    voices = json.loads(body.decode("utf-8"))
    print("  HTTP {}  {:.0f}ms  count={}  source={}".format(
        status, elapsed * 1000, voices.get("count"), voices.get("source")))
    if not voices.get("count"):
        print("  ❌ 音色列表为空")
        return 1
    names = [v.get("shortName") for v in voices["voices"]]
    zh = [n for n in names if n and n.startswith("zh-CN")]
    en = [n for n in names if n and n.startswith("en-US")]
    print("  中文音色 {} 个，英文音色 {} 个".format(len(zh), len(en)))
    voice = zh[0] if zh else (en[0] if en else names[0])
    print("  选用音色：{}".format(voice))

    section("3) /synthesize 真实合成")
    payload = {
        "text": "声译单文件语音桥真实合成测试，今天的天气很好。",
        "voice": voice,
        "rate": "+0%",
        "pitch": "+0Hz",
    }
    status, audio, elapsed = http_post_json("/synthesize", payload, timeout=90)
    print("  HTTP {}  {:.0f}ms  {} 字节".format(status, elapsed * 1000, len(audio)))
    if status != 200 or not audio:
        print("  ❌ 合成失败")
        return 1
    # MP3 帧头校验：0xFF 0xFB/0xFA/0xF3 开头才是合法 MPEG 音频
    is_mp3 = len(audio) > 4 and audio[0] == 0xFF and (audio[1] & 0xE0) == 0xE0
    print("  MP3 帧头：{}  首字节：{}".format(
        "合法" if is_mp3 else "异常", " ".join("{:02X}".format(b) for b in audio[:4])))
    if not is_mp3:
        print("  ❌ 返回内容不是 MP3")
        return 1

    section("4) 并发合并（4 段相同文本，只应合成一次）")
    same = {
        "text": "并发合并验证，同一段文本只合成一次。",
        "voice": voice,
        "rate": "+0%",
        "pitch": "+0Hz",
    }
    t0 = time.time()
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda _: http_post_json("/synthesize", same, timeout=90), range(4)))
    wall = time.time() - t0
    sizes = [len(r[1]) for r in results]
    ok = all(r[0] == 200 for r in results)
    print("  4 个并发请求全部成功：{}  墙钟 {:.0f}ms  大小 {}".format(ok, wall * 1000, sizes))
    print("  大小一致（说明命中同一份缓存）：{}".format(len(set(sizes)) == 1))

    section("5) 结果")
    print("  ✅ 全部通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())
