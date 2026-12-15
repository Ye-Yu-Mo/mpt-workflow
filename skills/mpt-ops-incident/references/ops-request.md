# Ops request reference

Every irreversible operation needs a one-shot main/user approval.

## Request shape

```text
ops_request(
  repo="ops",
  target="staging | prod | host",
  summary="一句话说明这条命令做什么、影响什么",
  command="<the exact command>",
  reason="为什么现在执行；main/user 据此决定是否批准",
  artifact="path sha256:<digest>",
  rollback="how to revert",
  timeout_ms=600000
)
```

## What main/user reviews

- target and repo;
- full command (wrapped, never truncated in the dashboard);
- summary (purpose/impact);
- reason (why now);
- artifact digest;
- rollback;
- timeout and expiry.

If any field is missing, the request is incomplete. A command without a
summary is rejected by the dashboard warning and should be canceled/re-requested.

## Approval

```bash
mpt-workflow ops-approve <op-id>          # user
mpt-workflow ops-list                     # user review
```

The approval binds the command/artifact/summary content hash. Editing the
approval file or swapping the command is refused at apply time.

## Apply

```text
ops_apply(approval="op-...", repo="ops")
```

- executes exactly once;
- refuses pending/expired/canceled/used approvals;
- refuses an approval edited after user review;
- writes exit/head/tree/dirty and truncated output to
  `docs/evidence/OPS.jsonl`;
- keeps the full log in `.workflow/runtime/ops/`.

## Incident mode

During an open incident, `main`'s `ops_request` is auto-approved and tagged with
the incident id. The dashboard shows the open window and can abort it; no message
is sent to the user. This is still one-shot and
still records evidence. It is not a license to run routine ops without review.

## Never

- `evidence_run` or Bash with ssh/deploy scripts as a substitute;
- secret values in command, summary, artifact or evidence;
- reusing an approval for a second command;
- push.


## Parallel runs (optional fields)

- `resources: string[]` — resource keys this command touches; `target` is
  always included. Example: `["staging", "host:web-1", "service:api"]`.
- `ops_approve(confirm_parallel=true, parallel_reason="...")` — required when
  the resources overlap an active ops approval; the reason is recorded on the
  approval. `ops_apply` re-checks conflicts and allows only disjoint or
  confirmed pairs to execute concurrently.
