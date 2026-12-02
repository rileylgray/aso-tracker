# ASO Tracker

A self-hosted App Store Optimization dashboard you run on your own machine. Track keyword rankings on the
**Apple App Store** and **Google Play**, watch competitors, collect reviews, and use **your own Claude** for
keyword ideas, metadata rewrites and review analysis.

There are no accounts, no paid data APIs and no usage limits. Everything is stored in one SQLite file on your machine.

## Quick start

Requires **Node.js 22.13 or newer** (`node -v`).

```bash
git clone https://github.com/rileylgray/aso-tracker.git
cd aso-tracker
npm install
npm start
```

Open **http://localhost:4321**, click **+ Add**, and paste an App Store or Google Play link. Then add some keywords.

## What it does

| | |
|---|---|
| **Keyword ranks** | Your position in App Store search (up to 200 results) and Play search (up to 250), per country, checked daily, with charts and 1-day / 7-day change. |
| **Popularity & difficulty** | Popularity (0-100) is estimated from store autocomplete: the fewer letters needed before the store suggests the term, the more it's searched. Difficulty (0-100) comes from how many ratings the current top 10 have. Both are heuristics, like every third-party ASO tool. |
| **Top 10 per keyword** | See exactly who you're up against for each term. |
| **Competitors** | Track competitor apps, compare ratings and metadata, and see which competitor outranks you on each keyword. |
| **Metadata history** | Every refresh snapshots the listing, so title, subtitle and version changes (yours and competitors') are logged, and rating growth is charted. |
| **Reviews** | Recent reviews are pulled and stored on each refresh, so your review archive grows over time. |
| **Keyword ideas** | Suggestions from store autocomplete and competitor titles, no AI needed. |
| **Claude** | Suggest keywords (one click to track), rewrite title/subtitle/keyword field, analyse reviews, or ask any question about your data. |
| **Claude Code / Desktop (MCP)** | Chat with Claude about your ASO data, and let it add keywords or run refreshes. |

## Connecting your Claude

The tracker picks whichever of these it finds. No key is ever stored in this repo.

**Option A: your Claude subscription (no API key).** Install [Claude Code](https://claude.com/claude-code) and run
`claude` once to log in. The tracker calls the `claude` CLI in headless mode, so usage counts against your
existing Pro/Max plan.

**Option B: Anthropic API key (pay as you go).** Create `.env` (it's git-ignored) with:

```bash
ANTHROPIC_API_KEY=sk-ant-...
```

The top bar shows which connection is active. To force one, set `ASO_AI_PROVIDER=api` or `cli`. See
[.env.example](.env.example) for the model and other options.

### Use the data from Claude Code or Claude Desktop (MCP)

The repo includes an MCP server (`src/mcp.js`) with tools like `list_apps`, `get_app_overview`,
`keyword_rank_history`, `search_store`, `add_keywords`, `keyword_ideas` and `refresh`.

- **Claude Code:** run `claude` inside this folder. It picks up `.mcp.json` automatically (approve it once).
  Then ask things like *"Which of my keywords dropped this week and why?"* or *"Find 10 long-tail keywords where
  the top 10 apps have under 1,000 ratings and start tracking them."*
- **Claude Desktop:** add this to `claude_desktop_config.json` (Settings → Developer → Edit Config), using your
  real path:

  ```json
  {
    "mcpServers": {
      "aso-tracker": {
        "command": "node",
        "args": ["--disable-warning=ExperimentalWarning", "/absolute/path/to/aso-tracker/src/mcp.js"]
      }
    }
  }
  ```

## Keeping it up to date

While `npm start` is running it refreshes everything every 24 hours (and catches up on launch if a refresh is
overdue). You can also click **Refresh all**.

If you don't want to leave it running, schedule the CLI instead:

```bash
npm run refresh     # refresh every app, keyword and review, then exit
npm run report      # print ranks and 7-day changes in the terminal
```

- **macOS / Linux (cron):** `crontab -e` → `15 6 * * * cd /path/to/aso-tracker && /usr/local/bin/npm run refresh >> data/refresh.log 2>&1`
- **Windows:** Task Scheduler → daily task running `npm run refresh` with "Start in" set to this folder.

Rankings fluctuate during the day, so checking at the same time each day gives the cleanest trend lines.

## Where the data comes from

All sources are public and need no credentials:

- **App Store:** Apple's iTunes Search/Lookup API (search order and metadata), the customer-reviews RSS feed,
  the search-hints (autocomplete) endpoint, and the public app page (for the subtitle).
- **Google Play:** the [`google-play-scraper`](https://github.com/facundoolano/google-play-scraper) package.

Things to know:

- iTunes Search API order closely tracks, but isn't guaranteed identical to, what the App Store app shows a
  given user. That's true of most ASO tools.
- Apple allows roughly 20 requests per minute, so requests to each store are spaced out (`ASO_REQUEST_GAP_MS`,
  default 1.5s). A refresh of 50 keywords takes a few minutes.
- Search volume numbers from Apple Search Ads aren't used (they need an Apple ads account), so popularity is the
  autocomplete-based estimate described above.
- Track another country by adding the same app again with a different country.

## Data & privacy

- Everything is in `data/aso.db` (SQLite). Back it up by copying the file; reset by deleting it.
- The server listens on `127.0.0.1` only. Set `HOST=0.0.0.0` if you want it on your LAN. It has no login, so
  don't expose it to the internet.
- `.env` and `data/` are git-ignored, so keys and your tracking data stay off GitHub.

## Project layout

```
src/server.js      Express API + daily scheduler
src/tracker.js     ranks, popularity/difficulty, snapshots, reviews, refresh
src/stores/        App Store + Google Play connectors
src/ai.js          Claude (API or Claude Code CLI) + ASO prompts
src/mcp.js         MCP server for Claude Code / Desktop
src/cli.js         npm run refresh / report
src/db.js          SQLite schema + queries (node:sqlite, nothing to compile)
public/            dashboard (vanilla JS, Chart.js)
```
