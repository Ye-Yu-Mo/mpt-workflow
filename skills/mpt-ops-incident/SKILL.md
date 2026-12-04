---
name: mpt-ops-incident
description: Use for deploy, restart, rollback, ops approvals or incidents in mpt-workflow. Routes every mutation through ops_request/ops_apply, and incidents through incident_open with a mandatory postmortem.
---

# mpt ops and incidents

## Normal ops

1. Request: `ops_request(repo="ops", target=..., command=..., summary=...,
   reason=..., artifact=..., rollback=...)`.
2. The user approves with `mpt-workflow ops-approve <id>` or the dashboard.
3. Apply once: `ops_apply(approval="op-...", repo="ops")`.
4. Evidence is appended to `docs/evidence/OPS.jsonl`; do not hand-edit it.

`evidence_run` and agent Bash refuse ssh deploy scripts, systemctl/docker/crontab
changes, rsync/scp, kill/chown and deploy scripts. Do not bypass the guard.

## Incident break-glass

- `incident_open(kind="dev"|"ops", summary=..., severity=...)` by main/user.
- During an open, user-notified window, main's ops_request is auto-approved and
  tagged with the incident id.
- Abort/expiry/close revoke unused auto-approved actions; ops_apply refuses an
  ended incident.
- Complete `docs/incidents/<id>.md` with `## 时间线`, `## 根因`, `## 操作`,
  `## 证据`, `## 回滚`, `## 后续` before `incident_close`.
- The user can abort with `mpt-workflow incident-abort <id> --reason ...`.

## Never

- Never put credentials, tokens or keys in commands, evidence or docs.
- Never use a deploy command as "evidence" for a milestone.
- Never close an incident with an empty postmortem.
