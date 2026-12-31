# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Ops workflow optimizations**:
  - `ops_request(read_only=true)` auto-approves statically checked read-only
    commands (`opsReadOnlyViolation`: rejects mutations, redirection, `--apply`,
    write scripts without `--dry-run/--check/--precheck/--read-only/只读`);
    auto-approved ops skip resource-conflict checks, still execute via
    `ops_apply` with evidence/logs, and remain cancelable.
  - Resource-key advisory flags prose/overlong/over-numeric resource entries
    (short keys such as `host:leaf`/`path:/...`/`dataset:cn` recommended).
  - Stale `running` ops jobs (dead PID, no `.exit`) are reconciled to
    `failed`/`timeout` by `ops_status`, CLI `ops-list`, MCP `ops_approvals` and
    `housekeeping`; `ops-list`/`ops_approvals` default to active + recent 10
    rows with `--all` / `all=true` for full history; GC now also prunes old
    finished ops job/log files.
- **Multi-domain main actors (`orca.domains`)**: optional `main@<domain>` mains
  (accepting `main@<repo>` aliases) with per-domain repo scopes and Orca bot
  mailboxes (`bot:<name>` / `orca_session_id:...`). Messages, questions,
  approvals, `next` and worker parent/reporting route by repo to the owning
  domain main; the global `main` keeps infra/ops and root policy. Domain mains
  get main-level Orca command access but are confined to their repo roots,
  lanes, PLAN/TODO/docs and their bot home; `ops_request`/`ops_apply`,
  program.yaml and root files stay global-main/user only. Adds `bootstrap.domain`,
  `mpt-workflow role main@<domain>`, `WF_DOMAIN`/`WF_ROLE=main@domain`, and the
  `lane_sync` tool to copy expanded canonical PLAN/TODO into a lane worktree.
  No `orca.domains` config preserves the single-main behavior; see
  `docs/multi-domain-main.md`.
- **Orca plugin adapter** (`orca-plugin/`): `orca-plugin.json` contributes the
  `workflow` MCP server, a read-only dashboard panel (status, next, user inbox,
  questions, pending/stale approvals and timeboxes with approve/cancel/answer/
  read/ack/timebox actions), a status bar item, the refresh command and
  `workspace.changed` refresh. The trusted worker shells out to the
  `mpt-workflow` CLI with argv arrays. Documentation: `docs/orca-plugin.md`;
  the release checklist keeps the plugin manifest version in sync.
- User-level timebox CLI actions: `mpt-workflow timebox-done`,
  `timebox-extend --minutes N` and `timebox-approve-extension --approve|--deny`
  (also used by the Orca plugin panel).
- **Orca CLI exception requests**: non-main roles can call
  `orca_request(command, reason)` for one otherwise-refused Orca CLI command;
  `main`/`user` approve with `orca_approve` (or CLI `orca-approve`) and the
  exact command is allowed for 30 minutes in both the Bash hook and
  `evidence_run`. `orca_approvals` / `orca-list` list states and `orca-cancel`
  withdraws a request; pending requests appear as `main` next actions. Reviews
  match the command token-for-token (quoting/whitespace insensitive).
- **Automatic cleanup of completed work**: `lane_merge` now auto-releases the
  lane (worktree/worker/terminal) after a successful merge unless
  `release=false`; a failed release is logged without hiding the merge.
  New `housekeeping` MCP tool / `mpt-workflow housekeeping [--apply]` reconciles
  Orca workers, releases leftover merged lanes (including `committed` lanes
  whose `merged_sha` is an ancestor of HEAD), and runs GC. `lane_release`
  falls back to git worktree removal when Orca is disabled.
- **Orca CLI skill/docs refresh**: new `skills/mpt-orca-orchestration/references/cli.md`
  documents the guard blocklist vs the allowed surface (read-only queries,
  browser `tab create` / `snapshot --interactive` / `click` / `screenshot`,
  plugin and cleanup commands) and the `orca_request` exception flow; the
  skill, AGENTS.md guide, README and troubleshooting docs now point agents at
  it and cover housekeeping.

### Fixed

- `lane_merge` now validates the full lane diff from the merge base instead of
  only the tip commit (pre-commit hook and `record` squash-check), so lanes with
  multiple commits (for example a feature commit plus a TODO/evidence follow-up)
  merge without false "unapproved file" rejections.

## [1.20.2] - 2026-12-17

### Fixed

- **Second-round QA fixes (trade_system 1.19 usage-driven)**:
  - repo-level timebox notifications now resolve only to active lanes or live recent bindings;
    stopped/settled/old bindings are not woken and repo-level targets no longer duplicate
    lane deliveries.
  - timebox notifications map to proper Orca types/priorities (routine assigned/checkpoint/
    near/extended/approved = `status` normal; extension requests = `question` high;
    overdue/manual escalation = `escalation` urgent) instead of all urgent escalations.
  - timebox idempotency keys are stable per target; duplicate persisted messages skip
    redundant Orca delivery; Orca delivery is queued and flushed outside the per-timebox lock;
    tick uses non-blocking lock acquisition and logs skipped/failed ticks.
  - tick heartbeat (`.workflow/runtime/timeboxes/.tick.json`); `doctor`, `status`,
    `timebox-list`/`timebox_status` warn when active timeboxes have no fresh tick or the
    ticker version differs.
  - corrupt timebox records are validated/skipped instead of crashing list/tick/CLI.
  - todo/test timebox targets validate the lane exists and is live (actionable error lists
    active lanes); `plan@<ops-repo>` is allowed as a timebox recipient.
  - `inbox` (MCP/CLI) defaults to unread-only and 30 rows with total/displayed counts and a
    truncation hint; `--all` / `unread_only=false` restore full history.
  - MCP `status` shows team timeboxes for main/user and repo-related timeboxes for plan/ops;
    CLI `status` / `timebox-list` show timeboxes and tick health.
  - dashboard: compact JSON API responses; collapsed old agents/lanes and relay message lists
    (expand on demand), actual relay totals with truncation hints, new actionable tiles
    (timebox attention, next steps, agent unread), preserved timebox details/focus across
    live state refreshes, and milestone chips wrap on narrow screens.
  - **ops hygiene limits**: `opsCommandAdvisory`/`opsRequestAdvisory` now flag unbounded
    `cp -a` backup directories without rotation, wildcard/recursive cleanup without a
    dry-run/keep-list plan, and `/tmp` temp paths; role rules, bootstrap guidance,
    `AGENTS.md` generation and `docs/ops.md` require backup rotation (keep current +
    latest 3 or named key versions), dry-run cleanup with explicit paths/keep lists,
    temp/one-off script/log cleanup, no new script per retry, and main approval checks.

## [1.20.1] - 2026-12-17

### Fixed

- **Timebox QA fixes**:
  - tick and all timebox mutations now share the same per-timebox lock
    (`timebox-<id>`), preventing lost check-ins/extensions/done/cancel under
    concurrent tick and MCP/Web operations.
  - repo-level targets (`todo@repo`, `test@repo`, `ops@repo`) now accept
    lane-bound owners (`role@repo/Mn`), plan actors canonicalize to
    `plan@repo` even from lane worktrees, and notifications fan out to bound
    lane mailboxes.
  - owners can no longer cancel or push their own timebox (supervisor/user
    only); `timebox_done` remains available to owners.
  - extensions approved after the deadline now start from `now` (never a past
    due date); extensions reset near/overdue reminder flags so the new deadline
    gets fresh reminders.
  - reject invalid/over-long inputs before writing (description 2000, notes
    1000, reasons 500, check-in notes 2000), normalize newlines in titles,
    validate `on_miss`, reject checkpoint offsets at/after the deadline and
    dedupe/default-filter short-window checkpoints; cap `early_sec`.
  - Web `approve-extension` requires a strict boolean `approved`; timebox
    API returns proper 400/404/409/400 for invalid/null bodies, unknown ids
    and state conflicts; `on_miss` rejects unknown values.
  - Dashboard: show description on cards, preserve expanded push logs/focus
    during auto-refresh, disable action buttons while a request is in flight,
    re-render on state transitions, keep Gantt now-line synchronized, wrap
    long text at 375px, show scheduled elapsed as 0, separate canceled counts.
  - CLI `timebox-tick` exits promptly on SIGINT/SIGTERM, rejects missing
    `--interval` values, and corrupt `program.yaml` reports a parse/read
    error instead of "not found".
  - npm package now ships `docs/timebox.md` and `schemas/mcp-tools.json`.

