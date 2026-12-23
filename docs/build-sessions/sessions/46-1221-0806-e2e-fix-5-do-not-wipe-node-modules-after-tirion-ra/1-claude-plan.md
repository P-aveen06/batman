# E2E fix 5: do not wipe node_modules after Tirion ran (vitest's private .vitest dir)

Seen on the VM (sha f3c7871), card B4 build-1.r2: Tirion succeeded, then step 04-check failed in the new preflight:
`workspace file not group-writable: <ws>/node_modules/.vitest; check sudoers umask`.
The sudoers umask 0007 works (all other Tirion files are rw-rw----), but vitest deliberately creates `node_modules/.vitest/` mode 0700 and `.vitest-secret-token` mode 0600 owned by `tirion`, ignoring umask. The harness user cannot delete them, so any later `npm ci` (which removes node_modules) in that workspace fails — 04-check, Code Validation 01-e2e-check, and fix passes.

Fix (harness only; no git writes; tests + lint):
1. App installs in job-checks (04-check, validation e2e-check, and any other caller of `installCmd`) go through the same lockfile-hash cached `installDependencies` used by build step 01: skip `npm ci` when `node_modules` exists and the package-lock sha256 matches `.nightshift/install.sha`. Only run a real `npm ci` when the lockfile changed or node_modules is missing.
2. Preflight (`assertWritableForInstall`) runs only when a real install will run; when it does, ignore paths that npm would not touch if… no — keep it simple: when a real install is needed and the preflight finds tirion-only paths, fail with the existing clear message (this should now only happen if Tirion changed the lockfile, which the deny list prevents).
3. Point vitest's private cache away from node_modules for commands Tirion runs and for app commands: set `VITEST_CACHE_DIR`? Only if vitest supports an env for `.vitest`; otherwise skip this item and mention it.
4. Tests: build 01 installs; 03 fake Tirion creates `node_modules/.vitest` mode 0700; 04-check and validation's e2e-check do not reinstall (no npm ci invoked) when the lockfile is unchanged and pass; a changed lockfile still reinstalls.
Verify: `HOME=$(mktemp -d) GIT_CONFIG_NOSYSTEM=1 npm test --workspace harness`, `npm run lint`.
