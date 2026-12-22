---
name: create-lody-bot-role
description: Design and provision a stateful, bot-like Lody Agent Role backed by Nowledge Mem (`nmem`) persistent context and a dedicated Local Project workspace (`~/lody-role/<slug>`). Use when the user wants to create a reusable domain-assistant Role with cross-session memory, seed context from prior Lody sessions, organize scattered chat files into a persistent workbench, or update an existing Role into a stateful bot. 适用于创建带 nmem 持久化上下文和专属工作区的 Lody bot 型 Agent Role。
---

# Create a Stateful Lody Bot Role (`nmem` + Workspace)

Turn a recurring domain workflow into a persistent, bot-like Lody Agent Role by combining three cleanly separated layers:

| Layer | Owns | Lives In | Never Put Here |
| --- | --- | --- | --- |
| **Lody Agent Role (`promptPrefix`)** | Invariant skeleton and short pointers: role and tone, evidence rules, infra guardrails, workspace path, `nmem` protocol, architecture-map pointer, red-line pointers | Lody Workspace Role | Current period/sprint, ticket or contract numbers, temporary bugs, credentials, architecture catalogs |
| **Nowledge Mem (`nmem`)** | Evolving state: active project facts, confirmed policies/decisions, open bugs and root causes, handoff checkpoints, artifact pointers | Dedicated `nmem` Space (`<slug>`, `strict`) + Agent ID (`lody-<slug>`) | Passwords, API keys, raw table dumps |
| **Local Project Workspace** | Durable files: architecture map, ledger procedures, inputs and outputs, `AGENTS.md` | `~/lody-role/<slug>` (non-Git folder by default) | Secrets; full external code repos (keep code repos separate) |

## Hard-Won Lody + `nmem` Mechanics

Verify these constraints up front—ignoring them causes silent memory failure:

1. **Role Memory only injects `NMEM_AGENT_ID`**: Binding `nowledge-mem` on a Lody Role only sets `NMEM_AGENT_ID=<memoryId>` in the agent process env. Runtimes without auto-hooks or `nmem` MCP (e.g., Antigravity `agy`) will not recall or save memories unless `promptPrefix` explicitly instructs them to call `nmem` CLI.
2. **Explicit `--space <slug>` is mandatory for memory read/write**: `nmem context --agent-id <id>` resolves the agent's `defaultSpace`, **but** `nmem memories search|list|add|update|supersede` and `nmem working-memory` fall back to `default` unless `--space <slug>` is passed explicitly.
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
   - **Invariant skeleton** -> `promptPrefix` (pointers, not catalogs)
   - **Current campaign / volatile state** -> `nmem` initial memories + Working Memory
   - **Architecture catalogs, ledger procedures, artifacts** -> `~/lody-role/<slug>`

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
   nmem context --agent-id lody-<slug> --no-ensure
   nmem memories search --space <slug> "<domain keyword>" -n 5
   nmem memories list --space <slug> -n 10
   ```
   Confirm `Active Space` is `<slug>` (`strict`), Working Memory is clean (no bleed from `default`), and semantic search hits the seeded memories.

### 4. Create & Populate the Dedicated Workspace (`~/lody-role/<slug>`)

Prefer a **non-Git directory** so every new Lody session shares the exact same workbench instead of splitting files across Git worktrees (keep external code repos separate).

Suggested generic layout (adapt subdirs to the domain):

```text
~/lody-role/<slug>/
├── AGENTS.md                       # Long form of layout, archiving, naming, and ledger rules
├── reference/
│   └── architecture-map.md         # Schemas, table inventories, pipelines, stored-procedure catalogs
├── data/<phase-or-period>/         # Read-only raw inputs grouped by period/milestone
├── outputs/<phase-or-period>/      # Workbooks, reports, interactive HTML previews
└── scripts/                        # Reusable local analysis/check scripts (and sql/ if DB-heavy)
```

`promptPrefix` stays a skeleton. Write schemas, table inventories, pipelines, and stored-procedure catalogs to `reference/architecture-map.md`. The prefix keeps one pointer: open that file for schema, table, pipeline, or procedure questions.

Hard red lines and ledger rules (台账) that must hold in pure chat, and before this folder is a Local Project, get a one-line pointer in `promptPrefix`: the rule in one sentence, then the path of the long form. The procedure itself goes in `AGENTS.md`. Each long rule has one home. The pointer names that home and does not restate the procedure.

Asset consolidation rules:
- **Copy-only**: Preserve originals in `~/.lody/chats/` and `~/Downloads/` untouched.
- **Deduplicate & unpack for usability**: Skip redundant compressed archives if the unpacked folder is copied, skip tool cache files (e.g., `.DS_Store`, `*.inspect.ndjson`), and unpack key reference archives (data dictionaries, SQL bundles) so future sessions can grep and preview files directly.
- **Update memory pointers**: Point the `nmem` artifact-index memory and Working Memory to `~/lody-role/<slug>`.

### 5. Author Non-Overfit `promptPrefix` and Propose the Role

Audit `promptPrefix` before calling `lody_agent_role`:
- **Strip volatility**: Remove one-off period IDs, contract or ticket numbers, temporary bugs, and colleague names. Those belong in `nmem`.
- **Keep this skeleton**:
  1. Role identity, audience, tone, and evidence discipline (verified vs. inferred).
  2. **`nmem` Persistent Memory Protocol** (template below; fill `<slug>` and `lody-<slug>`).
  3. Infrastructure topology, the workspace path `~/lody-role/<slug>`, safety guardrails, and a pointer for remote delegation.
  4. The architecture-map pointer from step 4: `~/lody-role/<slug>/reference/architecture-map.md`.
  5. One-line pointers for hard red lines and ledger rules, each naming its `AGENTS.md` section.

**Companion Sub-Role.** When this bot will repeatedly send work to a jump host or another machine under a fixed model, a fixed skill set, and the same read-only red lines, create a Companion Role on that machine instead of restating the brief in every dispatch. `lody_agent_role` create on that machine. The Companion `promptPrefix` names the skills to load and carries the read-only red-line pointers. After Save, pin the fixed model in that Role's Settings. Skip a dedicated `nmem` Space unless the Companion itself must remember across sessions. The parent prefix names the Companion Role id and says to delegate with `lody_session_create` on that Role. The task message carries the task, not a second copy of the red lines.

Recall passes `--no-ensure` so the read does not create or update an Agent profile. Paste this block into `promptPrefix`:

```markdown
## Persistent Memory Protocol (`nmem`)
Use local `nmem` CLI for cross-session context (Agent ID: `lody-<slug>`, strict Space: `<slug>`).
Always pass `--space <slug>` explicitly to `nmem memories` and `nmem working-memory` commands so writes/reads never fall back to `default`.

