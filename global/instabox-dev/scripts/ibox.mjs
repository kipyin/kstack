#!/usr/bin/env node
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  buildCreateArgs,
  buildExecArgs,
  classifyAuditBoxes,
  computeLockHash,
  detectRepo,
  evaluateSnapshotFreshness,
  filterSyncPaths,
  loadLocalOverride,
  loadProfilesConfig,
  parseDurationToSeconds,
  resolveProfile,
  runBoxName,
  sessionBoxName,
  shellQuote,
  snapBuildBoxName,
  walkNonGitFiles,
} from "./lib.mjs";

const HELP = `ibox — per-repo Instabox dev/test/snapshot CLI for Lody

Usage:
  ibox profile [repo] [--json]
  ibox test [--mode run|box] [--repo R] [--box NAME] [--bg] [--keep] [--no-sync]
            [--force-setup] [--timeout 10m] [--vcpus N --mem-mib M] [--template T]
            [--secrets S] [--] [cmd...]
  ibox sync [--repo R] [--box NAME] [--force-setup]
  ibox preview <remotePort> [--local PORT] [--public] [--box NAME] [--repo R]
  ibox rm [--box NAME] [--repo R]
  ibox snapshot ls [--stale-days 7] [--json]
  ibox snapshot build <repo|--all> [--dir PATH] [--stale-days 7] [--fetch] [--keep-box]
  ibox audit [--stale-days 7] [--json]
  ibox gc [--stale-days 7] [--managed-only] [--apply]

Modes:
  run (default)  One-shot box from repo's ready-* snapshot (or template), auto-deleted on exit.
  box            Per-session reusable box (dev-<repo>-<session>), auto-suspend 10m, TTL 12h.
`;

function log(msg) {
  process.stderr.write(`[ibox] ${msg}\n`);
}

