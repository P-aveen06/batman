# E2E fix 4: a failed Code Validation (or In PR) job can never be re-run

Edit only `harness/dispatcher.js` (and `harness/lib/state.js` if needed) and `harness/test/dispatcher.test.js`. No git writes. All harness tests pass, `npm run lint` clean.

Seen on the VM (sha 47a298d): cards B4 and B5 failed Code Validation ("needs_you"). The only way to re-run a failed job on the board is On Hold → back to the same column (resume, same attempt). The harness then claimed them, logged `resumed`, replayed all 8 validation steps from the Omega journal and posted `failed` again in under a second — nothing was re-checked.
Cause: in `reportResult` the `resultPosted: true` manifest marker is only written when `ctx.job === "build"`. For validation and ship, `prepareThread` therefore always reuses the finished thread `validation-<attempt>` and replays it.

Fix:
1. Write `resultPosted: true` for every job (build, validation, ship) once the board acknowledged a final outcome (`done`, `failed`, `red`). `paused` stays resumable (no marker).
2. Legacy/robustness: in `prepareThread`, when registering a new claim, also treat the prior thread as finished if the Omega journal already holds a completed result for every step in `job.STEPS` (i.e. a replay would execute nothing) — start the next `.rN` slot instead. This covers manifests written before this fix (B4/B5 on the VM) without editing state by hand. Use the existing journal/state helpers; do not read secrets.
3. A paused (held while running) thread with unfinished steps must still resume and replay the finished steps, as today.
4. Tests: (a) validation failed → hold → resume claim runs all validation steps fresh in `validation-1.r1`; (b) same for a legacy manifest without `resultPosted` whose journal has every step complete; (c) a hold mid-validation still resumes the same thread and replays finished steps; (d) ship done marker written.
Verify: `HOME=$(mktemp -d) GIT_CONFIG_NOSYSTEM=1 npm test --workspace harness`, `npm run lint`, and run `node --test test/dispatcher.test.js` 10 times from harness/ with 0 failures.
