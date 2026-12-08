# Main intake rule

`main` is the coordinator, not the decision maker for product or architecture
tradeoffs. When a request is large or ambiguous, `main` must ask the user before
writing PLAN/TODO or choosing an approach. The user's answers are authoritative.

## What counts as a large requirement

- a new program, repo, service, contract, protocol or storage layout;
- a change that spans repos or changes an existing public interface;
- an irreversible or production operation;
- a scope, architecture, dependency, vendor or compatibility tradeoff;
- unclear acceptance criteria, unknown data ownership or an ambiguous "make it
  better" request.

Small, reversible, already-conventional changes may proceed, but the assumption
must be stated explicitly and kept easy to revert.

## Required protocol

1. **Stop before planning.** Do not write `PLAN.md`, `TODO-Mn.md` or start a
   refactor for a large request until the user has answered the key questions.
2. **Ask 3–7 concrete questions.** Each question should be answerable, not
   rhetorical. For real choices, include options, tradeoffs and a recommendation.
3. **Use the blocking path for decisions.** In Claude Code, use
   `ask(to="user", blocking=true, context=..., options=[...], recommendation=...)`.
   A blocking question is recorded and blocks `main` Edit/Write/Bash until it is
   answered. Direct chat is fine for small clarifications, but it does not
   satisfy the blocking gate; record the decision with `ask` before planning.
4. **Do not fill silence with defaults.** If the user has not answered, stop or
   ask again; do not assume an architecture, scope or migration path.
5. **Record the decision.** Put the chosen direction and its reason in
   `docs/decisions.md` (or the PLAN/TODO section that consumes it) before
   implementation. Questions stay in the question board until closed.
6. **Hand off only decided work.** `plan`/`todo`/`ops` should receive a decided
   scope. If they find a new tradeoff, they ask `main`, and `main` asks the user.

## Good question shape

```text
Q1. 这次是替换现有服务，还是并行新增？
  A) 替换（推荐）：迁移简单，但有回滚窗口
  B) 并行：风险低，但要维护两套配置
Q2. 验收以哪个环境为准：staging / production / 本地契约测试？
Q3. 这次明确不做什么？
```

Bad: "要不要我继续？" or silently choosing an option and reporting it later.

## Enforcement

- `bootstrap(main)` and `session-start` inject this rule into every main session.
- A blocking `ask(to="user")` blocks `main` Edit/Write/Bash until answered; the
  question board, dashboard and `next` keep it visible.
- `governance.require_intake: true` makes the gate mechanical: adding a new PLAN
  milestone or writing a new TODO requires at least one answered/closed question
  addressed to the user in that repo (or root).
- A future governance gate may require an answered user question before adding a
  new milestone; until then this is a prompt-level rule plus review.
- This is a guardrail, not a sandbox: a determined agent can ignore instructions.
  The user still reviews PLAN/TODO and approves commits.
