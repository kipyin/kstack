import assert from "node:assert/strict";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";
import { skillsRepoRoot, tempDir, writeSkill } from "./testutil.js";

describe("install.sh", () => {
  it("never calls npx and copies global skills into ~/.cursor/skills", () => {
    const repo = skillsRepoRoot();
    const script = readFileSync(join(repo, "install.sh"), "utf8");
    const code = script
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");
    assert.equal(code.includes("npx"), false);

    const home = tempDir("kstack-home-");
    const result = spawnSync("bash", [join(repo, "install.sh"), "global"], {
      encoding: "utf8",
      env: { ...process.env, HOME: home },
    });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    const dest = join(home, ".cursor", "skills");
    assert.equal(existsSync(join(dest, "wizard", "SKILL.md")), true);
    assert.equal(existsSync(join(dest, "humanizer-zh", "SKILL.md")), true);
    assert.equal(existsSync(join(dest, "oil-ux", "SKILL.md")), true);
    assert.equal(existsSync(join(dest, "oil-ui-pro")), false);
    const names = readdirSync(dest);
    assert.ok(!names.includes("db-create-update"));
  });

  it("copies a project tier when selected", () => {
    const repo = skillsRepoRoot();
    const home = tempDir("kstack-home-");
    const result = spawnSync("bash", [join(repo, "install.sh"), "lighthouse"], {
      encoding: "utf8",
      env: { ...process.env, HOME: home },
    });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.equal(
      existsSync(join(home, ".cursor", "skills", "gitee-pr-workflow", "SKILL.md")),
      true,
    );
    assert.equal(existsSync(join(home, ".cursor", "skills", "wizard", "SKILL.md")), true);
  });

  it("copies a symlinked project skill as a real directory", () => {
    const repo = tempDir("kstack-repo-");
    copyFileSync(join(skillsRepoRoot(), "install.sh"), join(repo, "install.sh"));
    mkdirSync(join(repo, "global"));
    writeSkill(join(repo, "lighthub"), "demo-tool");
    mkdirSync(join(repo, "xharness"));
    symlinkSync("../lighthub/demo-tool", join(repo, "xharness", "demo-tool"));
    const home = tempDir("kstack-home-");
    const result = spawnSync("bash", [join(repo, "install.sh"), "xharness"], {
      encoding: "utf8",
      env: { ...process.env, HOME: home },
    });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    const copied = join(home, ".cursor", "skills", "demo-tool");
    assert.equal(lstatSync(copied).isDirectory(), true);
    assert.equal(lstatSync(copied).isSymbolicLink(), false);
    assert.equal(existsSync(join(copied, "SKILL.md")), true);
  });
});