## [1.20.0] - 2026-12-17

### Added

- **Timeboxes (时间盒)**: superior→subordinate time windows with checkpoints,
  near-deadline warnings, overdue escalation, owner check-ins and extension
  requests/approval. New MCP tools: `timebox_assign`, `timebox_status`,
  `timebox_checkin`, `timebox_request_extension`,
  `timebox_approve_extension`, `timebox_extend`, `timebox_push`,
  `timebox_done`, `timebox_cancel`. Assignment follows
  `user -> main -> plan/ops -> todo/test`; only owners check in/request
  extensions; assigners/superiors approve or extend; `main` can call every
  web-available action through MCP.
- CLI `timebox-list` and `timebox-tick` (`--once` or daemon interval);
  the web dashboard runs a built-in 2s tick. Records are stored under
  `.workflow/runtime/timeboxes/`; states are derived from the clock.
- Dashboard **时间盒** panel with cards view (attention, active, recent done)
  and now-centered **Gantt view**, plus create/approve/deny/push/extend/done
  /cancel buttons and live countdowns. Automatic pushes are persisted in the
  normal inbox and delivered through Orca when a mailbox is bound.
- Docs: `docs/timebox.md`; status output lists the caller's timeboxes and
  pending extension/overdue items.

## [1.19.0] - 2026-12-16

### Changed

- **main 拥有与 user 相同的完整权限**（仅保留运维边界）：ACL 放开到所有 <root>/<repo> 文件；
  Bash 允许 main 直接 `git commit`/`git push`/`git merge`（含 `--force`）与所有 CLI 子命令；
  main 可直接操作 Orca、spawn 任意角色、跳过 hook 层的 blocking-question/intake 门禁。
  远端部署/重启/回滚仍必须走 `ops_request` → 批准 → `ops_apply`，`evidence_run`/Bash 的远端变更仍被拒绝。
  其他角色保持原有 ACL、消息阶梯和审批约束。
- Legacy `markdown_allow` whitelist/grant tools remain accepted for compatibility but no longer restrict main.

## [1.18.0] - 2026-12-16

### Added

- Async ops visibility: `ops_apply` runs commands in the background with live
  output in `.workflow/runtime/ops/`, waits up to `wait_ms` (default 10s), and
  returns `running` for long work; new `ops_status` MCP tool / `ops-status`
  CLI command reports state, exit code, log tail and evidence path. A shell
  wrapper records `.exit` so `ops_status` can finalize a run whose original MCP
  parent exited early. CLI `ops-run` gains `--wait-ms`.
- `mpt-workflow approvals [--all] [--cleanup] [--json]` lists actionable commit
  approvals, surfaces stale ones and cancels approvals that can no longer apply.
- `ops_request` returns advisory hints for long/inline/heredoc commands,
  relative `./` scripts, `pkill`/`killall` and long ssh one-liners; CLI and
  dashboard show the same hints.
- `docs/ops.md` and the ops skill document the short absolute-path wrapper /
  PID start-stop / log-append / config-sync conventions.

### Changed

- Commit approval hygiene: a successful commit supersedes sibling approvals
  for overlapping files/same lane or milestone; a reject supersedes open
  approvals for that milestone; `cleanupStaleApprovals` also cancels approvals
  for committed/rejected milestones. MCP `commit_approvals` only lists live
  approvals and reports how many stale ones remain.
- `next` no longer emits the noisy "仓内里程碑收尾" reminder for repos whose
  milestones are all committed.
- Routine non-blocking alerts expire after 7 days (legacy alerts without an
  expiry are retired too); `status`/agent output no longer renders handed-off
  epoch timestamps as "20803 天前".

### Fixed

- Orca worker cleanup: `worker-release` falling with Orca's "dispatch is ready;
  only a settled worker can release" now retries with `worker-stop` then
  release; reconcile also releases orphaned ready/stopped/succeeded mpt workers
  with retained terminals. Mail delivery treats completed/failed/stopped
  dispatches as dead before falling back to the terminal mailbox.

## [1.17.1] - 2026-12-16

### Fixed

- `shellGuardText()` no longer spins forever on a Bash command that starts with
  an environment assignment followed by command substitution (for example
  `f=$(ls -t ... | head -1)`). The `PreToolUse` hook could hang at 100% CPU and
  block every Claude Code tool call for such a command; it now consumes the
  `(`/`)` separator when the token scan makes no progress. Nested `git commit` /
  `systemctl restart` mutations are still detected.

## [1.17.0] - 2026-12-15

### Added

- Codex MCP setup snippet now includes `env_vars` (`ORCA_TERMINAL_HANDLE`,
  `ORCA_AGENT_PANE`, `ORCA_PANE_KEY`, `WF_ROLE`, `WF_REPO`, ...), because Codex
  filters the environment of stdio MCP servers. Without it, Codex inside an
  Orca terminal could not see its mailbox (hierarchy fell back to legacy);
  with it, Codex main binds the Orca mailbox and uses strict mail delivery.
- Parallel ops runs: `agent_spawn(role="ops", milestone="Mn")` now gives the
  worker a run-scoped identity `ops@repo/Mn`, so several ops workers can run in
  the same ops repo (unmilestoned spawn keeps the legacy single `ops@repo`
  worker). `ops_request` accepts optional `resources` (the `target` is always
  included) and conflicts against active/in-flight ops are detected by resource
  key overlap. `ops_approve` refuses overlapping approvals by default; main/user
  can confirm with `confirm_parallel=true` plus a required `parallel_reason`
  (recorded on the approval), and `ops_apply` re-checks conflicts before
  consuming the one-shot approval. Disjoint or confirmed approvals can execute
  in parallel. `ops_approvals`, `ops-list` and the dashboard show resources and
  conflicts; CLI gains `ops-approve --confirm-parallel --parallel-reason`;
  MCP input fields `resources`, `confirm_parallel` and `parallel_reason` are
  additive. See `docs/decisions/D-0003-parallel-ops.md` and `docs/ops.md`.

## [1.16.0] - 2026-12-15

### Added

- Heterogeneous agent collaboration: Codex can act as `main` while Claude Code
  or dsh act as development agents. `orca.spawn.agents` maps roles to Orca agent
  ids (call-level `agent_spawn(agent=...)` wins; `orca.spawn.agent` remains the
  fallback). `init` and lane worktree preparation write a managed `AGENTS.md`
  rules block (excluded via `.git/info/exclude` by default), and the new
  `mpt-workflow agent-setup` command prints copy-paste MCP registration snippets
  for Codex (`~/.codex/config.toml`) and dsh (`@deepseek-ai/dsh-mcp-client`
  profile patch) without editing user-global configs. In Orca terminals,
  `ORCA_TERMINAL_HANDLE` / pane env is used as a stable session key so
  `bootstrap` and the git pre-commit hook resolve the same role lease for
  non-Claude agents. `doctor` reports missing `AGENTS.md` guides and the
  configured agent map. See `docs/heterogeneous-agents.md`.
- `docs/support-scope.md` now documents Codex and dsh as supported
  collaborators with cooperative enforcement (MCP ACL, git pre-commit scope and
  approval snapshots); Claude Code keeps full `PreToolUse` hook enforcement.

### Changed

- Out-of-order plans are first-class: `currentMilestone` now prefers active work
  (`implementing` > `review` > `rejected` > `todo_ready` > planned with a TODO >
  backlog) with PLAN order as the tie-break, instead of the numerically lowest
  unfinished milestone. `next` surfaces **all** active milestones, so a
  TODO-less planned row or an accepted-but-uncommitted milestone no longer
  hides implementing/review work.
- Pre-commit scope uses the lane's milestone when bound, otherwise the active
  milestone whose `影响文件` list covers the staged files; a milestone with no
  TODO can no longer silently disable the file-list check.
- MCP `status` defaults to active/unfinished milestones; pass `full=true` to
  expand the complete history. CLI `status` gains `--full`.
- Orca mail is now liveness-aware: a dead/absent dispatch falls back to the
  binding's terminal/chat mailbox, and a failed dispatch send retries the
  terminal once. The delivery record keeps `fallback_from`, `held` and
  `receipt` (stored/held), and `deliverPending` re-resolves the mailbox on each
  retry instead of hammering a dead dispatch.
- Non-blocking alerts are sent as Orca `status` (stored, no reply expected);
  blocking alerts stay `question`, and only question/handoff deliveries are
  auto-replied on ack. This removes the question-to-finished-dispatch failures
  and the reply ceremony for routine alerts. The dashboard badge shows
  “已入队” for held mail and the fallback source.
