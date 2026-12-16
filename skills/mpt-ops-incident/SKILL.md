---
name: mpt-ops-incident
description: Use for any mpt-workflow deployment, restart, rollback, ops approval or incident. Routes every mutation through ops_request then main/user approval then ops_apply, blocks ssh/deploy-script shortcuts, and enforces the incident window plus a complete docs/incidents postmortem before incident_close. Trigger whenever a user says deploy, restart, rollback, 上线, 回滚, 事故, or the service is down.
---

# mpt ops and incidents

Ops is not a shortcut around approval. Every mutation has an explicit target,
command, artifact, rollback and main/user approval. Incidents are a time-boxed
break-glass privilege with a mandatory postmortem.

## Authority

| Action | Who may request | Who approves |
|---|---|---|
| deploy/restart/rollback | todo/ops/main | user |
| routine diagnostics | todo/ops/main | no approval; read-only |
| incident open | main/user | immediate; dashboard shows the window |
| incident apply | main (auto-approved in window) | dashboard shows the window; abort possible |
| incident close | main/user | requires complete postmortem |
| push | user only | — |

Main does not run ssh/deploy scripts directly. `evidence_run` and agent Bash
refuse remote mutation commands (1.10+); do not try to bypass the guard.

## Receiving an alert

Read and ack before doing anything else:

```text
read_message(id="msg-...")
ack_message(id="msg-...")
```

An unacked blocking alert gates claim/complete/accept/reject and ops
transitions. After acking, inspect the target and evidence before proposing an
operation.

After creating a question to an agent, or answering one, send that agent an
alert with the question id; the dashboard covers questions addressed to `user`.

## Who coordinates deployment

An implementation agent that finishes work needing deploy/restart/rollback
reports **directly to `main`** with one alert (repo, milestone, SHA, target,
artifact, rollback, verification). It does not negotiate back and forth with
plan or todo. `main` owns the cross-repo order and either runs `ops_request`
itself or hands it to the ops agent.

## Normal ops flow

1. Ack any open alert; confirm target, environment and artifact digest.
2. Check preflight: health, disk, previous artifact, rollback.
3. `ops_request` with target, summary, command, reason, artifact, rollback, and
   `resources` (target is always included; add host/service/port keys when runs
   may overlap).
4. main/user reviews the full command and approves (`main` may self-approve):
   `ops_approve`, `mpt-workflow ops-approve <op-id>` or dashboard. If the
   resources overlap an active ops approval, approval is refused unless main
   explicitly confirms `confirm_parallel=true` with a `parallel_reason`.
5. `ops_apply(approval="op-...", repo="ops")` — exactly once. Long commands run
   in the background and return `running` after ~10s; poll
   `ops_status(approval="op-...")` for state/exit/log tail/evidence. Do not call
   `ops_apply` again while it is running.
6. Read output/exit code; verify service; record the run summary and decisions.
7. Keep the rollback window open; main/user pushes if needed.

Prefer short absolute-path wrapper scripts (PID-based `start.sh`/`stop.sh`,
logs appended with `>>`), no long inline shell/heredoc, no `pkill`/`killall`.
`ops_request` returns advisory warnings for long/inline commands; treat them as
a prompt to simplify before asking for approval.

See [references/ops-request.md](references/ops-request.md) for the exact request
and review fields.

## Parallel ops

- Several ops runs can run in parallel: main calls
  `agent_spawn(role="ops", repo="ops", milestone="Mn", objective=...)`; the
  worker identity is `ops@ops/Mn`. Use a distinct milestone per concurrent run.
- `ops_request(resources=[...])` declares resource keys; `target` is always
  one of them. Active ops (approved-awaiting or in-flight) with an overlapping
  key conflict by default.
- Main confirms independence with `ops_approve(..., confirm_parallel=true,
  parallel_reason="...")`; only do this when the commands truly cannot affect
  each other (different hosts/ports/data, no shared lock or artifact channel).
- `ops_apply` re-checks conflicts before consuming the approval. Disjoint or
  confirmed approvals may execute concurrently; each stays one-shot.

## If it fails

- exit 124: timeout; inspect the full log, do not immediately retry the same
  command with a larger timeout without understanding the hang;
- exit != 0: stop; do not stack a second change;
- evidence/log path: `.workflow/runtime/ops/<op-id>-*.log`;
- record failure evidence; rollback is a new approved operation.

## Incident flow

1. `incident_open(kind="dev"|"ops", summary=..., severity=...)` by main/user.
2. The dashboard shows the incident id and abort control; no message is sent to
   the user.
3. During the open window, main's `ops_request` is auto-approved and tagged.
4. `ops_apply` still one-shot; evidence records the incident id.
5. If needed, `incident_abort` by main/user; unused auto-approvals are revoked.
6. Complete `docs/incidents/<id>.md` with timeline/root cause/actions/evidence/
   rollback/follow-up.
7. `incident_close`; close refuses an incomplete document.

Template: [references/incident-postmortem.md](references/incident-postmortem.md).

## Rollback

Rollback is a command with its own approval, not "we can revert if needed".
Record the previous artifact/digest, the rollback command, the verification and
the window. See [references/rollback.md](references/rollback.md).

## Security

- no credentials/tokens/keys in commands, summaries, docs or evidence;
- no `git push` by agents;
- no deleting PAUSE files or production data without explicit main/user approval;
- no `kill -9` on collectors that can corrupt files (see project runbooks);
- incident mode does not override project-specific safety rules.

## Anti-patterns

| Anti-pattern | Why | Do instead |
|---|---|---|
| `evidence_run("ssh host 'systemctl restart'")` | evidence is not approval; guard refuses | ops_request/apply |
| approval then edit the command | user did not review it | new request |
| retry a timeout without reading the log | can double-apply a side effect | inspect via `ops_status`, then decide |
| long inline ssh/heredoc command | hard to review/reproduce, drifts from repo | commit a short wrapper script and call it by absolute path |
| `pkill`/`killall` | kills unrelated processes | PID-file start/stop scripts |
| close incident without postmortem | no audit; close is refused | fill six sections |
| "rollback: see runbook" | not executable | write the command |

## Checklist

- [ ] received alerts acked first
- [ ] target/artifact/rollback known
- [ ] command fully reviewed
- [ ] user approved exact content
- [ ] apply once; long runs checked with `ops_status` (no duplicate apply)
- [ ] exit recorded
- [ ] service verified
- [ ] evidence/OPS.jsonl and run summary written
- [ ] incident postmortem complete (if incident)
- [ ] no secrets, no push

## References

- [references/ops-request.md](references/ops-request.md)
- [references/incident-postmortem.md](references/incident-postmortem.md)
- [references/rollback.md](references/rollback.md)
