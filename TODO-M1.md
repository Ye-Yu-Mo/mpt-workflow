# TODO-M1: 严格阶梯与 Orca CLI 边界

> 对应 PLAN：PLAN.md §6 M1　状态：待验收
> 决策引用：D-0001　前置：无
> 执行者：todo/plan　验收：main/user
>
> 注意：本仓库尚未初始化 `.workflow`，本文件是计划/验收合同；正式
> `milestone_claim/complete/accept` 与 `evidence_run` 需在初始化后执行。下面的
> “实现记录”是手动验证结果，不是 mpt 自动证据。

## 0. 边界

- 做什么：Orca 启用时 strict 成为默认；消息/问题按 main→plan→todo 执行；agent Bash/evidence_run 拒绝 direct Orca 变更；next 对 pending commit 推荐 main。
- 不做什么：不改投递重试/worker-release（M3/M4）；不改 next 的里程碑排序（M2）；不做多机器（M5）。
- 禁止改动：`src/core/workflow.ts` 的里程碑状态机语义；`docs/design-1.0-contract.md` 的冻结输入字段。

### 0.1 影响文件

- **影响文件**：
  - `src/core/config.ts`
  - `src/core/command-guard.ts`
  - `src/core/hooks.ts`
  - `src/core/workflow.ts`
  - `src/core/types.ts`
  - `src/mcp/server.ts`
  - `tests/command-guard.test.ts`
  - `tests/hooks.test.ts`
  - `tests/messages.test.ts`
  - `tests/core.test.ts`
  - `skills/mpt-main-intake/SKILL.md`
  - `skills/mpt-milestone-loop/SKILL.md`
  - `skills/mpt-orca-orchestration/SKILL.md`
  - `README.md`
  - `README.zh-CN.md`
  - `docs/architecture.md`
  - `docs/design-1.0-contract.md`
  - `docs/decisions/D-0001-orca-first.md`
  - `PLAN.md`
  - `TODO-M1.md`
  - `CHANGELOG.md`

## 1. 任务

- T1：在 `Workflow` 增加有效层级判断。Orca 启用时 `hierarchy` 默认 `strict`；`orca.hierarchy: legacy` 显式回退。`MessageStore.strict` 使用该判断。
- T2：`nextActions` 的 pending commit 动作从 `user` 改为 `main`，detail 说明 user 是例外；保留 `user` 可在看板批准。
- T3：在 `command-guard.ts` 增加 `orcaMutationReason()`：agent 角色只允许 `orca orchestration send --type worker_done`、`reply`、`check`、`worker-show/list/read`、只读查询；拒绝 `send`（其它 type）、`worker-start/stop/release/keep-open`、`worktree create/rm/set`、`repo add`、`agent send`、`terminal send`。
- T4：`hooks.ts` 的 Bash guard 与 `Workflow.runEvidence` 接入 `orcaMutationReason()`；main/plan/todo/ops/test 均受限，user 不受限。
- T5：`status` 显示有效层级；`doctor` 在 Orca 启用但 legacy 时给 WARN；`ROLE_RULES`/README/architecture 写明 strict 阶梯与 main 审批默认。
- T6：补测试：strict ACL、Orca guard、next actor main、hierarchy 默认。

## 2. 测试计划

- **测试命令**：`npm test`
- **回归命令**：`npm test`
- 额外：`npm run typecheck`、`npm run typecheck:tests`、`npm run lint`、`npm run build`。

## 3. 验收标准

- [ ] Orca 启用且无 `orca:` 配置时，`hierarchyMode()` 为 `strict`，`todo -> main` 非 blocking alert 被拒绝。
- [ ] `todo -> main` 的 blocking 或带 incident/escalation ref 的告警仍放行（窄升级）。
- [ ] `todo -> plan@同仓`、`plan -> main`、`plan -> todo@同仓`、`main -> 任意` 放行。
- [ ] `orca orchestration send --type question` 被 hook 与 evidence_run 拒绝；`--type worker_done` 放行。
- [ ] `orca orchestration worker-start/stop/release`、`orca worktree create/rm/set`、`orca repo add`、`orca agent send`、`orca terminal send` 被拒绝。
- [ ] `orca orchestration check/reply`、`worker-show/list/read`、`orca status` 放行。
- [ ] accepted 后的 `next` 给出 actor=`main`（user 为例外）。
- [ ] `npm test`、`npm run typecheck`、`npm run lint` 通过。
- [ ] 无越界文件（仅影响文件清单内的文件）。

## 4. 证据要求

```text
evidence_run(command="npm test")
evidence_run(command="npm run typecheck")
evidence_run(command="npm run lint")
```

## 4.1 实现记录（手动，等待验收）

- `npm run typecheck`：通过。
- `npm run typecheck:tests`：通过。
- `npm run lint`：通过。
- `npm run build`：通过。
- `npm run schemas:check`：42 tools，up to date。
- `MPT_NO_ORCA=1 npm test`：276 tests，276 pass，0 fail。
- 覆盖：strict ACL、Orca CLI guard、`next` actor=main、evidence_run 拒绝 direct Orca 变更。

## 5. 兼容性与回滚

- 行为变化：Orca 启用且未配置 `hierarchy` 的工作区从 legacy 变为 strict。回滚：在 `program.yaml` 写 `orca: { hierarchy: legacy }`。
- 不改变 MCP 工具名/输入字段；不改变提交审批/证据格式。
- 若 strict 阻断现有消息，先审计 `todo -> main` 历史，再把必要消息改为 `blocking`/incident ref 或经 plan 转发。

## 6. 提交与交付

- 通过 `commit_request(files=[...])` 请求，main 自批或 user 例外批准；不 push。
- 文档与 CHANGELOG 一并提交。
