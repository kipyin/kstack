import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { skillsRepoRoot, tempDir, writeSkill } from "./testutil.js";

function oilHome() {
  const home = tempDir("kstack-oil-");
  const roots = [".claude", ".agents", ".cursor"].map((agent) => join(home, agent, "skills"));
  const log = join(home, "calls");
  writeFileSync(join(home, "npx"), `#!/usr/bin/env bash
set -eu
echo "$3 $4 $5 $6" >> "$HOME/calls"
if [[ "$3" == install ]]; then
  mkdir -p "$6/oil-ui-pro" "$6/oil-ux"
  touch "$6/oil-ui-pro/SKILL.md" "$6/oil-ux/SKILL.md"
fi
`, { mode: 0o755 });
  const run = () => spawnSync("bash", [join(skillsRepoRoot(), "bin/oil-ui-pro")], {
    encoding: "utf8",
    env: { HOME: home, PATH: `${home}:${process.env.PATH}` },
  });
  return { home, roots, log, run };
}

describe("bin/oil-ui-pro", () => {
  it("isolates bundled skills and updates the shared Pro installation on rerun", () => {
    const { home, roots, log, run } = oilHome();
    const store = join(home, ".local/share/kstack/oil/skills");
    const pinned = writeSkill(home, "oil-ux");
    for (const root of roots) {
      mkdirSync(root, { recursive: true });
      symlinkSync(pinned, join(root, "oil-ux"));
    }
    for (const action of ["install", "update"]) {
      const result = run();
      assert.equal(result.status, 0, result.stderr);
      for (const root of roots) {
        assert.equal(realpathSync(join(root, "oil-ui-pro")), realpathSync(join(store, "oil-ui-pro")), action);
        assert.equal(realpathSync(join(root, "oil-ux")), realpathSync(pinned), action);
      }
    }
    assert.equal(readFileSync(log, "utf8"),
      `install oil-ui-pro --to ${store}\nupdate oil-ui-pro --path ${store}/oil-ui-pro\n`);
  });

  it("uses a real Claude installation in place", () => {
    const { home, log, run } = oilHome();
    const pro = writeSkill(join(home, ".claude/skills"), "oil-ui-pro");
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(log, "utf8"), `update oil-ui-pro --path ${pro}\n`);
  });

  it("stops before calling Oil CLI when another installation conflicts", () => {
    const { home, log, run } = oilHome();
    writeSkill(join(home, ".cursor/skills"), "oil-ui-pro");
    assert.equal(run().status, 1);
    assert.equal(existsSync(log), false);
  });
});
