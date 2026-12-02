# Changelog

All notable changes to Wealth Deck are listed here. Versions follow [Semantic Versioning](https://semver.org/); while the version is `0.x`, any release may contain breaking changes.

## [Unreleased]

### Added
- Three new tabs. *Distributions*: book dividends, fund distributions and interest on holdings or accounts (gross, withheld tax, note), imported CSV dividends included; totals per year and month, average per month and total return per holding including distributions. *Taxes*: estimated capital income tax per year with partial exemption by the new holding field *Tax type*, loss pots and carry-forward, saver's allowance per exemption order, and the Vorabpauschale per fund with built-in Basiszins 2018–2026 (editable). *Performance*: time-weighted return (TTWROR) and internal rate of return per year, in total and per holding, computed from the monthly values. Bookings, tax types and Basiszins overrides are part of the encrypted portfolio and of the JSON export.
- Optional two-factor login (TOTP) for password accounts: set up in *Data & Profile* with a QR code or key, 10 one-time recovery codes, turn off with password and code, second login step with rate limit and replay protection, secret encrypted with the master key, audit log entries, and an admin action to reset it for a user who lost their phone. Single sign-on logins are not affected.
- Overview by asset class on the Net Worth tab: the net worth split by asset class as a chart over the years, a donut for the latest period and a table per year with share and change. The asset classes are a list you manage yourself (defaults: Cash, ETF, Stocks, Private pension, P2P loans, Bonds, Crowd invest); each account gets one in the account form, nothing is assigned automatically. Accounts linked to a broker are split by their holdings, which can have their own class or count with the depot's.
- *ETF analysis*: a new tab shows what the ETFs and funds hold, by country, sector and company (plus shares held directly), and a matrix of how much the funds overlap. Each fund's holdings list is imported from the issuer's CSV or Excel (.xlsx) file or pasted from Excel; a country or sector split from a factsheet can be pasted too. Files are read in the browser, columns are detected automatically and can be changed, cash and derivatives are left out. The data is part of the encrypted portfolio and of the JSON export. Funds are valued with their current value from the monthly data.
- ETF analysis: overview of the overlap across all funds: share of the money in companies held by several funds (split by number of funds), and per fund the shared versus unique part, shared companies and the fund it overlaps most with; company list filter "only companies in several funds".
- ETF analysis: companies get their country and sector from other funds when a holdings file lacks these columns (e.g. UBS), a missing country comes from the ISIN prefix (marked "(ISIN)"), GICS industry groups such as "Investitionsgüter" count towards their sector, and hints name the funds without country or sector data.
- ETF analysis: the import warns when a file belongs to a swap-based ETF, whose holdings list shows the substitute basket instead of the index.
- ETF analysis: a total row for the EU in the country breakdown.
- *Record month* can save single holdings: only ticked rows are saved, unticked holdings keep what is stored, so a sale can be recorded mid-month (value 0, proceeds as negative contribution, optionally archived as sold) and the rest of the month filled in later. The dialog reopens a partly entered month, the monthly total counts holdings without a value yet with their latest earlier value, and a sale month shows its price change.
- Tiles on every tab (except Admin) can be moved, resized and hidden in an edit mode on wide screens; the layout is saved per tab with the portfolio.
- Tables can be sorted: accounts by name, status and asset class, holdings by every column. The chosen sort is remembered in the browser.
- *Record month* marks holdings with a savings plan and highlights a contribution equal to the plan.
- Nightly backup built into the server: a consistent copy of the database (SQLite online backup API, checked with `quick_check`) is written every night to `BACKUP_DIR` (default `/data/backups`), backups older than `BACKUP_RETENTION_DAYS` (default 7) are deleted. Time with `BACKUP_TIME` (default `03:15`, zone from `TZ`), switch off with `BACKUP_ENABLED=false`. A missed night is caught up after start. Manual run: `docker exec -u node wealth-deck node src/backup/cli.js`. Backups stay encrypted; `DATA_ENCRYPTION_KEY` is never part of them. See `docs/backup.md`.
- Server logging to the container log (`docker logs`): one line per API request, audit entries for logins, lockouts, password changes, account and data deletion and admin actions, and a central error handler that logs unexpected errors with their stack and answers with a generic `INTERNAL_ERROR`. Configure with `LOG_LEVEL` and `LOG_FORMAT`. Secrets, request bodies and query strings are never logged. See `docs/logging.md`.

### Changed
- Account balances are entered in the Net Worth table only (no separate *Account balances* dialog). In the running year a new value is saved for the current month, so earlier months keep their balance; past years still edit their latest month.
- *Record month* always updates accounts linked to a broker with the total of its holdings; the checkbox for it is gone.
- No more vault passphrase: portfolios are encrypted at rest on the server with a key per user, protected by a master key from `DATA_ENCRYPTION_KEY` / `DATA_ENCRYPTION_KEY_FILE`. Data is available right after login. `DATA_ENCRYPTION_KEY` is required and must be backed up separately. Data from 0.0.1 is not taken over: there was no installation with real data, so start with a fresh data folder. See `docs/security.md`.
- Net worth tables show the newest year on the left; the asset class table shows share and change first.
- Every asset class gets its own chart colour (16 colours, more are generated), instead of repeating after eight.
- On phones the tab bar scrolls sideways and keeps the active tab in view.

### Fixed
- A sale (value 0, proceeds as negative contribution) closes the position: invested capital is 0 instead of negative, *Monthly Data* shows the realised gain and its return, and the next year starts with no invested capital.
- *Log out everywhere* works again, and deleting all data asks for confirmation again.
- On phones the net worth chart uses the full width and the totals row of the net worth table is readable.

### Removed
- The *Shares* column of the holdings table. Imported transactions open from the new *Transactions* link in the action column; stored share counts and the CSV import are unchanged.
- Watchlist and share price lookups: no Watchlist tab, no hand-entered prices, no "Use current prices" in *Record month*, no `/api/quotes`. The environment variables `QUOTE_PROVIDERS`, `EODHD_API_KEY` and `ALPHAVANTAGE_API_KEY` are no longer used, and the server makes no outbound requests for prices. ISINs and share counts from the CSV import stay. JSON exports with `watchlist` / `manualPrices` still import; these fields are ignored.

### Documentation
- Licensed under the GNU Affero General Public License v3.0 or later (`LICENSE`): free to use, change and self-host; whoever distributes Wealth Deck or runs a modified version as a network service must publish its source code.
- Documentation rewritten and extended: new README with screenshots, installation, configuration reference, user guide, backup and restore, releases and development guides; `docs/traefik.md` merged into `docs/installation.md`.
- Interest on savings and fixed-deposit accounts and the bank matching of tax exemption orders are described in the user guide.
- README notes that the project was generated completely with AI. Developer guide brought up to date (project structure, tests, API); screenshots of the ETF analysis, Distributions, Taxes and Performance tabs.

## [0.0.1] - 2026-11-25

First release. Wealth Deck is a self-hosted, multi-user tracker for bank accounts, savings and share portfolios, replacing the "Kapital Entwicklung p.a." spreadsheet.

### Accounts and balances
- Bank accounts store one balance per month; the current year uses the latest month entered.
- Edit account values after they were entered.
- Monthly entry saves account balances only when you opt in.
- Riester is a normal "unavailable" account without a special toggle.

### Holdings, brokers and taxes
- Add and delete tax exemptions (Freistellungsaufträge) per broker; manage brokers in a dropdown; reworked holding form.
- Holding form has one "WKN / Ticker" field and a validated ISIN field (check digit); ISINs typed into the WKN field are moved automatically.
- Import broker CSV exports from ING (Ordermanager) and UmweltBank (Depotumsätze) in the browser, including transactions, ISINs and share counts.
- Watchlist with daily closing prices from a free provider chain (Yahoo, EODHD, Alpha Vantage) with hand-entered prices as fallback; holdings shown at market value (shares from transactions × close) and "Use current prices" when recording a month. See `docs/prices.md`.

### Charts
- Hide and show chart series by clicking the legend.
- Year separators in the annual growth chart.
- Calculation review: ten fixes to totals, growth and contribution figures.

### Accounts, login and privacy
- PocketID / OpenID Connect login, with the option to turn off password login. See `docs/oidc.md`.
- An admin account is created on first start; its credentials are printed once to the container log. Registration is off by default.
- Portfolios are encrypted end-to-end in the browser; the server only stores ciphertext. See `docs/security.md`.
- Hardened sessions and login: strong `SESSION_SECRET` required in production; OIDC links to password accounts by email only with `OIDC_LINK_BY_EMAIL=all`; async scrypt with per-IP and per-account login limits (`TRUST_PROXY` behind Traefik); password change and "log out on all devices" end other sessions; Secure session cookie unless `ALLOW_HTTP=true`.
  - **Upgrade note:** sessions from before this release are no longer accepted, so everyone has to log in again.
- Delete all your data, or delete your whole account, from Data & Profile.
- Neutral display name placeholder.

### Platform
- All code is in English; the UI is available in English (default) and German.
- Node.js 26 LTS and updated dependencies.
- Docker image for `linux/amd64` and `linux/arm64` on GHCR; insecure HTTP is opt-in; Traefik example in `docs/traefik.md`.
- `GET /api/health` reports the running version.
- Release tags (`v*`) publish versioned images, e.g. `ghcr.io/scifire/wealth-deck:0.0.1` and `:0.0`.

### Known issues
- References to old pull request branches still exist on GitHub.
- Remaining low-severity items from the security audit.

[0.0.1]: https://github.com/Scifire/wealth-deck/releases/tag/v0.0.1
