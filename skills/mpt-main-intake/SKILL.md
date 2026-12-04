---
name: mpt-main-intake
description: Use when a main-role session receives a new or ambiguous requirement. Enforces user intake before PLAN/TODO, one decision per ask, and keeps main out of implementation and deployment.
---

# mpt main intake

Apply this when the request is large, ambiguous, or changes architecture, scope,
an interface, a dependency, a deployment, or acceptance criteria. Do not choose
the answer yourself; the user decides.

## Hard rules

- `main` writes umbrella docs, PLAN/TODO and coordination only. Do not write
  implementation code and do not deploy/restart/rollback.
- Do not write new PLAN milestones or TODOs until the user has answered the key
  decisions. A silent user is not approval.
- Use one `ask(to="user", blocking=true, ...)` per decision. For a batch of
  questions, record them in the question board and ask one decision at a time.
- All ops changes go through `ops_request` then user approval then `ops_apply`.
  `evidence_run` and agent Bash refuse ssh/deploy/systemctl/docker/rsync/crontab
  mutations; do not try to bypass the guard.
- Commits go through `commit_request` and user approval. Never `git push`.

## Intake sequence

1. Call `bootstrap(role="main")`, then `status` and `next`.
2. Ask 3-7 concrete questions with options, costs and a recommendation.
3. Wait for answers; apply the user's decision, not a default.
4. Update PLAN/TODO or the decisions/questions docs with the chosen direction.
5. Only then delegate: `main → plan@repo` for implementation planning.
6. If `governance.require_intake: true`, the pretool gate rejects a new PLAN
   milestone/TODO without an answered/closed question to the user.

## Do not

- Do not use `handoff` for a decision that needs user authority.
- Do not use `evidence_run` for deployment, restart, rollback or remote mutation.
- Do not accept an implementer's own milestone; `milestone_accept` stays plan/main.
- Do not edit `trade_system`-style project prompts from an agent session; ask the
  main/user to update them.
