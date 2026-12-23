# Claude Plans and Tirion Builds

Batman, called Nightshift in these files, for the WeMakeDevs Night Shift hackathon: a kanban board whose cards are built overnight by a team of Omega agents, with Tirion writing the code and SonarQube Cloud gating every PR.

This archive holds every Tirion CLI session that built the core of the app, from 19 to 21 Dec 2026 (UTC; 20 to 21 Dec in India time). In each one, Claude wrote the plan (a Markdown brief) and Tirion, running headless, wrote all of the code. Claude then checked the result (tests, lint, Sonar) and wrote the next brief.

**47 Tirion sessions**, about **4.6 hours** of Tirion run time, **1186 tool calls**, 44.6M input tokens (mostly cached) and 598k output tokens.

All of them ran with the ChatGPT login. 42 used `gpt-6.2-sol`, and five (7, 8, 9, 11 and 12) used `gpt-6-luna`. Each transcript names its model near the top.

## How each folder is laid out

Each folder under `sessions/` is one plan paired with the build it produced:

- `1-claude-plan.md`: the brief Claude wrote, exactly as Tirion received it.
- `2-tirion-result.json`: Tirion's result (from `--result-json` where it was saved, otherwise rebuilt from Tirion's session store and marked so).
- `3-tirion-progress.log`: Tirion's live progress log (stderr), where it was saved.
- `4-tirion-transcript.md`: a readable walk through the run: the tools Tirion called, its thinking summaries, and its final answer.

Tirion's raw session records (45 MB) are not in this folder, to keep the repo small to clone.

`plans/` holds the larger multi-slice plans the briefs were cut from (harness core, Gatekeeper, Builder and Shipper, VM loop). `index.json` is this table in machine-readable form.

Times are UTC. Outcome is Tirion's own turn status; "incomplete" means Tirion stopped before finishing, and Claude followed up with a fix brief (the next rows show it).


## 1. Board and sample app

