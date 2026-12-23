![Batman's real run on 23 December 2026: 7 hours 50 minutes of untouched work, 101 tickets merged across 3 repos by 21:02 IST, 1 more needs a person, and 4 SIGKILLs after which it went on with the same ticket.](docs/readme/banner.png)

# Batman: leave tickets at night, wake up to merged pull requests

[![Quality gate](https://sonarqube.us/api/project_badges/measure?project=P-aveen06_batman&metric=alert_status)](https://sonarqube.us/summary/new_code?id=P-aveen06_batman&branch=main)

Batman is a task board for developers with small tickets nobody gets to. Agents on [Omega](https://github.com/future-agi/omega), Future AGI's framework, plan each ticket. [Tirion](https://github.com/tirioncode/tirion), Sonar's coding agent, writes the code. Nothing merges until SonarQube passes it.

> [!IMPORTANT]
> **The code is frozen. The run is not.** After the deadline, 23 Dec 2026, 23:59 IST, I will not commit or push anything to this repo. The [`submission`](https://github.com/P-aveen06/batman/tree/submission) tag marks the last commit.
>
> **The live numbers are higher than the ones here**, logged on 23 Dec 2026 at 21:02 IST. Batman keeps running and I'll keep adding tickets, so [the live board](https://nightshift-board.paveenkumar-dev.workers.dev/), its run log and the app repos keep growing. The board uses your time zone.

- **Many repos, one board.** I ran three, and [it accepts 50](board/src/worker/routes/harness.js#L70).
- **Runs all night.** Stuck on a ticket, it asks you and takes the next.
- **Starts where it stopped.** Kill it mid-ticket, start it again, and finished steps don't run twice.

## 101 tickets merged by 21:02 on 23 Dec 2026, 52 of them while nobody touched it

| 23 Dec, India time (IST) | Shelfwise | Chairtime | Deskline |
|---|---|---|---|
| Untouched, 03:19 to 11:30 | [18 tickets](https://github.com/P-aveen06/shelfwise/compare/b438e68...29a8ffc) | [18 tickets](https://github.com/P-aveen06/chairtime/compare/5f09220...9c73918) | [16 tickets](https://github.com/P-aveen06/deskline/compare/9bc1fd9...0513a3d) |
| Without a stop, 11:43 to 21:02 | [17](https://github.com/P-aveen06/shelfwise/compare/29a8ffc...f535774) | [17](https://github.com/P-aveen06/chairtime/compare/9c73918...8d740f4) | [15](https://github.com/P-aveen06/deskline/compare/0513a3d...3a32612) |
| All merged by 21:02 | [35](https://github.com/P-aveen06/shelfwise/compare/b438e68...f535774) | [35](https://github.com/P-aveen06/chairtime/compare/5f09220...8d740f4) | [31](https://github.com/P-aveen06/deskline/compare/9bc1fd9...3a32612) |
| Waiting for my review | [Morning PR](https://github.com/P-aveen06/shelfwise/pull/4) | [Morning PR](https://github.com/P-aveen06/chairtime/pull/4) | [Morning PR](https://github.com/P-aveen06/deskline/pull/4) |

The second stretch, 9 hours by 21:02, still grows, but two tickets were [sent back by hand](#by-hand) in it.

`main` holds only my starter app, because only I merge into it. The untouched stretch cost about $1.01 at list prices. [How I counted](#how-i-counted)

## Open the app, the videos and the log

| Link | What it shows |
|---|---|
| **The app** | [Open Batman's board](https://nightshift-board.paveenkumar-dev.workers.dev/) (view only), [pull the plug yourself](#try-it-live), or [try the three apps it works on](https://p-aveen06.github.io/nightshift-apps/). **Press "Add sample data" first, they start empty** |
| **Video 1**, 23 Dec, 3:12 AM IST | [Before the run](https://youtu.be/wnSqytDUeYA): starter repos, SonarQube pages, an empty run log |
| **Video 2**, 23 Dec, 8:57 AM IST | [First look](https://youtu.be/Y-ah7Tpd5O8) at the morning report |
| **Video 3**, 3 min | [The demo](https://youtu.be/jOM_QohfSGQ) |
| **Run log** | [`runs/2026-12-23-0319-to-2102-IST/`](runs/2026-12-23-0319-to-2102-IST/), or [on the board](https://nightshift-board.paveenkumar-dev.workers.dev/#/run-log) |
| **SonarQube** | [Quality gate on `main`](https://sonarqube.us/summary/new_code?id=P-aveen06_batman&branch=main): default gate and rules, unchanged. [Over 20,000 lines of code](https://sonarqube.us/component_measures?id=P-aveen06_batman&metric=ncloc), about 95% coverage (23 Dec, 22:42 IST) |
| **How I built it** | [47 plans and Tirion sessions](docs/build-sessions/INDEX.md) |

## How to read the run log

```text
runs/2026-12-23-0319-to-2102-IST/
├── README.md           start here: every ticket and how it ended
├── run-log.jsonl       written by Batman: every step of every ticket, in UTC
├── board-history.json  exported from the board: when each ticket was added, sent back and merged
└── Deskline/           one folder per app
    └── 18 Tag a ticket (2a937e17)/      one folder per ticket, in the order they ran
        ├── journal.jsonl                Omega's saved steps, used to resume
        └── omega-trace-build-1.json.gz  every agent call: job "build", try 1
```

| You want to see | Look for |
|---|---|
| The start | [`run-log.jsonl`](https://raw.githubusercontent.com/P-aveen06/batman/main/runs/2026-12-23-0319-to-2102-IST/run-log.jsonl) at `2026-12-22T21:49:47.061Z`, which is 03:19 IST. Earlier lines are test runs |
| A kill and restart | `harness_start` with no `shutdown` line before it. Then `step_replayed` (read from disk) and `step_started` (runs again) |

## I killed it twice during one ticket, and it still merged

"Order list and draft form" (Shelfwise), 23 Dec, times in IST:

| Time | What happened |
|---|---|
| 11:37:53 | The plan is ready, Tirion starts writing |
| **11:38:57** | **`SIGKILL`, while Tirion is writing** |
| 11:39:37 | Started by hand. Branch and plan come from the journal |
| **11:43:17** | **`SIGKILL` again, during the tests** |
| 11:43:37 | Tirion's code comes from the journal too. Only the tests run again |
| 11:47:42 | SonarQube passes it, and [it merges](https://github.com/P-aveen06/shelfwise/pull/22) |

The log after the second kill:

```text
06:13:34Z  harness_start
06:13:37Z  recovery
06:13:37Z  step_replayed  01-prepare-branch
06:13:37Z  step_replayed  02-plan
06:13:37Z  step_replayed  03-run-tirion
06:13:37Z  step_started   04-check  (stepAttempt 2)
```

## How one ticket gets from the board to a merge

![One ticket goes through three jobs. Build: the Planner agent plans, Tirion writes and fixes the code, the Builder agent describes it. Code Validation: SonarQube analyses the draft pull request, the Gatekeeper agent turns findings into a fix list, and Omega decides. In PR: the Shipper agent writes the pull request and it merges into agent/integration. If it doesn't pass, it goes back to Build, up to 3 tries.](docs/readme/flow.png)

**When SonarQube says no.** "Offer a place on screen" (Chairtime) passed all of Batman's own checks. On 23 Dec at 18:58 IST, SonarQube stopped it: 75% coverage on new code, where the gate wants 80%. The Gatekeeper wrote a fix list, Tirion [added the test](https://github.com/P-aveen06/chairtime/commit/13f6a2a), and SonarQube passed it at 19:13. A browser check cost one more try, and [it merged](https://github.com/P-aveen06/chairtime/pull/35) at 19:27.

**What it can't do.** Merge into `main`: [the code refuses](harness/lib/github.js). Tirion may change code [only in the ticket's folder](harness/lib/tirion.js), and on my server it can't read the keys.

<details>
<summary><b>What is Omega and what is my own code</b></summary>

| Omega 1.4.2 | My code |
|---|---|
| The four agents: Planner, Builder, Gatekeeper, Shipper | The board, and the queue that picks the next ticket |
| `entrypoint` and `task`: each job is a workflow, each step is saved | Starting and stopping Tirion |
| `FileOmegaDurableTaskJournalStore`: the journal used to resume | Reading SonarQube and GitHub |
| `verifyAcceptance`: the final yes or no, from tests, checks and the gate | The three-try limit and the refusal to touch `main` |
| Token budgets, secret scanning and traces | The morning report |

Agents hand over through saved results: the Planner's plan becomes Tirion's brief, SonarQube's findings become the Gatekeeper's fix list, and that list goes into the next plan. I don't use Omega's own handoff, scheduler or memory.

</details>

## How I built it: Claude planned, Tirion wrote the core

![Claude writes a plan, Tirion CLI builds it, tests and lint run locally, a person pushes, and SonarQube checks main.](docs/readme/built.png)

The [47 Tirion sessions](docs/build-sessions/INDEX.md) hold every plan, answer and transcript.

| Who | Wrote |
|---|---|
| **Tirion** | Batman's core, 20 to 21 Dec, with `gpt-6.2-sol` in 42 sessions and `gpt-6-luna` in 5. In the three apps, [10,571 lines](#how-i-counted) by 23 Dec, 21:02, with `gpt-6-luna`, 6,160 of them tests |
| **Claude** | The plans, the starter app ([2,477 lines](#how-i-counted), copied three times), the [160 tickets](https://nightshift-board.paveenkumar-dev.workers.dev/) for these three apps, and most of Batman after 21 Dec. [26%](#how-i-counted) of its non-test lines are from the Tirion days |
| **Omega agents** | Plans, fix lists and pull request texts, with `gpt-6-luna` through [OpenCode Go](https://opencode.ai/docs/go/), a monthly model plan. No code |

No other AI tools were used.

<a id="try-it-live"></a>
## Try it live: pull the plug yourself, no keys needed

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/P-aveen06/batman?quickstart=1)

Setting it up can take a few minutes, then a **START-HERE** page tells you what to do. The board opens in a new tab with six demo tickets. Turn on **Project** and **Autopilot**, open the board, and press **Pull the plug** while a ticket is in Build. Then press **Plug it back in**: the bar at the bottom says what Omega's journal kept from before the kill and which step started over.

**Real:** the board, Batman itself, the kill, Omega's agents and journal, git and the tests. **Simulated**, because they need private accounts: the model's answers, Tirion, SonarQube and GitHub.

<details>
<summary><b>Good to know, and how to run it on your computer</b></summary>

- You need a GitHub account, and it uses your own free Codespaces hours. A ticket takes about a minute. If the board doesn't open by itself, your browser may have blocked the tab: click **Ports**, then the globe next to **Batman's board**.
- The simulated SonarQube gate always passes, so the Gatekeeper has nothing to do. The real run is on [the live board](https://nightshift-board.paveenkumar-dev.workers.dev/).
- On macOS or Linux, `npm ci && npm run judge` does the same on your computer.
- To run only the kill test and a board without tickets:

  ```sh
  # Needs Node 22.18 or later
  git clone https://github.com/P-aveen06/batman.git && cd batman
  npm ci

  # Pull the plug: starts a job, kills it with SIGKILL, starts it again
  cd harness && node --test --test-name-pattern="SIGKILL restart" test/dispatcher.test.js && cd ..

  # Open the board on http://localhost:8787
  echo "HARNESS_TOKEN=any-long-text" > board/.dev.vars
  CI=1 npm run db:migrate:local -w board
  npm start -w board
  ```

</details>

<a id="own-keys"></a>
## Use your own repo and keys

All your keys go in `.env`.

<details>
<summary><b>Step by step: get the keys, fill in <code>.env</code>, start Batman</b></summary>

The commands are for macOS and Linux, with Node 22.18 or later.

**1. Get your keys,** from your own accounts. Copy each one right away, because most are shown only once.

| Key | What it is for | Where to get it |
|---|---|---|
| `OPENCODE_API_KEY` | The four Omega agents. The default | A paid [OpenCode Go](https://opencode.ai/docs/go/) plan. In its [console](https://opencode.ai/console), open **API keys** in the account menu and press **Create API key** |
| or `OPENAI_API_KEY` | The same agents, through OpenAI instead | [OpenAI's API platform](https://platform.openai.com/api-keys), with API credit. A ChatGPT plan doesn't include that |
| `GITHUB_TOKEN` | Branches, pull requests and merges in your repo | [A fine-grained token](https://github.com/settings/personal-access-tokens/new) for that repo only. Contents and Pull requests: read and write. Actions: read |
| `SONAR_TOKEN` | Reading SonarQube's verdict | [SonarQube Cloud](https://sonarqube.us): **My account**, **Access Tokens**, **Personal Tokens** |
| `HARNESS_TOKEN` | Batman's password for the board | Make it up: run `openssl rand -hex 32` |

**For the agents, OpenCode and OpenAI keys are supported, and you need only one of them.** Claude and other keys don't work. The OpenAI option hasn't been tried with a real key yet.

**2. Connect your repo to SonarQube.** Import it on SonarQube Cloud, turn off automatic analysis and choose **With GitHub Actions**. Its guide shows the secret and the files your repo needs. [This is the workflow](https://github.com/P-aveen06/shelfwise/blob/main/.github/workflows/sonar.yml) one of my apps uses. My three public repos ran on the free plan.

**3. Install Tirion**, which writes the code. [Install it](https://github.com/tirioncode/tirion#install), run `tirion` and choose **ChatGPT sign-in**. It uses your own ChatGPT plan, so it needs no key in `.env`. If you name that sign-in something other than `chatgpt`, put the name in `TIRION_PROFILE`.

**4. Get the code and make your two settings files.** If you already ran the commands above, stop that board with Ctrl+C, stay in its folder and start at `cp .env.example .env`. The last command installs the browser that Batman uses to click through your app.

```sh
git clone https://github.com/P-aveen06/batman.git && cd batman
npm ci
cp .env.example .env
cp deploy/projects.example.json projects.json
npx playwright install chromium
```

In `projects.json`, replace everything with your own repo, SonarQube project and commands:

```json
{
  "projects": [
    {
      "id": "my-app",
      "repoUrl": "https://github.com/OWNER/REPO",
      "sonarProjectKey": "OWNER_REPO",
      "sonarOrganization": "owner",
      "app": {
        "installCmd": "npm ci",
        "testCmd": "npm test",
        "buildCmd": "",
        "startCmd": "npm start",
        "readyPath": "/"
      }
    }
  ]
}
```

In `.env`, fill in these six lines and leave the rest as it is. `pwd` prints the full path of the folder you are in.

```sh
HARNESS_TOKEN=your-long-random-text
OPENCODE_API_KEY=your-opencode-key
GITHUB_TOKEN=your-github-token
SONAR_TOKEN=your-sonarqube-token
HARNESS_PROJECTS_FILE=/full/path/to/batman/projects.json
HARNESS_DATA_DIR=/full/path/to/batman-data
```

With an OpenAI key, leave `OPENCODE_API_KEY` empty and fill in these two lines too:

```sh
MODEL_PROVIDER=openai
OPENAI_API_KEY=your-openai-key
```

An OpenAI key without API credit passes the key check, but the ticket then stays on "Waiting for the usage limit". A restricted key must be allowed to list models and use the Responses API.

For SonarQube's EU region, also set `SONAR_BASE_URL=https://sonarcloud.io`. Git ignores `.env`, so your keys stay on your computer. Check the projects file with `node harness/lib/check-projects.js projects.json`. It should say "Projects file is valid: 1 project(s)."

**5. Start the board.** Use the same `HARNESS_TOKEN` as in `.env`:

```sh
echo "HARNESS_TOKEN=your-long-random-text" > board/.dev.vars
CI=1 npm run db:migrate:local -w board
npm start -w board
```

In a second terminal, in the same folder, add your repo with the `id` from `projects.json`:

```sh
curl -X POST http://localhost:8787/api/projects -H "content-type: application/json" \
  -d '{"id":"my-app","name":"My app","repo":"OWNER/REPO","sonar_project_key":"OWNER_REPO"}'
```

Open http://localhost:8787, add a ticket with **New module** and switch your project on.

**6. Start Batman** in the second terminal:

```sh
node --env-file=.env harness/dispatcher.js
```

The terminal stays empty. The board shows what Batman is doing, and `state/run-log.jsonl` in your `HARNESS_DATA_DIR` has every step.

**To change a key later,** edit `.env`, stop Batman with Ctrl+C and run step 6 again. It goes on where it stopped. If you change `HARNESS_TOKEN`, change it in `board/.dev.vars` too and restart the board.

**If no ticket starts,** look at the top of the board. When SonarQube, GitHub, OpenCode or OpenAI refuses a key, it says which one, and Batman takes no ticket. "Board HTTP 401" in the log means the two `HARNESS_TOKEN` values differ. Batman doesn't check Tirion's sign-in at the start, but `tirion auth status` does.

**What was tested:** steps 4 to 6 on 23 Dec 2026, on a fresh copy on Linux with made-up keys and without the browser download. SonarQube and GitHub refused the keys and the board said so. OpenCode and OpenAI couldn't be reached from there. With only the key checks faked, Batman took the first ticket. A whole ticket with real keys has run only on my server, a small Google Cloud VM set up with [`deploy/README.md`](deploy/README.md). The OpenAI option has passed automated tests only.

</details>

## What I would have missed without Omega, Tirion and SonarQube

| Without | What changes |
|---|---|
| **Omega**, with LangChain agents instead | LangGraph's [savers that survive a restart](https://docs.langchain.com/oss/javascript/langgraph/checkpointers) need a database, and LangChain's [built-in limits](https://docs.langchain.com/oss/javascript/langchain/middleware/built-in) count calls, not tokens. I would have written the journal, token budget and final check myself |
| **Tirion** with its ChatGPT login | One login ran [142 completed sessions](https://nightshift-board.paveenkumar-dev.workers.dev/#/run-log) by 23 Dec, 21:02, without an API key or a bill per token |
| **SonarQube** | "Offer a place on screen" would have merged with untested code, and a [test ticket](https://github.com/P-aveen06/nightshift-todo-app/pull/55) with an error nobody handled |

<a id="by-hand"></a>
## Everything done by hand, and what went wrong

| 23 Dec, IST | What was done |
|---|---|
| 03:19 | Switched the projects on. All 160 tickets were on the board by 01:41 |
| 03:29 | Put a [newer board page](https://github.com/P-aveen06/batman/commit/caa88be) online |
| 11:30 to 11:43 | Killed Batman four times, each time back within a minute |
| 13:19 | Corrected "Reports on screen" (Deskline). The Planner had asked about its impossible average. Merged at 13:33 |
| 19:06 | Sent "Tag a ticket" (Deskline) back to To Do. One of its checks was wrong, and the Gatekeeper ran out of tokens. Merged at 19:37 |

Up to 21:02, the board shows no other move by a person and no new ticket.

- **Not solved:** "Reply on screen" (Deskline) failed three times. One check looked for two table rows as one text.
- **99 of the 101 merged without a person touching the ticket:** [90 on the first try](runs/2026-12-23-0319-to-2102-IST/), 5 on the second, 4 on the third.

## The morning report, 23 Dec 2026, 8:57 AM IST

![The morning report on 23 December 2026 at 08:57 IST: 36 subtasks merged, 1 needs you, it never stopped, and the SonarQube gate passed for all 3 repos.](docs/readme/morning-report.png)

A "subtask" is a ticket. Read **1** for the result, **2** for what needs you, **3** for SonarQube's verdict, **4** for extra tries, **5** for each repo, **6** for how tickets ended. This is how the page looked that morning.

<a id="how-i-counted"></a>
<details>
<summary><b>How I counted</b></summary>

- **Untouched:** 23 Dec 2026, 03:19 to 11:30 IST, up to the first kill. The first line of the [run log](https://nightshift-board.paveenkumar-dev.workers.dev/#/run-log) says Batman "played for 7 h 50 min" in it. By the clock it is 8 h 10 min, because the board leaves out the short waits between jobs. The newer board page at 03:29 touched no ticket or agent.
- **Without a stop:** the board's "Longest run without a stop", from the last restart on 23 Dec at 11:43 IST. It was 9 h 0 min at 21:02 and grows until Batman stops.
- **By hand:** Claude switched the projects on and put the board page online after my go, and then only watched. The time 03:29 is from Cloudflare's deployment list. The four kills were mine. `board-history.json` holds every move and every new ticket. It labels each change by a person `paveen`, whoever made it. It doesn't store edits to a ticket's text, so the correction at 13:19 shows only as a move.
- **Tries:** the board shows 92 on the first try, because it counts the two tickets that were sent back.
- **The morning report picture:** the page is taller than my screen, so it joins two frames of video 2. I added the blue numbers.
- **Lines:** added lines, as each compare link above shows them. For the tests, run this in each app repo with its two commits: `git diff --shortstat b438e68 f535774 -- '*test*'`
- **The starter app:** its code without the lock file and settings. In Chairtime:

  ```sh
  git ls-tree -r --name-only 5f09220 | grep -E '\.(js|jsx|css|html)$' |
    xargs -I{} git show 5f09220:{} | wc -l
  ```

- **Red five times:** [SonarQube's activity page](https://sonarqube.us/project/activity?id=P-aveen06_batman) shows each time `main` failed the gate and passed again.
- **26%:** lines by `git blame` that are older than 21 Dec, 22:47 IST, when the Tirion period ended. It is rough, because later edits hide earlier ones:

  ```sh
  git ls-files board harness | grep -E '\.(js|jsx|css|sql)$' | grep -v test |
    xargs -I{} git blame --line-porcelain 0d0f3cb -- {} |
    awk '/^author-time/ {n++; if ($2 < 1797873420) t++} END {print t/n}'
  ```

- **$1.01:** tokens from `run-log.jsonl` between 03:19 and 11:30 IST on 23 Dec, at [OpenAI's list price](https://developers.openai.com/docs/models/gpt-6-luna) for `gpt-6-luna`. I paid flat plans, and the server is not included.

  | | Input | Of which cached | Output with reasoning | Cost |
  |---|---|---|---|---|
  | Tirion, 72 sessions | 9,929,046 | 8,399,998 | 183,678 | $0.33 |
  | Four Omega agents | 3,341,721 | 1,505,106 | 967,738 | $0.68 |

</details>

---

[MIT license](LICENSE). Built for WeMakeDevs Night Shift, December 2026.
