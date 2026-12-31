# 1.0 compatibility contract (design)

> Status: frozen in v1.0.0 (2026-11-26), amended in v1.12.0. The contract is
> effective; changes within 1.x are additive unless a major release + deprecation
> path applies. **1.12.0 exception:** `active_repo` was removed and
> `phase_activate` was replaced by `phase_update`; messages are alert-only and
> user-addressed messages are rejected.

## 1. Why 1.0

The 0.x line moved quickly. 1.0 is not a feature milestone; it is a promise:

- existing workspaces keep parsing and keep running;
- MCP clients can rely on tool names and inputs;
- upgrades within 1.x are additive and documented;
- a breaking change is a major-version event with a migration path.

The product is still local, single-user and Claude Code-first. 1.0 does not add
authentication, remote state, a database or auto-push.

## 2. What is frozen

### 2.1 MCP tools

The tool **names**, **roles** and **input field names** are frozen. Tool text
output is human-facing and may be reworded; agents must not parse it.

| Tool | Roles | Input fields |
|---|---|---|
| `bootstrap` | all | `role`, `repo`, `domain`, `milestone`, `mailbox`, `environment`, `takeover`, `reservation` |
| `status` | all | `repo`, `full` |
| `next` | all | — |
| `doctor` | all | — |
| `questions` | all | `to`, `status`, `blocking`, `all` |
| `ask` | all | `to`, `context`, `blocking`, `blocking_note`, `options`, `recommendation`, `repo` |
| `answer` | all | `id`, `answer`, `resolution` |
| `close` | all | `id`, `resolution` |
| `send_message` | all | `to`, `to_repo`, `kind` (only `alert`), `subject`, `body`, `refs`, `blocking`, `expires_at`, `idempotency_key`, `to_milestone` |
| `inbox` | all | `role`, `repo`, `unread_only`, `include_acked`, `kind`, `limit`, `milestone` |
| `read_message` | all | `id` |
| `ack_message` | all | `id`, `note` |
| `wait_message` | all | `role`, `repo`, `timeout_ms`, `milestone` |
| `broadcast` | `main` | `kind`, `subject`, `body`, `refs` |
| `presence` | all | `session` |
| `escalate` | all | `id`, `reason` |
| `milestone_claim` | `todo`, `ops`, `main` | `milestone`, `repo` |
| `milestone_complete` | `todo`, `ops`, `main` | `milestone`, `repo` |
| `evidence_run` | `todo`, `test`, `plan`, `ops`, `main` | `command`, `milestone`, `repo`, `cwd`, `timeout_ms` |
| `milestone_accept` | `plan`, `main` | `milestone`, `repo`, `note`, `force` |
| `milestone_reject` | `plan`, `main` | `milestone`, `reason`, `repo` |
| `scope_check` | all | `milestone`, `repo`, `as_role` |
| `commit_request` | all (`root`: `main`/`user`) | `message`, `repo`, `milestone`, `files` |
| `commit_approvals` | `main`, `user` | — |
| `approve_commit` | `main`, `user` | `approval`, `approvals` |
| `commit` | all (`root`: `main`/`user`) | `approval`, `repo`, `dry_run` |
| `commit_whitelist` | `main`, `user` | `action`, `paths` |
| `markdown_allow` | `main`, `user` | `action`, `repo`, `paths`, `whitelist_action`, `reason` |
| `orca_request` | all | `command`, `reason` |
| `orca_approvals` | all | — |
| `orca_approve` | `main`, `user` | `approval` |
| `incident_open` | `main`, `user` | `kind`, `summary`, `severity`, `ttl_minutes` |
| `incident_status` | all | — |
| `incident_close` | `main`, `user` | `id`, `summary` |
| `incident_abort` | `main`, `user` | `id`, `reason` |
| `ops_request` | `todo`, `ops`, `main` | `target`, `command`, `summary`, `reason`, `artifact`, `rollback`, `repo`, `timeout_ms`, `resources`, `read_only` |
| `ops_approve` | `main`, `user` | `approval`, `approvals`, `confirm_parallel`, `parallel_reason` |
| `ops_apply` | `todo`, `ops`, `main`, `user` | `approval`, `repo`, `wait_ms` |
| `ops_status` | `todo`, `ops`, `main`, `user` | `approval`, `tail_lines` |
| `ops_approvals` | `todo`, `ops`, `main`, `user` | `all` |
| `timebox_assign` | all (authority enforced) | `to`, `title`, `window_min`, `checkpoints_min`, `description`, `start_at`, `on_miss` |
| `timebox_status` | all | `id`, `all` |
| `timebox_checkin` | all (owner) | `id`, `note`, `eta_min` |
| `timebox_request_extension` | all (owner) | `id`, `minutes`, `reason` |
| `timebox_approve_extension` | all (assigner/superior) | `id`, `approved`, `note` |
| `timebox_extend` | all (assigner/superior) | `id`, `minutes`, `reason` |
| `timebox_push` | all (supervisor/main) | `id`, `note` |
| `timebox_done` | all (owner/supervisor) | `id`, `note` |
| `timebox_cancel` | all (supervisor/user) | `id`, `reason` |
| `phase_update` | `main`, `user` | `phase`, `status`, `accept_previous` |
| `agent_spawn` | `main`, `plan`, `user` | `role`, `repo`, `milestone`, `objective`, `worktree`, `agent`, `model`, `effort`, `keep_open`, `dry_run`, `allow_overlap`, `tdd_phase`, `red_reviewed`, `handoff_note`, `environment` |
| `agent_stop` | `main`, `plan`, `user` | `role`, `repo`, `milestone`, `lane`, `reason` |
| `agent_status` | all | `refresh`, `reconcile` |
| `lane_merge` | `main`, `user` | `lane`, `repo`, `milestone`, `mode`, `merged_sha`, `force`, `release` |
| `lane_release` | `main`, `plan`, `user` | `lane`, `repo`, `milestone`, `force` |
| `lane_sync` | `main`, `plan`, `user` | `lane`, `repo`, `milestone`, `files` |
| `housekeeping` | `main`, `user` | `apply` |