| # | Started (UTC) | Claude's plan | Tirion outcome | Min | Tools | Folder |
|---|---|---|---|---|---|---|
| 1 | 2026-12-19 19:45 | Batman cleanup and skeleton (slice 2) | completed | 6.3 | 53 | [open](sessions/01-1219-1945-batman-cleanup-and-skeleton-slice-2/) |
| 2 | 2026-12-19 20:01 | Nightshift sample to-do app (slice 1, draft for Paveen's approval) | completed | 16.6 | 35 | [open](sessions/02-1219-2001-nightshift-sample-to-do-app-slice-1-draft-for-pave/) |
| 3 | 2026-12-19 20:36 | Nightshift board backend (slice 3) — DRAFT for Paveen | completed | 13.1 | 41 | [open](sessions/03-1219-2036-nightshift-board-backend-slice-3-draft-for-paveen/) |
| 4 | 2026-12-19 20:50 | board tests do not start (slice 3, fix attempt 1) | no result | — | 11 | [open](sessions/04-1219-2050-board-tests-do-not-start-slice-3-fix-attempt-1/) |
| 5 | 2026-12-19 21:07 | Nightshift board frontend (slice 4) | completed | 11.5 | 48 | [open](sessions/05-1219-2107-nightshift-board-frontend-slice-4/) |
| 6 | 2026-12-19 21:20 | board fixes after review (slice 4, fix run) | completed | 4.0 | 35 | [open](sessions/06-1219-2120-board-fixes-after-review-slice-4-fix-run/) |
| 10 | 2026-12-20 04:01 | In `board/wrangler.jsonc`, the D1 entry still has the local placeholder `"database_id": "0 | completed | 0.3 | 3 | [open](sessions/10-1220-0401-in-board-wrangler-jsonc-the-d1-entry-still-has-the/) |
| 14 | 2026-12-20 09:54 | board gap fixes for the harness (slice 4b) | completed | 7.4 | 36 | [open](sessions/14-1220-0954-board-gap-fixes-for-the-harness-slice-4b/) |

## 2. VM overnight loop spike (Tirion on the VM)

| # | Started (UTC) | Claude's plan | Tirion outcome | Min | Tools | Folder |
|---|---|---|---|---|---|---|
| 7 | 2026-12-19 21:22 | Read BRIEF.md in this folder and do exactly what it says: write tirion-loop.js, then run n | completed | 4.3 | 30 | [open](sessions/07-1219-2122-read-brief-md-in-this-folder-and-do-exactly-what-i/) |
| 8 | 2026-12-19 21:27 | tirion-loop.js works in a smoke test (fake Tirion, kill and resume), but fix these before | completed | 4.6 | 25 | [open](sessions/08-1219-2127-tirion-loop-js-works-in-a-smoke-test-fake-tirion-k/) |
| 9 | 2026-12-19 21:32 | Four bugs left in tirion-loop.js. Fix exactly these, nothing else. Do not edit BRIEF.md, p | completed | 0.9 | 7 | [open](sessions/09-1219-2132-four-bugs-left-in-tirion-loop-js-fix-exactly-these/) |
| 11 | 2026-12-20 07:55 | One bug in tirion-loop.js, fix only this. In invokeTirion(), if the Tirion process exits b | completed | 0.2 | 3 | [open](sessions/11-1220-0755-one-bug-in-tirion-loop-js-fix-only-this-in-invoket/) |
| 12 | 2026-12-20 08:03 | Update tirion-loop.js for the VM's new, working Tirion sandbox (bubblewrap). Change only t | completed | 0.7 | 9 | [open](sessions/12-1220-0803-update-tirion-loop-js-for-the-vm-s-new-working-tir/) |

## 3. Planner agent and evals

| # | Started (UTC) | Claude's plan | Tirion outcome | Min | Tools | Folder |
|---|---|---|---|---|---|---|
| 13 | 2026-12-20 09:35 | Planner agent, its tools, check runner and evals — PART A (HTTP) | completed | 18.9 | 78 | [open](sessions/13-1220-0935-planner-agent-its-tools-check-runner-and-evals-par/) |
| 15 | 2026-12-20 11:51 | Planner Part A (B2 eval failure) | completed | 8.3 | 17 | [open](sessions/15-1220-1151-planner-part-a-b2-eval-failure/) |
| 16 | 2026-12-20 12:45 | planner-v3 (B3 eval miss) | completed | 1.1 | 8 | [open](sessions/16-1220-1245-planner-v3-b3-eval-miss/) |
| 17 | 2026-12-20 13:39 | planner-v4 (self-check and partial match) | completed | 7.4 | 25 | [open](sessions/17-1220-1339-planner-v4-self-check-and-partial-match/) |
| 18 | 2026-12-20 14:11 | planner-v5 (bodyHas key rule and app deadlines) | completed | 3.8 | 13 | [open](sessions/18-1220-1411-planner-v5-bodyhas-key-rule-and-app-deadlines/) |
| 21 | 2026-12-20 14:51 | Planner Part B — UI checks, B4/B5, carry-over fixes (planner-v6) | completed | 7.9 | 44 | [open](sessions/21-1220-1451-planner-part-b-ui-checks-b4-b5-carry-over-fixes-pl/) |
| 23 | 2026-12-20 15:18 | planner-v7 | completed | 2.1 | 8 | [open](sessions/23-1220-1518-planner-v7/) |
| 26 | 2026-12-20 18:21 | planner-v8 | completed | 1.6 | 8 | [open](sessions/26-1220-1821-planner-v8/) |
| 31 | 2026-12-20 19:07 | planner-v9 | incomplete | 8.3 | 28 | [open](sessions/31-1220-1907-planner-v9/) |
| 38 | 2026-12-20 20:12 | loosen the Planner eval layer-1 scorer (eval only, no agent change) | completed | 2.5 | 15 | [open](sessions/38-1220-2012-loosen-the-planner-eval-layer-1-scorer-eval-only-n/) |

## 4. Builder and Shipper agents

| # | Started (UTC) | Claude's plan | Tirion outcome | Min | Tools | Folder |
|---|---|---|---|---|---|---|
| 19 | 2026-12-20 14:33 | Builder and Shipper agents, their tools and evals | completed | 15.4 | 49 | [open](sessions/19-1220-1433-builder-and-shipper-agents-their-tools-and-evals/) |
| 24 | 2026-12-20 16:59 | Builder/Shipper/Gatekeeper review fixes. | incomplete | 3.5 | 11 | [open](sessions/24-1220-1659-builder-shipper-gatekeeper-review-fixes/) |
| 28 | 2026-12-20 18:32 | Builder v2 fixes for three eval misses. | completed | 2.6 | 21 | [open](sessions/28-1220-1832-builder-v2-fixes-for-three-eval-misses/) |
| 29 | 2026-12-20 18:58 | Builder v3 evidence-path fix. | completed | 1.4 | 8 | [open](sessions/29-1220-1858-builder-v3-evidence-path-fix/) |

## 5. Gatekeeper agent (Sonar reader)

| # | Started (UTC) | Claude's plan | Tirion outcome | Min | Tools | Folder |
|---|---|---|---|---|---|---|
| 22 | 2026-12-20 15:01 | Gatekeeper agent, Sonar reader, verdict code and evals | completed | 16.1 | 82 | [open](sessions/22-1220-1501-gatekeeper-agent-sonar-reader-verdict-code-and-eva/) |
| 27 | 2026-12-20 18:23 | Gatekeeper fixture recorder (evals/gatekeeper/make-prs.js) | completed | 7.6 | 21 | [open](sessions/27-1220-1823-gatekeeper-fixture-recorder-evals-gatekeeper-make-/) |

## 6. Sonar and CI fixes

| # | Started (UTC) | Claude's plan | Tirion outcome | Min | Tools | Folder |
|---|---|---|---|---|---|---|
| 20 | 2026-12-20 14:33 | app processes must be fully gone before the check runner resolves (CI failure on Linux) | completed | 3.3 | 12 | [open](sessions/20-1220-1433-app-processes-must-be-fully-gone-before-the-check-/) |
| 25 | 2026-12-20 17:25 | Fix exactly these three SonarQube issues; change nothing else. | completed | 1.9 | 16 | [open](sessions/25-1220-1725-fix-exactly-these-three-sonarqube-issues-change-no/) |
| 39 | 2026-12-21 04:22 | CI fix: git.test.js needs a committer identity on CI | completed | 1.1 | 8 | [open](sessions/39-1221-0422-ci-fix-git-test-js-needs-a-committer-identity-on-c/) |

## 7. Harness core (H0 to H3)

| # | Started (UTC) | Claude's plan | Tirion outcome | Min | Tools | Folder |
|---|---|---|---|---|---|---|
| 30 | 2026-12-20 19:01 | Slice H0: board backend gaps (Nightshift board, Cloudflare Worker + D1) | completed | 5.3 | 18 | [open](sessions/30-1220-1901-slice-h0-board-backend-gaps-nightshift-board-cloud/) |
| 32 | 2026-12-20 19:17 | Slice H1: Nightshift harness dispatcher and plumbing | completed | 12.7 | 35 | [open](sessions/32-1220-1917-slice-h1-nightshift-harness-dispatcher-and-plumbin/) |
| 33 | 2026-12-20 19:30 | Slice H2: real Nightshift jobs on the existing agents | incomplete | 20.2 | 68 | [open](sessions/33-1220-1930-slice-h2-real-nightshift-jobs-on-the-existing-agen/) |
| 34 | 2026-12-20 19:52 | Slice H3: Nightshift harness deploy files (written now, NOT deployed) | completed | 4.2 | 23 | [open](sessions/34-1220-1952-slice-h3-nightshift-harness-deploy-files-written-n/) |
| 35 | 2026-12-20 19:59 | H1-fix: two dispatcher fixes | completed | 1.9 | 10 | [open](sessions/35-1220-1959-h1-fix-two-dispatcher-fixes/) |
| 36 | 2026-12-20 20:01 | H3-fix: make Tirion-as-`tirion` work on the VM | completed | 3.0 | 14 | [open](sessions/36-1220-2001-h3-fix-make-tirion-as-tirion-work-on-the-vm/) |
| 37 | 2026-12-20 20:08 | H3-fix2: keep /etc/nightshift secrets away from the tirion user | completed | 2.1 | 10 | [open](sessions/37-1220-2008-h3-fix2-keep-etc-nightshift-secrets-away-from-the-/) |

## 8. First end-to-end card runs, fixes

| # | Started (UTC) | Claude's plan | Tirion outcome | Min | Tools | Folder |
|---|---|---|---|---|---|---|
| 40 | 2026-12-21 04:31 | E2E fix 1: first real card run findings | completed | 4.1 | 18 | [open](sessions/40-1221-0431-e2e-fix-1-first-real-card-run-findings/) |
| 41 | 2026-12-21 04:38 | E2E fix 1b: false lease_lost after a successful result (race) | completed | 2.7 | 9 | [open](sessions/41-1221-0438-e2e-fix-1b-false-lease-lost-after-a-successful-res/) |
| 42 | 2026-12-21 05:07 | E2E fix 2: re-queued card replays 01 and skips the dependency install | completed | 3.5 | 17 | [open](sessions/42-1221-0507-e2e-fix-2-re-queued-card-replays-01-and-skips-the-/) |
| 43 | 2026-12-21 05:10 | E2E fix 2b+2c: health check and app environment | completed | 9.6 | 52 | [open](sessions/43-1221-0510-e2e-fix-2b-2c-health-check-and-app-environment/) |
| 44 | 2026-12-21 06:27 | E2E fix 3: workspace permissions, npm cache path, "Needs you" reason, read-only acceptance | completed | 7.7 | 44 | [open](sessions/44-1221-0627-e2e-fix-3-workspace-permissions-npm-cache-path-nee/) |
| 45 | 2026-12-21 06:43 | E2E fix 4: a failed Code Validation (or In PR) job can never be re-run | completed | 3.9 | 24 | [open](sessions/45-1221-0643-e2e-fix-4-a-failed-code-validation-or-in-pr-job-ca/) |
| 46 | 2026-12-21 08:06 | E2E fix 5: do not wipe node_modules after Tirion ran (vitest's private .vitest dir) | completed | 7.4 | 29 | [open](sessions/46-1221-0806-e2e-fix-5-do-not-wipe-node-modules-after-tirion-ra/) |
| 47 | 2026-12-21 08:24 | Board: raise the daily run limit from 10 to 50 | completed | 0.7 | 7 | [open](sessions/47-1221-0824-board-raise-the-daily-run-limit-from-10-to-50/) |

## Not included

- Tirion sessions from 18 and 19 Dec before the Nightshift build (a SonarQube chat and the shelved dependency-scanner idea).
- The nightly integration-branch run (21 Dec, 17:01Z onward), which was still in progress when this archive was made.

## Secrets check

Every file was scanned for tokens and keys (GitHub, Sonar, OpenAI-style, AWS, Google, Slack, JWT, private keys, and `*_TOKEN`/`*_KEY`/`PASSWORD` assignments). Nothing real was found: the only matches were test fixtures (for example `test-harness-token`, `fixture-ghp-deliberately-not-real`) and internal ids. Real secrets live in root-only env files on the VM and never went to Tirion.
