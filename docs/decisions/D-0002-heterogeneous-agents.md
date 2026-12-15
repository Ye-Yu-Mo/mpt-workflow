# D-0002: Heterogeneous agent collaboration (Codex main, Claude Code / dsh dev)

- status: accepted
- date: 2026-12-15
- owner: main
- related: PLAN.md, TODO-M6, `docs/heterogeneous-agents.md`, `docs/support-scope.md`

## Context

Orca can launch many agent kinds (Claude Code, Codex, dsh, Gemini, ...). Orca
already supplies the agent-agnostic transport and lifecycle: mailboxes, wake-ups,
supervised workers and worktrees. mpt-workflow supplies the shared state plane,
role ladder, approvals and lanes, but its setup path assumed Claude Code:
`init`/lane preparation only wrote `.mcp.json` and `.claude/settings.json`, the
MCP guidance only existed in Claude Code skills, and non-Claude sessions had no
stable session key for the git pre-commit role lease.

The user wants to use Codex as the `main` agent and Claude Code or dsh as
development agents while developing with this workflow.

## Decision

1. **First-class support for Codex, Claude Code and dsh.** Codex as `main`,
   Claude Code or dsh as development agents (any role mix allowed by the
   ladder). Codex and dsh are supported collaborators, not full-hook clients.
2. **Project files + manual global registration.** `init` and lane preparation
   write a managed `AGENTS.md` block (both Codex and dsh read it); `mpt-workflow
   agent-setup` prints copy-paste MCP registration snippets for the user-level
   Codex (`~/.codex/config.toml`) and dsh (`@deepseek-ai/dsh-mcp-client` profile
   patch) configs. mpt never edits user-global agent configuration. Generated
   `AGENTS.md` is excluded via `.git/info/exclude` by default and can be tracked
   by removing that entry.
3. **Per-role agent mapping.** `orca.spawn.agents` maps `main`/`plan`/`todo`/
   `test`/`ops` to Orca agent ids; `agent_spawn(agent=...)` overrides per call;
   `orca.spawn.agent` stays as the global fallback for compatibility.
4. **Cooperative enforcement for no-hook agents.** Codex/dsh rely on the MCP
   tool ACL, git pre-commit scope/ACL checks and approval snapshots; no shell
   wrapper/shim is added. Claude Code keeps full `PreToolUse` enforcement. The
   Orca terminal/pane env is used as a stable session key so `bootstrap` and
   the pre-commit role lease agree without `CLAUDE_CODE_SESSION_ID`.
5. **Document the boundary.** `docs/support-scope.md` states that direct file
   writes, `git push` and direct Orca CLI mutations are not intercepted for
   no-hook agents; `AGENTS.md` requires them to use the mpt tools.

## Consequences

- Existing Claude Code workspaces keep their behavior; new files are additive
  (`AGENTS.md`, runtime snippets) and excluded from git status.
- A workspace without `orca.spawn.agents` still defaults to `claude`.
- No new MCP tool names or input fields are added, preserving the 1.0 contract.
- Codex/dsh sessions in Orca terminals now resolve the same per-session lease
  in pre-commit; outside Orca they must set `WF_ROLE`/`WF_REPO`/`WF_SESSION`.
- Users who want `AGENTS.md` tracked must remove the `.git/info/exclude` entry.

## Alternatives considered

- **Auto-edit `~/.codex/config.toml` and `~/.dsh` profiles** — rejected: global
  user config is shared across workspaces and agent versions; failures would
  touch the user's environment. Generated snippets + printed commands are safer.
- **Add a PATH shim / shell wrapper for Codex/dsh** — rejected for this round:
  it adds maintenance and platform-specific fragility; MCP ACL + pre-commit +
  approvals cover the accidental-mistake model.
- **Keep Claude Code as the only supported client** — rejected: it blocks the
  requested heterogeneous workflow; Orca already supplies the transport.
- **Per-role mapping only as an `agent_spawn` argument** — rejected: callers
  would repeat the mapping on every spawn and drift; config gives one source of
  truth with per-call override.
