---
name: mpt-milestone-loop
description: Use when a plan or todo role works an mpt-workflow milestone in a component repo: writing PLAN/TODO, claiming, implementing, recording evidence, accepting, or committing. Covers the required document markers, scope_check, approval snapshots, stale handling and the 1.10 evidence guard. Trigger for any "写 PLAN/TODO", "claim M", "跑证据", "验收/提交" request, even if the repo already has documents.
---

# mpt milestone loop

This is the repeatable planning and implementation loop. MCP is the state
machine; documents are the contract. Do not drive the loop from memory.

## Roles

| Role | May write | May not |
|---|---|---|
| `main` | everything (same as user); ops mutations still use ops approval | — |
| `plan` | repo PLAN/TODO/docs/MS | source, other repos |
| `test` | tests/test data (`tests/**`, `*_test`, `*.test`, `spec/**`) | production source, PLAN/TODO status, self-accept |
| `todo` | bound repo except PLAN/TODO/evidence | self-accept, deploy |
| `ops` | bound ops repo, PLAN/TODO/docs/source | self-accept, bypass ops approval |
| `user` | everything; final approval | — |

If you are not sure which role you are: `bootstrap(...)`, then `status`.

## Before writing anything

1. Read `status`, `next`, `doctor`, `questions`, `inbox`.
2. Check the PLAN and TODO list. In the default layout they are `PLAN.md` and
   `TODO-Mn.md`; with `doc_layout: docs` they are `docs/PLAN.md` and
   `docs/TODO-Mn.md`. Trust `status`/`next` for the effective paths. Do not
   create a duplicate milestone.
3. Confirm the contract version/SHA and the current phase.
4. If a user-owned decision is open, stop; see `mpt-main-intake`.
5. If `governance.require_intake: true`, a new milestone/TODO needs an
   answered/closed question to the user.

## PLAN

Use [references/plan-template.md](references/plan-template.md).

Minimum machine-readable form:

```markdown
# PLAN: repo

| M | 名称 |
|---|---|
| M1 | first |
```

or `### M1 — first`. Milestone ids are `M` + digits. Every milestone needs
executable acceptance and evidence requirements. The PLAN table's status is a
hint; the TODO/state tools are authoritative.

## TODO

Use [references/todo-template.md](references/todo-template.md). In the `docs`
layout the file is `docs/TODO-Mn.md`. The pretool hook requires:

- `# TODO-Mn: title` matching the filename;
- a valid `> 状态：...` or frontmatter `status:`;
- a non-empty `- **影响文件**：` list with repo-relative paths;
- at least one `- [ ]` under `## 验收标准`.

Common failure: `## 影响文件` as a heading. The parser looks for the bold marker,
so `scope_check` reports no files and the commit is refused.

## The loop

### TDD on Orca (1.14 default)

TDD is the default flow for non-ops milestones. `orca.tdd: false` disables it,
a TODO frontmatter `tdd: false` opts one milestone out, and ops repos are
exempt. When on, one milestone uses one worktree lane and sequential workers:

```text
plan:  agent_spawn(test, repo, M8, tdd_phase="red", worktree="lane")
test:  write red tests → evidence_run (expected fail) → handoff → alert plan
plan:  review docs/milestones/M8/handoff.md
plan:  agent_spawn(todo, repo, M8, tdd_phase="green", red_reviewed=true)
todo:  claim → implement to green → evidence_run → complete → alert plan
plan:  agent_spawn(test, repo, M8, tdd_phase="verify")
test:  run acceptance tests → evidence_run → report green/failures
plan:  milestone_accept (or reject) → drive commit_request
```

- The green spawn is refused without `red_reviewed=true`.
- TODO's `影响文件` must include both source and test paths.
- Test writes tests only; it must not edit production source or accept its own work.
- Todo must not rewrite the red tests; if a test is wrong, ask plan.
- The lane is reused; do not create a second lane for the same milestone.
- Plan still owns `milestone_accept`; the test agent provides the verification
  evidence, not the approval.
- On reject, the same todo worker reworks in the same lane and its `tdd_phase`
  resets to `green`. A verify failure (including a flaky test) goes back through
  plan: plan rejects/reworks rather than rerunning verify until green, and plan
  decides whether a flaky test is quarantined and records the reason.

### 1. Plan writes the TODO

```text
scope_check(repo="repo", milestone="M8")   # must echo the file list
```

Do not start implementation if scope_check fails.

### 2. Implementer claims

```text
milestone_claim(repo="repo", milestone="M8")
```

