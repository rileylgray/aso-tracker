# ASO Tracker: notes for Claude

Local App Store Optimization tracker. Node 22.13+ ESM, Express 5, `node:sqlite`, vanilla JS front-end. No build step.

## Run

- `npm start`: dashboard on http://127.0.0.1:4321 (auto-refresh every 24h)
- `npm run refresh` / `npm run report`: CLI refresh and terminal summary
- `npm run mcp`: MCP server over stdio (registered in `.mcp.json`)
- `npm test`: offline tests (node:test), also run in CI on every PR

## Data model

app → listings (one per platform: `ios` / `android`) + markets (countries) + keywords (each in one country,
ranked on every listing) + competitors (one platform each, snapshotted in every country). Rankings are stored per
keyword × listing; snapshots and reviews per listing × country. Optional Firebase/AdMob numbers are in
`daily_metrics`, per listing × country × day (a source that isn't used leaves its columns NULL).

## Using the user's ASO data

When the `aso-tracker` MCP tools are available, use them for ASO questions: `list_apps` or `overview` first, then
`get_app_overview` with `store` + `country` for one listing in one country. Ranks: 1 = top, null = not in the
results checked (200 on iOS, 250 on Play). Popularity and difficulty are 0-100 heuristics (see README), not store
data. Use `search_store` for live checks; use `add_keywords`, `add_country` etc. only when the user wants changes.
`performance` has new users and ad revenue when the user connected Google; timing next to ranks is a hint, not proof.

## Code map

- `src/stores/appstore.js`, `src/stores/playstore.js`: connectors with the same interface
  (`search`, `lookup`, `reviews`, `suggest`). The iTunes API rejects browser user agents and answers 403 when
  rate-limiting (retried in `http.js`); only the apps.apple.com page fetch sends a browser UA.
- `src/tracker.js`: create/manage apps, platforms, countries, competitors; rank checks; popularity/difficulty;
  refresh loop; overview.
- `src/ai.js`: Claude via `@anthropic-ai/sdk` when `ANTHROPIC_API_KEY` is set, otherwise the `claude` CLI (`-p`).
  `pickScope` / `buildContext` choose the listing + country. Prompts live here.
- `src/google.js`: optional Firebase (Analytics Data/Admin APIs) + AdMob (mediation report): OAuth sign-in with the
  user's own keys, app matching, daily sync. The sign-in is saved in `data/google-signin.json`; never return it or the
  keys from the API. `src/performance.js` combines the numbers with ranks. Every view must work with Firebase only,
  AdMob only, or both (`LAYOUTS` in `public/app.js`), and for store and country `all` (`bothStores`), which only the
  Performance tab, projections and the `performance` MCP tool take. Save fetched numbers only through `q.saveMetrics`: it
  drops them if the match changed meanwhile. Tests use `test/fake-google.js`.
- Projections are made by Claude, only when the user presses the button (`TASKS.projection` in ai.js); never run one
  automatically, and the same goes for questions about one (`TASKS.projection_ask`). `projectionData` / `projectionTable` /
  `buildProjection` in performance.js prepare the numbers and turn Claude's weekly totals into days. `src/projection.js` is the pure arithmetic Claude starts from (level + weekday
  pattern + fading trend, range from replays on past weeks); tests check that real totals land in its range about 4 times in 5.
- `src/listing.js`: per-platform field limits + policy rules (`RULES`), keyword-field cleanup, `checkListing`.
  Used by the rewrite task (`TASKS.rewrite` + `postRewrite` in ai.js) and the `check_listing` MCP tool. Update
  limits/rules here when Apple or Google change them.
- `src/db.js`: schema (`CREATE TABLE IF NOT EXISTS` on startup) and all SQL.

## Rules

- This repo is public. Never commit keys, `.env`, or anything in `data/`.
- Keep Claude token usage low: tasks in `src/ai.js` send only the context they need via `contextText` (compact
  tables, trimmed text, review budgets), set per-task effort, and reuse cached answers. Don't send JSON dumps or
  raise budgets without a reason. MCP tool results are compact JSON for the same reason.
- Contributions arrive as PRs to protected `main` (CI + maintainer approval). See CONTRIBUTING.md.
- Keep it zero-config: no new services, no native modules, nothing that needs an account to start.
