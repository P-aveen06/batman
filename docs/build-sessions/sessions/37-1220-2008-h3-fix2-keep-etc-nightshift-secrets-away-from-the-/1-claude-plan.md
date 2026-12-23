# H3-fix2: keep /etc/nightshift secrets away from the tirion user

Edit only: `deploy/install.sh`, `deploy/README.md`, `harness/test/deploy.test.js`, `harness/lib/config.js` (subprocessEnv only), `harness/test/tirion.test.js` (one new test). Touch nothing else. No git writes, do not run install.sh/sudo.

## Why
The `tirion` user is in group `nightshift`. If the env files are `root:nightshift 0640`, Tirion can read every secret. systemd reads `EnvironmentFile=` as root, so the files must be `root:root 0600`.

## Changes
1. `deploy/install.sh`, step "Check environment file ownership and modes": for each `/etc/nightshift/{opencode,github,sonar,harness}.env`, missing → warning (unchanged); present → must be a regular non-symlink file owned `root:root` with mode exactly `600` (use `stat -c '%a:%U:%G'` == `600:root:root`), otherwise `die "Expected a regular root:root file with mode 0600: <file>"`. Also, if `/etc/nightshift` exists, require the directory to be owned `root:root` with no group or other write bit (e.g. 0700 or 0755 are fine); the files themselves must be 0600. The script must never chgrp anything under /etc/nightshift to nightshift and must never print file contents.
2. `deploy/README.md`: the env files are created by hand as `root:root`, mode `0600` (e.g. `sudo install -m 0600 -o root -g root /dev/null /etc/nightshift/github.env` then edit with sudoedit). Explain in one sentence: systemd reads them as root before dropping to `paveenkumar`; the `tirion` user (in group nightshift) must not be able to read them. Remove every `root:nightshift`/`0640` mention for env files.
3. `harness/test/deploy.test.js`: add static checks that `install.sh` contains `600:root:root` for the env-file check, does not contain `640:root:nightshift`, and has no `chgrp`/`chown` with `nightshift` and no `install ... -g nightshift` targeting `/etc/nightshift`; and that `deploy/README.md` does not contain `root:nightshift` near `.env` (simply: no line contains both `root:nightshift` and `env`) and does contain `0600`.
4. Defence in depth for child processes: `subprocessEnv` in `harness/lib/config.js` currently drops a fixed list (SONAR_TOKEN, OPENCODE_API_KEY, GITHUB_TOKEN, GH_TOKEN, HARNESS_TOKEN, NIGHTSHIFT_GIT_TOKEN). Keep that list and also drop any variable whose name matches the existing `environmentSecrets` name pattern (token, secret, password, api_key, access_key, private_key, auth suffixes). Keep `NIGHTSHIFT_GIT_TOKEN` re-added only by git.js's askpass env (unchanged). Add a test in `harness/test/tirion.test.js`: with `OPENCODE_API_KEY`, `GITHUB_TOKEN`, `SONAR_TOKEN`, `HARNESS_TOKEN` and `MY_EXTRA_SECRET` set in `process.env`, a fake Tirion script that writes its `env` to a file shows none of those names or values.

## Verify
`npm test --workspace harness`, `npm run lint`, `bash -n deploy/install.sh`.
