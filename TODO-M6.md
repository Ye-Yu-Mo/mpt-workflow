# TODO-M6: 异构 agent 协作

> 对应 PLAN：PLAN.md §6 M6　状态：待验收
> 决策引用：D-0002　前置：无
> 执行者：todo/plan　验收：main/user
>
> 注意：本仓库尚未初始化 `.workflow`，本文件是计划/验收合同；正式
> `milestone_claim/complete/accept` 与 `evidence_run` 需在初始化后执行。下面的
> “实现记录”是手动验证结果，不是 mpt 自动证据。

## 0. 边界

- 做什么：Codex main / Claude Code 或 dsh 开发 agent 的协作接入：按角色 agent 映射、managed `AGENTS.md`、`agent-setup` MCP 注册片段、Orca 会话 key、doctor 检查与文档。
- 不做什么：不改用户全局 `~/.codex/config.toml` 或 `~/.dsh` 配置；不加 PATH shim/shell wrapper；不改变 1.0 MCP 工具名/输入字段。
- 强制边界：Codex/dsh 没有默认 `PreToolUse` hook，靠 MCP ACL + git pre-commit scope/ACL + 审批快照；Claude Code 保持完整 hook。

### 0.1 影响文件

- **影响文件**：
  - `src/core/types.ts`
  - `src/core/config.ts`
  - `src/core/session.ts`
  - `src/core/agent-setup.ts`
  - `src/core/init.ts`
  - `src/core/workflow.ts`
  - `src/cli.ts`
  - `tests/agent-setup.test.ts`
  - `tests/session.test.ts`
  - `tests/hooks.test.ts`
  - `tests/orca.test.ts`
  - `docs/heterogeneous-agents.md`
  - `docs/decisions/D-0002-heterogeneous-agents.md`
  - `docs/support-scope.md`
  - `docs/architecture.md`
  - `docs/skills.md`
  - `docs/README.md`
  - `docs/design-1.0-contract.md`
  - `skills/mpt-orca-orchestration/SKILL.md`
  - `ROADMAP.md`
  - `README.md`
  - `README.zh-CN.md`
  - `CHANGELOG.md`
  - `PLAN.md`
  - `TODO-M6.md`

## 1. 任务

- T1：`OrcaSpawnConfig.agents` + `normalizeOrca` 归一化；`resolveSpawnAgent` 覆盖顺序。
- T2：`agent-setup.ts`：managed `AGENTS.md`、Codex TOML/命令、dsh patch YAML、runtime 片段。
- T3：`init` 生成根/仓 `AGENTS.md` 并排除 git；`prepareWorktree` 为 lane 生成指南且不覆盖无 marker 的既有文件。
- T4：Orca 终端/pane 环境变量作为会话 key；`bootstrap` 与 pre-commit lease 共用。
- T5：`mpt-workflow agent-setup` CLI；`doctor` 报缺失 `AGENTS.md` 和当前角色映射。
- T6：测试与文档（README、support-scope、architecture、skills）。

## 2. 测试计划

- **测试命令**：`npm test`
- 额外：`npm run typecheck`、`npm run typecheck:tests`、`npm run lint`、`npm run build`、`npm run schemas:check`。

## 3. 验收标准

- [ ] `orca.spawn.agents` 按角色映射生效，`agent_spawn(agent=...)` 单次覆盖优先，`orca.spawn.agent` 兜底。
- [ ] `init` 与 lane 准备生成 managed `AGENTS.md`，保留既有用户内容，且不污染 git status。
- [ ] `mpt-workflow agent-setup` 输出包含 Codex 注册命令/TOML、dsh patch 和角色映射，不修改用户全局配置。
- [ ] Orca 环境变量在没有 Claude session id 时可解析角色 lease，pre-commit 仍执行 ACL/scope 检查。
- [ ] 文档写明 Codex/dsh 的协作支持范围与无 hook 时的强制边界。
- [ ] 不新增/修改 MCP 工具输入字段（1.0 契约不变）。
- [ ] `npm test`、`npm run typecheck`、`npm run lint` 通过。

## 4. 证据要求

```text
evidence_run(command="npm test")
evidence_run(command="npm run typecheck")
evidence_run(command="npm run lint")
```

## 4.1 实现记录（手动，等待验收）

- `npm run typecheck`：通过。
- `npm run typecheck:tests`：通过。
- `npm run lint`：通过（Biome，70 files）。
- `npm run build`：通过。
- `npm run schemas:check`：42 tools，up to date（无 MCP 契约变更）。
- `MPT_NO_ORCA=1 npm test`：300 tests，300 pass，0 fail（含新增 `tests/agent-setup.test.ts` 与 session/hooks/orca 用例）。
- CLI 冒烟：临时工作区 `init` + `agent-setup` 输出 Codex 命令/TOML、dsh patch 与角色映射；`AGENTS.md` 不进入 git status。
- 覆盖：按角色 agent 映射与单次覆盖、managed `AGENTS.md`（保留既有内容/幂等/lane）、Codex/dsh 片段、Orca 环境变量会话 key 与 pre-commit 角色 lease。

## 5. 兼容性与回滚

- 行为变化：新增 `AGENTS.md`（默认 `.git/info/exclude`）与 `.workflow/runtime/agent-setup/` 片段；未配置 `orca.spawn.agents` 时仍默认 `claude`。
- 回滚：移除 `orca.spawn.agents`、删除 `AGENTS.md`/runtime 片段即可；MCP 契约不变。

## 6. 提交与交付

- 通过 `commit_request(files=[...])` 请求，main 自批或 user 例外批准；不 push。
- 文档与 CHANGELOG 一并提交。
