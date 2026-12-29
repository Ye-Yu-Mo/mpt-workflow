# Orca plugin

`orca-plugin/` is a thin Orca plugin adapter for mpt-workflow. The state machine,
MCP server, CLI and Orca worker/worktree integration stay in the main package;
the plugin only wires them into Orca's plugin surfaces. Requires Orca
`>=1.4.276`.

## What it contributes

| Surface | Manifest entry | Behaviour |
|---|---|---|
| MCP server | `contributes.mcpServers` (`workflow`) | Offers `mpt-workflow mcp` to agents Orca launches on this host. The MCP server resolves the workspace root from its working directory (`.workflow/program.yaml` or `.mpt-root`). |
| Sidebar panel | `contributes.panels` (`dashboard`, `ui: "components"`) | Dashboard with tabs for status, next actions, user inbox, open questions, pending/stale commit approvals and timeboxes. Read-only snapshot via `dashboard.get`; write actions via `approval.approve`, `approval.cancel`, `question.answer`, `message.read`, `message.ack`, `timebox.done`, `timebox.extend`, `timebox.approve-extension`. The panel refreshes on open, manually, and every 15 s; destructive actions use an inline two-step confirmation. |
| Status bar | `contributes.statusBarItems` (`status`) | Shows the focused workspace's current milestone and status, unread messages and blocking questions. Hidden when the focused workspace is not an mpt-workflow root. |
| Command | `contributes.commands` (`refresh`) | `mpt-workflow: 刷新状态` in the command palette; clicking the status bar item also runs it. |
| Event | `contributes.events` (`workspace.changed`) | Re-reads and repushes the status bar when the focused workspace or its terminals change. |
| Settings | `contributes.settings` | `command` (default `mpt-workflow`) and `refreshSeconds` (default 15, 2–60). |

Capabilities requested: `workspace:read` and `settings:own`. The plugin worker
is `trusted-worker` (Node code running as your user account) and shells out to
the `mpt-workflow` CLI for `status --json`, `inbox --json`, `questions --json`,
`approvals --json --all`, `timebox-list --json --all`, and the user action
commands (`approve`, `cancel`, `answer`, `read`, `ack`, `timebox-done`,
`timebox-extend`, `timebox-approve-extension`); arguments are passed as an
argv array, never a shell. The panel renders with Orca components (no build
step) and talks to its worker through `plugin.request`; the inbox tab reads the
`user` inbox (`--role user --all`), matching the existing web dashboard's human
view. Failed optional sections are listed in a warning callout instead of
hiding the rest of the snapshot.

The timebox action requests need a CLI that includes the `timebox-done`,
`timebox-extend` and `timebox-approve-extension` commands (added with this
plugin change); an older globally installed CLI will report an unknown command
for those buttons while approvals, questions and messages still work.

## Delivery / install

The plugin path for a folder install is `local.mpt-workflow`. Inspect what it
asks for, then install with the fingerprint Orca prints:

```bash
orca plugin types orca-plugin
orca plugin validate orca-plugin --json
orca plugin inspect orca-plugin --json
orca plugin test orca-plugin --json
orca plugin check orca-plugin --json
orca plugin install ./orca-plugin --approve <fingerprint>
```

For development, `orca plugin dev watch orca-plugin` loads the folder and
reloads on save; Ctrl-C unloads it. Delete `.orca/` (gitignored) or regenerate
it with `orca plugin types orca-plugin` after changing Orca versions.

`mpt-workflow` must be on `PATH` for the MCP server contribution (or run the
plugin from a shell whose PATH has it). The status bar worker's CLI can be
overridden in the plugin's Settings with `command`.

## Coexistence with Claude Code hooks and `.mcp.json`

- `init --install-hooks` still writes `.claude/settings.json` and per-repo
  `.mcp.json`. The Orca plugin is additive: it serves Orca-launched agents and
  the status bar, and does not replace Claude Code `PreToolUse` hooks,
  pre-commit scope checks or the dashboard.
- The MCP contribution is host-wide (`workflow`); if Orca also sees a workspace
  `.mcp.json` with a `workflow` entry, verify Orca deduplicates them before
  removing `.mcp.json` from Orca workspaces.
- Enable the contributed MCP server under Settings → MCP servers; Orca lists it
  under "From plugins".

## Relationship to Orca orchestration

Orca's bundled `orchestration` skill drives worker starts, Runs/Tasks, mail and
`worker_done` through `orca orchestration ...`. mpt-workflow already wraps the
verbs it needs in `src/core/orca.ts` (`agent_spawn`, `send_message`,
`worker_done`, lanes, reconcile) and keeps its own durable message store and
role ladder; the plugin does not call orchestration host APIs (the plugin host
API does not expose mailboxes or worker dispatch). Later hook work can observe
Orca orchestration dispatches through `agent.prompt.before` (`inputKind:
"orchestration"`) and `agent.launch.before`, but orchestration itself remains
CLI/state-plane work in mpt-workflow.

## Not yet

- Sending new messages, assigning timeboxes or editing files from the panel.
- `contributes.hooks` (`agent.tool.before` for Orca-launched Claude Code,
  `terminal.send`); hooks have a 2 s budget and fail-open unless
  `onError: "deny"`.
- Skills: `contributes.skills` is reserved by Orca and cannot be populated yet;
  the Claude Code plugin in `.claude-plugin/` stays separate.
