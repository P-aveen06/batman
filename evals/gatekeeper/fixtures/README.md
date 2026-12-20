# Gatekeeper replay fixtures

Each `patch.diff` applies to Nightshift sample commit `adc997680bac0bed7f406170c4e56fd3bbbcad48`. The `tests.json` and acceptance results are scripted eval inputs. J1 and J2 have the same application changes and review criterion; only J1 adds the README API documentation.

The `G*/sonar/` files are **synthetic replay responses**, not SonarQube recordings or scan results. No source PRs were supplied. They use the response envelopes in `_shapes` and the Sonar API shapes for keyed duplication and hotspot details. Omitted fields are not needed for replay. The analysis intentionally isolates the findings each case is meant to exercise; the measures do not represent a full scan of a patch or project. A synthetic `OK` gate on G6 does not mark the hotspot safe: the fixture expects a review proposal and `needs_you`.

Keyed filenames follow `harness/lib/sonar-client.js`: `lines-<component>.json` and `dups-<component>.json` replace slashes with underscores, `hotspot-<key>.json` uses the supplied hotspot key, and `rule-<key>.json` replaces the colon with an underscore. Components and issue keys are fixture identifiers.
