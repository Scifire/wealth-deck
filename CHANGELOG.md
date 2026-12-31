# Changelog

All notable changes to Wealth Deck are listed here. Versions follow [Semantic Versioning](https://semver.org/); while the version is `0.x`, any release may contain breaking changes.

## [Unreleased]

## [0.0.3] - 2026-12-31

### Fixed
- Net Worth (charts, tables and asset classes) takes the value of a broker-linked account from its holdings, also for earlier years, so it matches the Holdings tab (#9).

### Changed
- Dependencies updated, among them helmet 9 and openid-client 6.9.1.

## [0.0.2] - 2026-12-13

### Fixed
- Values and shares in the donut legends stay aligned when asset class or holding names wrap onto several lines.
- The totals row of the asset class table lines up with its header columns again.

## [0.0.1] - 2026-12-02

First public release. Wealth Deck is a self-hosted, multi-user tracker for bank accounts, savings and share portfolios, with monthly values, taxes, distributions and performance.

### Accounts and net worth
- Bank, savings, fixed-deposit and pension accounts with one balance per month, entered directly in the Net Worth table. In the running year a new value is saved for the current month; past years edit their latest month.
- Net worth over the years as chart and table (newest year on the left, totals row), with series that can be hidden by clicking the legend and year separators in the annual growth chart.
- Overview by asset class: net worth split by asset class as a chart over the years, a donut for the latest period and a table with share and change. Asset classes are a list you manage yourself (defaults: Cash, ETF, Stocks, Private pension, P2P loans, Bonds, Crowd invest); accounts linked to a broker are split by their holdings. Every asset class gets its own chart colour.

### Holdings and monthly data
- Holdings per broker with "WKN / Ticker", validated ISIN (check digit), tax type, asset class and savings plan; brokers and tax exemption orders (Freistellungsaufträge) per broker.
- *Record month* enters the values and contributions of all holdings; only ticked rows are saved, so a sale can be recorded mid-month and the rest filled in later. Holdings with a savings plan are marked. Accounts linked to a broker are updated with the total of its holdings.
- A sale (value 0, proceeds as negative contribution) closes the position: invested capital becomes 0, *Monthly Data* shows the realised gain and its return, and the sold holding can be archived.
- Import broker CSV exports from ING (Ordermanager) and UmweltBank (Depotumsätze) in the browser, including transactions, ISINs and share counts; imported transactions open from the *Transactions* link of a holding.
- Sortable tables (accounts by name, status and asset class; holdings by every column), remembered in the browser.

### Distributions, taxes and performance
- *Distributions*: book dividends, fund distributions and interest on holdings or accounts (gross, withheld tax, note), imported CSV dividends included; totals per year and month and total return per holding including distributions.
- *Taxes*: estimated capital income tax per year with partial exemption by tax type, loss pots and carry-forward, saver's allowance per exemption order, and the Vorabpauschale per fund with built-in Basiszins 2018–2026 (editable).
- *Performance*: time-weighted return (TTWROR) and internal rate of return per year, in total and per holding.

### ETF analysis
- Shows what the ETFs and funds hold by country (with an EU total), sector and company, plus shares held directly, and how much the funds overlap (matrix and overview of shared versus unique parts).
- Holdings lists are imported from the issuer's CSV or Excel (.xlsx) file or pasted from Excel; columns are detected automatically, cash and derivatives are left out, missing countries and sectors are filled from other funds or the ISIN prefix, and swap-based ETFs are flagged.

### Layout and interface
- Tiles on every tab (except Admin) can be moved, resized and hidden in an edit mode on wide screens; the layout is saved per tab.
- UI in English (default) and German; phone layout with a sideways-scrolling tab bar.

### Login, security and data
- Password login with optional two-factor authentication (TOTP, recovery codes), and PocketID / OpenID Connect login with the option to turn off password login. An admin account is created on first start; registration is off by default.
- Portfolios are encrypted at rest on the server with a key per user, protected by a master key from `DATA_ENCRYPTION_KEY` / `DATA_ENCRYPTION_KEY_FILE`.
- Hardened sessions and login: strong `SESSION_SECRET` required in production, login rate limits, "log out everywhere", Secure session cookie unless `ALLOW_HTTP=true`.
- JSON export and import; delete all your data or your whole account from *Data & Profile*.
- Nightly backup of the database to `BACKUP_DIR` with retention, configurable time and a manual run command; backups stay encrypted and never contain the master key.
- Server logging to the container log with audit entries for logins and admin actions; secrets and request bodies are never logged.

### Platform
- Node.js 26 LTS; Docker image for `linux/amd64` and `linux/arm64` on GHCR. Release tags (`v*`) publish versioned images, e.g. `ghcr.io/scifire/wealth-deck:0.0.1` and `:0.0`.
- `GET /api/health` reports the running version.
- Documentation: installation (with Traefik), configuration reference, user guide, backup and restore, security, OIDC, logging, releases and development.
- Licensed under the GNU Affero General Public License v3.0 or later.

[Unreleased]: https://github.com/Scifire/wealth-deck/compare/v0.0.3...HEAD
[0.0.3]: https://github.com/Scifire/wealth-deck/compare/v0.0.2...v0.0.3
[0.0.2]: https://github.com/Scifire/wealth-deck/compare/v0.0.1...v0.0.2
[0.0.1]: https://github.com/Scifire/wealth-deck/releases/tag/v0.0.1
