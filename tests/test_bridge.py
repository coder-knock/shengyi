"""声译 · 本地语音桥单元 / 回环 HTTP 测试（不访问微软服务，使用假合成器）。

运行：
    python3 tests/test_bridge.py -v
"""
import http.client
import io
import importlib.util
from unittest.mock import patch
import json
import pathlib
import sys
import threading
import time
import unittest
import urllib.error
import urllib.request

MEMORY = "--memory" in sys.argv
if MEMORY:
    sys.argv.remove("--memory")

ROOT = pathlib.Path(__file__).resolve().parent.parent
SPEC = importlib.util.spec_from_file_location("shengyi_bridge", ROOT / "bridge" / "server.py")
bridge = importlib.util.module_from_spec(SPEC)
sys.modules["shengyi_bridge"] = bridge
SPEC.loader.exec_module(bridge)


class BridgeUnitTests(unittest.TestCase):
    def test_normalize_rate(self):
        self.assertEqual(bridge.normalize_rate(None), "+0%")
        self.assertEqual(bridge.normalize_rate("0%"), "+0%")
        self.assertEqual(bridge.normalize_rate("-20%"), "-20%")
        self.assertEqual(bridge.normalize_rate("+100%"), "+100%")
        self.assertEqual(bridge.normalize_rate("15%"), "+15%")
        for bad in ("fast", "+101%", "-91%", "+10"):
            with self.assertRaises(ValueError):
                bridge.normalize_rate(bad)

    def test_normalize_pitch(self):
        self.assertEqual(bridge.normalize_pitch(None), "+0Hz")
        self.assertEqual(bridge.normalize_pitch("-5Hz"), "-5Hz")
        self.assertEqual(bridge.normalize_pitch("10Hz"), "+10Hz")
        for bad in ("high", "+51Hz", "-51Hz"):
            with self.assertRaises(ValueError):
                bridge.normalize_pitch(bad)

    def test_sanitize_text(self):
        self.assertEqual(bridge.sanitize_text("  你好，世界。 \n"), "你好，世界。")
        self.assertEqual(bridge.sanitize_text("Hello\x00world"), "Hello world")
        for bad in ("", "   ", "——……！！", "x" * (bridge.MAX_TEXT_CHARS + 1), 123, None):
            with self.assertRaises(ValueError):
                bridge.sanitize_text(bad)

    def test_voice_regex(self):
        for good in (
            "zh-CN-XiaoxiaoNeural",
            "zh-CN-liaoning-XiaobeiNeural",
            "en-US-AvaMultilingualNeural",
            "en-GB-HollieNeural",
        ):
            self.assertRegex(good, bridge.VOICE_RE)
        for bad in ("../voices", "zh-CN", "zh CN voice", "zh-CN-XiaoxiaoNeural;rm", "", "a-b"):
            self.assertIsNone(bridge.VOICE_RE.match(bad), bad)

    def test_cache_evicts_oldest_and_respects_byte_limit(self):
        cache = bridge.TTSCache(max_entries=2, max_bytes=10)
        cache.put("a", b"1234")
        cache.put("b", b"5678")
        self.assertEqual(cache.get("a"), b"1234")  # a 变成最近使用
        cache.put("c", b"abcd")  # 淘汰 b
        self.assertIsNone(cache.get("b"))
        self.assertEqual(cache.get("c"), b"abcd")
        cache.put("huge", b"x" * 11)  # 超过单条上限，不缓存
        self.assertIsNone(cache.get("huge"))
        self.assertEqual(cache.stats()["entries"], 2)

    def test_cache_key_changes_with_voice_or_rate(self):
        key1 = bridge.cache_key("你好", "zh-CN-XiaoxiaoNeural", "+0%", "+0Hz")
        key2 = bridge.cache_key("你好", "zh-CN-YunxiNeural", "+0%", "+0Hz")
        key3 = bridge.cache_key("你好", "zh-CN-XiaoxiaoNeural", "+20%", "+0Hz")
        self.assertEqual(len({key1, key2, key3}), 3)

    def test_friendly_errors(self):
        self.assertEqual(bridge.friendly_tts_error(TimeoutError())[0], "TTS_TIMEOUT")
        self.assertEqual(bridge.friendly_tts_error(RuntimeError("No audio was received"))[0], "TTS_NO_AUDIO")
        self.assertEqual(bridge.friendly_tts_error(OSError("Cannot connect to host"))[0], "TTS_NETWORK")


