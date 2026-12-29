# Orca CLI surface: what an agent may run

The mpt hook (`hook pretool`) and `evidence_run` only refuse a **blocklist** of
direct Orca mutations. Everything else is allowed for every role (main/user
are exempt from the blocklist entirely). If a command you need is refused,
request an exception instead of working around the hook.

## Refused for non-main/non-user roles

- `orca orchestration send` unless every `--type` is `worker_done`
- `orca orchestration worker-start|worker-stop|worker-release|worker-keep-open|task-create|task-update|dispatch`
- `orca worktree create|rm|remove|set|activate|lock|unlock|move|prune|repair`
- `orca repo add|remove|rm`
- `orca agent|terminal|bot|chat send`

Allowed for everyone: `orca orchestration send --type worker_done`,
`orca orchestration reply/check`, and read-only queries.

## Allowed (examples)

- Read-only: `orca status`, `agent list/show/read`, `terminal list/show/read`,
  `worktree list/show/ps`, `repo list/show`, `project list`, `plugin list/logs`,
  `skills list/get`, `orchestration worker-list/show/read`, `orchestration check`.
- Browser automation (Orca's embedded browser; load the Orca `orca-cli` skill
  with `orca skills get orca-cli` for the full syntax):

  ```bash
  PAGE=$(orca tab create --url 'http://127.0.0.1:3000/#/papers' --json | jq -r '.result.pageId')
  orca snapshot --page "$PAGE" --interactive
  orca click --page "$PAGE" --element @e3 --json
  orca screenshot --page "$PAGE"
  ```

- Plugin tools: `orca plugin validate|inspect|test|check|list|catalog list`,
  `orca plugin install ./orca-plugin --approve <fingerprint>`,
  `orca plugin dev watch|load|unload`.
- Cleanup / hygiene: `orca terminal close ...`,
  `orca workspace cleanup preview|run|rules|report`, `orca automations list`.
- Messaging other agents still goes through mpt `send_message` (it delivers
  through Orca mail); do not use `orca terminal send` to talk to agents.

## Exception requests

When a refused command is genuinely needed (for example `orca terminal send`
to a non-mpt terminal):

1. Call `orca_request(command="<exact command>", reason="why mpt tools can't do it")`.
2. `main` approves with `orca_approve(approval="orc-...")`, or the user runs
   `mpt-workflow orca-approve <orc-id>`. Pending requests also show up as a
   `main` next action; `orca_approvals` / `mpt-workflow orca-list` list them,
   `orca-cancel` withdraws one.
3. Run the **same command** within 30 minutes. Matching is token-based
   (quoting/whitespace differences are ignored); any other command is still
   refused, and `used_at` records the first use.