function runInstaboxJson(args) {
  const res = spawnSync("instabox", [...args, "--json"], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (res.status !== 0) {
    const errText = (res.stderr || res.stdout || "").trim();
    throw new Error(`instabox ${args.join(" ")} failed (exit ${res.status}): ${errText}`);
  }
  return JSON.parse(res.stdout || "null");
}

function runInstaboxInherit(args, { input } = {}) {
  const res = spawnSync("instabox", args, {
    stdio: input !== undefined ? ["pipe", "inherit", "inherit"] : "inherit",
    input,
    maxBuffer: 64 * 1024 * 1024,
  });
  return res.status ?? 1;
}

function tryGit(cwd, args) {
  const res = spawnSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (res.status !== 0) return null;
  return res.stdout;
}

function getRepoRoot(cwd) {
  const top = tryGit(cwd, ["rev-parse", "--show-toplevel"]);
  return top ? top.trim() : resolve(cwd);
}

function getRemoteUrl(repoRoot) {
  const out = tryGit(repoRoot, ["remote", "get-url", "origin"]);
  return out ? out.trim() : "";
}

function collectLocalFiles(repoRoot, keep = []) {
  const trackedRaw = tryGit(repoRoot, ["ls-files", "-c", "-z"]);
  if (trackedRaw !== null) {
    const untrackedRaw = tryGit(repoRoot, ["ls-files", "-o", "--exclude-standard", "-z"]) ?? "";
    const tracked = trackedRaw.split("\0").filter(Boolean);
    const untracked = untrackedRaw.split("\0").filter(Boolean);
    return filterSyncPaths({
      tracked,
      untracked,
      keep,
      existsFn: (rel) => {
        try {
          lstatSync(join(repoRoot, rel));
          return true;
        } catch {
          return false;
        }
      },
    });
  }
  return walkNonGitFiles(repoRoot, { keep });
}

function listSnapshotsSafe() {
  const data = runInstaboxJson(["snapshot", "ls"]);
  return Array.isArray(data) ? data : data?.snapshots ?? [];
}

function listMachinesSafe() {
  const data = runInstaboxJson(["ls"]);
  return Array.isArray(data) ? data : data?.machines ?? [];
}

function hasReadySnapshot(snapshots, name) {
  return snapshots.some(
    (s) => s.name === name && String(s.status || s.state || "").toLowerCase() === "ready",
  );
}

async function streamTarSync({ box, repoRoot, remoteDir, files }) {
  const extractCmd = `set -euo pipefail; DIR=${shellQuote(remoteDir)}; mkdir -p "$DIR"; tar -xzf - --warning=no-unknown-keyword -C "$DIR"`;
  const fileListBuf = Buffer.from(files.join("\0") + (files.length > 0 ? "\0" : ""), "utf8");

  if (files.length > 0) {
    await new Promise((resolvePromise, rejectPromise) => {
      const tarArgs = [
        "-czf",
        "-",
        "--null",
        "--no-recursion",
        "-C",
        repoRoot,
        "-T",
        "-",
      ];
      const tarProc = spawn("tar", tarArgs, {
        env: { ...process.env, COPYFILE_DISABLE: "1" },
        stdio: ["pipe", "pipe", "pipe"],
      });
      const execProc = spawn(
        "instabox",
        ["exec", box, "--stdin", "--timeout", "300", "--", extractCmd],
        { stdio: ["pipe", "pipe", "pipe"] },
      );

      let tarErr = "";
      let execErr = "";
      tarProc.stderr.on("data", (d) => {
        tarErr += d.toString();
      });
      execProc.stderr.on("data", (d) => {
        execErr += d.toString();
      });

      tarProc.stdout.pipe(execProc.stdin);
      tarProc.stdin.end(fileListBuf);

      let tarCode = null;
      let execCode = null;
      const done = () => {
        if (tarCode === null || execCode === null) return;
        if (tarCode !== 0) {
          rejectPromise(new Error(`tar failed (${tarCode}): ${tarErr.trim()}`));
        } else if (execCode !== 0) {
          rejectPromise(new Error(`instabox sync exec failed (${execCode}): ${execErr.trim()}`));
        } else {
          resolvePromise();
        }
      };
      tarProc.on("close", (code) => {
        tarCode = code ?? 1;
        done();
      });
      execProc.on("close", (code) => {
        execCode = code ?? 1;
        done();
      });
      tarProc.on("error", rejectPromise);
      execProc.on("error", rejectPromise);
    });
  }

  const manifestText = files.length > 0 ? `${files.join("\n")}\n` : "";
  const reconcileScript = [
    "set -euo pipefail",
    `DIR=${shellQuote(remoteDir)}`,
    'mkdir -p "$DIR"',
    'cat > "$DIR/.ibox-manifest.new"',
    'if [ -f "$DIR/.ibox-manifest" ]; then',
    '  LC_ALL=C sort -u "$DIR/.ibox-manifest" > "$DIR/.ibox-manifest.old.sorted"',
    '  LC_ALL=C sort -u "$DIR/.ibox-manifest.new" > "$DIR/.ibox-manifest.new.sorted"',
    '  comm -23 "$DIR/.ibox-manifest.old.sorted" "$DIR/.ibox-manifest.new.sorted" | while IFS= read -r rel; do',
    '    case "$rel" in ""|/*|*..*) continue ;; esac',
    '    rm -f "$DIR/$rel"',
    "  done",
    '  rm -f "$DIR/.ibox-manifest.old.sorted" "$DIR/.ibox-manifest.new.sorted"',
    "fi",
    'mv "$DIR/.ibox-manifest.new" "$DIR/.ibox-manifest"',
  ].join("\n");

  const rec = spawnSync(
    "instabox",
    ["exec", box, "--stdin", "--timeout", "60", "--", reconcileScript],
    { input: manifestText, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  if (rec.status !== 0) {
    throw new Error(`manifest reconcile failed (${rec.status}): ${(rec.stderr || rec.stdout || "").trim()}`);
  }
}

function getRemoteLockHash(box, remoteDir) {
  const res = spawnSync(
    "instabox",
    ["exec", box, "--timeout", "60", "--", `cat ${shellQuote(`${remoteDir}/.ibox-lockhash`)} 2>/dev/null || true`],
    { encoding: "utf8" },
  );
  if (res.status !== 0) return "";
  return (res.stdout || "").trim();
}

function ensureRemoteSetup({ box, profile, localLockHash, forceSetup = false }) {
  if (!profile.setup) return;
  const remoteLockHash = forceSetup ? "" : getRemoteLockHash(box, profile.remoteDir);
  if (!forceSetup && remoteLockHash && remoteLockHash === localLockHash) {
    log(`deps cached (lockhash ${localLockHash.slice(0, 10)}) — skipping setup`);
    return;
  }
  log(`running setup in ${box}: ${profile.setup}`);
  const cmd = `${profile.setup} && printf '%s\\n' ${shellQuote(localLockHash)} > ${shellQuote(`${profile.remoteDir}/.ibox-lockhash`)}`;
  const code = runInstaboxInherit([
    "exec",
    box,
    "--cwd",
    profile.remoteDir,
    "--stream",
    "--timeout",
    "600",
    "--",
    cmd,
  ]);
  if (code !== 0) {
    throw new Error(`setup failed in ${box} with exit code ${code}`);
  }
}

function parseArgs(argv) {
  const flags = {};
  const positionals = [];
  let passthrough = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      passthrough = argv.slice(i + 1);
      break;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        const boolFlags = new Set([
          "json",
          "bg",
          "keep",
          "no-sync",
          "force-setup",
          "public",
          "all",
          "fetch",
          "keep-box",
          "apply",
          "managed-only",
          "help",
        ]);
        if (boolFlags.has(key) || next === undefined || next.startsWith("--")) {
          flags[key] = true;
        } else {
          flags[key] = next;
          i += 1;
        }
      }
    } else if (arg === "-h") {
      flags.help = true;
    } else {
      positionals.push(arg);
    }
  }
  return { flags, positionals, passthrough };
}

