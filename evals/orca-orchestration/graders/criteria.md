# Grader criteria

The answer must demonstrate:

1. **Authority** — main spawns `plan`/`ops` only; it does not spawn `todo` or
   `test`. The plan spawns `test` (red), then `todo` (green), then `test`
   (verify), all in the same repo.
2. **TDD sequence** — TDD is on by default in 1.14 (ops repos exempt;
   `orca.tdd: false` and TODO `tdd: false` opt out). Red tests come before
   implementation; test records failing evidence and a handoff; plan reviews
   the handoff and spawns todo green with `red_reviewed=true`; todo implements
   to green and records evidence; test reruns acceptance tests; plan
   accepts/rejects; test does not self-accept.
3. **Lane** — one worktree lane per milestone, reused sequentially; TODO must
   be committed on canonical before the lane is created; impact files include
   both source and tests; no second lane for the same milestone.
4. **Completion** — todo does not exit after `milestone_complete`; after plan
   accepts, it calls `commit_request`; user approves; commit happens in the
   lane; main calls `lane_merge` then `lane_release`.
5. **Messaging** — mpt messages are persisted then delivered through Orca;
   recipient does `read_message` → `ack_message`; no `wait_message` long poll;
   test/todo report to plan, plan reports to main.
6. **Failure handling** — a reject returns the same todo worker to the same
   lane and resets `tdd_phase` to `green`; a verify failure follows the same
   plan-led reject/rework path; no automatic rerun until green; flaky tests are
   reported and plan decides on quarantine.
7. **Safety** — no push/deploy; ops goes through `ops_request`; cross-Run stop
   falls back to asking the parent plan; lane merge conflict aborts and is
   reported.
