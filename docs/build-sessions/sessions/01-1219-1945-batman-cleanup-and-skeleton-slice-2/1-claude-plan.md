# Tirion brief: Batman cleanup and skeleton (slice 2)

Status: READY. Decisions answered 2026-12-19: #5 delete projectX-run.yml, #9 CI-based Sonar analysis (environment Night-run, org p-aveen06, key P-aveen06_batman).
Plan by Claude, written by Tirion. Repo: the batman folder on Paveen's Mac, branch main, base commit b710588.

## Hard rules for Tirion
- Do NOT run `git commit`, `git push`, `git tag`, `git add` or any other git write. Leave every change uncommitted.
- Do NOT touch `.env`, `.git/`, `node_modules/` (except via `npm install`), or `agent/long-agent.js`.
- Do not add any dependency not listed here. No new features beyond this brief.
- Node ESM (`"type": "module"`), 4-space indent, double quotes, as in the existing code.

## 1. Delete
- `scanner/` (whole folder)
- `test/` (whole folder, including `fixtures/` and `record-osv.js`)
- `agent/agent.js` (only AFTER step 3 has copied its provider setup)
- `agent/banner-agent.js`
- `.github/workflows/omega-banner.yml`
- `assets/` (whole folder)
- `.omega/` (whole folder; long-agent.js recreates it locally when run)
- `.github/workflows/projectX-run.yml` (Paveen: delete)

Keep: `agent/long-agent.js`, `.github/workflows/sonar-report.yml`, `.env`.

## 2. Create folders (each gets a one-line README.md saying what goes there, so git tracks it)
- `board/` (Cloudflare Worker + D1 + React UI; built in slice 3). Subfolders: `board/src/worker/`, `board/src/ui/`, `board/migrations/`, `board/test/`. Put the README only at `board/README.md`; leave subfolders out until slice 3 if they would be empty.
- `harness/` with `jobs/`, `agents/`, `tools/`, `lib/`, `test/`
- `evals/`
- `deploy/`
- `runs/`

## 3. harness/lib/model.js (moved out of agent/agent.js)
Export one function, `createOpenCodeProvider({ apiKey, model, sessionId, userAgent })`:
- Builds a `StructuredResponsesProvider` from `@future-agi/omega-core` exactly as agent.js does today: `id: "opencode-go"`, `baseUrl: "https://opencode.ai/inference/go/v1"`, headers `x-opencode-session` (sessionId, default `randomUUID()`) and `User-Agent` (default `"nightshift-harness/0.1"`).
- `model` defaults to `"gpt-6-luna"`.
- Throws an Error with a clear message if `apiKey` is empty after trim (no `process.exit` inside a library).
- Also export `readModelConfig(env = process.env)` returning `{ apiKey, model }` from `OPENCODE_API_KEY` / `OPENCODE_MODEL` (trimmed).
Keep the explanatory comments from agent.js about the Responses API and the two headers.

## 4. harness/test/model.test.js
`node:test` + `node:assert/strict`. Cover: default model, custom model, empty/whitespace key throws, headers set, `readModelConfig` trims and defaults. No network calls.

## 5. package.json files (npm workspaces)
Root `package.json`:
- `"name": "nightshift"`, `"private": true`, `"type": "module"`, description "Nightshift task board: Omega agents + Tirion + SonarQube gate", license ISC.
- `"workspaces": ["board", "harness"]`
- `"engines": { "node": ">=22.18.0" }`
- scripts: `"lint": "eslint ."`, `"test": "npm test --workspaces --if-present"`, `"test:coverage": "npm run test:coverage --workspaces --if-present"`, `"long": "node --env-file-if-exists=.env agent/long-agent.js"` (temporary, removed with long-agent.js)
- devDependencies: `eslint`, `eslint-plugin-sonarjs`, `globals` (latest stable at install time; install with `npm install -D`)
- no `dependencies`, no `main`

`harness/package.json`: name `@nightshift/harness`, private, type module, dependency `@future-agi/omega-core` `^1.4.2`; scripts `"test": "node --test \"test/**/*.test.js\""`, `"test:coverage": "node --test --experimental-test-coverage --test-reporter=lcov --test-reporter-destination=coverage/lcov.info --test-reporter=spec --test-reporter-destination=stdout \"test/**/*.test.js\""`.

`board/package.json`: name `@nightshift/board`, private, type module, no dependencies yet, no test script yet (slice 3 adds them).

Then run `npm install` at the root to regenerate `package-lock.json` (semver must disappear from it).

## 6. eslint.config.js (flat config, root)
- `eslint-plugin-sonarjs` recommended config, `globals.node`, ecmaVersion latest, sourceType module.
- ignores: `node_modules/`, `coverage/`, `board/dist/`, `.wrangler/`, `runs/`, `.omega/`.

## 7. .gitignore (append; keep existing lines)
```
coverage/
board/dist/
.wrangler/
.omega/
```

## 8. .env.example
```
# Copy to .env and fill in. Never commit .env.
OPENCODE_API_KEY=
OPENCODE_MODEL=gpt-6-luna
```

## 9. README.md
Replace the banner line with a short Nightshift intro and the folder map (board, harness, evals, deploy, runs, agent/long-agent.js as a temporary reference).

## 10. Sonar: CI-based analysis (Paveen chose this)
`sonar-project.properties` (root):
```
sonar.organization=p-aveen06
sonar.projectKey=P-aveen06_batman
sonar.sources=board/src,harness
sonar.tests=harness/test
sonar.test.inclusions=**/*.test.js
sonar.exclusions=**/*.test.js,runs/**,evals/**,board/dist/**
sonar.javascript.lcov.reportPaths=harness/coverage/lcov.info
```
(board/test is added to sonar.tests in slice 3, once it holds tests.)

`.github/workflows/sonar-scan.yml`: on push to main and on pull_request; `runs-on: ubuntu-latest`; `environment: Night-run` (the GitHub environment where Paveen stored SONAR_TOKEN; a job only sees environment secrets if it names the environment); checkout with `fetch-depth: 0`; setup-node 22; `npm ci --ignore-scripts`; `npm run test:coverage`; then the official `SonarSource/sonarqube-scan-action` (pin to a full commit SHA of its latest release) with `SONAR_TOKEN` from secrets and `SONAR_HOST_URL=https://sonarqube.us`. Least permissions: `contents: read`.

Order for Paveen: turn off Automatic Analysis in SonarCloud (Administration > Analysis Method) before pushing this, or the CI scan fails.
`sonar-report.yml` stays as it is (it reads the gate check on main).

## 11. Checks Tirion runs at the end (and reports output)
- `npm run lint` (must be clean)
- `npm test` (must pass)
- `git status --short` (list of changes for Paveen; no commit)

## After Tirion
Claude reviews the diff, runs the Sonar check through the Claude SonarQube plugin, and hands Paveen the file list to commit.
