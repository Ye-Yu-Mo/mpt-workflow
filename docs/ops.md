# Running operations as a dedicated repo

> A pattern, not a new MCP server. It uses the dedicated `ops` role, the
> normal approval flow and the same local dashboard.

## Why

`main` is a coordinator. It should not be the place where packaging flags,
server-specific quirks, deployment order and rollback commands live — those
details are exactly what an agent will forget between sessions. Put them in a
normal component repository, give it its own lifecycle and evidence, and let
`main` supervise it like any other repo.

## Shape

Add a dedicated deployment repo to `program.yaml` (a sibling of the code repos,
**not** the umbrella root). Only the ids `ops` and `infra` are deployment repos;
other repos do not get their own ops role:

```yaml
repos:
  - id: ops            # or infra
    path: ops
```

Suggested layout:

```text
ops/
├── PLAN.md                 # run catalogue: M1, M2, ... one per release/run
├── TODO-M1.md              # preflight → package → deploy → smoke → rollback → summary
├── docs/
│   ├── runbook/            # package.md, deploy.md, rollback.md
│   ├── decisions.md        # every non-obvious decision + reason + impact
│   ├── runs/M1.md          # post-run summary, timestamps, artifact digest
│   └── evidence/M1.jsonl   # written by evidence_run
├── scripts/                # optional preflight/deploy helpers
└── .gitignore              # .env, secrets/, *.pem, artifacts/
```

`examples/ops` is a checked-in template you can copy.

## Roles

| Actor | Role | Responsibility |
|---|---|---|
| `main` | `main` | coordinate, accept a run, request the commit |
| ops agent | `ops@ops` or `ops@infra` | write PLAN/TODO/docs and source in the deployment repo, claim a run, run preflight/package/smoke through `evidence_run`, write run summary and decisions |
| user | `user` | highest authority: approve the runbook, commits, ops and push |

Deploy/restart/rollback are not `evidence_run` commands: use `ops_request` →
main/user approval → `ops_apply`. `main` may approve its own ops request.

The dedicated `ops` role replaces the old `todo@ops` / `plan@ops` split. It can
plan and execute inside its own ops repo, but it still cannot accept its own
milestones: `milestone_accept`/`milestone_reject` remain `main`/`plan`. `main`
stays the coordinator.

## The run loop

```text
main:  phase_update(phase="P2")            # only when the phase changes; no repo lock
ops:   write ops/TODO-M1.md                # exact impact files + checklist
ops:   bootstrap(ops, ops) → milestone_claim(M1)
ops:   evidence_run(preflight) → evidence_run(package)   # record artifact SHA256
ops:   ops_request(target, summary, command, reason, artifact, rollback) → user approves
ops:   ops_apply(op-id) → starts the deploy and records OPS.jsonl
ops:   evidence_run(smoke)
ops:   write docs/runs/M1.md + append docs/decisions.md → milestone_complete(M1)
main:  milestone_accept(M1)
main:  commit_request(repo="ops", files=[...]) → user approves → commit
main/user: push; keep the rollback window open
```

## Parallel ops runs

Ops agents can run in parallel when main confirms that deployments/checks do
not interfere:

- `agent_spawn(role="ops", repo="ops", milestone="M4", objective="...")` binds
  the worker to the run identity `ops@ops/M4`. Spawn more workers with other
  milestones (M5, M6, ...) to run several ops runs concurrently in the same
  repo. An unmilestoned ops spawn keeps the legacy single-worker `ops@ops`
  identity. Each run must use a distinct milestone (single writer per actor).
- `ops_request` accepts optional `resources: string[]`. The `target` is always
  one of the resource keys; add short host/service/port keys when several runs
  touch shared infrastructure (for example `["staging", "host:web-1",
  "service:api"]`). Do not pass prose summaries as resource keys; the request
  returns a resource-key advisory when an entry contains spaces or is very
  long. Resource keys are matched case-insensitively and are bound into the
  approval content hash.
- `ops_request(..., read_only=true)` is the fast path for diagnostics/prechecks:
  the command is statically checked (`opsReadOnlyViolation`) and, when it has
  no mutations/redirection/`--apply`/write-capable script without a read-only
  marker (`--dry-run`/`--check`/`--precheck`/`--read-only`/`只读`), the approval
  is auto-approved (`approved_by="auto:read-only"`) and skips resource-conflict
  checks. It still runs through `ops_apply`, writes evidence/logs, and main/user
  can cancel it; write commands are rejected with a hint to use normal
  `ops_request` approval.
- Overlapping active ops (approved-and-waiting or in-flight) conflict by
  default. `ops_approve` refuses the overlap; main/user must pass
  `confirm_parallel=true` and a non-empty `parallel_reason` to approve it in
  parallel. The confirmation (`parallel_confirmed_by`,
  `parallel_confirmed_at`, `parallel_confirm_reason`, `parallel_confirmed_with`)
  is stored on the approval.