**Orca and TDD.** `test` is a first-class role and TDD is the 1.14 default flow
for non-ops milestones. `plan` spawns `test` to write red tests, reviews the red
handoff, then spawns `todo` to implement with `tdd_phase="green"` and
`red_reviewed=true` (the core refuses green without it), then `test` again to
verify; `test` writes only tests and never accepts its own work. `orca.tdd:
false` disables TDD, a TODO frontmatter `tdd: false` opts one milestone out, and
ops repos are exempt. With TDD off, `todo` keeps the classic claim → complete →
accept flow and `test` is only used when explicitly spawned. A reject returns
the same todo worker to rework with `tdd_phase` reset to `green`; a verify
failure follows the same plan-led reject/rework path (no automatic
rerun-until-green), and plan decides whether a flaky test is quarantined.
Parallel ops (additive, 1.17): `ops_request.resources` declares resource keys
(default and always includes `target`), and `ops_approve.confirm_parallel` +
`ops_approve.parallel_reason` confirm an overlapping approval for parallel
execution. `agent_spawn(role="ops", milestone="Mn")` uses `ops@repo/Mn` as the
run identity; unmilestoned ops spawn keeps `ops@repo`.

Async ops visibility (additive, 1.18): `ops_apply.wait_ms` (default 10s) may
return while the command keeps running in the background; `ops_status` reports
job state (`running/succeeded/failed/timeout`), log tail and evidence path.
`commit_request`/`milestone_reject` invalidate overlapping or same-milestone
approvals; `approvals --cleanup` sweeps pending/approved approvals for
committed/rejected milestones and moved worktrees. Routine non-blocking alerts
expire after 7 days.

`agent_spawn` and `agent_stop` require Orca
(`MPT_NO_ORCA=1` forces the disabled path); `agent_status` then reports the
disabled state. `lane_merge` and `lane_release` operate on recorded lane state.
Outside Orca, the queue + dashboard relay are unchanged.

New optional inputs may be added in a minor release. New tools may be added.
Renaming or removing a tool/field requires a major release and an alias period.

The sentinel repo id `root` is part of the contract: it means the umbrella
root's allowlisted docs and is never a configured repo.

### 2.2 `program.yaml`

Frozen: field names, types and defaults.

