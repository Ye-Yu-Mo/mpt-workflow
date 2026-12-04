---
name: mpt-milestone-loop
description: Use when planning or implementing an mpt-workflow milestone (PLAN, TODO-Mn, evidence, accept, commit) in a component repo. Covers plan/todo roles, required document markers and approval gates.
---

# mpt milestone loop

## First call

`bootstrap(role="plan"|"todo", repo="<repo>")`, then `status` and `next`.

## Required documents

PLAN:

- `# PLAN: ...`
- at least one `| M1 | name | ... |` row or `### M1 — name` heading
- one M-numbered milestone at a time unless the plan explicitly orders them

TODO-Mn:

- `# TODO-Mn: title` matching the file name
- `> 状态：待实现` or frontmatter `status:`
- `- **影响文件**：` with repo-relative paths
- `## 验收标准` with at least one `- [ ]`
- exact marker matters; `scope_check` must echo the file list

## Loop

1. plan writes the TODO and verifies `scope_check`.
2. todo claims, implements only the TODO scope, runs tests/build/read-only
   checks through `evidence_run`, then `milestone_complete`.
3. plan accepts with `milestone_accept` after checking evidence.
4. main or the implementer calls `commit_request`; user approves; `commit`.
5. Never push. Never hand-write evidence. Never mark accepted by editing TODO.

## Questions

If the TODO is ambiguous, ask the plan/main with `ask` and wait. Use `handoff`
for task assignment, not for decisions. A blocking question stops implementation
until answered; close it with a resolution after applying the answer.

## Ops boundary

`evidence_run` is for tests/build/read-only checks. Deployment/restart/rollback
must use `ops_request → user approve → ops_apply`, or `incident_open` during an
open incident. See `mpt-ops-incident`.
