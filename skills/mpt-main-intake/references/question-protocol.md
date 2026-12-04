# Question protocol

The dashboard relays messages; the question board is the durable record.

## One ask, one decision

The notification path is intentionally one question per `ask`:

```text
ask(
  to="user",
  blocking=true,
  context="M2 是否允许修改共享 framework 文件？",
  options=["A: 允许最小增量（推荐）", "B: 复制独立宿主", "C: 不改宿主"],
  recommendation="A：钩子有默认实现，CB 行为不变，返工最小。"
)
```

Why one at a time: the user can answer one decision without writing an essay;
the resolution is unambiguous; an unanswered question is visibly open.

## Batch questions belong in the document

If there are 8 independent questions, write them to the question board or an
intake document, then ask the decisions one by one. Do not put 8 questions in
one notification and call it done.

The board entry should look like:

```markdown
## Q-ops-001 [open] to: user
- from: main
- date: 2026-12-04
- blocking: yes
- context: ...
- options:
  - A: ...
  - B: ...
- recommendation: A
- answer:
- resolution:
```

## Blocking semantics

- `blocking: yes` means the implementer stops; the workflow may refuse writes.
- `blocking: no` means work can continue, but the assumption must be recorded.
- Never write `blocking: no（但阻塞下个 M）`. If it gates future work, it is
  blocking for that work; set it, or split it into a blocking question for the
  later milestone.
- A blocking question should have an owner and an explicit stop condition.

## Closing

Close only after applying the answer:

1. write the answer and the resolution;
2. update PLAN/TODO or the decision record;
3. tell the affected agents;
4. close with `close(id, resolution=...)`.

A closed question with no resolution is a lie. An answered question that is
never applied and closed is a future contradiction.

## What not to ask

- facts already in `status`, `next`, PLAN, TODO, decisions or code;
- questions whose options are indistinguishable;
- "要不要继续？" without describing the choice;
- a question that main will answer itself.
