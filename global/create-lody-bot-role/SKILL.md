---
name: create-lody-bot-role
description: Design and provision a stateful, bot-like Lody Agent Role backed by Nowledge Mem (`nmem`) persistent context and a dedicated Local Project workspace (`~/lody-role/<slug>`). Use when the user wants to create a reusable domain-assistant Role with cross-session memory, seed context from prior Lody sessions, organize scattered chat files into a persistent workbench, or update an existing Role into a stateful bot. 适用于创建带 nmem 持久化上下文和专属工作区的 Lody bot 型 Agent Role。
---

# Create a Stateful Lody Bot Role (`nmem` + Workspace)

Turn a recurring domain workflow into a persistent, bot-like Lody Agent Role by combining three cleanly separated layers:

| Layer | Owns | Lives In | Never Put Here |
| --- | --- | --- | --- |
| **Lody Agent Role (`promptPrefix`)** | Invariant facts only: role & tone, evidence rules, infra topology & guardrails, stable domain architecture, workspace path, `nmem` protocol | Lody Workspace Role | Current period/sprint, single ticket/contract numbers, temporary bugs, credentials |
| **Nowledge Mem (`nmem`)** | Evolving state: active project facts, confirmed policies/decisions, open bugs & root causes, handoff checkpoints, artifact pointers | Dedicated `nmem` Space (`<slug>`, `strict`) + Agent ID (`lody-<slug>`) | Passwords, API keys, raw table dumps |
| **Local Project Workspace** | Durable files & Lody session grouping: reference docs, SQL/scripts, inputs & outputs by phase/period, `AGENTS.md` | `~/lody-role/<slug>` (non-Git folder by default) | Secrets; full external code repos (keep code repos separate) |

## Hard-Won Lody + `nmem` Mechanics

Verify these constraints up front—ignoring them causes silent memory failure:

1. **Role Memory only injects `NMEM_AGENT_ID`**: Binding `nowledge-mem` on a Lody Role only sets `NMEM_AGENT_ID=<memoryId>` in the agent process env. Runtimes without auto-hooks or `nmem` MCP (e.g., Antigravity `agy`) will not recall or save memories unless `promptPrefix` explicitly instructs them to call `nmem` CLI.
2. **Explicit `--space <slug>` is mandatory for memory read/write**: `nmem context --agent-id <id>` resolves the agent's `defaultSpace`, **but** `nmem memories search|list|add|update` and `nmem working-memory` fall back to `default` unless `--space <slug>` is passed explicitly.
3. **Working Memory requires a standard heading**: `nmem working-memory edit` returns HTTP 400 unless the Markdown body includes at least `## Focus Areas` or `## Briefing`.
4. **`lody_agent_role` cannot set `runConfig`**: `create` only accepts `{ requestId, name, description, promptPrefix, machineId, agentConfigId }`, leaves `runConfig: {}`, and posts a pending review card until the user presses **Save**. Model, reasoning effort, permission mode, and Memory binding must be pinned in **Settings -> Agent Roles** after saving.
5. **`lody project add` returns HTTP 401 inside agent sessions**: Agents can create and populate `~/lody-role/<slug>` locally, but registering it as a Lody Local Project is intentionally gated to the human via UI (`lody://settings/projects?add=local&machine=<machineId>`) or their own terminal (`lody project add ~/lody-role/<slug>`). Never try to bypass this boundary.
6. **Enabling `nmem spaces` is global**: If `nmem spaces list --json` shows `"enabled": false`, ask the user before running `nmem spaces enable`.

---

## Workflow

### 1. Discover Context, Runtimes, and `nmem` State

Before designing or mutating anything:

1. **Read prior context completely**: For any `@Session` links the user provides, paginate `lody_session_history` (`direction: "forward"`, `format: "compact"`) until exhausted. Inspect referenced local files/chat folders (`~/.lody/chats/<id>/`, `~/Downloads/`).
2. **Discover Lody targets**: Call `lody_help({ command: "lody_agent_role", detail: "full" })` and `lody_catalog` for `machines`, `agent_configs`, `agent_roles`, and `projects` (`kind: "local"`) to resolve exact `machineId`, `agentConfigId`, available models/modes, and avoid Role name collisions.
3. **Inspect local `nmem`**:
   ```bash
   nmem status
   nmem spaces list --json
   nmem agents list -j
   nmem doctor
   ```
