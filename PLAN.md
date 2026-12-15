# PLAN: mpt-workflow — Orca-first reliability hardening

> 版本：v1　日期：2026-12-11　作者：main
> 决策：`docs/decisions/D-0001-orca-first.md`
> 目标形态：Orca 是控制面与主通道；mpt 是 Markdown 状态面、审计与离线兜底。
> 事实基准：trade_system 2026-11-27 ~ 2026-12-11 的只读运行数据。

## 1. 目标

1. 严格 `main -> plan -> todo`：消息、问题、spawn/stop、直接 Orca CLI 都按阶梯执行。
2. Orca 为主投递：投递前解析 live mailbox，类型语义正确，记录 stored/held/failed，失败回退与升级。
3. worker 生命周期可回收：plan/ops 长驻，todo 按里程碑长驻，test 一次性；失败 worker 进入 lane/status/next 并 release。
4. main 承担绝大多数批准；user 只处理显式例外。
5. 多机器：控制主机 + 共享工作区；远程 Orca host 只跑 lane worker。

## 2. 非目标

- 不引入状态数据库；Markdown + git 仍是唯一事实源。
- 不做独立 clone 的联邦 mpt 状态（需要远程 state API，单独立项）。
- 不改变 1.0 冻结的 MCP 工具名/输入字段；只做加法。
- 不自动 push、不自动部署、不自动合并。

## 3. 前置条件与依赖

- Orca 1.4.304+（`worker-release`、`worker-read`、`worktree set`、`--on`）。
- 现有 `npm test` / `typecheck` / `lint` / `schemas:check` 保持绿。
- trade_system 无需立即改配置：Orca 启用时 strict 成为默认；`orca.hierarchy:
  legacy` 是显式退出。

## 4. 不可违反的约束

- `test` 只写测试；`todo` 不自验；`plan` 验收；`main` 审批。
- 不向 user 发消息；user 只看看板/问题。
- 不绕过审批执行 commit/ops；不 force push。
- 任何 Orca 失败都必须落盘并可恢复，不能依赖“进程还活着”。

## 5. 里程碑总览

| M | 名称 | 目标 | 验收 | 依赖 |
|---|---|---|---|---|
| M1 | 严格阶梯与 Orca CLI 边界 | strict 默认、消息/问题阶梯、直接 Orca 变更受限、main 审批指引 | 阶梯测试绿；direct Orca send 除 worker_done 外被拒；next 指向 main | — |
| M2 | `next` 与里程碑语义 | 乱序计划下按 active 优先、PLAN 序；status 摘要化 | console/factor-research 场景 fixture 通过；next 不再隐藏活跃里程碑 | M1 |
| M3 | Orca-first 投递 | liveness mailbox + term 回退、type 策略、receipt、重试 | 22 条历史失败 fixture 最终失败 0；held 可见 | M1 |
| M4 | worker 生命周期与回收 | 混合 keep_open、worker-release、reconcile、状态可见 | failed worker → lane stale + next + alert + release；reclaimable 0 | M3 |
| M5 | 多机器与状态治理 | environment/host、`--on`、共享根校验、GC/reconcile | paired fixture 邮件/worker 可用；root 不一致 doctor 报错；GC 生效 | M4 |
| M6 | 异构 agent 协作 | Codex main / Claude Code / dsh 开发：按角色 agent 映射、AGENTS.md、agent-setup MCP 片段、Orca 会话 key | 映射/指南/片段/会话 key 测试绿；文档写明无 hook 边界 | — |
| M7 | 并行 ops | 多 ops worker（按 run/milestone）；resources 资源键冲突检测；main 显式确认并行；单项审批并行 apply | 冲突默认拒绝/确认放行/并行 apply 测试绿；ops 多 run 身份可用 | — |

## 6. 里程碑详情

### M1 — 严格阶梯与 Orca CLI 边界

- 背景：Orca 启用时 strict 被静默关闭；96 条 `todo -> main` 非 blocking 消息；agent 可直接用 `orca` CLI 绕过 mpt ACL。
- 目标：
  - Orca 启用时 `hierarchy` 默认 `strict`；`legacy` 只能显式选择。
  - `send_message`/`ask` 按阶梯执行；仅 blocking/incident 允许 `todo/test -> main`。
  - agent Bash 与 `evidence_run` 拒绝 direct Orca 变更；只允许 `worker_done`、reply/check/read。
  - `next` 对 pending commit 推荐 `main`，`user` 作为例外。
- 交付物：代码、测试、文档、D-0001、本 PLAN/TODO-M1。
- 验收标准（可执行）：
  - [ ] `npm test` 通过（含新增 strict/Orca guard 测试）。
  - [ ] `npm run typecheck` / `npm run lint` 通过。
  - [ ] strict fixture：todo→main alert 被拒；blocking/incident 放行；todo→plan 放行。
  - [ ] hook fixture：`orca orchestration send --type question` 被拒；`--type worker_done` 放行；worker-start/worktree create/repo add 被拒。
  - [ ] `next` 在 accepted 后给出 actor=main。
- 证据要求：`npm test`、`npm run typecheck`、`npm run lint`。
- 风险/回滚：strict 默认可能拒绝现有直达 main 的消息；`orca.hierarchy: legacy` 可回退。

### M2 — `next` 与里程碑语义

- 背景：`currentMilestone` 取最小未验收 M；console M9 隐藏 M23/M21/M22/M26-M29，factor-research M8 backlog 隐藏 M18/M25。
- 目标：active 优先（implementing/review/rejected/todo_ready），再按 PLAN 行序；无 TODO 的 planned 不抢占当前；status 默认摘要，`full=true` 展开。
- 验收：fixture 复刻 console/factor-research PLAN；active 里程碑全部出现在 next；status 只展开活跃/当前。
- 证据：新增 next/status 测试；`npm test`。

