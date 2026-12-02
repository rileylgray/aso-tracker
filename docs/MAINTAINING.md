# Maintaining ASO Tracker

Notes for the maintainer. Contributors don't need this.

## One-time GitHub setup

1. **Actions:** Settings → Actions → General → allow all actions. Under "Fork pull request workflows from outside
   collaborators", keep **Require approval for first-time contributors**.
2. **Protect `main`:** Settings → Rules → Rulesets → New branch ruleset
   - Name `Protect main`, Enforcement **Active**
   - Bypass list: **Repository admin** (so you can still push directly)
   - Target: **Include default branch**
   - Rules: Restrict deletions · Block force pushes · **Require a pull request before merging** (1 approval,
     dismiss stale approvals, require review from Code Owners, require approval of the most recent push,
     require conversation resolution)
   - After CI has passed once: **Require status checks to pass**, adding every `test (...)` check
3. **Private vulnerability reporting:** Settings → Code security → enable it (SECURITY.md links to it).
4. **About box** (gear icon next to "About" on the repo page): description
   "Self-hosted App Store & Google Play keyword rank tracker with Claude built in. Runs locally, no accounts.",
   topics `aso`, `app-store-optimization`, `app-store`, `google-play`, `keyword-tracking`, `claude`, `mcp`,
   `self-hosted`.
5. Optional: Settings → General → Features → **Discussions** for questions, and a **Social preview** image
   (`docs/screenshot.png` works).
6. Settings → General → Pull Requests: allow **squash merging**, and turn on **Automatically delete head branches**.

## Reviewing pull requests

- CI must be green on all platforms.
- Check the PR checklist: no secrets or `data/` files, still zero-config, and token impact noted for any change
  to `src/ai.js`.
- Run it locally when it touches store fetching or the UI:
  `gh pr checkout <n> && npm ci && ASO_DB_PATH=./data/review.db npm start`.

## Releasing

1. Move "Unreleased" items in `CHANGELOG.md` under a new version heading, and bump `version` in `package.json`
   (`npm version <patch|minor|major> --no-git-tag-version`).
2. Commit, then tag and push: `git tag v1.2.3 && git push origin v1.2.3`.
3. GitHub → Releases → Draft a new release → choose the tag, paste the changelog section, publish.