4. **Separate the three buckets**:
   - **Invariant facts** -> `promptPrefix`
   - **Current campaign / volatile state** -> `nmem` initial memories + Working Memory
   - **Reusable documents & artifacts** -> `~/lody-role/<slug>`

### 2. Align on Key Decisions Before Mutating Global State

Present a concise design draft (Role name & slug, target machine/runtime/model/mode, invariant-vs-memory split, proposed workspace path `~/lody-role/<slug>`) and confirm only the choices not already settled by the user:

- **`nmem` isolation** (especially if Spaces is currently `disabled`):
  - *(Recommended)* Enable `nmem spaces`, create dedicated `<slug>` Space (`strict`), enroll `lody-<slug>` bound to `--default-space <slug>`.
  - Alternative: Keep Spaces disabled, stay in `default`, isolate via fixed label `-l <slug>` (note: Working Memory remains shared with `default`).
- **Context seeding**: Distill prior sessions into structured initial memories + Working Memory vs. start empty.
- **`nmem` access mode**: Direct `nmem` CLI *(recommended: zero MCP overhead, inherits `NMEM_AGENT_ID`)* vs. also staging `nmem mcp` via `lody_mcp_configure` (only on explicit user request).
- **Dedicated workspace (`~/lody-role/<slug>`)**: Whether to create a non-Git Local Project workbench and copy-consolidate existing docs/artifacts into it.

### 3. Provision `nmem` Space, Agent Identity, and Seed Memories

1. **Create Space & enroll Agent** (when dedicated Space is approved):
   ```bash
   nmem spaces enable -j   # only if currently disabled and user approved
   nmem spaces create "<Display Name>" --id <slug> --retrieval-mode strict \
     --description "<purpose>" -j
   nmem agents enroll lody-<slug> --name "<Display Name>" --role general \
     --default-space <slug> --source-app lody.ai --description "<purpose>" -j
   ```
2. **Seed structured memories** (if approved): Distill prior sessions into 4–8 focused, non-overlapping memories (`fact`, `decision`, `context`, `plan`, `procedure`), passing content via `--stdin`:
   ```bash
   nmem memories add --space <slug> --agent-id lody-<slug> --source-app lody.ai \
     -t "<title>" --unit-type <type> -i <0.7-0.9> --labels "<tag1,tag2>" --stdin -j <<'EOF'
   <distilled content — never include passwords, tokens, or raw credentials>
   EOF
   ```
   Mark any still-running or unverified handoff state explicitly as "unverified — check first on next session".
3. **Initialize Working Memory** (include `## Focus Areas` and `## Briefing`):
   ```bash
   nmem working-memory edit --space <slug> -m "# Working Memory -- <Display Name>

   ## Focus Areas
   - ...

   ## Briefing
   ..."
   ```
4. **Verify isolation & recall** (mandatory):
   ```bash
   NMEM_AGENT_ID=lody-<slug> nmem context
   nmem memories search --space <slug> "<domain keyword>" --limit 5
   nmem memories list --space <slug> --limit 10
   ```
   Confirm `Active Space` is `<slug>` (`strict`), Working Memory is clean (no bleed from `default`), and semantic search hits the seeded memories.

### 4. Create & Populate the Dedicated Workspace (`~/lody-role/<slug>`)

Prefer a **non-Git directory** so every new Lody session shares the exact same workbench instead of splitting files across Git worktrees (keep external code repos separate).

Suggested generic layout (adapt subdirs to the domain):

```text
~/lody-role/<slug>/
├── AGENTS.md                  # Workspace layout, archiving & naming rules (no overlap with promptPrefix)
├── reference/                 # Stable/long-lived docs, specs, schemas, lineage diagrams
├── data/<phase-or-period>/    # Read-only raw inputs grouped by period/milestone
├── outputs/<phase-or-period>/ # Workbooks, reports, interactive HTML previews
└── scripts/                   # Reusable local analysis/check scripts (and sql/ if DB-heavy)
```

