# TODO-M4: worker 生命周期与回收

> 对应 PLAN：PLAN.md §6 M4　状态：待验收
> 决策引用：D-0001　前置：M1、M2、M3
> 执行者：todo/plan　验收：main/user
>
> 注意：本仓库尚未初始化 `.workflow`；本文件是计划/验收合同，正式
> `milestone_claim/complete/accept` 与 `evidence_run` 需在初始化后执行。

## 0. 边界

- 做什么：混合 keep_open；worker-release；`agent_status(reconcile=true)` 对账 worker 状态；失败告警 parent；TDD todo 长驻后 commit 指令改为 message；doctor 汇总 attention。
- 不做什么：不改多机器 `--on`（M5）；不改消息投递（M3）；不自动删除 failed lane 的 worktree。
- 禁止改动：`lane_merge` 的回归门禁；`milestone_accept` 的权限。

### 0.1 影响文件

- **影响文件**：
  - `src/core/workflow.ts`
  - `src/mcp/server.ts`
  - `src/cli.ts`
  - `tests/orca.test.ts`
  - `tests/contract.test.ts`
  - `schemas/mcp-tools.json`
  - `README.md`
  - `README.zh-CN.md`
  - `docs/architecture.md`
  - `docs/design-1.0-contract.md`
  - `skills/mpt-orca-orchestration/SKILL.md`
  - `CHANGELOG.md`
  - `PLAN.md`
  - `TODO-M4.md`

## 1. 任务

- T1：混合生命周期：plan/ops/todo 默认 `--keep-open`；test 默认释放；`spawn.keep_open` 可显式覆盖非 test。
- T2：TDD green 的 todo 不再 worker_done；plan accept 后把 lane `tdd_phase` 置为 `commit`，`next` 提示 plan 用 `send_message` 让现有 todo commit，而不是 spawn；主审批仍由 main 负责。
- T3：`agent_stop` 成功后调用 `worker-release`；worker 已 settled 时也 release 并标记 stopped。
- T4：`lane_release` 在删除 worktree 前 release worker；复用 lane 前 release 已死的旧 worker。
- T5：`agent_status(refresh=true)` 显示 worker state/liveness/attention/next；`agent_status(reconcile=true)` 把 failed/stopped worker 写回 lane、告警 parent、release settled worker。
- T6：`doctor` 汇总 attention/failed/reclaimable worker，并提示 reconcile。
- T7：fake Orca 支持可配置 `worker-list` 和 `worker-release`；补 reconcile 测试。

## 2. 测试计划

- **测试命令**：`npm test`
- **回归命令**：`npm test`
- 额外：`npm run typecheck`、`npm run typecheck:tests`、`npm run lint`、`npm run build`、`npm run schemas:check`。

## 3. 验收标准

- [ ] `agent_spawn(todo)` 的 worker-start 带 `--keep-open`；`agent_stop` 调用 `worker-release`。
- [ ] TDD accept 后 `next` 给出“请 todo 提交”，不再要求 spawn 新 commit worker。
- [ ] `lane_release` 在 `worktree rm` 前调用 `worker-release`。
- [ ] `agent_status(reconcile=true)`：fake failed worker → lane `failed`、parent 收到 alert、worker-release 被调用。
- [ ] `doctor` 在存在 attention/failed/reclaimable worker 时给出 WARN 和 reconcile 提示。
- [ ] `agent_status` 契约新增可选 `reconcile`；`schemas:check` 通过。
- [ ] `npm test`、`typecheck`、`lint` 通过。
- [ ] 无越界文件（仅影响文件清单内的文件）。

## 4. 证据要求

```text
evidence_run(command="npm test")
evidence_run(command="npm run typecheck")
evidence_run(command="npm run lint")
```

## 4.1 实现记录（手动，等待验收）

- `keep_open` 默认：test=false；plan/ops/todo=true（`spawn.keep_open` 可覆盖）。
- TDD green brief 改为等待 plan；accept 设置 lane `tdd_phase=commit`；`next` 提示 plan 通知现有 todo commit；主审批仍为 main。
- `agent_stop`/`lane_release`/lane 复用前调用 `worker-release`；settled worker 也 release。
- `agent_status(refresh/reconcile)` 显示 attention/lastError/next；reconcile 写回 lane、告警 parent、release。
- `doctor` 汇总 worker attention/failed/reclaimable。
- fake Orca 支持 `FAKE_WORKERS` 和 `worker-release`；新增 reconcile 测试。
- `npm run typecheck` / `typecheck:tests` / `lint` / `build` / `schemas:check` 通过。
- `MPT_NO_ORCA=1 npm test`：285 tests，285 pass，0 fail（M4 新增 1 个 reconcile 测试，并扩展 spawn/stop 断言）。

## 5. 兼容性与回滚

- 行为变化：todo 不再默认退出；TDD commit 不再 spawn 新 worker；stop/release 会额外调用 Orca `worker-release`。
- 回滚：设置 `orca.spawn.keep_open: false` 恢复 todo 一次性；恢复 `next` 的 commit spawn 提示；不调用 release。

## 6. 提交与交付

- 通过 `commit_request(files=[...])` 请求，main 自批或 user 例外批准；不 push。
- 文档与 CHANGELOG 一并提交。