```yaml
program: string            # defaults to the root directory name
repos:                     # component repositories
  - id: string             # unique, used as repo@id
    path: string           # relative to the root (absolute is accepted)
    branch?: string
    role?: string
    notes?: string
    doc_layout?: flat | docs  # per-repo override; absent = program value
doc_layout?: flat | docs   # program-wide document layout; absent = flat
phases:
  - id: string
    title: string          # defaults to id
    status: planned|active|accepted|done   # defaults to planned
    repos: string[]
    exit_criteria?: string[]
contracts?:                # optional
  - name: string
    ref: string
    pinned_sha?: string|null
    repos?: string[]
root_commit_allow?:        # optional; absent = built-in umbrella whitelist
  - string                  # repo-relative glob, e.g. docs/**
main_markdown_allow?:      # optional; extra Markdown main may write
  - string                  # repo-relative glob, e.g. README.md, docs/**
governance?:               # optional
  require_intake?: boolean  # new PLAN milestone/TODO needs an answered user question
orca?:                     # optional; Orca control-plane integration
  enabled?: auto | true | false
  cli?: string
  environment?: string     # default local
  hosts?: Record<string, string>  # per-repo environment/host override
  hierarchy?: strict | legacy
  lanes?: boolean
  lanes_for_ops?: boolean
  auto_add_repos?: boolean
  tdd?: boolean            # default true in 1.14; false disables the TDD flow
  session_names?: boolean   # default true; rename Orca terminal tabs on bootstrap/spawn
  spawn?: { agent?: string; agents?: Record<role, string>;
            plan?: worker|agent; ops?: worker|agent;
            todo?: worker|lane; worktree?: current|lane; keep_open?: boolean;
            timeout_ms?: number }
  mail?: { type?: question|handoff|status; priority_blocking?: high|urgent;
           timeout_ms?: number }
  timeout_ms?: number
```

`orca.timeout_ms` bounds Orca CLI calls. `spawn.agents` (additive, optional)
maps roles (`main`, `plan`, `todo`, `test`, `ops`) to Orca agent ids; a
call-level `agent_spawn(agent=...)` overrides it and `spawn.agent` remains the
fallback. `spawn.timeout_ms` and
`mail.timeout_ms` are accepted by the normalizer but are not currently read;
they are reserved for later use.

When Orca is enabled, `hierarchy` defaults to `strict` even if the `orca:`
block is absent; `hierarchy: legacy` is the explicit opt-out. Strict means
`todo`/`test -> plan@same-repo`, `plan -> main` or `todo`/`test@same-repo`,
`ops -> main`, and cross-repo via `main`; only blocking/incident escalations
may go `todo`/`test -> main`. Direct Orca CLI mutations from non-main agent
sessions (other than `worker_done`, `orchestration reply/check` and read-only
queries) are refused by the hooks and by `evidence_run`; the mpt tools are the
mutation path for them. Routine commit/ops approvals are `main`'s by default
(including self-approval); `user` is the exception path.

Main permissions (1.19): `main` has the same filesystem ACL and CLI/git/Orca
permissions as `user` (including direct `git commit`, `git push --force`,
`git merge`, spawning any role, and direct Orca mutations). The retained
boundary is ops mutation safety: remote deploy/restart/rollback commands still
require `ops_request` → `ops_apply`, and ops command conventions apply. Legacy
`main_markdown_allow`/grant tools remain accepted but no longer restrict
`main`.

