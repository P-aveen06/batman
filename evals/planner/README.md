# Planner acceptance-check evals

From the repository root, run:

```sh
node --env-file-if-exists=.env evals/planner/run.js --cases B1,B2,B3 --repeats 3
```

By default the CLI runs all six cards once. `--no-map` omits the repository map and writes a separate set of results. The CLI uses the OpenCode provider; the harness tests use scripted providers and never call it.

The eval builds `nightshift-todo-app` at `adc9976` and runs HTTP and UI acceptance checks against both that baseline and a temporary checkout with its reference patch applied. Every nonempty plan needs at least one `reproduces` check. Each `reproduces` check must fail an assertion on the baseline and pass on the fix; each `regression` check must pass on both. A case also needs to pass the plan checks on every repeat. The Omega trace scores are diagnostic. B4/B5 use the UI runner; N1 skips execution because it needs clarification and is graded by layer 1.

On the first attempt, Planner self-checks the generated checks against the baseline, in a fresh app process for each check. A validation issue or mismatch can use the single structured-output repair. The event JSONL logs `check_rejected` with the validation round, issue messages, and rejected checks; the results JSON contains the full plan, including its root cause and final checks. The summary and results show the check types. Retries, plans without acceptance checks, and plans that need human input skip the self-check.

Self-check and scoring allow up to 20 seconds for the app to become ready and 5 seconds per HTTP request, including its response body. Build and install have no deadline. If the app can't start, the Planner stops it and returns the unchanged plan without a repair. The summary shows `passed`, `repaired`, `failed`, `app_failed`, or `skipped`; results record the self-check status and number of rounds, and the reason for `app_failed`. Request timeouts are check runner errors, not evidence of reproduction.

UI checks use one headless Chromium browser per suite, a fresh context per check, 20 seconds per navigation, and 5 seconds per assertion. Install Playwright's Chromium to run UI checks. If it is missing, each UI check reports a runner error rather than a pass.

Strings asserted in `bodyMatches`, `bodyEquals`, or `expectText` must appear in the card title, description or acceptance criteria, or in an earlier request body, path, or UI fill value in the same check (case-insensitive).

`bodyHas` lists top-level key names such as `error`, not values or dotted paths. When the response is a list, every item must have the keys, and an empty list fails. `bodyMatches` partially matches JSON objects at any depth. Arrays must match in length and order, and primitives must match exactly without coercion. `bodyEquals` still compares the whole body.

An HTTP check can capture a JSON value using `id`, `$.todo.id`, or `$[0].id` syntax. A later path step uses `{{id}}` as a URL-encoded value. A body string consisting of `{{id}}` preserves the captured JSON type; interpolation inside a longer string substitutes text.

`{{repeat:a:501}}` stands for the letter `a` 501 times. It works in HTTP bodies, paths and expected values, and in the paths, labels, names, fill values and expected text of UI steps. A plan that types 60 or more of the same character in a row is rejected.

Reports and event JSONL are written under `results/`, named by UTC date and Planner version. The sample checkout and generated reports are ignored.

To regrade layer 1 from stored plans without an API key, sample checkout, or running any checks:

```sh
node evals/planner/run.js --rescore "evals/planner/results/<name>.json"
```

Layer 1 matches the root-cause file and line range (with a ±3-line tolerance) against any accepted location. The plan's changed files must independently include an accepted file. The rescore writes `<name>-rescored.json` next to the input without overwriting either file. It preserves layers 2 and 3 and recalculates run and case outcomes, keeping inconclusive layer 2 runs inconclusive.
