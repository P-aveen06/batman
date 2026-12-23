# Tirion brief: Nightshift sample to-do app (slice 1, draft for Paveen's approval)

Status: APPROVED by Paveen 2026-12-19. Plan by Claude, written by Tirion.
Repo: new public GitHub repo `P-aveen06/nightshift-todo-app` (name to confirm), created empty by Claude, cloned to `~/Documents/Sparks/nightshift-todo-app` on Paveen's Mac.

## Hard rules for Tirion
- Do NOT run any git write (`commit`, `push`, `tag`, `add`). Claude commits and pushes after review.
- Only the dependencies listed here. Latest stable versions at install time.
- Node 22, ESM (`"type": "module"`), 4-space indent, double quotes.
- No comments or names in the code that point at the planted bugs (section 5).
- Code must be clean for `eslint-plugin-sonarjs` recommended rules.

## 1. Layout (npm workspaces)
```
package.json            root: workspaces ["server", "web"], scripts below
server/                 Express 5 JSON API
  src/app.js            createApp() -> Express app (no listen), so tests can start it on port 0
  src/index.js          listens on PORT (default 3000), serves web/dist in production
  src/store.js          in-memory todo store
  src/routes/todos.js   /api/todos routes
  test/*.test.js        node:test + node:assert/strict, real HTTP via fetch against app.listen(0)
web/                    React 19 + Vite
  src/main.jsx, src/App.jsx, src/api.js, src/components/*.jsx, src/styles.css
  test/*.test.jsx       Vitest + Testing Library, jsdom
eslint.config.js        flat config: sonarjs recommended + react-hooks, node and browser globals
sonar-project.properties
.github/workflows/sonar.yml
README.md
```

## 2. Features in the starting app (and only these)
- A todo: `{ id, title, done, createdAt }`.
- API: `GET /api/todos`, `POST /api/todos` `{title}` -> 201, `PATCH /api/todos/:id` `{title?, done?}` -> 200, `DELETE /api/todos/:id` -> 204. JSON errors as `{ error: "message" }`.
- UI: one page with an add form, the list (checkbox to toggle done, delete button), filter tabs All / Active / Done, and a footer "N items left".
- Vite dev server proxies `/api` to the Express port; `npm start` builds the web app and Express serves it plus the API on one port (the harness starts the app this way for acceptance checks).

## 3. Scripts (root)
- `dev`: server and Vite together
- `start`: build web, then run server
- `test`: both workspaces' tests
- `test:coverage`: server `node --test --experimental-test-coverage --test-reporter=lcov` to `server/coverage/lcov.info`; web `vitest run --coverage` (v8, lcov) to `web/coverage/lcov.info`
- `lint`: `eslint .`

## 4. Dependencies
- server: `express`
- web: `react`, `react-dom`
- dev: `vite`, `@vitejs/plugin-react`, `vitest`, `@vitest/coverage-v8`, `jsdom`, `@testing-library/react`, `@testing-library/jest-dom`, `eslint`, `@eslint/js`, `eslint-plugin-sonarjs`, `eslint-plugin-react-hooks`, `globals`, `concurrently`

## 5. Planted bugs (logic bugs that tests do NOT cover; each matches a seed card)
1. `POST /api/todos` accepts an empty or whitespace-only title and returns 201. (card B1)
2. New ids come from `todos.length + 1`, so after a delete a new todo can reuse an existing id. (card B2)
3. `PATCH /api/todos/:id` with an unknown id throws and returns 500 instead of 404. (card B3)
4. The footer's "N items left" counts all todos, not just the active ones. (card B4)
5. Deleting a todo calls the API but doesn't remove it from the list until a page refresh. (card B5)
The bugs must be plain logic mistakes, not Sonar issues, so the first scan of main is green.

## 6. Tests (keep coverage of non-buggy code at 80% or more)
- server: list, create (normal title), toggle done, delete, 404 on DELETE of unknown id.
- web: renders list from a mocked `api.js`, adds a todo, toggles done, filter tabs.

## 7. SonarCloud (CI-based analysis)
`sonar-project.properties`: `sonar.organization=p-aveen06`, `sonar.projectKey=P-aveen06_nightshift-todo-app`, sources `server/src,web/src`, tests `server/test,web/test`, both lcov paths, exclusions `**/dist/**,**/coverage/**`.
`.github/workflows/sonar.yml`: on push to `main` and `agent/**`, and on pull_request; `permissions: contents: read`; checkout `fetch-depth: 0`; setup-node 22; `npm ci --ignore-scripts`; `npm run test:coverage`; `SonarSource/sonarqube-scan-action` pinned to a full commit SHA of its latest release, with `SONAR_TOKEN` from repo secrets and `SONAR_HOST_URL=https://sonarqube.us`.

## 8. Checks Tirion runs at the end (and reports output)
`npm install`, `npm run lint` (clean), `npm test` (pass), `npm start` then `curl localhost:3000/api/todos` (200), `git status --short`.

## After Tirion (Claude)
1. Review the diff; run the Sonar check through the Claude SonarQube plugin.
2. Commit on `main` of the sample repo and push (agents own this repo; never the batman repo).
3. Paveen: import done by Claude with `sonar import`, then Paveen creates `SONAR_TOKEN` and runs `gh secret set SONAR_TOKEN -R P-aveen06/nightshift-todo-app`; Automatic Analysis turned off.
4. Smoke test (b): push a one-line change to `agent/smoke-1`, wait for the scan, read `api/qualitygates/project_status?projectKey=...&branch=agent/smoke-1` on sonarqube.us. If the Free plan doesn't analyse that branch, open a draft PR and read `...&pullRequest=N` instead. Then close the PR and delete the branch.

---

# Seed cards (draft, 15)

Bugs (planted, section 5)
- B1. POST /api/todos must reject an empty or whitespace-only title with 400.
- B2. New todos can get a duplicate id after a delete.
- B3. Updating a todo that doesn't exist returns 500; it should return 404.
- B4. "Items left" counts completed todos too.
- B5. A deleted todo stays on screen until the page is refreshed.

Small features
- F1. Trim titles before saving, in the API and the form.
- F2. Limit titles to 120 characters: 400 from the API and a counter in the form.
- F3. Edit a todo's title inline (double-click, Enter saves, Escape cancels).
- F4. "Clear completed" button, backed by `DELETE /api/todos?done=true`.
- F5. Search box that filters the list by title.
- F6. Priority (low, medium, high) on each todo, shown as a badge, with sort by priority.
- F7. Optional due date, shown on the todo and highlighted when overdue.
- F8. Empty-state message when the current filter shows no todos.
- F9. `GET /api/health` returning status, version and uptime.
- F10. Save todos to a JSON file so a server restart keeps them.

---
## Run notes for Tirion
- You are in the cloned, empty repo `nightshift-todo-app` (branch main, no commits). Build everything in sections 1 to 8 here.
- The seed cards above are for the board, NOT for you to implement. Implement only section 2, with the planted bugs from section 5.
- Your sandbox may block network access. If `npm install` is blocked, do not retry or work around it: write package.json files with exact current major versions, skip the install-dependent checks, and say so. Claude installs and re-runs the checks after you.
