# ASO Tracker: notes for Claude

Local App Store Optimization tracker. Node 22.13+ ESM, Express 5, `node:sqlite`, vanilla JS front-end. No build step.

## Run

- `npm start`: dashboard on http://127.0.0.1:4321 (auto-refresh every 24h)
- `npm run refresh` / `npm run report`: CLI refresh and terminal summary
- `npm run mcp`: MCP server over stdio (registered in `.mcp.json`)

## Using the user's ASO data

When the `aso-tracker` MCP tools are available, use them to answer ASO questions: `list_apps` first, then
`get_app_overview` for an app's metadata, keywords (rank, popularity, difficulty, 7-day rank), competitors and reviews.
Ranks: 1 = top, null = not in the results checked (200 on iOS, 250 on Play). Popularity and difficulty are 0-100
heuristics (see README), not store data. Use `search_store` for live checks and `add_keywords` only when the user
wants terms tracked.

## Code map

- `src/stores/appstore.js`, `src/stores/playstore.js`: connectors with the same interface
  (`search`, `lookup`, `reviews`, `suggest`). The iTunes API returns 403 for browser user agents; only the
  apps.apple.com page fetch sends one.
- `src/tracker.js`: rank checks, popularity/difficulty heuristics, refresh loop.
- `src/ai.js`: Claude via `@anthropic-ai/sdk` when `ANTHROPIC_API_KEY` is set, otherwise the `claude` CLI (`-p`).
  Prompts and the shared ASO system prompt live here.
- `src/db.js`: schema (created on startup with `CREATE TABLE IF NOT EXISTS`) and all SQL.

## Rules

- This repo is public. Never commit keys, `.env`, or anything in `data/`.
- Keep it zero-config: no new services, no native modules, nothing that needs an account to start.
