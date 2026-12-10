# Authority and reservations

## Ladder

- `main` → `plan` (any repo) and `ops` (the ops/infra repo only).
- `plan@repo` → `todo`/`test` in the same repo.
- `main` may stop any subordinate; `plan` may stop its own todo/test lanes.
- `ops`/`todo`/`test` cannot spawn or stop.

## Message ladder

- `todo@repo/M3` → `plan@repo`.
- `plan@repo` → `main` or `todo@repo` (a lane or all lanes).
- `ops@repo` → `main`.
- `main` → any agent.
- `user` never receives Orca mail; use the dashboard.

In strict mode `todo → main` is allowed only for `blocking=true` or an
incident/escalation ref. A build outage or unsafe state is an escalation; a
normal status report is not.

## Reservations

`agent_spawn` creates a reservation with the intended role/repo/milestone and
includes its id in the brief. The child must call
`bootstrap(..., reservation="res-...")`. A mismatch is refused. This is what
prevents a tab from accidentally becoming `main`.

## Single writer

One live binding per actor (`main`, `plan@repo`, `ops@repo`,
`todo@repo/M3`). A second bootstrap is refused unless `takeover=true` or the
old binding is provably stale. Use takeover only when the old session is gone.

## Questions

The ladder is `todo → plan`, `plan → main`, `main → user`. Questions to user
are dashboard-only. The asker applies the answer and closes the question.
