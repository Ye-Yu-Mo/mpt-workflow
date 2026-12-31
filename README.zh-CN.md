# mpt-workflow

[English](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/README.md)

> 状态：1.x 稳定版。当前版本与下一步见 [ROADMAP.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/ROADMAP.md)。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/dashboard-dark.png">
  <img alt="mpt-workflow 看板：中转站按接收人和仓库分区，右侧为待批准提交和运维审批" src="assets/dashboard-light.png">
</picture>

多 agent、多仓开发的**流程状态机**：一个本地 MCP server + 一个只读看板。

它替代的不是“文档”，而是文档背后那套**靠人转发、靠自觉遵守的协作流程**：
PLAN → TODO → 实现 → 验收 → 提交 → 问题问答。文档仍然留在 Markdown 里、仍然可用
git diff 审阅；工具负责状态、门禁、跨会话可见性。

```
上游约束                    本工具负责
─────────                  ──────────────────────────────────
PLAN.md / TODO-Mn.md   →   解析、状态推导、下一步
docs/agent-questions.md →  问答板、阻塞判定、前端回答
角色边界（main/plan/todo/ops）→  MCP 工具权限 + Claude Code hook 拦截
验收与提交               →  证据自动记录、禁止自验、一次性审批
```

## 快速开始

> npm 包名是 **`mpt-workflow`**（`workflow-mcp` 已被无关包占用，不要安装那个名字）。
> 已发布到 npm：`npm i -g mpt-workflow`，或直接用 `npx mpt-workflow <命令>`。

```bash
npm install -g mpt-workflow

# 0. 想先看效果：在 $TMPDIR 建一个一次性工作区，不碰任何现有目录
mpt-workflow demo

# 1. 在工作流根目录（伞仓）初始化，默认采用已有 PLAN/TODO/questions，不覆盖任何文件
mpt-workflow init --root /path/to/workspace
# 只想生成配置、不采用现有文档时加 --no-adopt

# 2. 看一眼状态
mpt-workflow status --root /path/to/workspace

# 3. 起看板
mpt-workflow web --root /path/to/workspace --port 7788
#    → http://127.0.0.1:7788
```

源码 checkout 也可以用 `./scripts/demo.sh` 走同样的流程。

