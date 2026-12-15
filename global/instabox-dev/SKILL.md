---
name: instabox-dev
description: Use when running repo tests, iterative cloud debugging, UI previews, snapshot refreshes, or sandbox cleanup across Lody + Instabox with per-repo box profiles via `ibox`.
---

# Instabox per-repo dev & test (`ibox`)

Use `ibox` (installed in `~/.local/bin/ibox`, source in `~/code/kstack/global/instabox-dev`) so every repo gets its right template, CPU/RAM spec, warm `ready-<repo>` snapshot, incremental sync, and automatic cleanup.

> **Control-plane rule:** Even if your current session runs on a cloud Lody host inside Instabox (e.g. `lody-host`), never install dependencies or run `tsc` / `pytest` / `vitest` / `playwright` / `npm test` directly on that host. Always fan out via `ibox test` to an isolated worker sandbox so concurrent Lody sessions do not OOM.

## Choose the mode

| Workload | Command | Lifecycle |
| --- | --- | --- |
| Quick check / CI gate (<10m) | `ibox test -- <cmd>` | Ephemeral `run` box from `ready-<repo>`, auto-deleted on exit (30m server TTL fallback) |
| Iterative edit-test / Playwright / UI preview | `ibox test --mode box -- <cmd>` | Per-session `dev-<repo>-<sid>` box, auto-suspend `10m`, TTL `12h`, cleaned up on Lody archive |
| Heavy job >10m (full Playwright / evals) | `ibox test --bg -- <cmd>` | Starts detached job via `instabox exec --background`; watch with `instabox jobs wait <box> <jobId>` inside `lody_automation` `run` |
| Preview remote web server in Lody | `ibox preview <port> [--public]` | Forwards `127.0.0.1:<port>` or publishes HTTPS URL for `lody_report_preview_candidate` |

## Per-repo profiles (`profiles.json` + `.instabox.json`)

- Inspect resolved config for the current repo: `ibox profile`
- Override per repo by placing `.instabox.json` at the repo root (`template`, `vcpus`, `memMiB`, `snapshot`, `lockfiles`, `setup`, `defaultCmd`, `keep`).
- Sync preserves warm `node_modules` / `.venv` / Playwright browsers in the snapshot, deletes files removed locally via `.ibox-manifest`, and re-runs `setup` only when `.ibox-lockhash` changes (or with `--force-setup`).
- Never push untracked `.env` files; pass API keys via Instabox Org Secrets (`--secrets NAME`).

## Snapshots & hygiene

```sh
ibox snapshot ls                          # compare ready-* snapshots vs repo profiles
ibox snapshot build lightmind --fetch     # rebuild ready-lightmind from clean main
ibox snapshot build --all --stale-days 7  # refresh missing or >7d snapshots
ibox audit --stale-days 7                 # disk usage, overage estimate, stale boxes
ibox gc --stale-days 7                    # dry-run stale cleanup (add --apply to delete)
ibox rm                                   # delete current session's box early
```

- Mark long-lived boxes you never want GC'd with `--meta keep=true`.
- In Lody **Settings -> Projects -> \<project\> -> Worktree cleanup**, call `scripts/lody-worktree-cleanup.sh` so archiving a session removes its `dev-*` box automatically.
