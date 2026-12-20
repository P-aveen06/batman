# Planner HTTP evals

From the repository root, run:

```sh
node --env-file-if-exists=.env evals/planner/run.js --cases B1,B2,B3 --repeats 3
```

By default the CLI runs all six cards once. `--no-map` omits the repository map and writes a separate set of results. The CLI uses the OpenCode provider; the harness tests use scripted providers and never call it.

The eval builds `nightshift-todo-app` at `adc9976` and tests each HTTP plan against both that baseline and a temporary checkout with its reference patch applied. Every nonempty plan needs at least one `reproduces` check. Each `reproduces` check must fail an assertion on the baseline and pass on the fix; each `regression` check must pass on both. A case also needs to pass the plan checks on every repeat. The Omega trace scores are diagnostic. B4/B5 skip the HTTP layer because they need a UI runner; N1 skips it because it needs clarification. These skipped cases are graded by layer 1.

On the first attempt, Planner self-checks the generated HTTP checks against the baseline, in a fresh app process for each check. A validation issue or mismatch can use the single structured-output repair. The event JSONL logs `check_rejected` with the validation round, issue messages, and rejected checks; the results JSON contains the final checks. Retries, plans without HTTP checks, and plans that need human input skip the self-check.

The self-check and HTTP scoring allow up to 20 seconds for the app to become ready and 5 seconds per check request, including its response body. Build and install have no deadline. If the app can't start, the Planner stops it and returns the unchanged plan without a repair. The summary shows `passed`, `repaired`, `failed`, `app_failed`, or `skipped`; results record the self-check status and number of rounds, and the reason for `app_failed`. Request timeouts are check runner errors, not evidence of reproduction.

`bodyHas` lists top-level key names such as `error`, not values or dotted paths. `bodyMatches` partially matches JSON objects at any depth. Arrays must match in length and order, and primitives must match exactly without coercion. `bodyEquals` still compares the whole body.

An HTTP check can capture a JSON value using `id`, `$.todo.id`, or `$[0].id` syntax. A later path step uses `{{id}}` as a URL-encoded value. A body string consisting of `{{id}}` preserves the captured JSON type; interpolation inside a longer string substitutes text.

Reports and event JSONL are written under `results/`, named by UTC date and Planner version. The sample checkout and generated reports are ignored.
