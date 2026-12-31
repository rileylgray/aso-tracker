# Security

ASO Tracker runs locally and listens on `127.0.0.1` by default. It has no login, so don't expose it to the
internet.

If you connect Firebase or AdMob, your Google sign-in is saved in `data/google-signin.json`. It gives read-only access to
your Analytics and AdMob numbers, is never sent to the browser, and is git-ignored. Treat the `data/` folder as private.

If you find a security problem, please **don't open a public issue**. Report it privately through
[GitHub's security advisories](https://github.com/rileylgray/aso-tracker/security/advisories/new) instead.