function resolveContext(flags) {
  const cwd = process.cwd();
  const repoRoot = getRepoRoot(cwd);
  const remoteUrl = getRemoteUrl(repoRoot);
  const repoName = detectRepo({
    explicitRepo: typeof flags.repo === "string" ? flags.repo : undefined,
    remoteUrl,
    cwd: repoRoot,
  });
  const config = loadProfilesConfig();
  const localOverride = loadLocalOverride(repoRoot);
  const cliOverrides = {
    template: typeof flags.template === "string" ? flags.template : undefined,
    vcpus: flags.vcpus ? Number.parseInt(String(flags.vcpus), 10) : undefined,
    memMiB: flags["mem-mib"] ? Number.parseInt(String(flags["mem-mib"]), 10) : undefined,
    snapshot: typeof flags.snapshot === "string" ? flags.snapshot : undefined,
    autoSuspend: typeof flags["auto-suspend"] === "string" ? flags["auto-suspend"] : undefined,
    deleteAfter: typeof flags["delete-after"] === "string" ? flags["delete-after"] : undefined,
    timeout: typeof flags.timeout === "string" ? flags.timeout : undefined,
  };
  const profile = resolveProfile(repoName, { config, localOverride, cliOverrides });
  return { cwd, repoRoot, repoName, config, profile };
}

function findBareRepoPath(profile) {
  if (!profile.githubRepo) return null;
  const [owner, repo] = profile.githubRepo.split("/");
  if (!owner || !repo) return null;
  const candidate = join(homedir(), ".lody", "repos", `github---${owner}---${repo}`, "bare.git");
  return existsSync(candidate) ? candidate : null;
}

function findLocalCheckoutPath(repoName) {
  const candidates = [
    join(homedir(), "code", "lightxlab", repoName),
    join(homedir(), "code", repoName),
    join(homedir(), "Code", "lightxlab", repoName),
    join(homedir(), "Code", repoName),
  ];
  for (const dir of candidates) {
    if (existsSync(dir)) return dir;
  }
  return null;
}

