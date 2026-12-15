# TODO-M3: Orca-first 投递

> 对应 PLAN：PLAN.md §6 M3　状态：待验收
> 决策引用：D-0001　前置：M1、M2
> 执行者：todo/plan　验收：main/user
>
> 注意：本仓库尚未初始化 `.workflow`；本文件是计划/验收合同，正式
> `milestone_claim/complete/accept` 与 `evidence_run` 需在初始化后执行。

## 0. 边界

- 做什么：发送前解析 live mailbox；dead dispatch 回退 terminal/chat；非 blocking 用 status；receipt 记录 stored/held/failed；失败回退与重试重新解析；reply 只对 question/handoff。
- 不做什么：不改 worker-release/keep_open（M4）；不改多机器 `--on`（M5）；不改变消息 JSON 文件布局。
- 禁止改动：`messages.ts` 的 alert-only/ACL/幂等语义。

### 0.1 影响文件

- **影响文件**：
  - `src/core/workflow.ts`
  - `src/core/messages.ts`
  - `src/mcp/server.ts`
  - `src/web/public/index.html`
  - `tests/orca.test.ts`
  - `README.md`
  - `README.zh-CN.md`
  - `docs/architecture.md`
  - `CHANGELOG.md`
  - `PLAN.md`
  - `TODO-M3.md`

## 1. 任务

- T1：`dispatchLiveness()` 用 `worker-show` 判断 live/dead/unknown，5 秒缓存；`mailboxFor()` 优先 live dispatch，否则回退 binding.mailbox（term/chat）。
- T2：`deliverMessage()` 发送失败且目标是 dispatch 时，自动回退 terminal/chat mailbox；记录 `fallback_from` 和首次失败原因。
- T3：消息类型策略：blocking → question（或 `orca.mail.type`）；非 blocking → status；显式 handoff ref → handoff；escalation 保持。
- T4：`DeliveryRecord` 增加 `held` / `receipt` / `fallback_from`；解析 `recipient_delivery_held` 等 receipt。
- T5：`replyDelivery()` 只对 question/handoff 回复；status 不自动 reply。
- T6：`send_message` 输出区分 stored/held/失败/回退；dashboard badge 显示“已入队”和回退来源。
- T7：fake Orca 增加 live/dead dispatch、dispatch 发送失败、held receipt；补 4 个投递测试。

## 2. 测试计划

- **测试命令**：`npm test`
- **回归命令**：`npm test`
- 额外：`npm run typecheck`、`npm run typecheck:tests`、`npm run lint`、`npm run build`。

## 3. 验收标准

- [ ] dead dispatch + 可用 term mailbox：直接发 term，记录 delivered，类型为 status。
- [ ] live dispatch：发 dispatch，blocking 用 question。
- [ ] dispatch 发送失败：回退 term 成功，记录 `fallback_from` 和首次 `dispatch_inactive` 原因。
- [ ] held receipt：记录 `held=true`、`receipt=held`；status 消息 ack 不触发 Orca reply。
- [ ] `deliverPending` 每次重试重新解析 mailbox，dead dispatch 不会再连续失败 3 次后放弃。
- [ ] dashboard/send_message 不把 held 说成“已送达”。
- [ ] `npm test`、`typecheck`、`lint` 通过。
- [ ] 无越界文件（仅影响文件清单内的文件）。

## 4. 证据要求

```text
evidence_run(command="npm test")
evidence_run(command="npm run typecheck")
evidence_run(command="npm run lint")
```

## 4.1 实现记录（手动，等待验收）

- `mailboxFor()` 返回 dispatch/terminal/chat + mailbox；dead dispatch 直接回退。
- `deliverMessage()` 支持 dispatch 失败后 term 回退，保留首次错误。
- 消息类型改为 blocking=question、非 blocking=status、handoff ref=handoff、escalation=escalation。
- `DeliveryRecord` 新增 `held` / `receipt` / `fallback_from`；dashboard badge 显示“已入队”和回退。
- `replyDelivery()` 只回复 question/handoff。
- fake Orca 支持 `FAKE_LIVE_DISPATCH`、`FAKE_FAIL_DISPATCH`、`FAKE_SEND_HELD`。
- `npm run typecheck` / `typecheck:tests` / `lint` / `build` / `schemas:check` 通过。
- `MPT_NO_ORCA=1 npm test`：284 tests，284 pass，0 fail（M3 新增 4 个测试）。

## 5. 兼容性与回滚

- 行为变化：非 blocking alert 从 question 改为 status（不再唤醒/要求 reply）；dead dispatch 自动回退 terminal；失败重试会重新解析 mailbox。
- 回滚：恢复 `deliverMessage` 的 dispatch-only 解析和 non-blocking question；不影响已存储消息。

## 6. 提交与交付

- 通过 `commit_request(files=[...])` 请求，main 自批或 user 例外批准；不 push。
- 文档与 CHANGELOG 一并提交。
