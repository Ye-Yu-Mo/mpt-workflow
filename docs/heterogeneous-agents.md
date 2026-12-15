# 异构 agent 协作（Codex / Claude Code / dsh）

mpt-workflow 的角色、消息、审批和 lane 都不依赖具体 agent 类型。只要 agent
能连接 MCP server（`workflow`）并读取项目根目录的 `AGENTS.md`，就可以参与同一套
流程。Orca 负责启动、身份、邮箱、唤醒和 worktree；mpt 负责状态和门禁。

## 支持矩阵

| Agent | MCP 注册 | 项目规则 | 工具调用拦截 |
|---|---|---|---|
| Claude Code | `init` 写 `.mcp.json` | skills + `AGENTS.md` | `PreToolUse` / `SessionStart` hook（`init --install-hooks`） |
| Codex | 手工注册到 `~/.codex/config.toml` | `AGENTS.md` | 无默认 hook；MCP ACL + git pre-commit + 审批快照 |
| dsh | 手工注册到 profile patch（`@deepseek-ai/dsh-mcp-client`） | `AGENTS.md` | 无默认 hook；MCP ACL + git pre-commit + 审批快照 |
| 其他 MCP 客户端 | 自行配置 stdio `mpt-workflow mcp` | `AGENTS.md` | 未测试，不在支持范围内 |

`init` 和 `prepareWorktree` 会在伞仓根目录、每个组件仓以及新建的 lane worktree 生成
`AGENTS.md` 的 managed block（`<!-- mpt-workflow:agents:start --> ... end -->`），
保留文件里的其他内容；已有的无 marker 文件在 lane 中不会被改动。该文件默认通过
`.git/info/exclude` 排除在 git 之外；如果你想把它提交进仓库，删掉 exclude 里对应
一行即可。

## 角色 → agent 映射

在 `.workflow/program.yaml` 中按角色配置 Orca agent id：

```yaml
orca:
  spawn:
    agent: claude          # 全局兜底（兼容旧配置）
    agents:
      main: codex          # 手工会话启动提示；也是文档约定
      plan: claude
      todo: claude
      test: dsh
      ops: claude
```

优先级：`agent_spawn(agent="...")` 单次覆盖 > `orca.spawn.agents[role]` >
`orca.spawn.agent` > `claude`。`main` 不由 `agent_spawn` 启动（由用户手工启动），
配置主要用于约定与 `mpt-workflow agent-setup` 提示。

示例：Codex 作为 main，Claude Code / dsh 作为开发 worker：

```bash
# 终端 1：Codex main
WF_ROLE=main codex
# 会话内也可以直接调用 bootstrap(role="main")

# 会话内由 main/plan 启动 worker（agent 自动取映射，或显式覆盖）
# agent_spawn(role="plan", repo="repo-a", agent="claude")
# agent_spawn(role="todo", repo="repo-a", milestone="M1")
# agent_spawn(role="test", repo="repo-a", milestone="M1", tdd_phase="red")
```

## 手工注册 MCP（mpt 不改用户全局配置）

运行：

```bash
mpt-workflow agent-setup --root /path/to/workspace
```

它会刷新 `AGENTS.md`、打印当前角色映射，并生成可复制的配置片段
（`.workflow/runtime/agent-setup/codex-mcp.toml` 和 `dsh-mcp.patch.yml`）。

### Codex

方式 A（推荐，写入 `~/.codex/config.toml`）：

```bash
codex mcp add workflow -- <node> <cli.js> mcp --root /path/to/workspace
```

方式 B：把以下片段合并进 `~/.codex/config.toml`：

```toml
[mcp_servers.workflow]
command = "/usr/bin/node"          # mpt-workflow agent-setup 打印实际路径
args = ["/path/to/mpt-workflow/dist/cli.js", "mcp", "--root", "/path/to/workspace"]
# Codex 默认过滤 MCP 子进程环境；Orca 终端内要透传这些变量，才能绑定邮箱并走 strict
env_vars = ["ORCA_TERMINAL_HANDLE", "ORCA_AGENT_PANE", "ORCA_PANE_KEY", "ORCA_WORKTREE_ID", "ORCA_WORKSPACE_ID", "ORCA_TAB_ID", "ORCA_AGENT_LAUNCH", "ORCA_AGENT_LAUNCH_TOKEN", "WF_ROLE", "WF_REPO", "WF_SESSION"]
```

