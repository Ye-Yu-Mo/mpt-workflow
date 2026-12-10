# Document hierarchy

> 1.13 owns Orca/worktree lanes plus this document hierarchy (Phase 1). 1.14
> promotes TDD to the default flow for non-ops milestones: `orca.tdd: false`
> disables it, a TODO frontmatter `tdd: false` opts one milestone out, and ops
> repos are exempt.

The state machine reads a small, typed set of Markdown documents. New folders
should not be invented: if a document does not fit one of these, it is a runtime
note (a question, an evidence log or a message), not a new source of truth.

| Path | Owner | Written by | Purpose |
|---|---|---|---|
| `PLAN.md` | `plan` | plan tools / `Write` | milestone list and phase intent |
| `TODO-Mn.md` | `plan` | plan `Write`; status by `milestone_*` | one milestone contract: impact files, acceptance, evidence |
| `docs/decisions/D-<n>-<slug>.md` | `plan`, `main` | plan/main | durable decisions with context and consequences |
| `docs/proposals/P-<n>-<slug>.md` | `plan`, `main` | plan/main | proposals; accepted ones become a decision/TODO and commit |
| `docs/architecture.md`, `docs/contracts/**` | `plan`, `main` | plan/main | high-level design and cross-repo contracts |
| `docs/milestones/<M>/handoff.md` | machine | red `evidence_run` (`test`) | TDD handoff (1.14 default; `tdd: false` opt-out) |
| `docs/agent-questions.md` | machine | `ask` / `answer` / `close` | question lifecycle |
| `docs/evidence/Mn.jsonl` | machine | `evidence_run` | tracked evidence log |

## Ownership and ACL

- `plan` and `main` own the high-level documents; they may write `docs/**`.
- `todo` may write its bound repo except `PLAN.md`, `TODO-*.md`, evidence and
  `/docs/decisions/**`, `/docs/proposals/**`, `/docs/architecture.md`,
  `/docs/contracts/**` (deny wins over `**`).
- `test` may write tests/test data; `docs/milestones/**/handoff.md` is written
  by the tool and denied to direct `todo`/`test` edits. Every other document
  path is denied.
- `docs/agent-questions.md` and `docs/evidence/**` are machine-managed for every
  agent role.

## Proposals and decisions

A proposal is not a decision. Use `ask` to collect the decision; there is no
proposal tool.

1. Write `docs/proposals/P-<n>-<slug>.md` with status `draft`/`proposed`.
2. Ask the owner (`ask`, blocking when it changes scope or interfaces).
3. If accepted, record the durable choice in `docs/decisions/D-<n>-<slug>.md`
   (or fold it into `TODO-Mn.md`) and commit it. Proposals do not bind until
   that happens.
4. If rejected, keep the proposal as runtime history and say what would change
   the answer. Do not start implementation from a rejected proposal.

## Lane merge (1.13)

A TODO should declare the command that proves the milestone still works:

```markdown
- **回归命令**：`npm test`
```

`lane_merge` in `local` mode runs `git merge --no-commit` in canonical, executes
that command, refuses to commit if it fails or leaves the worktree dirty, and
only then records the merge commit. A TODO without a command is refused unless
main/user explicitly `force` (which is logged). `record` mode is for an external
merge that already landed.

## TDD handoff (1.14 default)

TDD is on by default for non-ops milestones. `orca.tdd: false` disables it for
the program, a TODO frontmatter `tdd: false` opts one milestone out, and ops
repos are exempt. When TDD is on, the red `test` worker runs `evidence_run` and
the tool writes `docs/milestones/<M>/handoff.md`:

- milestone and repo;
- the red evidence id and verify command;
- an acceptance-item → test-id table;
- every test file declared by the TODO with its sha256;
- open questions and any plan/main-accepted test changes.

`plan` reviews that handoff and then spawns the todo worker for green with
`agent_spawn(todo, milestone=..., tdd_phase="green", red_reviewed=true)`; the
core refuses the green spawn without `red_reviewed=true`.
`agent_spawn(test, tdd_phase=verify)` re-hashes the declared test files. A
changed, added or missing test is a hard error unless plan/main pass
`handoff_note`; the reason is appended to the handoff. A forced
`milestone_accept(force=true)` in TDD mode also requires a note, which is
recorded in the TODO acceptance log.

A rejected milestone returns to the same todo worker in the same lane and its
`tdd_phase` resets to `green`. A verify failure goes through the same plan-led
reject/rework path: mpt does not rerun verify until it turns green. Flaky tests
are reported to plan, who decides whether to quarantine them (and records the
reason in the TODO or handoff).

## Templates

- [template/decisions/D-0001-example.md](template/decisions/D-0001-example.md)
- [template/proposals/P-0001-example.md](template/proposals/P-0001-example.md)
- [template/milestones/handoff.md](template/milestones/handoff.md)

The TDD handoff is normally machine-written; the template is for recovery only.
