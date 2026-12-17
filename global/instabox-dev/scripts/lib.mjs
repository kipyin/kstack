import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PROFILES_PATH = resolve(__dirname, "..", "profiles.json");

export const EXCLUDED_DIRS = new Set([
  ".git",
  "node_modules",
  ".venv",
  "venv",
  ".tox",
  ".mypy_cache",
  ".pytest_cache",
  "__pycache__",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".turbo",
  ".cache",
  "coverage",
  "target",
  ".gradle",
]);

export const EXCLUDED_FILES = new Set([".DS_Store"]);

export function shellQuote(arg) {
  return `'${String(arg).replace(/'/g, `'\\''`)}'`;
}

export function sanitizeSlug(input, maxLen = 28) {
  const slug = String(input || "repo")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const safe = slug.length > 0 ? slug : "repo";
  return safe.slice(0, maxLen).replace(/-+$/g, "") || "repo";
}

export function parseRepoFromGitRemote(remoteUrl) {
  if (!remoteUrl) return null;
  const trimmed = remoteUrl.trim().replace(/\/+$/, "").replace(/\.git$/i, "");
  const match = trimmed.match(/[:/]([^:/]+)\/([^/]+)$/);
  if (!match) return null;
  return {
    owner: match[1],
    repo: match[2],
    fullName: `${match[1]}/${match[2]}`,
  };
}

export function parseRepoFromLodyPath(cwd) {
  if (!cwd) return null;
  const match = cwd.match(/\/repos\/github---([^/]+)---([^/]+)(?:\/|$)/);
  if (!match) return null;
  return {
    owner: match[1],
    repo: match[2],
    fullName: `${match[1]}/${match[2]}`,
  };
}

export function detectRepo({ explicitRepo, env = process.env, remoteUrl, cwd = process.cwd() } = {}) {
  if (explicitRepo) {
    const parts = explicitRepo.split("/");
    return parts[parts.length - 1].replace(/\.git$/i, "");
  }
  const lodyRepo = env.LODY_GITHUB_REPO;
  if (lodyRepo) {
    const parts = lodyRepo.split("/");
    return parts[parts.length - 1];
  }
  const fromRemote = parseRepoFromGitRemote(remoteUrl);
  if (fromRemote) return fromRemote.repo;
  const fromLodyPath = parseRepoFromLodyPath(cwd);
  if (fromLodyPath) return fromLodyPath.repo;
  return basename(resolve(cwd));
}

export function loadProfilesConfig(profilesPath = DEFAULT_PROFILES_PATH) {
  const raw = readFileSync(profilesPath, "utf8");
  const parsed = JSON.parse(raw);
  return {
    defaults: parsed.defaults ?? {},
    repos: parsed.repos ?? {},
  };
}

export function loadLocalOverride(repoRoot) {
  if (!repoRoot) return null;
  const path = join(repoRoot, ".instabox.json");
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8"));
}

export function resolveProfile(repoName, { config, localOverride = null, cliOverrides = {} } = {}) {
  const cfg = config ?? loadProfilesConfig();
  const slug = sanitizeSlug(repoName, 40);
  const repoEntry = cfg.repos[repoName] ?? cfg.repos[slug] ?? {};
  const merged = {
    repo: repoName,
    githubRepo: null,
    template: "universal",
    vcpus: 4,
    memMiB: 8192,
    autoSuspend: "10m",
    deleteAfter: "12h",
    runDeleteAfter: "30m",
    timeout: "10m",
    snapshot: `ready-${slug}`,
    remoteDir: `/data/workspace/${slug}`,
    lockfiles: [],
    setup: "",
    defaultCmd: "",
    keep: [],
    notes: "",
    ...cfg.defaults,
    ...repoEntry,
    ...(localOverride ?? {}),
  };

  for (const [key, value] of Object.entries(cliOverrides)) {
    if (value !== undefined && value !== null && value !== "") {
      merged[key] = value;
    }
  }
  return merged;
}

export function extractSessionShortId({ env = process.env, cwd = process.cwd() } = {}) {
  const raw = env.LODY_SESSION_ID || env.LODY_AGENT_SESSION_ID || "";
  if (raw) {
    const clean = raw.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (clean.length >= 6) return clean.slice(0, 8);
  }
  return createHash("sha256").update(resolve(cwd)).digest("hex").slice(0, 8);
}

export function sessionBoxName(repoName, { env = process.env, cwd = process.cwd() } = {}) {
  const repoSlug = sanitizeSlug(repoName, 24);
  const sid = extractSessionShortId({ env, cwd });
  return `dev-${repoSlug}-${sid}`.slice(0, 63);
}

export function runBoxName(repoName, randHex = randomBytes(4).toString("hex")) {
  const repoSlug = sanitizeSlug(repoName, 24);
  return `run-${repoSlug}-${randHex.slice(0, 8)}`.slice(0, 63);
}

export function snapBuildBoxName(repoName, randHex = randomBytes(3).toString("hex")) {
  const repoSlug = sanitizeSlug(repoName, 24);
  return `snap-${repoSlug}-${randHex.slice(0, 6)}`.slice(0, 63);
}

export function parseDurationToSeconds(raw) {
  if (typeof raw === "number" && Number.isFinite(raw)) return Math.round(raw);
  const str = String(raw || "").trim();
  if (/^\d+$/.test(str)) return Number.parseInt(str, 10);
  const match = str.match(/^(\d+(?:\.\d+)?)(s|m|h|d)$/i);
  if (!match) {
    throw new Error(`Invalid duration: ${raw}`);
  }
  const n = Number.parseFloat(match[1]);
  const unit = match[2].toLowerCase();
  const mult = unit === "s" ? 1 : unit === "m" ? 60 : unit === "h" ? 3600 : 86400;
  return Math.round(n * mult);
}

export function isUntrackedEnvFile(relPath) {
  const base = basename(relPath);
  if (base === ".env") return true;
  if (!base.startsWith(".env.")) return false;
  if (base === ".env.example" || base === ".env.sample" || base === ".env.template") return false;
  return true;
}

export function isExcludedPath(relPath, { tracked = false, keep = [] } = {}) {
  if (!relPath) return true;
  const clean = relPath.replace(/^\.\//, "");
  if (clean.startsWith("/") || clean.split("/").includes("..")) return true;
  const parts = clean.split("/");
  const base = parts[parts.length - 1];
  if (EXCLUDED_FILES.has(base) || base.startsWith("._")) return true;
  if (parts.includes(".git")) return true;
  if (tracked) return false;
  if (isUntrackedEnvFile(clean)) return true;
  const keepSet = new Set(keep);
  for (const part of parts.slice(0, -1)) {
    if (EXCLUDED_DIRS.has(part) && !keepSet.has(part)) return true;
  }
  if (EXCLUDED_DIRS.has(base) && !keepSet.has(base)) return true;
  return false;
}

export function filterSyncPaths({ tracked = [], untracked = [], keep = [], existsFn = () => true } = {}) {
  const result = new Set();
  for (const p of tracked) {
    const clean = p.replace(/^\.\//, "");
    if (!clean) continue;
    if (isExcludedPath(clean, { tracked: true, keep })) continue;
    if (!existsFn(clean)) continue;
    result.add(clean);
  }
  for (const p of untracked) {
    const clean = p.replace(/^\.\//, "");
    if (!clean) continue;
    if (isExcludedPath(clean, { tracked: false, keep })) continue;
    if (!existsFn(clean)) continue;
    result.add(clean);
  }
  return [...result].sort();
}

export function walkNonGitFiles(rootDir, { keep = [] } = {}) {
  const out = [];
  const keepSet = new Set(keep);
  function visit(relDir) {
    const absDir = relDir ? join(rootDir, relDir) : rootDir;
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (entry.name === ".git") continue;
        if (EXCLUDED_DIRS.has(entry.name) && !keepSet.has(entry.name)) continue;
        visit(rel);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        if (!isExcludedPath(rel, { tracked: false, keep })) {
          out.push(rel);
        }
      }
    }
  }
  visit("");
  return out.sort();
}

export function buildReconcileScript(remoteDir) {
  return [
    "set -euo pipefail",
    `DIR=${shellQuote(remoteDir)}`,
    'mkdir -p "$DIR"',
    'cat > "$DIR/.ibox-manifest.new"',
    'if [ -f "$DIR/.ibox-manifest" ]; then',
    '  LC_ALL=C sort -u "$DIR/.ibox-manifest" > "$DIR/.ibox-manifest.old.sorted"',
    '  LC_ALL=C sort -u "$DIR/.ibox-manifest.new" > "$DIR/.ibox-manifest.new.sorted"',
    '  LC_ALL=C comm -23 "$DIR/.ibox-manifest.old.sorted" "$DIR/.ibox-manifest.new.sorted" | while IFS= read -r rel; do',
    '    case "$rel" in ""|/*|*..*) continue ;; esac',
    '    rm -f "$DIR/$rel"',
    "  done",
    '  rm -f "$DIR/.ibox-manifest.old.sorted" "$DIR/.ibox-manifest.new.sorted"',
    "fi",
    'mv "$DIR/.ibox-manifest.new" "$DIR/.ibox-manifest"',
  ].join("\n");
}

export function computeLockHash(repoRoot, lockfiles = []) {
  const hash = createHash("sha256");
  let found = 0;
  for (const rel of [...lockfiles].sort()) {
    const abs = join(repoRoot, rel);
    if (!existsSync(abs)) continue;
    const st = lstatSync(abs);
    if (!st.isFile()) continue;
    found += 1;
    hash.update(`file:${rel}\0`);
    hash.update(readFileSync(abs));
    hash.update("\0");
  }
  if (found === 0) return "none";
  return hash.digest("hex");
}

export function buildCreateArgs({
  name,
  profile,
  useSnapshot = false,
  mode = "run",
  sessionId = "",
  extraMeta = {},
  secrets = null,
}) {
  const args = ["create", "--name", name];
  if (useSnapshot && profile.snapshot) {
    args.push("--snapshot", profile.snapshot);
  } else {
    args.push("--template", profile.template);
  }
  if (profile.vcpus && profile.memMiB) {
    args.push("--vcpus", String(profile.vcpus), "--mem-mib", String(profile.memMiB));
  }
  const deleteAfter = mode === "run" ? profile.runDeleteAfter : profile.deleteAfter;
  if (deleteAfter) {
    args.push("--delete-after", String(deleteAfter));
  }
  if (mode !== "run" && profile.autoSuspend !== undefined && profile.autoSuspend !== null && profile.autoSuspend !== "") {
    args.push("--auto-suspend", String(profile.autoSuspend));
  }
  const meta = {
    managed: "ibox",
    mode,
    repo: profile.repo,
    ...(sessionId ? { session: sessionId } : {}),
    ...extraMeta,
  };
  for (const [k, v] of Object.entries(meta)) {
    if (v !== undefined && v !== null && v !== "") {
      args.push("--meta", `${k}=${v}`);
    }
  }
  if (secrets) {
    args.push("--secrets", secrets);
  }
  return args;
}

export function buildExecArgs({ box, cwd, timeoutSeconds, background = false, stream = true, cmd }) {
  const args = ["exec"];
  if (background) {
    args.push("--background");
  }
  args.push(box);
  if (cwd) {
    args.push("--cwd", cwd);
  }
  if (!background && stream) {
    args.push("--stream");
  }
  if (!background && timeoutSeconds) {
    args.push("--timeout", String(Math.min(600, Math.max(1, Math.round(timeoutSeconds)))));
  }
  args.push("--");
  if (Array.isArray(cmd)) {
    args.push(...cmd);
  } else {
    args.push(String(cmd));
  }
  return args;
}

export function classifyAuditBoxes(
  boxes,
  {
    nowMs = Date.now(),
    staleDays = 7,
    includedDiskGiB = 200,
    storageOverageUsdPerGiBMonth = 0.08,
  } = {},
) {
  const staleThresholdMs = staleDays * 86400 * 1000;
  const groups = {
    running: [],
    protected: [],
    recent: [],
    stale: [],
  };
  let totalDiskGiB = 0;
  let staleDiskGiB = 0;

  for (const box of boxes) {
    const diskGiB = box?.storage?.sizeGiB ?? box?.spec?.persistentDiskGiB ?? 20;
    totalDiskGiB += diskGiB;
    const state = String(box?.state || "unknown").toLowerCase();
    const meta = box?.metadata ?? {};
    const updatedStr = box?.updatedAt || box?.autoSuspendedAt || box?.createdAt || null;
    const updatedMs = updatedStr ? Date.parse(updatedStr) : NaN;
    const ageDays = Number.isFinite(updatedMs) ? Math.max(0, (nowMs - updatedMs) / 86400000) : 999;

    const entry = {
      id: box.id,
      name: box.name,
      state,
      template: box?.template?.id ?? "-",
      vcpus: box?.spec?.vcpus ?? 4,
      memGiB: Math.round((box?.spec?.memMiB ?? 8192) / 1024),
      diskGiB,
      createdAt: (box?.createdAt || "-").slice(0, 10),
      updatedAt: (updatedStr || "-").slice(0, 10),
      ageDays: Number(ageDays.toFixed(1)),
      managed: meta.managed === "ibox",
      keep: meta.keep === "true" || meta.protected === "true",
      repo: meta.repo || "",
      metadata: meta,
    };

    if (state === "running" || state === "starting") {
      groups.running.push(entry);
    } else if (entry.keep) {
      groups.protected.push(entry);
    } else if (!Number.isFinite(updatedMs) || nowMs - updatedMs >= staleThresholdMs) {
      groups.stale.push(entry);
      staleDiskGiB += diskGiB;
    } else {
      groups.recent.push(entry);
    }
  }

  const overageGiB = Math.max(0, totalDiskGiB - includedDiskGiB);
  const afterGcDiskGiB = totalDiskGiB - staleDiskGiB;
  const afterGcOverageGiB = Math.max(0, afterGcDiskGiB - includedDiskGiB);
  const monthlyOverageUsd = Number((overageGiB * storageOverageUsdPerGiBMonth).toFixed(2));
  const afterGcMonthlyOverageUsd = Number((afterGcOverageGiB * storageOverageUsdPerGiBMonth).toFixed(2));

  return {
    staleDays,
    totalBoxes: boxes.length,
    totalDiskGiB,
    includedDiskGiB,
    overageGiB,
    monthlyOverageUsd,
    staleDiskGiB,
    afterGcDiskGiB,
    afterGcMonthlyOverageUsd,
    monthlySavingsUsd: Number((monthlyOverageUsd - afterGcMonthlyOverageUsd).toFixed(2)),
    groups,
  };
}

export function evaluateSnapshotFreshness(config, snapshots, { nowMs = Date.now(), staleDays = 7 } = {}) {
  const byName = new Map();
  for (const snap of snapshots) {
    byName.set(snap.name, snap);
  }
  const rows = [];
  for (const [repo, rawProfile] of Object.entries(config.repos)) {
    const profile = resolveProfile(repo, { config });
    const snap = byName.get(profile.snapshot) ?? null;
    let status = "missing";
    let ageDays = null;
    let createdAt = "-";
    if (snap) {
      const snapState = String(snap.status || snap.state || "").toLowerCase();
      createdAt = (snap.createdAt || "-").slice(0, 10);
      const createdMs = snap.createdAt ? Date.parse(snap.createdAt) : NaN;
      ageDays = Number.isFinite(createdMs) ? Number(((nowMs - createdMs) / 86400000).toFixed(1)) : null;
      if (snapState && snapState !== "ready") {
        status = snapState;
      } else if (ageDays !== null && ageDays >= staleDays) {
        status = "stale";
      } else {
        status = "ready";
      }
    }
    rows.push({
      repo,
      snapshot: profile.snapshot,
      template: profile.template,
      spec: `${profile.vcpus}c/${Math.round(profile.memMiB / 1024)}G`,
      status,
      createdAt,
      ageDays,
    });
  }
  return rows;
}
