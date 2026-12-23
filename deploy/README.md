# Nightshift harness deployment

## What runs where

On the GCP Debian/Ubuntu VM, systemd runs `/opt/batman/harness/dispatcher.js` as `paveenkumar` with group `nightshift`. The harness claims work from the board and runs Tirion as `tirion` via the dedicated sudoers rule. The code lives at `/opt/batman`; runtime data lives at `/var/lib/nightshift`.

## Prerequisites

- An existing `paveenkumar` account with root access on the VM, plus Bash, rsync, sudo, systemd, Git, Node **22.18 or newer**, and npm. Put Node and npm on the PATH visible to the root installer. If Node is outside the system PATH, arrange for workspace subprocesses to find Node and npm as well.
- Install Tirion at `/usr/local/bin/tirion` (owned by `root`, mode `0755`). The installer warns if the binary is missing or not executable but does not install it. If the `tirion` account is new, let the installer create it, then run Tirion's login once as the `tirion` user before starting the unit. The unit makes `/home` read-only except for `/home/tirion`, where Tirion keeps its login and state in `~/.tirion`, `~/.config/tirion`, and `~/.cache`.
- Create the four environment files by hand as `root:root`, mode `0600`. If `/etc/nightshift` does not exist, create it with `sudo install -d -m 0700 -o root -g root /etc/nightshift`; it must be owned by `root:root` and not writable by group or others. For a new file, run `sudo install -m 0600 -o root -g root /dev/null /etc/nightshift/github.env`, then `sudoedit /etc/nightshift/github.env`. Systemd reads the files as root before dropping to `paveenkumar`, so the `tirion` user (in group `nightshift`) must not be able to read them. The installer warns for missing files, but systemd requires all four at start.

| File | Variable names |
| --- | --- |
| `/etc/nightshift/opencode.env` | `OPENCODE_API_KEY`, `OPENCODE_MODEL`. With an OpenAI key instead: `MODEL_PROVIDER=openai`, `OPENAI_API_KEY`, `OPENAI_MODEL` |
| `/etc/nightshift/github.env` | `GITHUB_TOKEN` |
| `/etc/nightshift/sonar.env` | `SONAR_TOKEN`, `SONAR_ORGANIZATION`, `SONAR_PROJECT_KEY` |
| `/etc/nightshift/harness.env` | `BOARD_URL`, `HARNESS_TOKEN`, `HOLDER`, `HARNESS_REPO_URL` |

`/etc/nightshift/projects.json` lists the repos the harness works on, one entry per project. Create it the same way, as `root:root` with mode `0600`, starting from `deploy/projects.example.json`. It holds no secrets: repo URLs, Sonar project keys, and app commands only. systemd needs it at start, because the unit loads it with `LoadCredential`, and the service reads that copy. Each project `id` must match the project id the board uses. Without the file, the harness works on `HARNESS_REPO_URL` alone, as before.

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

