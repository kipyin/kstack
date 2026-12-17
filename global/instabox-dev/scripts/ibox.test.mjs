import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  buildCreateArgs,
  buildExecArgs,
  buildReconcileScript,
  classifyAuditBoxes,
  computeLockHash,
  detectRepo,
  evaluateSnapshotFreshness,
  filterSyncPaths,
  loadProfilesConfig,
  parseDurationToSeconds,
  parseRepoFromGitRemote,
  parseRepoFromLodyPath,
  resolveProfile,
  runBoxName,
  sanitizeSlug,
  sessionBoxName,
  walkNonGitFiles,
} from "./lib.mjs";

describe("repo detection & profiles", () => {
  it("parses HTTPS and SSH git remotes", () => {
    assert.deepEqual(parseRepoFromGitRemote("https://github.com/lightxlab/lightmind.git"), {
      owner: "lightxlab",
      repo: "lightmind",
      fullName: "lightxlab/lightmind",
    });
    assert.deepEqual(parseRepoFromGitRemote("git@github.com:lightxlab/liit-csm.git"), {
      owner: "lightxlab",
      repo: "liit-csm",
      fullName: "lightxlab/liit-csm",
    });
  });

  it("parses Lody managed worktree paths", () => {
    const p = "/Users/kip/.lody/repos/github---lightxlab---lightmind/worktrees/99d01df4-19ea";
    assert.deepEqual(parseRepoFromLodyPath(p), {
      owner: "lightxlab",
      repo: "lightmind",
      fullName: "lightxlab/lightmind",
    });
  });

  it("detects repo with clear precedence", () => {
    assert.equal(
      detectRepo({
        explicitRepo: "lightxlab/ppp",
        env: { LODY_GITHUB_REPO: "lightxlab/lightmind" },
        remoteUrl: "https://github.com/lightxlab/lighthouse.git",
        cwd: "/tmp/other",
      }),
      "ppp",
    );
    assert.equal(
      detectRepo({
        env: { LODY_GITHUB_REPO: "lightxlab/lightmind" },
        remoteUrl: "https://github.com/lightxlab/lighthouse.git",
        cwd: "/tmp/other",
      }),
      "lightmind",
    );
    assert.equal(
      detectRepo({
        env: {},
        remoteUrl: "",
        cwd: "/Users/kip/.lody/repos/github---lightxlab---lighthub/worktrees/abc123",
      }),
      "lighthub",
    );
  });

  it("resolves distinct per-repo box profiles", () => {
    const cfg = loadProfilesConfig();
    const lm = resolveProfile("lightmind", { config: cfg });
    assert.equal(lm.template, "agent-browser");
    assert.equal(lm.vcpus, 8);
    assert.equal(lm.memMiB, 16384);
    assert.equal(lm.snapshot, "ready-lightmind");
    assert.equal(
      lm.defaultCmd,
      "npm run lint && npm run typecheck && npm run build:bundle && npm run smoke:bundle && npm test",
    );

    const lh = resolveProfile("lighthouse", { config: cfg });
    assert.equal(lh.template, "universal");
    assert.equal(lh.vcpus, 4);
    assert.equal(lh.memMiB, 8192);

    const cli = resolveProfile("lightcli", { config: cfg });
    assert.equal(cli.template, "universal");
    assert.equal(cli.vcpus, 2);
    assert.equal(cli.memMiB, 4096);

    const custom = resolveProfile("brand-new-repo", {
      config: cfg,
      localOverride: { vcpus: 8, memMiB: 16384 },
    });
    assert.equal(custom.template, "universal");
    assert.equal(custom.vcpus, 8);
    assert.equal(custom.snapshot, "ready-brand-new-repo");
  });
});

