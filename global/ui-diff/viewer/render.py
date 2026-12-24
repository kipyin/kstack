"""Embed a local review manifest and its screenshots in the viewer."""

import base64
import hashlib
import html
import json
import re
import struct
from pathlib import Path

ASSETS = Path(__file__).resolve().parent


def asset(name):
    return (ASSETS / name).read_text(encoding="utf-8")


def payload(data):
    return json.dumps(data, separators=(",", ":")).replace("<", "\\u003c")


def screenshot(folder, name, images):
    path = (folder / name).resolve()
    if folder not in path.parents or path.suffix.lower() != ".png":
        raise ValueError(f"Expected a PNG inside the review folder: {name}")
    raw = path.read_bytes()
    if len(raw) < 33 or not raw.startswith(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"):
        raise ValueError(f"Invalid PNG: {name}")
    key = hashlib.sha256(raw).hexdigest()
    if key not in images:
        w, h = struct.unpack(">II", raw[16:24])
        images[key] = [w, h, base64.b64encode(raw).decode("ascii")]
    return key


def build(folder):
    manifest = json.loads((folder / "review.json").read_text(encoding="utf-8"))
    if not isinstance(manifest, list) or not manifest:
        raise ValueError("review.json must be a nonempty array")
    images, topics, rows, ids = {}, {}, [], set()
    for i, item in enumerate(manifest, 1):
        if not isinstance(item, dict):
            raise ValueError(f"Expected an object at row {i}")
        for field in ("id", "title", "area", "type", "caption", "before", "after"):
            if not isinstance(item.get(field), str) or not item[field].strip():
                raise ValueError(f"Missing {field} at row {i}")
        key = item["id"]
        if not re.fullmatch("[A-Z0-9][A-Z0-9-]{0,31}", key) or key in ids:
            raise ValueError(f"Invalid or duplicate ID: {key}")
        ids.add(key)
        if item["type"] not in ("fix", "polish"):
            raise ValueError(f"{key} needs type fix or polish")
        pair = [screenshot(folder, item[k], images) for k in ("before", "after")]
        if pair[0] == pair[1]:
            raise ValueError(f"{key} has identical screenshots")
        if images[pair[0]][:2] != images[pair[1]][:2]:
            raise ValueError(f"{key} needs matching screenshot dimensions")
        topic = topics.setdefault(item["area"], str(len(topics)))
        rows.append(dict(id=key, title=item["title"], caption=item["caption"], topic=topic,
                         pair=pair, priority="p0" if item["type"] == "fix" else "p1"))

        for field in ("confidence", "risk"):
            if field in item:
                value = item[field]
                if type(value) is not int or not 0 <= value <= 100:
                    raise ValueError(f"{key} needs an integer {field} from 0 to 100")
                rows[-1][field] = value

    data = dict(rows=rows, topics=[(v, k) for k, v in topics.items()])
    digest = hashlib.sha256(payload(data).encode()).hexdigest()
    data["key"] = digest
    parts = dict(DATA=payload(data), IMAGES=payload(images), ICONS=asset("icons.json"),
                 CSS=asset("review.css"), LICENSE=html.escape(asset("NOTICE")),
                 CODE="\n".join(asset(f"{name}.js") for name in
                                ("core", "store", "queue", "compare", "actions")))
    page = re.sub(r"%%([A-Z]+)%%", lambda m: parts[m[1]], asset("review.html"))
    return page.encode(), ids, digest