- Worker lifecycle is now hybrid: `plan`/`ops`/`todo` stay open by default
  (`test` is disposable per red/verify). In TDD, accept flips the lane to
  `commit` and `next` asks plan to message the existing todo worker instead of
  spawning a new commit worker.
- `agent_stop`, `lane_release` and lane reuse release the settled Orca worker
  (`worker-release`). `agent_status(refresh=true)` shows worker
  state/liveness/attention/next; `agent_status(reconcile=true)` writes
  failed/stopped workers back into the lane, alerts the parent and releases the
  terminal. `doctor` summarizes attention/failed/reclaimable workers.
- Multi-machine support: `orca.hosts` maps a repo to a paired Orca environment;
  lanes/bindings/reservations record `environment`. Mail to a remote binding
  uses `--on`, worktree/repo commands use `--environment`, and remote lane
  liveness uses `worker-show --on`. The supported model is one control host plus
  a shared workspace at the same absolute path (no independent-clone federation).
- A half-migrated `doc_layout` is now readable: `status`/`next` merge TODO
  files from both the configured and alternate layout (configured wins on a
  duplicate milestone id), `todoPath` falls back to the alternate file when the
  configured path is missing, and `doctor` reports `doc-layout-mixed`. This
  fixes a moved TODO being shown as `planned` with a "rewrite TODO-M1"
  suggestion.
- `gc` now also retires terminal old Orca bindings, unclaimed reservations,
  `orca/outbox` copies and released/failed lane records under the same
  `--older-than` cutoff (dry-run by default). It also removes stale per-session
  role leases, keeping the current session's lease.
- `main` role rules and the Orca/main-intake skills now state **parallel-first**
  (split by repo/impact files; serialize only real file/host/manifest
  conflicts) and **session hygiene** (reconcile workers, close completed
  terminals, run `gc --apply` at milestone/phase boundaries).
- Orca-enabled workspaces now default to the **strict** message hierarchy even
  when `program.yaml` has no `orca:` block: `todo`/`test -> plan@same-repo`,
  `plan -> main` or `todo`/`test@same-repo`, `ops -> main`, cross-repo via
  `main`. Only blocking/incident escalations may go `todo`/`test -> main`.
  `orca.hierarchy: legacy` is the explicit opt-out.
- `next` recommends `main` for pending commit approval; `user` is the explicit
  exception path (production ops, protected paths, contract changes).
- When Orca is enabled, `status` and `doctor` report the effective hierarchy;
  `doctor` warns when it is `legacy`.

### Security

- Agent Bash and `evidence_run` refuse direct Orca CLI mutations. Agents may
  only use `worker_done`, `orchestration reply/check` and read-only queries;
  `send` of other types, `worker-start/stop/release`, `worktree` mutations and
  `repo add` must go through the mpt tools. This keeps the strict ladder and
  approval queue from being bypassed.

## [1.15.1] - 2026-12-11

### 1.15.1 — fixes

- `bootstrap` accepts the `milestone` context for a todo/test worker spawned
  with `worktree="current"` (no lane): it is used for reservation matching
  instead of demanding a registered lane. A lane inferred from the worktree
  still fails closed when it is not registered; plan/ops may carry a milestone
  only as reservation context.

## [1.15.0] - 2026-12-11

### 1.15 — documentation layout (Phase 2)

1.15.0 adds an opt-in documents layout, a migration command, and Orca session
naming. The default layout and all existing workspaces are unchanged.

- Added optional `doc_layout: flat | docs` in `program.yaml`, with a per-repo
  override. `flat` stays the default; existing workspaces are unchanged.
- In `docs` layout, PLAN/TODO live under `docs/` and each question is a file in
  `docs/questions/<id>.md`; `docs/agent-questions.md` becomes a generated,
  deterministic index. Formats, status labels and ACLs are unchanged.
- `mpt-workflow migrate --docs` previews the conversion; `--apply` moves
  PLAN/TODO, splits the question board, regenerates the index and sets
  `doc_layout: docs` (no auto-commit, idempotent, journaled rollback).
- Discovery falls back read-only to the other layout for half-migrated repos;
  `doctor` reports `doc-layout-mixed` and invalid `doc_layout` values.
- Added a docs-layout example and coverage for ACL, hooks, questions, lanes,
  file API and migration.
- Orca terminal tabs are named `repo · role · progress` on `bootstrap` and
  `agent_spawn` via `orca terminal rename`; `orca.session_names: false`
  disables it.
- An accepted TODO can be edited again: validation accepts ticked `- [x]`
  acceptance items and `parseTodo` retains them, so changing its regression
  command is no longer refused by the hook.

## [1.14.0] - 2026-12-10

### 1.14 — TDD default flow

1.14 promotes the `test` role and the TDD flow (red → green → verify → commit)
from preview to the default milestone flow for non-ops repos. TDD is on by
default: `orca.tdd: false` disables it for the program, a TODO frontmatter
`tdd: false` opts one milestone out, and ops repos are exempt. 1.14.0 also
ships the 1.13 Orca orchestration and worktree-lane work below.

#### Added

- TDD is the default 1.14 flow for non-ops milestones. `plan` spawns `test`
  (red) → `todo` (green) → `test` (verify) → `todo` (commit), then accepts.
- A `red_reviewed=true` gate on
  `agent_spawn(todo, tdd_phase="green")`: the core refuses the green spawn
  until plan has reviewed the red handoff.
- Dashboard and CLI show the TDD flow and current phase prominently when TDD is
  on (lane cards, milestone chips, Agents/Lanes panel, `status`, `orca status`
  and `orca lane list`); `orca.tdd: false` keeps the neutral classic display.
- JSDOM and CLI coverage for the 1.14 default, an `orca` block that omits
  `tdd`, and the explicit `orca.tdd: false` opt-out.

#### Changed

- Reject → the same todo worker reworks in the same lane and `tdd_phase` resets
  to `green`. A verify failure goes through the same plan-led reject/rework
  path; mpt never reruns verify until it turns green. Flaky tests are reported
  to plan, who decides whether to quarantine them.
- READMEs, `docs/document-hierarchy.md`, `docs/orca-smoke.md`,
  `docs/architecture.md`, `docs/design-1.0-contract.md`, `ROADMAP.md`, the
  Orca/milestone-loop skills and the plugin evals describe the promoted flow
  and the `red_reviewed` gate.

#### Fixed

- `evidence_run` refuses mutating `git` commands and the pre-commit hook
  rejects commits launched from an evidence command. A scoped read-only `git`
  shim on `PATH` is defense in depth: it guards the workspace, the repo
  under evidence and configured component repos (throwaway repos created by
  tests still work), but absolute `/usr/bin/git`, a custom interpreter or a
  cleared environment can bypass it; the hook and the approval flow remain
  authoritative. Evidence is not an unapproved commit channel.
- `lane_merge` merges only the approved `committed_sha`, runs the regression
  under a per-repo lock, aborts only its own merge, and the pre-commit hook
  validates the merge's second parent and file set (so a `main` committer is
  not blocked by its source ACL).
- TDD handoff hashes are frozen in the lane runtime and `handoff.md` is denied
  to `todo`/`test`; editing or deleting the document cannot re-baseline tests.
- Failed lanes stay visible, block a duplicate lane, and can be released;
  repo-less `send_message` targets are rejected; actor liveness refreshes on
  tool activity; failed Orca deliveries retry a bounded number of times.
- A lane-bound session cannot operate another milestone; dashboard approvals
  use the lane worktree for `worktree_changed`; dashboard ack replies to Orca.

### 1.13 — Orca orchestration, worktree lanes and documentation Phase 1

1.13 ships Orca orchestration, worktree lanes and documentation Phase 1
(`docs/decisions`, `docs/proposals`, `docs/milestones`, ACL/owner rules). The
`test` role and TDD flow were a 1.14 preview, behind `orca.tdd: true`; the 1.13
default was `false`.

#### Added

- Orca-native orchestration: `bootstrap` registers the terminal/chat mailbox,
  one live writer per actor, spawn reservations, Orca mail delivery with the
  existing relay format, and `ack_message` replies.
- New MCP tools: `agent_spawn`, `agent_stop`, `agent_status`, `lane_merge`,
  `lane_release`.