### M3 — Orca-first 投递

- 背景：22/564 最终失败；15 条发往过期 dispatch；22/22 有 term mailbox；全部 question。
- 目标：发送前解析 live mailbox；dispatch 不 live 回退 term；blocking=question、非 blocking=status、handoff=handoff；receipt 记录 stored/held/failed/replied；失败重试重新解析，3 次后升级。
- 验收：用真实 22 条失败记录做 fixture，最终失败 0；held 在 status/inbox 可见；不再向 dead dispatch 发 question。
- 证据：投递单元测试 + fixture；`npm test`。

### M4 — worker 生命周期与回收

- 背景：17 failed worker、16 reclaimable、33 attention；mpt 从不 worker-release；failed 不进入 lane/status/next。
- 目标：plan/ops keep_open=true；todo 长驻；test 一次性；stop/release/lane_release 调用 worker-release；status/next/agent_status/dashboard/doctor 显示 liveness/attention/lastError/next；失败告警 parent。
- 验收：fixture failed worker → lane stale + next 动作 + alert + release；reconcile 后 reclaimable 0。
- 证据：orca 生命周期测试；`npm test`。

### M5 — 多机器与状态治理

- 背景：需要 paired server；当前只支持 `--environment`；binding/reservation/outbox/lane 无 GC。
- 目标：binding/lane 增加 environment/host；邮件用 `--on`，worker 命令按 Orca 语义；doctor 校验共享根（program hash、`.mpt-root`、HEAD）；GC/reconcile 清理 dead binding、unclaimed reservation、旧 outbox、released lane。
- 验收：paired fixture 邮件与 worker 命令可用；root 不一致 doctor 报错；GC dry-run/apply 测试。
- 证据：paired/GC 测试；`npm test`。

### M6 — 异构 agent 协作

- 背景：Orca 已能启动 Claude Code / Codex / dsh；mpt 的接入文件和指令只覆盖
  Claude Code，非 Claude 会话也没有稳定会话 key 让 pre-commit 解析角色。
- 决策：`docs/decisions/D-0002-heterogeneous-agents.md`。
- 目标：
  - `orca.spawn.agents` 按角色映射 Orca agent id；`agent_spawn(agent=...)` 单次覆盖；
    `orca.spawn.agent` 保留兜底。
  - `init` / lane worktree 生成 managed `AGENTS.md`；`mpt-workflow agent-setup`
    打印 Codex/dsh 的用户级 MCP 注册命令/片段（不修改全局配置）。
  - Orca 终端/pane 环境变量作为非 Claude 会话的稳定 key，供 bootstrap 和
    pre-commit 角色 lease 使用。
  - 文档明确无 hook 时的强制边界（MCP ACL + git pre-commit + 审批快照）。
- 验收标准（可执行）：
  - [ ] 配置归一化/保存/覆盖顺序测试通过。
  - [ ] init/prepareWorktree 生成 `AGENTS.md`，保留既有内容，不污染 git status。
  - [ ] `agent-setup` 输出含 Codex 命令、dsh patch 和角色映射。
  - [ ] Orca 环境变量可在没有 Claude session id 时解析角色 lease，pre-commit 正确拦截越界文件。
  - [ ] `npm test`、`npm run typecheck`、`npm run lint` 通过。
- 证据要求：`npm test`、`npm run typecheck`、`npm run lint`。
- 风险/回滚：新增文件默认在 `.git/info/exclude`；回退时删除 `orca.spawn.agents`、
  `AGENTS.md` 和 `agent-setup` 命令即可，不改变已有 1.0 MCP 契约。

### M7 — 并行 ops

- 背景：开发侧按 repo/milestone 并行很流畅，但 ops 侧单 actor、无资源冲突模型，
  部署/检查只能串行，成为瓶颈。
- 决策：`docs/decisions/D-0003-parallel-ops.md`。
- 目标：
  - `agent_spawn(role="ops", milestone="Mn")` 使用 `ops@repo/Mn` 作为并行 run 身份；
    不同 milestone 可同时运行；未给 milestone 保持旧单 worker 行为。
  - `ops_request(resources)` 声明资源键（默认并始终包含 target）；活跃 ops 资源重叠时
    默认拒绝批准；main/user 用 `confirm_parallel=true + parallel_reason` 显式确认并记录。
  - `ops_apply` 启动前重检活跃/执行中冲突；已确认或资源不重叠的批准可并行执行。
  - `ops_approvals`/`ops-list`/看板展示资源与冲突；CLI/MCP/看板支持确认字段。
- 验收标准（可执行）：
  - [ ] 多 ops run（M1/M2）可并行 bootstrap 为不同 actor。
  - [ ] 资源默认/归一化/内容哈希测试通过。
  - [ ] 重叠批准默认拒绝，确认后记录并放行；apply 对未确认并发拒绝。
  - [ ] 不重叠或已确认的 ops 可并行 apply。
  - [ ] `npm test`、`npm run typecheck`、`npm run lint`、`npm run schemas:check` 通过。
- 证据要求：`npm test`、`npm run typecheck`、`npm run lint`。
- 风险/回滚：同 target 连续批准需要显式并行确认或取消旧请求；旧 approval 无 resources 回退 target。

## 7. 风险与未决问题

- strict 默认会让现有 Orca 工作区的直达 main 消息被拒；需要 agent 习惯 plan 路由，或显式 legacy。
- 共享工作区要求所有机器同一绝对路径；独立 clone 未支持。
- main 自批范围需要 `governance.require_user_approval` 细化（M4/M5）。
- Orca 版本升级可能改变 JSON 字段；`doctor` 需要 capability 检查。
