tirion-loop.js works in a smoke test (fake Tirion, kill and resume), but fix these before it runs overnight. Keep BRIEF.md as the spec. Do not edit BRIEF.md, package.json or eslint.config.js. Do not run the loop.

1. Remove the eslint-disable comment on line 1 and fix the findings properly instead. Keep every function at SonarJS cognitive complexity 15 or less. Format the file for a human reviewer: one statement per line, normal line lengths, no one-line functions crammed with several statements, a short comment on each section.
2. isLimit must check Tirion's stderr as well as the result error and final text. Count usage-limit retries separately from other attempts: up to LIMIT_MAX_RETRIES limit waits, then skipped_limit.
3. Tirion has its own --timeout, so do not SIGTERM it at the timeout. The backstop is a SIGKILL 3 minutes after the timeout.
4. Pacing: a kill during the pacing wait must not redo a finished step's Tirion runs. So move the wait to the start of the next step: each step result records paceUntil (its start + STEP_PACE_MINUTES), and the next step (step-02..step-12) first waits until the previous step's paceUntil. Log a pace_wait event with the wait in ms when it waits.
5. depsChanged must cover every package.json and package-lock.json in the repo (root, server/, web/), including new untracked ones.
6. setup: remove the workspace before each clone attempt, not just once.
7. The recovery event must use clear keys: replayed (count of completed steps) and interrupted (array of step ids), not filesChanged/titles. In events, error must be null rather than an empty string.
8. Make the 12 fallback step prompts concrete so the steps fit together: name the routes and status codes (for example POST /api/auth/register 201 / 400 / 409, POST /api/auth/login 200 with {token} / 401, Authorization: Bearer <token> on all /api/todos routes, 401 without it, todos scoped to the user, PATCH-style tag add/remove routes, ?tag=, ?q=, dueAt ISO field, GET /api/todos/due?within=<hours> returning overdue and due-soon todos), and say where tests go (server/test). Also keep the web app's tests passing; the web app may need to send the token, or leave the web UI unchanged if its tests do not hit the API.

Then run node --check tirion-loop.js and npx eslint tirion-loop.js, and fix everything they report.