Timeboxes (1.20, additive): `timebox_*` MCP tools add superior→subordinate
time windows with checkpoints, deadline warnings, overdue escalation,
owner check-ins and extension requests/approval. Assignment hierarchy is
`user → main → plan/ops → todo/test` (user may target any agent); the owner
asks the assigner for an extension and the assigner/superior approves. Web
dashboard actions call the same workflow operations; `mpt-workflow
timebox-tick` (or the dashboard's built-in tick) drives automatic pushes.
See `docs/timebox.md`.

- `root` is runtime state, not configuration; it is not written back.
- Unknown keys and hand-written comments are preserved on mutation.
- `program.yaml` stays tracked by git.
- `schema_version: 1` is written on the next mutation; a missing value is
  treated as 1. `mpt-workflow migrate` makes it explicit without rewriting
  comments.
- `doc_layout` is additive and optional. `flat` (default) is the frozen layout
  below; `docs` is opt-in and keeps the same formats under `docs/`. A per-repo
  `doc_layout` overrides the program value. Invalid values are ignored
  (treated as `flat`) and reported by `doctor`.

### 2.3 Markdown documents

| File | Frozen contract |
|---|---|
| `<repo>/PLAN.md` | milestone table `| M1 | title | ... |` and/or `### M1 — title` headings; `版本` / `状态` / `程序阶段` lines |
| `<repo>/TODO-Mn.md` | `# TODO-Mn: title`; status line `> 状态：…` (or front-matter `status:`); `**影响文件**` list (multiple blocks merge; frontmatter `files: [...]` and `<!-- files: [...] -->` also accepted); `## 验收标准`; `## 验收记录`; legacy `## 证据记录` still parsed |
| `<repo>/docs/evidence/Mn.jsonl` | tracked evidence records (one JSON object per line); full logs stay in `.workflow/runtime/evidence/` |
| `docs/agent-questions.md` | `## Q-<scope>-n to: role` heading (legacy `## Q-n` still parses), `- field: value` lines, options, answer/resolution |

#### Opt-in `doc_layout: docs`

`flat` above is frozen. With `doc_layout: docs` (or a repo override) the same
documents live at:

| Flat | Docs layout |
|---|---|
| `<repo>/PLAN.md` | `<repo>/docs/PLAN.md` |
| `<repo>/TODO-Mn.md` | `<repo>/docs/TODO-Mn.md` |
| `docs/agent-questions.md` (board) | `docs/questions/<id>.md` (one per question) + generated `docs/agent-questions.md` index |

Formats, status labels and the question lifecycle are unchanged. The index is
generated (`<!-- generated by mpt-workflow ... -->`) and must not be edited by
hand; `ask` / `answer` / `close` write the per-question file and regenerate
it. `mpt-workflow migrate --docs` previews the move; `--apply` moves the
documents, splits the board and sets `doc_layout: docs` without committing.

Status labels: `草稿`/`planned` → `待实现`/`todo_ready` → `实现中`/`implementing`
→ `待验收`/`review` → `已验收`/`accepted` → `已提交`/`committed`;
`已打回`/`rejected` is the rework branch. `committed` is derived from an
unchanged TODO record plus the commit, not solely from the status line.

The parser stays forgiving: emphasis, parenthetical notes, front-matter and
English labels continue to work. New aliases are additive; removing a label is
a breaking change.

### 2.4 CLI

Commands, positional arguments and flags are frozen:

`init`, `status`, `next`, `doctor`, `migrate`, `gc`, `questions`, `answer`,
`inbox`, `read`, `ack`, `send`, `wait`, `watch`, `escalate`, `presence`,
`approve`, `cancel`, `approvals`, `ops-list`, `ops-approve`, `ops-run`,
`ops-status`, `ops-cancel`, `timebox-list`, `timebox-tick`,
`commit`, `role`, `orca` (`orca status`, `orca stop`,
`orca lane list|merge|release`), `agent-setup`, `acl`, `web`, `mcp`, `hook`, `demo`, `version`,
`help`.

`migrate` accepts `--docs` in addition to `--apply`: it previews or applies the
opt-in docs layout described in §2.3. Without `--docs` it keeps migrating only
`schema_version` / `root`.

Exit codes: `0` success, non-zero failure. `hook pretool` and
`hook session-start` use `2` to block; the git `pre-commit` hook uses `1` (git's
hook failure convention). Help text and human output are not frozen. New flags
are additive; boolean flags accept `--flag`, `--flag=false` and `--flag false`.

### 2.5 Integration points

- Environment: `WF_ROLE`, `WF_REPO`; `WF_SESSION` optionally pins the session
  key; `WF_ALLOW_COMMIT=1` is the explicit pre-commit escape hatch.
- Orca detection: with `orca.enabled: auto` (the default), `ORCA_CLI_COMMAND`,
  `ORCA_TERMINAL_HANDLE`, `ORCA_AGENT_PANE` / `ORCA_PANE_KEY` or
  `ORCA_WORKSPACE_ID` enables Orca; `MPT_NO_ORCA=1` disables it.
  `orca.cli` / `ORCA_CLI_COMMAND` selects the CLI (`orca-ide` on Linux when
  unset).
- Session identity: each session's role/repo lease is stored under
  `.workflow/runtime/sessions/` keyed by `WF_SESSION`, Claude Code's
  `CLAUDE_CODE_SESSION_ID`, or a generated MCP connection key. There is no
  machine-wide role file.
- Hook subcommands: `hook pretool` and `hook session-start` (stdin JSON, exit
  0 allow / 2 block), and `hook pre-commit` (installed as the git hook; exit 0
  allow / 1 block).
- On-disk: `<root>/.workflow/program.yaml` and `<root>/.workflow/runtime/` (the
  runtime layout is internal and may change; only the directory boundary is
  promised). Lane worktrees carry `.mpt-root` (umbrella root pointer) and
  `.mpt-lane.json` (root/repo/milestone/lane id/actor/worktree id/branch);
  lane records live under `.workflow/runtime/lanes/` and Orca bindings under
  `.workflow/runtime/orca/`, all internal.
- Dashboard and its HTTP API are **not** a public API; they may change with the
  UI.

## 3. Change policy

| Change | Version |
|---|---|
| new tool, new optional input, new alias, new status synonym | minor |
| new `program.yaml` optional field | minor |
| wording, UI, internal runtime layout, dashboard API | patch/minor |
| remove/rename a tool or required input | major + deprecation |
| change a default that alters state semantics | major |
| change the meaning of an existing field | major |

Deprecation: announce in `CHANGELOG` and `doctor` for at least one minor
release, keep the old behavior working, then remove in the next major. When
possible, accept the old spelling as an alias for the whole 1.x line.

## 4. Migration

- 0.x workspaces are expected to run unchanged on 1.0; no bulk rewrite is
  planned.
- `program.yaml` gains `schema_version: 1` on the next write. Unknown 0.x keys
  stay untouched.
- `mpt-workflow migrate` previews (default) and `--apply`s the configuration
  migration: it adds `schema_version: 1`, removes the machine-specific `root`
  field, preserves comments/unknown keys, refuses a newer schema and is
  idempotent.
- Status labels and document headings keep their 0.x aliases.
- If a future 1.x adds a required field, `doctor` reports it and
  `mpt-workflow migrate` applies idempotent, preview-first edits.
- The upgrade guide lives in [upgrade-1.0.md](upgrade-1.0.md); deprecations are
  tracked in [deprecation.md](deprecation.md).

## 5. Contract tests

Before 1.0, freeze the surface mechanically:

1. `tests/contract.test.ts` (first version in place)
   - tool names, role matrix and input keys match a checked-in snapshot;
   - `program.yaml` fixtures normalize to the documented defaults;
   - TODO/PLAN/question fixtures parse to the documented states;
   - CLI `--help` lists every frozen command.
2. `schemas/mcp-tools.json` (generated, in place)
   - JSON Schema exported from the zod tool inputs by `npm run schemas`;
   - CI runs `npm run schemas:check` and fails when the committed file is stale.
3. `examples/` remain parsed by `tests/examples.test.ts` (already true).
4. A compat fixture runs plan → todo → evidence → accept → commit on every
   supported Node/OS matrix (`tests/compat.test.ts`).

## 6. 1.0 checklist (complete)

- [x] Tool/config/CLI snapshot test in CI (`tests/contract.test.ts`).
- [x] Generated JSON Schemas and their CI diff check.
- [x] Every 0.x status label/heading still parses (`tests/compat.test.ts`).
- [x] `doctor` warns when `schema_version` is newer than supported.
- [x] `migrate` is preview-first and idempotent.
- [x] Upgrade guide exists.
- [x] Deprecation ledger exists (`docs/deprecation.md`).
- [x] At least three release trains (0.7 → 0.10) pass.
- [x] No open P1 correctness/security findings (0.10.2 audit fixes shipped in
  0.10.3).
- [x] `CHANGELOG` has no unreleased breaking changes.

## 7. Explicit non-goals for 1.0

- Remote/multi-tenant server, authentication, shared cloud state.
- A status database or JSON cache as the record.
- Auto-push, auto-deploy, auto-merge.
- Native Windows.
- Multiple MCP clients beyond Claude Code (demand-driven; see
  [support-scope.md](support-scope.md)).
- Replacing general project management or adding chat.

## 8. Open questions

1. **Structured MCP output.** Today every tool returns text. A future
   `structuredContent` addition is additive, but deciding the shape now avoids a
   second migration later.
2. **Dashboard API stability.** Keep it internal, or freeze a read-only subset
   for integrations?
3. **MCP protocol version.** Pin the SDK major used by 1.0 and document the
   minimum client capability.
4. **`schema_version` placement.** Top-level in `program.yaml` (proposed) vs a
   separate `.workflow/schema` file.
5. **Deprecation window.** One minor release or one calendar month, whichever
   is longer?