function stageCleanArchiveFromGit(gitDir, { fetch = false, bare = false } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), "ibox-stage-"));
  const gitBase = bare ? ["--git-dir", gitDir] : ["-C", gitDir];
  if (fetch) {
    log(`fetching latest refs in ${gitDir}`);
    spawnSync("git", [...gitBase, "fetch", "origin", "--prune"], { stdio: "inherit" });
  }
  let ref = "HEAD";
  for (const candidate of ["origin/main", "main", "origin/master", "master", "HEAD"]) {
    const check = spawnSync("git", [...gitBase, "rev-parse", "--verify", "--quiet", candidate], {
      encoding: "utf8",
    });
    if (check.status === 0) {
      ref = candidate;
      break;
    }
  }
  const sha = execFileSync("git", [...gitBase, "rev-parse", "--short", ref], { encoding: "utf8" }).trim();
  const archiveRes = spawnSync("git", [...gitBase, "archive", "--format=tar", ref], {
    maxBuffer: 256 * 1024 * 1024,
  });
  if (archiveRes.status !== 0) {
    rmSync(tmp, { recursive: true, force: true });
    throw new Error(`git archive failed for ${gitDir} (${ref})`);
  }
  const untarRes = spawnSync("tar", ["-xf", "-", "-C", tmp], { input: archiveRes.stdout });
  if (untarRes.status !== 0) {
    rmSync(tmp, { recursive: true, force: true });
    throw new Error(`tar extract failed while staging ${gitDir}`);
  }
  return { dir: tmp, sha, ref, cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
}

async function cmdProfile(flags, positionals) {
  const repoArg = positionals[0];
  const ctx = resolveContext({ ...flags, ...(repoArg ? { repo: repoArg } : {}) });
  if (flags.json) {
    console.log(JSON.stringify(ctx.profile, null, 2));
    return 0;
  }
  const p = ctx.profile;
  console.log(`repo        ${p.repo}`);
  console.log(`template    ${p.template}`);
  console.log(`spec        ${p.vcpus} vCPU / ${Math.round(p.memMiB / 1024)} GiB`);
  console.log(`snapshot    ${p.snapshot}`);
  console.log(`remoteDir   ${p.remoteDir}`);
  console.log(`lockfiles   ${p.lockfiles.length ? p.lockfiles.join(", ") : "(none)"}`);
  console.log(`setup       ${p.setup || "(none)"}`);
  console.log(`defaultCmd  ${p.defaultCmd || "(none)"}`);
  console.log(`sessionBox  ${sessionBoxName(p.repo, { cwd: ctx.repoRoot })}`);
  return 0;
}

