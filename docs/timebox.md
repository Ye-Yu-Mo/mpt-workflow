# Timeboxes (时间盒)

A timebox assigns one agent a task with a time window, checkpoints and a
deadline. It is how a superior turns "please do this" into a paced sprint:
checkpoints nudge the owner, near-deadline warnings fire before the window
closes, and overdue windows escalate.

## Rules

- **A superior assigns to a subordinate.**
  - `user` → any agent (`main`, `plan`, `ops`, `todo`, `test`)
  - `main` → `plan` / `ops` (an ops/infra repo accepts `ops` and `plan`)
  - `plan@repo` → `todo` / `test` in the same repo
  - `todo` / `test` / `ops` cannot assign.
  - `todo@repo/Mn` / `test@repo/Mn` require an existing live lane; a
    missing/released lane is rejected with the repo's active lanes listed.
- **The owner reports progress** with `timebox_checkin` (`note`, optional
  `eta_min`). Only the owner (or `user`) can check in. Repo-level targets
  (`todo@repo`, `test@repo`, `ops@repo`) accept any lane-bound session in that
  repo; notifications fan out to bound lane mailboxes.
- **Expected long tasks: ask the superior.** The owner calls
  `timebox_request_extension(id, minutes, reason)`. The assigner (or a
  higher-level agent; or `user`) approves/denies with
  `timebox_approve_extension`. The owner cannot approve its own extension.
  If the box is already overdue, the extension starts from `now` (never the
  past), and the new deadline gets fresh near/overdue reminders.
- **Supervisors can act directly** with `timebox_extend` (no prior request),
  `timebox_push` (nudge now), `timebox_done` (owner or supervisor) and
  `timebox_cancel` (supervisor/user only; owners cannot cancel or push their
  own box).
- **Web parity:** every dashboard timebox action is backed by the same
  `timebox_*` MCP tools. `main` can call the tools for its own subordinates and
  for any timebox it can manage; `user` can operate all of them.

## Lifecycle

States are derived from the clock, not stored by tick:

```
scheduled  (now < start_at)
active     (start_at <= now, more than near-threshold remaining)
at_risk    (remaining <= min(5min, 20% of window))
overdue    (now >= due_at)
done / canceled
```

`timebox-tick` (or the dashboard's built-in 2-second tick while it is open)
does the automatic pushes, idempotently per checkpoint/deadline:

1. each checkpoint `checkpoints_sec[i]`: send the owner an urgent alert
   (`timebox_checkin` request); skipped once already notified;
2. near deadline: one “临近截止，请回报卡点” reminder;
3. overdue: remind the owner and escalate to the assigner (if the assigner is
   an agent, not `user`).

Messages are persisted in the normal mpt inbox (from `system`, kind `alert`)
and delivered through Orca when a mailbox is bound, so an idle main/plan/todo
agent is woken. Repo-level targets fan out only to active lanes / live recent
bindings (never stopped/settled/stale bindings or duplicate repo+lane targets).
Routine timebox notifications use Orca `status` (normal priority); extension
requests use `question` (high); overdue/manual escalations use `escalation`
(urgent). Every timebox action is also appended to its `pushes` history
and to the event log (`timebox_*`). Inputs are bounded (title 160, description
2000, check-in note 2000, reasons 500, other notes 1000 characters; checkpoints
must be inside the window) and titles are normalized to one line.

## MCP tools

| Tool | Who | Purpose |
|---|---|---|
| `timebox_assign` | user, main→plan/ops, plan→todo/test | assign `to`, `title`, `window_min`, optional `checkpoints_min`, `description`, `start_at`, `on_miss` (`push_then_escalate` default, `none` disables automatic pushes) |
| `timebox_status` | all | list active timeboxes, or one by `id`; `all=true` includes done/canceled |
| `timebox_checkin` | owner | report progress (`note`, optional `eta_min`) |
| `timebox_request_extension` | owner | ask the assigner for `minutes` with `reason` |
| `timebox_approve_extension` | assigner / superior / user | `approved=true/false`; approval extends `due_at` and resets thresholds |
| `timebox_extend` | assigner / superior / user | direct window extension |
| `timebox_push` | supervisor / main / user | immediate nudge (records push history) |
| `timebox_done` | owner / supervisor / user | finish; records used/early seconds |
| `timebox_cancel` | supervisor / user | cancel and notify owner |

Example:

```text
# main assigns plan@market_data a 25-minute window with checkpoints
timebox_assign(
  to="plan@market_data",
  title="拆解 M101 增量数据方案",
  window_min=25,
  checkpoints_min=[6, 13, 19]
)

# plan (owner) reports at a checkpoint
timebox_checkin(id="tb-...", note="M101 方案已出，还差验收标准", eta_min=6)

# plan expects to run long -> asks main
timebox_request_extension(id="tb-...", minutes=10, reason="等待 12 月数据切片")

# main approves from CLI/MCP or the dashboard
timebox_approve_extension(id="tb-...", approved=true)
```

## Running the tick

Every tick writes a heartbeat to `.workflow/runtime/timeboxes/.tick.json`;
`doctor`, `status`, `timebox-list` and `timebox_status` warn when active
timeboxes exist but the heartbeat is missing/stale or from another version.
Outbox/Orca delivery happens outside the per-timebox lock, and tick skips a
contended box instead of blocking the web server event loop.

**After upgrading `mpt-workflow`**, restart any long-running dashboard or MCP
processes so they load the new code (check `/api/status` version and
`/api/timeboxes` returning 200), or run `timebox-tick` as a daemon/cron.

The web dashboard ticks timeboxes every 2 seconds while it is open. For
headless / always-on use, run either a daemon:

```bash
mpt-workflow timebox-tick --root /path/to/program --interval 10000
```

or a one-shot command from cron/launchd (one shot is idempotent; overlapping
runs are safe thanks to per-timebox locks and message idempotency keys):

```cron
* * * * * /abs/path/to/mpt-workflow timebox-tick --once --root /path/to/program
```

CLI read helpers and user actions:

```bash
mpt-workflow timebox-list --root /path/to/program
mpt-workflow timebox-list --all --json --root /path/to/program
mpt-workflow timebox-approve-extension <id> --approve --root /path/to/program
mpt-workflow timebox-approve-extension <id> --deny --note "..." --root /path/to/program
mpt-workflow timebox-extend <id> --minutes 5 --reason "..." --root /path/to/program
mpt-workflow timebox-done <id> [--note "..."] --root /path/to/program
```

## Web dashboard

The dashboard shows a **时间盒** card near the top:

- cards view: attention (overdue / pending extension requests) first, then
  active timeboxes, then recent completions; each card shows assigner → owner,
  window, checkpoints, countdown, last checkin, push history, and buttons
  (“催一下”, “+5 分钟”, “批准/拒绝延期”, “完成”, “取消”);
- Gantt view (“甘特图”): now-centered timeline with each timebox window,
  elapsed/remaining bar, checkpoint ticks, and overdue bars;
- “+ 新建时间盒” opens a form (the web acts as `user` as assigner; main can
  assign its subordinates via MCP `timebox_assign`).

## Storage

`.workflow/runtime/timeboxes/<tb-id>.json` (gitignored). Each record stores
the assignment, start/due timestamps, checkpoint offsets and notifications,
extension requests/history, pushes and checkins. State (`scheduled/active/
at_risk/overdue`) is derived from the clock — no separate status database.
