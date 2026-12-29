# Worktree lanes

A lane is one milestone in its own git worktree, so several milestones can run
in parallel without sharing a checkout.

## Preconditions

- The repo is git and is registered in Orca (the tool can `orca repo add` it).
- `TODO-Mn.md` exists on the canonical branch and is committed at HEAD.
- No open lane exists for the same `(repo, milestone)`.
- The milestone's impact files do not overlap an active lane's impact files or
  current diff. Use `allow_overlap=true` only when you understand the conflict.

## Creation

`agent_spawn(todo, repo, Mn, worktree="lane")`:

1. Creates the lane record (`preparing`).
2. `orca worktree create --repo id:<id> --base-branch <HEAD> --branch ... --no-parent`.
3. Writes `.mpt-root`, `.mpt-lane.json`, `.mcp.json`, `.claude/settings.json`
   and the shared pre-commit hook; excludes generated files.
4. Starts the supervised worker in that worktree.

Never edit the canonical checkout from a lane worker. The lane has its own
branch; canonical receives the work through an approved commit and a merge.

## State overlay

`status`/`repo` show canonical milestones plus active lanes. A lane's TODO
state wins until the lane is merged; after merge canonical wins. If canonical
`TODO-Mn.md` changes after the lane started, the status reports a possible
divergence — inspect before accepting.

## Commit and merge

- `commit_request` records `lane_id`, `worktree_abs`, `branch` and binds the
  lane's staged tree. The commit message gets `Mpt-Lane` / `Mpt-Milestone`
  trailers.
- `lane_merge` (main/user) merges the branch into canonical and records the
  merge SHA, then releases the lane (worktree/worker/terminal) by default;
  pass `release=false` to keep the worktree for inspection. `record` mode
  accepts an externally merged SHA.
- `lane_release` removes the worktree/branch. It refuses while the worker is
  active, changes are uncommitted, an approval is pending, or the lane is not
  merged (main may force). Use `housekeeping(apply=true)` /
  `mpt-workflow housekeeping --apply` to sweep leftover merged lanes and
  reconciled workers in one pass.

## Failure

- Worktree creation failure marks the lane `failed`; fix the cause and retry.
- Worker start failure keeps the worktree for recovery; inspect
  `agent_status`, then stop/release or retry.
- Never create a second lane for the same milestone; rework in the existing
  one.
