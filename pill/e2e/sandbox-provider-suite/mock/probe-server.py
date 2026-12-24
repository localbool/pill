#!/usr/bin/env python3
# The suite's in-sandbox probe: GET /healthz answers "ok <marker>", and /ws
# is a WebSocket echo (text and binary), each frame sent back as it came.
# It stands in for `pill-node sandbox-server` when the suite dials a
# sandbox's private endpoint without a hub. Standard library alone, so it
# runs in any sandbox with a python3. GET /_pill/healthz answers as /healthz
# does (a provider's gateway may keep /healthz for itself, as Blaxel's does).
# Usage: probe-server.py <port> <marker> [<host>] (host: 127.0.0.1, or
# 0.0.0.0 where the provider's edge reaches no loopback listener).
import base64, hashlib, socket, struct, sys, threading

PORT = int(sys.argv[1])
MARKER = sys.argv[2] if len(sys.argv) > 2 else "probe"
HOST = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] in ("127.0.0.1", "0.0.0.0") else "127.0.0.1"
GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


def read_exact(conn, n):
    buf = b""
    while len(buf) < n:
        chunk = conn.recv(n - len(buf))
        if not chunk:
            raise EOFError()
        buf += chunk
    return buf


def ws_loop(conn):
    while True:
        b1, b2 = read_exact(conn, 2)
        op = b1 & 0x0F
        n = b2 & 0x7F
        if n == 126:
            n = struct.unpack(">H", read_exact(conn, 2))[0]
        elif n == 127:
            n = struct.unpack(">Q", read_exact(conn, 8))[0]
        mask = read_exact(conn, 4) if b2 & 0x80 else b"\0\0\0\0"
        data = bytes(c ^ mask[i % 4] for i, c in enumerate(read_exact(conn, n)))
        if op == 8:
            conn.sendall(b"\x88\x00")
            return
        if op == 9:
            op = 10
        head = bytes([0x80 | op])
        if len(data) < 126:
            head += bytes([len(data)])
        elif len(data) < 65536:
            head += bytes([126]) + struct.pack(">H", len(data))
        else:
            head += bytes([127]) + struct.pack(">Q", len(data))
        conn.sendall(head + data)


def serve(conn):
    try:
        head = b""
        while b"\r\n\r\n" not in head:
            chunk = conn.recv(4096)
            if not chunk:
                return
            head += chunk
            if len(head) > 65536:
                return
        lines = head.split(b"\r\n\r\n")[0].decode("latin1").split("\r\n")
        path = lines[0].split(" ")[1] if len(lines[0].split(" ")) > 1 else "/"
        headers = {}
        for l in lines[1:]:
            if ":" in l:
                k, v = l.split(":", 1)
                headers[k.strip().lower()] = v.strip()
        if path.startswith("/ws") and headers.get("upgrade", "").lower() == "websocket":
            accept = base64.b64encode(hashlib.sha1((headers.get("sec-websocket-key", "") + GUID).encode()).digest()).decode()
            conn.sendall(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n" % accept).encode())
            ws_loop(conn)
            return
        health = path.startswith("/healthz") or path.startswith("/_pill/healthz")
        body = ("ok %s\n" % MARKER).encode() if health else b"not here\n"
        code = "200 OK" if health else "404 Not Found"
        conn.sendall(("HTTP/1.1 %s\r\nContent-Type: text/plain\r\nContent-Length: %d\r\nConnection: close\r\n\r\n" % (code, len(body))).encode() + body)
    except Exception:
        pass
    finally:
        try:
            conn.close()
        except Exception:
            pass


s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind((HOST, PORT))
s.listen(64)
print("listening %s:%d" % (HOST, PORT), flush=True)
while True:
    c, _ = s.accept()
    threading.Thread(target=serve, args=(c,), daemon=True).start()
