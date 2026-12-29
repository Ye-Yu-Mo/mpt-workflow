# Troubleshooting

Start with:

```bash
mpt-workflow doctor
```

`doctor` checks config, git state, missing documents, blocking questions,
runtime size and stale absolute CLI paths.

## `mpt-workflow: command not found`

- Install it: `npm install -g mpt-workflow`
- Or run `npx mpt-workflow <command>`.
- If you are **inside the `mpt-workflow` source checkout**, npm exec can confuse
  the local package name. Run `npx` from your workspace, or use the built CLI:
  `node /path/to/mpt-workflow/dist/cli.js`.

## MCP server does not load

- Confirm `.mcp.json` exists in the directory where the session starts (root and
  each repo). `init` writes both.
- Run `mpt-workflow doctor`: `stale-cli` means `.mcp.json` or a hook points at a
  `cli.js` that no longer exists (evicted npx cache, moved checkout, missing
  build).
- Fix by re-running `mpt-workflow init --install-hooks` (or `npm run build` in a
  source checkout), then restart the Claude Code session.
- `init` writes npx-pinned commands when run through npx, so the config survives
  cache eviction; a global install uses the absolute CLI path.

## My edits are not blocked by the role ACL

The ACL is enforced by hooks, and the role is self-declared:

- Every agent session must run `bootstrap(role="plan"|"todo"|"main", repo=...)`
  or start with `WF_ROLE` / `WF_REPO`.
- No role declared → the pre-tool hook only blocks commit/push; file writes are
  not checked.
- Hooks are not installed → run `mpt-workflow init --install-hooks`.
- `--no-verify` and `WF_ALLOW_COMMIT=1` bypass the guardrails by design; so does
  editing `.git/hooks`.
- Bash writes are only best-effort checked (obvious `>` redirects). Use the
  pre-commit hook as the backstop.

## Direct Orca CLI commands are refused

The pre-tool hook and `evidence_run` refuse direct Orca mutations for roles
other than `main`/`user`: `orca orchestration send` with any type other than
`worker_done`, `worker-start/stop/release`, `worktree` mutations, `repo add`,
and `orca agent/terminal/bot/chat send`. This is intentional (D-0001) so the
strict ladder and approval queue cannot be bypassed.

- To message another agent, use `send_message(to=..., kind="alert", ...)`
  (strict ladder: `todo`/`test` → `plan@same-repo`, `plan` → `main` or
  `todo`/`test@same-repo`, `ops` → `main`). mpt persists the message and
  delivers it through Orca mail.
- `main` and `user` are exempt and may run Orca CLI commands directly; ops
  mutations still go through `ops_request` → approval → `ops_apply`.
- Exception path: call `orca_request(command="<exact command>", reason="...")`,
  have `main`/`user` approve with `orca_approve(approval=...)` (or the user
  runs `mpt-workflow orca-approve <orc-id>`), then rerun the same command
  within 30 minutes. Pending requests show up as a `main` next action;
  `orca_approvals` / `mpt-workflow orca-list` show states, and
  `orca-cancel` withdraws one.
- Allowed for every role: `orca orchestration send --type worker_done`,
  `orchestration reply/check`, read-only queries (`worker-list/show/read`,
  `terminal list/show`, `status`, ...), browser tools (`orca tab create`,
  `orca snapshot --interactive`, `orca click`, `orca screenshot`), plugin
  commands and cleanup commands (`orca terminal close`,
  `orca workspace cleanup preview|run`).

## Completed work is piling up (lanes, worktrees, workers)

- `lane_merge` now auto-releases the lane after a successful merge
  (`release=false` keeps the worktree for inspection). A failed auto-release
  logs `lane_release ok=false` and leaves the lane `merged`.
- `main`/`user` can sweep leftovers with `housekeeping(apply=true)` or
  `mpt-workflow housekeeping --apply` (dry-run without `--apply`): it reconciles
  Orca workers, releases merged lanes (`state=merged`, or `committed` with a
  `merged_sha` ancestor of HEAD), and runs GC.
- Orca's own host-wide cleanup (`orca workspace cleanup rules/preview/run`)
  removes inactive/merged/unchanged worktrees, bot workspaces and automation
  terminals per the host rules; `preview` shows why each row is kept.

## `phase_update` is refused or changes a phase

- Updating a phase (`phase_update(phase, status)`) no longer silently accepts
  the previously active phase. If another phase is `active`, the call fails and
  names it; pass `accept_previous=true` to move the old phase to `accepted`.
- The output lists every transition (`P2: active -> accepted (auto,
  accept_previous)`, `P1: planned -> active`).
- Phase status is global (`program.yaml`), not per-session; `status` shows the
  current value and config version. Repositories are not locked to each other.

