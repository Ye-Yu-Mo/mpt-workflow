# Examples

Each directory is a self-contained workspace you can copy or run in place.
They are kept honest by `tests/examples.test.ts`, which parses every checked-in
`PLAN.md` / `TODO-*.md` / `agent-questions.md`.

A current dashboard screenshot (light and dark) is in
[`assets/`](../assets/); it is generated from a copy of `multi-repo` plus a
synthetic `infra` deployment repo.

| Example | Shows |
|---|---|
| [minimal](minimal/) | One repo, two milestones, a question board and evidence shape |
| [multi-repo](multi-repo/) | Two repos advancing in parallel, umbrella contract docs |
| [rust](rust/) | A Rust crate with `cargo test`, Cargo ACL entries and acceptance |
| [docs-layout](docs-layout/) | `doc_layout: docs`: PLAN/TODO under `docs/`, one file per question plus a generated index |
| [ops](ops/) | A dedicated ops repo: packaging, deploy, smoke, rollback, run summaries and decisions |

Start with `minimal`:

```bash
cd examples/minimal/demo-service
git init -q && git add -A && git commit -qm init
cd ..
mpt-workflow init --root . --repo demo-service
mpt-workflow status
mpt-workflow web --root . --port 7788
```

Nothing here is required for normal use; `mpt-workflow demo` creates the same
kind of workspace in `$TMPDIR` without touching the repo.
