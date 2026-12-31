# Documentation

| Document | What it covers |
|---|---|
| [architecture.md](architecture.md) | Layers, state machines, ACL, enforcement, evidence, messaging, storage, rejected alternatives |
| [document-hierarchy.md](document-hierarchy.md) | Decisions/proposals/milestones ownership, ACL boundaries and the 1.14 TDD handoff (default flow) |
| [orca-smoke.md](orca-smoke.md) | Disposable real-Orca smoke: dry run by default, `--live` for a temp repo/worktree/worker |
| [design-1.0-contract.md](design-1.0-contract.md) | What 1.0 freezes: MCP tools, `program.yaml`, Markdown contracts, CLI, hooks; change policy and migration |
| [upgrade-1.0.md](upgrade-1.0.md) | Upgrading a 0.x workspace: `migrate`, `schema_version`, verification and rollback |
| [deprecation.md](deprecation.md) | 1.0 deprecation policy and ledger |
| [requirements-messaging.md](requirements-messaging.md) | Requirement-to-implementation mapping for the messaging layer (v0.1) |
| [design-notes-v0.1.md](design-notes-v0.1.md) | Original design draft (Chinese). Some paths refer to the source project's umbrella repo. |
| [requirements-agent-messaging-v0.1.md](requirements-agent-messaging-v0.1.md) | Original messaging requirements (Chinese), as received |
| [platform-support.md](platform-support.md) | Supported platforms and the native-Windows gap |
| [support-scope.md](support-scope.md) | Chinese-first language policy; Claude Code hook support and Codex/dsh collaboration boundary |
| [heterogeneous-agents.md](heterogeneous-agents.md) | Codex main / Claude Code and dsh development agents: agent mapping, AGENTS.md, MCP snippets and no-hook enforcement boundary |
| [releasing.md](releasing.md) | Version bump, tag, npm publish and release workflow |
| [troubleshooting.md](troubleshooting.md) | Role/ACL, hooks, blocking questions and alerts, commits, evidence, dashboard and `gc` |
| [performance.md](performance.md) | Synthetic load benchmark, numbers and scaling notes |
| [field-notes.md](field-notes.md) | Field notes from a real 4-repo rollout: habits, anti-patterns, case notes |
| [real-usage.md](real-usage.md) | Command-level walkthrough of a real 4-repo, 3-role program, milestone by milestone |
| [ops.md](ops.md) | Running packaging/deploy/checks as a dedicated `ops` repo under `main` |
| [timebox.md](timebox.md) | Superior→subordinate time windows: MCP tools, checkpoints/escalation tick, extension approval, dashboard cards/Gantt |
| [incidents.md](incidents.md) | Incident windows, emergency ops and the required postmortem |
| [skills.md](skills.md) | Claude Code plugin/skills that pair with the MCP server |
| [orca-plugin.md](orca-plugin.md) | Orca plugin adapter: contributed MCP server, status bar, settings and dev workflow |
| [multi-domain-main.md](multi-domain-main.md) | Optional domain mains (`main@<domain>` / bot mailboxes): config, routing, ACL boundaries and `lane_sync` |
| [../examples/README.md](../examples/README.md) | Runnable minimal, multi-repo, Rust and ops workspaces |

The user-facing documentation lives in the repository root:
[README.md](../README.md), [CONTRIBUTING.md](../CONTRIBUTING.md),
[SECURITY.md](../SECURITY.md), [CHANGELOG.md](../CHANGELOG.md),
[ROADMAP.md](../ROADMAP.md).

Historical drafts (`design-notes-v0.1.md`, `requirements-agent-messaging-v0.1.md`)
predate the rename and still use the original package name `workflow-mcp`.
The current package and command are `mpt-workflow`.
