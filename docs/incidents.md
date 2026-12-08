# Incidents and emergency ops

An incident is an explicit, time-boxed break-glass window for `main`. Outside an
incident, ops actions need a user approval. Inside an incident, `main` may request
and execute ops actions directly, but the dashboard shows the open window and a
postmortem is mandatory before the incident can be closed.

## Open

```text
incident_open(kind="ops", summary="service down after deploy", severity="sev1")
# or kind="dev" for a development incident
```

- Only `main`/`user` can open an incident.
- Only one incident may be open at a time.
- The window defaults to 120 minutes (max 480). An expired window no longer
  auto-approves ops.
- Opening writes `docs/incidents/<inc-id>.md` with the required sections and
  shows the window in the dashboard.
- The user can stop the window with
  `mpt-workflow incident-abort <id> --reason "..."` or `incident_abort`.

## During

While the window is open, `main`'s `ops_request` is auto-approved and tagged
with the incident id; `ops_apply` still executes exactly once and records
`OPS.jsonl` plus the full log under `.workflow/runtime/ops/`.

```text
ops_request(repo="ops", target="prod", summary="restart service",
            command="...", reason="restore during INC-...", rollback="...")
# no user pre-approval: incident window auto-approves main
ops_apply(approval="op-...", repo="ops")
```

This does not allow `git push`, reading secrets, or editing `.workflow`; the
normal safety checks still apply. The incident is an audit trail, not a sandbox.

## Postmortem (required)

Before `incident_close`, complete `docs/incidents/<inc-id>.md`. Every section
must have content:

```markdown
# <inc-id> — summary

## 时间线
- 10:00 detected; 10:03 restarted; 10:10 verified

## 根因
- ...

## 操作
- command / target / result

## 证据
- docs/evidence/OPS.jsonl, logs, incident id

## 回滚
- how to roll back; `none` plus reason if not applicable

## 后续
- follow-up tasks, owners, tests
```

`incident_close` refuses a missing or incomplete document. `doctor` warns about
open/expired incidents and points at the expected path.

## Limits

- Prefer a runbook; use incidents only for actual incidents.
- The user does not pre-approve; the dashboard shows the window and the user can
  abort it. This is an explicit break-glass privilege. Keep the window short and
  write the postmortem immediately.
- The incident record lives under `.workflow/runtime/incidents/`; the postmortem
  is tracked under `docs/incidents/`.