- `ops_apply` re-checks active/in-flight conflicts before consuming the approval.
  A pair without a recorded parallel confirmation is refused; disjoint
  resources and confirmed overlaps execute concurrently. Approvals remain
  single-shot and content-hashed; there is no batch merge.
- `ops_approvals`, `mpt-workflow ops-list` and the dashboard show each
  approval's resources, current conflicts and parallel confirmation. CLI:
  `mpt-workflow ops-approve <op-id> --confirm-parallel --parallel-reason
  "why these do not affect each other"`.

The `resource` check is a coordination guardrail for main's decision, not an
infrastructure dependency graph: declare accurate keys (shared host, port,
service, lock file, database, artifact channel) and let main confirm only when
the commands are genuinely independent.

## Action approvals (`ops_request` / `ops_apply`)

Irreversible commands have their own one-shot approval, separate from git
commits:

```text
ops_request(repo="ops", target="staging", command="<deploy command>",
            summary="what this command does and what it affects",
            reason="why now", artifact="<path> sha256:<digest>",
            rollback="<rollback command>")
# main/user: ops_approve / mpt-workflow ops-approve op-... (or dashboard)
ops_apply(approval="op-...", repo="ops")
```

- The approval stores target, command, summary, artifact, rollback, timeout and
  requester. main/user review them in the dashboard or with
  `mpt-workflow ops-list`; `main` may approve its own request.
- It expires after 60 minutes and can be canceled
  (`mpt-workflow ops-cancel op-... --reason ...`). Expired cards can be cleared
  from the dashboard.
- `ops_apply` executes the **stored** command with the stored target/artifact,
  exactly once; swapping the command after approval is not possible.
- `ops_apply` runs the command in the background and streams output to
  `.workflow/runtime/ops/<op-id>-*.log` live. The MCP call waits up to
  `wait_ms` (default 10s) for completion; long commands return `running` and you
  poll `ops_status(approval="op-...")` (CLI: `ops-status <op-id>`) for state,
  exit code, log tail and the evidence path. Do not call `ops_apply` again
  while the status is `running`.
- Stale ops jobs whose PID is gone and even the shell `.exit` file is missing
  are reconciled to `failed`/`timeout` by `ops_status`, `ops-list`,
  `ops_approvals` and `housekeeping`; `ops_approvals` / `ops-list` default to
  active + recent 10 rows (`all=true` / `--all` for full history), and
  `mpt-workflow gc --apply` removes old finished ops job/log files as well as
  old ops approvals.
- Exit code, HEAD/tree, dirty flag and a truncated output are appended to
  `docs/evidence/OPS.jsonl` when the job finishes; the full log stays in
  `.workflow/runtime/ops/`. The shell wrapper also records `.exit` so a later
  `ops_status` can reconcile a run whose original MCP server exited early.
- Dead approvals are invalidated automatically: a commit supersedes sibling
  requests for the same files/lane/milestone, and a reject supersedes open
  requests for that milestone. `mpt-workflow approvals --cleanup` cancels
  remaining approvals that can no longer apply (including approvals for
  committed milestones); `commit_approvals` only lists live ones.
- Agents cannot run `mpt-workflow ops-*` from Bash; the hook blocks it. The user
  approves; the agent (or user) applies.
- `ops_request` shows command-style advisories (`opsCommandAdvisory` /
  `opsRequestAdvisory`) when a command is very long, multi-line/heredoc, uses
  `pkill`/`killall`, invokes a relative `./script`, uses `/tmp`, copies full
  directories into `.bak-*` backups without mentioning rotation/retention, or
  performs cleanup without a dry-run/keep-list plan. They are hints, not a hard
  block; `main` should return incomplete requests to ops before approving.
- `main` approval gate: verify backup retention/rotation and cleanup
  dry-run/keep lists, and check resources before approving; reject or return
  requests that omit them. Periodically review ops logs, one-off scripts and
  leftover backup directories for cleanup.

## Ops command style and layout

Keep remote operations short, auditable and repeatable. These are the default
conventions for deployment repos (not enforced as a hard rejection):

- **Short wrapper scripts, absolute paths.** Put the real logic in the
  deployment repo (for example `infra/scripts/<service>/start.sh|stop.sh`) and
  call it by absolute path; do not paste long shell pipelines or heredocs into
  `ops_request`. `ops_request` is a review boundary, not a scratchpad.
- **PID-based start/stop.** `start.sh` writes `/run/.../<service>.pid` (or
  `<app>/run/<service>.pid`) and refuses a duplicate from a live PID; `stop.sh`
  reads that PID, verifies the command line/start time, sends `TERM`, waits,
  and only then `KILL` if needed. Do not use `pkill`, `killall` or broad kills.
- **Logs append to a fixed file.** Use
  `/abs/path/start.sh >> /abs/path/logs/<service>.log 2>&1` style; crontab
  entries stay short and absolute-path, with no long inline env/config.
