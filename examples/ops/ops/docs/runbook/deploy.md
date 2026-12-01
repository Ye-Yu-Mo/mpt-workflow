# Runbook: deploy (staging)

## Before touching the host

- [ ] artifact digest matches the approved digest
- [ ] target environment and version confirmed
- [ ] previous artifact is still available for rollback
- [ ] an `ops_request` for this target has been approved by the user (only fall
      back to a blocking `ask(to="user")` on versions without the ops tools)
- [ ] `docs/decisions.md` records target, digest, command and rollback command

## Deploy

```bash
<deploy command>   # copy artifact, restart service, wait for health
```

Use `evidence_run` for the command so exit code, HEAD/tree and output are
recorded automatically. Do not paste secrets into the command line; read them
from the environment.

## Verify

- version endpoint / `systemctl status` / container health
- one real read path, not only `/health`
- check the service log for startup errors

## After

- write `docs/runs/M<n>.md`
- keep the rollback window open for the agreed time
- if anything is off, roll back first, diagnose second