describe("box naming & CLI args", () => {
  it("generates valid lowercase box names under 63 chars", () => {
    const name = sessionBoxName("LightMind_Web", {
      env: { LODY_SESSION_ID: "99d01df4-19ea-45c1-98e0-26e1660d67ed" },
    });
    assert.equal(name, "dev-lightmind-web-99d01df4");
    assert.match(name, /^[a-z0-9][a-z0-9-]{0,62}$/);

    const rname = runBoxName("liit-csm", "abcdef12");
    assert.equal(rname, "run-liit-csm-abcdef12");
    assert.equal(sanitizeSlug("___"), "repo");
  });

  it("builds create args using snapshot vs template and metadata", () => {
    const cfg = loadProfilesConfig();
    const lm = resolveProfile("lightmind", { config: cfg });

    const snapArgs = buildCreateArgs({
      name: "dev-lightmind-99d01df4",
      profile: lm,
      useSnapshot: true,
      mode: "box",
      sessionId: "99d01df4",
    });
    assert.ok(snapArgs.includes("--snapshot"));
    assert.ok(snapArgs.includes("ready-lightmind"));
    assert.ok(!snapArgs.includes("--template"));
    assert.ok(snapArgs.includes("8"));
    assert.ok(snapArgs.includes("16384"));
    assert.ok(snapArgs.includes("--auto-suspend"));
    assert.ok(snapArgs.includes("session=99d01df4"));

    const runArgs = buildCreateArgs({
      name: "run-lightmind-12345678",
      profile: lm,
      useSnapshot: false,
      mode: "run",
    });
    assert.ok(runArgs.includes("--template"));
    assert.ok(runArgs.includes("agent-browser"));
    assert.ok(!runArgs.includes("--auto-suspend"));
    assert.ok(runArgs.includes("--delete-after"));
    assert.ok(runArgs.includes("30m"));
  });

  it("clamps exec timeout to 600s and omits stream in background mode", () => {
    const fg = buildExecArgs({
      box: "dev-lm-1",
      cwd: "/data/workspace/lightmind",
      timeoutSeconds: 999,
      background: false,
      cmd: "npm test",
    });
    assert.deepEqual(fg, [
      "exec",
      "dev-lm-1",
      "--cwd",
      "/data/workspace/lightmind",
      "--stream",
      "--timeout",
      "600",
      "--",
      "npm test",
    ]);

    const bg = buildExecArgs({
      box: "dev-lm-1",
      cwd: "/data/workspace/lightmind",
      timeoutSeconds: 600,
      background: true,
      cmd: ["npm", "run", "safe-zone:guard"],
    });
    assert.deepEqual(bg, [
      "exec",
      "--background",
      "dev-lm-1",
      "--cwd",
      "/data/workspace/lightmind",
      "--",
      "npm",
      "run",
      "safe-zone:guard",
    ]);
  });

  it("parses durations cleanly", () => {
    assert.equal(parseDurationToSeconds("90s"), 90);
    assert.equal(parseDurationToSeconds("10m"), 600);
    assert.equal(parseDurationToSeconds("2h"), 7200);
    assert.equal(parseDurationToSeconds("300"), 300);
    assert.throws(() => parseDurationToSeconds("bad"));
  });
});

