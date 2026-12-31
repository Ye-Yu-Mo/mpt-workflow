# Multi-domain main actors (`main@<domain>`)

Optional support for several domain mains (for example Orca bot mains) that
own a subset of repos, while the global `main` keeps infra/ops and root
policy. **Without `orca.domains` everything behaves exactly as a single main.**

## Configuration

```yaml
orca:
  domains:
    - id: data
      mailbox: bot:data-main
      repos: [market_data, quant-core, factor-research]
    - id: ft
      mailbox: bot:ft-main
      repos: [ft_slicing, stock_broker_ft_server]
    - id: console
      mailbox: bot:console-main
      repos: [console]
    - id: air
      mailbox: bot:air-main
      repos: [a_server]
```

- Each domain becomes a main actor `main@<domain>`. `main@<repo>` is accepted
  as an alias and canonicalizes to the domain that owns the repo.
- `mailbox` can be an Orca bot address (`bot:<name>`) or any Orca chat/terminal
  mailbox (`orca_session_id:...`, `term_...`). `bot:<name>` also implies the
  writable bot home `~/.orca/bots/<name>/**`.
- The global `main` (no domain) stays the owner of root umbrella files,
  program configuration, and infra/ops.

## Declaring the role

- MCP: `bootstrap(role="main", domain="data", mailbox="bot:data-main")`
- CLI: `mpt-workflow role main@data --mailbox bot:data-main`
  (or `mpt-workflow role main --domain data`)
- Env: `WF_ROLE=main@data` or `WF_ROLE=main` + `WF_DOMAIN=data`, optionally
  `WF_BOT_HOME=/path/to/bot-home` and `WF_MAILBOX=bot:data-main`.

## Routing

- `plan@repo -> main@domain(repo)` for `send_message`, `ask`, approvals and
  alerts; `todo`/`test` still report to their `plan@repo`. Cross-domain/root
  traffic goes through the global `main`.
- `next` / `commit_approvals` for a domain main show only its repo scope.
- Workers started by a domain main record `parent = main@domain`; their
  reports, blocking alerts and commit requests route back to that domain main.
- `mailbox=bot:<name>` is delivered with `orca orchestration send --to
  bot:<name>` and relay bodies include `bootstrap(role="main", domain="...")`.

## ACL / hook boundaries

| Capability | Global `main` | Domain `main@<domain>` |
|---|---|---|
| Write own domain repo roots, lane worktrees, PLAN/TODO/docs | yes | yes |
| Write other domain repos | yes | **no** |
| Write umbrella root (`program.yaml`, root `.gitignore`, ...) | yes | **no** |
| Write `~/.orca/bots/<name>/**` | user/own | yes (from `bot:<name>` or `WF_BOT_HOME`) |
| Orca orchestration commands (`worker-start/stop/dispatch`, ...) | yes | yes |
| `ops_request` / `ops_apply` / `ops_approve` / incident windows | yes/user | **no** |
| Spawn `plan` in own domain | yes | yes |
| Spawn `ops` / other domain | yes | **no** |
| Approve/merge/release own domain commits & lanes | yes | yes |
| Edit root commit whitelist / Markdown whitelist / global phase | yes | **no** |

Domain mains are still `role: main` for the `orca` command guard, but `git push`,
remote `ops` shell commands and user-only CLI (`approve`, `commit`, `ops-*`,
`init`, `migrate`) are refused by the hook.

## lane_sync

When a TODO expands on canonical after a lane started, main (or a domain main
for its own repo, or the same-repo plan) can call:

```text
lane_sync(repo="repo-a", milestone="M1")            # default: canonical PLAN + TODO-M1
lane_sync(lane="repo-a-M1-xxxx", files=["TODO-M1.md", "docs/design.md"])
```

It copies the listed canonical files into the lane worktree without
committing; the lane worker/commit_request then includes them normally. No
manual `git -C lane merge --ff-only` or cherry-pick is required.

## Migration / compatibility

1. Add `orca.domains` and the bot mailboxes to `program.yaml` (optional).
2. Restart or re-bootstrap domain main sessions with `role="main"` +
   `domain="<id>"`; existing single-main leases keep working.
3. Keep global `main` for infra/ops and root; do not give domain bots
   `ops_request`/`ops_apply`.
4. Removing `orca.domains` restores the previous single-main behavior.
