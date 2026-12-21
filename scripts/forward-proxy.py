#!/usr/bin/env python3
"""最小 HTTP CONNECT 前向代理，用于验证「代理运行中失效 → 自动摘除 → 改走直连」。

用法：python3 scripts/forward-proxy.py <port>
行为：接受 CONNECT 请求并原样隧道转发；进程被终止后连接立即失效，
      正好模拟「探测时可用、运行中途断掉」的真实代理故障。
"""
import select
import socket
import sys
import threading

port = int(sys.argv[1]) if len(sys.argv) > 1 else 29998
srv = socket.socket()
srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(("127.0.0.1", port))
srv.listen(16)
print("前向代理已监听 127.0.0.1:{}".format(port), flush=True)


def pump(src: socket.socket, dst: socket.socket) -> None:
    try:
        while True:
            data = src.recv(65536)
            if not data:
                break
            dst.sendall(data)
    except OSError:
        pass
    finally:
        for s in (src, dst):
            try:
                s.close()
            except OSError:
                pass


def handle(conn: socket.socket) -> None:
    try:
        buf = b""
        while b"\r\n\r\n" not in buf:
            chunk = conn.recv(4096)
            if not chunk:
                conn.close()
                return
            buf += chunk
        head, _, rest = buf.partition(b"\r\n\r\n")
        first = head.split(b"\r\n", 1)[0].decode("latin-1")
        parts = first.split()
        if len(parts) < 2 or parts[0].upper() != "CONNECT":
            conn.sendall(b"HTTP/1.1 405 Method Not Allowed\r\n\r\n")
            conn.close()
            return
        target_host, _, target_port = parts[1].partition(":")
        upstream = socket.create_connection((target_host, int(target_port or 443)), timeout=10)
        conn.sendall(b"HTTP/1.1 200 Connection Established\r\n\r\n")
        if rest:
            upstream.sendall(rest)
        t = threading.Thread(target=pump, args=(conn, upstream), daemon=True)
        t.start()
        pump(upstream, conn)
    except Exception:
        try:
            conn.close()
        except OSError:
            pass


while True:
    try:
        conn, _ = srv.accept()
    except OSError:
        break
    threading.Thread(target=handle, args=(conn,), daemon=True).start()