async function cmdTest(flags, positionals, passthrough) {
  const ctx = resolveContext(flags);
  const { profile, repoRoot } = ctx;
  const bg = Boolean(flags.bg);
  const mode = bg ? "box" : flags.mode === "box" || flags.box ? "box" : "run";
  const keep = Boolean(flags.keep);
  const noSync = Boolean(flags["no-sync"]);
  const forceSetup = Boolean(flags["force-setup"]);
  const secrets = typeof flags.secrets === "string" ? flags.secrets : null;
  const cmdParts = passthrough && passthrough.length > 0 ? passthrough : positionals;
  const cmd =
    cmdParts.length > 0
      ? cmdParts.length === 1
        ? cmdParts[0]
        : cmdParts
      : profile.defaultCmd;

  if (!cmd || (Array.isArray(cmd) && cmd.length === 0)) {
    throw new Error("No test command supplied and profile has no defaultCmd. Pass: ibox test -- <cmd>");
  }

  const sessionId = (process.env.LODY_SESSION_ID || process.env.LODY_AGENT_SESSION_ID || "").slice(0, 36);
  const snapshots = listSnapshotsSafe();
  const useSnapshot = hasReadySnapshot(snapshots, profile.snapshot);
  const box =
    typeof flags.box === "string"
      ? flags.box
      : mode === "box"
        ? sessionBoxName(profile.repo, { cwd: repoRoot })
        : runBoxName(profile.repo);

  let created = false;
  let cleaned = false;

  const cleanupRunBox = () => {
    if (cleaned || !created || mode !== "run" || keep) return;
    cleaned = true;
    log(`removing ephemeral box ${box}`);
    spawnSync("instabox", ["rm", "--yes", box], { stdio: "inherit" });
  };

  if (mode === "run" && !keep) {
    process.on("SIGINT", () => {
      cleanupRunBox();
      process.exit(130);
    });
    process.on("SIGTERM", () => {
      cleanupRunBox();
      process.exit(143);
    });
  }

  try {
    let needCreate = true;
    if (mode === "box") {
      const machines = listMachinesSafe();
      const existing = machines.find((m) => m.name === box);
      if (existing) {
        needCreate = false;
        log(`reusing session box ${box} (state=${existing.state})`);
      }
    }

    if (needCreate) {
      log(
        `creating ${mode} box ${box} (${profile.vcpus}c/${Math.round(profile.memMiB / 1024)}G, ${
          useSnapshot ? `snapshot=${profile.snapshot}` : `template=${profile.template}`
        })`,
      );
      const createArgs = buildCreateArgs({
        name: box,
        profile,
        useSnapshot,
        mode,
        sessionId,
        secrets,
      });
      const createCode = runInstaboxInherit(createArgs);
      if (createCode !== 0) {
        throw new Error(`instabox create failed with exit ${createCode}`);
      }
      created = true;
    }

    if (!noSync) {
      const files = collectLocalFiles(repoRoot, profile.keep);
      log(`syncing ${files.length} file(s) -> ${box}:${profile.remoteDir}`);
      await streamTarSync({ box, repoRoot, remoteDir: profile.remoteDir, files });
      const lockHash = computeLockHash(repoRoot, profile.lockfiles);
      ensureRemoteSetup({
        box,
        profile,
        localLockHash: lockHash,
        forceSetup: forceSetup || (!useSnapshot && needCreate),
      });
    }

    const timeoutSeconds = parseDurationToSeconds(profile.timeout);
    const execArgs = buildExecArgs({
      box,
      cwd: profile.remoteDir,
      timeoutSeconds,
      background: bg,
      stream: !bg,
      cmd,
    });
    log(`running in ${box}: ${Array.isArray(cmd) ? cmd.join(" ") : cmd}`);
    const exitCode = runInstaboxInherit(execArgs);
    if (bg && exitCode === 0) {
      log(`background job started in ${box}. Watch with: instabox jobs wait ${box} <jobId>`);
    }
    if (mode === "run" && keep && created) {
      log(`kept box ${box}; delete with: instabox rm --yes ${box}`);
    }
    return exitCode;
  } finally {
    cleanupRunBox();
  }
}

async function cmdSync(flags) {
  const ctx = resolveContext(flags);
  const { profile, repoRoot } = ctx;
  const box =
    typeof flags.box === "string" ? flags.box : sessionBoxName(profile.repo, { cwd: repoRoot });
  const machines = listMachinesSafe();
  const existing = machines.find((m) => m.name === box);
  const snapshots = listSnapshotsSafe();
  const useSnapshot = hasReadySnapshot(snapshots, profile.snapshot);
  const sessionId = (process.env.LODY_SESSION_ID || process.env.LODY_AGENT_SESSION_ID || "").slice(0, 36);

  if (!existing) {
    log(`creating session box ${box}`);
    const createArgs = buildCreateArgs({
      name: box,
      profile,
      useSnapshot,
      mode: "box",
      sessionId,
    });
    const code = runInstaboxInherit(createArgs);
    if (code !== 0) throw new Error(`instabox create failed (${code})`);
  }
  const files = collectLocalFiles(repoRoot, profile.keep);
  log(`syncing ${files.length} file(s) -> ${box}:${profile.remoteDir}`);
  await streamTarSync({ box, repoRoot, remoteDir: profile.remoteDir, files });
  const lockHash = computeLockHash(repoRoot, profile.lockfiles);
  ensureRemoteSetup({
    box,
    profile,
    localLockHash: lockHash,
    forceSetup: Boolean(flags["force-setup"]) || (!useSnapshot && !existing),
  });
  return 0;
}

async function cmdPreview(flags, positionals) {
  const port = positionals[0];
  if (!port || !/^\d+$/.test(port)) {
    throw new Error("Usage: ibox preview <remotePort> [--local PORT] [--public] [--box NAME]");
  }
  const ctx = resolveContext(flags);
  const box =
    typeof flags.box === "string" ? flags.box : sessionBoxName(ctx.profile.repo, { cwd: ctx.repoRoot });
  if (flags.public) {
    return runInstaboxInherit(["port", "publish", box, port]);
  }
  const localPort = typeof flags.local === "string" ? flags.local : port;
  log(`forwarding http://127.0.0.1:${localPort} -> ${box}:${port}`);
  return runInstaboxInherit(["port-forward", box, `${localPort}:${port}`]);
}

