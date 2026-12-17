# Roadmap

This project is 1.x stable. The priority remains a trustworthy workflow before a
larger feature surface.

## 1.20 — timeboxes

- [x] `timebox_*` MCP tools with superior→subordinate assignment, checkpoints, overdue escalation, check-ins and extension approval.
- [x] Web dashboard cards + Gantt view; CLI timebox-list/timebox-tick; auto-tick from dashboard or standalone tick.

## 1.19 — main full permissions

- [x] Main gets full ACL, CLI, git (including force push), Orca and spawn permissions.
- [x] Retain ops mutation boundary (`ops_request` → `ops_apply`) and command standards.

## 1.18 — workflow friction

- [x] Async `ops_apply` + `ops_status` with live logs and evidence finalization.
- [x] Approval hygiene: commit/reject invalidation, `approvals --cleanup`, live-only commit_approvals.
- [x] Orca ready-worker stop+release fallback and orphan reconcile; dead-mail fallback.
- [x] Ops command-style advisories and short-script/PID conventions documented.
- [x] Alert TTL (7 days), lower-noise role guidance, status timestamp fix.

## 1.17 — parallel ops

- [x] Ops workers use milestone as a parallel run identity `ops@repo/Mn`.
- [x] `ops_request(resources)` resource keys; default approval refuses active
      overlaps; `confirm_parallel` + `parallel_reason` records main's approval.
- [x] `ops_apply` re-checks conflicts; disjoint or confirmed approvals execute
      in parallel; CLI/dashboard/MCP show resources, conflicts and confirmations.
- [x] Codex MCP setup snippet passes Orca env vars (`env_vars`) so Codex main
      binds its mailbox and uses strict hierarchy.
- [x] Release 1.17.0 (parallel ops and Orca-mode Codex env passthrough).
- [x] Release 1.17.1 (fix `shellGuardText` hang on `var=$(...)` hook commands).

## Next — heterogeneous agents

- [x] Codex main + Claude Code / dsh development agents: `orca.spawn.agents`
      per-role mapping with per-call override.
- [x] Managed `AGENTS.md` in umbrella/repos/lanes and `mpt-workflow agent-setup`
      snippets for user-level Codex and dsh MCP registration.
- [x] Orca terminal/pane session key fallback so non-Claude agents share the
      role lease between bootstrap and git pre-commit.
- [x] Document the cooperative (MCP ACL + pre-commit + approvals) enforcement
      boundary for agents without PreToolUse hooks.
- [x] Release 1.16.0 (Codex main / Claude Code and dsh development agents).

## 1.13 — Orca orchestration, worktree lanes and docs Phase 1

- [x] Orca identity/mailbox binding, single-writer leases and spawn reservations.
- [x] Orca mail delivery with the existing relay format; ack replies.
- [x] Per-milestone worktree lanes, state overlay, lane-aware approvals/hooks.
- [x] `agent_spawn` / `agent_stop` / `agent_status` / `lane_merge` /
      `lane_release`.
- [x] Documentation Phase 1: `docs/decisions/`, `docs/proposals/`,
      `docs/milestones/` and ACL/owner rules.
- [x] Dashboard/CLI visibility; skill and contract updates.
- [x] Disposable Orca smoke (`scripts/orca-smoke.mjs`, `docs/orca-smoke.md`):
      dry run is safe for CI; `--live` is manual and approval-gated.
- [x] 1.13 ships in the 1.14.0 release (no separate 1.13.0 tag).

## 1.14 — TDD default flow

- [x] `test` role and TDD flow (red → green → verify → commit) behind
      `orca.tdd: true` in the 1.13 preview.
- [x] test-file hash freeze, structured `docs/milestones/Mn/handoff.md`,
      force+reason audit.
- [x] Flip TDD on by default for non-ops milestones: `orca.tdd: false` disables,
      TODO frontmatter `tdd: false` opts a milestone out, ops repos are exempt.
- [x] TDD phase UI and docs promoted from preview to the main flow: dashboard
      lane cards/milestone chips/Agents-Lanes panel, CLI status and the skills.
- [x] `red_reviewed=true` gate on `agent_spawn(todo, tdd_phase="green")`.
- [x] Release 1.14.0 (tag `v1.14.0`; npm publish runs on the tag).

## 1.15 — documentation layout (Phase 2)

- [x] `doc_layout: flat | docs` (program-wide with a per-repo override); `flat`
      stays the default.
- [x] docs layout: `docs/PLAN.md`, `docs/TODO-Mn.md`, and one question per file
      under `docs/questions/` with a generated `docs/agent-questions.md` index.