## A question is answered but never closes

Question status is `open → answered → closed` (`canceled` = withdrawn;
`applied` is a legacy state for hand-written files with a resolution but no
explicit status):

- The addressee answers with `answer(id, ...)`; the question board and `next`
  show that the asker must apply the answer and close it.
- The **asker** must then apply the decision — write it into `PLAN.md`,
  `TODO-Mn.md` or `decisions` — and call `close(id, resolution=...)`.
- A question that is only answered stays in `status`/`questions` as `answered`
  forever; `next` shows `应用回答并 close` for the asker.
- `applied` is derived when a `resolution` is present; `close` records it
  anyway. `canceled` means the question was withdrawn and needs no action.
- Only the asker (`from`), `main` or `user` can close; a blocking question
  blocks claim/complete/accept/reject until answered.

## A milestone transition is refused

- **blocking message**: `mpt-workflow inbox --role <role> --repo <repo>` then
  `mpt-workflow ack <msg-id>`. Only ack clears the block; marking read does not.
- **blocking question**: answer it in the dashboard or `docs/agent-questions.md`.
  `status` / `next` show the open blocker.
- **wrong state**: `claim` needs `todo_ready`/`rejected`; `complete` needs
  `implementing` and at least one evidence run; `accept` needs `review`, a
  passing evidence entry and a plan/main role.
- **no TODO**: `claim` requires `TODO-Mn.md`. Have the plan agent write it first.

## PLAN.md / TODO-Mn.md write is refused

The `pretool` hook validates these files before writing. Common messages and fixes:

- `缺少一级标题 "# PLAN: 标题"` / `至少需要一个里程碑`: add a `# PLAN: ...` title
  and at least one `| M1 | name | ... |` row or `### M1 — name` heading.
- `里程碑 id 必须形如 M1`: use `M` plus digits; `M-1`, `M1a` and `M2.1` are
  ignored by the parser.
- `缺少状态` / `状态值无效`: add `> 状态：待实现` or frontmatter `status:` using
  one of the documented labels.
- `缺少 - **影响文件**` / `影响文件必须是仓库相对路径`: add a bold
  `- **影响文件**：` block with repo-relative paths in backticks.
- `## 验收标准` error: add at least one `- [ ]` item under that heading.
- Bash redirects to `PLAN.md`/`TODO-Mn.md` are refused for agents; use
  `Write`/`Edit` so the content is checked.

## Commit is refused

- `审批 ... 尚未批准`: main/user must approve the one-shot approval:
  `mpt-workflow approve ap-...`, MCP `approve_commit`, or the dashboard.
- `工作区内容已变化`: a legacy approval (created before 1.1) had its worktree
  changed. Re-request and approve again. New approvals bind an immutable staged
  tree; worktree/staged changes after the request are not part of it.
- `文件已被其他提交修改`: another commit touched the same paths after the
  request. Re-run `commit_request`; disjoint advances are overlaid automatically.
- `审批 ... 已被 ... 取代`: a newer `commit_request` retired this approval. Use
  the new id (`mpt-workflow commit <new-id>`).
- `暂存区内容已变化`: a legacy staged-hash check failed. Re-request and
  approve again.
- An approval marked **已批准但已失效** is dead: the branch advanced. It is
  hidden behind “显示已失效”; run `commit_request` again.
- To commit only some files from a shared worktree, pass
  `commit_request(files=["src/a.ts", ...])`; the approval contains only those
  paths and the real index is never staged by the request.
- A pre-commit failure for one path can be handled narrowly with
  `mpt-workflow commit <id> --allow-path <path> --reason "..."` or
  `WF_ALLOW_PATHS=path WF_ALLOW_REASON="..."`; `WF_ALLOW_COMMIT=1` (legacy)
  still bypasses everything.
- `scope 检查未通过`: changed files are outside the current TODO's
  **影响文件** list (todo role) or violate the ACL. Update the TODO or revert.
- `pre-commit scope 检查未通过`: the git hook repeats the TODO/ACL check. The
  user can bypass with `WF_ALLOW_COMMIT=1` or `--no-verify`, but that is an
  explicit escape hatch.
- Bash `git commit` / `git push` is refused for `main`/`plan`/`todo` sessions.
  Use the MCP `commit` tool after approval; the human pushes.
- `mpt-workflow approve` / `mpt-workflow commit` are user actions too; the hook
  blocks them from agent Bash.
- Role/repo binding: `plan` and `todo` can only act on their bound repo. Use
  `main` for cross-repo work.
- `WF_ROLE` is case-sensitive (`main`, `plan`, `todo`, `user`); an invalid role
  or a missing `WF_REPO` makes the hook fail closed (exit 2).