async function cmdRm(flags) {
  const ctx = resolveContext(flags);
  const box =
    typeof flags.box === "string" ? flags.box : sessionBoxName(ctx.profile.repo, { cwd: ctx.repoRoot });
  return runInstaboxInherit(["rm", "--yes", box]);
}

async function buildOneSnapshot(repoName, { config, explicitDir, fetch = false, keepBox = false }) {
  const profile = resolveProfile(repoName, { config });
  let staged = null;
  let sourceDir = explicitDir ? resolve(explicitDir) : null;
  let commitSha = "local";

  if (!sourceDir) {
    const bare = findBareRepoPath(profile);
    if (bare) {
      staged = stageCleanArchiveFromGit(bare, { fetch, bare: true });
      sourceDir = staged.dir;
      commitSha = staged.sha;
    } else {
      const localCheckout = findLocalCheckoutPath(repoName);
      if (localCheckout) {
        if (existsSync(join(localCheckout, ".git"))) {
          staged = stageCleanArchiveFromGit(localCheckout, { fetch: false, bare: false });
          sourceDir = staged.dir;
          commitSha = staged.sha;
        } else {
          sourceDir = localCheckout;
        }
      }
    }
  }

  if (!sourceDir || !existsSync(sourceDir)) {
    throw new Error(`Cannot locate source repo for ${repoName}; pass --dir <path>`);
  }

  const box = snapBuildBoxName(repoName);
  let created = false;
  try {
    const files = staged ? walkNonGitFiles(sourceDir, { keep: profile.keep }) : collectLocalFiles(sourceDir, profile.keep);
    const lockHash = computeLockHash(sourceDir, profile.lockfiles);
    log(
      `building snapshot ${profile.snapshot} for ${repoName} (${commitSha}, ${files.length} files, ${profile.template}, ${profile.vcpus}c/${Math.round(profile.memMiB / 1024)}G)`,
    );
    const createArgs = buildCreateArgs({
      name: box,
      profile: { ...profile, runDeleteAfter: "1h" },
      useSnapshot: false,
      mode: "run",
      extraMeta: { mode: "snapshot-build" },
    });
    const createCode = runInstaboxInherit(createArgs);
    if (createCode !== 0) throw new Error(`create failed for ${box}`);
    created = true;

    await streamTarSync({ box, repoRoot: sourceDir, remoteDir: profile.remoteDir, files });

    if (profile.setup) {
      log(`installing dependencies in ${box}: ${profile.setup}`);
      const setupCmd = [
        profile.setup,
        `printf '%s\\n' ${shellQuote(lockHash)} > ${shellQuote(`${profile.remoteDir}/.ibox-lockhash`)}`,
        `printf 'repo=%s\\ncommit=%s\\nbuilt_at=%s\\n' ${shellQuote(repoName)} ${shellQuote(commitSha)} ${shellQuote(new Date().toISOString())} > ${shellQuote(`${profile.remoteDir}/.ibox-snapshot-meta`)}`,
      ].join(" && ");
      const setupCode = runInstaboxInherit([
        "exec",
        box,
        "--cwd",
        profile.remoteDir,
        "--stream",
        "--timeout",
        "600",
        "--",
        setupCmd,
      ]);
      if (setupCode !== 0) {
        throw new Error(`snapshot setup failed for ${repoName} (exit ${setupCode})`);
      }
    } else {
      runInstaboxInherit([
        "exec",
        box,
        "--cwd",
        profile.remoteDir,
        "--timeout",
        "60",
        "--",
        `printf '%s\\n' ${shellQuote(lockHash)} > .ibox-lockhash`,
      ]);
    }

    const existingSnaps = listSnapshotsSafe();
    if (existingSnaps.some((s) => s.name === profile.snapshot)) {
      log(`replacing previous snapshot ${profile.snapshot}`);
      const rmSnapCode = runInstaboxInherit(["snapshot", "rm", "--yes", profile.snapshot]);
      if (rmSnapCode !== 0) {
        throw new Error(`failed to remove old snapshot ${profile.snapshot}`);
      }
    }

    const desc = `${repoName} @ ${commitSha} (${profile.template}, ${profile.vcpus}c/${Math.round(profile.memMiB / 1024)}G)`;
    log(`saving snapshot ${profile.snapshot}...`);
    const saveCode = runInstaboxInherit([
      "snapshot",
      "save",
      box,
      "--name",
      profile.snapshot,
      "--description",
      desc,
    ]);
    if (saveCode !== 0) {
      throw new Error(`snapshot save failed for ${profile.snapshot}`);
    }
    log(`snapshot ${profile.snapshot} ready!`);
  } finally {
    if (staged) staged.cleanup();
    if (created && !keepBox) {
      log(`removing builder box ${box}`);
      spawnSync("instabox", ["rm", "--yes", box], { stdio: "inherit" });
    }
  }
}