- [x] `mpt-workflow migrate --docs` preview/apply: moves documents, splits the
      question board, sets `doc_layout`, is idempotent and journaled.
- [x] ACL, hooks, status/doctor, the file API and lane worktrees follow the
      effective layout; half-migrated repos stay readable with a doctor warning.
- [x] Orca terminal/chat tabs named `repo · role · progress` on bootstrap and
      spawn (`orca.session_names: false` disables).
- [x] Release 1.15.0 (tag `v1.15.0`; npm publish runs on the tag).
- [x] Release 1.15.1 (classic `worktree="current"` milestone at bootstrap).

## 0.4 — hardening and first release

- [x] Trust-chain fixes: data-safe reads, evidence placement, real commit scope,
      derived `committed` state.
- [x] Package as `mpt-workflow` with `mpt-workflow` / `mpt` binaries.
- [x] Coverage gate, CodeQL, macOS CI and a pack/install smoke job.
- [x] Tag-driven release workflow with npm provenance.
- [x] Merge the hardening PRs (#5, #6).
- [x] Publish `0.4.0` and create the first GitHub release.
- [x] Verify `npx mpt-workflow init` on a clean machine.

## 0.5 — adoption

- [x] Dashboard UX: diff review before approve, draft-safe refresh, message
      filters, copyable session commands, onboarding empty states.
- [x] `mpt-workflow demo` and `--version`; npx-stable init configuration.
- [x] Biome lint + formatter (`npm run lint` in CI).

## 0.6 — operations

- [x] `mpt-workflow gc`: dry-run by default; `--apply` removes processed
  messages/used approvals older than 30 days plus stale presence/locks;
  `--evidence-days` for old full evidence logs.
- [x] `doctor` reports `runtime/` size and stale CLI paths in `.mcp.json` /
  hooks.
- [x] Release `0.6.0`.

## 0.7 — QA hardening

- [x] Quickstart, troubleshooting and runnable examples (`minimal`,
  `multi-repo`, `rust`).
- [x] Permission boundary: MCP role/repo binding, fail-closed hooks,
  enforcement-plane ACL, approval/message ID validation, exact-origin CSRF,
  symlink containment, init repair.
- [x] Trust chain: latest evidence, commit/scope milestone, diff/approval
  binding, rename parsing, concurrency locks.
- [x] Dashboard: focus retention and visible write errors.
- [x] Release: idempotent publish, prerelease tags, stronger gates, npm docs
  links.
- [x] Release `0.7.0`.
- [x] Release `0.7.1` (operational leftovers).

## 0.8 — umbrella commits

- [x] `root` sentinel commit approvals for umbrella docs: `main`/`user` only,
      allowlisted paths, no component/gitlink/runtime content.
- [x] Release `0.8.0`.

## 0.9 — trust-chain finish

- [x] Fence-aware evidence parsing, atomic stale-lock reclaim,
      comment-preserving config writes.
- [x] Diff review includes untracked/new files; umbrella pending-doc hint.
- [x] Release `0.9.0`.

## Decided

- [x] **Language**: Chinese-first. English README for discovery; no partial
      translation. A locale layer is demand-driven, not planned.
- [x] **Client support**: Claude Code only. Other MCP stdio clients are
      demand-driven; see [docs/support-scope.md](docs/support-scope.md).
- [x] **Platform**: macOS / Linux / WSL2; native Windows is deferred.

## 0.10 — 1.0 readiness

- [x] `schema_version: 1`, preview-first `migrate`, generated MCP JSON Schema.
- [x] Contract snapshot tests and a 0.x-format compatibility lifecycle fixture.
- [x] Release `0.10.0`.
- [x] Release `0.10.1` (schema write guard, question lifecycle).
- [x] Release `0.10.2` (dashboard relay station).
- [x] Release `0.10.3` (pre-1.0 audit fixes, approval lifecycle).

## 1.12 — parallel repos, alert-only messaging and batch approval

- [x] Remove `active_repo`; repos advance in parallel and `phase_update` only
  changes phase state.
- [x] Messages are alert-only; workflow transitions and user notifications are
  removed.
- [x] Multiple pending commit requests; disjoint snapshots can commit
  sequentially.
- [x] Batch approve commit and ops requests from the dashboard and CLI.
- [x] Release `1.12.0`.
- [x] Release `1.12.1` (relay station split by recipient and repo).
- [x] Release `1.12.2` (three-column relay with per-repo commit approvals).
- [x] Release `1.12.3` (global ops relay, ack-first prompts, fixed ops/infra deployment repos).
- [x] Release `1.12.4` (subagent QA fixes for approvals, hooks, blocking questions and dashboard).
- [x] Release `1.12.5` (stale-approval cleanup action and collapsed milestone tracks).
- [x] Release `1.12.6` (single-request dashboard overview, count-based message GC, main may edit program.yaml).
- [x] Release `1.12.7` (dashboard screenshots, refreshed docs and examples).
- [x] Release `1.12.8` (main may approve commits/ops and do normal push/merge).

## 1.11 — agent playbooks and guards

- [x] Claude Code plugin with three role playbooks and reference guides.
- [x] Runnable plugin eval cases for all three skills.
- [x] Remote-mutation guard for `evidence_run` and agent Bash.
- [x] Optional `governance.require_intake` gate.
- [x] Release `1.11.0`.
- [x] Release `1.11.1` (glob matcher without a dynamic `RegExp`).

## 1.10 — intake, incidents and QA hardening

- [x] `main` intake rule with blocking user questions before large plans.
- [x] Incident break-glass with mandatory `docs/incidents/<id>.md` postmortem.
- [x] QA hardening for ops role, Markdown grants, message cancellation and
  dashboard layout.
- [x] Release `1.10.0`.
- [x] Release `1.10.1` (frontend QA: approval diff, layout, a11y, security, performance).
- [x] Release `1.10.2` (Markdown whitelist alignment, no-cache dashboard HTML).

## 1.9 — roles and message control

- [x] Dedicated `ops` role for ops repos.
- [x] main Markdown whitelist and one-off write grants with dedicated approval.
- [x] Cancel sent messages from the dashboard/API.
- [x] Release `1.9.0`.

## 1.8 — PLAN/TODO format enforcement

- [x] `pretool` validates PLAN/TODO content from Write/Edit and refuses agent
  Bash redirects, so missing milestones, status, impact files or acceptance
  checks cannot land silently.
- [x] Release `1.8.0`.
- [x] Release `1.8.1` (commit_request on an unborn HEAD).

## 1.7 — editable commit whitelist

- [x] `commit_whitelist` lets main/user list, add, remove or replace umbrella
  commit globs; stored as `root_commit_allow` in `program.yaml`.
- [x] Release `1.7.0`.

## 1.6 — ops approval readability

- [x] Full-width dashboard card, complete wrapped command, and an explicit
  `summary` for what the command does.
- [x] Release `1.6.0`.
- [x] Release `1.6.1` (CLI full command review, expired approval cleanup,
  visible timeout).

## 1.5 — ops approvals

- [x] One-shot `ops_request`/`ops_apply` for deploy/restart/rollback, CLI and dashboard.
- [x] Release `1.5.0`.
- [x] Release `1.5.1` (relay sender labels, commit-event approval fix).

## 1.4 — scoped question ids

- [x] New question ids carry the repo scope; legacy ids still parse.
- [x] Release `1.4.0`.
- [x] Release `1.4.1` (no messaging on active-repo switch; relay filters events).
- [x] Release `1.4.2` (message cache, single git status, benchmark).

## 1.3 — evidence and approval lifecycle

- [x] Tracked evidence JSONL, short approval ids/prefixes, manual cancel.
- [x] Release `1.3.0`.
- [x] Release `1.3.1` (verified SHA at completion, todo sha dedupe).

## 1.2 — shared-worktree commits

- [x] Partial `commit_request(files=[...])` via an isolated temporary index.
- [x] Approval-coverage pre-commit, unified scope, `WF_ALLOW_PATHS`.
- [x] Release `1.2.0`.

## 1.1 — multi-session consistency

- [x] Per-session role leases, config hot reload with fail-closed errors.
- [x] `status` session/config fields; explicit `phase_activate` transitions.
- [x] Release `1.1.0`.
- [x] Release `1.1.1` (approval snapshot + requester scope).

## 1.0 — stable contract

Design: [docs/design-1.0-contract.md](docs/design-1.0-contract.md).

- [x] Freeze tool names/schemas and the `program.yaml` schema, with migrations.
- [x] Prove the release train across at least three releases.
- [x] Explicit deprecation policy and upgrade guide.
- [x] Release `1.0.0`.
- Revisit native Windows only if demand and CI feasibility justify it.

## Not planned

- A remote or multi-tenant server, authentication and shared cloud state. The
  design is single-machine and single-user by intent.
- A status database or JSON cache as the record; Markdown + git stays the source
  of truth.
- Auto-push, auto-deploy or auto-merge.
- Replacing general project management or adding arbitrary chat.
