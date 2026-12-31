# Changelog

All notable changes to this project are listed here. Versions follow [Semantic Versioning](https://semver.org).

## [1.2.0] - 2026-12-31

- New **Performance** tab: connect your own Firebase and/or AdMob to see new users, active users and ad revenue
  under your keyword ranks, with listing and version changes marked. Works with either one or both, and shows only
  what you use. Includes ad networks mediated through AdMob.
- **Project with Claude** in the same tab: press the button and Claude projects the next 28 days and the current month,
  with a likely range, why, and what could change it. It never runs by itself, and the answer is saved.
- **Ask about a projection** in a box under it. Claude answers from the projection and the numbers behind it, and the
  questions stay with that projection.
- **All** in that tab's switchers adds up the App Store and Google Play, and every country, including ones you don't track.
- The country table in that tab also lists countries you don't track yet, with a button to start tracking them.
- New users and ad revenue (28 days) in the Overview once connected, a `performance` MCP tool, and one summary line
  for Claude's questions.
- You sign in to Google once with your own keys. The sign-in is saved in `data/`, so it survives restarts.
- Fixed on Windows with your Claude Code login: only the first word of Claude's instructions and none of the options after
  them got through, so answers used far more tokens than they needed.

## [1.1.1] - 2026-12-07

- Keyword ideas stay open after you track one, and ideas you already track are marked with ✓.
- The Keywords and In top 10 counts in the app header now update when you add keywords from ideas or re-check
  a rank.

## [1.1.0] - 2026-12-02

- Keyword difficulty is now relative to your app: the top 10 are compared with your listing's rating count and
  star rating in that country, instead of being scored on absolute strength alone. Existing keywords switch
  over on their next rank check.

## [1.0.0] - 2026-12-02

First public release.

- Track any number of apps on the App Store and Google Play, in any number of countries
- Daily keyword rank checks (top 200 on iOS, top 250 on Play) with history charts, 1-day and 7-day changes and
  the current top 10
- Popularity and difficulty estimates per keyword, platform and country
- Competitor tracking, with competitor ranks on every keyword
- Metadata snapshots and change log, rating history, review archive
- Keyword ideas from store autocomplete and competitor titles
- Claude features through your own Claude Code login or Anthropic API key: keyword suggestions,
  ✍ Rewrite listing (paste-ready text checked against each store's rules), review analysis and questions,
  all tuned for low token usage
- MCP server so Claude Code / Claude Desktop can query and manage the tracker
- `npm run refresh` / `npm run report` for cron or Task Scheduler