class BridgeConcurrencyTests(unittest.TestCase):
    """并发合并与共享运行时：同 key 只合成一次；音色列表只抓一次。"""

    def test_inflight_event_is_set_before_removal(self):
        """等待者必须先被唤醒，再从登记表移除，否则中间到达的请求会重复合成。"""
        import inspect

        source = inspect.getsource(bridge.synthesize_coalesced)
        set_pos = source.index("entry.event.set()")
        pop_pos = source.index("_INFLIGHT.pop(key, None)")
        self.assertLess(set_pos, pop_pos, "应先 event.set() 再 _INFLIGHT.pop()")

    def test_same_key_requests_are_coalesced(self):
        """5 个并发同 key 请求应只触发 1 次真实合成。"""
        calls = []
        original = bridge.synthesize

        def fake_synthesize(text, voice, rate, pitch):
            calls.append(text)
            time.sleep(0.15)
            return b"fake-audio"

        bridge.synthesize = fake_synthesize
        bridge.TTS_CACHE._data.clear()
        bridge.TTS_CACHE._bytes = 0
        try:
            results = []
            lock = threading.Lock()

            def worker():
                audio, hit = bridge.synthesize_coalesced("same-key", "同 key 文本", "zh-CN-XiaoxiaoNeural", "+0%", "+0Hz")
                with lock:
                    results.append((audio, hit))

            threads = [threading.Thread(target=worker) for _ in range(5)]
            for t in threads:
                t.start()
            for t in threads:
                t.join()

            self.assertEqual(len(calls), 1, "同 key 并发应只合成一次，实际 {} 次".format(len(calls)))
            self.assertEqual(len(results), 5)
            for audio, _hit in results:
                self.assertEqual(audio, b"fake-audio")
        finally:
            bridge.synthesize = original
            bridge.TTS_CACHE._data.clear()
            bridge.TTS_CACHE._bytes = 0

    def test_voice_cache_coalesces_concurrent_fetches(self):
        """并发请求音色列表时只应发起一次网络抓取。"""
        cache = bridge.VoiceCache()
        calls = []

        def fake_fetch(waiter):
            calls.append(1)
            time.sleep(0.12)
            voices = [{"shortName": "zh-CN-XiaoxiaoNeural"}]
            waiter.voices = (voices, True)
            return voices, True

        cache._fetch = fake_fetch
        results = []
        lock = threading.Lock()

        def worker():
            voices, fresh = cache.get(refresh=True)
            with lock:
                results.append((voices, fresh))

        threads = [threading.Thread(target=worker) for _ in range(5)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        self.assertEqual(len(calls), 1, "并发音色请求应只抓取一次，实际 {} 次".format(len(calls)))
        self.assertEqual(len(results), 5)
        for voices, _fresh in results:
            self.assertEqual(len(voices), 1)

    def test_voice_cache_retries_after_failed_leader(self):
        """领头的抓取失败时，等待者应接手重试，而不是全部退化到兜底列表。"""
        cache = bridge.VoiceCache()
        attempts = []

        def flaky_fetch(waiter):
            attempts.append(1)
            if len(attempts) == 1:
                raise RuntimeError("模拟首次失败")
            voices = [{"shortName": "zh-CN-YunxiNeural"}]
            waiter.voices = (voices, True)
            return voices, True

        cache._fetch = flaky_fetch
        results = []
        lock = threading.Lock()

        def worker():
            voices, fresh = cache.get(refresh=True)
            with lock:
                results.append((voices, fresh))

        threads = [threading.Thread(target=worker) for _ in range(3)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        self.assertGreaterEqual(len(attempts), 2, "失败后应有等待者接手重试")
        live = [r for r in results if r[1] and r[0] and r[0][0].get("shortName") == "zh-CN-YunxiNeural"]
        self.assertTrue(live, "应有请求拿到重试后的真实音色，而非全部兜底")


class BridgeProxyProbeTests(unittest.TestCase):
    """代理探测：必须廉价粗筛 + 后台执行，绝不阻塞服务启动。"""
    def setUp(self):
        self._saved = (bridge.PROXY, bridge._PROXY_RESOLVED, bridge._PROXY_WAIT_MAX)
        bridge.PROXY = None
        bridge._PROXY_RESOLVED = False
        bridge._PROXY_EVENT.clear()
        bridge._PROXY_WAIT_MAX = 3.0

    def tearDown(self):
        bridge.PROXY, bridge._PROXY_RESOLVED, bridge._PROXY_WAIT_MAX = self._saved
        bridge._PROXY_EVENT.clear()

    def test_reachable_filters_dead_ports_fast(self):
        with patch("socket.create_connection", side_effect=ConnectionRefusedError):
            self.assertFalse(bridge._proxy_reachable("http://127.0.0.1:59999", timeout=0.1))
        # 无代理地址视为不可达
        self.assertFalse(bridge._proxy_reachable(None))

    def test_reachable_accepts_listening_socket(self):
        if MEMORY:
            with patch("socket.create_connection") as connect:
                self.assertTrue(bridge._proxy_reachable("http://127.0.0.1:12345", timeout=0.5))
                connect.assert_called_once_with(("127.0.0.1", 12345), timeout=0.5)
            return
        import socket
        with socket.socket() as srv:
            srv.bind(("127.0.0.1", 0))
            srv.listen(1)
            port = srv.getsockname()[1]
            self.assertTrue(bridge._proxy_reachable(f"http://127.0.0.1:{port}", timeout=0.5))

    def test_resolve_proxy_does_not_block_when_unresolved(self):
        # 探测未完成时，最多等待 _PROXY_WAIT_MAX 秒就返回，且不抛异常
        bridge._PROXY_WAIT_MAX = 0.2
        t0 = time.perf_counter()
        result = bridge.resolve_proxy()
        elapsed = time.perf_counter() - t0
        self.assertIsNone(result)
        self.assertLess(elapsed, 1.5, "resolve_proxy 不应长时间阻塞")

    def test_background_probe_selects_first_working_candidate(self):
        candidates = ["http://127.0.0.1:59998", "http://127.0.0.1:12345"]
        with patch.object(bridge, "_probe_candidates", return_value=candidates), \
                patch.object(bridge, "_proxy_reachable", side_effect=lambda url: url == candidates[1]), \
                patch.object(bridge, "_proxy_works", return_value=True) as works:
            bridge._probe_proxy_background()
            self.assertEqual(bridge.PROXY, candidates[1])
            works.assert_called_once_with(candidates[1])
            self.assertTrue(bridge._PROXY_EVENT.is_set())

    def test_set_proxy_marks_resolved_without_probing(self):
        bridge.set_proxy("http://127.0.0.1:12345")
        self.assertEqual(bridge.PROXY, "http://127.0.0.1:12345")
        self.assertTrue(bridge._PROXY_RESOLVED)
        self.assertTrue(bridge._PROXY_EVENT.is_set())


class BridgeProxyFailoverTests(unittest.TestCase):
    """代理失效自愈：代理端口通 ≠ 能真正转发长连接。

    代理在真实合成中失败时，必须能立刻改走直连，而不是让整条朗读链路瘫掉。
    """

    def setUp(self):
        self.saved = (
            bridge.PROXY,
            bridge._PROXY_RESOLVED,
            bridge._PROXY_DISABLED,
            bridge._PROXY_EXPLICIT,
            bridge._PROXY_WAIT_MAX,
        )
        bridge.PROXY = None
        bridge._PROXY_RESOLVED = True
        bridge._PROXY_DISABLED = False
        bridge._PROXY_EXPLICIT = False
        bridge._PROXY_WAIT_MAX = 0.2
        bridge._PROXY_EVENT.set()
        # 避免测试真的去跑后台重新探测线程
        self._saved_pick = bridge._pick_working_proxy
        bridge._pick_working_proxy = lambda: None

    def tearDown(self):
        (
            bridge.PROXY,
            bridge._PROXY_RESOLVED,
            bridge._PROXY_DISABLED,
            bridge._PROXY_EXPLICIT,
            bridge._PROXY_WAIT_MAX,
        ) = self.saved
        bridge._pick_working_proxy = self._saved_pick
        bridge._PROXY_EVENT.clear()

    def test_is_network_error_classification(self):
        self.assertTrue(bridge._is_network_error(TimeoutError("timed out")))
        self.assertTrue(bridge._is_network_error(ConnectionError("connection refused")))
        self.assertTrue(bridge._is_network_error(RuntimeError("proxy error")))
        # 参数类错误不该触发换通道重试
        self.assertFalse(bridge._is_network_error(ValueError("invalid voice name")))

    def test_disabled_proxy_falls_back_to_direct(self):
        bridge.PROXY = "http://127.0.0.1:29290"
        bridge._PROXY_DISABLED = True
        self.assertIsNone(bridge.resolve_proxy(), "代理被判失效后应改走直连")

    def test_demote_probe_proxy_disables_it(self):
        bridge.PROXY = "http://127.0.0.1:29290"
        bridge._demote_proxy("http://127.0.0.1:29290")
        self.assertTrue(bridge._PROXY_DISABLED)
        self.assertIsNone(bridge.resolve_proxy())

    def test_explicit_proxy_is_not_auto_demoted(self):
        # --proxy 是用户的明确选择，即使失效也不自动摘除，只在单次请求内回退直连
        bridge.set_proxy("http://127.0.0.1:29290")
        self.assertTrue(bridge._PROXY_EXPLICIT)
        bridge._demote_proxy("http://127.0.0.1:29290")
        self.assertFalse(bridge._PROXY_DISABLED, "显式指定的代理不应被自动摘除")
        self.assertEqual(bridge.resolve_proxy(), "http://127.0.0.1:29290")

    def test_synthesize_retries_direct_when_proxy_fails(self):
        """代理通道失败时，应立刻用直连重试并成功返回。"""
        bridge.PROXY = "http://127.0.0.1:29290"
        attempts = []

        def fake_run(factory, timeout):
            # 代理那次抛网络错误；直连那次返回音频
            proxy_used = bridge.resolve_proxy()
            attempts.append(proxy_used)
            if proxy_used:
                raise TimeoutError("proxy handshake timed out")
            return b"ID3-direct"

        saved_run = bridge.ASYNC.run
        bridge.ASYNC.run = fake_run
        try:
            audio = bridge.synthesize("测试文本", "zh-CN-XiaoxiaoNeural", "+0%", "+0Hz")
        finally:
            bridge.ASYNC.run = saved_run

        self.assertEqual(audio, b"ID3-direct")
        self.assertEqual(attempts[0], "http://127.0.0.1:29290", "第一次应走代理")
        self.assertIsNone(attempts[1], "代理失败后应立即改走直连")

    def test_synthesize_does_not_retry_direct_without_proxy(self):
        """本来就是直连时，不要做无意义的「直连再试」。"""
        bridge.PROXY = None
        attempts = []

        def fake_run(factory, timeout):
            attempts.append(bridge.resolve_proxy())
            raise TimeoutError("network down")

        saved_run = bridge.ASYNC.run
        bridge.ASYNC.run = fake_run
        try:
            with self.assertRaises(Exception):
                bridge.synthesize("测试文本", "zh-CN-XiaoxiaoNeural", "+0%", "+0Hz")
        finally:
            bridge.ASYNC.run = saved_run

        self.assertTrue(all(p is None for p in attempts))
        self.assertEqual(len(attempts), 2, "直连失败只做一次整体重试")

    def test_synthesize_skips_retry_for_invalid_params(self):
        """参数错误不应触发任何重试，避免无意义等待。"""
        bridge.PROXY = None
        attempts = []

        def fake_run(factory, timeout):
            attempts.append(1)
            raise ValueError("invalid voice")

        saved_run = bridge.ASYNC.run
        bridge.ASYNC.run = fake_run
        try:
            with self.assertRaises(Exception):
                bridge.synthesize("测试文本", "zh-CN-XiaoxiaoNeural", "+0%", "+0Hz")
        finally:
            bridge.ASYNC.run = saved_run

        self.assertEqual(len(attempts), 1, "参数错误不应重试")


class BridgeCoalescingTests(unittest.TestCase):
    """并发合并与并发上限：避免同一段被重复合成、避免并发过高被微软限流。"""

    def setUp(self):
        self.original_synthesize = bridge.synthesize
        self.original_cache = bridge.TTS_CACHE
        bridge.TTS_CACHE = bridge.TTSCache()

    def tearDown(self):
        bridge.synthesize = self.original_synthesize
        bridge.TTS_CACHE = self.original_cache

    def test_concurrent_same_key_synthesizes_once(self):
        calls = []
        lock = threading.Lock()

        def slow_synthesize(text, voice, rate, pitch):
            with lock:
                calls.append(text)
            time.sleep(0.35)
            return b"ID3" + text.encode("utf-8")

        bridge.synthesize = slow_synthesize
        key = bridge.cache_key("同一段文字", "zh-CN-XiaoxiaoNeural", "+0%", "+0Hz")
        results = []
        errors = []

        def worker():
            try:
                results.append(bridge.synthesize_coalesced(key, "同一段文字", "zh-CN-XiaoxiaoNeural", "+0%", "+0Hz"))
            except Exception as exc:  # noqa: BLE001
                errors.append(exc)

        threads = [threading.Thread(target=worker) for _ in range(5)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()

        self.assertEqual(errors, [])
        self.assertEqual(len(calls), 1, "同一段文字只应真正合成一次")
        self.assertEqual(len(results), 5)
        for audio, _hit in results:
            self.assertEqual(audio, b"ID3" + "同一段文字".encode("utf-8"))

    def test_concurrency_is_capped(self):
        state = {"current": 0, "peak": 0}
        lock = threading.Lock()

        def slow_synthesize(text, voice, rate, pitch):
            with lock:
                state["current"] += 1
                state["peak"] = max(state["peak"], state["current"])
            time.sleep(0.25)
            with lock:
                state["current"] -= 1
            return b"ID3"

        bridge.synthesize = slow_synthesize
        errors = []

        def worker(index):
            text = "片段 {}".format(index)
            key = bridge.cache_key(text, "zh-CN-XiaoxiaoNeural", "+0%", "+0Hz")
            try:
                bridge.synthesize_coalesced(key, text, "zh-CN-XiaoxiaoNeural", "+0%", "+0Hz")
            except Exception as exc:  # noqa: BLE001
                errors.append(exc)

        threads = [threading.Thread(target=worker, args=(i,)) for i in range(8)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()

        self.assertEqual(errors, [])
        self.assertLessEqual(state["peak"], bridge.MAX_CONCURRENT_SYNTH)
        self.assertGreater(state["peak"], 1, "应当允许一定程度的并发")

    def test_failure_is_propagated_to_waiters(self):
        def failing(*_args):
            raise OSError("Cannot connect to host")

        bridge.synthesize = failing
        key = bridge.cache_key("失败片段", "zh-CN-XiaoxiaoNeural", "+0%", "+0Hz")
        with self.assertRaises(OSError):
            bridge.synthesize_coalesced(key, "失败片段", "zh-CN-XiaoxiaoNeural", "+0%", "+0Hz")
        # 失败后句柄必须清理干净，后续请求可以重新尝试
        self.assertNotIn(key, bridge._INFLIGHT)


class BridgeHttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # 即便 bind 失败，unittest 也会执行已注册的 class cleanup。
        if MEMORY:
            return
        cls.server = bridge.BridgeServer(("127.0.0.1", 0), bridge.BridgeHandler)
        cls.addClassCleanup(cls.server.server_close)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.addClassCleanup(cls.server.shutdown)

    def setUp(self):
        self.fake_calls = []

        def fake_synthesize(text, voice, rate, pitch):
            self.fake_calls.append((text, voice, rate, pitch))
            return b"ID3FAKEAUDIO" + text.encode("utf-8")

        for name, obj in [("synthesize", fake_synthesize), ("TTS_CACHE", bridge.TTSCache()),
                          ("VOICE_CACHE", bridge.VoiceCache())]:
            replacement = patch.object(bridge, name, obj)
            replacement.start()
            self.addCleanup(replacement.stop)

    def memory_request(self, path, method, data, headers):
        # 仍执行真实的 HTTP 解析、校验、路由和响应编码，仅替换传输层。
        payload = data or b""
        fields = {"Host": "127.0.0.1", "Connection": "close", "Content-Length": len(payload), **headers}
        head = f"{method} {path} HTTP/1.1\r\n" + "".join(f"{k}: {v}\r\n" for k, v in fields.items())
        raw = head.encode("ascii") + b"\r\n" + payload
        output = io.BytesIO()

        class Handler(bridge.BridgeHandler):
            def setup(self):
                self.rfile, self.wfile = io.BytesIO(raw), output

            def finish(self):
                pass

        class ResponseSocket:
            def makefile(self, *_args):
                return io.BytesIO(output.getvalue())

        Handler(None, ("127.0.0.1", 0), None)
        with http.client.HTTPResponse(ResponseSocket()) as response:
            response.begin()
            return response.status, dict(response.headers), response.read()

    def request(self, path, method="GET", body=None, headers=None):
        data = None
        if body is not None:
            data = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode("utf-8")
        req_headers = {"Content-Type": "application/json"}
        if headers:
            req_headers.update(headers)
        if MEMORY:
            return self.memory_request(path, method, data, req_headers)
        req = urllib.request.Request("http://127.0.0.1:{}{}".format(self.port, path), data=data, headers=req_headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, dict(resp.headers), resp.read()
        except urllib.error.HTTPError as err:
            return err.code, dict(err.headers), err.read()

    def test_health(self):
        status, _headers, body = self.request("/health")
        payload = json.loads(body)
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["service"], "shengyi-tts-bridge")
        self.assertIn("edge_tts", payload)

    def test_synthesize_and_cache(self):
        payload = {"text": "你好，声译。", "voice": "zh-CN-XiaoxiaoNeural", "rate": "+0%"}
        status, headers, body = self.request("/synthesize", "POST", payload)
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Content-Type"), "audio/mpeg")
        self.assertEqual(headers.get("X-Cache"), "MISS")
        self.assertTrue(body.startswith(b"ID3FAKEAUDIO"))
        status, headers, _body = self.request("/synthesize", "POST", payload)
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("X-Cache"), "HIT")
        self.assertEqual(len(self.fake_calls), 1)

    def test_cors_extension_origin_allowed(self):
        origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"
        status, headers, _body = self.request("/health", headers={"Origin": origin})
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), origin)
        status, headers, body = self.request("/synthesize", "OPTIONS", headers={"Origin": origin})
        self.assertEqual(status, 204)
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), origin)

    def test_web_origin_is_rejected(self):
        status, _headers, body = self.request("/synthesize", "POST", {"text": "hi", "voice": "en-US-AriaNeural"}, headers={"Origin": "https://evil.example"})
        self.assertEqual(status, 403)
        self.assertEqual(json.loads(body)["error"], "FORBIDDEN_ORIGIN")
        status, _headers, _body = self.request("/health", headers={"Origin": "http://localhost:3000"})
        self.assertEqual(status, 403)
        status, _headers, _body = self.request("/synthesize", "OPTIONS", headers={"Origin": "https://evil.example"})
        self.assertEqual(status, 403)

    def test_extension_allowlist_when_configured(self):
        original = bridge.ALLOWED_EXTENSIONS
        allowed = "abcdefghijklmnopabcdefghijklmnop"
        bridge.ALLOWED_EXTENSIONS = {allowed}
        try:
            status, headers, _body = self.request("/health", headers={"Origin": "chrome-extension://" + allowed})
            self.assertEqual(status, 200)
            self.assertEqual(headers.get("Access-Control-Allow-Origin"), "chrome-extension://" + allowed)
            status, _headers, body = self.request("/health", headers={"Origin": "chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"})
            self.assertEqual(status, 403)
            self.assertEqual(json.loads(body)["error"], "FORBIDDEN_ORIGIN")
        finally:
            bridge.ALLOWED_EXTENSIONS = original

    def test_invalid_requests(self):
        status, _headers, body = self.request("/synthesize", "POST", b"{not json")
        self.assertEqual(status, 400)
        self.assertEqual(json.loads(body)["error"], "INVALID_JSON")

        status, _headers, body = self.request("/synthesize", "POST", {"text": "——……", "voice": "en-US-AriaNeural"})
        self.assertEqual(status, 400)
        self.assertEqual(json.loads(body)["error"], "INVALID_PARAM")

        status, _headers, _body = self.request("/synthesize", "POST", {"text": "hello", "voice": "bad voice"})
        self.assertEqual(status, 400)

        status, _headers, _body = self.request("/synthesize", "POST", {"text": "hello", "voice": "en-US-AriaNeural", "rate": "+500%"})
        self.assertEqual(status, 400)

        status, _headers, _body = self.request("/unknown")
        self.assertEqual(status, 404)

    def test_synthesis_failure_maps_to_502(self):
        original = bridge.synthesize

        def failing(*_args):
            raise OSError("Cannot connect to host")

        bridge.synthesize = failing
        try:
            status, _headers, body = self.request("/synthesize", "POST", {"text": "网络失败测试", "voice": "zh-CN-XiaoxiaoNeural"})
            self.assertEqual(status, 502)
            payload = json.loads(body)
            self.assertEqual(payload["error"], "TTS_NETWORK")
            self.assertIn("无法连接", payload["message"])
        finally:
            bridge.synthesize = original


if __name__ == "__main__":
    unittest.main(verbosity=2)
