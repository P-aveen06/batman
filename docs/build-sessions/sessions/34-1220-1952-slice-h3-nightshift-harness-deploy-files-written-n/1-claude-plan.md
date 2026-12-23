# Slice H3: Nightshift harness deploy files (written now, NOT deployed)

Repo: this repository. Create/replace only files in `deploy/`: `deploy/nightshift-harness.service`, `deploy/install.sh`, `deploy/sudoers-nightshift-tirion`, `deploy/README.md` (replace the one-line placeholder), plus `harness/test/deploy.test.js` for static checks. Touch nothing else.

## Rules
- No git writes. No network. Do NOT run install.sh, sudo, systemctl or visudo yourself; this slice only writes files.
- No secrets in any file. Env files are referenced by path only.
- `npm run lint` must stay clean; `npm test --workspace harness` must pass.

## The VM (GCP, Debian/Ubuntu, systemd)
- Code lives at `/opt/batman` (this repo), owned by `paveenkumar`. The harness entry is `/opt/batman/harness/dispatcher.js` (`npm start --workspace harness` = `node dispatcher.js`).
- Data dir `/var/lib/nightshift` with `state/`, `state/journal/`, `state/attempts/`, `state/artifacts/`, `workspaces/`, owned by `paveenkumar`, mode 0750. Tirion (running as user `tirion`) must be able to write inside `workspaces/` (group `nightshift`, setgid dirs, 2770).
- Secrets in `/etc/nightshift/{opencode,github,sonar,harness}.env`, root:nightshift 0640 (created by Paveen by hand, not by the script).
- Tirion is installed for user `tirion` and runs through a narrow sudoers entry.

## deploy/nightshift-harness.service
```
[Unit] Description=Nightshift harness; After=network-online.target; Wants=network-online.target
[Service]
Type=simple
User=paveenkumar
Group=nightshift
WorkingDirectory=/opt/batman/harness
EnvironmentFile=/etc/nightshift/opencode.env
EnvironmentFile=/etc/nightshift/github.env
EnvironmentFile=/etc/nightshift/sonar.env
EnvironmentFile=/etc/nightshift/harness.env
Environment=HARNESS_DATA_DIR=/var/lib/nightshift
Environment=TIRION_RUN_AS=tirion
Environment=NODE_ENV=production
ExecStart=/usr/bin/node /opt/batman/harness/dispatcher.js
KillMode=control-group
KillSignal=SIGTERM
TimeoutStopSec=10min
PrivateTmp=yes
Restart=on-failure
RestartSec=10
NoNewPrivileges=no   (sudo to tirion needs it; add a comment saying why)
ProtectSystem=full, ProtectHome=read-only with ReadWritePaths=/var/lib/nightshift (add a comment)
[Install] WantedBy=multi-user.target
```
Use the real systemd syntax (one directive per line). Resolve the node path at install time (install.sh rewrites `/usr/bin/node` with `command -v node` if different).

## deploy/sudoers-nightshift-tirion
Allows only `paveenkumar ALL=(tirion) NOPASSWD: /home/tirion/.local/bin/tirion *` plus `Defaults:paveenkumar !requiretty` scoped to that rule. No other command, no root. Comment at top: installed as /etc/sudoers.d/nightshift-tirion, mode 0440, checked with `visudo -cf`.

## deploy/install.sh (bash, `set -euo pipefail`, idempotent, run as root by Paveen)
1. Refuse to run unless root. Print each step name; never print env file contents or any variable whose name contains TOKEN, KEY or SECRET.
2. Create group `nightshift` if missing; add `paveenkumar` and `tirion` to it (create system user `tirion` with home `/home/tirion` if missing).
3. Sync the repo to `/opt/batman` (argument: source dir, default the script's repo root) with `rsync -a --delete --exclude node_modules --exclude .git --exclude '**/coverage' --exclude runs --exclude .env`; chown paveenkumar; run `npm ci --omit=dev` as paveenkumar in /opt/batman (workspace harness).
4. Create `/var/lib/nightshift/{state,state/journal,state/attempts,state/artifacts,workspaces}` with owners/modes above.
5. Check `/etc/nightshift/*.env` exist with mode 0640 and group nightshift; warn (do not fail, do not create) for any missing one, naming the file only.
6. Install the sudoers drop-in via a temp file, validate with `visudo -cf <tmp>`, then install 0440 to `/etc/sudoers.d/nightshift-tirion`; abort without installing if visudo fails.
7. Install the unit to `/etc/systemd/system/nightshift-harness.service`, `systemctl daemon-reload`, `systemctl enable nightshift-harness`. Do NOT start it unless `--start` is passed.
8. Every step is safe to re-run.

## deploy/README.md
Sections: What runs where; Prerequisites (Node >= 22.18, tirion installed for user tirion, the four env files and which variables each holds — names only: OPENCODE_API_KEY / OPENCODE_MODEL; GITHUB_TOKEN; SONAR_TOKEN, SONAR_ORGANIZATION, SONAR_PROJECT_KEY; BOARD_URL, HARNESS_TOKEN, HOLDER, HARNESS_REPO_URL); Install (`sudo deploy/install.sh /path/to/batman`, then `sudo systemctl start nightshift-harness`); Operate (status, `journalctl -u nightshift-harness -f`, stop/restart semantics: SIGTERM lets the current step finish up to 10 min, the next start adopts the lease); Logs and state layout under /var/lib/nightshift (run-log.jsonl fields); Download logs to your Mac:
`gcloud compute scp --recurse --zone <zone> <vm>:/var/lib/nightshift/state ./nightshift-state-$(date +%F)` (and the same for one workspace), noting the user may need `sudo` copy to a readable tmp dir first; Rollback (stop, disable, remove unit and sudoers drop-in).

## harness/test/deploy.test.js (static checks, no execution of install.sh)
- unit file has User=paveenkumar, the four EnvironmentFile lines, HARNESS_DATA_DIR=/var/lib/nightshift, KillMode=control-group, TimeoutStopSec=10min, PrivateTmp=yes, Restart=on-failure.
- sudoers file allows only the tirion binary as user tirion (no `ALL` command, no `(root)`).
- install.sh: starts with a bash shebang and `set -euo pipefail`; calls `visudo -cf`; never contains `cat /etc/nightshift` or `echo $` of a TOKEN/KEY variable; `bash -n deploy/install.sh` passes (run via execFile).

## Verify before you finish
- `npm test --workspace harness`, `npm run lint`, `bash -n deploy/install.sh`.