Before claiming work and then every hour (`HEALTH_INTERVAL_MS` in `harness.env`), the harness checks Sonar authentication, OpenCode authentication via the Console model list (OpenAI's model list with `MODEL_PROVIDER=openai`), and GitHub push permission for each project's repo (`HARNESS_REPO_URL` when there is no projects file). The OpenCode or OpenAI key must be able to list models. When the Sonar, OpenCode or OpenAI check fails, the harness stops claiming new cards. When a project's GitHub check fails, it stops claiming that project's cards and keeps claiming the others. It posts a board banner and rechecks every five minutes. An active card is not interrupted. The board Worker and its `0002_harness_health.sql` D1 migration must be deployed for the banner to work. Deploy the current board Worker before you set `MODEL_PROVIDER=openai`: an older one refuses reports that name OpenAI. Apply `0003_needs_you_reason.sql` before deploying the board Worker that displays failure reasons.

On stop or restart, systemd sends `SIGTERM` to all processes in the service's cgroup. The dispatcher stops claiming work and has up to 10 minutes for the current step to finish or unwind; cancellable work can stop sooner. After the timeout systemd kills any remaining service processes. The next start adopts the saved lease if it is still valid and resumes from the journal.

Both `paveenkumar` and `tirion` are members of `nightshift`. The `workspaces/` root, each `card-<id>/` workspace, and each workspace's `.nightshift/` directory use setgid mode `2770`, so both users can access them and newly created entries inherit the group. The unit uses `UMask=0007`, and the Tirion sudoers drop-in applies the same umask with `umask_override`. The harness sets `core.sharedRepository=group` on fresh and reused clones so Git can share repository data. Tirion writes its result in `.nightshift/`; the harness still writes its own process-group marker. The umask does not repair existing files: if an install reports `workspace file not group-writable`, check that the updated drop-in is installed and have the file owner or an administrator repair the reported permissions before retrying.

Git's ownership check is separate from group permissions. If Tirion needs to run Git in a harness-owned checkout, add that exact trusted workspace path to `safe.directory` in the `tirion` user's Git configuration. Do not disable the check globally.

## Logs and state layout

Under `/var/lib/nightshift`:

- `state/run-log.jsonl`: one JSON object per event, with `ts`, `level`, `event`, `sha`, and `pid`. Depending on the event it also includes `card`, `project` (the card's project id, for a card of a project), `job`, `attempt`, `step`, `duration_ms`, `tokens` (`in`, `out`, `cached`, `reasoning`), `model`, and `details`. The `sha` can be `unknown` because the deploy sync excludes `.git`.
- `state/current.json` and `state/harness.pid`: saved lease/attempt and dispatcher lock, respectively; present while needed.
- `state/journal/`, `state/attempts/`, and `state/artifacts/`: per-card workflow journals, attempt manifests, and step outputs.
- `workspaces/card-<id>/`: per-card working checkout; `.nightshift/` within it holds Tirion results and harness diagnostics.
- `npm-cache/` and `npm-cache/_logs/`: setgid mode `2770`; app commands run by both the harness and Tirion use these instead of a home-directory npm cache.

## Logs

Four log sources hold the run history. Under `/var/lib/nightshift/state/`:

- `logs/traces/card-<id>-<thread>.json`: Omega's trace of the four Omega agents (planner, builder, gatekeeper, and shipper) for one card and one thread, written through `OMEGA_TRACE_DIR`. Each file is a JSON array of trace events. A restarted thread gets its own file, and a resumed thread appends to its file. The events carry no step names, so use them for model and tool activity; the card and thread are in the file name. `logs/omega-trace.json` from earlier versions is still copied when it exists.
- `logs/tirion.jsonl`: every Tirion event, one JSON object per line, written as each event arrives, so a killed harness keeps every event it had received. Events are not fsynced, so after a power loss the last few may be missing. Each line has `event` (`tirion_started`, `tirion_event`, or `tirion_finished`) and a `card`, `job`, `attempt`, `step`, `session_alias`, and `project` tag; `project` is absent when the card has none. `tirion_event` carries Tirion's own JSONL stream as `data`. `tirion_finished` has the duration, exit code, classification, tokens, the first 2000 characters of the final text, and `unparsed_lines`, the number of Tirion stdout lines that were not JSON objects. A stdout line longer than 8 MiB is dropped and counted there.
- `run-log.jsonl`: the harness event log. It has `step_started`, `step_succeeded`, and `step_failed` for each step, `paused`, `resumed`, and `hold_requested` for pause and resume, `claim` and `card_moved` for card lifecycle, and `ts` on every line for timing.
- `journal/card-<id>.jsonl`: Omega's durable journal, one file per card, with the step records Omega uses to resume a card after a restart.

Omega's file sink keeps a card thread's events in memory only while that card's run lasts, so memory no longer grows with the service's uptime. The trace files are not rotated: delete the ones of cards you no longer need. `run-log.jsonl` is not rotated either, because it is the record of an unattended run and a rotation would split that record across files.

Before each claim the harness checks the free space on `/var/lib/nightshift`. Below 2 GiB it sweeps the finished workspaces once, checks again, and takes no new card until there is space. A card in progress is not interrupted. The harness logs `disk_low` and `disk_ok` to `run-log.jsonl`, and the board shows a `disk` `low_space` failure, rechecked as soon as the space changes.

To download all four to your Mac, run this from the repository root. It needs `gcloud` and sudo access on the VM:

```sh
deploy/pull-logs.sh
```

The script defaults to the VM `nightshift-test` in zone `us-central1-a`. Override them with `NIGHTSHIFT_VM` and `NIGHTSHIFT_ZONE`. It copies the files into `~/nightshift-logs/<UTC timestamp>/`, keeping the `state/` layout (for example `state/logs/traces/card-42-build-1.json`). It skips any file that is missing on the VM and prints a warning. It uses a temporary directory and tarball on the VM, then removes them. Environment files are never copied.

To download card workspaces, use `gcloud compute scp` on `/var/lib/nightshift/workspaces/card-<id>` with `--recurse`, and copy the files to a private temporary directory first if your SSH user cannot read them. Do not stage the environment files or loosen live state permissions for a download.

## Rollback

```sh
sudo systemctl stop nightshift-harness
sudo systemctl disable nightshift-harness
sudo rm /etc/systemd/system/nightshift-harness.service /etc/sudoers.d/nightshift-tirion
sudo systemctl daemon-reload
```

This leaves the checkout, accounts, state, and environment files in place.
