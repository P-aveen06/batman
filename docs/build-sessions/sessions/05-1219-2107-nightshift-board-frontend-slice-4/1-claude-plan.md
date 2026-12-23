# Tirion brief: Nightshift board frontend (slice 4)

Status: Paveen gave Claude freedom to decide non-agent work (2026-12-19). Plan by Claude, written by Tirion.
Repo: batman on Paveen's Mac. The board backend from slice 3 is in the working tree, UNCOMMITTED: keep all of it; change backend files only where section 6 says.

## Hard rules
- No git writes (`add`, `commit`, `push`, `tag`, `stash`, `checkout`, `restore`). Leave every change uncommitted.
- Touch only `board/`, root `eslint.config.js`, root `sonar-project.properties`. Never `.env`, `harness/`, `agent/`.
- Packages are ALREADY INSTALLED (Claude ran npm install; your sandbox has no npm access). Use only: `react`, `react-dom`, `react-custom-kanban-board` (3.0.0), and dev: `vite`, `@vitejs/plugin-react`, `jsdom`, `@testing-library/react`, `@testing-library/jest-dom`, `@testing-library/user-event`, `eslint-plugin-react-hooks` (root), plus what is already there. Do not run `npm install`.
- Read `node_modules/react-custom-kanban-board/README.md`, `docs/API.md` and `dist/index.d.ts` for the real API before writing code. Do not guess props.
- Plain JavaScript + JSX (ESM), 4-space indent, double quotes. Clean for eslint-plugin-sonarjs recommended and react-hooks rules.

## 1. Layout
```
board/
  index.html                 Vite entry (title "Nightshift board")
  vite.config.js             root board/, outDir board/dist, dev proxy /api -> http://localhost:8787 (wrangler dev)
  src/ui/main.jsx            mounts <App/>
  src/ui/App.jsx             header (usage), new-card form, board
  src/ui/api.js              all fetch calls to the backend API, one function per endpoint, throws Error(body.error) on non-2xx
  src/ui/board-model.js      pure functions: API cards <-> package board data, column ids/titles, badge text
  src/ui/components/*.jsx    CardFace, CardTimeline, CardForm, AutopilotSwitch, UsageBadge (split as you see fit)
  src/ui/styles.css
  test/ui/*.test.jsx         Vitest + jsdom + Testing Library, fetch mocked
```

## 2. Board
- Five columns in this order with these ids: `todo` "To Do", `build` "Build", `validation` "Code Validation", `in_pr` "In PR", `on_hold` "On Hold". Cards in each column in `position` order (queue order, top first).
- Use the package's `ControlledKanbanBoard`. State comes from `GET /api/tasks`.
- A drag (between columns or within one) calls `POST /api/tasks/:id/move` with `{ to, position }` (position 1 = top). If the backend refuses (409 move not allowed, 429 run limit), roll the card back to where it was and show the error text in a small dismissible alert. Use the package's `usePersistentBoard` for this if it fits the API (save + rollback); otherwise implement the same with `onCardMove`.
- Refresh `GET /api/tasks` and `GET /api/usage` every 5 seconds, but never while a drag or a save is in progress, and never overwrite a card form the user is editing.
- The board holds no move rules of its own: the backend decides.

## 3. Card face (custom `renderCard`)
Title, then a row of badges:
- run status: idle, queued, running, paused, needs you, done (needs you in a warning colour)
- attempt "2 of 3" when attempt > 0 (attempt of retry_limit)
- gate: green "Gate OK" / red "Gate failed" / none, from the card's `last_gate` field (section 6)
- autopilot on: a small "Autopilot" badge
- PR link (opens in a new tab, `rel="noopener noreferrer"`) when `pr_url` is set

## 4. Card details (`enableCardDetails` + `renderCardDetailsExtra`)
- Edit title, description and acceptance checks (one per line) and the autopilot switch; save with `PATCH /api/tasks/:id`.
- Timeline from `GET /api/tasks/:id/events`, newest first: time (local, readable), actor, summary; `details` JSON shown in a collapsible block. Links in details are rendered as text, never as raw HTML (no `dangerouslySetInnerHTML` anywhere).
- Comment box: `POST /api/tasks/:id/comments`, then reload the timeline.

## 5. Header
- "Nightshift board" title.
- Usage from `GET /api/usage`: "3 of 10 runs used today".
- New card form: title (required), description, autopilot (default off) -> `POST /api/tasks`.

## 6. Small backend additions (with Workers tests in `board/test/`)
- `GET /api/tasks`: each card gains `last_gate`: `"ok"`, `"failed"` or `null`, taken from the newest `task_events` row of kind `quality_gate` for that card (`details.status` "OK" -> ok, anything else -> failed). One query, no N+1.
- Serve the built UI from the same Worker with Workers static assets in `wrangler.jsonc`: `assets.directory` "./dist", single-page-application not-found handling, and `run_worker_first` for `/api/*` so the API keeps working. API routes keep their current behaviour.

## 7. Scripts and config
- `board/package.json` scripts: `build` (vite build), `dev:ui` (vite), `start` (build then `wrangler dev`), keep `dev`, `test`, `test:coverage`, `db:migrate:local`.
- Vitest: keep the existing Workers-runtime tests exactly as they are, and add a second project for `test/ui/**` with the jsdom environment (Vitest `projects`). `test` and `test:coverage` run both. Coverage (Istanbul) covers `src/worker/**` and `src/ui/**` into one `board/coverage/lcov.info`. Keep the 80% thresholds.
- `eslint.config.js`: a block for `board/src/ui/**` and `board/test/ui/**` with browser globals, JSX enabled, and `eslint-plugin-react-hooks` recommended rules. `board/src/worker/**` keeps the Workers globals. Ignore `board/dist/`.
- `sonar-project.properties`: test files include `.jsx` (`sonar.test.inclusions=**/*.test.js,**/*.test.jsx`, and the same in `sonar.exclusions`).

## 8. Accessibility and look
Keyboard reachable controls, labels on every input, visible focus, enough colour contrast, badges readable without colour alone (text). Clean and calm; light theme only.

## 9. Tests (UI)
- board-model: cards to columns in position order, badge text for each status, attempt text, gate mapping.
- App: renders columns and cards from mocked `GET /api/tasks`; usage text; creating a card calls POST; a refused move (409) rolls back and shows the error; opening details loads and shows the timeline newest first; saving the form calls PATCH; comment calls POST.
- Backend: `last_gate` ok / failed / null.

## 10. Checks you run at the end (report output)
`npm run lint`, `npm test` (root), `npm run test:coverage --workspace board`, `npm run build --workspace board`, `git status --short`. Do not run `npm install`.
