# Intake record template

Use this before a new program, repo, contract, milestone or large change. Keep
it short enough to review; link to detail instead of copying it.

```markdown
# Intake: <topic>

> 日期：YYYY-MM-DD　main：<session>　状态：draft / decided / blocked
> 关联：D-...、Q-...、PLAN-...

## 1. Request

- 用户原话/目标：
- 期望结果：
- 为什么现在做：

## 2. Scope

- In scope：
- Out of scope（明确不做）：
- 受影响 repo / interface / data：
- 现有决定和问题：

## 3. Facts

| Fact | Value | Source | Verified at |
|---|---|---|---|
| ... | ... | ... | ... |

## 4. Unknowns and questions

| ID | Question | Owner | Blocking | Options | Recommendation | Status |
|---|---|---|---|---|---|---|
| Q1 | ... | user | yes | A/B | A | open |

## 5. User decisions

- D-...：<decision>（用户确认，日期）
- 未回答的问题：<list>；未回答前不开始 PLAN/TODO/代码

## 6. Acceptance

- 可执行验收项：
- 证据来源（test/build/QA/ops）：
- 谁验收：

## 7. Rollback

- 回滚方式：
- 数据/配置备份：
- 窗口：

## 8. Handoff

- 给 plan@repo 的已决定范围：
- 不能改的契约/文件：
- 依赖和阻塞：
```

## Rules

- Every row in "Unknowns" has an owner. `user` means main may not answer it.
- A decision without a user confirmation stays in "open".
- The handoff contains decisions, not "figure it out".
- If `governance.require_intake` is on, a new PLAN milestone/TODO is refused
  until an answered/closed user question exists.
