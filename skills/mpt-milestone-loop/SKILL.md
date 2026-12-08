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
| `main` | umbrella docs, PLAN/TODO, acceptance, root commit request | component source, deploy |
| `plan` | repo PLAN/TODO/docs/MS | source, other repos |
| `todo` | bound repo except PLAN/TODO/evidence | self-accept, deploy |
| `ops` | bound ops repo, PLAN/TODO/docs/source | self-accept, bypass ops approval |
| `user` | everything; final approval | — |

If you are not sure which role you are: `bootstrap(...)`, then `status`.

## Before writing anything

1. Read `status`, `next`, `doctor`, `questions`, `inbox`.
2. Check `PLAN.md` and the TODO list. Do not create a duplicate milestone.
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

Use [references/todo-template.md](references/todo-template.md). The pretool hook
requires:

- `# TODO-Mn: title` matching the filename;
- a valid `> 状态：...` or frontmatter `status:`;
- a non-empty `- **影响文件**：` list with repo-relative paths;
- at least one `- [ ]` under `## 验收标准`.

Common failure: `## 影响文件` as a heading. The parser looks for the bold marker,
so `scope_check` reports no files and the commit is refused.

## The loop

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
there is no active-repo lock, so do not wait for another repo to finish. If a
blocking question or alert is open, answer/ack it before editing files.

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
# user reviews and approves
commit(approval="ap-...", repo="repo")
```

The approval binds an exact staged tree. If the branch advances, the snapshot
still applies only when the newer commits touched disjoint files; otherwise
re-request. Multiple requests may be pending and can be batch-approved. Never
push.

See [references/acceptance-and-commit.md](references/acceptance-and-commit.md)
for stale/partial/rename cases.

## Questions and alerts

- A decision needs a user: `ask(to="user", blocking=true)`.
- A plan/todo clarification: `ask(to="plan"|"main")`.
- Task assignment is PLAN/TODO state, not a message; read `next`.
- Only urgent blockers use `send_message(kind="alert")`.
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
- [ ] PLAN/TODO machine-readable
- [ ] scope_check passes
- [ ] no open user decision
- [ ] tests/build evidence recorded
- [ ] latest evidence exit 0
- [ ] plan/main accepted
- [ ] commit approved; no push

## References

- [references/plan-template.md](references/plan-template.md)
- [references/todo-template.md](references/todo-template.md)
- [references/acceptance-and-commit.md](references/acceptance-and-commit.md)