describe("sync filtering & lock hashing", () => {
  it("uses C collation for both manifest sorts and comm", () => {
    const script = buildReconcileScript("/data/workspace/repo");
    assert.equal(script.match(/LC_ALL=C sort -u\b/g)?.length, 2);
    assert.match(script, /LC_ALL=C comm -23\b/);
  });

  it("removes only stale paths with mixed case and punctuation", () => {
    const dir = mkdtempSync(join(tmpdir(), "ibox-manifest-"));
    try {
      const locales = execFileSync("locale", ["-a"], { encoding: "utf8" }).split("\n");
      const locale = locales.find((name) => /^en_US\.utf-?8$/i.test(name)) ?? "C";
      for (const path of ["Z-old", "_keep", "a-new"]) writeFileSync(join(dir, path), "");
      const manifest = join(dir, ".ibox-manifest");
      writeFileSync(manifest, "_keep\nZ-old\n");
      const input = "a-new\n_keep\n";
      const result = spawnSync("bash", ["-c", buildReconcileScript(dir)], {
        input,
        encoding: "utf8",
        env: { ...process.env, LC_ALL: locale },
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(readdirSync(dir).sort(), [".ibox-manifest", "_keep", "a-new"]);
      assert.equal(readFileSync(manifest, "utf8"), input);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("excludes untracked .env and build/deps dirs while keeping tracked files and .env.example", () => {
    const files = filterSyncPaths({
      tracked: ["src/index.ts", "build/tracked.ts", ".env.example", "deleted.ts"],
      untracked: [
        "src/new.ts",
        ".env",
        ".env.local",
        "node_modules/a/index.js",
        ".venv/bin/python",
        ".DS_Store",
        "dist/app.js",
      ],
      existsFn: (p) => p !== "deleted.ts",
    });
    assert.deepEqual(files, [".env.example", "build/tracked.ts", "src/index.ts", "src/new.ts"]);
  });

  it("walks non-git dirs and computes deterministic lockfile hashes", () => {
    const dir = mkdtempSync(join(tmpdir(), "ibox-test-"));
    try {
      mkdirSync(join(dir, "src"));
      mkdirSync(join(dir, "node_modules/pkg"), { recursive: true });
      writeFileSync(join(dir, "src/app.ts"), "export const x = 1;\n");
      writeFileSync(join(dir, ".env"), "SECRET=1\n");
      writeFileSync(join(dir, "node_modules/pkg/index.js"), "");
      writeFileSync(join(dir, "package-lock.json"), '{"lockfileVersion":3}\n');

      const walked = walkNonGitFiles(dir);
      assert.deepEqual(walked, ["package-lock.json", "src/app.ts"]);

      const h1 = computeLockHash(dir, ["package-lock.json"]);
      const h2 = computeLockHash(dir, ["package-lock.json"]);
      assert.equal(h1, h2);
      assert.notEqual(h1, "none");

      writeFileSync(join(dir, "package-lock.json"), '{"lockfileVersion":4}\n');
      const h3 = computeLockHash(dir, ["package-lock.json"]);
      assert.notEqual(h1, h3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("audit & snapshot freshness", () => {
  it("classifies running, protected, recent, and stale boxes with disk overage math", () => {
    const nowMs = Date.parse("2026-12-15T02:00:00Z");
    const boxes = [
      {
        id: "m1",
        name: "active-run",
        state: "running",
        spec: { vcpus: 8, memMiB: 16384 },
        storage: { sizeGiB: 120 },
        updatedAt: "2026-12-15T01:00:00Z",
        metadata: {},
      },
      {
        id: "m2",
        name: "keep-box",
        state: "suspended",
        spec: { vcpus: 4, memMiB: 8192 },
        storage: { sizeGiB: 90 },
        updatedAt: "2026-11-01T00:00:00Z",
        metadata: { keep: "true" },
      },
      {
        id: "m3",
        name: "recent-box",
        state: "suspended",
        spec: { vcpus: 4, memMiB: 8192 },
        storage: { sizeGiB: 20 },
        updatedAt: "2026-12-14T00:00:00Z",
        metadata: {},
      },
      {
        id: "m4",
        name: "old-zombie",
        state: "suspended",
        spec: { vcpus: 4, memMiB: 8192 },
        storage: { sizeGiB: 40 },
        updatedAt: "2026-11-29T00:00:00Z",
        metadata: { managed: "ibox" },
      },
    ];

    const report = classifyAuditBoxes(boxes, { nowMs, staleDays: 7 });
    assert.equal(report.totalDiskGiB, 270);
    assert.equal(report.overageGiB, 70);
    assert.equal(report.monthlyOverageUsd, 5.6);
    assert.equal(report.staleDiskGiB, 40);
    assert.equal(report.monthlySavingsUsd, 3.2);
    assert.equal(report.groups.running.length, 1);
    assert.equal(report.groups.protected.length, 1);
    assert.equal(report.groups.recent.length, 1);
    assert.equal(report.groups.stale.length, 1);
    assert.equal(report.groups.stale[0].name, "old-zombie");
  });

  it("evaluates snapshot freshness across profiles", () => {
    const cfg = loadProfilesConfig();
    const nowMs = Date.parse("2026-12-15T02:00:00Z");
    const rows = evaluateSnapshotFreshness(
      cfg,
      [
        { name: "ready-lightmind", status: "Ready", createdAt: "2026-12-14T02:00:00Z" },
        { name: "ready-lighthouse", status: "Ready", createdAt: "2026-11-01T02:00:00Z" },
      ],
      { nowMs, staleDays: 7 },
    );
    const lm = rows.find((r) => r.repo === "lightmind");
    const lh = rows.find((r) => r.repo === "lighthouse");
    const cli = rows.find((r) => r.repo === "lightcli");
    assert.equal(lm.status, "ready");
    assert.equal(lh.status, "stale");
    assert.equal(cli.status, "missing");
  });
});