更多可复制的工作区见 [examples/](https://github.com/Ye-Yu-Mo/mpt-workflow/tree/main/examples/)（minimal / multi-repo / rust / ops）；
遇到问题先看 [docs/troubleshooting.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/troubleshooting.md)。

`init` 会做这些事（全部幂等，已存在的文件不覆盖）：

| 产物 | 作用 |
|---|---|
| `.workflow/program.yaml` | 程序、仓库、阶段、契约（**进 git，可 review**） |
| `.workflow/.gitignore` | `runtime/` 本地状态不进 git |
| `<root>/.mcp.json`、`<每个仓>/.mcp.json` | 给 Claude Code 注册 MCP server（写了 `.git/info/exclude`，不污染 diff） |
| `<root>/AGENTS.md`、`<repo>/AGENTS.md` | 给 Codex/dsh 等工作流规则（managed block；默认也写入 `.git/info/exclude`） |
| `.workflow/runtime/agent-setup/` | Codex/dsh 的 MCP 注册片段（gitignored，`agent-setup` 重新生成） |
| `<repo>/docs/agent-questions.md` | 缺失时补一份空问答板 |

### 文档布局

默认是 **flat**：`PLAN.md` 和 `TODO-Mn.md` 放在仓库根目录，问题写在
`docs/agent-questions.md`。在 `program.yaml` 里配置 `doc_layout: docs`
（全程序或单个仓库）后，同样的文档会放到 `docs/` 下，问题改为
`docs/questions/<id>.md` 一题一文件，`docs/agent-questions.md` 变成自动生成的
索引。格式、状态和角色 ACL 都不变。

```bash
mpt-workflow migrate --docs            # 预览，不写文件
mpt-workflow migrate --docs --apply    # 搬运文件并写入 doc_layout
```

装护栏（可选，但强烈建议）：

```bash
mpt-workflow init --root /path/to/workspace --install-hooks
```

会写 `.claude/settings.json`（每个仓 + 根目录）和 `.git/hooks/pre-commit`。
Codex / dsh 等非 Claude agent 的 MCP 注册与协作说明见
[docs/heterogeneous-agents.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/heterogeneous-agents.md)，
按 `mpt-workflow agent-setup --root <workspace>` 的提示手工注册（不改你的全局配置）。

## 每天怎么用

### 1. 开会话时声明角色

每个 Claude Code 会话只做一件事。角色**按会话存储**（Claude Code session id /
`WF_SESSION` / MCP 连接），不再写全局 `role.json`；`bootstrap` 写入的也是本会话的
lease。并发会话仍推荐环境变量：

```bash
# 方式 A：环境变量（推荐，多会话互不干扰）
WF_ROLE=plan WF_REPO=my-service claude
WF_ROLE=todo WF_REPO=my-service claude
WF_ROLE=main claude

# 方式 B：会话里调用 MCP 工具
bootstrap(role="plan", repo="my-service")
```

`status` 会显示 **当前会话**（本会话角色/仓库）、各仓状态，以及已加载配置的版本 hash
与时间戳。仓库之间没有全局锁，可以多个仓并行开发。
`program.yaml` 在 mtime/size 变化时会自动重载，另一个 agent 的修改无需重启即可见。

装了这个 MCP 后，会话第一句就可以是 `status` 或 `next`，不用再解释“我是谁、做到哪了”。

### 1.5 agent 告警

消息系统只保留 agent 之间的 **alert**：用于阻塞、异常、需要立即处理的事件。
不再发送 event/handoff/question/answer/approval_request 通知，也不给 user 发消息；
审批、问题、里程碑状态通过看板、`status`、`next`、`questions` 查看。

```text
todo → plan@同仓      「接口行为不一致，需要你确认」
todo → main          「构建环境异常，无法继续」
ops  → main          「部署失败，已回滚」
main → 任意 agent    「暂停当前 M，先处理线上问题」
```

收发：

```bash
mpt-workflow inbox --role plan --repo my-service --unread
mpt-workflow read msg-...        # 标记已读
mpt-workflow ack msg-... --note "已处理"
mpt-workflow wait --role plan --repo my-service --timeout 60000
mpt-workflow watch --role main   # 前台持续看
```

MCP 工具：`inbox` / `read_message` / `ack_message` / `wait_message` /
`send_message` / `broadcast`（仅 main）/ `presence` / `escalate`。
`send_message` 的 `kind` 只接受 `alert`。

规则：

- **只有 alert**：其他消息类型会被直接拒绝；审批请求不再生成消息，看板直接列待批准项。
- **问答后通知**：`ask` 创建问题后、`answer` 回答后，用 alert 通知对方 agent；发给 `user` 的问题只看看板，不发消息。
- **不丢**：offline 时 `queued`，下一次 `bootstrap`/`inbox` 变 `unread`；消息只增不删。
- **Orca-first 投递**：发送前检查 dispatch 是否 live；dead dispatch 回退 terminal/chat 邮箱，dispatch 发送失败会再试一次 terminal。非 blocking 用 Orca `status`（只存储、不要求回复），blocking 用 `question`，只有 question/handoff 在 ack 时自动 reply。receipt 记录 `stored`/`held`；看板对 held 显示“已入队”和回退来源。
- **blocking**：未 ack 时接收方不能 `milestone_claim/complete/accept/reject`；`next` 会把它排在最前。
- **超时**：blocking 默认 45 分钟过期，过期后自动升级一条 alert 给 main。
- **幂等**：带 `idempotency_key` 的重复发送只产生一条。
- **ACL（严格阶梯）**：Orca 启用时默认 strict：`plan → main` 或 `todo@同仓`；
  `todo`/`test → plan@同仓`；`ops → main`；`main`/`user` 可发给任意 agent。
  `todo`/`test → main` 只允许 blocking 或 incident 升级。跨仓必须经 main。
  任何角色都不能给 user 发消息。`orca.hierarchy: legacy` 可显式退回旧行为。
- **直接 Orca CLI 受限**：agent 只允许 `worker_done`、`orchestration reply/check`
  和只读查询；其他 send、worker-start/stop/release、worktree 变更、repo add
  必须走 mpt 工具，避免绕过阶梯和审批。确需例外时用
  `orca_request(command, reason)` 申请，由 main/user 用 `orca_approve` 批准后，
  该精确命令 30 分钟内可在 Bash 与 `evidence_run` 中执行。
- **唤醒另一个 agent**：交互式 Claude Code 会话无法被本进程注入文本。用看板
  **中转站**：它按收件人汇总未处理的 alert，并生成含 bootstrap、消息 ID、ack
  步骤的提示词，复制到对应会话即可。
- 唤醒是 best-effort：SessionStart hook 会注入未读摘要，但**消息本身以存储为准**。

### 1.6 问题生命周期

问题写在 `docs/agent-questions.md`，但有明确的状态；最后一步由**提问方**完成。
新问题 id 带仓前缀（`Q-repo-a-001`、`Q-root-001`），不同仓各自的编号不会混淆；
旧的 `Q-001` 仍可解析。状态：

| 状态 | 含义 | 谁处理 |
|---|---|---|
| `open` | 等待回答 | 被问方（`to`） |
| `answered` | 已回答，需要应用结论 | 提问方（`from`） |
| `closed` | 提问方/用户已关闭 | — |
| `applied` | 旧/手写文件：有 resolution 但没有显式状态 | — |
| `canceled` | 作废 | — |

```
ask ──▶ open ──answer──▶ answered ──应用并 close──▶ closed
```

收到回答后，提问方必须把结论**回写到 `PLAN.md` / `TODO-Mn.md` / `decisions`，再
`close(id, resolution=...)`**。只 answer 不 close，问题会一直留在未闭合列表。

`next` 会同时提示两侧：被问方看到“回答非阻塞问题”，提问方看到“应用回答并 close”。
`bootstrap` 和 SessionStart hook 总会打印状态说明；MCP `status`/`questions`
在存在 answered 问题时也会打印。`blocking: yes` 的问题在回答前会拦截
claim/complete/accept/reject。

### 2. 主 agent（main）

- `status` / `next` / `doctor` —— 全局视图。`status` 默认只展开活跃/未完成里程碑；MCP 用 `full=true`、CLI 用 `--full` 展开全部。`next` 会列出所有活跃里程碑，并优先 implementing/review，而不是没有 TODO 的 planned backlog。
- `phase_update(phase="P2")` —— 更新阶段状态。阶段之间仍然串行，仓库之间不设锁；多个仓可以同时开发。
- `ask(to="user", ...)` —— 需要用户拍板时提问。
- 写伞仓 `docs/`、`CLAUDE.md`、`decisions` —— 直接用 Edit/Write，不需要经过工具。
- 提交伞仓文档：`commit_request(repo="root")` → main 批准（可自批；user 为例外）→ `commit(repo="root")`。
- **严格阶梯**：只接受 plan/ops 的汇报；todo/test 只能经 plan 中转，仅 blocking/incident 可直达 main。
- **main 承担绝大多数批准**：routine commit/ops 可自批；user 只处理生产 ops、受保护路径、契约变更等显式例外。
- 可批准 commit/ops（含自批）、直接 `git commit`、`git push`（含 `--force`）、`git merge` 和 `gh pr merge`，也可直接运行完整 CLI、操作 Orca、spawn 任意角色；唯一保留的边界是运维要求（部署/重启/回滚仍走 ops_request → 批准 → ops_apply，命令遵守短脚本/PID/日志/配置规范）。
- 不再限制 main 的 ACL/CLI/Orca/写入范围；main 与 user 一样拥有完整权限。

### 3. PLAN agent（plan）

- `ask` / `answer` / `close` —— 问答。
- 写 `PLAN.md` / `TODO-Mn.md` —— 用原生 Write/Edit，模板沿用伞仓 `docs/template/`。
- `milestone_accept` / `milestone_reject` —— 验收，必须带证据；实现者不能自验。
- `scope_check` —— 检查实现方有没有越界。
- 不写源码、不碰伞仓（hook 会拦）。

### 4. TODO agent（todo）

- `milestone_claim` —— 领取 TODO。
- 写代码（原生 Edit/Write/Bash）。
- `evidence_run(command="cargo test --workspace --locked")` —— **由 server 执行并自动记录**退出码、SHA、tree oid、输出。手动声称的证据不可信。
- `milestone_complete` —— 进入待验收。
- 有歧义 → `ask(to="PLAN")`；blocking 时 hook 会直接拦住实现。
- 不能改 PLAN/TODO，不能自验，不能 push。

### 4.5 TEST agent（test）

`test` 是 1.14 的正式角色，默认参与非 ops 仓的 TDD 流程（`test@repo/Mn`）。
1.14 默认开启 TDD；`orca.tdd: false` 关闭，TODO frontmatter `tdd: false` 让单个
里程碑退出，ops 仓不受 TDD 约束。关闭 TDD 时仍走原来的 todo claim → implement →
complete → accept；test 只在显式 spawn 时使用。

- **red**：按 TODO 的验收标准先写会失败的测试，`evidence_run` 记录 red 证据，
  通知 plan 后释放；实现由 todo 接手。
- **verify**：todo `milestone_complete` 后重跑完整测试/验收测试，把命令、证据 id
  和覆盖项报告给 plan；失败时只报告，不改实现。
- 只写测试和测试数据（`tests/**`、`*_test`、`*.test`、`spec/**`），不写生产源码，
  不改 PLAN/TODO 状态，不调用 `milestone_accept`。最终验收仍由 plan/main 决定。

### 5. 用户

- 看板：`http://127.0.0.1:7788`
  - 问题收件箱：直接选选项、写决定 → 回写 Markdown，agent 下一次 `questions` 就能看到。**不用再复制粘贴转发。**
  - 批准提交：review 完 diff 点“批准”，agent 才能 `commit`；可勾选多个一次批量批准。
  - 批准运维：可勾选多个一次批量批准。
  - 消息：只保留历史记录；新的 agent 告警走中转站，不再有发给 user 的通知。
- 终端等价物：`mpt-workflow answer Q-005 --answer "..."`、`mpt-workflow approve <id> [<id>...]`、
  `mpt-workflow ack msg-...`。

## Orca 编排、TDD（1.14 默认）与 worktree lane

1.13 发布 Orca 编排、worktree lane 和文档 Phase 1（`docs/decisions`、
`docs/proposals`、`docs/milestones`、ACL/owner 规则）。1.14 把 TDD 提升为
非 ops 仓的默认里程碑流程：默认开启，`orca.tdd: false` 关闭，TODO frontmatter
`tdd: false` 让单个里程碑退出；ops 仓不受 TDD 约束。

在 [Orca](https://orca.stably.ai) 里运行时，Orca 负责身份、邮箱、唤醒、受管 worker
和 worktree，mpt 继续负责 Markdown 状态机；不在 Orca 中运行时完全保持原行为。

```text
main ──spawn──▶ plan ──spawn──▶ test (red) ──hand-off──▶ todo (green)
  │                 │                                      │
  │                 └──spawn──▶ test (verify) ◀────────────┘
  └──spawn──▶ ops（只做部署/重启/回滚）
```

- `bootstrap` 探测 Orca 邮箱（`term_…`、`orca_session_id:…` 或 `dispatch:…`）并绑定
  本会话；`agent_spawn` 生成的 reservation 防止一个终端自报 `main`。同一 actor
  只允许一个活跃写者，接管要显式 `takeover=true`。
- `bootstrap` 和 `agent_spawn` 会用 `orca terminal rename` 把会话 tab 命名为
  `仓库 · 角色 · 进度`（例如 `repo-a · todo · M14 实现中`），并行标签页无需手动改名；
  `orca.session_names: false` 可关闭。
- `send_message` 先持久化消息，再把同一份 relay prompt 通过
  `orca orchestration send --body-file` 投递；`ack_message` 用
  `orca orchestration reply` 回复问题。Orca 模式下**不要用 `wait_message`**
  长轮询，Orca 会唤醒空闲会话。
- `agent_spawn` 的授权阶梯：`main` 只能 spawn `plan`/`ops`，`plan` 只能在本仓
  spawn `todo`/`test`。`agent_spawn(dry_run=true)` 只返回 brief，不创建任何东西。
- TDD 是 1.14 非 ops 里程碑的默认流程：test red → todo green → test verify →
  plan accept → todo commit → 用户批准 commit → `lane_merge` → `lane_release`。
  plan 先审阅 red handoff，再调用
  `agent_spawn(todo, milestone=..., tdd_phase="green", red_reviewed=true)`；
  没有 `red_reviewed=true` 时核心会拒绝 green spawn。todo worker 在 lane 内长驻：
  accept 后由 plan 用 `send_message` 让它执行 `commit_request`，不再 spawn 新的
  commit worker。验收被打回时，同一个 todo worker 在原 lane 返工，`tdd_phase`
  重置为 green；verify 失败也走 plan 主导的 reject/rework。mpt 不会自动“重跑
  verify 直到 green”；偶发失败测试只上报，由 plan 决定是否隔离。设置
  `orca.tdd: false` 或 TODO frontmatter `tdd: false` 时，todo 仍走原来的
  claim → implement → complete → accept 流程，test 只在显式 spawn 时使用；
  ops 仓不受 TDD 约束。
- 每个 `(repo, milestone)` 最多一个开放的 worktree lane。lane 有自己的分支、TODO
  状态、证据、审批快照和提交（commit message 带 `Mpt-Lane` / `Mpt-Milestone`
  trailer）。worktree 内的 `.mpt-root` 指向伞仓根，`.mpt-lane.json` 记录
  root/repo/milestone/lane id/actor/worktree id/branch，让 hook、MCP 和 CLI 在
  lane 内也能找到伞仓；两个文件都通过 `.git/info/exclude` 排除。`status` 把
  lane 状态叠加到 canonical：合并前 lane 的 TODO 优先，合并后 canonical 优先。
- `agent_stop`（main/plan/user）从注册表解析 dispatch，从不接受任意 id；跨 Run
  停止被拒时回退为请父 plan 停止。`agent_status` 列出绑定、lane 和 Orca worker；
  `refresh=true` 追加 worker state/liveness/attention，`reconcile=true` 把
  failed/stopped worker 写回 lane、告警 parent 并 release terminal。`lane_merge`
  （main/user）把 lane 分支合入 canonical；`lane_release` 先 release worker，再删除
  worktree 和分支，活动 worker、未提交改动、待处理审批或未合并 lane 都会被拒绝
  （main/user 可 `force`）。

在 `.workflow/program.yaml` 中配置：

```yaml
orca:
  enabled: auto          # auto | true | false；auto 依赖 Orca 环境变量
  cli: orca              # 可选 CLI 覆盖
  environment: local     # Orca environment
  hosts:                 # 可选：按仓库覆盖 environment/host
    repo-a: vps-1
  hierarchy: strict      # strict | legacy
  lanes: true            # todo/test 使用每里程碑 worktree lane
  lanes_for_ops: false   # 除非显式开启，ops 仓不走 lane
  auto_add_repos: true   # 未注册的 canonical 自动 `orca repo add`
  tdd: true              # 1.14 默认；false 回到经典流程
  spawn:                 # agent_spawn 默认值
    agent: claude
    agents:              # 按角色覆盖 Orca agent id；单次 agent_spawn(agent=...)
      main: codex        # 优先于这里（main 由用户手工启动）
      todo: claude
      test: dsh
    worktree: lane       # current | lane
    keep_open: true      # 默认保留；test 一次性释放，todo/plan/ops 长驻
  mail:
    type: question
    priority_blocking: high
  timeout_ms: 20000      # Orca CLI 默认超时
```

`MPT_NO_ORCA=1` 会完全关闭 Orca 探测（测试/离线）：消息留在 mpt 队列，
`agent_spawn` 直接拒绝。项目级 `orca.enabled: false` 效果相同；
`orca.enabled: true` 跳过环境探测。

Orca 启用时，消息层级默认 **strict**，即使没有写 `orca:` 块；`hierarchy: legacy`
是显式退出。routine commit/ops 由 main 批准（含自批），user 只处理例外。agent
不能直接调用 Orca 变更命令，只能 `worker_done`、`reply/check` 和只读查询。

**多机器。** `orca.hosts` 把仓库映射到配对的 Orca environment；lane 记录自己的
`environment`。邮件用 `--on <environment>`，worktree 命令用 `--environment`。
支持的模式是**单控制主机 + 同一绝对路径的共享工作区**：canonical 状态、审批和
证据留在控制主机，远程主机只跑 lane worker。独立 clone 的联邦工作区暂不支持。

`scripts/orca-smoke.mjs` 是零依赖的一次性 Orca 冒烟脚本：默认 dry-run，只打印
计划和命令；`--live` 才会创建临时伞仓/仓库/lane/worker 并清理。`--live` 会真正
启动一个 worker，必须获得明确同意后手动运行：

```bash
node scripts/orca-smoke.mjs          # 只打印计划，不产生副作用
node scripts/orca-smoke.mjs --live   # 临时仓库 + lane + 一次性 worker
```

详见 [docs/orca-smoke.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/orca-smoke.md)。

## 提交是怎么被拦住的

```
agent: commit_request(message="feat: ...")
   → server 在临时 index 构建评审快照，返回一次性 approval id
main/user: 看板点“批准”、`mpt-workflow approve ...` 或 MCP `approve_commit`
      （作废用 `mpt-workflow cancel ap-xxx --reason "..."`）
agent: commit(approval="ap-xxx")
   → 校验审批快照仍可应用；分支前进时，只有与审批文件不重叠才允许
   → 本地 git commit；main 拥有完整权限（含直接 commit/push/merge，其他 agent 仍禁止 push）
```

- `commit_request` 在**临时 index** 里构建评审快照，绑定精确 tree oid + 每文件 hash；
  你的真实 index 不会被改。传 `files: ["src/a.ts", ...]` 可只包含所选路径，
  让 PLAN/TODO 在同一工作区各提交自己的文件。
- 看板 review 的是这份快照，`commit` 通过临时 index 直接提交，不会再次 `git add`。
  pre-commit hook 只校验“提交文件 == 审批覆盖”，跳过提交者 ACL；scope 按
  `requested_by` 判定。分支前进会让审批失效；请求后的工作区改动不影响。
- Bash 的 `git commit` 和 `mpt-workflow approve|commit` 会被 hook 拒绝（仅非 main 角色）；main 拥有完整权限，可以直接用 Bash 做 `git commit`、`git push`（含 `--force`）、`git merge`、`gh pr merge` 以及运行完整 CLI。其他 agent 仍不能 push。
- 审批是**防误操作**，不是防恶意：同机同用户，agent 理论上能绕过。
  真正的护栏是 hook + 你 review diff 的习惯。

### 伞仓（`root`）提交

工作流根目录通常自己也是一个 git 仓库，存放伞仓文档。它用哨兵仓库 id **`root`**
寻址：`root` 不会出现在 `program.yaml.repos` 里，也没有 PLAN/TODO/里程碑状态。

```bash
# 在伞仓根目录、main 角色下：
commit_request(repo="root", message="docs: update umbrella contracts")
# main/user 在看板批准、approve_commit，或：mpt-workflow approve ap-...
commit(repo="root", approval="ap-...")
```

MCP 进程就在伞仓根目录运行时，`repo` 可以省略。只有 `main` / `user` 能提交伞仓，
`plan` / `todo` 会被拒绝；提交 `root` 也不会改变会话绑定的仓库。

伞仓提交只允许以下路径：

| 允许 | 用途 |
|---|---|
| `CLAUDE.md` | 伞仓 agent 指令 |
| `docs/**` | 伞仓文档 |
| `milestone/**` | 跨仓里程碑与契约 |
| `.workflow/program.yaml` | 程序配置（受版本管理） |
| `.workflow/.gitignore` | 让 `runtime/` 不进 git |

这是默认列表。`main`/`user` 可以用
`commit_whitelist(action="add"|"remove"|"set", paths=[...])` 查看/编辑，或直接修改
`.workflow/program.yaml` 的 `root_commit_allow`。受保护路径（`.git/**`、
`.claude/**`、`.mcp.json`、`.workflow/runtime/**`）即使加入也会被拒绝。

其他路径会在暂存前被拒绝：子仓内容、嵌套仓库/gitlink、`.workflow/runtime/**`、
`.mcp.json`、`.claude/**`、`.git/**` 以及临时文件。审批绑定暂存快照；分支前进时，
只有与审批文件不重叠的提交才能继续应用该快照。伞仓提交只在本地完成；main/user
可以直接 push。

### main 写子仓文件

`main` 现在拥有与 `user` 相同的完整文件权限，可以直接写源码、测试、文档、Markdown、
配置和受保护文件。旧的 `markdown_allow` 白名单/限时授权工具仍然保留以兼容旧流程，
但不再用于限制 main。唯一保留的是运维边界：远端部署/重启/回滚仍走
`ops_request → 批准 → ops_apply`，并遵守短脚本、PID 启停、日志重定向、配置/密钥
规范路径等运维要求。

### 运维操作（部署/重启/回滚）

不可逆命令走单独的一次性审批：

```text
ops_request(repo="ops", target="staging", command="...", summary="用新 artifact 重启 API",
            reason="...", artifact="my-app-1.2.3.tar.gz sha256:...", rollback="...")
# main/user：ops_approve / mpt-workflow ops-approve op-... （或看板）
ops_apply(approval="op-...", repo="ops")
```

审批 60 分钟过期，可取消；`ops_apply` 只会按审批里保存的 target/artifact 执行
保存的那条命令一次，批准后无法换命令。命令在后台运行并实时写日志到
`.workflow/runtime/ops/`；MCP 调用默认最多等 10 秒（`wait_ms`），长任务返回
`running`，随后用 `ops_status` 查看状态/退出码/日志尾部/证据路径，不要重复
`ops_apply`。退出码和输出追加到 `docs/evidence/OPS.jsonl`。建议用绝对路径短脚本
（PID 启停、日志 `>>`），避免长内联/heredoc 和 `pkill`；`ops_request` 会返回规范
提示。失效的提交审批会在提交/打回时被取代，也可用
`mpt-workflow approvals --cleanup` 清理。agent 不能用 Bash
执行 `mpt-workflow ops-*`；main/user 批准后由 agent 执行（main 可自批）。详见
[docs/ops.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/ops.md)。

**并行 ops。** 开发很快时 ops 不应成为单点瓶颈：`agent_spawn(role="ops",
milestone="M4")` 会创建按 run 区分的身份 `ops@repo/M4`，main 可以用不同 milestone
并行 spawn 多个 ops worker（同一 ops 仓也可；未传 milestone 仍是旧的单 `ops@repo`
worker）。`ops_request` 可声明 `resources`（始终包含 `target`，可加主机/服务/端口
等资源键）。资源与活跃 ops（已批准待执行或执行中）重叠时默认拒绝批准；main/user
确认部署不会互相影响后传 `ops_approve(confirm_parallel=true,
parallel_reason="...")`（CLI: `mpt-workflow ops-approve <id> --confirm-parallel
--parallel-reason "..."`），确认记录会写入审批。`ops_apply` 启动前会再次检查冲突；
资源不重叠或已确认的多个审批可以并行执行。`ops-list` / `ops_approvals` / 看板显示
资源、冲突与并行确认。

事故是显式的 break-glass 窗口：`incident_open` 后 main 可直接执行运维；
`incident_close` 前必须补全 `docs/incidents/<id>.md` 的时间线、根因、操作、证据、
回滚和后续。详见
[docs/incidents.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/incidents.md)。

**时间盒（timebox）。** 上级可以给下级划定任务时间窗口、检查点和超时升级链：
`user → main → plan/ops → todo/test`。`timebox_assign(to, title, window_min,
checkpoints_min?, start_at?)` 创建时间盒并通知 owner；`timebox-tick`（或看板内置的
2 秒 tick）通过普通 inbox + Orca 投递检查点/临近截止/超时提醒与升级。owner 用
`timebox_checkin` 回报；预期任务会超长时用 `timebox_request_extension(minutes,
reason)` 向上级申请，由 assigner（或更高层/user）调用
`timebox_approve_extension` 批准，或直接 `timebox_extend`。看板「时间盒」面板（卡片 +
甘特图）上的每个操作都对应同名 MCP 工具，main 都可以调用。详见
[docs/timebox.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/timebox.md)。

## Claude Code skills

仓库自带 Claude Code plugin，包含 `mpt-main-intake`、`mpt-milestone-loop`、
`mpt-ops-incident`、`mpt-orca-orchestration` 四个 playbook。MCP 仍是强制层，skill 只负责教 agent 调哪些工具。
从 checkout 加载：`claude --plugin-dir /path/to/mpt-workflow`；详见
[docs/skills.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/skills.md)。

## main 的需求 intake 规则

`main` 是协调者，不是大需求的决策者。遇到新程序/新仓、跨仓契约、不可逆操作、架构或
范围取舍时，`main` 必须先向 user 提问（3–7 个具体问题，给选项、代价和建议），用
blocking `ask(to="user")` 或直接提问；得到答复前不要写 PLAN/TODO，也不要自行拍板。
沉默不等于同意。小、可逆、已有惯例的改动可以带显式假设继续。`bootstrap(main)` 和
`session-start` 会注入这条提醒；项目可设 `governance.require_intake: true`，要求新增 PLAN 里程碑/TODO 前先有用户已回答的问题。详见
[docs/main-intake.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/main-intake.md)。

## 状态存在哪

**Markdown 是唯一事实源**（可 git diff、可 review）：

- `PLAN.md` —— M 总览表
- `TODO-Mn.md` —— `状态：` 行 / front-matter；`## 验收记录`（证据在 `docs/evidence/Mn.jsonl`）。
  影响文件可写多处 `**影响文件**`，也支持 front-matter `files: [...]` 或
  `<!-- files: ["a.ts", "b.ts"] -->`（多块合并，后两种更抗手改）。
- `docs/agent-questions.md` —— 问答
- `.workflow/program.yaml` —— 阶段、契约版本

通过 `Write`/`Edit` 写 `PLAN.md` 或 `TODO-Mn.md` 时，`pretool` hook 会先校验：
PLAN 需要有 `# PLAN` 标题和至少一个 `M1` 形式的里程碑；TODO 需要
`# TODO-Mn: 标题`、合法状态、`**影响文件**` 列表，以及 `## 验收标准` 下至少一个
`- [ ]`。不合格的写入会被拒绝并列出缺失项；agent 用 Bash 重定向写这两个文件也会
被拒绝，请用 `Write`/`Edit`。

**本地运行时**（`.workflow/runtime/`，已 gitignore）：事件日志、锁、审批、完整证据输出。

工具**不信任** PLAN/TODO 手写的状态字段：它从 TODO 文件解析、从 git 取 SHA、
从证据推状态。状态写错了会被看出来（`doctor`）。

## 工具清单

| 工具 | 角色 | 作用 |
|---|---|---|
| `bootstrap` | 全部 | 声明角色、返回权限矩阵 |
| `status` / `next` / `doctor` | 全部 | 状态、下一步、环境体检 |
| `questions` | 全部 | 列出问题 |
| `ask` / `answer` / `close` | 全部（按被问方） | 问答生命周期 |
| `milestone_claim` | todo/ops/main | 领取 M |
| `milestone_complete` | todo/ops/main | 实现完成 → 待验收 |
| `evidence_run` | todo/test/plan/ops/main | 只跑测试/构建/只读检查；远端变更会被拒绝，请走 ops_request |
| `milestone_accept` / `milestone_reject` | plan/main | 验收 / 打回 |
| `scope_check` | 全部 | 改动 vs ACL + TODO 文件清单 |
| `commit_request` / `commit` | main/plan/todo/ops/user（root：main/user） | 提交审批与执行 |
| `agent_spawn` | main/plan/user | 通过 Orca 启动受管 worker：main→plan/ops，plan→todo/test |
| `agent_stop` | main/plan/user | 停止已注册下属（main 任意，plan 自己的 todo/test） |
| `agent_status` / `lane_merge` / `lane_release` | 全部 / main,user / main,plan,user | 查看 Orca 绑定与 lane；合并（默认自动释放，`release=false` 保留）与释放 worktree lane |
| `housekeeping` | main/user | dry-run/执行清理：对账 worker、释放已合并 lane、GC runtime |
| `lane_sync` | main/plan/user | 把 canonical 的 PLAN/TODO（或指定文件）同步进 lane worktree，解决 expanded TODO 进不了 lane commit |
| `commit_approvals` / `approve_commit` | main/user | 列出/批准 commit 请求（main 可自批） |
| `commit_whitelist` | main/user | 查看/编辑伞仓提交白名单 |
| `markdown_allow` | main/user | 查看 Markdown 权限，申请 30 分钟写权限或白名单变更 |
| `orca_request` / `orca_approvals` / `orca_approve` | 全部 / 全部 / main,user | 申请/查看/批准单条被拦截 Orca CLI 命令的 30 分钟例外 |
| `incident_open` / `incident_close` / `incident_abort` | main/user | 事故窗口；main 开事故后可直接执行运维 |
| `incident_status` | 全部 | 列出事故状态和文档路径 |
| `ops_request` | todo/ops/main | 请求 main/user 批准部署/重启/回滚；`read_only=true` 的受校验只读/预检命令自动批准 |
| `ops_approve` | main/user | 批准运维请求（main 可自批） |
| `ops_apply` | todo/ops/main/user | 执行已批准、未过期的一次性运维操作（长任务返回 running，不阻塞） |
| `ops_status` | todo/ops/main/user | 查看运维执行状态、日志尾部和证据路径 |
| `ops_approvals` | todo/ops/main/user | 列出 active + 最近运维审批（`all=true` 看全部历史） |
| `timebox_assign` / `timebox_status` | 全部（内部校验上下级） | 上级给下级指派时间窗口/检查点；查看时间盒 |
| `timebox_checkin` / `timebox_request_extension` | owner | 回报进度；预期超长向上级申请延期 |
| `timebox_approve_extension` / `timebox_extend` / `timebox_push` / `timebox_done` / `timebox_cancel` | assigner/上级/main | 批准/直接延期、催办、完成或取消时间盒 |
| `phase_update` | main/user | 更新阶段状态；仓库之间无锁，可并行开发 |
| `send_message` / `inbox` / `read_message` / `ack_message` | 全部（按 ACL） | agent 之间的 alert；Orca 可用时直达邮箱 |
| `wait_message` | 全部 | 长轮询等新消息（30–120s；Orca 模式下不要用） |
| `broadcast` / `presence` / `escalate` | main / 全部 / 全部 | 广播、在线状态、升级 |

机器可读的工具输入 schema：
[`schemas/mcp-tools.json`](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/schemas/mcp-tools.json)
（`npm run schemas` 生成，`npm run schemas:check` 检查是否过期）。1.0 对这些名称和字段的兼容承诺见
[docs/design-1.0-contract.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/design-1.0-contract.md)。

只保留原生工具**做不到**的：状态推导、跨进程状态、门禁、证据执行、审批。
读写文件仍然用 Edit/Write，不另造一套。

## 看板

单页、本地、默认只读：

- 顶部：程序进度（hero number）、阻塞问题、进行中的 M、待批准提交、脏工作区。
- 左：仓库卡片（里程碑轨道、当前 M、证据）+ 问题收件箱。
- 右：下一步、待批准提交、环境体检、时间线。
- **中转站**：按收件人汇总 `plan@repo` / `todo@repo` / `main` 的待处理消息，
  每条收件人记录带一份可直接粘贴的启动提示词（bootstrap、消息 ID、ack 与问题 close 规则）。
  交互式 Claude Code 会话无法被外部唤醒，所以最后一步仍需你粘贴；看板只是省掉手工组织提示词。
- 待批准提交可先看 diff（包含新增/未跟踪文件；过大时标注截断）。多个请求可以同时存在；
  勾选多个后点“批量批准”。工作区变化会标记快照状态。
- 自动刷新不会抢输入焦点；写失败用固定 toast 提示。

唯一写操作：回答问题、关闭问题、批准/批量批准提交、批准/批量批准及取消运维操作、ack/取消/标记已读告警。

## 运维

```bash
mpt-workflow doctor                          # 运行时体积 + 失效 CLI 路径
mpt-workflow migrate                         # 预览 1.0 配置迁移
mpt-workflow migrate --apply                 # 写入 schema_version，删除机器相关的 root
mpt-workflow gc                              # dry-run，只报告
mpt-workflow gc --apply                      # 消息超过 1000 条时退役最旧的已处理消息；清理旧审批/presence/lock、过期 Orca 绑定/reservation/outbox/lane
mpt-workflow gc --apply --max-messages 5000  # 提高消息总量上限
mpt-workflow gc --apply --evidence-days 90   # 同时删除 90 天前的完整证据日志
```

`gc` 默认不删除，`--apply` 才执行。未读消息和待批准审批永远不会被删除；
消息按总量退役：活跃消息超过 `--max-messages`（默认 1000）时，从最旧的已处理消息开始删除，未读/未 ack 的不动。
审批和 presence 仍按 `--older-than`（默认 30 天）处理；证据默认保留，只有显式 `--evidence-days` 才清理。同一个截止时间也会清理终态 Orca 绑定、未 claim 的 reservation、`orca/outbox` 邮件副本、已 released/failed 的 lane 记录，以及过期的 per-session 角色 lease（保留当前会话）。

## 语言与客户端

本项目**中文优先**：CLI 输出、看板、MCP 工具描述和 server instructions 都是中文；
英文 README 用于发现项目。我们不做“只翻译一半”的 UI；完整 locale 层是 1.0 之后
按需求决定的事情。

**Claude Code 是完整 hook 支持的客户端**：`PreToolUse` / `SessionStart` hook 是
角色 ACL 和命令拦截的真正执行边界（`--install-hooks`）。**Codex / dsh 已支持协作接入**：
它们通过用户级 MCP 注册 + 项目 `AGENTS.md` + 角色映射参与同一流程（Codex 可作 main，
Claude Code / dsh 可作开发 agent），但没有默认 `PreToolUse` hook 时只有 MCP 工具
ACL、git pre-commit scope 和审批快照兜底；其他 MCP stdio 客户端仍不在支持范围内。
详见 [docs/heterogeneous-agents.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/heterogeneous-agents.md)
与 [docs/support-scope.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/support-scope.md)。

## 与现有文档系统的关系

- **保留**：伞仓 `docs/` 的调研事实、契约文档、MS-N 快照、`milestone/SKILL.md`。
- **接管**：PLAN/TODO 的状态流转、问答板、验收门禁、提交审批、跨会话状态。
- **不接管**：代码实现、git 分支策略、部署。

## 与设计稿 v0.1 的差异

[docs/design-notes-v0.1.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/design-notes-v0.1.md) 是原始需求稿。实现时有意改了几处，原因见各自条目：

| 设计稿 | 这里 | 原因 |
|---|---|---|
| 三个角色三个 server，靠工具列表过滤 | 一个 server + `bootstrap` 握手 | 项目 `.mcp.json` 对所有会话生效，三个 server 会全部暴露；stdio 每会话一个进程，握手等价且更简单 |
| 角色 ACL 由 MCP 写工具校验 | 同一 ACL 引擎同时用于 MCP 和 **PreToolUse hook** | agent 改文件用 Edit/Write，不经过 MCP；hook 才是真正的拦截层 |
| 40+ 工具 | 42 个 | `plan_write`/`todo_get` 之类是 Edit/Read 的薄包装，占 token、增加选错概率 |
| 前端放 v0.3 | 与 MCP 同期 | 问题转发（P2/P11）是最高频痛点，只有 UI 能根治 |
| `.workflow/repo.yaml` 放每个子仓 | 全部状态放伞仓 `.workflow/` | 少 4 份要同步的状态，且不污染子仓 diff |
| 手写 evidence | `evidence_run` 由 server 执行并绑定 tree oid | 手写证据无法验证 |
| MS 工具包 | v1 不做 | 低频操作，skill 已够用；先 `ms_check` 都不做，避免规则双份 |

## 边界与已知限制

- 角色是**自报**的：MCP stdio 每个会话一个进程，`bootstrap` 决定本会话权限；
  这防误操作，不防恶意。hook 通过 `WF_ROLE` 环境变量拿到同一个角色。
- Bash 的路径 ACL 只检查明显的重定向；`python -c "open(...)"` 之类拦不住。
  git 层有 pre-commit scope 检查兜底。
- 证据记录绑定 `tree oid`（含已跟踪改动）+ 未跟踪文件内容 hash；受验后改文件会被发现。
- 不做通知推送；状态靠每次工具调用和看板刷新。
- 不做多机/多人协作。

## 开发

```bash
npm run typecheck
npm run lint      # Biome：格式 + lint
npm run format    # Biome：写入安全修复
npm test          # node:test 全套（含示例、MCP stdio 与看板端到端）
npm run bench     # 合成多仓/多消息压测（见 docs/performance.md）
npm run build
node scripts/orca-smoke.mjs  # Orca 冒烟：默认 dry-run（见 docs/orca-smoke.md）
```

代码结构：

```
src/core/       解析、状态机、ACL、git、证据、审批、消息
src/mcp/        MCP server（42 个工具）
src/web/        HTTP API + 单页看板
src/cli.ts      init/status/doctor/web/mcp/hook
tests/          node:test
```

## 参与贡献

- 开发环境、测试、加一个 MCP 工具的步骤：[CONTRIBUTING.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/CONTRIBUTING.md)
- 安全模型与漏洞报告：[SECURITY.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/SECURITY.md)
- 行为准则：[CODE_OF_CONDUCT.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/CODE_OF_CONDUCT.md)
- 变更记录：[CHANGELOG.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/CHANGELOG.md)
- 架构与设计取舍：[docs/architecture.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/architecture.md)
- 真实多仓落地的习惯与反模式：[docs/field-notes.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/field-notes.md)
- 一次真实 4 仓/3 角色的命令级流程：[docs/real-usage.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/real-usage.md)
- 独立运维仓库模式（打包/部署/检查/回滚）：[docs/ops.md](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/docs/ops.md)

## 许可证

[MIT](https://github.com/Ye-Yu-Mo/mpt-workflow/blob/main/LICENSE)
