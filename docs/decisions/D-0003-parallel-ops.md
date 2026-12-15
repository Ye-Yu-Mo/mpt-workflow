# D-0003: Parallel ops agents and resource-confirmed parallel actions

- status: accepted
- date: 2026-12-15
- owner: main
- related: PLAN.md, TODO-M7, `docs/ops.md`, `docs/architecture.md`

## Context

Development runs in parallel per repo/milestone via worktree lanes, but ops runs
are effectively serialized: only one active binding exists per `ops@repo`, ops
approvals share no resource model, and there is no way for main to explicitly
confirm that two overlapping operations are safe to run concurrently. In a
real workspace with many releases, this makes deployment/check throughput the
bottleneck while development stays fast.

## Decision

1. **Multiple ops workers per repo.** `agent_spawn(role="ops", milestone="Mn")`
   creates a run-scoped actor `ops@repo/Mn` and reservation; different
   milestones can run in parallel in the same or different ops repos. Omitting
   the milestone keeps the legacy single `ops@repo` worker. Ops runs share the
   canonical repo (no git worktree lane is required).
2. **Declared resource keys.** `ops_request` accepts optional
   `resources: string[]`; `target` is always included and extra keys can name
   hosts, services, ports or other shared resources. Resource keys are
   normalized (trim/dedupe, case-insensitive overlap) and bound into the
   approval content hash; legacy approvals without `resources` fall back to
   `[target]`.
3. **Conflict gate with explicit main confirmation.** Active approvals =
   approved (awaiting execution) or in-flight, and sharing a resource key
   conflicts by default:
   - `ops_approve` refuses overlapping approvals unless main/user passes
     `confirm_parallel=true` and a non-empty `parallel_reason`; the confirmation
     (`parallel_confirmed_by`, `parallel_confirmed_at`, `parallel_confirm_reason`,
     `parallel_confirmed_with`) is stored on the approval.
   - `ops_apply` re-checks active/in-flight conflicts and requires the pair to
     have a recorded parallel confirmation; otherwise it refuses before
     consuming the one-shot approval.
   - Approve and apply-start state changes serialize on a short `ops-state`
     lock, so concurrent approvals/starts cannot both miss each other.
   - Incident auto-approval records an explicit break-glass confirmation
     against currently active conflicting approvals.
4. **Single-item approvals, parallel apply.** Keep one approval per action with
   the existing one-shot, content-hashed semantics; multiple confirmed or
   disjoint approvals can execute concurrently through `ops_apply`.
5. **Visibility.** `ops_approvals`, `ops-list`, the dashboard API/UI show
   resources, conflicts and parallel confirmations; CLI `ops-approve` gains
   `--confirm-parallel` / `--parallel-reason`.

## Consequences

- Routine overlapping operations now need explicit main confirmation + reason
  instead of silently racing; disjoint resources continue to approve/apply
  without extra steps.
- Existing approvals and tests that approve two same-target pending requests in
  one batch now fail closed until confirmed with a reason.
- `ops_request`/`ops_approve` gain additive optional MCP input fields
  (`resources`, `confirm_parallel`, `parallel_reason`), preserving the 1.0
  contract.
- Ops workers with a milestone no longer trigger lane-not-found errors in the
  hooks; pre-commit scope uses the bound milestone and the canonical checkout.
- Giving two workers the same `(repo, milestone)` is still single-writer;
  parallel runs must use distinct milestones.

## Alternatives considered

- **No automatic conflict detection, only main's judgment** — rejected: easy to
  miss overlapping hosts/services; a structured resource key catches the common
  case and records why main allowed the overlap.
- **Serialize all ops through one global lock** — rejected: that is the status
  quo that makes ops slow; it also does not help different hosts.
- **Per-approval disposable ops workers** — rejected for this round: ops keeps
  canonical run files and evidence; actor identity per milestone is enough for
  parallel runs without introducing git worktree lanes for deployment repos.
