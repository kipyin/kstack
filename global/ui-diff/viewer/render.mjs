import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";

const asset = (name) =>
  readFileSync(new URL(name, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const sha = (data) => createHash("sha256").update(data).digest("hex");

// Match render.py's ASCII JSON so bookmarks and pending edits survive runtime switches.
function payload(data) {
  return JSON.stringify(data).replace(
    /[<\x7f-\uffff]/g,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}

function screenshot(folder, name, images) {
  const file = realpathSync(resolve(folder, name));
  const local = relative(folder, file);
  if (isAbsolute(local) || local.split(sep)[0] === ".." || extname(file).toLowerCase() !== ".png")
    throw Error("Expected a PNG inside the review folder: " + name);
  const raw = readFileSync(file);
  if (raw.length < 33 || raw.toString("hex", 0, 16) !== "89504e470d0a1a0a0000000d49484452")
    throw Error("Invalid PNG: " + name);
  const key = sha(raw);
  images[key] ??= [raw.readUInt32BE(16), raw.readUInt32BE(20), raw.toString("base64")];
  return key;
}

export function build(folder) {
  const manifest = JSON.parse(readFileSync(resolve(folder, "review.json"), "utf8"));
  if (!Array.isArray(manifest) || !manifest.length)
    throw Error("Expected a nonempty review.json array");
  const images = {},
    areas = new Map(),
    ids = new Set();
  const rows = manifest.map((item, i) => {
    for (const field of ["id", "title", "area", "type", "caption", "before", "after"])
      if (typeof item?.[field] !== "string" || !item[field].trim())
        throw Error("Missing " + field + " at row " + (i + 1));
    const { id, title, area, type, caption } = item;
    if (!/^[A-Z0-9][A-Z0-9-]{0,31}$/.test(id) || ids.has(id))
      throw Error("Invalid or duplicate ID: " + id);
    ids.add(id);
    if (!["fix", "polish"].includes(type)) throw Error(id + " needs type fix or polish");
    const pair = [item.before, item.after].map((file) => screenshot(folder, file, images));
    if (pair[0] === pair[1]) throw Error(id + " has identical screenshots");
    if ([0, 1].some((i) => images[pair[0]][i] !== images[pair[1]][i]))
      throw Error(id + " needs matching screenshot dimensions");
    if (!areas.has(area)) areas.set(area, String(areas.size));
    const row = {
      id,
      title,
      caption,
      topic: areas.get(area),
      pair,
      priority: type === "fix" ? "p0" : "p1",
    };
    for (const field of ["confidence", "risk"]) {
      if (!Object.hasOwn(item, field)) continue;
      const value = item[field];
      if (!Number.isInteger(value) || value < 0 || value > 100)
        throw Error(id + " needs an integer " + field + " from 0 to 100");
      row[field] = value;
    }
    return row;
  });
  const data = { rows, topics: Array.from(areas, ([name, id]) => [id, name]) };
  const digest = sha(payload(data));
  const parts = {
    DATA: payload({ ...data, key: digest }),
    IMAGES: payload(images),
    ICONS: asset("icons.json"),
    CSS: asset("review.css"),
    LICENSE: asset("NOTICE")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#x27;"),
    CODE: ["core", "store", "queue", "compare", "actions"]
      .map((name) => asset(name + ".js"))
      .join("\n"),
  };
  const page = asset("review.html").replace(/%%([A-Z]+)%%/g, (_, key) => parts[key]);
  return { page, ids, digest };
}