- `test` role and the TDD flow as a 1.14 preview (`orca.tdd: true`): plan spawns
  `test` (red) → `todo` (green) → `test` (verify) → `todo` (commit), then plan
  accepts. `test` writes tests only. With the 1.13 default (`false`), the classic
  todo flow remains primary; the red/green/verify gates are dormant.
- Per-milestone worktree lanes: one lane per `(repo, milestone)`, `.mpt-root` /
  `.mpt-lane.json` discovery, lane-aware ACL/hooks/evidence/approvals, state
  overlay, and `Mpt-Lane` commit trailers.
- Optional `orca` block in `program.yaml` (`enabled`, `hierarchy`, `lanes`,
  `tdd`, spawn/mail settings). Outside Orca behavior is unchanged; `tdd`
  defaults to `false` in 1.13 (1.14 preview).
- `scripts/orca-smoke.mjs`: dependency-free Orca smoke. It dry-runs by default
  and `--live` exercises a disposable temp umbrella/repo, `orca repo add`, a
  lane worktree, pointer preparation, a trivial supervised worker,
  stop/release and worktree cleanup. See `docs/orca-smoke.md`.
- `MPT_NO_ORCA=1` disables Orca detection for tests and offline sessions;
  `ORCA_CLI_COMMAND` overrides the CLI. Both are now documented in the READMEs
  and the 1.0 contract.

#### Changed

- `bootstrap`, `send_message`, `inbox`, `wait_message` and `evidence_run`
  gained optional lane/Orca inputs/roles. Optional inputs are appended last.
- Approvals record `lane_id`/`worktree_abs`/`branch`; commit scope and the
  pre-commit hook validate the lane worktree. Lane commits use a per-lane lock.
- `status`/`next`/CLI/dashboard show lanes, agents and Orca delivery state.
- `lane_merge` now runs the TODO's `回归命令`/`测试命令` on a `merge --no-commit`
  candidate tree and only records the merge when it exits 0 and leaves no
  unstaged/untracked changes. A TODO without a command is refused unless
  main/user explicitly `force`; the force is audited.
- The READMEs, `docs/design-1.0-contract.md` and `ROADMAP.md` document the
  `test` role and TDD flow, `agent_spawn`/`agent_stop`/`agent_status`/
  `lane_merge`/`lane_release`, worktree lanes with `.mpt-root` /
  `.mpt-lane.json`, the state overlay, the `orca` config block and
  `MPT_NO_ORCA`.

#### Fixed

- Git operations strip inherited `GIT_DIR`/`GIT_WORK_TREE` so `-C` cannot be
  retargeted; `GIT_INDEX_FILE` remains inherited for pre-commit approval checks.
- Stale approvals are superseded per `(repo, lane, milestone)` only; canonical
  approvals keep the multiple-pending behavior.

## [1.12.8] - 2026-12-10

### Added

- `main` may approve commit and ops requests, including its own. New MCP tools:
  `commit_approvals` (list pending), `approve_commit`, and `ops_approve`.
  Approvals record `approved_by: main` in the audit log.

### Changed

- `main` may run a normal `git push`, `git merge` and `gh pr merge`.
  `--force` / `--force-with-lease` / `+refspec` pushes are still refused, and
  other agent roles still cannot push.
- Bootstrap rules, skills, READMEs, ops docs and the tool contract now reflect
  main's approval and push authority. The user remains the highest authority and
  can still approve from the dashboard or CLI.

## [1.12.7] - 2026-12-09

### Added

- Light and dark dashboard screenshots in `assets/`, embedded in both READMEs.

### Changed

- Refreshed docs and examples for the 1.12 behavior: single-request `/api/overview`,
  count-based message retirement, `main` editing `program.yaml` directly, the
  three-column relay and global `ops` column. Example `program.yaml` files now
  declare `schema_version: 1`.

## [1.12.6] - 2026-12-09

### Added

- `GET /api/overview` returns the whole dashboard in one request. A
  request-scoped git cache makes status, approvals, relay and doctor reuse each
  repo's `git status`; the dashboard now makes one request instead of nine.
- `main` may edit `.workflow/program.yaml` directly (repos, phases, contracts);
  a root commit approval is still required before it lands.

### Changed

- `gc` retires messages by total count instead of age. Above `--max-messages`
  (default 1000), the oldest processed messages are removed; unread and unacked
  messages are kept. `--older-than` now applies to approvals and presence.

## [1.12.5] - 2026-12-09

### Added

- Dashboard action to cancel all stale commit approvals in one click
  (`POST /api/approvals/cleanup`). Stale-only repo rows disappear while
  “显示已失效” is off.

### Changed

- Repo milestone tracks show seven entries plus the current milestone, with an
  “展开全部 N 个” toggle, so repos with dozens of milestones no longer dominate
  the page.

## [1.12.4] - 2026-12-08

### Fixed

- Approval snapshots created on an unborn HEAD now reject an overlapping first
  commit and overlay disjoint ones, instead of reverting or dropping files.
- The managed pre-commit hook accepts a disjoint approved snapshot after HEAD
  moved, checking the merged tree supplied by the MCP commit.
- File/directory structural conflicts count as overlapping; dry-run reports the
  merged tree; the overlay commit rechecks staleness under a per-repo lock.
- Blocking questions gate `todo`/`ops`/`main` with the same role mapping as the
  pretool hook and normalize `@repo` labels.
- Skill/role prompts now require an alert to the other agent after `ask` or
  `answer`; questions addressed to `user` stay on the dashboard.
- `send --to ops` and `broadcast` use the fixed `ops`/`infra` deployment repos;
  `escalate` requires the caller to be the message recipient.
- Dashboard: the relay uses compact message cards (subject first, one metadata
  line, no repeated repo path) and quiet `—` placeholders instead of large
  dashed boxes; pending approvals stay visible when the relay API fails,
  auto-refresh preserves pane scroll, batch selections and expanded text, long
  approval fields wrap, and relay/aria labels are corrected.
- Batch ops approval now requires the visible content hash and cannot survive a
  failed ops poll; commit selections are pruned to visible, unapproved items.
- Control borders meet 3:1 contrast, the modal makes the background inert,
  expand controls expose `aria-controls`, and the relay/messages panes are named
  keyboard-scrollable regions.

## [1.12.3] - 2026-12-08

### Changed

- The three skills, bootstrap hard rules and relay prompt now require
  `read_message` + `ack_message` before acting on an alert, and route deployment
  handoffs from implementation directly to `main` instead of looping through
  todo/plan.

### Fixed

- Deployment repos are identified only by the fixed ids `ops` and `infra`; other
  repos no longer become ops targets via `role: ops`. The relay shows
  `ops@ops`/`ops@infra` globally and ignores `ops@<code-repo>` messages.

## [1.12.2] - 2026-12-08

### Changed

- The relay station is now a three-column board per repo: plan on the left,
  todo/ops in the middle, and that repo's pending commit requests on the right.
  Approval-only repos appear in program order, root approvals get their own row,
  and the standalone pending-approvals card is removed.

## [1.12.1] - 2026-12-08

### Changed

- The relay station is split by recipient: main and plan on the left, todo (or
  ops for ops repos) on the right, with each repo's two sides aligned on one
  row. An empty side shows 无待转交.

## [1.12.0] - 2026-12-08

### Changed

- Repositories advance in parallel: `active_repo` and the serial lock are gone,
  `phase_activate` is replaced by `phase_update`, and `next`/`status` cover all
  repos.
- Messages are alert-only and agent-to-agent. Workflow transitions no longer
  emit `event`, `handoff`, `question`, `answer` or `approval_request` messages,
  and no messages are delivered to the user; approvals and questions remain in
  the dashboard.
- Multiple commit requests may be pending at once. If the branch advances, an
  approved snapshot still applies when newer commits touched disjoint files;
  overlapping files must be re-requested.
- The dashboard and CLI can batch-approve commit and ops requests
  (`mpt-workflow approve <id>...`, `mpt-workflow ops-approve <id>...`).

## [1.11.1] - 2026-12-04

### Fixed

