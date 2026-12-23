Four bugs left in tirion-loop.js. Fix exactly these, nothing else. Do not edit BRIEF.md, package.json or eslint.config.js. Do not run the loop.

1. dependenciesChanged() runs `git diff --name-only <checkpoint> HEAD`, but HEAD is still the checkpoint at that point (nothing is committed yet), so it never sees Tirion's changes. Compare the checkpoint with the working tree: `git diff --name-only <checkpoint>`, plus the untracked files as now.
2. In runLoop, the recovery event's regex is written `/^step-\\d{2}$/` inside a regex literal, so it matches a literal backslash and replayed is always 0. Make replayed the number of completed step-NN steps with a correct regex.
3. run(): when options.timeout is set, SIGKILL the process at the timeout (one timer). Today it arms a second timer at timeout + timeout + 3 min and never kills at the timeout.
4. invokeTirion(): Tirion always prints a sandbox warning to stderr, so on a successful run `error` becomes that warning. On success, error must be null. On failure use data.error, else the stderr tail, else "Tirion exited <code>".

Also split the remaining lines that hold several statements (the starts of invokeTirion, runStep, setup and makeSummary, and the `let tests = ...; event(...)` lines) into one statement per line. Then run node --check tirion-loop.js and npx eslint tirion-loop.js and fix anything they report.
