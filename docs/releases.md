# Releases and versioning

## Versions

Wealth Deck uses [Semantic Versioning](https://semver.org/) (`MAJOR.MINOR.PATCH`). While the version is `0.x`, any release may contain breaking changes; they are called out in [CHANGELOG.md](../CHANGELOG.md). GitHub releases of `0.x` versions are marked as pre-releases.

The running version is shown by `GET /api/health`:

```bash
curl https://wealth.example.com/api/health
# {"status":"ok","version":"0.0.1","timestamp":"…"}
```

## Docker image tags

| Tag | Published when | Use |
|---|---|---|
| `X.Y.Z` (e.g. `0.0.1`) | A release tag `vX.Y.Z` is pushed | Production: you decide when to update |
| `X.Y` (e.g. `0.0`) | Same, moves to the newest patch release | Get patch releases automatically |
| `latest` | Every push to `main` | Try the newest state; may change any time |
| `sha-<commit>` | Every push to `main` | Pin one exact build |

Pin a release in your Compose file:

```yaml
image: ghcr.io/scifire/wealth-deck:0.0.1
```

Updating is described in [installation.md](installation.md#choosing-an-image-tag). Take a backup first ([backup.md](backup.md)).

## Making a release (maintainers)

1. On a branch:
   - set the version: `npm version X.Y.Z --no-git-tag-version` (updates `package.json` and `package-lock.json`);
   - in `CHANGELOG.md`, rename `## [Unreleased]` to `## [X.Y.Z] - YYYY-MM-DD` and add a new empty `## [Unreleased]` above it.
2. Open a pull request, let CI pass, merge it into `main`.
3. Tag the merge commit and push the tag:

   ```bash
   git checkout main && git pull
   git tag -a vX.Y.Z -m "Wealth Deck X.Y.Z"
   git push origin vX.Y.Z
   ```

4. CI runs lint and tests, builds and pushes `:X.Y.Z` and `:X.Y`, and creates the GitHub release with the CHANGELOG section of that version as release notes. Check the release page and the package page afterwards.

The CHANGELOG must have a section `## [X.Y.Z]` for the tagged version; otherwise the release job fails (the image is still published). Keep the tag and the `package.json` version the same, because `/api/health` reports the `package.json` version.

## Changelog

[CHANGELOG.md](../CHANGELOG.md) follows [Keep a Changelog](https://keepachangelog.com/). Every pull request with a user-visible change adds a line under `[Unreleased]` in the right section (*Added*, *Changed*, *Fixed*, *Removed*, *Documentation*).
