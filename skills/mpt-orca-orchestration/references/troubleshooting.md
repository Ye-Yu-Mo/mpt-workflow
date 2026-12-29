# Troubleshooting

| Symptom | Cause | Action |
|---|---|---|
| `角色 ... 已被另一个活跃会话占用` | duplicate live binding | stop/close the old session, or `bootstrap(takeover=true)` |
| `预留不匹配` | wrong role/repo/milestone in bootstrap | use the reservation/role from the brief |
| `Orca 未启用` | no Orca env / `orca.enabled=false` | run inside Orca, or set `orca.enabled: true` |
| `Orca 邮箱：未探测到` | the terminal/chat identity was not resolved | use `agent_status`, or pass `mailbox="term_..."` |
| Orca mail not arriving | recipient busy, no mailbox, or stale handle | `agent_status(refresh=true)`; the mpt message is still in the queue |
| `创建 lane worktree 失败` | Orca repo missing or HEAD invalid | `orca repo add --path <repo>`; commit TODO first |
| `TODO ... 还没有提交到 canonical HEAD` | lane base lacks the TODO | commit PLAN/TODO, then respawn |
| `lane 影响文件 ... 重叠` | another lane touches the same files | split scope or use `allow_overlap=true` |
| `worker-start 失败` | agent/setup not ready | follow `failedStage`; the worktree is kept for recovery |
| `停止失败` / `stop_unknown` | Orca could not prove exit | inspect `agent_status`/worker-show; do not retry blindly |
| `审批 ... 的 lane 分支已变化` | worktree rebuilt or branch moved | re-request the commit |
| `lane 尚未合并` | release before merge | `lane_merge` first, or main `force` |
| merged lanes / workers / worktrees piling up | `lane_merge` with `release=false`, old runs, or missed reconcile | `housekeeping(apply=true)` / `mpt-workflow housekeeping --apply`; Orca `workspace cleanup preview|run` |
| `orca terminal send` refused | non-main role + direct Orca mutation | `send_message` (Orca mail) or `orca_request` → `main`/`user` `orca_approve` |
| `scope 检查未通过` | change outside TODO impact files | update the TODO or revert the file |
| `canonical 工作区有未提交改动` before merge | dirty canonical | commit/stash first |

## Locks and state

Lane records live under `.workflow/runtime/lanes/`. The registry is
authoritative; check `agent_status` and `status`. Do not hand-edit lane JSON.

## Residual risks

Bash can still write `.mpt-root`/`.mpt-lane.json` or run
`git commit --no-verify`; hooks/ACL are guardrails, not a sandbox. The user is
the final authority.