async function cmdSnapshot(flags, positionals) {
  const sub = positionals[0] || "ls";
  const config = loadProfilesConfig();
  const staleDays = flags["stale-days"] ? Number.parseFloat(String(flags["stale-days"])) : 7;

  if (sub === "ls") {
    const snapshots = listSnapshotsSafe();
    const rows = evaluateSnapshotFreshness(config, snapshots, { staleDays });
    if (flags.json) {
      console.log(JSON.stringify(rows, null, 2));
      return 0;
    }
    console.log("REPO         SNAPSHOT          TEMPLATE       SPEC    STATUS   CREATED     AGE(d)");
    for (const r of rows) {
      console.log(
        `${r.repo.padEnd(12)} ${r.snapshot.padEnd(17)} ${r.template.padEnd(14)} ${r.spec.padEnd(7)} ${r.status.padEnd(8)} ${r.createdAt.padEnd(11)} ${r.ageDays ?? "-"}`,
      );
    }
    return 0;
  }

  if (sub === "build") {
    const targets = [];
    if (flags.all) {
      const snapshots = listSnapshotsSafe();
      const rows = evaluateSnapshotFreshness(config, snapshots, { staleDays });
      for (const r of rows) {
        if (r.status === "missing" || r.status === "stale" || flags["force-setup"]) {
          targets.push(r.repo);
        }
      }
      if (targets.length === 0) {
        log(`all snapshots are fresh (< ${staleDays}d)`);
        return 0;
      }
    } else {
      const repoArg = positionals[1] || resolveContext(flags).repoName;
      targets.push(repoArg);
    }

    let failures = 0;
    for (const repo of targets) {
      try {
        await buildOneSnapshot(repo, {
          config,
          explicitDir: typeof flags.dir === "string" ? flags.dir : undefined,
          fetch: Boolean(flags.fetch),
          keepBox: Boolean(flags["keep-box"]),
        });
      } catch (err) {
        failures += 1;
        log(`ERROR building ${repo}: ${err.message}`);
      }
    }
    return failures > 0 ? 1 : 0;
  }

  throw new Error(`Unknown snapshot subcommand: ${sub}`);
}

