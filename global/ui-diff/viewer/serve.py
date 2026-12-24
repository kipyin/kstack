#!/usr/bin/env python3
"""Serve the review and its revisioned decisions on loopback only."""

import argparse
from contextlib import contextmanager, nullcontext
import json
import os
import re
import secrets
import tempfile
import threading
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from socketserver import ThreadingTCPServer

LIMIT = 10 * 1024 * 1024
LOCK = threading.Lock()


def atomic_write(path, data, *, create=False):
    fd, temp = tempfile.mkstemp(dir=ROOT)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        if create:
            try:
                os.link(temp, path)
            except FileExistsError:
                pass
        else:
            os.replace(temp, path)
    finally:
        Path(temp).unlink(missing_ok=True)


def capability():
    if not KEY.exists():
        atomic_write(KEY, secrets.token_hex(32).encode(), create=True)
    if KEY.is_symlink():
        raise SystemExit("Invalid .key")
    KEY.chmod(0o600)
    token = KEY.read_text(encoding="ascii").strip()
    if not re.fullmatch("[0-9a-f]{64}", token):
        raise SystemExit("Invalid .key")
    return "/" + token + "/"


def unique_object(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("Duplicate JSON key")
    return obj


def snapshot(raw, ids):
    data = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object)
    if not isinstance(data, dict) or data.keys() != {"revision", "entries"}:
        raise ValueError
    revision, entries = data["revision"], data["entries"]
    if type(revision) is not int or revision < 0 or not isinstance(entries, dict):
        raise ValueError
    for key, item in entries.items():
        if key not in ids or not isinstance(item, dict) or item.keys() != {"choice", "note"}:
            raise ValueError
        if item["choice"] not in ("take", "skip", "revise", ""):
            raise ValueError
        if not isinstance(item["note"], str) or len(item["note"]) > 8000:
            raise ValueError
        item["note"].encode("utf-8")
    return data


def read_saved(path, ids):
    with path.open("rb") as f:
        raw = f.read(LIMIT + 1)
    if len(raw) > LIMIT:
        raise ValueError
    return snapshot(raw, ids), raw


@contextmanager
def write_lock():
    # Node and Python must serialize the revision check and both file replacements.
    lock = ROOT / ".decisions.lock"
    lock.mkdir(mode=0o700)
    try:
        yield
    finally:
        lock.rmdir()


def decisions(ids, submitted):
    with LOCK, write_lock() if submitted is not None else nullcontext():
        try:
            current, raw = read_saved(CURRENT, ids)
        except FileNotFoundError:
            if CURRENT.is_symlink() or PREVIOUS.exists():
                raise
            current, raw = {"revision": 0, "entries": {}}, b'{"revision":0,"entries":{}}'
        if submitted is None:
            return 200, raw
        if submitted["revision"] != current["revision"]:
            return 409, raw
        submitted["revision"] += 1
        saved = json.dumps(submitted, ensure_ascii=False, separators=(",", ":")).encode()
        if len(saved) > LIMIT:
            return 413, b'{"error":"Snapshot too large"}'
        if PREVIOUS.exists():
            read_saved(PREVIOUS, ids)
        atomic_write(PREVIOUS, raw)
        atomic_write(CURRENT, saved)
        return 200, saved


class ReviewServer(ThreadingTCPServer):
    allow_reuse_address = os.name == "posix"
    request_queue_size = 32


class Handler(BaseHTTPRequestHandler):
    timeout = 15

    def log_message(self, *args):
        pass  # The URL is private.

    def reply(self, status, body, content_type="application/json"):
        self.send_response(status)
        self.send_header("Content-Type", content_type + "; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "frame-ancestors 'none'")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_error(self, code, *args, **kwargs):
        self.reply(code, json.dumps({"error": self.responses[code][0]}).encode())

    def request_data(self, post):
        host = self.server.host
        origins = self.headers.get_all("Origin", [])
        if self.headers.get_all("Host") != [host]:
            return self.send_error(403)
        if (post or origins) and origins != ["http://" + host]:
            return self.send_error(403)
        base = self.server.base
        if self.requestline.split()[1] != self.path:
            return self.send_error(404)
        if not post and self.path == base:
            return self.reply(200, self.server.page, "text/html")
        if self.path != base + "decisions":
            return self.send_error(404)
        if self.headers.get_all("X-Review-Catalog") != [self.server.digest]:
            return self.send_error(412)
        ids = self.server.ids
        submitted = None
        if post:
            if (len(self.headers.get_all("Content-Type", [])) != 1
                    or self.headers.get_content_type() != "application/json"):
                return self.send_error(415)
            lengths = self.headers.get_all("Content-Length", [])
            if ("Transfer-Encoding" in self.headers or len(lengths) != 1
                    or not re.fullmatch("[0-9]+", lengths[0])):
                return self.send_error(400)
            if len(lengths[0]) > 8 or int(lengths[0]) > LIMIT:
                return self.send_error(413)
            try:
                raw = self.rfile.read(int(lengths[0]))
                if len(raw) != int(lengths[0]):
                    raise ValueError
                submitted = snapshot(raw, ids)
            except (ValueError, RecursionError):
                return self.send_error(400)
        try:
            status, body = decisions(ids, submitted)
        except FileExistsError:
            return self.send_error(503)
        except (ValueError, RecursionError, OSError):
            return self.send_error(500)
        self.reply(status, body)

    def do_GET(self):
        self.request_data(False)

    def do_POST(self):
        self.request_data(True)


def main():
    global ROOT, KEY, CURRENT, PREVIOUS
    from render import build

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--port", type=int, default=0)
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error("port must be between 0 and 65535")
    ROOT = args.folder.resolve()
    KEY = ROOT / ".key"
    CURRENT = ROOT / "decisions.json"
    PREVIOUS = ROOT / "decisions.previous.json"
    try:
        page, ids, digest = build(ROOT)
        for path in (CURRENT, PREVIOUS, KEY):
            if path.is_symlink():
                raise ValueError(f"Refusing symbolic link {path}")
        if CURRENT.exists():
            read_saved(CURRENT, ids)
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
    with ReviewServer(("127.0.0.1", args.port), Handler) as server:
        server.page, server.ids, server.digest = page, ids, digest
        server.host = "127.0.0.1:" + str(server.server_address[1])
        server.base = capability()
        print("http://" + server.host + server.base, flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
