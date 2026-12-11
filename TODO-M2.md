# TODO-M2: next 与里程碑语义

> 对应 PLAN：PLAN.md §6 M2　状态：待验收
> 决策引用：D-0001　前置：M1
> 执行者：todo/plan　验收：main/user
>
> 注意：本仓库尚未初始化 `.workflow`；本文件是计划/验收合同，正式
> `milestone_claim/complete/accept` 与 `evidence_run` 需在初始化后执行。

## 0. 边界

- 做什么：让乱序计划正确工作；`next` 展示所有活跃里程碑；`currentMilestone` 优先活跃工作；pre-commit 用正确的里程碑影响文件；`status` 默认摘要。
- 不做什么：不改变里程碑状态机本身；不强制顺序 claim；不改 Orca 投递（M3）。
- 禁止改动：`docs/design-1.0-contract.md` 的冻结输入字段（本次只新增可选 `status.full`）。

### 0.1 影响文件

- **影响文件**：
  - `src/core/workflow.ts`
  - `src/core/hooks.ts`
  - `src/mcp/server.ts`
  - `src/cli.ts`
  - `tests/core.test.ts`
  - `tests/mcp.test.ts`
  - `tests/hooks.test.ts`
  - `tests/contract.test.ts`
  - `schemas/mcp-tools.json`
  - `README.md`
  - `README.zh-CN.md`
  - `docs/architecture.md`
  - `docs/design-1.0-contract.md`
  - `CHANGELOG.md`
  - `PLAN.md`
  - `TODO-M2.md`

## 1. 任务

- T1：新增 `milestoneWorkRank` / `sortMilestonesForWork` / `pickCurrentMilestone`。优先级：implementing > review > rejected > todo_ready > planned(with TODO) > planned(backlog)，同级别按 PLAN 行序，再按编号。
- T2：`repoState.currentMilestone` 使用 `pickCurrentMilestone`，不再取“编号最小的未完成 M”。
- T3：`nextActions` 列出所有活跃里程碑；TODO-less planned 只在它是当前最佳工作时给“写 TODO”，不能隐藏 implementing/review；pending commit 不再 `continue` 吞掉活跃工作。
- T4：pre-commit 的「影响文件」检查使用 lane 的 milestone；classic 工作区选择覆盖所有 staged 文件的活跃 milestone，找不到才回退 current。
- T5：MCP `status` 默认只展开活跃/未完成；新增可选 `full=true`；CLI `status --full`。已验收/已提交折叠为计数。
- T6：补测试：active 优先、TODO-less planned 不隐藏、多 milestone pre-commit、status 摘要/full、契约表更新。

## 2. 测试计划

- **测试命令**：`npm test`
- **回归命令**：`npm test`
- 额外：`npm run typecheck`、`npm run typecheck:tests`、`npm run lint`、`npm run build`、`npm run schemas:check`。

## 3. 验收标准

- [ ] 一个仓同时有 M1 `待实现` 和 M2 `实现中` 时，current=M2，`next` 同时给出 M2 实现和 M1 claim。
- [ ] 只有 M2 `实现中`、M1 只有 PLAN 行没有 TODO 时，current=M2，`next` 不出现“写 TODO-M1”。
- [ ] M1 `实现中`、M2 `待验收`，staged 文件属于 M2 时，pre-commit 用 M2 的影响文件并通过（旧行为会用 M1 拒绝）。
- [ ] `status` 默认不列出已验收/已提交里程碑；`status(full=true)` 全部列出。
- [ ] MCP 契约表允许 `status.full`；`schemas:check` 通过。
- [ ] `npm test`、`typecheck`、`lint` 通过。
- [ ] 无越界文件（仅影响文件清单内的文件）。

## 4. 证据要求

```text
evidence_run(command="npm test")
evidence_run(command="npm run typecheck")
evidence_run(command="npm run lint")
```

## 4.1 实现记录（手动，等待验收）

- 新增 `milestoneWorkRank` / `sortMilestonesForWork` / `pickCurrentMilestone`。
- `currentMilestone` 改为活跃优先 + PLAN 序。
- `next` 遍历所有非 lane 的未完成里程碑；pending commit 不再提前 `continue`。
- pre-commit 的 `scopeMilestone()` 支持 lane 和“覆盖 staged 文件”的 milestone。
- MCP `status` 增加 `full`；CLI `status --full`；schema 已重新生成。
- `npm run typecheck` / `typecheck:tests` / `lint` / `build` / `schemas:check` 通过。
- `MPT_NO_ORCA=1 npm test`：280 tests，280 pass，0 fail（M2 新增 4 个测试）。

## 5. 兼容性与回滚

- 行为变化：`currentMilestone`/`next`/pre-commit 的选择更符合乱序计划。`status` 默认输出更短；需要全量时用 `full=true`/`--full`。
- 回滚：恢复 `repoState.currentMilestone` 的旧选择与 `statusText` 全量输出；不影响数据。

## 6. 提交与交付

- 通过 `commit_request(files=[...])` 请求，main 自批或 user 例外批准；不 push。
- 文档与 CHANGELOG 一并提交。
