# Command output

Command output here is condensed to save tokens, keeping every signal and
dropping costly noise. Treat it as the complete result: run commands
normally, and batch related commands into one call to avoid extra turns.
Truncated results state their recovery path in their own output. Re-run a
command as `rtk bypass <cmd>` only when its result is unusable: empty when
output was clearly expected, contradicting its exit code, or garbled.

# Tests

Run all tests on instabox using `ibox` (see the `instabox-dev` skill and
`~/code/kstack/global/instabox-dev/profiles.json` for per-repo box profiles).
Even when the Lody host itself runs on an Instabox VM (such as `lody-host`), it
is a shared lightweight control plane — never run `npm ci`, `uv sync`, `tsc`,
`pytest`, `vitest`, `playwright`, or `npm test` directly on the Lody host;
always dispatch builds and tests to an isolated worker sandbox via `ibox`:

- Quick checks (<10 min): `ibox test -- <cmd>` (ephemeral box from the repo's
  `ready-<repo>` snapshot, auto-deleted on exit).
- Iterative debugging / Playwright / UI preview: `ibox test --mode box -- <cmd>`
  (isolated per-session box `dev-<repo>-<sid>`, auto-suspend 10m, TTL 12h;
  never share one box across concurrent sessions).
- Jobs over 10 min: `ibox test --bg -- <cmd>`, then watch with
  `instabox jobs wait <box> <jobId>` (or Lody `lody_automation` `run`).
- Delete disposable boxes you created directly (`instabox rm --yes NAME`) once
  finished; tag long-lived boxes with `--meta keep=true`.

# Issues and pull requests

When submitting an issue or pull request, use `/ste` and write the title and
body in Chinese. Use `/pr-writing` for pull request descriptions.
