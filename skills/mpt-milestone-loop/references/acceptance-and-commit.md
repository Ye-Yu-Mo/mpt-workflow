# Acceptance, evidence and commit

## Evidence

`evidence_run` runs a command and records exit code, HEAD/tree, dirty flag and
output to `docs/evidence/Mn.jsonl`.

Allowed:

- tests, builds, linters, type checks;
- read-only diagnostics (`curl health`, `systemctl status`, `docker ps`,
  `crontab -l`);
- commands whose output is the evidence.

Refused for agents (1.10+):

- `ssh` deploy scripts, `scp`, `rsync`;
- `systemctl start/stop/restart`, `docker compose up/down`, `kubectl apply`;
- `crontab` changes, `kill`, `chown/chmod`, `apply_*.sh`, `deploy*.sh`;
- `git push` and HTTP write requests.

Use `ops_request` -> main/user approval -> `ops_apply` for mutations.

## Acceptance

`milestone_accept` is plan/main only. The implementer cannot accept its own
work. Acceptance requires the latest evidence to pass; a failed latest command
blocks acceptance even if an older one passed.

Check:

- evidence matches the TODO's acceptance and scope;
- latest evidence is not stale;
- changes are within the impact list;
- no dirty worktree leftovers that should have been committed;
- unresolved questions are closed.

## Commit

1. `commit_request(repo=..., message=..., files=[...])` builds a temporary
   index and a staged tree; it does not touch the real index.
2. main/user reviews the diff and approves (main may self-approve).
3. `commit(approval=...)` commits exactly that tree.
4. main may do a normal push/merge; other roles never push; never --force.

If the approval is stale, re-run `commit_request`; do not try to force it.
Partial commits use `files=[...]`; renamed files need both old and new paths.
