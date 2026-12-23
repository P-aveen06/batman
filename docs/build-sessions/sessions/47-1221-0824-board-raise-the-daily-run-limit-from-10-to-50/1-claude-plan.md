# Board: raise the daily run limit from 10 to 50

Paveen (2026-12-21T08:24Z): "I want to increase it to 50." No git writes.

- `board/wrangler.jsonc`: `"RUN_LIMIT_PER_DAY": "50"`.
- The board tests read vars from wrangler.jsonc (vitest pool config). Keep the quota tests meaningful without making them create 50 cards: pin the test limit explicitly (e.g. `board/test/support.js` sets `RUN_LIMIT_PER_DAY: "10"` as the test default / via miniflare bindings override in `board/vitest.config.js`), so existing assertions like "10 of 10 runs used today" stay valid and independent of the deployed value. Add one small test (or assertion) that the deployed config in wrangler.jsonc is 50 if that is simple; otherwise skip.
- Update any README mention of the limit (board/README.md, deploy/README.md) if present.
Verify: `cd board && npx vitest run`, `npm run lint` from the repo root.