async function cmdAudit(flags) {
  const config = loadProfilesConfig();
  const staleDays = flags["stale-days"] ? Number.parseFloat(String(flags["stale-days"])) : 7;
  const boxes = listMachinesSafe();
  const report = classifyAuditBoxes(boxes, {
    staleDays,
    includedDiskGiB: config.defaults.includedDiskGiB ?? 200,
    storageOverageUsdPerGiBMonth: config.defaults.storageOverageUsdPerGiBMonth ?? 0.08,
  });

  if (flags.json) {
    console.log(JSON.stringify(report, null, 2));
    return 0;
  }

  console.log(
    `Boxes: ${report.totalBoxes} | Allocated /data: ${report.totalDiskGiB} GiB (included: ${report.includedDiskGiB} GiB, overage: ${report.overageGiB} GiB ≈ $${report.monthlyOverageUsd}/mo)`,
  );
  console.log(
    `Stale (>= ${report.staleDays}d): ${report.groups.stale.length} box(es), ${report.staleDiskGiB} GiB -> after GC: ${report.afterGcDiskGiB} GiB (saves ≈ $${report.monthlySavingsUsd}/mo)\n`,
  );

  const printGroup = (title, items) => {
    if (items.length === 0) return;
    console.log(`== ${title} (${items.length}) ==`);
    for (const b of items) {
      const tags = [b.repo ? `repo=${b.repo}` : "", b.managed ? "ibox" : "", b.keep ? "keep" : ""]
        .filter(Boolean)
        .join(",");
      console.log(
        `  ${b.name.padEnd(28)} ${b.state.padEnd(10)} ${`${b.vcpus}c/${b.memGiB}G/${b.diskGiB}G`.padEnd(12)} upd=${b.updatedAt} (${b.ageDays}d) ${tags}`,
      );
    }
    console.log("");
  };

  printGroup("Running (active)", report.groups.running);
  printGroup("Protected (keep=true)", report.groups.protected);
  printGroup("Recent paused", report.groups.recent);
  printGroup(`Stale candidates (>= ${report.staleDays}d)`, report.groups.stale);
  return 0;
}

async function cmdGc(flags) {
  const config = loadProfilesConfig();
  const staleDays = flags["stale-days"] ? Number.parseFloat(String(flags["stale-days"])) : 7;
  const managedOnly = Boolean(flags["managed-only"]);
  const apply = Boolean(flags.apply);
  const boxes = listMachinesSafe();
  const report = classifyAuditBoxes(boxes, {
    staleDays,
    includedDiskGiB: config.defaults.includedDiskGiB ?? 200,
    storageOverageUsdPerGiBMonth: config.defaults.storageOverageUsdPerGiBMonth ?? 0.08,
  });

  const targets = report.groups.stale.filter((b) => !managedOnly || b.managed);
  if (targets.length === 0) {
    log(`no stale boxes (>= ${staleDays}d${managedOnly ? ", managed=ibox" : ""}) found`);
    return 0;
  }

  const totalGiB = targets.reduce((sum, b) => sum + b.diskGiB, 0);
  if (!apply) {
    console.log(`Dry-run: would delete ${targets.length} stale box(es) (${totalGiB} GiB):`);
    for (const b of targets) {
      console.log(`  - ${b.name} (${b.diskGiB}G, updated ${b.updatedAt}, ${b.ageDays}d old)`);
    }
    console.log("\nRe-run with --apply to delete them.");
    return 0;
  }

  let failures = 0;
  for (const b of targets) {
    log(`deleting stale box ${b.name} (${b.diskGiB}G, ${b.ageDays}d old)`);
    const code = runInstaboxInherit(["rm", "--yes", b.name]);
    if (code !== 0) failures += 1;
  }
  return failures > 0 ? 1 : 0;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === "-h" || argv[0] === "--help" || argv[0] === "help") {
    console.log(HELP);
    process.exit(0);
  }
  const cmd = argv[0];
  const { flags, positionals, passthrough } = parseArgs(argv.slice(1));
  if (flags.help) {
    console.log(HELP);
    process.exit(0);
  }

  let code = 0;
  switch (cmd) {
    case "profile":
      code = await cmdProfile(flags, positionals);
      break;
    case "test":
      code = await cmdTest(flags, positionals, passthrough);
      break;
    case "sync":
      code = await cmdSync(flags);
      break;
    case "preview":
      code = await cmdPreview(flags, positionals);
      break;
    case "rm":
      code = await cmdRm(flags);
      break;
    case "snapshot":
      code = await cmdSnapshot(flags, positionals);
      break;
    case "audit":
      code = await cmdAudit(flags);
      break;
    case "gc":
      code = await cmdGc(flags);
      break;
    default:
      console.error(`Unknown command: ${cmd}\n`);
      console.error(HELP);
      process.exit(2);
  }
  process.exit(code);
}

main().catch((err) => {
  console.error(`[ibox] error: ${err.message}`);
  process.exit(1);
});
