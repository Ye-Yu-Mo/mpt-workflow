# Milestones

Per-milestone structured handoff lives at `docs/milestones/<M>/handoff.md`.
With `orca.tdd: true` (1.14 preview, default off) the red `test` worker's
`evidence_run` writes it: acceptance-item → test-id map, red evidence id and
sha256 of every declared test file. Green/verify handoffs verify those hashes.

The template is `docs/template/milestones/handoff.md`.
