# Development

- [Setup](#setup)
- [Project structure](#project-structure)
- [Architecture](#architecture)
- [HTTP API](#http-api)
- [Testing and linting](#testing-and-linting)
- [Translations](#translations)
- [Conventions](#conventions)
- [CI/CD](#cicd)

## Setup

Requires **Node.js 26** or newer (uses the built-in `node:sqlite`). No build step, no frontend framework.

```bash
git clone https://github.com/Scifire/wealth-deck.git
cd wealth-deck
npm install
npm run dev      # node --watch, restarts on changes
```

Open `http://localhost:3000`. Without `NODE_ENV=production`:
- an admin account is created on the first start and its password is printed to the console (set `ADMIN_PASSWORD` to choose one),
- a development master key is written to `data/.data-encryption-key`,
- a random `SESSION_SECRET` is used per start (you are logged out after each restart unless you set one).

For plain `http://localhost` set `ALLOW_HTTP=true`, otherwise the browser may drop the `Secure` session cookie (Chrome and Firefox accept it on `localhost`, Safari does not).

Useful extra for local work: *Load sample data* in the app.

| Script | Purpose |
|---|---|
| `npm start` | Start the server |
| `npm run dev` | Start with `--watch` |
| `npm test` | Run all tests once (Vitest) |
| `npm run test:watch` | Tests in watch mode |
| `npm run lint` | ESLint over `src`, `public`, `tests` |

## Project structure

```text
src/
  server.js              Entry point: creates the app, initial admin, backup scheduler, startup notices
  app.js                 Express app: security headers, routes, static files
  db/database.js         SQLite schema and settings
  crypto/data-encryption.js  Master key, per-user data keys, AES-256-GCM
  auth/                  Password hashing, session secret, login limiter, initial admin,
                         OIDC client and user mapping, TOTP and two-factor login (totp.js, mfa.js)
  middleware/
    auth.js              Session cookie, requireAuth / requireAdmin
    request-log.js       One log line per API request (req.log)
    error-handler.js     Last error handler: API errors, generic 500 for the rest
  routes/                auth, oidc, mfa (two-factor setup), portfolio, account (delete data/account), admin
  backup/                Nightly database backup (backup-service.js) and manual run (cli.js)
  http-errors.js         { error, code } responses
  logger.js              Logger (LOG_LEVEL, LOG_FORMAT, redaction)
public/
  index.html, styles.css Single page UI
  app.js                 UI logic
  charts.js              Canvas charts
  lookthrough.js         ETF analysis tab and the holdings import dialog
  income-views.js        Distributions, Taxes and Performance tabs
  tile-grid.js           Movable and resizable tiles (edit mode in the page)
  i18n.js, locales/      Translations
  shared/                Logic shared by browser and tests:
    portfolio-store.js   Portfolio document and all mutations
    calculations.js      Totals, growth, returns
    asset-classes.js     Net worth by asset class, asset class colours
    broker-csv.js        ING / UmweltBank CSV parsers
    etf-lookthrough.js   ETF holdings import, countries, sectors, companies, overlap
    xlsx-reader.js       Minimal .xlsx reader (first worksheet) for holdings files
    income.js            Distributions (dividends, fund distributions, interest)
    tax.js               Capital income tax estimate, Vorabpauschale
    performance.js       Time-weighted return (TTWROR) and IRR
    chart-visibility.js  Legend toggles
    table-sort.js        Column sorting of tables
    tile-layout.js       Tile layout logic per tab
  samples/sample-portfolio.json  Fictional sample data
tests/                   Vitest unit tests and Supertest API tests
examples/                Compose files and .env template
docs/                    Documentation
```

## Architecture

- **One document per user.** A user's whole portfolio (accounts, holdings, monthly values, transactions, brokers, tax exemption orders) is one JSON document. The browser loads it with `GET /api/portfolio`, applies all changes locally through `public/shared/portfolio-store.js` and saves the whole document with `PUT /api/portfolio`.
- **Optimistic concurrency.** Each save sends the revision it was based on. If another tab saved in between, the server answers `409 PORTFOLIO_CONFLICT` and the browser reloads.
- **Encryption at rest.** The server encrypts the document with the user's data key, which is wrapped with the master key from `DATA_ENCRYPTION_KEY`. See [security.md](security.md).
- **Calculations in the browser.** Totals, growth, returns and charts are computed client-side from the document (`public/shared/calculations.js`). The same modules are imported by the tests.
- **CSV import in the browser.** Bank exports are parsed in `public/shared/broker-csv.js` and never sent to the server as files.

## HTTP API

All endpoints are JSON. Errors are `{ "error": "<English message>", "code": "<CODE>" }`; the UI translates `code` via the `errors` section of the locale files. Authentication is an `httpOnly` session cookie.

| Method and path | Auth | Purpose |
|---|---|---|
| `GET /api/health` | none | `{ status, version, timestamp }`, used by the Docker health check |
| `GET /api/auth/status` | none | Current user, login methods, registration on/off |
| `POST /api/auth/register` | none | Self-registration (if allowed and password login is on) |
| `POST /api/auth/login` | none | Password login (rate limited per IP and per account); asks for a second step if two-factor login is on |
| `POST /api/auth/login/mfa` | none | Second login step: authenticator code or recovery code (pending-login cookie) |
| `POST /api/auth/logout` | none | End this session |
| `POST /api/auth/logout-all` | user | End all sessions of this user |
| `POST /api/auth/password` | user | Change password (ends other sessions) |
| `GET /api/auth/oidc/login`, `/callback` | none | Single sign-on flow; `?link=1` links the provider to the logged-in account |
| `GET /api/auth/mfa` | user | Two-factor status and remaining recovery codes |
| `POST /api/auth/mfa/setup` | user | Start setup: new secret, QR code and key (password required) |
| `POST /api/auth/mfa/enable` | user | Confirm setup with a code; returns the recovery codes |
| `POST /api/auth/mfa/disable` | user | Turn two-factor login off (password and code) |
| `POST /api/auth/mfa/recovery-codes` | user | New recovery codes (password and code) |
| `GET /api/portfolio` | user | Decrypted portfolio document and revision |
| `PUT /api/portfolio` | user | Save the document (with base revision) |
| `DELETE /api/account/data` | user | Delete all portfolio data (confirmation required) |
| `DELETE /api/account` | user | Delete the account (confirmation required) |
| `GET /api/admin/users` | admin | Users and the registration setting |
| `PATCH /api/admin/settings` | admin | Turn self-registration on or off |
| `POST /api/admin/users` | admin | Create a user |
| `DELETE /api/admin/users/:id` | admin | Delete a user and their data |
| `DELETE /api/admin/users/:id/mfa` | admin | Turn off two-factor login of a user who lost their device |

The route files in `src/routes/` are the reference for request bodies.

## Testing and linting

```bash
npm run lint
npm test
npx vitest run tests/broker-csv.test.js   # one file
npx vitest run -t "tax exemption"          # tests whose name matches
```

- Unit tests cover the shared browser modules (`portfolio-store`, `calculations`, `asset-classes`, `broker-csv`, `etf-lookthrough`, `chart-visibility`, `table-sort`), distributions, taxes and performance (`income-tax-performance`), partial monthly entry (`partial-month`), encryption (`data-encryption`), the initial admin, logging and the backup service.
- API tests (`api`, `portfolio-api`, `account`, `security`, `oidc`, `mfa`) start the Express app on a temporary database with [Supertest](https://github.com/ladjs/supertest). External services (OIDC provider) are replaced by fakes; nothing goes to the internet.
- `tests/locales.test.js` checks that every locale has the same keys as English.
- `tests/calculation-review.test.js` pins the expected figures of a review of all calculations.

Never use real bank exports or real portfolio figures in tests or fixtures; build small synthetic files instead.

## Translations

UI strings live in `public/locales/<language>.js`; `public/i18n.js` loads them and applies them to the page (`data-i18n*` attributes in `index.html`, `t('key')` in JavaScript). English is the default and the fallback for missing keys. The chosen language is stored in the browser.

To add a language:

1. Copy `public/locales/en.js` to `public/locales/<code>.js` and translate the values (keep the keys).
2. Register it in `LANGUAGES` in `public/i18n.js` with a label and an `Intl` locale for number formatting.
3. Run `npm test`: `tests/locales.test.js` checks that the keys match English.

## Conventions

- Code, comments, identifiers, database and API names are in English. The UI is translated.
- Plain JavaScript (ES modules), no build step, no frontend dependencies.
- Bugs and ideas go into GitHub issues; a pull request says which issue it closes.
- Log through `src/logger.js`, never `console.*`; never log request bodies, query strings or secrets ([logging.md](logging.md)).
- New environment variables go into [configuration.md](configuration.md), `examples/.env.example` and both Compose files.
- User-visible changes get a line in the `[Unreleased]` section of [CHANGELOG.md](../CHANGELOG.md).

## CI/CD

`.github/workflows/ci-cd.yml` runs on every push and pull request to `main` and on release tags (`v*.*.*`):

1. **Lint & Test** on Node 26: `npm ci`, `npm run lint`, `npm test`.
2. **Build & Push** (not for pull requests): multi-arch image (`linux/amd64`, `linux/arm64`) to `ghcr.io/scifire/wealth-deck`. Pushes to `main` publish `:latest` and `:sha-<commit>`; a tag `vX.Y.Z` publishes `:X.Y.Z` and `:X.Y`.
3. **Release** (tags only): creates the GitHub release from the matching CHANGELOG section. See [releases.md](releases.md).
