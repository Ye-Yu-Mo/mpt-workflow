# Architecture

> Status: current as of v1.20.2.

`mpt-workflow` is a state layer over documents that already exist in a repo. It
does not own the plan; it reads the plan, derives state, enforces role-scoped
writes, records evidence, mediates approvals, and carries messages between
sessions.

## 1. Layers

```
┌──────────────────────────────────────────────────────────────────┐
│ 4. Presentation     CLI · MCP server (stdio) · local dashboard   │
├──────────────────────────────────────────────────────────────────┤
│ 3. Coordination     messages · presence · blocking · approvals   │
├──────────────────────────────────────────────────────────────────┤
│ 2. Derivation       parsers · state machines · scope checks      │
├──────────────────────────────────────────────────────────────────┤
│ 1. Source of truth  Markdown + program.yaml (+ git)              │
└──────────────────────────────────────────────────────────────────┘

Enforcement is orthogonal to these layers:
  Claude Code PreToolUse hook ─┐
  git pre-commit hook ─────────┴─→ the same ACL engine as layer 2
```

The single most important invariant: **there is no status database.** Every
`status` call re-reads Markdown and git. If the process dies, nothing is lost.
The only durable non-Markdown state is the append-only message/event store and
one-shot approvals, both under `.workflow/runtime/` (gitignored).

## 2. Source of truth

| File | Owns |
|---|---|
| `PLAN.md` | milestone overview: `\| M1 \| name \| ... \|` rows or `### M1 — name` headings |
| `TODO-Mn.md` | milestone status, declared files, acceptance criteria, evidence, review record |
| `docs/agent-questions.md` | questions with `## Q-001 [open] to: main` headings |
| `.workflow/program.yaml` | repos, phases, contract pins |
| git | branch, HEAD, working-tree hash, diffs |

Status is read from, in order: YAML front matter `status:`, a `状态：` marker
(including emphasised forms like `**已验收（...）**`), or absence → `planned`.
The parser is intentionally tolerant so repos can be adopted without rewriting
their history.

### Why Markdown instead of a database

The primary consumer of the plan is a human reviewing a diff. A database would
make state invisible to `git diff`, and every state change would become an
opaque binary. Markdown costs some parsing robustness and buys reviewability,
portability, and zero migration.

The trade-off is handled by never trusting a hand-written status field for
decisions that matter: `accept` re-reads git, verifies the evidence tree, and
appends a review record.

## 3. State machines

**Milestone** (`TODO-Mn.md`):

```
planned ──(write TODO)──▶ todo_ready ──claim──▶ implementing
   ▲                          ▲                     │
   │                          │                  complete
   │                          │                     ▼
   └──── rejected ◀──reject── review ◀─────────────┘
                                │
                              accept
                                ▼
                            accepted ──commit──▶ committed
```

`committed` is **derived, never written**: an accepted milestone counts as
committed once its `TODO-Mn.md` record is clean in git (the acceptance itself
has landed in history). Nothing rewrites the TODO after the commit, so the
approval stays bound to exactly the tree the user reviewed.

Transitions are implemented in `Workflow` (`src/core/workflow.ts`) and exposed by
both MCP tools and the CLI, so there is one implementation.

A repo may have several in-flight milestones, and PLAN order is a priority hint,
not a numeric sequence. `currentMilestone` is the highest-priority unfinished
milestone (`implementing` > `review` > `rejected` > `todo_ready` > planned with
a TODO > planned backlog), tie-broken by PLAN order and then the milestone
number. `next` surfaces **every** active milestone, so a TODO-less planned row
or an accepted-but-uncommitted milestone cannot hide implementation work. The
pre-commit scope check uses the lane's milestone when bound; otherwise it
chooses the active milestone whose `影响文件` list covers the staged files, so a
milestone without a TODO no longer silently disables the check.

**Question**: `open → answered → closed`, or `canceled`; `applied` remains as a
legacy derived state for hand-written files. The asker owns the final step:
apply the answer to `PLAN.md`/`TODO-Mn.md`/`decisions`, then `close`; an
answered-but-unclosed question stays visible in `next`.

**Message**: `queued → unread → read → acked`, plus `expired` / `failed` / `canceled`.
Delivery is at-least-once: the message is written before any wake-up attempt.

