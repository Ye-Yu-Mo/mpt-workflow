---
name: mpt-main-intake
description: Use before a main-role mpt-workflow session plans or delegates any large, ambiguous, cross-repo, architecture, scope, interface, dependency, deployment or acceptance request. Forces a user intake with concrete questions, records every decision owner, and blocks PLAN/TODO work until user-owned decisions are answered. Trigger this whenever main is about to write PLAN/TODO, update a phase, request a commit, or ask an implementation agent to start, even if the request sounds straightforward.
---

# mpt main intake

`main` is the coordinator. It is not the person who decides what the product
should do, what architecture to use, or what "done" means. The user decides.
This skill exists to stop the most common failure mode:

> The agent starts doing, discovers ambiguity mid-way, asks after code exists,
> then reworks. The project looks fast at first and degrades later.

Read this skill before planning, delegating, or accepting a large request. If
the request is small, reversible and already covered by an existing decision,
state the assumption and skip the full intake.

## When to use

Use the full intake when any of these is true:

- new program, repository, service, contract, protocol, storage layout or market;
- cross-repo change, public interface change, dependency/version change;
- deployment, restart, rollback or any remote/production action;
- architecture, vendor, compatibility, data-ownership or scope tradeoff;
- acceptance criteria unclear, or the user says "优化一下 / 做一下 / 差不多就行";
- a new milestone would be added to PLAN, or a new TODO would be created;
- two repos/agents could interpret the request differently.

Do not use it for typo fixes, small docs edits, or a clearly scoped follow-up
that is already covered by a closed question and an existing TODO.

## Non-negotiable rules

1. **User-owned decisions wait for the user.** Architecture, scope, public
   contract, acceptance, deployment and data semantics are user decisions.
   Main may propose options; it may not silently choose.
2. **No PLAN/TODO before intake.** Do not write a new milestone, TODO or
   implementation brief while a user-owned question is unanswered.
3. **One `ask` is one decision.** Ask one question per call; batch questions in the
   repo's question board (`docs/agent-questions.md`; in the `docs` layout each
   question is `docs/questions/<id>.md`), not in one long paste. After creating the question,
   notify the other **agent** with `send_message(kind="alert")`; when you answer
   an agent's question, alert the asker. Do not message `user`; the dashboard
   shows the question.
4. **Silence is not approval.** A missing answer is a blocker, not permission.
5. **Record the answer.** Apply it to PLAN/TODO/decisions and close the question
   with a resolution. An answer that lives only in chat is not a decision.
6. **Do not deploy by hand.** Ops changes go through `ops_request` ->
   main/user approval -> `ops_apply`; incidents use `incident_open`. main has
   full workflow permissions (git commit/merge/push including force, all CLI,
   direct Orca and file access) but does not run ssh/deploy scripts directly.
7. **Main has full access.** Main can write component source, tests, docs,
   config and enforcement files when needed; the intake rules in this skill are
   still the recommended process for large/ambiguous user requests, but they
   no longer block main at the hook/ACL layer.
8. **Smart delegation.** On Orca, main may spawn any role (`plan`, `ops`,
   `todo`, `test`) or do the work directly. The strict message ladder remains
   for other roles: `todo`/`test` report to `plan@same-repo`, only
   blocking/incident escalations reach `main` directly.
   **Parallel-first:** split by repo and impact files, start every independent
   lane now, and serialize only true file/host/manifest conflicts. Clean up
   completed terminals and stale sessions at each milestone/phase boundary.
9. **Main approves routinely; the user is the exception.** Main self-approves
   routine commit/ops requests. Escalate to the user only for production ops,
   protected paths, contract changes or an explicit user-owned decision.
10. **Ack alerts first.** On receiving an alert, `read_message(id)` then
    `ack_message(id)` before continuing. An unacked blocking alert is a stop
    condition.
11. **Deployment is a main-to-ops decision.** An implementation agent that
    finishes work needing deploy/restart/rollback reports directly to main with
    repo, milestone, SHA, target, artifact, rollback and verification. Do not
    send it back and forth through todo or plan; main decides whether to call
    `ops_request` or hand it to the ops agent.

