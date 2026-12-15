# Milestones

Per-milestone structured handoff lives at `docs/milestones/<M>/handoff.md`.
TDD is the 1.14 default for non-ops milestones (`orca.tdd: false` disables it;
TODO frontmatter `tdd: false` opts one milestone out): the red `test` worker's
`evidence_run` writes it with an acceptance-item → test-id map, red evidence id
and sha256 of every declared test file. Green/verify handoffs verify those
hashes; the green spawn requires `red_reviewed=true` after plan reviews the red
handoff.

The template is `docs/template/milestones/handoff.md`.