Only the current milestone in each repo is claimable. Repos advance in parallel;
there is no active-repo lock, so do not wait for another repo to finish. On
receiving an alert, call `read_message(id)` then `ack_message(id)` before
claiming or editing; an unacked blocking alert gates the transition.

### 3. Implement within scope

- Only touch the impact list (plus machine-managed files).
- Do not change PLAN/TODO status, contracts or another repo.
- If the TODO is ambiguous, `ask` plan/main and wait. Do not guess.
- If new scope is needed, stop and ask; do not expand silently.

### 4. Record evidence

```text
evidence_run(repo="repo", milestone="M8", command="npm test")
```

Allowed: tests, builds, linters, read-only checks. Refused: ssh deploy
scripts, systemctl/docker/crontab mutations, rsync/scp, kill/chown, deploy
scripts. Use `ops_request`/`ops_apply` for those.

### 5. Complete and accept

```text
milestone_complete(repo="repo", milestone="M8")
# plan/main, different session:
milestone_accept(repo="repo", milestone="M8")
```

The implementer must not accept its own work. `accept` requires the latest
evidence to pass and refuses when there is no evidence.

### 6. Commit

```text
commit_request(repo="repo", message="feat(M8): ...", files=[...])
# main/user reviews and approves (main may self-approve)
commit(approval="ap-...", repo="repo")
```

The approval binds an exact staged tree. If the branch advances, the snapshot
still applies only when the newer commits touched disjoint files; otherwise
re-request. Multiple requests may be pending and can be batch-approved. `main`
has full git/CLI permissions and may run `git commit`, `git push` (including
`--force`), `git merge` or `gh pr merge` directly. Other roles never push.

See [references/acceptance-and-commit.md](references/acceptance-and-commit.md)
for stale/partial/rename cases.

### 7. Deployment handoff

When the milestone is accepted/committed and needs deploy, restart or rollback:

- Report **directly to `main`** with one alert: repo, milestone, commit SHA,
  target environment, artifact/digest, rollback command and verification.
- Do not bounce between todo and plan to confirm deployment. `main` owns the
  cross-repo sequence and decides whether to call `ops_request` directly or
  hand the operation to the ops agent.
- Do not deploy from `todo` with `evidence_run` or Bash; remote mutations are
  refused and must go through `ops_request` / `ops_apply`.
- Continue with the next milestone only after main or ops reports the deployment
  result.

```text
send_message(to="main", kind="alert", subject="M8 ready to deploy",
             body="repo=..., sha=..., target=staging, artifact=... sha256:...,
                   rollback=..., verify=...")
```

## Questions and alerts

- Strict ladder: `todo`/`test` only message or ask `plan@same-repo`; `plan`
  reaches `main` or `todo`/`test@same-repo`; `ops` reaches `main`. A
  `todo`/`test → main` message is allowed only as a blocking/incident
  escalation. Direct `orca` CLI sends are refused; use `send_message`.
- Receiving an alert: `read_message(id)` -> `ack_message(id)` first. A blocking
  alert remains a stop condition until acked.
- A decision needs a user: `ask(to="user", blocking=true)`. The dashboard shows
  it; do not send a message to the user.
- A plan/todo clarification: `ask(to="plan"|"main")`. After creating it, send the
  other agent an alert with the question id; after answering one, alert the asker.
- Task assignment is PLAN/TODO state, not a message; read `next`.
- Only urgent blockers use `send_message(kind="alert")`.
- Deployment readiness goes to `main`, not to another implementation agent.
- One `ask` is one decision. Batch questions in the question board.
- Close with a resolution after applying the answer.

## Troubleshooting

| Symptom | Cause | Action |
|---|---|---|
| `git read-tree` failed | unborn HEAD (fixed 1.8.1) | upgrade; do not work around |
| `scope_check` empty | wrong marker | use `- **影响文件**：` |
| commit refused: snapshot changed | index/worktree changed after request | re-request approval |
| `evidence_run` refused | deploy-like command | use ops_request/incident |
| accept refused | no passing latest evidence | run evidence, fix, re-complete |
| approval "已被取代" | newer request exists | use the newer approval |

## Checklist

- [ ] role bootstrapped; status/next read
- [ ] received alerts acked before work
- [ ] PLAN/TODO machine-readable
- [ ] scope_check passes
- [ ] no open user decision
- [ ] tests/build evidence recorded
- [ ] latest evidence exit 0
- [ ] plan/main accepted
- [ ] deployment handoff sent to main (if needed)
- [ ] commit approved; no push

## References

- [references/plan-template.md](references/plan-template.md)
- [references/todo-template.md](references/todo-template.md)
- [references/acceptance-and-commit.md](references/acceptance-and-commit.md)
