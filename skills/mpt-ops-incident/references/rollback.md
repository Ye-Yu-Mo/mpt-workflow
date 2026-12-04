# Rollback reference

A rollback is a separate approved operation, not a paragraph in the incident.

## Before the change

- record previous artifact/version and digest;
- ensure the previous artifact is still available;
- write the rollback command and its verification;
- decide the rollback window and who can trigger it;
- keep a backup of the config/data touched.

## During

- if the deploy is failing, stop; do not stack more changes;
- if the rollback is needed, request it through `ops_request` (or an incident
  if the window is active);
- apply it once, record evidence, verify health.

## After

- confirm service/data state;
- write the incident postmortem and rollback outcome;
- keep the previous artifact until the window closes;
- add a follow-up test or alert so the same failure is caught earlier.

## Never

- `git reset --hard` on a production checkout without a backup;
- rollback by editing config on the host without an approved command;
- delete the failed artifact before the postmortem;
- call rollback "done" without verification.
