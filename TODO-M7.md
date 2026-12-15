# TODO-M7: 并行 ops（多 ops worker + 资源确认并行）

> 对应 PLAN：PLAN.md §6 M7　状态：待验收
> 决策引用：D-0003　前置：无
> 执行者：todo/plan　验收：main/user
>
> 注意：本仓库尚未初始化 `.workflow`，本文件是计划/验收合同；正式
> `milestone_claim/complete/accept` 与 `evidence_run` 需在初始化后执行。

## 0. 边界

- 做什么：多个 ops worker 按 milestone/run 并行；`ops_request` 支持 `resources` 资源键；活跃 ops 资源重叠时默认拒绝，main 确认可并行并记录理由后放行；单项审批 + 并行 apply。
- 不做什么：不为 ops 仓引入 git worktree lane；不合并审批；不加全局 ops 队列/并发上限；不改变 ops 仓/角色的既有权限边界。
- 冲突语义：`target` 始终是资源键之一；额外 `resources` 可声明主机/服务/端口等；资源键大小写不敏感、去重；活跃 = 已批准待执行或执行中。

### 0.1 影响文件

- **影响文件**：
  - `src/core/ops.ts`
  - `src/core/workflow.ts`
  - `src/core/hooks.ts`
  - `src/core/actors.ts`
  - `src/mcp/server.ts`
  - `src/web/server.ts`
  - `src/web/public/index.html`
  - `src/cli.ts`
  - `schemas/mcp-tools.json`
  - `tests/ops.test.ts`
  - `tests/ops-role.test.ts`
  - `tests/hooks.test.ts`
  - `tests/contract.test.ts`
  - `docs/decisions/D-0003-parallel-ops.md`
  - `docs/ops.md`
  - `docs/architecture.md`
  - `docs/design-1.0-contract.md`
  - `README.md`
  - `README.zh-CN.md`
  - `CHANGELOG.md`
  - `PLAN.md`
  - `TODO-M7.md`

## 1. 任务

- T1：`ops.ts` 资源归一化/重叠/活跃/并行确认 helper，内容哈希包含 resources（兼容旧记录）。
- T2：`requestOps` 接收并校验 resources；`approveOps` 冲突检查 + `confirm_parallel`/`parallel_reason` 记录；`approveOpsMany` 透传；`applyOps` 启动前冲突重检；`ops-state` 短锁串行化状态变更。
- T3：ops 并行 worker 身份 `ops@repo/Mn`：bootstrap、hook lease、commit 校验、agent_stop、spawn 冲突检查与 brief；ops 消息/问答应指向 run。
- T4：MCP `ops_request(resources)`、`ops_approve(confirm_parallel, parallel_reason)`、`ops_approvals` 资源/冲突展示；CLI `ops-list`/`ops-approve` 与看板 API/UI。
- T5：测试与文档（D-0003、ops/architecture/contract/README/CHANGELOG）。

## 2. 测试计划

- **测试命令**：`npm test`
- 额外：`npm run typecheck`、`npm run typecheck:tests`、`npm run lint`、`npm run build`、`npm run schemas:check`。

## 3. 验收标准

- [ ] 同一 ops 仓可绑定 `ops@repo/M1`、`ops@repo/M2` 两个并行 ops run 身份。
- [ ] `ops_request(resources)` 默认包含 target；资源键大小写不敏感、去重，并进入审批内容哈希。
- [ ] 资源重叠的活跃 ops 默认拒绝批准；`confirm_parallel=true` 且带 `parallel_reason` 时记录确认并放行。
- [ ] 未确认的并发重叠在 `ops_apply` 被拒绝；已确认或资源不重叠的批准可并行执行。
- [ ] `ops-list`/`ops_approvals`/看板显示资源与冲突；CLI 支持 `--confirm-parallel`/`--parallel-reason`。
- [ ] `npm test`、`npm run typecheck`、`npm run lint`、`npm run schemas:check` 通过。

## 4. 证据要求

```text
evidence_run(command="npm test")
evidence_run(command="npm run typecheck")
evidence_run(command="npm run lint")
```

## 4.1 实现记录（手动，等待验收）

- `npm run typecheck`：通过。
- `npm run typecheck:tests`：通过。
- `npm run lint`：通过（Biome，70 files；仅依赖升级带来的 schema info）。
- `npm run build`：通过。
- `npm run schemas:check`：42 tools，up to date（`ops_request` 增加 `resources`，`ops_approve` 增加 `confirm_parallel`/`parallel_reason`，均为可选加法字段）。
- `MPT_NO_ORCA=1 npm test`：307 tests，307 pass，0 fail。
- 覆盖：资源默认/归一化/哈希；重叠批准默认拒绝与确认放行；apply 前冲突重检；不重叠并行 apply；ops run 身份 `ops@ops/M1`/`M2`；CLI `--confirm-parallel`；hook 对 ops run lane 的兼容。

## 5. 兼容性与回滚

- 新增可选字段属于 MCP 契约的加法变更；旧 approval 记录无 resources 时回退 `[target]`，哈希保持兼容。
- 行为变化：同一 target 的多个待批准 ops 现在需要显式并行确认或等前一个结束。回滚需要移除资源冲突门禁代码。
- 兼容性：未绑定 milestone 的 ops spawn 仍走旧的单 worker `ops@repo`。

## 6. 提交与交付

- 通过 `commit_request(files=[...])` 请求，main 自批或 user 例外批准；不 push。
