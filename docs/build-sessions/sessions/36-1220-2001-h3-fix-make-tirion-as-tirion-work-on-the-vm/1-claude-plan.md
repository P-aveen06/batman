# H3-fix: make Tirion-as-`tirion` work on the VM

Repo: this repository. Edit only: `harness/lib/tirion.js`, `harness/lib/git.js`, `harness/lib/state.js`, `deploy/nightshift-harness.service`, `deploy/sudoers-nightshift-tirion`, `deploy/install.sh`, `deploy/README.md`, and tests `harness/test/tirion.test.js`, `harness/test/git.test.js`, `harness/test/state.test.js`, `harness/test/deploy.test.js`. Touch nothing else (other files have uncommitted changes from other work).

## Rules
- No git writes in this repository. Do not run install.sh, sudo, systemctl or visudo. No new dependencies.
- All existing tests pass; `npm run lint` clean; `bash -n deploy/install.sh` passes.

## Changes
A. Shared group access for the workspace (harness runs as `paveenkumar`, Tirion runs as `tirion`, both in group `nightshift`):
   - `install.sh` already creates group `nightshift` and adds both users; keep that, and keep `workspaces/` at 2770 root of the data dir.
   - `harness/lib/state.js` `workspaceFor(card)`: create `workspaces/card-<id>/` with mode 0o2770 (apply `chmodSync` after mkdir so umask cannot narrow it).
   - `harness/lib/tirion.js`: create `<workspace>/.nightshift` with mode 0o2770 instead of 0o700 (chmod after mkdir too). The pgid file stays written by the harness user.
   - `harness/lib/git.js` `ensureClone`: clone with `-c core.sharedRepository=group` and also set `git config core.sharedRepository group` on an existing clone during fetch, so objects and refs Tirion writes stay group-writable. Keep `UMask=0007` in the unit.
   - Tests: state/tirion create those dirs with the setgid + group-rwx bits (assert `(mode & 0o2770) === 0o2770`; skip the setgid assertion on platforms where the bit is not kept, e.g. check and `t.skip` if macOS drops it), git test asserts `core.sharedRepository` is `group` on a fresh clone and on a re-fetched one.
B. `deploy/nightshift-harness.service`: keep `ProtectHome=read-only`, change `ReadWritePaths=/var/lib/nightshift` to `ReadWritePaths=/var/lib/nightshift /home/tirion` with a comment: Tirion keeps its login and state in ~/.tirion, ~/.config/tirion and ~/.cache under /home/tirion.
C. The VM's Tirion binary is `/usr/local/bin/tirion` (root, 0755). Use it in the unit (`Environment=TIRION_BIN=/usr/local/bin/tirion`) and the sudoers entry (`paveenkumar ALL=(tirion) NOPASSWD: /usr/local/bin/tirion *`). install.sh: check that `/usr/local/bin/tirion` exists and is executable (warn if not; do not install it).
D. Update `harness/test/deploy.test.js` static checks for B and C (ReadWritePaths contains both paths; sudoers names only /usr/local/bin/tirion; unit TIRION_BIN). Update `deploy/README.md`: remove the ".nightshift 0700" blocker note, describe the shared-group model (group nightshift, 2770 dirs, core.sharedRepository=group, UMask 0007), the /usr/local/bin/tirion location, and that Tirion must be logged in once as `tirion` (`sudo -u tirion -H /usr/local/bin/tirion login` or however its login works; say "run Tirion's login as the tirion user" without inventing flags).

## Verify
- `npm test --workspace harness`, `npm run lint`, `bash -n deploy/install.sh`.