Asset consolidation rules:
- **Copy-only**: Preserve originals in `~/.lody/chats/` and `~/Downloads/` untouched.
- **Deduplicate & unpack for usability**: Skip redundant compressed archives if the unpacked folder is copied, skip tool cache files (e.g., `.DS_Store`, `*.inspect.ndjson`), and unpack key reference archives (data dictionaries, SQL bundles) so future sessions can grep and preview files directly.
- **Update memory pointers**: Point the `nmem` artifact-index memory and Working Memory to `~/lody-role/<slug>`.

### 5. Author Non-Overfit `promptPrefix` and Propose the Role

Audit `promptPrefix` before calling `lody_agent_role`:
- **Strip volatility**: Remove one-off period IDs, contract/ticket numbers, temporary bugs, or colleague names—move those to `nmem`.
- **Keep 4–5 invariant sections**:
  1. Role identity, target audience & communication style, evidence discipline (verified vs. inferred).
  2. **`nmem` Persistent Memory Protocol** (use the template below, filling `<slug>` and `lody-<slug>`).
  3. Infrastructure topology, fixed workspace path (`~/lody-role/<slug>`), remote delegation preferences, and safety guardrails (e.g., read-only defaults on shared DBs).
  4. Stable domain/system architecture map (schemas, pipelines, immutable concepts).

Reusable `nmem` protocol block for `promptPrefix`:

```markdown
## Persistent Memory Protocol (`nmem`)
Use local `nmem` CLI for cross-session context (Agent ID: `lody-<slug>`, strict Space: `<slug>`).
Always pass `--space <slug>` explicitly to `nmem memories` and `nmem working-memory` commands so writes/reads never fall back to `default`.

- **Session start (recall first)**:
  - Run `nmem context --agent-id "${NMEM_AGENT_ID:-lody-<slug>}"` to load Working Memory.
  - When a task references prior work, decisions, bugs, or artifacts, run:
    - `nmem memories search --space <slug> "<keywords>" -n 8`
    - `nmem memories list --space <slug> -n 15`
- **During / end of session (persist)**:
  - Save durable facts, confirmed decisions, root causes, open blockers, and new artifact paths via:
    `nmem memories add --space <slug> --agent-id "${NMEM_AGENT_ID:-lody-<slug>}" --source-app lody.ai -t "<title>" --unit-type <fact|decision|procedure|plan|context|event> -i <0.6-0.9> --labels "<tags>" --stdin`
  - Prefer `nmem memories supersede` or `update` when facts change rather than stacking contradictions.
  - Keep Working Memory current via `nmem working-memory edit --space <slug> -m "..."` (or `patch`); always include `## Focus Areas` or `## Briefing`.
- **Memory hygiene**: Never write passwords, tokens, API keys, or raw bulk data into `nmem`.
```

Stage the proposal card:
- New Role: `lody_agent_role({ action: "create", arguments: { requestId, name, description, promptPrefix, machineId, agentConfigId } })`
- Updating a saved Role: read it first via `lody_catalog({ action: "agent_roles", arguments: { id } })`, then call `lody_agent_role({ action: "update", arguments: { requestId, roleId, patch } })`.

### 6. Hand Off Remaining Human Actions with Valid `lody://` Links

Report the Role proposal as **pending** until the user presses **Save**, and provide exact next-step links (only allowlisted query keys—never add extra params):

1. **Press Save** on the in-chat Role proposal card.
2. **Pin runtime & Memory** in **Settings -> Agent Roles** (`[Edit Role](lody://settings/agent-roles?role=<roleId>&machine=<machineId>)`):
   - Model, Reasoning/Thinking level, Permission mode (exact names requested by the user).
   - Memory: `nowledge-mem` -> `lody-<slug>` (if missing from dropdown, refresh once in **Settings -> Memory**: `[Refresh Memory](lody://settings/memory?machine=<machineId>)`).
3. **Register the Local Project** (if workspace was created): open **Settings -> Projects** (`[Add Local Project](lody://settings/projects?add=local&machine=<machineId>)`) and pick `~/lody-role/<slug>`, or run `lody project add ~/lody-role/<slug>` in a local terminal.
