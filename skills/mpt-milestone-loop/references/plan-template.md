# PLAN.md template

The parser needs a title and at least one milestone. Everything else is for
humans and agents. Write this as `<repo>/PLAN.md`, or `<repo>/docs/PLAN.md`
when the repo uses `doc_layout: docs`.

```markdown
# PLAN: <repo> — <phase or theme>

> 版本：vX.Y　日期：YYYY-MM-DD　作者：plan/main
> 程序阶段：P1　状态：草稿 / active
> 事实基准：<FACTS/facts doc>@YYYY-MM-DD
> 契约：<name>@<sha>

## 1. 目标

## 2. 非目标

## 3. 前置条件与依赖

- 契约版本 / pinned SHA：
- 其他仓的依赖：
- 未决问题：

## 4. 不可违反的约束

## 5. 里程碑总览

| M | 名称 | 目标 | 验收 | 依赖 |
|---|---|---|---|---|
| M1 | ... | ... | ... | ... |

## 6. 里程碑详情

### M1 — <name>

- 背景：
- 目标：
- 交付物：
- 非目标：
- 验收标准（可执行）：
  - [ ] ...
- 证据要求：
- 风险 / 回滚：

## 7. 风险与未决问题
```

## Rules

- Milestone ids are `M` + digits (`M1`, `M2`). `M-1`, `M1a`, `M2.1` are not parsed.
- Keep milestones sequential in the plan unless a documented dependency order
  says otherwise.
- Every milestone has executable acceptance; "看起来正常" is not acceptance.
- Reference the contract SHA; do not let each repo invent its own version.
- The PLAN table status is not authoritative; TODO/status tools are.
