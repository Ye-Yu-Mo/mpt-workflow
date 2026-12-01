# Ops example

A dedicated `ops` repository for packaging, deployment, pre-flight checks, smoke
tests, run summaries and decisions. The ops agent is a normal `todo@ops` session;
`main` plans the run, activates the repo, accepts and requests the commit.

```bash
cd examples/ops/ops
git init -q && git add -A && git commit -qm init
cd ..
mpt-workflow init --root . --repo ops
mpt-workflow status
mpt-workflow activate ops
```

What to try:

1. `WF_ROLE=todo WF_REPO=ops claude` — run `bootstrap(todo, ops)`, claim `M1`,
   run `scripts/preflight.sh` through `evidence_run`, and follow the TODO.
2. Before the deploy step, call
   `ops_request(target="staging", summary="用 v1.2.3 artifact 重启 service",
   command="<deploy>", reason="...", artifact="<path> sha256:<digest>",
   rollback="<rollback>")`; the user approves with
   `mpt-workflow ops-approve <id>` or the dashboard, then `ops_apply` runs the
   stored command exactly once and records `docs/evidence/OPS.jsonl`.
3. Write the result to `docs/runs/M1.md` and append a row to
   `docs/decisions.md`, then `milestone_complete`.
4. `main` accepts `M1`, then `commit_request(repo="ops")`; the user approves and
   commits. Push is manual.

This example is documentation: the `<host>`, `<artifact>` and `<command>`
placeholders stand in for your real environment. Fill them in a copy, never in
this checked-in example.

Secrets: `.gitignore` already excludes `.env`, `secrets/`, keys and artifacts.
Credentials must come from the environment or an SSH agent; do not put them in
the TODO, runbook or evidence output.