**Program phase**: `planned → active → accepted → done`. Phases are still
sequential, but repositories are not serialized: several repos may implement in
parallel. Activating a phase never changes other phases by default: if another
phase is `active`, the call is refused unless `accept_previous=true`, in which
case the old phase moves to `accepted` and the output lists every transition.

## 3.5 Orca control plane and worktree lanes

When sessions run under Orca, Orca owns identity, mailboxes, wake-ups,
supervised workers and worktrees; mpt remains the state plane. This is additive:
outside Orca the queue + dashboard relay behave exactly as before.

- **Identity.** `bootstrap` detects `ORCA_TERMINAL_HANDLE` / pane / workspace,
  resolves a mailbox (`term_…`, `orca_session_id:…`, or `dispatch:…`) and writes
  it to the per-session lease. One live binding per actor; a second session
  needs `takeover=true` or a stale old binding. `agent_spawn` issues a
  reservation that the child must present, so a tab cannot self-declare `main`.
- **Mail.** `send_message` persists first, renders the same `relayPrompt` used by
  the dashboard, and calls `orca orchestration send --body-file`. Delivery
  results are stored on the message; failure falls back to the queue.
  `ack_message` calls `orca orchestration reply` for question deliveries. Do not
  long-poll `wait_message` in Orca mode: Orca wakes idle sessions.
- **Heterogeneous agents.** Orca can launch different agent types (Claude Code,
  Codex, dsh, ...). Roles are agent-agnostic: a role's agent id comes from
  `agent_spawn(agent=...)` > `orca.spawn.agents[role]` > `orca.spawn.agent` >
  `claude`. Claude Code gets `.mcp.json` + `PreToolUse` hooks; Codex and dsh get
  a managed `AGENTS.md` block (written by `init`/lane preparation) and copy-paste
  MCP snippets from `mpt-workflow agent-setup` (user-level configs are not
  edited). Inside Orca, `ORCA_TERMINAL_HANDLE`/pane env is a stable session key
  so `bootstrap` and the git pre-commit hook resolve the same role lease without
  Claude Code's session id. Without Claude Code hooks, enforcement is the MCP
  ACL + git pre-commit scope/ACL + approval snapshots (cooperative), not
  tool-call interception.