See [references/decision-ownership.md](references/decision-ownership.md) for
the ownership matrix and escalation examples.

## Intake protocol

### Step 1: frame the request

Write down, before touching files:

- what the user asked for, in one sentence;
- what is explicitly in scope and out of scope;
- which repos/interfaces/data it touches;
- which facts are verified, which are assumptions;
- which existing decisions (`D-...`) and questions (`Q-...`) already cover it.

Use `status`, `next`, `doctor`, `questions` and `inbox` first. Do not ask the
user something the repository already answers.

### Step 2: ask the questions that change the plan

Ask 3-7 concrete questions. Each should have:

- one decision;
- 2-4 options where real choices exist;
- cost/risk of each option;
- a recommendation with reasoning;
- what happens if the user does not decide (usually "stop").

Cover at least:

1. goal and success signal;
2. non-goals and what must not change;
3. interface/contract/version and compatibility window;
4. data ownership, source of truth and migration;
5. environment/deployment and rollback;
6. acceptance evidence and who verifies it;
7. order/priority if the request is larger than one milestone.

Use [references/question-protocol.md](references/question-protocol.md) for the
exact `ask` shape, blocking semantics and batch-in-docs pattern. Use
[references/intake-template.md](references/intake-template.md) for the record.

### Step 3: wait, then record

For each answer:

- update the relevant question with `answer` and `resolution`;
- if the decision has long-term consequences, add a decision entry with date,
  owner, context, decision, alternatives, consequences and rollback;
- update PLAN/TODO scope, non-goals and acceptance;
- close the question only after the change is applied.

If `governance.require_intake: true`, the pretool gate refuses a new PLAN
milestone or a new TODO without an answered/closed question to the user in that
repo (or root). That is intentional: it makes "ask first" mechanical.

### Step 4: hand off decided work

A brief to `plan@repo` must contain:

- the user's decision, not just the topic;
- scope and non-goals;
- the contract/version and pinned SHA;
- acceptance and evidence;
- dependencies and blocked items;
- links to the question/decision IDs.

Do not hand off work with "先做，遇到问题再问". That is the failure mode.

## What main may decide alone

- wording and structure of umbrella docs;
- which agent/repo to ask next;
- scheduling and sequencing within already-decided scope;
- whether a question is needed;
- small reversible cleanup that does not change behavior or contracts.

Everything else needs a user-owned answer. When unsure, escalate; the cost of
one question is lower than a rework cycle.

## Anti-patterns

| Anti-pattern | Why it hurts | Do instead |
|---|---|---|
| "我先做一个版本，用户再改" | Code becomes an argument; rework compounds | ask before code |
| One long message with 10 questions | User answers 2, agents treat silence as consent | one decision per `ask`; batch in doc |
| `blocking: no（但阻塞下个 M）` | Tool sees no blocker; work continues | mark `blocking: yes` if it gates work |
| main answers a user-owned question | Decision has no user authority | escalate to user |
| Brief says "按你的理解做" | Each agent invents a different contract | brief contains the decided contract |
| Start implementation to "discover" requirements | Exploration becomes production code | time-box a read-only spike, then ask |

See [references/anti-patterns.md](references/anti-patterns.md) for real examples
and rewrites.

## Main intake checklist

Before writing PLAN/TODO or delegating:

- [ ] `bootstrap(role="main")`, `status`, `next`, `questions`, `inbox` read.
- [ ] received alerts acked before planning.
- [ ] request framed; scope/non-goals written.
- [ ] every unknown listed with an owner.
- [ ] user-owned questions asked one by one and answered.
- [ ] answers applied to docs/decisions and questions closed.
- [ ] brief contains decided scope, contract, acceptance and evidence.
- [ ] no deploy/ssh/deploy-script action is planned outside `ops_request` or
  `incident_open`.
- [ ] deployment handoffs go main -> ops, not through todo/plan loops.

If any box is unchecked, stop and ask. Do not fill the gap with a default.

## References

- [references/decision-ownership.md](references/decision-ownership.md)
- [references/question-protocol.md](references/question-protocol.md)
- [references/intake-template.md](references/intake-template.md)
- [references/anti-patterns.md](references/anti-patterns.md)
