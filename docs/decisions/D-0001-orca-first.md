# D-0001: Orca-first control plane and strict role ladder

- status: accepted
- date: 2026-12-11
- owner: main
- related: PLAN.md, TODO-M1, `docs/architecture.md`

## Context

The `trade_system` workspace has been running mpt-workflow under Orca for two
weeks (21 repos, 200+ milestones, 100+ supervised workers). Live data shows
Orca already removes the human from routine approvals: on 2026-12-11 the user
made 0 approval actions while `main` made 75. The remaining coordination cost
is agent-level: 4% of Orca deliveries still fail, 17 workers are failed/needs
release, and `mpt` does not reconcile Orca worker state into lane/status/next.

At the same time, the effective message hierarchy was `legacy` because the
workspace has no `orca:` block: `normalizeOrca(undefined)` returns `undefined`,
so `MessageStore.strict` was false. Real data contains 96 `todo -> main`
non-blocking messages that the documented strict ladder would reject.

## Decision

1. **Strict `main -> plan -> todo` hierarchy.** Normal traffic and questions
   follow the ladder. `todo`/`test` reach only `plan@same-repo`; `plan` reaches
   `main` or `todo`/`test@same-repo`; `ops` reaches `main`; cross-repo goes
   through `main`. A `todo`/`test -> main` message is allowed only as an
   escalation (`blocking=true` or an incident/escalation ref).
2. **Orca is the primary control plane and transport.** Orca mail is the
   primary delivery/wake channel; the mpt message store stays as the durable
   audit and offline fallback. Direct `orca` CLI mutations are restricted for
   agents; only `worker_done` and read/reply operations are allowed.
3. **`main` approves the vast majority of commits/ops.** `user` handles
   explicit exceptions (production ops, protected paths, contract changes, or
   `governance.require_user_approval`). `plan` still owns milestone
   accept/reject; implementers never self-accept.
4. **Hybrid worker lifecycle.** `plan`/`ops` are long-lived; `todo` is
   long-lived for its milestone lane (green/classic through accept/reject and
   commit); `test` is disposable per red/verify phase.
5. **Multi-machine means one control host plus a shared workspace.** Remote
   Orca hosts run lane workers against the same absolute workspace root;
   canonical state and `.workflow` stay on the control host. Independent-clone
   federated workspaces are out of scope until a remote state API exists.

## Consequences

- A workspace without an `orca:` block now gets strict hierarchy when Orca is
  enabled; `orca.hierarchy: legacy` is the explicit opt-out.
- `todo`/`test` can no longer send routine commit-approval or status messages
  directly to `main`; those go through `plan` or the approval queue.
- `next` recommends `main` for pending commit approval, with `user` as the
  exception path.
- Agent Bash is refused for direct Orca `send` (except `worker_done`),
  `worker-start/stop/release`, `worktree` mutations and `repo add`; the mpt
  tools remain the only mutation path.
- Fetching/reconciling Orca worker state, releasing settled workers and
  multi-machine `--on` support become follow-up milestones (M3-M5).

## Alternatives considered

- **Legacy hierarchy by default** — rejected: it contradicts the documented
  ladder, allows implementation agents to bypass `plan`, and was only true by
  accident when `orca:` was absent.
- **Orca mail only, delete the mpt queue** — rejected: loses offline recovery,
  audit and the dashboard relay fallback.
- **Disposable todo per phase** — rejected: plan's accept/reject/commit
  instructions would target dead dispatches; the current failures are exactly
  this pattern.
- **Independent clones on each machine** — deferred: mpt has no remote state
  or merge protocol; it would create split-brain Markdown.
