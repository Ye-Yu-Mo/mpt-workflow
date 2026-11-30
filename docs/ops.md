# Running operations as a dedicated repo

> A pattern, not a new tool. It works with the current `main` / `plan` / `todo`
> roles and the normal approval flow; no extra MCP server or role is required.

## Why

`main` is a coordinator. It should not be the place where packaging flags,
server-specific quirks, deployment order and rollback commands live — those
details are exactly what an agent will forget between sessions. Put them in a
normal component repository, give it its own lifecycle and evidence, and let
`main` supervise it like any other repo.

## Shape

Add an `ops` repo to `program.yaml` (a sibling of the code repos, **not** the
umbrella root):

```yaml
repos:
  - id: ops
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
| `main` | `main` | activate `ops`, write PLAN/TODO, accept a run, request the commit |
| ops agent | `todo@ops` | claim a run, execute preflight/package/deploy/smoke through `evidence_run`, write run summary and decisions |
| user | `user` | approve the runbook and every irreversible action, approve the commit, push |

This preserves the two invariants that matter: the implementer does not accept
its own work, and `main` remains the coordinator. A separate `plan@ops` session
is optional; for a one-person ops setup, `main` can write the TODO.

If a single agent must both plan and execute, consider a future `ops` role
(write PLAN/TODO/docs + claim/complete, no self-accept). Until then, keep the
split.

## The run loop

```text
main:  phase_activate(repo="ops")          # serial lock; accept_previous if needed
main:  write ops/TODO-M1.md                # exact impact files + checklist
ops:   bootstrap(todo, ops) → milestone_claim(M1)
ops:   evidence_run(preflight) → evidence_run(package)   # record artifact SHA256
user:  answer blocking question: target, digest, command, rollback
ops:   evidence_run(deploy) → evidence_run(smoke)
ops:   write docs/runs/M1.md + append docs/decisions.md → milestone_complete(M1)
main:  milestone_accept(M1)
main:  commit_request(repo="ops", files=[...]) → user approves → commit
user:  push; keep the rollback window open
```

## The missing gate: irreversible actions

The existing approval binds a **git commit**, not a deployment. `evidence_run`
will execute any command. Until an `ops_request` / `ops_commit` tool exists:

1. Send a **blocking** `ask(to="user")` before deploy/rollback/restart, with:
   target environment, artifact SHA256, exact command, expected change and the
   rollback command.
2. Record the answer in `docs/decisions.md` and the run summary.
3. Run the action through `evidence_run` so the exit code and output are kept.
4. If the user is unavailable, do not improvise; follow the on-call policy.

A future `ops_request` would bind target + command + artifact digest to a
one-shot approval, just like `commit_request` binds a tree. That is the natural
next step if this pattern gets regular use.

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
- The current `todo` ACL allows writing anywhere in its bound repo. Treat this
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
- The active-repo lock serializes ops with code work. That is intentional: do
  not deploy two repos at once unless the runbook explicitly says so.
- There is no remote-state abstraction or SSH helper; commands are shell and
  their evidence is whatever the command prints.
- Rollback is a runbook and an approval, not an automated transaction.

## Checklist

- [ ] `ops` is a configured repo, not the umbrella root.
- [ ] Every run has a TODO with exact impact files and a rollback section.
- [ ] Every irreversible action has a blocking user approval and a recorded
      command/digest.
- [ ] `docs/decisions.md` and `docs/runs/M<n>.md` are filled before
      `milestone_complete`.
- [ ] Artifact digest and previous artifact are recorded.
- [ ] Secrets are excluded and never printed.
- [ ] `main` accepts and requests the commit; push stays manual.
