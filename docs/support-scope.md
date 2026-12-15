# Language and client support

Decided for the 0.x line (2026-11-25) and kept for 1.x. This is a scope
decision, not a bug.

## Language: Chinese-first

The product is **Chinese-first**:

- CLI output, errors, status text and the dashboard are Chinese.
- MCP tool descriptions, tool results and the server `instructions` are Chinese.
- `README.zh-CN.md` is Chinese. Most documents under `docs/` are English; the
  historical design notes are Chinese.
- `README.md` is English for discovery.

We deliberately do **not** half-translate. A mixed UI is worse than a consistent
one, and the model-facing tool descriptions are part of the runtime contract.

A full locale layer (`WF_LANG` / `LANG`, English tool descriptions and CLI
messages) is a post-1.0 option, driven by demand. Until then:

- English readers can follow the README and use the commands; runtime output is
  Chinese.
- Contributions that translate only part of the UI will be asked to either
  finish the locale layer or keep the Chinese wording.

Why: the primary users work in Chinese, the workflow vocabulary (PLAN/TODO/验收)
is already Chinese, and maintaining two complete translations is a real cost.

## Clients: Claude Code, Codex and dsh

### Claude Code (full hook support)

**Claude Code is the full-enforcement client.** It provides both halves of the
design:

1. MCP over stdio (`mpt-workflow mcp`).
2. `PreToolUse` / `SessionStart` hooks, which are the actual enforcement
   boundary for file writes, `git push`, direct Orca mutations and commits.

`mpt-workflow init --install-hooks` writes `.claude/settings.json`. Declare the
role per session with `WF_ROLE` / `WF_REPO` or the `bootstrap` tool.

### Codex and dsh (supported collaborators, cooperative enforcement)

Codex and dsh are supported for heterogeneous collaboration: Codex as `main`
and Claude Code or dsh as development agents (or any mix allowed by the role
ladder). Both can use the same workflow:

- `init` and lane preparation write a managed `AGENTS.md` block (both agents
  read project `AGENTS.md`), and `mpt-workflow agent-setup` prints copy-paste
  MCP registration snippets for the user-level configs (Codex
  `~/.codex/config.toml`; dsh `@deepseek-ai/dsh-mcp-client` profile patch).
  mpt does not edit those user-global configs.
- `orca.spawn.agents` maps roles to Orca agent ids (`main`, `plan`, `todo`,
  `test`, `ops`); `agent_spawn(agent=...)` overrides per call.
- In Orca terminals, `ORCA_TERMINAL_HANDLE` / pane env gives the agent a stable
  session key, so `bootstrap` and the git pre-commit hook resolve the same role
  lease without `CLAUDE_CODE_SESSION_ID`.

**Enforcement without Claude Code hooks is cooperative, not tool-call-level.**
Only the MCP tool ACL, the git pre-commit scope/ACL check and approval
snapshots protect the workspace:

- direct `Edit`/`Write`/`Bash` are not intercepted; direct `git commit` is
  only checked for scope/ACL (not approval-gated), and `git push` / direct Orca
  CLI mutations are not blocked by a hook;
- `AGENTS.md` and the generated briefs require agents to use the mpt tools;
- roles are still self-declared and all agents share one OS user.

Do not give a no-hook agent actions that need hard blocking; use a Claude Code
session for those or review its work. Selection of an Orca agent id is per
`agent_spawn` call or per role in `program.yaml`. See
[docs/heterogeneous-agents.md](heterogeneous-agents.md) for setup.

### Other MCP clients

The MCP server itself is standard stdio, so another client may connect to it.
Apart from Codex and dsh, that is **not a supported configuration yet**:
without hooks or an `AGENTS.md` setup path, only the MCP tools and the git
pre-commit hook enforce anything. Cursor, VS Code, Zed and others are not
documented; open an issue with the client and version if you need one.

## Platform

macOS, Linux and WSL2 are supported; native Windows is deferred. See
[platform-support.md](platform-support.md).

## What would change these decisions

- Repeated requests or issues from non-Chinese users, or a maintainer willing to
  own a complete locale layer.
- A client with a hook API equivalent to Claude Code's, plus CI coverage for it.
- A funded/sustained translation effort; then tool descriptions and CLI strings
  can move to English by default while keeping Chinese docs.
