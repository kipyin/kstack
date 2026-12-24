import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { createServer, STATUS_CODES } from "node:http";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { build } from "./render.mjs";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { port: { type: "string", default: "0" } },
});
if (positionals.length !== 1 || !/^\d+$/.test(values.port) || Number(values.port) > 65535) {
  console.error("Usage: node serve.mjs <folder> [--port 0-65535]");
  process.exit(2);
}
const root = fs.realpathSync(positionals[0]);
const { page, ids, digest } = build(root);
const current = join(root, "decisions.json"),
  previous = join(root, "decisions.previous.json");
const key = join(root, ".key"),
  lock = join(root, ".decisions.lock");
const limit = 10 * 1024 * 1024;
const random = () => randomBytes(32).toString("hex");

function exists(path) {
  const stat = fs.lstatSync(path, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw Error("Expected regular file: " + path);
  return !!stat;
}

function atomicWrite(path, raw, create = false) {
  const tmp = join(root, "." + random());
  const fd = fs.openSync(tmp, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(fd, raw);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (create) fs.linkSync(tmp, path);
    else fs.renameSync(tmp, path);
  } catch (error) {
    if (!create || error.code !== "EEXIST") throw error;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function object(value, fields) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((k) => Object.hasOwn(value, k))
  );
}
function snapshot(raw) {
  const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  if (
    !object(data, ["revision", "entries"]) ||
    !Number.isSafeInteger(data.revision) ||
    data.revision < 0 ||
    !data.entries ||
    typeof data.entries !== "object" ||
    Array.isArray(data.entries)
  )
    throw Error("Invalid review snapshot");
  for (const [id, item] of Object.entries(data.entries)) {
    if (
      !ids.has(id) ||
      !object(item, ["choice", "note"]) ||
      !["", "take", "skip", "revise"].includes(item.choice) ||
      typeof item.note !== "string" ||
      item.note.length > 8000 ||
      /[\ud800-\udfff]/u.test(item.note)
    )
      throw Error("Invalid decision: " + id);
  }
  return data;
}
function read(path) {
  if (fs.statSync(path).size > limit) throw Error("Snapshot too large");
  return snapshot(fs.readFileSync(path));
}
function saved() {
  if (exists(current)) return read(current);
  if (exists(previous)) throw Error("Missing decisions.json with existing backup");
  return { revision: 0, entries: {} };
}
function save(submitted) {
  // Both runtimes claim the same directory before checking the revision.
  fs.mkdirSync(lock, { mode: 0o700 });
  try {
    const old = saved();
    if (old.revision !== submitted.revision) return [409, old];
    submitted.revision++;
    const raw = JSON.stringify(submitted);
    if (Buffer.byteLength(raw) > limit) return [413];
    if (exists(previous)) read(previous);
    atomicWrite(previous, JSON.stringify(old));
    atomicWrite(current, raw);
    return [200, submitted];
  } finally {
    fs.rmdirSync(lock);
  }
}

saved();
if (!exists(key)) atomicWrite(key, random(), true);
fs.chmodSync(key, 0o600);
const token = fs.readFileSync(key, "ascii").trim();
if (!/^[0-9a-f]{64}$/.test(token)) throw Error("Invalid .key");
const base = "/" + token + "/";
let host;
const server = createServer(async (req, res) => {
  function reply(status, data = { error: STATUS_CODES[status] }, html = false) {
    res.writeHead(status, {
      "Content-Type": (html ? "text/html" : "application/json") + "; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "frame-ancestors 'none'",
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
    });
    res.end(html ? data : JSON.stringify(data));
  }
  const h = req.headers,
    post = req.method === "POST";
  if (!post && req.method !== "GET") return reply(405);
  if (
    h.host !== host ||
    req.headersDistinct.host?.length !== 1 ||
    ((post || h.origin !== undefined) && h.origin !== "http://" + host)
  )
    return reply(403);
  if (!post && req.url === base) return reply(200, page, true);
  if (req.url !== base + "decisions") return reply(404);
  if (h["x-review-catalog"] !== digest) return reply(412);
  try {
    if (!post) return reply(200, saved());
    if (
      req.headersDistinct["content-type"]?.length !== 1 ||
      h["content-type"].split(";")[0].trim().toLowerCase() !== "application/json"
    )
      return reply(415);
    if (h["transfer-encoding"] || !/^\d+$/.test(h["content-length"])) return reply(400);
    if (Number(h["content-length"]) > limit) return reply(413);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    let data;
    try {
      data = snapshot(Buffer.concat(chunks));
    } catch {
      return reply(400);
    }
    reply(...save(data));
  } catch (error) {
    reply(error.code === "EEXIST" ? 503 : 500);
  }
});
server.requestTimeout = 15000;
server.listen(Number(values.port), "127.0.0.1", () => {
  host = "127.0.0.1:" + server.address().port;
  console.log("http://" + host + base);
});