- **Session start (recall first)**:
  - Run `nmem context --agent-id "${NMEM_AGENT_ID:-lody-<slug>}" --no-ensure` to load Working Memory.
  - When a task references prior work, decisions, bugs, or artifacts, run:
    - `nmem memories search --space <slug> "<keywords>" -n 8`
    - `nmem memories list --space <slug> -n 15`
- **During / end of session (persist)**:
  - Save durable facts, confirmed decisions, root causes, open blockers, and new artifact paths via:
    `nmem memories add --space <slug> --agent-id "${NMEM_AGENT_ID:-lody-<slug>}" --source-app lody.ai -t "<title>" --unit-type <fact|decision|procedure|plan|context|event> -i <0.6-0.9> --labels "<tags>" --stdin`
  - When a fact changes, update it in place or link the replacement. Pass `--space` on both:
    - `nmem memories update --space <slug> <id> -t "<title>" -c "<content>"`
    - `nmem memories supersede --space <slug> <old-id> <new-id>`
  - Replace Working Memory with `nmem working-memory edit --space <slug> -m "..."`. The body includes `## Focus Areas` or `## Briefing`.
  - Change one existing section with `nmem working-memory patch --space <slug> --heading "## Focus Areas" --content "..."` (`--append` adds to that section; `--stdin` supplies `--content`).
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
   - Memory: `nowledge-mem` -> `lody-<slug>`. **Important**: Refreshing **Settings -> Memory** only re-probes already linked entries; a CLI-enrolled `nmem` agent does not appear in the Role Memory picker until imported once via **Settings -> Memory -> Add memory (`添加记忆体`) -> Nowledge Mem -> Import (`导入`)** ([Open Memory Settings](lody://settings/memory?machine=<machineId>)).
3. **Register the Local Project** (if workspace was created): open **Settings -> Projects** (`[Add Local Project](lody://settings/projects?add=local&machine=<machineId>)`) and pick `~/lody-role/<slug>`, or run `lody project add ~/lody-role/<slug>` in a local terminal.

### Post-Save Verification

After the user presses Save and finishes the Settings steps, check before calling the Role ready:

1. `lody_catalog({ action: "agent_roles", arguments: { id: "<roleId>" } })`. `runConfig.memory` is `lody-<slug>`. An empty `runConfig`, or a binding to `default`, means the Memory pin did not land. Send the user back to the Role editor.
2. When a workspace was created, `lody_catalog({ action: "projects", arguments: { kind: "local", machineId: "<machineId>", query: "<slug>" } })`. Follow `nextCursor` with the same filters. The pages include `~/lody-role/<slug>` on that machine. A missing path means the Local Project is not registered.
3. Read each stateless engineering Role on this machine by id (`agent_roles` with `id`). Its `runConfig.memory` is unset. A binding to `default` attaches that Role to the shared space. Ask the user to clear it. Leave those Roles unbound while pinning the new bot.

Done when all three checks match. Until then the Role stays pending.
