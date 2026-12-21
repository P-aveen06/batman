# Nightshift harness deployment

## What runs where

On the GCP Debian/Ubuntu VM, systemd runs `/opt/batman/harness/dispatcher.js` as `paveenkumar` with group `nightshift`. The harness claims work from the board and runs Tirion as `tirion` via the dedicated sudoers rule. The code lives at `/opt/batman`; runtime data lives at `/var/lib/nightshift`.

## Prerequisites

- An existing `paveenkumar` account with root access on the VM, plus Bash, rsync, sudo, systemd, Git, Node **22.18 or newer**, and npm. Put Node and npm on the PATH visible to the root installer. If Node is outside the system PATH, arrange for workspace subprocesses to find Node and npm as well.
- Install Tirion at `/usr/local/bin/tirion` (owned by `root`, mode `0755`). The installer warns if the binary is missing or not executable but does not install it. If the `tirion` account is new, let the installer create it, then run Tirion's login once as the `tirion` user before starting the unit. The unit makes `/home` read-only except for `/home/tirion`, where Tirion keeps its login and state in `~/.tirion`, `~/.config/tirion`, and `~/.cache`.
- Create the four environment files by hand as `root:root`, mode `0600`. If `/etc/nightshift` does not exist, create it with `sudo install -d -m 0700 -o root -g root /etc/nightshift`; it must be owned by `root:root` and not writable by group or others. For a new file, run `sudo install -m 0600 -o root -g root /dev/null /etc/nightshift/github.env`, then `sudoedit /etc/nightshift/github.env`. Systemd reads the files as root before dropping to `paveenkumar`, so the `tirion` user (in group `nightshift`) must not be able to read them. The installer warns for missing files, but systemd requires all four at start.

| File | Variable names |
| --- | --- |
| `/etc/nightshift/opencode.env` | `OPENCODE_API_KEY`, `OPENCODE_MODEL` |
| `/etc/nightshift/github.env` | `GITHUB_TOKEN` |
| `/etc/nightshift/sonar.env` | `SONAR_TOKEN`, `SONAR_ORGANIZATION`, `SONAR_PROJECT_KEY` |
| `/etc/nightshift/harness.env` | `BOARD_URL`, `HARNESS_TOKEN`, `HOLDER`, `HARNESS_REPO_URL` |

## Install

On the VM, from a trusted checkout, run:

```sh
sudo deploy/install.sh /path/to/batman
sudo systemctl start nightshift-harness
```

The installer syncs the checkout to `/opt/batman` and enables the unit at boot. It does not start the unit immediately unless you pass `--start`; use that option only once the env files and Tirion are configured. If you omit the source directory, the installer uses its own checkout. To update a running installation, stop the unit before syncing and start it again afterward.

## Operate

```sh
sudo systemctl status nightshift-harness
sudo journalctl -u nightshift-harness -f
sudo systemctl stop nightshift-harness
sudo systemctl restart nightshift-harness
```

Before claiming work and then every hour (`HEALTH_INTERVAL_MS` in `harness.env`), the harness checks Sonar authentication, GitHub push permission for `HARNESS_REPO_URL`, and OpenCode authentication via the Console model list. The OpenCode key must be able to list models. When a check fails, the harness stops claiming new cards, posts a board banner, and rechecks every five minutes. An active card is not interrupted. The board Worker and its `0002_harness_health.sql` D1 migration must be deployed for the banner to work. Apply `0003_needs_you_reason.sql` before deploying the board Worker that displays failure reasons.

On stop or restart, systemd sends `SIGTERM` to all processes in the service's cgroup. The dispatcher stops claiming work and has up to 10 minutes for the current step to finish or unwind; cancellable work can stop sooner. After the timeout systemd kills any remaining service processes. The next start adopts the saved lease if it is still valid and resumes from the journal.

Both `paveenkumar` and `tirion` are members of `nightshift`. The `workspaces/` root, each `card-<id>/` workspace, and each workspace's `.nightshift/` directory use setgid mode `2770`, so both users can access them and newly created entries inherit the group. The unit uses `UMask=0007`, and the Tirion sudoers drop-in applies the same umask with `umask_override`. The harness sets `core.sharedRepository=group` on fresh and reused clones so Git can share repository data. Tirion writes its result in `.nightshift/`; the harness still writes its own process-group marker. The umask does not repair existing files: if an install reports `workspace file not group-writable`, check that the updated drop-in is installed and have the file owner or an administrator repair the reported permissions before retrying.

Git's ownership check is separate from group permissions. If Tirion needs to run Git in a harness-owned checkout, add that exact trusted workspace path to `safe.directory` in the `tirion` user's Git configuration. Do not disable the check globally.

## Logs and state layout

Under `/var/lib/nightshift`:

- `state/run-log.jsonl`: one JSON object per event, with `ts`, `level`, `event`, `sha`, and `pid`. Depending on the event it also includes `card`, `job`, `attempt`, `step`, `duration_ms`, `tokens` (`in`, `out`, `cached`, `reasoning`), `model`, and `details`. The `sha` can be `unknown` because the deploy sync excludes `.git`.
- `state/current.json` and `state/harness.pid`: saved lease/attempt and dispatcher lock, respectively; present while needed.
- `state/journal/`, `state/attempts/`, and `state/artifacts/`: per-card workflow journals, attempt manifests, and step outputs.
- `workspaces/card-<id>/`: per-card working checkout; `.nightshift/` within it holds Tirion results and harness diagnostics.
- `npm-cache/` and `npm-cache/_logs/`: setgid mode `2770`; app commands run by both the harness and Tirion use these instead of a home-directory npm cache.

## Download logs to your Mac

Replace `<zone>`, `<vm>`, and `<id>` before running these commands on your Mac:

```sh
gcloud compute scp --recurse --zone <zone> <vm>:/var/lib/nightshift/state ./nightshift-state-$(date +%F)
gcloud compute scp --recurse --zone <zone> <vm>:/var/lib/nightshift/workspaces/card-<id> ./nightshift-card-<id>-$(date +%F)
```

If your SSH user cannot read the files, use `sudo` on the VM to copy only the needed files to a private temporary directory readable by that user. Download from there and remove the temporary copy afterward. Do not stage the environment files or loosen live state permissions for a download.

## Rollback

```sh
sudo systemctl stop nightshift-harness
sudo systemctl disable nightshift-harness
sudo rm /etc/systemd/system/nightshift-harness.service /etc/sudoers.d/nightshift-tirion
sudo systemctl daemon-reload
```

This leaves the checkout, accounts, state, and environment files in place.
