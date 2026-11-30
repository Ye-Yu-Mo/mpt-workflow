# Runbook: rollback

The rollback target is always the **previous known-good artifact**, not "the
last commit on main".

1. Stop taking new work on the service if the failure is user-visible.
2. Restore the previous artifact (`<rollback command>`).
3. Restart and wait for health.
4. Verify the same smoke checks as the deploy.
5. Record the rollback in `docs/runs/M<n>.md` and `docs/decisions.md`, including
   the trigger, the timestamps and what happens next.
6. Do not delete the failed artifact or logs until the incident review is done.

Rollback is a user-approved action too. If the user is unavailable and the
service is down, follow the on-call policy — do not improvise a new deploy.
