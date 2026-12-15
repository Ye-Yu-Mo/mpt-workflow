# TODO-M5: 多机器与状态治理

> 对应 PLAN：PLAN.md §6 M5　状态：待验收
> 决策引用：D-0001　前置：M1–M4
> 执行者：todo/plan　验收：main/user
>
> 注意：本仓库尚未初始化 `.workflow`；本文件是计划/验收合同，正式
> `milestone_claim/complete/accept` 与 `evidence_run` 需在初始化后执行。

## 0. 边界

- 做什么：按仓库映射 Orca environment；lane/binding/reservation 记录 environment；邮件用 `--on`，worktree 命令用 `--environment`；远程 lane 用 `worker-show --on` 读取 liveness；GC 清理终态 Orca 状态。
- 不做什么：不做独立 clone 的联邦状态/远程 state API；不改变 Markdown 单一事实源；不自动跨机器复制 git 对象。
- 前置假设：单控制主机 + 同一绝对路径的共享工作区；远程主机只跑 lane worker。

### 0.1 影响文件

- **影响文件**：
  - `src/core/types.ts`
  - `src/core/config.ts`
  - `src/core/orca.ts`
  - `src/core/workflow.ts`
  - `src/core/init.ts`
  - `src/core/gc.ts`
  - `src/mcp/server.ts`
  - `tests/orca.test.ts`
  - `tests/gc.test.ts`
  - `tests/contract.test.ts`
  - `schemas/mcp-tools.json`
  - `README.md`
  - `README.zh-CN.md`
  - `docs/architecture.md`
  - `docs/design-1.0-contract.md`
  - `CHANGELOG.md`
  - `PLAN.md`
  - `TODO-M5.md`

## 1. 任务

- T1：`OrcaConfig.hosts` 按仓库映射 environment；`LaneState`/`AgentBinding`/`Reservation`/lane pointer 记录 environment。
- T2：`agent_spawn` 解析 `environment`：显式参数 > `orca.hosts[repo]` > `orca.environment` > `local`；传给 worktree create、reservation、lane、worker-start。
- T3：`bootstrap` 继承 reservation/lane/config 的 environment 并写入 binding；`agent_status` 显示 `env=`。
- T4：`sendOrcaMail` 对非 local 用 `--on`；worktree/repo 用 `--environment`；worker-start/stop/release/show 对非 local 用 `--on`；远程 lane 的 liveness 用 `worker-show --on`。
- T5：`gc` 增加 Orca 组：终态旧 binding、未 claim 旧 reservation、旧 outbox、released/failed 旧 lane；`--apply` 重写 agents.json 并删除对应文件。
- T6：文档写明“单控制主机 + 共享工作区”模型与独立 clone 的限制；契约表增加 `orca.hosts` 和 `agent_spawn.environment`。
- T7：fake Orca 支持 environment 参数；补多机器和 GC 测试。

## 2. 测试计划

- **测试命令**：`npm test`
- **回归命令**：`npm test`
- 额外：`npm run typecheck`、`npm run typecheck:tests`、`npm run lint`、`npm run build`、`npm run schemas:check`。

## 3. 验收标准

- [ ] `agent_spawn(environment="vps-1")`：lane/reservation 记录 environment；worktree create 带 `--environment vps-1`；worker-start 带 `--on vps-1`。
- [ ] binding environment 为非 local 时，邮件发送带 `--on vps-1` 且不带 `--environment local`。
- [ ] `agent_stop`/`lane_release` 的 worker-stop/release 带 `--on vps-1`。
- [ ] `agent_status(refresh=true)` 对远程 lane 用 `worker-show --on` 获取 liveness/attention。
- [ ] `gc` dry-run 报告旧 binding/reservation/outbox/lane；`--apply` 只删除旧项并保留 live/新项。
- [ ] 契约表允许 `orca.hosts` 和 `agent_spawn.environment`；`schemas:check` 通过。
- [ ] `npm test`、`typecheck`、`lint` 通过。
- [ ] 无越界文件（仅影响文件清单内的文件）。

## 4. 证据要求

```text
evidence_run(command="npm test")
evidence_run(command="npm run typecheck")
evidence_run(command="npm run lint")
```

## 4.1 实现记录（手动，等待验收）

- `orca.hosts` 映射 + `LaneState/AgentBinding/Reservation/lane pointer` 的 environment。
- `spawnAgent` 解析并传递 environment；bootstrap 继承；`agent_status` 显示 `env=`。
- 邮件非 local 用 `--on`；worktree/repo 用 `--environment`；worker 命令非 local 用 `--on`；远程 lane liveness 用 `worker-show --on`。
- `gc` 新增 Orca 组：终态旧 binding、未 claim 旧 reservation、旧 outbox、released/failed 旧 lane；apply 重写 agents.json。
- fake Orca 的 environment 流程与 GC 测试；多机器环境流测试。
- `npm run typecheck` / `typecheck:tests` / `lint` / `build` / `schemas:check` 通过。
- `MPT_NO_ORCA=1 npm test`：287 tests，287 pass，0 fail（M5 新增 2 个测试）。

## 5. 兼容性与回滚

- 行为变化：非 local environment 的邮件/worker 命令改用 `--on`；GC 会清理旧的 Orca 运行态。
- 回滚：移除 `orca.hosts` 即回到 `orca.environment`/local；GC 仍可用 `--older-than` 控制；不会删除 live binding 或 open lane。

## 6. 提交与交付

- 通过 `commit_request(files=[...])` 请求，main 自批或 user 例外批准；不 push。
- 文档与 CHANGELOG 一并提交。