- **Umbrella (`root`) commit refused**:
  - `只有 main/user 能提交伞仓`: `plan@repo`/`todo@repo` cannot commit root; ask
    the main or user session.
  - `伞仓提交包含不允许的路径`: only `CLAUDE.md`, `docs/**`, `milestone/**`,
    `.workflow/program.yaml` and `.workflow/.gitignore` are allowed. Move code
    into its component repo, and keep `.mcp.json`, `.claude/**` and runtime state
    out of the umbrella index.
  - `伞仓包含 gitlink/嵌套仓库`: a nested git repository (a component checked out
    inside the root) is staged. Add its directory to the root `.gitignore` (or
    `.git/info/exclude`) and commit it in its own repo.
  - `伞仓不是 git 仓库`: run `git init` in the workspace root first; root commits
    are optional, but they need a repository.
  - `伞仓没有可提交的改动`: nothing changed under the allowlist.
  - The user can still commit the umbrella by hand (`git commit`); the MCP flow
    exists so the diff is reviewed first.

## A `program.yaml` edit is not visible

- 1.0 reloads `program.yaml` when its mtime/size/inode changes: every MCP tool
  call, `status` and dashboard refresh checks it. No restart is needed.
- `status` prints the loaded content hash and load time. If it shows a parse
  error, the last good config is kept and state-changing tools are blocked;
  fix the YAML and retry.
- A running `mpt-workflow web` refreshes on each request; a CLI command starts a
  fresh `Workflow` and always reads the current file.

## A role is not applied / an old `role.json` exists

- Roles are stored per session (`runtime/sessions/<hash>.json`) keyed by
  `WF_SESSION`, Claude Code's session id, or the MCP connection. A global
  `runtime/role.json` from an older release is ignored; `doctor` warns about it
  and it can be deleted.
- Declare the role with `bootstrap(role, repo)` in the session, or pass
  `WF_ROLE`/`WF_REPO`. From a terminal, `mpt-workflow role ... --session ID`
  writes a specific session lease.
- `status` shows **当前会话** separately from per-repo state. There is no global
  active repo; several repos may implement in parallel.

## `evidence_run` fails or times out

- It runs `/bin/bash -lc <command>` **inside the repo**, as your user. Check the
  command works from the repo root.
- The default timeout is 15 minutes; pass `timeout_ms` for longer builds.
- A non-zero exit is recorded and does not pass acceptance. Re-run the command
  after fixing it.
- A timeout kills the whole process group (no orphan test processes).
- Evidence is written to `.workflow/runtime/evidence/<repo>/<M>/` (full log) and
  `<repo>/docs/evidence/<M>.jsonl` (tracked, truncated output). The TODO is not
  modified; legacy `## 证据记录` sections are still read.
- Evidence output is fenced and parsed fence-aware: a test printing `### E2`,
  `exit: 0` or `## 验收记录` cannot create a fake entry or cut the section
  short. Only the metadata lines before the fence are treated as evidence.

## Dashboard is blank or returns 403

- Open `http://127.0.0.1:<port>`, not a LAN hostname. The server binds loopback
  and rejects non-local `Host` headers.
- Cross-origin writes are refused. Use the dashboard directly; do not embed it
  in another page.
- If the page shows a load error, use its **重试** button and check the terminal
  running `mpt-workflow web`.
- Only these write actions exist: answer/close a question, approve or
  batch-approve a commit, approve/batch-approve or cancel an ops request, and
  ack/read/cancel an alert.

## `gc` / runtime growth

- `mpt-workflow gc` is a **dry run**. It lists messages that would be retired,
  used approvals, stale presence and stale locks.
- `mpt-workflow gc --apply` retires the oldest processed messages once the
  active store exceeds `--max-messages` (default 1000). Unread messages and
  pending approvals are never deleted.
- Evidence is kept unless you pass `--evidence-days N`.
- `--older-than N` changes the approval/presence threshold (default 30 days).
- `doctor` warns when `runtime/` exceeds 100 MB.

## Node.js / platform

- Node.js **22+** is required.
- macOS, Linux and WSL2 are supported. Native Windows is not supported yet:
  `evidence_run` and the hooks use bash. See
  [platform-support.md](platform-support.md).

## Where state lives

```
<root>/.workflow/program.yaml    tracked; program, repos, phases, contracts
<root>/.workflow/runtime/        gitignored; messages, approvals, evidence, events, locks
<repo>/PLAN.md                   milestone list
<repo>/TODO-Mn.md                status, declared files, acceptance, evidence
<repo>/docs/agent-questions.md   questions and answers
```

There is no status database. Deleting `runtime/` loses messages/approvals/audit
but not the plan state; `status` rebuilds from Markdown and git.