- **Timeboxes (1.20).** A superior assigns a subordinate a task window
  (`user -> main -> plan/ops -> todo/test`) with checkpoints; `timebox_*` MCP
  tools and the dashboard panel share the same workflow methods. Records live
  in `.workflow/runtime/timeboxes/<id>.json`; state is derived from the clock.
  `timebox-tick` (or the dashboard's built-in 2s tick) sends checkpoint,
  near-deadline and overdue reminders/escalations through normal inbox
  messages + Orca delivery, idempotently. Owners check in and request
  extensions from the assigner; assigner/superior/user approves or extends
  directly. See [timebox.md](timebox.md).
- **Parallel ops.** `agent_spawn(role="ops", milestone="Mn")` gives an ops
  worker the run-scoped identity `ops@repo/Mn` (different milestones can run in
  the same repo; canonical checkout, no worktree lane). `ops_request` declares
  resource keys (`target` plus optional `resources`); active overlapping ops
  are refused at approval unless main/user explicitly confirms with
  `confirm_parallel=true` + `parallel_reason`, and `ops_apply` re-checks
  conflicts before consuming the approval. Single-item approvals can execute
  concurrently once disjoint or confirmed. Commands run detached with live
  output; `ops_apply.wait_ms` returns `running` for long work and `ops_status`
  reports job state/log tail/evidence (1.18). See [D-0003](decisions/D-0003-parallel-ops.md).
- **Delegation.** `main` spawns `plan`/`ops`; `plan` spawns `todo`/`test`.
  `agent_stop` resolves the dispatch from the registry; a cross-Run refusal
  falls back to asking the parent. Long-lived plan/ops/todo use `--keep-open`;
  `test` workers are disposable per phase. `agent_status(reconcile=true)`
  writes failed/stopped worker state back into the lane, alerts the parent and
  releases the settled terminal.
- **TDD (1.14 default; non-ops milestones).** TDD is on by default for non-ops
  milestones. `orca.tdd: false` disables it, a TODO frontmatter `tdd: false`
  opts one milestone out, and ops repos are exempt. Plan spawns `test` (red),
  then `todo` (green), then `test` (verify), then accepts. The red
  `evidence_run` writes `docs/milestones/<M>/handoff.md` with the acceptance→test
  map, the red evidence id and the sha256 of every test file declared by the
  TODO. Plan reviews that handoff and then must pass
  `agent_spawn(todo, tdd_phase="green", red_reviewed=true)`; the core refuses a
  green spawn without it. The green and verify handoffs refuse a changed test
  unless plan/main pass `handoff_note`; an accepted change is appended to the
  handoff. `test` writes only tests plus that handoff; `plan`/`main` still own
  `milestone_accept`, and a forced accept in TDD mode requires a note. A
  rejected milestone returns to the same todo worker in the same lane and
  `tdd_phase` resets to `green`; a verify failure uses the same plan-led
  reject/rework path, never an automatic rerun-until-green. Flaky tests are
  reported to plan, who decides whether to quarantine them. With `orca.tdd:
  false` or a TODO `tdd: false`, no TDD phase is inferred and the
  red/green/verify gates stay dormant.
- **Lanes.** One worktree lane per `(repo, milestone)`. The lane has its own
  branch, TODO/evidence, staged approval snapshot and commit trailer
  (`Mpt-Lane`). `.mpt-root` / `.mpt-lane.json` attach the worktree to the
  umbrella and let `findRoot`, hooks, MCP and the CLI work outside it. `status`
  overlays lane state on canonical; `lane_merge`/`lane_release` finalize it.
  Approvals store the lane/worktree/branch and fail closed if the worktree or
  branch changed.

**Multi-machine.** `orca.hosts` maps a repo to a paired Orca environment and
each lane records its `environment`. Mail to a remote binding uses
`--on <environment>`; worktree/worker commands use the server selector, and
remote lane liveness is read with `worker-show --on`. The supported topology is
one control host plus a shared workspace at the same absolute path: canonical
state and `.workflow` stay on the control host, remote hosts run lane workers
only. Independent clones/federated workspaces are out of scope until a remote
state API exists.

Lane runtime state lives under `.workflow/runtime/orca/` and
`.workflow/runtime/lanes/`; it is not a second source of truth.

## 4. Roles and ACL
| Role | Address | Write scope |
|---|---|---|
| `main` | `main` | everything: full ACL like `user` (source, tests, docs, root config, enforcement files); ops mutations still go through ops approval |
| `plan` | `plan@repo` | the bound repo's `PLAN.md`, `TODO-*.md`, `docs/**` (including decisions/proposals/architecture/contracts), `MS-*/**`; no source, no other repos |
| `todo` | `todo@repo` | the bound repo except `PLAN.md`/`TODO-*.md`, evidence and high-level docs (`docs/decisions/**`, `docs/proposals/**`, `docs/architecture.md`, `docs/contracts/**`); no umbrella |
| `ops` | `ops@repo` or `ops@repo/Mn` | the bound ops repo including `PLAN.md`/`TODO-*.md`, docs and source; no umbrella; cannot accept its own milestones; milestone suffix identifies a parallel ops run |
| `test` | `test@repo` | tests/test data (`tests/**`, `*_test`, `*.test`, `spec/**`, fixtures); the handoff is written by the tool, not by direct edit; no source, no other docs, no PLAN/TODO status, no self-accept |
| `user` | `user` | everything |

`main` has full filesystem access (same as `user`) and full CLI/git/Orca
permissions; the legacy `main_markdown_allow` whitelist and write grants remain
accepted for compatibility but no longer gate `main`. Other agent roles keep
their scoped ACLs; `.claude/**`, `.mcp.json`, `.workflow/runtime/**`,
`.git/**`, `docs/agent-questions.md` and `docs/evidence/**` remain denied for
non-main roles. The only retained boundary for `main` is ops safety: remote
mutations still route through `ops_request`/`ops_apply` and the ops command
guard.

Paths inside **any** configured repo are normalised relative to that repo, so a
rule is repo-relative for all repos, not just the bound one. Deny rules win over
allow rules.

Agent roles are also denied `.claude/**`, `.mcp.json`, `.workflow/runtime/**`,
`.git/**` and the question board, so the enforcement plane is not writable
through the guarded path. The MCP process seeds its role/repo from
`WF_ROLE`/`WF_REPO` (or `bootstrap`), requires `plan`/`todo` to stay inside the
bound repo, and the hooks fail closed on an invalid role or malformed config.
Agent Bash `git commit`/`git push` and CLI `approve`/`commit` are refused for
non-main roles; those agents commit through the MCP tool after main/user
approval. `main` has full permissions and may run git commit/merge/push
(including force) and any CLI directly. The ops boundary still applies to
`main`.

On Orca, messages and questions follow the **strict** ladder:
`todo`/`test -> plan@same-repo`, `plan -> main` or `todo`/`test@same-repo`,
`ops -> main`, and cross-repo traffic via `main`. A `todo`/`test -> main`
message is allowed only as a blocking or incident escalation. Strict is the
default whenever Orca is enabled; `orca.hierarchy: legacy` is the explicit
opt-out. Direct Orca CLI mutations are refused for agents; only `worker_done`,
`orchestration reply/check` and read-only queries are allowed (or one exact
command covered by an `orca_request` exception approved by `main`/`user` for
30 minutes), so the ladder and approval queue cannot be bypassed from Bash.

The role is **self-declared**: the MCP process is per-session (stdio), so
`bootstrap(role, repo)` scopes that process. It prevents accidental
cross-role work; it is not authentication. Concurrent sessions should pass
`WF_ROLE`/`WF_REPO` so the hook process sees the same role. The umbrella root
(`root`) is a sentinel, not a configured repo: it has no planning milestone and
only `main`/`user` may commit it.

### Document hierarchy

Durable documents are few and typed. `plan`/`main` own the high-level set;
`todo` and `test` cannot write it (deny wins over their allow rules).

| Path | Owner | Purpose |
|---|---|---|
| `PLAN.md` / `TODO-Mn.md` | plan | milestones; status changes only through `milestone_*` |
| `docs/decisions/D-<n>-<slug>.md` | plan/main | durable decision with context, consequences and status |
| `docs/proposals/P-<n>-<slug>.md` | plan/main | proposal; only accepted ones become binding (via a decision/TODO) |
| `docs/milestones/<M>/handoff.md` | machine (red `test` evidence) | TDD handoff: acceptance→test map, red evidence id, test sha256, accepted changes |
| `docs/architecture.md`, `docs/contracts/**` | plan/main | high-level design and cross-repo contracts |
| `docs/agent-questions.md`, `docs/evidence/**` | machine | question lifecycle and `evidence_run` output |

`doc_layout: docs` (optional, per program or repo) moves PLAN/TODO under
`docs/` and stores questions one file at a time under `docs/questions/`; the
`docs/agent-questions.md` path then becomes a generated index. Formats and
ownership are unchanged. See [document-hierarchy.md](document-hierarchy.md).

Proposals reuse `ask`; there is no separate proposal tool. Pending and rejected
proposals stay runtime notes and do not bind the loop. Templates live in
[template/](template/) and are copied into a component repo as needed.

## 5. Enforcement

An MCP server cannot stop `Edit`/`Write`, so the ACL is enforced twice outside
it:

1. **`PreToolUse` hook** (`.claude/settings.json`): receives the tool call on
   stdin, maps `Edit`/`Write`/`NotebookEdit` to a path and checks the ACL;
   blocks `git push`; refuses every agent Bash `git commit` (commit approvals
   and hash checks live in the MCP `commit` tool/`Workflow`, not in the hook).
   The same pretool layer refuses remote mutation commands (ssh deploy scripts,
   systemctl/docker/crontab changes, rsync/scp) for non-user roles; these must go
   through `ops_request`/`ops_apply`. `evidence_run` applies the same check.
   Exit code 2 blocks the call and feeds the reason back to the model.
2. **git `pre-commit` hook**: checks staged files against the current
   milestone's declared file list (only for the `todo` role) and the ACL.
   This is the role-check backstop for Codex/dsh sessions that have no
   `PreToolUse` hook; see [heterogeneous-agents.md](heterogeneous-agents.md). When
   the MCP commit runs, it sets `WF_APPROVAL_ID` and a temporary index; the hook
   then validates that the committed files are exactly the approved set and
   skips the committer's ACL. `WF_ALLOW_PATHS` can exempt individual paths;
   `WF_ALLOW_COMMIT=1` remains the legacy full bypass. It is a backstop for
   shell writes the `PreToolUse` hook could not parse.

Both are guardrails. `--no-verify` and `WF_ALLOW_COMMIT=1` bypass them by
design: the human is the final authority, and the hooks must not be able to lock
the user out of their own repository.

Bash path checks are best-effort: only obvious `>`/`>>` redirects are inspected.
A command that writes via an interpreter is not detectable without sandboxing,
which is out of scope.

## 6. Evidence and approvals

`evidence_run` is the only trusted evidence path:

- runs `bash -lc <command>` in the repo (same privileges as the user),
- captures exit code, stdout/stderr, `HEAD`, and the tree oid of the working
  tree (via `git stash create`, which does not modify the worktree),
- writes the full log to `.workflow/runtime/evidence/<repo>/<M>/`,
- appends a truncated JSONL record to the tracked
  `<repo>/docs/evidence/<M>.jsonl`; legacy `## 证据记录` sections in TODOs are
  still parsed, but new evidence does not dirty the TODO.

`accept` refuses without a passing (`exit == 0`) evidence entry and warns when
the tree changed after the latest evidence. It records the acceptor and the
review note; a `todo`-role session cannot accept.

`commit_request` resolves the milestone being committed (the accepted,
not-yet-committed one by default), stages the worktree, and records the exact
index tree oid plus per-file index hashes. `approve` refuses only when the
**staged snapshot** changed; worktree edits after the request are allowed and
are not part of the commit. `commit` re-checks the index tree and commits it
**without re-running `git add`**, so the approval always refers to what the user
reviewed. Scope at commit is judged against the **requesting role** stored on the
approval, not whichever session executes the commit. The approval is
single-use and local-only; the commit tool does not push (main may push via Bash). Multiple pending approvals are
allowed. If HEAD advances before a commit, the snapshot is applied only when the
new commits touched files disjoint from the approval; overlapping files must be
re-requested. The dashboard can approve several snapshots in one action.

The umbrella root is committed through the same flow with the sentinel id
`root`. It is not a configured repo (no PLAN/TODO/milestone), and only
`main`/`user` may request or execute it. Its scope is an
allowlist — by default `CLAUDE.md`, `docs/**`, `milestone/**`,
`.workflow/program.yaml`, `.workflow/.gitignore`. `main`/`user` can extend or
replace it with `commit_whitelist` (stored as `root_commit_allow` in
`program.yaml`); the list is checked before staging and again before committing.
Nested repositories (gitlinks in `git diff --raw`), component contents, runtime
state, `.mcp.json`, `.claude/**` and `.git/**` stay refused even if a whitelist
entry would match them. The approval still binds the working-tree and staged
hashes.

## 7. Messages

Messages are **alert-only** and addressed to `role` or `role@repo`. They are for
urgent, blocking agent-to-agent signals; workflow state and approvals are read
from Markdown, `status`, `next`, `questions` and the dashboard. Storage is one
JSON file per message, which keeps inspection and recovery trivial at this
volume; a SQLite store would be a drop-in replacement behind the same interface
if the volume ever justifies it.

- **Send ACL** mirrors the role model. With Orca enabled the default is strict:
  `todo@repo/Mn → plan@repo`, `test@repo/Mn → plan@repo`, `plan → main`,
  `plan → todo/test@repo`, `main → ops`, `ops → main`; `main`, `user` and
  `system` may alert any agent. `todo`/`test → main` is allowed only as a
  blocking or incident escalation. `orca.hierarchy: legacy` restores the old
  direct-to-main rule. No role may send to `user`; user-addressed messages are
  rejected. Cross-repo traffic goes through `main`.
- **Direct Orca CLI** is limited for agents to `worker_done`,
  `orchestration reply/check` and read-only queries. `send` of any other type,
  `worker-start/stop/release`, `worktree` mutations and `repo add` are refused
  by the Bash hook and by `evidence_run`; the mpt tools are the only path.
  Explicit exceptions go through `orca_request` → `main`/`user` `orca_approve`,
  which grants the exact command for 30 minutes and logs first use.
- **One kind.** `send_message`/`broadcast` accept only `alert`. Workflow
  transitions do not emit messages.
- **Idempotency** is keyed by an explicit `idempotency_key`.
- **Blocking** alerts are checked before every milestone transition for the
  recipient. Blocking questions in `docs/agent-questions.md` gate the same
  transitions independently of messages.
- **Expiry** is lazy: evaluated on `status`/`inbox`/`next`/`bootstrap`/`wait`.
  Expired blockers produce an escalation alert to `main`; non-blocking alerts
  expire after 7 days.
- **Orca delivery is liveness-aware.** The mailbox is resolved before each send:
  a live supervised dispatch wins; a dead/absent dispatch falls back to the
  binding's terminal or chat mailbox, and a failed dispatch send retries the
  terminal once. The delivery record keeps `fallback_from`, `held` and
  `receipt` (stored/held). Non-blocking alerts use Orca `status` (stored, no
  reply); blocking alerts use `question`; only question/handoff deliveries are
  auto-replied on ack. `deliverPending` re-resolves the mailbox on each retry.
- **Wake-up** is best-effort: a SessionStart hook injects unread/blocking
  summaries, and agents can long-poll with `wait_message`. Message delivery
  never depends on a wake-up succeeding.

## 8. Storage

```
<root>/.workflow/
├── program.yaml        tracked: program, repos, phases, contracts
├── .gitignore          runtime/
└── runtime/            gitignored
    ├── events.jsonl    tool-call audit
    ├── messages/       <msg-id>.json, audit.jsonl, presence/*.json
    ├── approvals/      <ap-id>.json (one-shot commit approvals)
    ├── ops-approvals/  <op-id>.json (one-shot deploy/restart/rollback approvals)
    ├── ops/            full ops command logs
    ├── evidence/       full command output
    ├── locks/          advisory directory locks
    └── sessions/       per-session role leases (`<hash>.json`, keyed by session id)
```

All writes are atomic (temp file + rename). Writes that must not interleave
(program config, approvals) take a directory lock with a stale timeout.

`program.yaml` is re-read when its mtime/size/inode changes: every MCP tool
call, `status` and the dashboard refresh check it, so one agent's config edit is
visible to the others without a restart. Each reload appends a
`config_reloaded` event. `status` exposes the loaded content hash, load time,
mtime and any parse error; a parse error keeps the last good config for
diagnostics, fails closed in the hooks, and blocks state-changing MCP tools
until fixed.

`gc` (dry-run by default) removes processed messages and used approvals older
than 30 days, stale presence records and stale lock directories. Evidence logs
are only removed with `--evidence-days`. `doctor` reports the `runtime/` size
and stale absolute CLI paths in `.mcp.json` / hooks.

`.mcp.json` and `.claude/settings.json` written by `init` are added to
`.git/info/exclude`: they contain machine-specific absolute paths and should not
appear in the user's diff.

## 9. Extension points

- **New MCP tool**: add a `ToolSpec` in `src/mcp/server.ts`; put mutations in
  `Workflow`; add a core test and an MCP-layer role test.
- **New document format**: extend `src/core/docs.ts` or
  `src/core/questions.ts`; keep backwards compatibility and add a parser test.
- **New notification**: emit next to the mutation with an idempotency key.
- **New storage backend**: implement the `MessageStore` surface; nothing else
  depends on the file layout.

## 10. Rejected alternatives

| Alternative | Why not |
|---|---|
| Three MCP servers, one per role, filtered by tool list | A project `.mcp.json` exposes all servers to every session; filtering by registration does not work. One server + per-process role does. |
| Enforce ACL only in MCP tools | Agents write with `Edit`/`Write`, bypassing MCP entirely. |
| Store status in SQLite/JSON as the record | Loses `git diff` reviewability, which is the point of keeping plans in Markdown. |
| Auto-commit after acceptance | Removes the human review step the workflow exists to protect. |
| Push notifications from the server | MCP is pull-based; the server cannot wake an idle session. Hooks + polling + the dashboard are the honest options. |
| MS (milestone snapshot) automation in v1 | Low frequency, and duplicating the prose skill would drift. Not implemented. |

## 11. Known limitations

- Role identity is self-declared; enforcement prevents mistakes, not adversaries.
- Bash writes are only partially checked; the pre-commit hook is the backstop.
- Repos advance in parallel; phase transitions remain explicit.
- Single machine, single user. No multi-tenant isolation, no remote state.
- Native Windows is not supported: `evidence_run` and the installed hooks use
  bash. See [platform-support.md](platform-support.md).
- MS generation, push automation and desktop notifications are out of scope.
