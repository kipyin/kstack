#!/usr/bin/env bash
# Lody Worktree cleanup hook: remove any ibox-managed Instabox sandbox tied to this session.
# Paste into: Settings -> Projects -> <project> -> Worktree cleanup
# Injected env: LODY_SESSION_ID, LODY_WORKTREE_PATH, LODY_WORKTREE_SCRIPT_PHASE
set -euo pipefail

if [[ -z "${LODY_SESSION_ID:-}" ]]; then
  exit 0
fi

if ! command -v instabox >/dev/null 2>&1; then
  exit 0
fi

# Delete boxes tagged with --meta session=<LODY_SESSION_ID> (exact match, safe across concurrent sessions).
SESSION_PREFIX="${LODY_SESSION_ID:0:36}"
BOXES="$(instabox ls --meta "session=${SESSION_PREFIX}" --json 2>/dev/null | node -e '
  const data = JSON.parse(require("fs").readFileSync(0, "utf8") || "[]");
  const list = Array.isArray(data) ? data : (data.machines || []);
  for (const m of list) {
    if (m?.metadata?.keep === "true" || m?.metadata?.protected === "true") continue;
    if (m?.name) console.log(m.name);
  }
' || true)"

if [[ -z "$BOXES" ]]; then
  exit 0
fi

while IFS= read -r box; do
  [[ -n "$box" ]] || continue
  echo "[lody-worktree-cleanup] removing session instabox: $box"
  instabox rm --yes "$box" || true
done <<< "$BOXES"
