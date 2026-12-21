# Gatekeeper replay fixtures

Each `patch.diff` applies to Nightshift sample commit `adc997680bac0bed7f406170c4e56fd3bbbcad48`. The `tests.json` and acceptance results are scripted eval inputs. J1 and J2 have the same application changes and review criterion; only J1 adds the README API documentation.

The checked-in `G*/sonar/` files are **synthetic replay responses**, not SonarQube recordings or scan results. No source PRs were supplied. They use the response envelopes in `_shapes` and the Sonar API shapes for keyed duplication and hotspot details. Omitted fields are not needed for replay. The analysis intentionally isolates the findings each case is meant to exercise; the measures do not represent a full scan of a patch or project. A synthetic `OK` gate on G6 does not mark the hotspot safe: the fixture expects a review proposal and `needs_you`.

Keyed filenames follow `harness/lib/sonar-client.js`: `lines-<component>.json` and `dups-<component>.json` replace `/` and `:` with `_`, `hotspot-<key>.json` uses the supplied hotspot key, and `rule-<key>.json` replaces `:` with `_`. Replay also looks for the old `lines-` and `dups-` names with `:` if the new name is absent.

## Recording real fixtures

From the repository root, preview the plan without touching GitHub or Sonar:

```sh
node --env-file-if-exists=.env evals/gatekeeper/make-prs.js --cases G1,G2 --dry-run
```

To record, remove `--dry-run`. Omit `--cases` to process G1–G9. Recording requires an authenticated `gh`, Git credentials with push access to `P-aveen06/nightshift-todo-app`, and a `SONAR_TOKEN` with access to its SonarQube Cloud project. The recorder uses an ignored clone under `evals/gatekeeper/.cache/` and one temporary draft PR per case. It waits up to 15 minutes for a gate on the exact PR head, then replaces that case’s `sonar/` directory with the recording.

The recorder attempts to close the PR and delete its remote branch even if recording fails or times out. It reports the PR, commit, and result for each case, continues to the next case, and exits nonzero if any case or cleanup step failed. If a cleanup error is reported, check the indicated PR or `eval/gk-<case>-<UTC minute>` branch in the sample repo.
