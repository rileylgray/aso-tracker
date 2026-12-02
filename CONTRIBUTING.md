# Contributing to ASO Tracker

Thanks for helping! Bug reports, ideas and pull requests are all welcome. Please follow the
[Code of Conduct](CODE_OF_CONDUCT.md).

## How changes get in

- `main` is protected. Every change from contributors arrives as a **pull request**, must pass **CI**
  (`npm test` on Linux, macOS and Windows), and needs the **maintainer's approval** before it can be merged.
- Fork the repo, create a branch, open a pull request against `main`, and fill in the template.
- For anything bigger than a small fix, please open an issue first so we can agree on the approach before you
  spend time on it.

## Local setup

```bash
git clone https://github.com/<you>/aso-tracker.git
cd aso-tracker
npm install
npm run dev      # restarts on file changes
npm test         # offline tests: no network or Claude needed
```

Use a scratch database while developing so you don't touch your real data:

```bash
ASO_DB_PATH=./data/dev.db npm run dev
```

See [CLAUDE.md](CLAUDE.md) for a map of the code and the data model.

## Ground rules

1. **Zero-config stays zero-config.** `npm install && npm start` must keep working with no accounts, API keys,
   database servers, native modules or build step. Prefer Node built-ins over new dependencies.
2. **No secrets in the repo.** Never commit `.env`, API keys, tokens, or anything from `data/`.
3. **Keep Claude usage lean.** Anything sent to Claude costs the user tokens. If you change prompts or context
   in `src/ai.js`, send only what the task needs, keep the compact text format, and mention the before/after
   prompt size in your PR.
4. **Be kind to the stores.** Keep requests going through `src/stores/http.js` (throttled), and don't raise
   request rates.
5. **Match the existing style:** ES modules, small functions, comments that explain *why*.
6. **Add or update tests** in `test/` for logic you change, and keep them offline. CI runs them on Linux, macOS
   and Windows.
7. **Note user-facing changes** under an "Unreleased" heading in [CHANGELOG.md](CHANGELOG.md).

## Reporting bugs

Use the bug report template and include your OS, Node version, which store and country, and the relevant
server log lines (with anything private removed). Report security problems privately, as described in
[SECURITY.md](SECURITY.md).

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
