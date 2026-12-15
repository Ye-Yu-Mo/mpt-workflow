# Docs-layout example

One repo, two milestones, an answered question and a small Rust crate, all in
the opt-in `doc_layout: docs` layout: `PLAN.md` and `TODO-Mn.md` live under
`docs/`, and each question is a file under `docs/questions/`.

```bash
cd examples/docs-layout/demo-service
git init -q
git add -A
git commit -qm init
cd ..
mpt-workflow init --root . --repo demo-service
mpt-workflow status
mpt-workflow web --root . --port 7788
```

What to try:

1. `mpt-workflow next` → it should say the todo agent should claim M1.
2. In an agent session: `WF_ROLE=todo WF_REPO=demo-service claude`, then
   `milestone_claim(M1)`, `evidence_run("cargo test")`, `milestone_complete(M1)`.
3. As the human, approve the commit in the dashboard; M1 moves to `committed`.
4. Add a question with `ask`: it is written to `docs/questions/<id>.md` and the
   generated `docs/agent-questions.md` index is refreshed. Answer it in the
   dashboard's question inbox.

`docs/agent-questions.md` is generated; edit the per-question files instead.
The pre-written `.workflow/program.yaml` is optional: `init` creates one when
missing. It is checked in here so the example is copy-paste runnable.

To convert an existing flat workspace instead of starting fresh:

```bash
mpt-workflow migrate --docs           # preview
mpt-workflow migrate --docs --apply   # move files and update program.yaml
```
