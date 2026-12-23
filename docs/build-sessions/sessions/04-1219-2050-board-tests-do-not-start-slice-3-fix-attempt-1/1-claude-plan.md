# Tirion fix brief: board tests do not start (slice 3, fix attempt 1)

Context: you built `board/` from the slice 3 brief (still uncommitted). Claude has now run `npm install`, so every package is in `node_modules/` and you can work offline.

Failure, from `npm test --workspace board`:
```
failed to load config from board/vitest.config.js
Error: Missing "./config" specifier in "@cloudflare/vitest-pool-workers" package
```
The installed `@cloudflare/vitest-pool-workers` is 0.23.0. Its package exports are only `.`, `./types` and `./codemods/vitest-v3-to-v4`. vitest is 4.x.

Do:
1. Read the installed package (its README, `package.json` exports and type definitions under `node_modules/@cloudflare/vitest-pool-workers/`) and fix `board/vitest.config.js` to use the API this version really has, including how D1 migrations are read and applied in tests.
2. Run `npm test --workspace board` and `npm run test:coverage --workspace board`. Fix whatever fails, in the tests or the code, without weakening any rule from the slice 3 brief (moves, run limit, leases, idempotency).
3. Then run `npm run lint` and `npm test` at the root, and `git status --short`.

Rules: no git writes; touch only `board/`; no new dependencies; keep everything clean for eslint-plugin-sonarjs. Report the final test and coverage numbers.
