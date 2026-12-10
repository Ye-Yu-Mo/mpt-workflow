# Orca smoke test

`scripts/orca-smoke.mjs` is a disposable end-to-end check of the Orca
primitives that mpt-workflow lanes depend on. It is deliberately small and
dependency-free (Node 22+, built-in modules): it does not import `src/` or need
a build, so it can run on a machine that only has the repository, Node and the
Orca CLI.

This is the 1.13 Orca/lane smoke. TDD is the 1.14 default flow for non-ops
milestones (`orca.tdd: false` disables it), but the red → green → verify →
commit loop is not exercised here.

The default is a **dry run**. It prints the plan and the exact commands and
touches nothing:

```bash
node scripts/orca-smoke.mjs
```

`--live` performs the smoke for real. Run it only with explicit approval: it
registers a temporary repo in Orca and starts one supervised agent worker
(which uses that agent's tokens/model for a trivial prompt).

```bash
node scripts/orca-smoke.mjs --live
node scripts/orca-smoke.mjs --live --agent codex
node scripts/orca-smoke.mjs --live --keep-temp   # leave the temp tree for debugging
```

## Prerequisites

- Node 22+ and `git`.
- Orca is running and its CLI works: `orca --version` (on Linux use
  `orca-ide` if `orca` resolves to the screen reader).
- The chosen agent id (`--agent`, default `claude`) is enabled in Orca.
- The temp repository path is not already registered in Orca. A path match
  reuses the existing registration; a new one is added and hidden afterwards.

## What `--live` does

Everything is created under `os.tmpdir()/mpt-orca-smoke-<random>/`:

1. Writes a temporary umbrella (`.workflow/program.yaml`) and a git repo with
   `PLAN.md`, `TODO-M1.md`, `src/app.txt`, then commits them.
2. Registers the temporary repo with `orca repo add --path ...` (or reuses an
   existing registration for that exact path). The repo is named `smoke` in
   `program.yaml`.
3. Creates one lane worktree with `orca worktree create --repo id:<id>
   --base-branch <HEAD> --branch mpt/smoke/M1-<random> --setup skip --no-parent`.
4. Prepares the worktree the way `prepareWorktree` does for discovery: writes
   `.mpt-root` (`{"root": ..., "schema": 1}`) and `.mpt-lane.json` (root, repo,
   milestone, lane id, actor, worktree id, branch), and excludes those files
   plus `.mcp.json` / `.claude/settings.json` through the repo's
   `info/exclude`.
5. Writes a trivial worker spec and starts it with
   `orca orchestration worker-start --worktree id:<worktree-id> --agent <agent>`.
   The spec only asks the worker to read the pointer files and finish; it must
   not edit, commit, push or use the network.
6. Verifies the receipt and the dispatch: `worker-start` must return a dispatch
   id, and `orca orchestration worker-show --dispatch <id>` must resolve it.
7. Stops and releases the worker (`worker-stop`, then `worker-release`).
8. Removes the worktree with `orca worktree rm --force --delete-branch`.
9. Hides the temporary Orca repo and deletes the temp tree.

Cleanup runs in a `finally` block. A failure still attempts stop, release,
worktree removal and temp-tree deletion; the original error is reported at the
end.

## Safety boundaries

- Writes are confined to a fresh `os.tmpdir()/mpt-orca-smoke-*` directory. The
  script refuses to reuse an existing path or to delete a directory outside
  `os.tmpdir()` whose name does not start with `mpt-orca-smoke-`.
- The lane branch and worktree name carry a random suffix. The script only
  stops, releases and removes the dispatch/worktree/repo ids it created; it
  never uses `current`, `active` or a path from your workspace.
- The temporary repo uses `--setup skip`, so no repository setup/archive hooks
  run.
- The worker is disposable and receives only the generated spec. It is stopped
  as soon as the dispatch is verified, so it may not finish its prompt.
- Orca has no repo-remove verb. After the run the temporary repo entry may
  remain in `orca repo list` with `hiddenAt` set, pointing at the deleted temp
  path. The script hides it as best-effort cleanup; it does not touch any
  pre-existing repo entry.

`MPT_NO_ORCA` does not apply here: the smoke calls the Orca CLI directly. It
also does not start the mpt MCP server, so `WF_ROLE`/`WF_REPO` and the
dashboard are irrelevant. On Linux, when `orca` may resolve to the GNOME screen
reader, pass `--orca orca-ide` or set `ORCA_CLI_COMMAND`.

## Options

| Flag | Meaning |
|---|---|
| `--live` | run the smoke; default is a dry run |
| `--agent <id>` | Orca agent id for the trivial worker (default `claude`) |
| `--orca <command>` | Orca CLI command (default `$ORCA_CLI_COMMAND`, then `orca`; `orca-ide` on Linux) |
| `--keep-temp` | keep the temp tree after the run, for inspection |
| `--timeout-ms <n>` | timeout for `worker-start` (default 180000) |
| `-h`, `--help` | show usage |

## What it does not cover

The smoke checks Orca repo/worktree/worker mechanics and mpt pointer discovery.
It does not exercise:

- the MCP server or any mpt tool (`bootstrap`, `agent_spawn`, `lane_merge`,
  `lane_release`);
- the TDD red → green → verify → commit → accept flow (on by default in 1.14);
- the `red_reviewed=true` gate and the reject/rework loop;
- commit approvals, lane merges, evidence, or the dashboard.

Those are covered by `npm test` (see `tests/orca.test.ts`, which uses a fake
Orca CLI) and by a real coordinator flow. The smoke is the cheap check that the
Orca CLI contract itself still works on this machine.

## Exit codes

- `0` — dry run printed, or the live smoke passed.
- `1` — invalid arguments, a failed step, or failed cleanup. Each failure is
  printed with the command and its `stdout`/`stderr`.

For CI, run the dry run only:

```bash
node scripts/orca-smoke.mjs
```

The live run is a manual, approval-gated check because it starts an agent.
