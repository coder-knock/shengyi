#!/usr/bin/env python3
"""黑洞代理：接受 TCP 连接但永不响应，用于验证代理失效时的直连回退。

用法：python3 scripts/blackhole-proxy.py <port>
"""
import socket
import sys
import threading

port = int(sys.argv[1]) if len(sys.argv) > 1 else 29999
srv = socket.socket()
srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(("127.0.0.1", port))
srv.listen(16)
print("黑洞代理已监听 127.0.0.1:{}".format(port), flush=True)

held = []


def handle(conn):
    # 故意不读也不写，让对端在握手阶段超时
    held.append(conn)


while True:
    try:
        conn, _ = srv.accept()
    except OSError:
        break
    handle(conn)
