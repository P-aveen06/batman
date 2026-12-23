# Tirion brief: board fixes after review (slice 4, fix run)

Context: the board backend (slice 3) and frontend (slice 4) are in the batman working tree, uncommitted. Claude reviewed them in the running app. Four small fixes. Packages are installed; do not run npm install.

Hard rules: no git writes (add, commit, push, tag, stash, checkout, restore); touch only `board/`; no new dependencies; clean for eslint-plugin-sonarjs and react-hooks; keep every existing behaviour not named here.

## 1. Retry count is off by one (bug)
Today `attempt` starts at 0 and a red gate holds the card only when `attempt >= retry_limit`, so with retry_limit 3 the card holds on its 4th red gate. The plan says: after 3 failed tries the card goes to On Hold (needs you); at most 3 gate rounds per card.
Make `attempt` 1-based:
- When a card enters Build and its attempt is 0 (first time, from To Do or from On Hold), set attempt = 1.
- Red gate in Code Validation: if `attempt >= retry_limit` -> On Hold with run_status `needs_you`; else back to Build with `attempt + 1`.
- So with retry_limit 3: reds on attempts 1 and 2 go back to Build, the 3rd red holds the card.
- Moving a card to To Do still resets attempt to 0.
- The card face shows "Attempt N of M" whenever attempt > 0.
Update the tests: red on attempt 1 -> Build attempt 2; red on attempt 2 -> Build attempt 3; red on attempt 3 -> On Hold needs_you; first move into Build sets attempt 1.

## 2. Readable column names in messages and the timeline
Move errors and `moved` event summaries use raw ids ("Cannot move from build to in_pr", "todo → build"). Use the column titles instead: "Cannot move from Build to In PR", "Moved from To Do to Build" (titles: To Do, Build, Code Validation, In PR, On Hold). Keep the ids in event `details` ({from, to}). Update tests that check these texts.

## 3. Log card creation
`POST /api/tasks` writes a `created` event (actor `paveen`, summary "Created card"), so a new card's timeline is not empty. Add a test.

## 4. Five columns fit on a laptop screen
At a 1200 px wide window the On Hold column is cut off. Let the five columns share the width (each at least about 200 px) and only scroll sideways when the window is narrower than that.

## Checks at the end (report output)
`npm run lint`, `npm test` (root), `npm run test:coverage --workspace board`, `npm run build --workspace board`, `git status --short`.