Codex 不读取项目级 `.codex/config.toml`，所以 MCP 注册必须在用户级配置完成；
`AGENTS.md` 则从项目根目录自动读取。注意 `env_vars`：Codex 会给 stdio MCP 子进程
过滤环境，缺少这行时 Orca 终端里的 `ORCA_TERMINAL_HANDLE` 等变量传不到 workflow
server，结果就是邮箱未绑定、层级退回 legacy；把片段里的 `env_vars` 一起写入即可。

### dsh

把下面的 patch 合并进 `~/.dsh/profiles/<profile>/cordis.patch.yml`（或全局
`~/.dsh/cordis.patch.yml`）：

```yaml
- insert:
    - id: mpt-workflow
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: workflow
        transport: stdio
        command: "/usr/bin/node"
        args:
          - "/path/to/mpt-workflow/dist/cli.js"
          - "mcp"
          - "--root"
          - "/path/to/workspace"
```

`dsh-mcp.patch.yml` 里是带实际绝对路径的完整片段。

### Claude Code

`init` 已把 `workflow` 写入根目录和每个仓的 `.mcp.json`；文件/Bash 的
`PreToolUse` 拦截请加 `--install-hooks`。

## 会话身份与角色

- 由 `agent_spawn` 启动的 worker 必须按 brief 调用
  `bootstrap(role, repo, milestone, reservation)`；reservation 防止自报角色。
- 手工会话可以用 `WF_ROLE` / `WF_REPO` 环境变量（推荐，hook 和 pre-commit 也能
  看到）或在会话内调用 `bootstrap`。
- 在 Orca 终端里，MCP 进程和它启动的 shell 会共享
  `ORCA_TERMINAL_HANDLE` / `ORCA_AGENT_PANE` / `ORCA_PANE_KEY`；mpt 用它们作为
  稳定的会话 key，所以 Codex/dsh 不需要 `CLAUDE_CODE_SESSION_ID`，git pre-commit
  也能解析到该会话的角色 lease。Orca 外运行请显式设置 `WF_SESSION`/`WF_ROLE`。
- `MPT_NO_ORCA=1` 时忽略 Orca 环境变量（测试/离线）。

## 强制边界

- Claude Code：`init --install-hooks` 后有完整的 `PreToolUse` 拦截（越权写文件、
  Bash `git commit`/`git push`、直接 Orca 变更等）。
- Codex / dsh：没有默认的 `PreToolUse` 拦截时，约束来自：
  1. MCP 工具的 ACL（按 bootstrap 的角色校验）；
  2. git pre-commit 的 ACL 和 TODO「影响文件」scope 检查；
  3. 提交/运维审批快照（`commit_request` → 批准 → `commit`）。
- 没有 hook 时，无法在 shell 层拦截直接 `git commit`、直接 `git push` 或直接
  `orca ...` 命令；因此 `AGENTS.md` 明确要求使用 mpt 工具，且 `git pre-commit`
  仍是最后一道 scope/ACL 检查。需要更强拦截时，请让该角色使用带 hook 的
  Claude Code 会话，或不要把敏感操作交给无 hook agent。
- 角色仍是自报的（防误操作，不防恶意）。所有 agent 共用同一 OS 用户。

## 排错

```bash
mpt-workflow doctor --root /path/to/workspace   # 检查 AGENTS.md、agent 映射、Orca
mpt-workflow agent-setup --root /path/to/workspace
mpt-workflow status --root /path/to/workspace
```

- **agent 看不到 `bootstrap` 等工具**：该 agent 的 MCP 未注册或未指向当前
  workspace；核对 `codex mcp list` / dsh profile patch 的 `--root`。
- **Codex/dsh 的 pre-commit 看不到角色**：确认在 Orca 终端内运行，或启动时设置
  `WF_ROLE` / `WF_REPO` / `WF_SESSION`。
- **`doctor` 报 `agent-guide`**：运行 `mpt-workflow agent-setup` 或重新 `init`。
