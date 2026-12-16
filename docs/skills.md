# Claude Code skills and plugin

The MCP server is the enforcement plane; skills are the playbooks. Use both.
Codex and dsh do not load Claude Code skills; `init` writes a vendor-neutral
`AGENTS.md` managed block for them and `mpt-workflow agent-setup` prints their
MCP registration snippets (see [heterogeneous-agents.md](heterogeneous-agents.md)).

The repository ships a small Claude Code plugin with four skills:

| Skill | Use when |
|---|---|
| `mpt-main-intake` | main receives a large/ambiguous requirement; user intake and no-decision-without-asking |
| `mpt-milestone-loop` | plan/todo/test PLAN, TODO, evidence, accept and commit flow |
| `mpt-ops-incident` | deploy/restart/rollback approvals and incident break-glass |
| `mpt-orca-orchestration` | Orca identity, mail, spawn/stop, TDD handoffs and worktree lanes |

Skills do not replace MCP. They cannot enforce ACL, approvals or evidence; they
teach the agent which MCP tools to call and which hard rules apply. The MCP
server and pretool hooks remain authoritative.

Each skill uses progressive disclosure: a focused `SKILL.md` plus one level of
`references/` for templates, examples and edge cases. `evals/evals.json` holds
four smoke scenarios for plugin evaluation. Keep `SKILL.md` under 500 lines and
put detailed policy in references.

## Try it from a checkout

```bash
claude --plugin-dir /path/to/mpt-workflow
```

Or copy `skills/*` into `~/.claude/skills/` for a user-level install.

The project must still initialize and load the MCP server:

```bash
mpt-workflow init --root /path/to/workspace --repo <repo> --install-hooks
```

## Message and deployment rules

All playbooks share two hard rules:

1. **Ack first.** On receiving an alert, call `read_message(id)` then
   `ack_message(id)` before acting. An unacked blocking alert gates
   claim/complete/accept/reject and ops transitions.
2. **Deployment goes through main.** When implementation is done and needs
   deploy/restart/rollback, report directly to `main` with repo, milestone, SHA,
   target, artifact, rollback and verification. Do not bounce between todo and
   plan; main decides whether to call `ops_request` or hand it to the ops agent.

3. **Questions get an alert.** After `ask` creates a question for another agent,
   send that agent an alert with the question id; after `answer`, alert the
   asker. Questions addressed to `user` stay on the dashboard; do not message
   the user.

The relay station's copied prompt includes the same read → ack step before the
message bodies.

`main` is the default approver for commit and ops requests (including its own)
and has full git/CLI/file/Orca permissions (including force push and direct
commit/merge); other roles never push and keep their scoped ACLs. Ops safety
still applies to main: remote mutations go through `ops_request`/`ops_apply`.

## Boundary

- MCP/hooks refuse remote mutation commands, enforce ops/commit approval, and
  manage role ACL.
- Skills provide checklists, question protocol, and role playbooks.
- If a skill and the MCP server disagree, the server wins.
