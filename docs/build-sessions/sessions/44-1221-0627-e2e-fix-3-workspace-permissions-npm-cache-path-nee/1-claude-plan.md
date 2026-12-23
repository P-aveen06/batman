# E2E fix 3: workspace permissions, npm cache path, "Needs you" reason, read-only acceptance checks

Approved by Paveen 2026-12-21T06:26Z. No git writes. All harness and board tests pass, `npm run lint` clean. Keep `deploy/install.sh` / `harness/test/deploy.test.js` consistent with any deploy change.

## Seen on the VM (cards B4, B5)
Build ran Tirion as the `tirion` user via `sudo -n -u tirion -H /usr/local/bin/tirion ...` (harness/lib/tirion.js). sudo applies its default umask 0022, so files Tirion (and the tests it ran) created — e.g. `web/node_modules/.vite/vitest/...` — are `tirion:nightshift` `drwxr-sr-x` (no group write). In Code Validation step 01-e2e-check the harness (user `paveenkumar`) runs `npm ci`, which removes node_modules first and fails: `npm error code EACCES syscall rmdir .../web/node_modules/.vite`. Also: `npm error Log files were not written due to an error writing to the directory: /home/paveenkumar/.npm/_logs` (ProtectHome=read-only). The UI acceptance check then "did not run" and the Gatekeeper returned needsHuman → card "Needs you".

## (a) Group-writable Tirion files
- `deploy/sudoers-nightshift-tirion`: add `Defaults:paveenkumar umask=0007` and `Defaults:paveenkumar umask_override` so commands run as tirion get umask 0007 (sudo otherwise unions with 0022). Must still pass `visudo -cf`; update deploy tests that assert the file content.
- Safety net in the harness: after every Tirion run (03-run-tirion, 05-fix-if-needed, and any other place `runTirion` is used), make the workspace group-writable for files Tirion created: run `chmod -R g+rwX` on the workspace **as the tirion user** (the owner is the only one who can chmod its files) via the same sudo route — but sudoers only allows `/usr/local/bin/tirion *`, so instead do it from inside: simplest acceptable approach is the sudoers umask above plus, in the harness, before any `npm ci`/install in a workspace, detect files not writable by the harness user and fail with a clear error message naming the path ("workspace file not group-writable: <path>; check sudoers umask") instead of npm's EACCES. If you find a cleaner safe way within the existing sudoers rule (e.g. a Tirion CLI option that sets umask), use it and explain. Do NOT widen the sudoers rule to arbitrary commands.

## (b) npm cache and logs under /var/lib/nightshift
For every app command the harness runs (install, test, build, start, checks child) set `npm_config_cache=<dataDir>/npm-cache` (and logs go under it: `npm_config_logs_dir=<dataDir>/npm-cache/_logs`) via `appEnv()`. Create the dir with mode 2770. Tirion's environment: also pass the same `npm_config_cache` so tests Tirion runs don't touch /home. Tests: assert the env vars reach the commands.

## (c) "Needs you: <reason>" on the card
- When a job posts outcome `failed` (needs_you), include a short human reason in the result `remarks`/details: for validation, join the Gatekeeper fix-brief `needsHuman[].reason` (max ~300 chars total, secrets redacted via the existing `run.clean`); otherwise the failed step's error message (already one line, redacted).
- Board: store it (reuse the result event details; add a `needs_you_reason` column on tasks via a new D1 migration `0003_needs_you_reason.sql` if needed, cleared when the card is moved/re-queued). `GET /api/tasks` returns it. `CardFace.jsx` shows a line `Needs you: <reason>` (truncated, full text in title attribute) when run_status is needs_you; the card details (CardForm / CardTimeline) show the full reason. Board tests for API + UI.

## (d) Acceptance checks read-only
`CardForm.jsx` currently edits `acceptance_checks` as one-per-line text and sends them on Save (`task.acceptance_checks = checks.split(...)`), which would overwrite the Planner's structured checks (objects) with strings. Change: show acceptance checks as a read-only formatted list (id, title, type, and expected/description if present; handle both string and object entries), and do not send `acceptance_checks` on Save. If the PATCH route accepts acceptance_checks from the UI, keep the API backward compatible but the UI must not send it. UI tests: list renders objects and strings; Save payload has no acceptance_checks.

## Verify
`HOME=$(mktemp -d) GIT_CONFIG_NOSYSTEM=1 npm test --workspace harness`, board tests (`cd board && npx vitest run`), `npm run lint`, `bash -n deploy/install.sh`.