- Glob matching no longer builds a `RegExp` from the pattern. The token matcher
  keeps the same `*`, `?`, `**` and `**/` behavior while removing the dynamic
  regex sink reported by CodeQL as `js/regex-injection` (alert #2).

## [1.11.0] - 2026-12-04

### Added

- Claude Code plugin with three role playbooks: `mpt-main-intake`,
  `mpt-milestone-loop`, and `mpt-ops-incident`. Each ships with references for
  decision ownership, the question protocol, PLAN/TODO templates, acceptance,
  ops requests, rollback and incident postmortems. MCP remains the enforcement
  plane; skills provide the operating checklists.
- Runnable plugin eval cases for all three playbooks, run with
  `claude plugin eval`.
- `evidence_run` and agent Bash now refuse remote mutation commands (ssh deploy
  scripts, systemctl/docker/crontab changes, rsync/scp) with a pointer to
  `ops_request`; read-only checks stay allowed. Bootstrap responses include
  short hard rules for every role.
- Optional `governance.require_intake`: adding a PLAN milestone or writing a new
  TODO requires an answered/closed question to the user.

## [1.10.2] - 2026-12-03

### Fixed

- The Markdown whitelist row uses the same horizontal padding as message rows,
  so it aligns with the card content.
- Static dashboard files are served with `Cache-Control: no-cache`, so upgrading
  the CLI does not keep an old `index.html` with outdated behavior or wording.

## [1.10.1] - 2026-12-03

### Fixed

- Dashboard approval diff now renders the approved staged snapshot, not the
  real index; a stale/late diff response can no longer overwrite a newer modal.
- Frontend QA hardening: bounded relay/message lists, expandable long messages,
  long-id wrapping, initial card placeholders, refresh queueing, CSP/X-Frame-Options,
  hardlink-safe `/api/files`, read-only messages GET, success/confirmation
  feedback, keyboard-scrollable diff/command/timeout regions, contrast and
  draft-key fixes. `/api/approvals` filters resolved approvals before git work,
  `worktree_changed` compares the approval snapshot, and `/api/status` no longer
  ships full evidence output.

## [1.10.0] - 2026-12-03

### Fixed

- QA hardening: main blocking questions now gate main writes; incident abort/close
  revoke unused auto-approved ops and apply refuses ended incidents; ops cannot
  hand-write a TODO as accepted and main cannot bypass the ops impact list.
- Markdown grants reject protected paths, normalize paths, resolve symlinks and
  refuse hardlinked targets; whitelist updates are serialized.
- Canceled messages are terminal for expiry, ack and GC; the dashboard hides
  invalid actions, confirms cancellations and starts empty cards hidden.

### Added

- Incident break-glass: `main` can open a time-boxed incident, auto-approve its
  ops requests, and must complete `docs/incidents/<id>.md` before
  `incident_close`. The user is notified and can abort the window. See
  `docs/incidents.md`.
- `main` intake rule: large or ambiguous requirements require user questions
  before PLAN/TODO or an approach is chosen; `bootstrap(main)` and
  `session-start` inject the reminder. See `docs/main-intake.md`.

## [1.9.0] - 2026-12-02

### Added

- Messages can be canceled from the dashboard or API (`canceled` status), by the
  sender or the user. Canceled messages leave the inbox/relay, stop blocking,
  and keep an audit record.
- Dedicated `ops` role for ops repos: it can write PLAN/TODO/docs/source in its
  bound repo, claim/complete milestones, run evidence and request/apply ops
  actions, but cannot accept its own milestones. Replaces the `todo@ops` /
  `plan@ops` split.
- `main` can write additional component-repo Markdown through a global
  `main_markdown_allow` whitelist or a 30-minute exact-path write grant.
  `markdown_allow` requests either form; users approve with
  `mpt-workflow markdown-approve` or the dashboard card. Whitelist changes are
  separate approvals and write `program.yaml`; direct `main` writes to
  `program.yaml` are refused. Protected paths stay refused.

## [1.8.1] - 2026-12-02

### Fixed

- `commit_request` works in a repository whose HEAD is unborn (no first commit):
  the temporary index starts empty instead of running `git read-tree` on an
  empty object name. Both component repos and the umbrella root are covered.

## [1.8.0] - 2026-12-02

### Added

- `PLAN.md` / `TODO-Mn.md` writes are validated by the `pretool` hook before
  they land: PLAN needs a title and a valid `M`+number milestone; TODO needs a
  matching title, valid status, non-empty `**影响文件**` list and at least one
  acceptance checkbox. Bash redirects to these files are refused for agents.

## [1.7.0] - 2026-12-01

### Added

- `commit_whitelist` (main/user) lists or edits the umbrella root commit
  allowlist; it is stored as `root_commit_allow` in `.workflow/program.yaml`.
  Protected paths (`.git/**`, `.claude/**`, `.mcp.json`,
  `.workflow/runtime/**`) stay refused even if added.

## [1.6.1] - 2026-12-01

### Fixed

- Security: milestone ids are validated and lock names can no longer escape the
  locks directory, closing a path-traversal delete through `milestone_*` and
  `evidence_run`.
- Security: ACL deny rules are matched case-insensitively, so `.Claude/`,
  `.Git/` and `plan.md` cannot bypass the enforcement plane on macOS/Windows;
  agent roles can no longer hand-write `docs/evidence/**`.
- Security: the approval-aware pre-commit now compares the exact staged tree
  oid, not only file names; an out-of-band `git commit` with replaced content
  is rejected, as are canceled or superseded approvals.
- Security: open blocking questions now stop Edit/Write/Bash, not only Bash,
  and only for the repo that owns the question.
- Partial commits refuse a rename when only the new path is selected, instead
  of committing the new file while silently keeping the old one.
- Concurrent `commit_request` calls for the same repo are serialized, so two
  approvals cannot supersede each other.
- `doctor` no longer reports canceled or superseded approvals as awaiting the
  user.
- Ops approvals store a content hash, the dashboard approves the hash it
  displayed, and `ops_apply` refuses a record edited after review. Canceling an
  approval that has already started is refused, and in-flight/interrupted
  executions stay visible instead of disappearing.
- The dashboard ops card shows the execution timeout, wraps long
  target/repo lines, and lets expired approvals be cleared instead of leaving a
  dead card.
- Dashboard fixes: long unbroken text no longer widens the page on mobile,
  auto-refresh pauses while an approval file list is open, copy/activate focus
  is restored, failed panels show an explicit error instead of an empty card,
  the diff modal traps Tab, and the light-theme warning text meets contrast.
- `mpt-workflow ops-list` prints the complete command, reason, artifact,
  rollback and timeout instead of truncating the command to one line, and
  escapes terminal control characters.
- `runCommand` stops waiting for stdio held open by a daemonized child after
  its timeout, so `ops_apply` cannot hang forever.
- The Bash guard also catches shell-wrapped `git commit`/`push`, git aliases,
  versioned `npx`, and `node .../cli.js` approval/ops calls.
- `docs/ops.md` no longer describes one-shot ops action approvals as future
  work.

## [1.6.0] - 2026-12-01

### Added

- `ops_request` accepts an optional `summary` describing what the command does
  and what it affects; the dashboard shows it prominently and warns when it is
  missing.

### Changed

- The dashboard ops approval card is full-width below the relay station, wraps
  the complete command, shows target/repo/requester/local expiry, and labels
  reason/artifact/rollback separately.
- User-facing messages and documentation use plain text instead of emoji.

## [1.5.1] - 2026-11-30

### Fixed

- Relay prompts and the relay card show the sender → recipient for each
  message, so pasted context is attributable.
- A post-commit `event` notification is no longer rendered with the commit
  approval shortcut: only `approval_request` messages link to an approval.

## [1.5.0] - 2026-11-30

### Added

- **Ops action approvals.** `ops_request` (todo/main) records a one-shot
  deploy/restart/rollback approval with target, command, reason, artifact and
  rollback; the user approves with `mpt-workflow ops-approve` (or the dashboard);
  `ops_apply` executes the stored command once, appends result metadata to
  `docs/evidence/OPS.jsonl`, and keeps the full log under
  `.workflow/runtime/ops/`. Approvals expire after 60 minutes and can be
  canceled (`ops-cancel`). Agents cannot run `mpt-workflow ops-*` from Bash.
  `ops_approvals` lists states; the dashboard has a 运维审批 card.
- `docs/field-notes.md`: a real 4-repo rollout write-up — what the state machine
  bought, the working loop, habits that prevented incidents, anti-patterns and
  case notes, updated for the 1.2+ approval model.
- `docs/real-usage.md`: command-level walkthrough of the same 4-repo, 3-role
  program, milestone by milestone.
- `docs/ops.md` + `examples/ops`: a dedicated `ops` repo pattern for packaging,
  deployment, preflight/smoke checks, rollback, run summaries and decisions,
  supervised by `main` (`todo@ops` as the ops agent).

## [1.4.2] - 2026-11-27

### Performance

- `MessageStore.list()` caches parsed messages keyed by the message directory's
  mtime/size/count; cross-process writes invalidate it. A 2,000-message scan is
  now ~1 ms instead of ~26 ms, and `GET /api/relay` dropped from ~800 ms to
  ~105 ms in the synthetic bench.
- `gitInfo` uses one `git status --porcelain=v2 --branch` instead of two
  `rev-parse` calls plus `status`, roughly halving `status` time.
- Added `npm run bench` and [docs/performance.md](docs/performance.md) with
  methodology and numbers.

## [1.4.1] - 2026-11-26

### Changed

- `phase_activate` no longer sends an inbox message for the active-repo switch
  (it stays in `status`/`next` + the audit log). The dashboard relay only shows
  actionable messages and hides pure `event` notifications.

## [1.4.0] - 2026-11-26

### Changed

- New question ids include the repo scope (`Q-<repo>-001`, `Q-root-001`); legacy
  `Q-001` ids still parse, and `status`/`next` also print the repo.

## [1.3.1] - 2026-11-26

### Fixed

- `milestone_complete` now records the verified SHA at implementation completion
  (not only at accept), so the TODO no longer lags between review and acceptance.
- `bootstrap` says “no unread messages” with a timestamp and points to `inbox`
  for messages that arrive afterwards.
- `setTodoSha` updates an existing frontmatter `sha:` instead of inserting a
  duplicate key.

## [1.3.0] - 2026-11-26

### Added

- **Tracked evidence file.** `evidence_run` now appends a truncated JSONL record
  to `<repo>/docs/evidence/<M>.jsonl` (full logs stay under
  `.workflow/runtime/evidence/`) instead of dirtying the TODO. Legacy
  `## 证据记录` sections are still parsed; `docs/evidence/**` is treated as
  machine-managed for scope/ACL.
- **Short approval ids.** New approvals use `ap-<base36 time>-<hex>`; CLI/MCP
  accept a unique prefix (`mpt-workflow approve ap-m3k9`).
- **`mpt-workflow cancel <approval-id>`** cancels a pending approval (with an
  optional reason); canceled approvals cannot be approved/committed and are
  hidden from the dashboard.
- `send_message` / CLI `send` tell you the message id, current delivery status
  and the `read_message`/`ack_message` commands to query/handle it.

### Fixed

- `status` and `next` include the question's repo, so same-numbered questions in
  different repos are distinguishable.

## [1.2.0] - 2026-11-26

### Added

- **Partial commit requests.** `commit_request(files=[...])` builds the review
  snapshot in a temporary index containing only the selected paths. The real
  index is never staged by the request or the commit, so PLAN and TODO can
  commit their own files from a shared worktree without `git stash`.
- **Approval-aware pre-commit.** The MCP commit sets `WF_APPROVAL_ID`; the hook
  verifies the committed files exactly match the approved set and skips the
  committer's ACL. A narrow `WF_ALLOW_PATHS` + `WF_ALLOW_REASON` escape hatch
  (and `mpt-workflow commit --allow-path ... --reason ...`) replaces the
  all-or-nothing `WF_ALLOW_COMMIT`.
- **Robust TODO file lists.** `parseTodo` merges every `**影响文件**` block and
  also accepts frontmatter `files: [...]` and
  `<!-- files: ["a.ts", ...] -->`; `scope_check` echoes the parsed list.
- **Focused `next`.** Repo-bound `plan`/`todo` sessions no longer get other
  repos' non-blocking actions in `next` (blocking items still surface).

### Fixed

- `questions(status="closed")` now returns closed questions; only the default
  view hides them.
- `ask` strips a leading `A)` / `B.` / `C、` from option text instead of
  rendering it twice.
- `milestone_accept` ticks `- [ ]` items in `## 验收标准`.
- Superseded approvals report their replacement instead of a generic stale
  error; accepting/committing one is refused.

## [1.1.1] - 2026-11-26

### Fixed

- **Approval commits exactly what was reviewed.** `commit_request` now records
  the exact index tree oid and per-file index hashes. `approve` ignores
  worktree-only edits made after the request, and `commit` records that staged
  snapshot **without re-running `git add`**; later worktree edits stay
  uncommitted. Stale errors list the modified/added/removed staged files instead
  of two opaque hashes. The dashboard reviews the staged diff and warns when
  the worktree has extra unstaged changes. Legacy approvals keep the old
  worktree/staged-hash behavior.
- **Commit scope follows the requester.** Approvals store `requested_by`; the
  commit scope check uses that role, so an approval requested by `main` is not
  re-judged under a `todo` committer's stricter file list.

## [1.1.0] - 2026-11-26

### Added

- **Per-session role leases.** Roles are stored under
  `.workflow/runtime/sessions/<hash>.json`, keyed by `WF_SESSION`, Claude Code's
  `CLAUDE_CODE_SESSION_ID`, or a generated MCP connection key. `bootstrap` and
  `mpt-workflow role --session ID` write the session lease; there is no
  machine-wide `role.json` anymore. `doctor` warns if a legacy file remains.
- **`program.yaml` hot reload.** Every MCP tool call, `status` and dashboard
  request checks mtime/size/inode and reloads the config, so another agent's
  edit is visible without restarting. A parse error keeps the last good config
  and blocks state-changing tools.
- **`status` identity fields.** The status output/JSON now separates
  `session` (current session role/repo/id) from `activeRepo` (global serial
  lock) and reports the loaded config `path`, `version`, `loaded_at`, `mtime`
  and parse error.
- **Explicit phase switches.** `phase_activate(phase=...)` no longer silently
  changes the previously active phase. Without `accept_previous=true` the call
  is refused; with it, the old phase moves to `accepted` and the output lists
  every transition. Transitions are recorded in the `phase_activate` event.

### Fixed

- A broken `program.yaml` now fails closed: the PreToolUse/pre-commit hooks
  refuse instead of silently bypassing the ACL, and MCP tools other than
  `status`/`doctor` return an explicit config error.
- A legacy global `runtime/role.json` is read as a migration fallback with a
  warning; new leases are per-session.

## [1.0.0] - 2026-11-26

### Changed

- **1.0 compatibility contract is in effect.** The 25 MCP tool names, roles and
  input fields, the `program.yaml` schema (`schema_version: 1`), the Markdown
  document contracts, CLI commands/exit codes and hook integration points are
  frozen; changes within 1.x are additive, and removals require a major release
  plus the deprecation ledger. See
  [docs/design-1.0-contract.md](docs/design-1.0-contract.md).
- No code changes since 0.10.3. 0.x workspaces keep working; run
  `mpt-workflow migrate` to make `schema_version` explicit. The upgrade guide is
  [docs/upgrade-1.0.md](docs/upgrade-1.0.md).
- Documentation is updated for the stable line: status, contract checklist,
  upgrade guide, deprecation ledger and architecture reference.

## [0.10.3] - 2026-11-26

### Fixed

- **Evidence metadata injection.** `evidence_run` commands are collapsed to one
  line before being written, and metadata parsing is anchored to the generated
  `- exit:`/`- head:`/`- tree:`/`- dirty:` lines. A command containing newlines
  can no longer forge a passing exit code.
- **Approval lifecycle.** A new `commit_request` supersedes older pending
  approvals for the same repo; the dashboard hides stale approvals behind
  “显示已失效” and counts only actionable ones; runtime state
  (`.workflow/runtime/**`) is excluded from the approval hash even when it is
  not gitignored. Approved-but-stale requests no longer keep resurfacing as
  pending work.
- **Closing an unanswered question** now clears the blocking message on both
  sides, so the addressee is not gated by a question that no longer exists.
- **Lock release** checks the owner token before deleting, so an old holder
  cannot remove a lock another process reclaimed.
- **`saveConfig`** trusts the on-disk `schema_version` and refuses to downgrade a
  newer file even when the caller holds a stale in-memory config; `migrate
  --apply` re-reads under the config lock.
- **`migrate`** handles `schema_version: null` and rejects a non-mapping YAML
  root with a clear error.
- **`next` question labels** such as `TODO@repo` / `plan@repo` map to the role
  instead of silently becoming `main`.
- **Relay prompts** mark message content as data, quote/indent every line, cap
  per-message/total size, and the relay API no longer promotes or expires
  another actor's messages on a polled GET. Dashboard relay errors are visible
  and its buttons keep focus across auto-refresh.

### Changed

- Unknown keys inside `phases[]` are preserved on config mutation.
- `root` is enforced as a reserved repo id: it cannot be configured, activated
  or marked active, and `doctor` reports it.
- 1.0 contract docs list `migrate`, `help`, `hook pre-commit` and
  `WF_ALLOW_COMMIT`; the deprecation ledger is in `docs/deprecation.md`.

## [0.10.2] - 2026-11-26

### Added

- Dashboard **relay station**: pending messages for `plan@repo`, `todo@repo`
  and `main` grouped by recipient, with a ready-to-paste prompt containing the
  bootstrap call, message IDs, ack requirement and question close rule.
  Interactive sessions still need the paste; the card removes the manual
  prompt-writing.

## [0.10.1] - 2026-11-26

### Fixed

- Config mutations refuse a `program.yaml` written by a newer schema instead of
  partially rewriting it; the explicit `schema_version` guard matches `doctor`
  and `migrate`.

### Changed

- Question lifecycle is visible to agents: `bootstrap`, `status`, `questions`
  and the SessionStart hook print the `open → answered → closed` legend; `next`
  tells the addressee to answer and the asker to apply the decision and
  `close`; `ask` reminds the asker to close; the generated question board
  documents the statuses.

## [0.10.0] - 2026-11-26

### Added

- 1.0 compatibility design (`docs/design-1.0-contract.md`) and the first
  contract snapshot test (`tests/contract.test.ts`) covering MCP tool
  names/roles/inputs, `program.yaml` defaults and CLI commands.
- `schema_version: 1` in `program.yaml` (written on the next mutation; missing
  means 1). `mpt-workflow migrate` previews and `--apply`s the 0.x → 1.0
  configuration migration (idempotent, comment-preserving); `doctor` warns when
  the file was written by a newer schema.
- `schemas/mcp-tools.json`, generated from the zod tool inputs by
  `npm run schemas`; CI and the release gate run `schemas:check`.
- `tests/compat.test.ts`: a 0.x-format workspace runs the full
  plan → todo → evidence → accept → commit lifecycle, and every documented
  status label still parses. Upgrade guide: `docs/upgrade-1.0.md`.

## [0.9.0] - 2026-11-26

### Fixed

- **Evidence integrity.** Evidence output is wrapped in a fence longer than any
  fence it contains, and only metadata outside code fences is parsed. A test
  that prints `### E2`, `exit: 0` or `## 验收记录` can no longer forge an entry
  or truncate the evidence section; `section`/`appendToSection` now ignore
  headings inside fences.
- **Lock reclaim.** A stale advisory lock is reclaimed with an atomic rename, so
  two waiters can no longer delete each other's fresh lock.
- **Config comments.** `init` and every config mutation update only the keys
  that changed, preserving hand-written comments and unknown keys; the
  machine-specific `root:` field is no longer written to `program.yaml`.
- **Diff review.** Dashboard diffs include untracked/new files, and the API
  marks a truncated preview instead of silently cutting it.
- **Umbrella hint.** `status`/`next` suggest committing allowlisted umbrella
  docs when the root has pending changes.

## [0.8.0] - 2026-11-25

### Added

- **Umbrella (`root`) commit approvals.** The workspace root can be committed
  through the normal one-shot approval flow using the sentinel repo id `root`
  (`commit_request(repo="root")` → user approve → `commit(repo="root")`, or omit
  `repo` when the MCP process runs at the root). Only `main`/`user` may do it;
  `plan`/`todo` are refused. Root commits are restricted to `CLAUDE.md`,
  `docs/**`, `milestone/**`, `.workflow/program.yaml` and `.workflow/.gitignore`;
  component contents, nested repositories/gitlinks, runtime state, `.mcp.json`,
  `.claude/**` and `.git/**` are rejected before staging. Approvals bind both
  the working-tree and staged hashes, and a changed tree makes them stale. The
  dashboard labels root approvals and shows root diffs; Bash `git commit` stays
  blocked for agents and nothing is ever pushed.

## [0.7.1] - 2026-11-25

### Fixed

- CLI boolean flags are parsed strictly: `--apply false` / `--apply=false` no
  longer delete, and a non-boolean value exits non-zero. `--key=value` is
  supported.
- `gc --apply` reports deletion failures and exits non-zero instead of claiming
  success.
- `next` surfaces blocking questions addressed to PLAN.
- `active_repo` is enforced for claim/complete/evidence/accept/reject.
- Agent-supplied message idempotency keys are namespaced by sender, so they
  cannot suppress workflow notifications.
- `init --no-adopt` excludes generated `.mcp.json` / `.claude` files in repos.
- SessionStart now names the real tool `ask` instead of `question_ask`.

## [0.7.0] - 2026-11-25

### Fixed

- **Release pipeline.** `npm publish` is idempotent (a re-run skips an existing
  version and still creates the GitHub release); prerelease tags use the `next`
  dist-tag; the release gate now runs test typecheck, lint, coverage, version
  sync and `npm pack --dry-run`; checkout no longer persists credentials and
  publish uses `--ignore-scripts` so the npm token is not exposed to lifecycle
  scripts.
- **Packaging/docs.** The lockfile uses the canonical npm registry, the npm
  README is English and its cross-document links are absolute, and the
  CONTRIBUTING/platform/support-scope docs match the actual Node/CI/platform
  matrix. Tests are typechecked in CI.
- **Dashboard refresh.** Auto-refresh no longer steals focus; it aborts the
  render if typing starts while requests are in flight, queues reloads instead
  of dropping them, isolates doctor/events failures, and keeps the open
  milestone/filters usable.
- **Dashboard feedback.** Write failures appear in a fixed toast (not a hidden
  form or an off-screen banner); stale approvals are flagged and cannot be
  approved; blocking messages are always merged into the list even past the
  100-message cap; repos can be activated from their card.
- **Dashboard access.** `localStorage` failures no longer blank the page;
  question/message controls have labels and expanded states; low-contrast
  muted/serious tokens were darkened; copied session commands are shell-quoted.
- **Acceptance gate.** `milestone_accept` now requires the latest evidence entry
  to pass; an older success can no longer hide a newer failing command.
- **Commit scope and approvals.** The commit uses the accepted milestone's TODO
  (not the next implementation milestone), `commit_request` stages the tree and
  records a staged hash, `approve` refuses a stale worktree, and `commit`
  re-checks the staged content. The dashboard marks stale approvals and disables
  the approve button.
- **Concurrency.** Question-board writes, TODO transitions and evidence writes
  take directory locks; config mutations reload the file before saving.
- **Parsing.** Bare `受验 SHA` values, `**改什么**` file lists and `**/` / `?`
  globs are parsed correctly; the claim notification no longer collides after a
  rework loop; status lines with annotations are replaced cleanly.
- `next` now offers the pending commit after acceptance instead of skipping to
  the next milestone.
- **Permission boundary.** MCP seeds the session role from `WF_ROLE`/`WF_REPO`
  and refuses state changes until `bootstrap`; `plan`/`todo` are repo-bound in
  MCP and in the hooks; hooks fail closed on invalid roles, malformed config and
  malformed hook input.
- Agent Bash `git commit` / `git push` (including `-C`, `-c`, `--git-dir`) and
  `mpt-workflow approve|commit` are refused. `.claude/**`, `.mcp.json`,
  `.workflow/runtime/**`, `.git/**` and the question board are denied to agent
  roles, so the enforcement plane cannot be edited through the guarded path.
- Approval and message ids are validated before touching the filesystem; the
  dashboard compares the exact `host:port` Origin and resolves symlinks before
  repo/public-directory containment checks.
- `init` repairs stale MCP/hook CLI paths instead of leaving `doctor`'s
  `stale-cli` warning unfixable.

### Changed

- Tooling: Biome 2 now formats and lints `src/`, `tests/`, `scripts/` and the
  JSON configs (`npm run lint` in CI). TypeScript is on 7.x; GitHub Actions
  checkout/setup-node are on v7, upload-artifact on v7 and action-gh-release on
  v3. `@types/node` stays on 22 and jsdom on 29 to match the advertised Node
  >=22 runtime (jsdom 30+ needs Node 22.22.2); c8 stays on 10 (c8 12 needs Node
  22.12).
- Documented the support scope: Chinese-first runtime, dashboard and MCP tool
  descriptions; Claude Code is the only supported client. Other MCP clients and
  a full locale layer are demand-driven.

### Added

- Runnable [examples](examples/) for a minimal repo, a multi-repo program with
  the serial `active_repo` lock, and a Rust crate with `cargo test` evidence.
- [docs/troubleshooting.md](docs/troubleshooting.md) covering ACL/hooks,
  blocking messages, commit refusals, evidence, dashboard access and `gc`.

## [0.6.0] - 2026-11-25

### Added

- `mpt-workflow gc`: dry-run by default; `--apply` removes processed messages
  and used approvals older than 30 days, stale presence records and stale lock
  directories. `--evidence-days N` optionally removes old full evidence logs.
- `doctor` reports the `runtime/` size and stale absolute CLI paths in
  `.mcp.json` / hooks (for example after an npx cache eviction or a moved
  checkout).

## [0.5.0] - 2026-11-25

### Added

- Dashboard: review the file list, stat and unified diff before approving a
  commit; message filters (未读 / blocking / 全部); copyable
  `WF_ROLE=… WF_REPO=… claude` session command for each next action; visible
  version and last-updated time; error banner with retry; onboarding empty
  states.
- Auto-refresh now pauses while you type or review a milestone, preserves
  question drafts and the open milestone detail, and skips hidden tabs.
- `mpt-workflow demo` creates a disposable workspace under `$TMPDIR`;
  `mpt-workflow --version` prints the package version.
- `init` writes `npx`-stable MCP/hook commands when it runs from the npx cache,
  instead of baking an evictable cache path into `.mcp.json` or git hooks.

## [0.4.0] - 2026-11-25

### Changed

- **Package identity.** The npm package is now `mpt-workflow`; the previous
  name `workflow-mcp` is taken by an unrelated package. Binaries are
  `mpt-workflow` and `mpt` (the generic `wf` alias was dropped). The package is
  no longer `private` and ships a `files` allowlist plus `prepublishOnly`.
- `committed` is now derived from git instead of being an unmaintained status:
  an accepted milestone whose TODO record is clean counts as committed.

### Fixed

- **Data safety.** Mutating reads now use `readTextRequired`; a permission or
  I/O error throws instead of silently returning an empty string that would
  overwrite the user's TODO or questions file.
- **Commit scope.** `commit_request` and `commit` now refuse changes outside the
  current TODO's declared file list, not just ACL violations.
- **Evidence placement.** New evidence is inserted into `## 证据记录` rather
  than appended to EOF, so evidence recorded after an acceptance (a rework loop)
  is still parsed.
- **Dashboard.** Loopback `Host` and same-origin checks close cross-site writes;
  path containment uses `within()`; `/api/files` is limited to workflow
  documents.
- **Evidence timeout.** Commands run in their own process group, so a timeout
  kills the whole tree instead of leaving orphaned test processes.
- **Locks.** `withLock` retries briefly instead of failing immediately when
  another session holds the lock.
- **Pre-commit hook.** Workflow-managed files (`TODO-*.md`,
  `docs/agent-questions.md`, `.mcp.json`, `.claude/**`) are exempt from the
  backstop, so a todo session can commit the milestone it just completed while
  out-of-scope source files are still rejected.
- **Dev-mode init.** `init` warns (and skips hook installation) when
  `dist/cli.js` does not exist, instead of writing hooks that point at a
  missing file.

### Added

- Coverage gate (`npm run test:coverage`, 70% lines/functions/statements, 60%
  branches) and a CI artifact.
- CodeQL analysis and a tag-driven release workflow with npm provenance.
- [docs/platform-support.md](docs/platform-support.md) (macOS / Linux / WSL2)
  and [docs/releasing.md](docs/releasing.md).

## [0.3.0] - 2026-11-25

### Added

- Protocol-level test that spawns the real MCP server over stdio, lists tools,
  calls `status` and checks role gating on the wire.

### Changed

- Require Node.js 22+ (Node 20 reached end-of-life in April 2026). CI now runs
  Node 22 and 24.
- Upgrade `zod` to v4. The MCP SDK supports both v3 and v4; the full suite,
  including the stdio protocol test, passes on v4.

## [0.2.0] - 2026-11-25

### Added

- **Agent messaging.** Persistent, addressed messages between `main`,
  `plan@repo`, `todo@repo`, `user` and `system`, stored as one JSON file per
  message plus an append-only audit log under `.workflow/runtime/messages/`.
- Message lifecycle `queued → unread → read → acked`, with `expired` and
  `escalated` outcomes. Offline recipients see `queued` until their next
  `bootstrap`/`inbox`.
- **Automatic notifications** for `ask`/`answer`/`close`,
  `milestone_claim/complete/accept/reject`, `commit_request`, `commit` and
  `phase_activate`.
- **Blocking messages** gate `milestone_claim/complete/accept/reject` until
  acknowledged; answering a question acks the blocker for its addressee.
  Stale blockers expire after 45 minutes and escalate to `user` and `main`.
- New MCP tools: `send_message`, `inbox`, `read_message`, `ack_message`,
  `wait_message`, `broadcast`, `presence`, `escalate`.
- New CLI commands: `inbox`, `read`, `ack`, `send`, `wait`, `watch`, `escalate`,
  `presence`.
- SessionStart hook now injects unread and blocking messages.
- Dashboard: unread-messages tile and a message panel with read/ack; question
  answering now notifies the asker.
- `docs/architecture.md` and `docs/requirements-messaging.md`.

### Changed

- `status` and `next` surface unread/blocking messages and prioritise blockers.
- `bootstrap` registers presence and returns an unread summary.
- The dashboard web test now starts its own server on an ephemeral port, so it
  runs in CI without a pre-started process.

### Fixed

- Empty repositories are reported as "no milestones" instead of "all done".
- Scope checks ignore workflow-managed files (`TODO-*.md`,
  `docs/agent-questions.md`, `.mcp.json`, `.claude/**`).

## [0.1.0] - 2026-11-24

### Added

- Initial release: MCP server, CLI and local dashboard for a multi-agent,
  multi-repo PLAN → TODO → accept → commit workflow.
- Markdown-derived state for `PLAN.md`, `TODO-Mn.md` and
  `docs/agent-questions.md`; `init --adopt` for existing workspaces.
- Role model (`main`, `plan`, `todo`, `user`) with path ACLs enforced by
  `PreToolUse` hooks and a git `pre-commit` scope check.
- 17 MCP tools covering status, questions, milestone transitions, server-side
  evidence (`evidence_run`), scope checks and commit approvals.
- One-shot commit approvals bound to the working-tree hash; agents cannot push.
- Dashboard with milestone tracks, question inbox, approvals, doctor and
  timeline.
- 16 tests.

[Unreleased]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.20.2...HEAD
[1.20.2]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.20.1...v1.20.2
[1.20.1]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.20.0...v1.20.1
[1.20.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.19.0...v1.20.0
[1.19.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.18.0...v1.19.0
[1.18.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.17.1...v1.18.0
[1.17.1]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.17.0...v1.17.1
[1.17.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.16.0...v1.17.0
[1.16.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.15.1...v1.16.0
[1.15.1]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.15.0...v1.15.1
[1.15.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.14.0...v1.15.0
[1.14.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.12.8...v1.14.0
[1.12.8]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.12.7...v1.12.8
[1.12.7]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.12.6...v1.12.7
[1.12.6]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.12.5...v1.12.6
[1.12.5]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.12.4...v1.12.5
[1.12.4]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.12.3...v1.12.4
[1.12.3]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.12.2...v1.12.3
[1.12.2]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.12.1...v1.12.2
[1.12.1]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.12.0...v1.12.1
[1.12.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.11.1...v1.12.0
[1.11.1]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.11.0...v1.11.1
[1.11.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.10.2...v1.11.0
[1.10.2]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.10.1...v1.10.2
[1.10.1]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.10.0...v1.10.1
[1.10.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.9.0...v1.10.0
[1.9.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.8.1...v1.9.0
[1.8.1]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.8.0...v1.8.1
[1.8.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.7.0...v1.8.0
[1.7.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.6.1...v1.7.0
[1.6.1]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.6.0...v1.6.1
[1.6.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.5.1...v1.6.0
[1.5.1]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.5.0...v1.5.1
[1.5.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.4.2...v1.5.0
[1.4.2]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.4.1...v1.4.2
[1.4.1]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.3.1...v1.4.0
[1.3.1]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.1.1...v1.2.0
[1.1.1]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v0.10.3...v1.0.0
[0.10.3]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v0.10.2...v0.10.3
[0.10.2]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v0.10.1...v0.10.2
[0.10.1]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v0.10.0...v0.10.1
[0.10.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v0.7.1...v0.8.0
[0.7.1]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/Ye-Yu-Mo/mpt-workflow/releases/tag/v0.1.0
