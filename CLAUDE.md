# ASO Tracker: notes for Claude

Local App Store Optimization tracker. Node 22.13+ ESM, Express 5, `node:sqlite`, vanilla JS front-end. No build step.

## Run

- `npm start`: dashboard on http://127.0.0.1:4321 (auto-refresh every 24h)
- `npm run refresh` / `npm run report`: CLI refresh and terminal summary
- `npm run mcp`: MCP server over stdio (registered in `.mcp.json`)

## Data model

app → listings (one per platform: `ios` / `android`) + markets (countries) + keywords (each in one country,
ranked on every listing) + competitors (one platform each, snapshotted in every country). Rankings are stored per
keyword × listing; snapshots and reviews per listing × country.

## Using the user's ASO data

When the `aso-tracker` MCP tools are available, use them for ASO questions: `list_apps` or `overview` first, then
`get_app_overview` with `store` + `country` for one listing in one country. Ranks: 1 = top, null = not in the
results checked (200 on iOS, 250 on Play). Popularity and difficulty are 0-100 heuristics (see README), not store
data. Use `search_store` for live checks; use `add_keywords`, `add_country` etc. only when the user wants changes.

## Code map

- `src/stores/appstore.js`, `src/stores/playstore.js`: connectors with the same interface
  (`search`, `lookup`, `reviews`, `suggest`). The iTunes API rejects browser user agents and answers 403 when
  rate-limiting (retried in `http.js`); only the apps.apple.com page fetch sends a browser UA.
- `src/tracker.js`: create/manage apps, platforms, countries, competitors; rank checks; popularity/difficulty;
  refresh loop; overview.
- `src/ai.js`: Claude via `@anthropic-ai/sdk` when `ANTHROPIC_API_KEY` is set, otherwise the `claude` CLI (`-p`).
  `pickScope` / `buildContext` choose the listing + country. Prompts live here.
- `src/db.js`: schema (`CREATE TABLE IF NOT EXISTS` on startup) and all SQL.

## Rules

- This repo is public. Never commit keys, `.env`, or anything in `data/`.
- Keep it zero-config: no new services, no native modules, nothing that needs an account to start.