- **One canonical layout.** Prefer
  `/home/jas/{apps,config,secrets,logs,run,scripts}/<service>` on hosts;
  config/secret paths are stable so later CD can sync them. Secrets live in a
  `0600` env file (never in commands, summaries, docs or evidence); keep only
  the essential `start.sh`/`stop.sh` scripts and delete temporary ones after
  use.
- **Config sync + hot reload.** For online config changes: pull the online
  config to a local copy (`scp`/`rsync` read), edit and validate locally, push
  back atomically (temp file + rename) into the canonical path, then trigger/
  wait for the service's reload and run a health check; keep a rollback copy.
- **Backup rotation is mandatory.** Never create unbounded full-directory
  copies on every deploy (`cp -a app app.bak-<ts>`). Keep the current release
  plus a bounded rollback window (default: latest 3 backups, or explicitly
  named key versions); prune older backups in the deploy script or an approved
  cleanup run. Prefer versioned release dirs + `current` symlink or
  `rsync --link-dest` hardlink snapshots over full copies. Deployment scripts
  that create backups must implement rotation themselves.
- **Cleanup must be dry-run first.** Cleanup requests must show an exact list
  of paths, sizes and the keep list from a dry-run before `ops_request`
  approval. Use explicit paths/scripts; never delete production/current/active
  data or use wildcard `rm -rf` globs. After approval, verify service health and
  report reclaimed space and counts.
- **Temp/script/log hygiene.** Put temporary files under `/tmp/<task>/` with a
  `trap` cleanup; delete one-off scripts, temp reports and pid files after use.
  Keep only canonical start/stop/deploy scripts (committed in the ops repo).
  Do not create a new script for every retry: read the log, fix the root cause,
  and reuse a parameterized script. Append logs to fixed paths and rotate or
  archive old logs; archive/clean orphan ops logs regularly.
- **Long runs are observable.** Use `ops_apply` + `ops_status` (above) instead
  of a blocking one-shot call; read the log before retrying a timeout (`exit
  124`).
- If the ops tools are unavailable on an older version, fall back to a blocking
  `ask(to="user")` with the same information, and do not improvise when the
  user is absent.

`ops_request` binds target + command + artifact digest to a one-shot approval,
the same way `commit_request` binds a staged tree; the difference is that
execution, not the commit, is the irreversible step. The approval stores a
content hash of the reviewed fields; the dashboard sends the hash it displayed
at approval time, and `ops_apply` refuses a record that changed afterwards.

Like commit approvals, this is a guardrail against mistakes, not an
authorization boundary: the runtime directory is writable by the same user as
the agent. Use OS permissions or a separate user when the boundary must hold.

## Evidence and decisions

- `evidence_run` writes `docs/evidence/M<n>.jsonl`; the TODO stays clean.
- Record the artifact path, size, SHA256 and version in `docs/runs/M<n>.md`.
- Append one row per non-obvious choice to `docs/decisions.md`: date, run, the
  decision, why, and its impact/rollback.
- Record the target host and service version in the TODO, not in chat.
- Keep the previous artifact until the run's rollback window closes.

## Secrets

- Never commit credentials. `.gitignore` should exclude `.env`, `.env.*`,
  `secrets/`, `*.pem`, `*.key` and build artifacts.
- Read secrets from the environment or an SSH agent; do not print them.
  `evidence_run` records command output, so a mistaken `set -x` or `echo $TOKEN`
  becomes part of the evidence file and the commit.
- The current `todo` ACL allows broad writes in its bound repo, except the
  enforcement plane and `docs/evidence/**`. Treat this
  as a guardrail, not a secret boundary; the approval/review step is what
  catches accidental secret commits.

## When to use a separate run

Create one TODO/milestone per deployment or maintenance run (M1, M2, ...). Do
not reuse a completed TODO for the next release: history and evidence should
stay attached to the run that produced them. Recurring checks can live in a
runbook and be referenced from each TODO.

## Limits

- An interactive Claude Code session cannot be woken by the workflow; the user
  still starts/relays the ops session (the dashboard relay helps).
- The ops repo and code repos can advance in parallel. Deployment ordering is a
  runbook responsibility, not a global lock.
- There is no remote-state abstraction or SSH helper; commands are shell and
  their evidence is whatever the command prints.
- Rollback is a runbook and an approval, not an automated transaction.

## Checklist

- [ ] `ops` is a configured repo, not the umbrella root.
- [ ] Every run has a TODO with exact impact files and a rollback section.
- [ ] Every irreversible action has an approved `ops_request` (target, command,
      artifact digest, rollback).
- [ ] `docs/decisions.md` and `docs/runs/M<n>.md` are filled before
      `milestone_complete`.
- [ ] Artifact digest and previous artifact are recorded.
- [ ] Secrets are excluded and never printed.
- [ ] `main` accepts and requests the commit; main/user may push directly (main has full git permissions).
