# mpt-workflow

**A local MCP server, CLI and dashboard that turn a multi-agent, multi-repo
PLAN → TODO → implement → accept → commit workflow into an enforceable state machine.**

[中文](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/README.zh-CN.md)

[![CI](https://github.com/Ye-Yu-Mo/mpt-workflow/actions/workflows/ci.yml/badge.svg)](https://github.com/Ye-Yu-Mo/mpt-workflow/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/mpt-workflow.svg)](https://www.npmjs.com/package/mpt-workflow)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)](package.json)

> Status: 1.x stable. See [ROADMAP.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/ROADMAP.md) for the current release and
> next steps.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/dashboard-dark.png">
  <img alt="mpt-workflow dashboard: relay split by recipient and repo, pending commit and ops approvals" src="assets/dashboard-light.png">
</picture>

---

## Try it in 60 seconds

```bash
npx mpt-workflow demo
# prints a disposable workspace; then run the printed command:
npx mpt-workflow web --root <printed path> --port 7788
```

The demo creates everything under `$TMPDIR`; nothing outside it is touched.
Larger, checked-in workspaces live in [examples/](https://github.com/Ye-Yu-Mo/mpt-workflow/tree/main/examples/).

## Why

Running several Claude Code sessions against several git repos looks fine until
it doesn't:

- **Nobody knows where the work stands.** A new session has to be told "you are
  the PLAN agent for `my-service`, M3 is accepted, M4 has no TODO yet".
- **Roles are advisory.** The PLAN agent is told not to edit source. Nothing
  stops it.
- **The human is the message bus.** You copy a question from the TODO session
  into the PLAN session, then copy the answer back.
- **"It passes" is unverifiable.** Evidence is typed into a document by the same
  agent that wrote the code.
- **Commits happen mid-thought.** You wanted to review the diff first.

This tool keeps the workflow in Markdown (so it stays reviewable), and adds a
state layer on top: derived status, role-scoped writes, server-executed
evidence, one-shot commit approvals, and persistent messaging between agents.

## How it works

```
                        ┌─────────────────────────────────────────┐
   PLAN.md / TODO-Mn.md │              mpt-workflow                │
   docs/agent-questions │  parse → derive state → gate → alert     │
   .workflow/program.yaml        │            │           │
                        └────────┼────────────┼───────────┼────────┘
                                 │            │           │
                          MCP tools     PreToolUse    pre-commit
                          (Claude)        hooks         hooks
                                 │            │           │
                            ┌────▼────────────▼───────────▼────┐
                            │  Claude Code sessions by role    │
                            │ main · plan@repo · todo@repo · ops@repo │
                            └───────────────┬──────────────────┘
                                            │
                                   ┌────────▼─────────┐
                                   │ localhost:7788   │
                                   │ dashboard (user) │
                                   └──────────────────┘
```

Three principles:

1. **Markdown is the source of truth.** `PLAN.md`, `TODO-Mn.md`,
   `docs/agent-questions.md`, `.workflow/program.yaml` are human-readable and
   git-reviewable. The tool derives state from them; it never invents a second
   database of record.
2. **The MCP server is not the enforcement boundary.** Agents edit files with
   `Edit`/`Write`, which never touches MCP. Real enforcement is a
   `PreToolUse` hook (blocks out-of-role writes and `git push`) plus a
   `pre-commit` hook (scope check).
3. **main approves routinely, user is the exception, the machine remembers.**
   Commits use a one-shot approval bound to an immutable staged snapshot;
   alerts and status survive restarts and new sessions.

## Requirements

- Node.js **22+** (Node 20 reached end-of-life in April 2026)
- git
- macOS, Linux, or WSL2. Native Windows is not supported yet — see
  [docs/platform-support.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/platform-support.md).
- [Claude Code](https://claude.com/claude-code) — full hook support (the
  enforcement host). Codex and dsh can also collaborate through the same MCP
  server with user-level MCP registration + project `AGENTS.md`; see
  [docs/heterogeneous-agents.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/heterogeneous-agents.md).

## Language and clients

This project is **Chinese-first**: CLI output, the dashboard, MCP tool
descriptions and server instructions are Chinese. The English README is for
discovery. We do not ship half-translations; a full locale layer is a
demand-driven, post-1.0 option.

**Claude Code has full hook support.** It provides the `PreToolUse` /
`SessionStart` hooks that enforce the role ACL and command gate. **Codex and dsh
are supported collaborators**: they connect to the same MCP server (registered
in the user-level agent config), read the project `AGENTS.md`, and inherit
per-role agent mapping (`orca.spawn.agents`); Codex can act as `main` while
Claude Code or dsh act as development agents. Without Claude Code's
`PreToolUse` hooks, enforcement falls back to the MCP tool ACL, the git
pre-commit scope check and approval snapshots. See
[docs/heterogeneous-agents.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/heterogeneous-agents.md)
and [docs/support-scope.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/support-scope.md).

## Install

```bash
npm install -g mpt-workflow
mpt-workflow --help

# or run it without a global install
npx mpt-workflow --help
```

The npm package name is **`mpt-workflow`**. `workflow-mcp` is already taken by
an unrelated package, so do not install or run that name.

Source install (for development):

```bash
git clone git@github.com:Ye-Yu-Mo/mpt-workflow.git
cd mpt-workflow
npm install
npm run build
node dist/cli.js --help
```

`npm link` puts the `mpt-workflow` and `mpt` binaries on your `PATH`.

## Quick start

```bash
# Try it in a throwaway workspace (nothing outside $TMPDIR is touched)
mpt-workflow demo

# Adopt an existing multi-repo workspace (idempotent; never overwrites files)
mpt-workflow init --root /path/to/workspace

# Add the enforcement hooks (recommended)
mpt-workflow init --root /path/to/workspace --install-hooks

# See where things stand
mpt-workflow status --root /path/to/workspace
mpt-workflow next

# Open the dashboard
mpt-workflow web --root /path/to/workspace --port 7788
```

Every command also works as `npx mpt-workflow <command>`.

## Examples

| Example | Shows |
|---|---|
| [examples/minimal](https://github.com/Ye-Yu-Mo/mpt-workflow/tree/main/examples/minimal/) | One repo, two milestones, a question board |
| [examples/multi-repo](https://github.com/Ye-Yu-Mo/mpt-workflow/tree/main/examples/multi-repo/) | Parallel repos and umbrella contract docs |
| [examples/rust](https://github.com/Ye-Yu-Mo/mpt-workflow/tree/main/examples/rust/) | `cargo test` evidence and the Cargo ACL entries |
| [examples/ops](https://github.com/Ye-Yu-Mo/mpt-workflow/tree/main/examples/ops/) | Dedicated ops repo: packaging, deploy, smoke, rollback and run summaries |

They are parsed by `tests/examples.test.ts`, so the checked-in Markdown cannot
silently rot.

Want to see it work first? `mpt-workflow demo` builds a throwaway workspace,
adopts it and prints its status. Nothing outside `$TMPDIR` is touched. From a
source checkout, `./scripts/demo.sh` does the same.

`init` writes:

| Path | Purpose |
|---|---|
| `.workflow/program.yaml` | program, repos, phases, contracts — **tracked in git** |
| `.workflow/.gitignore` | keeps `runtime/` out of git |
| `<root>/.mcp.json`, `<repo>/.mcp.json` | registers the MCP server (excluded via `.git/info/exclude`) |
| `<root>/AGENTS.md`, `<repo>/AGENTS.md` | workflow rules for Codex/dsh (managed block; excluded via `.git/info/exclude` by default) |
| `.workflow/runtime/agent-setup/` | Codex/dsh MCP registration snippets (gitignored; regenerate with `agent-setup`) |
| `<repo>/docs/agent-questions.md` | created only if missing |
| `.claude/settings.json` | only with `--install-hooks` |
| `.git/hooks/pre-commit` | only with `--install-hooks` |

### Document layout

The default layout is **flat**: `PLAN.md` and `TODO-Mn.md` at the repo root,
questions in `docs/agent-questions.md`. Set `doc_layout: docs` in
`program.yaml` (program-wide, or on a single repo) to keep the same documents
under `docs/` and to store one question per file in `docs/questions/`; the
`docs/agent-questions.md` path then becomes a generated index. Formats, status
labels and role ACLs do not change.

```bash
mpt-workflow migrate --docs            # preview (no writes)
mpt-workflow migrate --docs --apply    # move files and set doc_layout
```

## Roles

| Role | Address | May write | Must not write |
|---|---|---|---|
| `main` | `main` | everything (same as `user`; ops boundary still applies) | — |
| `plan` | `plan@repo` | repo `PLAN.md`, `TODO-*.md`, `docs/**`, `MS-*/**` | source, manifests, other repos |
| `test` | `test@repo/Mn` | tests and test data (`tests/**`, `*_test`, `*.test`, `spec/**`) | production source, PLAN/TODO status, self-accept |
| `todo` | `todo@repo/Mn` | anything in the bound repo | `PLAN.md`, `TODO-*.md`, umbrella |
| `ops` | `ops@repo` | the bound ops repo, including PLAN/TODO/docs/source | umbrella, self-accept |
| `user` | `user` | everything (final authority) | — |

`main` can do anything `user` can (full file ACL, all CLI commands, direct
`git commit/merge/push` including `--force`, direct Orca operations, spawning
any role). The one retained boundary is ops safety: remote/deploy/restart/
rollback mutations still go through `ops_request` → approval → `ops_apply`,
and ops commands must follow the short-script / PID / log / config rules.
Other roles keep their scoped ladders: `plan` spawns `todo`/`test` in its own
repo; messages and questions follow the **strict** ladder (`todo`/`test` only
reach `plan@same-repo`, `plan` reaches `main` or `todo`/`test@same-repo`, `ops`
reaches `main`).
set `orca.hierarchy: legacy` to opt out. `main` makes the vast majority of
routine commit/ops approvals (including its own); `user` is the explicit
exception path. In 1.14 the `test` role and the
TDD flow (red → green → verify → commit) are the normal flow for non-ops
milestones and are **on by default**; the classic `todo` claim → implement →
complete → accept path is used when TDD is disabled. `orca.tdd: false` turns
TDD off for the program, a TODO frontmatter `tdd: false` opts one milestone
out, and ops repos are exempt. `plan` still signs off `milestone_accept`. Each
milestone can run in its own worktree lane.

## Orca orchestration and worktree lanes

1.14 promotes TDD to the default milestone flow for non-ops repos. TDD is on by
default: `orca.tdd: false` disables the program-wide TDD flow, a TODO frontmatter
`tdd: false` opts one milestone out, and ops repos are exempt.

When a session runs under [Orca](https://orca.stably.ai), mpt uses Orca as the
control plane and keeps Markdown as the state plane:

```text
main ──spawn──▶ plan ──spawn──▶ test (red) ──hand-off──▶ todo (green)
  │                 │                                      │
  │                 └──spawn──▶ test (verify) ◀────────────┘
  └──spawn──▶ ops (deploy/restart/rollback only)
```

- `bootstrap` detects the Orca mailbox (terminal/chat/dispatch) and binds the
  session; a spawn reservation prevents a tab from self-declaring `main`.
- `bootstrap` and `agent_spawn` name the Orca terminal tab
  `repo · role · progress` (for example `repo-a · todo · M14 实现中`) with
  `orca terminal rename`, so parallel tabs are identifiable without manual
  renaming. Set `orca.session_names: false` to keep hand-written titles.
- `send_message` persists first, then delivers the same relay prompt through
  Orca mail; `ack_message` replies to the Orca question. Do not use
  `wait_message` in Orca mode — Orca wakes idle sessions.
- `agent_spawn(role="todo"|"test", repo, milestone)` creates/reuses one git
  worktree lane per milestone. The lane carries its own branch, evidence,
  approval snapshot and commit; `status` overlays lane state on canonical.
  The worktree gets `.mpt-root` (the umbrella root) and `.mpt-lane.json`
  (root/repo/milestone/lane id/actor/worktree id/branch), so hooks, MCP and the
  CLI resolve the umbrella and lane from inside it. Both files are excluded
  from git. One open lane is allowed per `(repo, milestone)`; the status overlay
  prefers the lane's TODO until the lane is merged.
- TDD is the 1.14 default for non-ops milestones: test red → todo green → test
  verify → plan accept → todo commit → lane_merge → lane_release. `plan`
  reviews the red handoff and must pass
  `agent_spawn(todo, milestone=..., tdd_phase="green", red_reviewed=true)`;
  without `red_reviewed=true` the core refuses the green spawn. The todo worker
  is long-lived for its lane: after accept, plan messages it to run
  `commit_request` rather than spawning a commit-phase worker. Rejecting a
  milestone sends the same todo worker back to rework in the same lane, and its
  `tdd_phase` resets to `green`; a verify failure goes through the same
  plan-led reject/rework path. mpt never reruns verify until it turns green;
  flaky tests are reported, and plan decides whether to quarantine them. With
  `orca.tdd: false` or a TODO frontmatter `tdd: false`, `todo` keeps the classic
  claim → implement → complete → accept flow and `test` is only used when
  explicitly spawned; ops repos are exempt.
- `agent_stop` resolves the dispatch from the registry (never an arbitrary id);
  a cross-Run refusal falls back to asking the parent plan. `agent_status`
  lists bindings, lanes and Orca workers; `refresh=true` adds worker
  state/liveness/attention, and `reconcile=true` writes failed/stopped workers
  back into the lane, alerts the parent and releases the terminal. `lane_merge`
  (main/user) merges the lane branch into canonical after running the TODO's
  `回归命令`/`测试命令` (`git merge --no-commit` → regression → commit; no
  command requires main `force`); `lane_release` releases the worker and removes
  the worktree and branch.

Enable/disable in `.workflow/program.yaml`:

```yaml
orca:
  enabled: auto          # auto | true | false; auto detects Orca env vars
  cli: orca              # optional CLI override
  environment: local     # Orca environment selector
  hosts:                 # optional per-repo environment/host override
    repo-a: vps-1
  hierarchy: strict      # strict | legacy
  lanes: true            # per-milestone worktree lanes for todo/test
  lanes_for_ops: false   # never lane the ops repo unless explicitly enabled
  auto_add_repos: true   # run `orca repo add` for an unregistered canonical
  tdd: true              # 1.14 default; set false for the classic flow
  spawn:                 # defaults for agent_spawn
    agent: claude
    agents:              # per-role Orca agent id (call-level agent=... wins)
      main: codex        # main is launched manually; used as the setup hint
      todo: claude
      test: dsh
    worktree: lane       # current | lane
    keep_open: true      # default; test workers release, todo/plan/ops stay open
  mail:
    type: question
    priority_blocking: high
  timeout_ms: 20000      # default Orca CLI timeout
```

Set `MPT_NO_ORCA=1` to disable Orca detection entirely (tests and offline
sessions): mail stays in the mpt queue and `agent_spawn` refuses. The
project-level `orca.enabled: false` has the same effect; `enabled: true` skips
environment detection.

When Orca is enabled, the message hierarchy defaults to **strict** even if the
`orca:` block is absent; `hierarchy: legacy` is the explicit opt-out. Routine
commit/ops approvals are `main`'s job (including self-approval); `user` is the
exception path for production ops, protected paths and contract changes. Agents
cannot use direct Orca CLI mutations—only `worker_done`, `orchestration
reply/check` and read-only queries are allowed; everything else goes through the
mpt tools, or an explicit `orca_request` exception approved by `main`/`user`
(valid for 30 minutes for that exact command).

**Multi-machine.** `orca.hosts` maps a repo to a paired Orca environment; a lane
records its `environment`. Mail uses `--on <environment>`; worktree commands use
`--environment`. The supported model is **one control host plus a shared
workspace at the same absolute path**: canonical state, approvals and evidence
stay on the control host, remote hosts only run lane workers. Independent
clones/federated workspaces are not supported yet.

`scripts/orca-smoke.mjs` is a dependency-free disposable smoke for the Orca
repo/worktree/worker primitives. It dry-runs by default and only mutates Orca
state with `--live` (explicit approval; it starts one trivial worker):

```bash
node scripts/orca-smoke.mjs          # print the plan and commands, touch nothing
node scripts/orca-smoke.mjs --live   # disposable temp repo/worktree/worker
```

See [docs/orca-smoke.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/orca-smoke.md).

Outside Orca, nothing changes: the queue + dashboard relay remain the
fallback.

`main` may approve commit and ops requests (including its own), run
`git commit`, `git push` (including `--force`), `git merge` or `gh pr merge`,
run any CLI command, and use Orca directly. Other agent roles still never push
and keep their scoped ACLs.

The umbrella root is a **sentinel** (`root`), not a configured repo: no role can
plan or implement there, and only `main`/`user` may commit its docs (see
[Umbrella (`root`) commits](#umbrella-root-commits)).

Declare the role per session. The lease is stored **per session key** — Claude
Code's session id, `WF_SESSION`, or a generated MCP key — not in one global
file. Environment variables remain the simplest way to run sessions
concurrently; `bootstrap` writes the same per-session lease:

```bash
WF_ROLE=plan WF_REPO=my-service claude
WF_ROLE=todo WF_REPO=my-service claude
WF_ROLE=main claude
```

Or call `bootstrap(role="plan", repo="my-service")` as the first tool in the
session.

`status` reports **当前会话** (this session's role/repo), every repo's state, and
the loaded `program.yaml` version hash and timestamp. Repos advance in parallel;
there is no global active-repo lock. `status` defaults to active/unfinished
milestones; pass `full=true` (MCP) or `--full` (CLI) for the complete history.
`next` surfaces every active milestone and prefers `implementing`/`review` work
over a TODO-less planned backlog row. `program.yaml` is reloaded when its
mtime/size changes, so another agent's edit is visible without restarting the
server.

## The daily loop

```
plan   writes TODO-M3.md          (plain Write)
todo   milestone_claim(M3)
todo   ... code ...
todo   evidence_run("cargo test --workspace --locked")
todo   milestone_complete(M3)     → plan sees it in status/next
plan   milestone_accept(M3)       → main sees it in status/next
main   reviews the diff, clicks Approve or calls approve_commit (user: exception)
agent  commit_request → commit    (local commit; main may push/merge)
```

Every transition is idempotent and recorded. `next` tells each role what to do
based on derived state. Evidence is written to the tracked
`<repo>/docs/evidence/Mn.jsonl` (full logs stay gitignored under
`.workflow/runtime/evidence/`), so it no longer dirties the TODO.

## Commit safety

```
agent: commit_request(message="feat: ...")
   → builds a review snapshot in a temporary index, returns a one-shot approval id
main: approve in the dashboard, `mpt-workflow approve ...`, or MCP `approve_commit`
       (routine approvals are main's; `user` is the exception path)
       (or `mpt-workflow cancel ap-xxx --reason "..."` to retire it)
agent: commit(approval="ap-xxx")   (MCP tool)
   → applies the snapshot; if HEAD moved, only disjoint files may proceed
   → local git commit; main may do a normal push/merge, never --force
```

The approval is a **guardrail against mistakes**, not an authorization system:
the server runs as your OS user. It exists so a human sees the diff before it
lands. `commit_request` builds the review snapshot in a **temporary index** and
binds the approval to that exact tree oid (plus per-file hashes); the user's real
index is untouched. Pass `files: ["src/a.ts", ...]` to include only selected
paths, which lets PLAN and TODO commit their own files from a shared worktree.
The dashboard reviews the staged snapshot, and `commit` records it through the
temp index **without re-running `git add`**. The pre-commit hook validates that
the committed files are exactly the approved set and skips the committer's ACL;
scope is judged against `requested_by`, not whoever executes the commit. A
branch advance invalidates the approval only when it touches overlapping files;
disjoint changes are overlaid. Later worktree edits do not enter the commit.
Agent Bash `git commit` and `mpt-workflow approve|commit` are refused by the hook
for non-main roles; commits go through the MCP tool. `main` has full access and
may run `git commit`, `git push` (including `--force`), `git merge` or
`gh pr merge` directly. Other agents do not push.

### Umbrella (`root`) commits

The workspace root is usually its own git repository holding the umbrella
documents. It is addressed with the sentinel repo id **`root`**, which is never
listed in `program.yaml.repos` and has no PLAN/TODO/milestone state:

```bash
# from the root, with role main:
commit_request(repo="root", message="docs: update umbrella contracts")
# main/user approves in the dashboard, approve_commit, or mpt-workflow approve ap-...
commit(repo="root", approval="ap-...")
```

`repo` may be omitted when the MCP process runs at the umbrella root. Only
`main` and `user` may commit it — `plan`/`todo`/`ops` are refused, and `root` does not
change the repo binding of a session.

A root commit may contain **only** these paths:

| Allowed | Purpose |
|---|---|
| `CLAUDE.md` | umbrella agent instructions |
| `docs/**` | umbrella documentation |
| `milestone/**` | cross-repo milestones and contracts |
| `.workflow/program.yaml` | program config (tracked) |
| `.workflow/.gitignore` | keeps `runtime/` untracked |

This is the default list. `main`/`user` can view or edit it with
`commit_whitelist(action="add"|"remove"|"set", paths=[...])`, or by setting
`root_commit_allow` in `.workflow/program.yaml`. Protected paths (`.git/**`,
`.claude/**`, `.mcp.json`, `.workflow/runtime/**`) stay refused even if added.

Anything else is refused before staging: component-repo contents, nested
repositories/gitlinks, `.workflow/runtime/**`, `.mcp.json`, `.claude/**`, `.git/**`
and ad-hoc files. The approval is bound to the working tree and staged hashes
like any other commit; a later edit makes it stale. Root commits are local only;
`main`/`user` may push directly.

### Main writing files in a component repo

`main` has full ACL access to every repo and root path: it can write source,
tests, docs, Markdown, config and enforcement files directly. The older
`markdown_allow` whitelist/write-grant tools remain available for compatibility
but are no longer needed to unblock `main`.
localhost-only and same-user, so approvals are a workflow guardrail, not an
authorization boundary; use OS separation for a hard boundary.

### Ops actions (deploy/restart/rollback)

Irreversible commands use a separate one-shot approval:

```text
ops_request(repo="ops", target="staging", command="...", summary="restart the API with the new artifact",
            reason="...", artifact="my-app-1.2.3.tar.gz sha256:...", rollback="...")
# user: mpt-workflow ops-approve op-...  (or the dashboard)
ops_apply(approval="op-...", repo="ops")
```

`evidence_run` and agent Bash refuse remote mutation patterns (ssh deploy scripts, systemctl/docker/crontab changes, rsync/scp); use `ops_request` instead. The approval expires after 60 minutes, can be canceled, and `ops_apply` executes
the stored command exactly once with the stored target/artifact—there is no way
to swap the command after approval. Commands run in the background and stream
live output to `.workflow/runtime/ops/`; `ops_apply` waits up to `wait_ms`
(default 10s) and returns `running` for long work, then `ops_status` reports
state/exit/log tail. Exit code and output are appended to
`docs/evidence/OPS.jsonl` when the run finishes. Prefer short absolute-path
wrapper scripts (PID start/stop, logs appended with `>>`), not long inline
shell/heredoc or `pkill`; `ops_request` returns advisory hints. Stale commit
approvals are superseded on commit/reject and can be swept with
`mpt-workflow approvals --cleanup`. Agents cannot run `mpt-workflow ops-*` from Bash; the
main/user approves and the agent applies (main may self-approve). See
[docs/ops.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/ops.md).

**Parallel ops.** Ops no longer has to be serial: `agent_spawn(role="ops",
milestone="M4")` creates the run-scoped identity `ops@repo/M4`, so main can
spawn several ops workers with different milestones in the same ops repo (an
unmilestoned spawn keeps the legacy single `ops@repo` worker). `ops_request`
accepts `resources` (always includes `target`; add host/service/port keys as
needed). Overlapping active ops (approved-awaiting or in-flight) are refused at
approval unless main/user confirms with `ops_approve(confirm_parallel=true,
parallel_reason="...")` (CLI: `--confirm-parallel --parallel-reason`); the
confirmation is recorded on the approval. `ops_apply` re-checks conflicts before
running, and disjoint or confirmed approvals can execute in parallel.

Incidents are an explicit break-glass window: `incident_open` lets `main` run
ops directly, and `incident_close` is refused until
`docs/incidents/<id>.md` has a complete timeline, root cause, actions, evidence,
rollback and follow-up. See
[docs/incidents.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/incidents.md).

**Timeboxes.** A superior can assign a subordinate a task window with
checkpoints and deadline escalations: `user -> main -> plan/ops -> todo/test`.
`timebox_assign(to, title, window_min, checkpoints_min?, start_at?)` creates the
box and messages the owner; `timebox-tick` (or the dashboard's built-in 2s tick)
sends checkpoint, near-deadline and overdue reminders/escalations through the
normal inbox + Orca delivery. The owner reports with `timebox_checkin`; if the
work will run long, it calls `timebox_request_extension(minutes, reason)` and
its assigner (or a higher agent/user) approves with
`timebox_approve_extension` or uses `timebox_extend` directly. Web actions in
the dashboard's 时间盒 panel (cards + Gantt view) map one-to-one to these MCP
tools. See [docs/timebox.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/timebox.md).

## Claude Code skills

The repository ships a Claude Code plugin with role playbooks:
`mpt-main-intake`, `mpt-milestone-loop`, `mpt-ops-incident` and
`mpt-orca-orchestration`. The MCP server
stays the enforcement plane; skills teach the agent which tools to call. From a
checkout, load them with `claude --plugin-dir /path/to/mpt-workflow`; see
[docs/skills.md](docs/skills.md).

## Main intake rule

`main` is a coordinator, not the decision maker for large requests. For a new
program/repo, cross-repo contract, irreversible operation, or an architecture /
scope tradeoff, `main` must ask the user before writing PLAN/TODO or choosing an
approach: 3–7 concrete questions, options and tradeoffs, a recommendation, and
a blocking `ask(to="user")` or direct question. Silence is not permission.
Small, reversible, conventional changes may proceed with an explicit
assumption. `bootstrap(main)` and `session-start` inject this reminder; projects can set
`governance.require_intake: true` to require an answered user question before a
new PLAN milestone/TODO. See [docs/main-intake.md](docs/main-intake.md).

## Questions

Questions live in `docs/agent-questions.md`, but they have a status lifecycle.
New ids include the repo scope (`Q-repo-a-001`, `Q-root-001`) so two repos can
both use their own sequence; legacy `Q-001` ids still parse and resolve. The
asker owns the last step:

| Status | Meaning | Who acts |
|---|---|---|
| `open` | waiting for an answer | the addressee (`to`) |
| `answered` | answer written; apply it | the asker (`from`) |
| `closed` | the asker/user closed it | — |
| `applied` | legacy/hand-written: a resolution exists without an explicit status | — |
| `canceled` | withdrawn | — |

```
ask ──▶ open ──answer──▶ answered ──apply + close──▶ closed
```

After receiving an answer, the asker must **write the conclusion into
`PLAN.md` / `TODO-Mn.md` / `decisions` and then call `close(id,
resolution=...)`**. A question that is only answered stays in the unclosed
list forever. `next` surfaces both sides: `回答非阻塞问题` for the addressee and
`应用回答并 close` for the asker. `bootstrap` and the SessionStart hook always
print the status legend; the MCP `status`/`questions` tools print it when an
answered question is in the list. Blocking (`blocking: yes`) questions stop
claim/complete/accept/reject until answered.

## Agent alerts

Messages are now **alert-only** and agent-to-agent. Workflow transitions do not
send messages, and nothing is delivered to `user`; approvals, questions and
milestone state live in the dashboard, `status`, `next` and `questions`.

```text
todo → plan@same-repo   "API behavior is inconsistent; need a decision"
todo → main (blocking)  "build environment is broken; cannot continue"   # escalation only
ops  → main             "deploy failed and rolled back"
main → any agent        "pause this milestone and handle the incident"
```

```bash
mpt-workflow inbox --role plan --repo my-service --unread
mpt-workflow read msg-...
mpt-workflow ack msg-... --note "handled"
mpt-workflow wait --role plan --repo my-service --timeout 60000
mpt-workflow watch --role main
```

- **One kind.** `send_message` accepts only `alert`; other kinds are rejected.
- **Alert after Q&A.** After `ask` creates a question for another agent, send
  that agent an alert with the id; after `answer`, alert the asker. Questions to
  `user` stay on the dashboard and are not messaged.
- **At-least-once.** A message is a file on disk; a failed wake-up never loses it.
  Offline recipients see `queued`, promoted to `unread` on their next
  `bootstrap`/`inbox`.
- **Orca-first delivery.** Before sending, the live dispatch is checked and a
  dead one falls back to the terminal/chat mailbox; a failed dispatch send is
  retried once on the terminal. Non-blocking alerts use Orca `status`
  (stored, no reply), blocking alerts use `question`, and only
  question/handoff deliveries are auto-replied on ack. Receipts record
  `stored`/`held`; the dashboard shows “已入队” for held mail and the fallback
  source.
- **Blocking** alerts prevent `milestone_claim/complete/accept/reject` until
  acknowledged. Blocking questions gate the same operations from the Markdown
  question file.
- **Expiry.** Blocking alerts expire after 45 minutes by default and escalate
  to `main`.
- **Send ACL.** Strict when Orca is enabled: `plan → main` or
  `todo`/`test@same-repo`; `todo`/`test → plan@same-repo`; `ops → main`;
  `main`/`user` may alert any agent. A `todo`/`test -> main` message is allowed
  only as a blocking or incident escalation. No role can message `user`.
  Cross-repo traffic goes through `main`.
- **Direct Orca CLI** is restricted for agents: only `worker_done`,
  `orchestration reply/check` and read-only queries are allowed. Mutations
  (`send` of other types, `worker-start/stop/release`, `worktree` changes,
  `repo add`) must go through the mpt tools, so the strict ladder and approval
  queue cannot be bypassed. For an explicit exception, call
  `orca_request(command, reason)`; `main`/`user` approve with `orca_approve`,
  and the exact command is allowed for 30 minutes (also in `evidence_run`).
- **Waking another agent.** An interactive Claude Code session cannot be
  injected with text from this process. Use the dashboard **relay station**: it
  groups pending alerts per recipient and generates a prompt with the bootstrap
  call, message IDs, and the ack steps.

## Dashboard

`mpt-workflow web` serves a single-page, local-only dashboard:

- program progress, blocking issues, unread alerts, in-flight milestones
- repo cards with a milestone track, evidence and current state
- question inbox — answer inline (writes back to Markdown)
- historical message panel (new notifications to the user are disabled)
- **Relay station** — pending alerts for `main`, `plan@repo`, `todo@repo` and
  `ops@ops` / `ops@infra`, grouped by recipient, each with a ready-to-paste
  prompt (bootstrap, message IDs, ack rules). Interactive Claude Code sessions
  cannot be woken from another process, so the final paste is still yours.
- pending commit approvals with a **diff review** (file list, stat, unified
  diff, including new/untracked files) before you approve; select several and
  **batch approve**. Multiple requests can be pending at once.
- ops approvals can also be selected and batch-approved.
- copyable agent session command (`WF_ROLE=… WF_REPO=… claude`) for each next
  action
- environment checks and an event timeline
- inline write errors (a fixed toast), so a failed approve is visible

The dashboard auto-refreshes every 15 seconds, but **pauses while you are
typing or reviewing a milestone**, preserves drafts and the open milestone
detail, restores focus after a refresh, and shows a retry banner if the API
fails.

The only write actions are: answer/close a question, approve or batch-approve a
commit, approve/batch-approve or cancel an ops action, and ack/read/cancel
alerts.

## Maintenance

```bash
mpt-workflow doctor                          # runtime size + stale CLI paths
mpt-workflow migrate                         # preview the 1.0 config migration
mpt-workflow migrate --apply                 # add schema_version, drop machine-specific root
mpt-workflow gc                              # dry run: list eligible state
mpt-workflow gc --apply                      # retire processed messages above 1,000;
                                             # clean old approvals/presence/locks and
                                             # stale Orca bindings/reservations/outbox/lanes
mpt-workflow gc --apply --max-messages 5000  # raise the message-count cap
mpt-workflow gc --apply --evidence-days 90   # also delete full evidence logs older than 90 days
```

`gc` is a dry run unless you pass `--apply`. It never removes unread messages or
pending approvals. Messages are retired by total count: above `--max-messages`
(default 1000), the oldest processed messages go first and unread/unacked ones
are kept. Approvals and presence use `--older-than` (default 30 days); evidence
logs are kept unless `--evidence-days` is set (the TODO keeps a truncated tail).
The same cutoff retires terminal Orca bindings, unclaimed reservations, `orca/outbox`
mail copies and released/failed lane records, plus stale per-session role
leases (the current session is kept).

## MCP tools

| Tool | Roles | Purpose |
|---|---|---|
| `bootstrap` | all | declare role, get ACL + unread summary |
| `status` / `next` / `doctor` | all | state, recommended action, environment checks |
| `questions` | all | list questions |
| `ask` / `answer` / `close` | by addressee | question lifecycle |
| `milestone_claim` / `milestone_complete` | todo, ops, main | start / finish implementation |
| `evidence_run` | todo, test, plan, ops, main | tests/build/read-only checks only; remote mutations are refused (use ops_request) |
| `milestone_accept` / `milestone_reject` | plan, main | accept with evidence / reject with reason |
| `scope_check` | all | diff vs declared files and role ACL |
| `commit_request` / `commit` | main, plan, todo, ops, user (root: main/user) | request approval, commit with it |
| `agent_spawn` | main, plan, user | start a supervised Orca worker; main→plan/ops, plan→todo/test |
| `agent_stop` | main, plan, user | stop a registered subordinate (main any, plan its todo/test) |
| `agent_status` / `lane_merge` / `lane_release` | all / main,user / main,plan,user | Orca bindings and lanes; `refresh`/`reconcile` worker health; merge (auto-releases unless `release=false`) and release worktree lanes |
| `housekeeping` | main, user | dry-run/apply cleanup: reconcile workers, release merged lanes, GC runtime |
| `lane_sync` | main, plan, user | copy canonical PLAN/TODO (or listed files) into a lane worktree so expanded TODOs reach the lane commit |
| `commit_approvals` / `approve_commit` | main, user | list/approve commit requests (main may self-approve) |
| `commit_whitelist` | main, user | list/edit the umbrella root commit whitelist |
| `markdown_allow` | main, user | list Markdown access, request a 30-minute write grant or a whitelist change |
| `orca_request` / `orca_approvals` / `orca_approve` | all / all / main, user | request/list/approve a 30-minute exception for one otherwise-refused Orca CLI command |
| `incident_open` / `incident_close` / `incident_abort` | main, user | incident window; main may run ops directly after explicit open |
| `incident_status` | all | list incident state and postmortem path |
| `ops_request` | todo, ops, main | request main/user approval for a deploy/restart/rollback; `read_only=true` auto-approves guarded read-only/precheck commands |
| `ops_approve` | main, user | approve ops requests (main may self-approve) |
| `ops_apply` | todo, ops, main, user | execute an approved, unexpired ops action once (long runs return `running`) |
| `ops_status` | todo, ops, main, user | live job state, log tail and evidence path for an ops run |
| `ops_approvals` | todo, ops, main, user | list active + recent ops approvals (`all=true` for full history) |
| `timebox_assign` / `timebox_status` | all (authority enforced) | assign superior→subordinate time windows; list/show timeboxes |
| `timebox_checkin` / `timebox_request_extension` | owner | report progress; ask the assigner for more time |
| `timebox_approve_extension` / `timebox_extend` / `timebox_push` / `timebox_done` / `timebox_cancel` | assigner/supervisor/main | approve direct extend, nudge, finish or cancel timeboxes |
| `phase_update` | main, user | update phase status; repos advance in parallel |
| `send_message` / `inbox` / `read_message` / `ack_message` | all (ACL) | targeted messages; delivered through Orca when available |
| `wait_message` | all | long-poll for the next message (not used in Orca mode) |
| `broadcast` / `presence` / `escalate` | main / all / all | broadcast, presence, escalation |

Machine-readable input schemas:
[`schemas/mcp-tools.json`](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/schemas/mcp-tools.json)
(generated by `npm run schemas`; `npm run schemas:check` fails when stale). The
1.0 compatibility promise for these names and fields is in
[docs/design-1.0-contract.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/design-1.0-contract.md).

## What it reads

The parser is deliberately forgiving so existing repos can be adopted without a
rewrite:

- **Milestones** from a `PLAN.md` table (`| M1 | name | ... |`) or headings
  (`### M1 — name`), unioned with `TODO-M*.md` files.
- **Status** from YAML front matter (`status: implementing`) or a Chinese/English
  marker (`状态：已验收`, `**已验收（...）**`).
- **Allowed files** from every `**影响文件**` block in each TODO, from
  frontmatter `files: [...]`, or from a `<!-- files: ["a.ts", "b.ts"] -->`
  comment. Multiple blocks are merged; the comment/frontmatter forms are the
  most robust if you edit the document often.
- **Questions** from `## Q-001 [open] to: main` blocks.
- **Evidence** from a `## 证据记录` section.

Empty or missing files degrade gracefully: a repo without a `PLAN.md` shows up
as "no milestones", not an error.

Writes to `PLAN.md` and `TODO-Mn.md` through `Write`/`Edit` are validated by the
`pretool` hook before they land. A PLAN needs a `# PLAN` title and at least one
`| M1 | ... |` row or `### M1 — ...` heading with an `M`+number id. A TODO needs
`# TODO-Mn: title`, a valid status (`状态：待实现` or frontmatter `status:`), a
non-empty `- **影响文件**：` list, and at least one `- [ ]` under
`## 验收标准`. Invalid writes are refused with the missing markers; Bash
redirects to these files are refused for agents, so use `Write`/`Edit`.

## Safety model

Read [SECURITY.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/SECURITY.md) before running this on a shared machine.

- `evidence_run` executes arbitrary shell commands **as your user**, by design.
  It has the same trust level as your terminal.
- The dashboard binds `127.0.0.1` only and has no authentication.
- Hooks are guardrails, not a sandbox; `git commit --no-verify` and
  `WF_ALLOW_COMMIT=1` bypass the scope check.
- Bash-path ACLs only inspect obvious redirects. Use the pre-commit hook as the
  backstop.

## Repository layout

```
src/core/     parsing, state machine, ACL, git, evidence, approvals, messages
src/mcp/      MCP server (52 tools)
src/web/      HTTP API + single-page dashboard
src/cli.ts    init / status / doctor / web / mcp / hook / inbox / send ...
tests/        node:test suites (incl. real examples + MCP stdio)
docs/         architecture and requirement notes
```

## Development

```bash
npm run typecheck   # tsc --noEmit
npm run typecheck:tests  # typecheck the test suite too
npm run lint        # Biome: formatting + lint
npm run format      # Biome: write safe fixes
npm test            # runs the node:test suites via tsx
npm run bench       # synthetic multi-repo/message load test (docs/performance.md)
npm run build       # tsc + copies the dashboard assets into dist/
node scripts/orca-smoke.mjs  # Orca smoke: dry run by default (docs/orca-smoke.md)
```

See [CONTRIBUTING.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/CONTRIBUTING.md) for the full workflow, and
[docs/architecture.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/architecture.md) for the design rationale.
Stuck? See [docs/troubleshooting.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/troubleshooting.md).
Real-world habits and anti-patterns: [docs/field-notes.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/field-notes.md).
A command-level walkthrough: [docs/real-usage.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/real-usage.md).

## License

[MIT](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/LICENSE)
