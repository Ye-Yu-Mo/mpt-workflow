# Runbook: package

1. Check out the release commit and confirm `git status` is clean.
2. Build the artifact with `<build command>`.
3. Write the artifact to `<artifact-path>` (outside the repo or under an
   ignored `artifacts/` directory).
4. Record:
   - version / git SHA
   - file size
   - SHA256
5. Copy the digest into `docs/runs/M<n>.md` and the release TODO.
6. Do not push a tag or upload to a registry in this step unless the TODO says
   so; packaging and publishing are separate decisions.

Keep the previous artifact until the run's rollback window closes.
