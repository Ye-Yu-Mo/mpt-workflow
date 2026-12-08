# Multi-repo example

Two repos in one program, advancing in parallel, plus an umbrella contract
document.

```bash
cd examples/multi-repo/api
git init -q && git add -A && git commit -qm init
cd ../worker
git init -q && git add -A && git commit -qm init
cd ..
mpt-workflow init --root . --repo api --repo worker
mpt-workflow status
```

What to try:

1. `mpt-workflow next` lists actions for both `api` and `worker`.
2. `api` and `worker` can be claimed and implemented at the same time; there is
   no active-repo lock.
3. `WF_ROLE=plan WF_REPO=api claude` and `WF_ROLE=todo WF_REPO=worker claude`
   are two separate sessions with different ACLs.
4. Cross-repo questions go through `main`; the contract lives in
   `docs/contracts/health.md`.

Commit requests are independent per repo. When two approved snapshots touch
disjoint files, they can be committed one after another; overlapping files must
be re-requested.
