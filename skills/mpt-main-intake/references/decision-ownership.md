# Decision ownership

The most important rule of mpt intake is not "ask more questions"; it is
**ask the right person**. An agent that asks itself a user-owned question and
answers it has only added paperwork.

## Ownership matrix

| Decision | Owner | Main may propose? | Where it lands |
|---|---|---|---|
| Product goal, priority, scope, non-goals | user | yes | PLAN / decisions |
| Architecture, pattern, vendor, storage, protocol | user | yes | decisions |
| Public interface, schema, field semantics, compatibility | user | yes | contract doc + decisions |
| Deployment environment, rollout, rollback, downtime | user | yes | TODO / runbook / ops request |
| Data source of truth, migration, retention | user | yes | decisions |
| Acceptance standard and who verifies | user | yes | PLAN / TODO |
| Wording, doc structure, repo sequencing | main | no need | PLAN / TODO |
| Which agent to ask next | main | no need | task brief |
| Implementation detail already constrained by TODO | plan/todo | within TODO | TODO/evidence |
| Test command, file layout inside approved scope | plan/todo | within scope | TODO |

If a decision changes what is built, who owns the data, what "done" means, or
what can be rolled back, it belongs to the user.

## Escalation pattern

When main finds a user-owned question:

1. state the decision that is needed;
2. list 2-4 options with cost/risk;
3. recommend one and explain why;
4. say what you will do if the user does not answer (normally: stop);
5. wait; do not proceed on a placeholder.

Example:

```text
Q: 期货新系统首期是否必须兼容旧 FUT 的 exchange_id / bs_flag 取值？
A) 接收端兼容旧值（推荐）：上游完全不变，接收端增加字段映射和测试。
B) 上游改值：接收端更简单，但违反“上游完全不变”，需要改旧系统。
C) 只做新值：范围最小，但旧 FUT 无法直接接入。
推荐 A；若不定，我们不会开始 M2 的母单解析实现。
```

## Red flags

- main writes "采用 A" in answer to a `to: main` question about product scope.
- `blocking: no（但阻塞 M2）` — the tool sees no blocker, so work continues.
- A brief says "先按你的理解做，遇到问题再问".
- A plan contains a decision that has no user confirmation and no decision ID.
- Agents debate architecture in chat, then implement; no one records the answer.

## What main may decide alone

- doc wording and structure;
- which repo/agent to ask next;
- sequencing within an already-decided scope;
- whether more information is needed;
- small reversible cleanups that do not change behavior or contracts.

When in doubt, escalate. One question costs less than one rework cycle.
