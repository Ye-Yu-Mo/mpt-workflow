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
  one of the resource keys; add host/service/port keys when several runs touch
  shared infrastructure (for example `["staging", "host:web-1",
  "service:api"]`). Resource keys are matched case-insensitively and are bound
  into the approval content hash.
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
- Exit code, HEAD/tree, dirty flag and a truncated output are appended to
  `docs/evidence/OPS.jsonl`; the full log stays in `.workflow/runtime/ops/`.
- Agents cannot run `mpt-workflow ops-*` from Bash; the hook blocks it. The user
  approves; the agent (or user) applies.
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
- [ ] `main` accepts and requests the commit; main/user pushes, normal push only.
