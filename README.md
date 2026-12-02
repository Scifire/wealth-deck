# Wealth Deck

**A self-hosted, multi-user tracker for your net worth: bank accounts, savings and share portfolios, month by month.**

Wealth Deck replaces the classic "net worth spreadsheet". At the start of each month you record the value of your holdings, and you keep your account balances up to date in the net worth table. Wealth Deck turns that into net worth over the years, returns per holding, allocation charts and a full history. Every user has a private, encrypted portfolio. It runs as one small Docker container with SQLite, also on a Raspberry Pi.

![Net worth overview with the sample portfolio](docs/images/net-worth.png)

<table>
  <tr>
    <td><img src="docs/images/holdings.png" alt="Holdings: value, returns, history and weighting"></td>
    <td><img src="docs/images/record-month.png" alt="Recording the monthly values"></td>
  </tr>
  <tr>
    <td><img src="docs/images/etf-analysis.png" alt="ETF analysis: countries, sectors and companies across all funds"></td>
    <td><img src="docs/images/performance.png" alt="Performance: time-weighted return and IRR per year"></td>
  </tr>
</table>

*Screenshots show the fictional sample portfolio that comes with the app, with fictional ETF holdings data.*

## Features

- **Net worth over the years**: accounts and assets with monthly balances, split into *available* (liquid) and *unavailable* (locked), with growth per year, allocation and a full yearly matrix.
- **Holdings**: ETFs, stocks and funds with monthly values and contributions; invested capital, total return, return comparison, history and weighting. Archive sold holdings and keep their history.
- **Monthly routine in one dialog**: "+ Record month" pre-fills last month's values and savings plans, shows the price change live and can save single holdings. Brokerage accounts follow the holdings of their broker automatically.
- **Broker CSV import**: executed orders from **ING** (Ordermanager) and **UmweltBank** (Depotumsätze), parsed in the browser. Gives each holding its transactions and share count; re-importing is safe.
- **ETF analysis**: what your ETFs and funds hold by country, sector and company, and how much they overlap. Holdings lists are imported from the issuer's CSV or Excel file (or pasted), read in the browser.
- **Distributions**: book dividends, fund distributions and interest; yearly and monthly overview and total return including distributions.
- **Taxes**: estimated German capital income tax per year with partial exemption, loss offsetting, saver's allowance per exemption order and the Vorabpauschale of each fund.
- **Performance**: time-weighted return (TTWROR) and internal rate of return per year, in total and per holding, comparable across years regardless of deposits.
- **Tax exemption orders** (*Freistellungsaufträge*): distribute the allowance across banks.
- **Multi-user**: strictly separated portfolios, admin panel, registration off by default.
- **Encrypted at rest**: each portfolio is encrypted with its own key, protected by a master key that is not in the database. A stolen database or backup is unreadable.
- **Nightly backup**: a consistent copy of the database every night, kept for a configurable number of days.
- **Single sign-on** with PocketID or any OpenID Connect provider; password login can be switched off.
- **Your data stays yours**: JSON export/import, delete all data or the whole account at any time.
- **English and German** UI, dark and light theme, works on phones.

## Quick start

```bash
git clone https://github.com/Scifire/wealth-deck.git && cd wealth-deck
cp examples/.env.example examples/.env
```

Fill in `examples/.env`:

```dotenv
SESSION_SECRET=<output of: openssl rand -hex 32>
DATA_ENCRYPTION_KEY=<output of: openssl rand -base64 32>
ALLOW_HTTP=true      # only for a quick test over plain HTTP
```

```bash
docker compose -f examples/docker-compose.yml --env-file examples/.env up -d
docker logs wealth-deck     # shows the generated admin password once
```

Open `http://localhost:3000`, log in as `admin` and click **Load sample data** to look around.

> [!IMPORTANT]
> **Back up `DATA_ENCRYPTION_KEY` separately from the `data` folder and never change it.** It is the only key to all portfolios: without it, the data cannot be read, not even from a backup. Details in [docs/security.md](docs/security.md#keys-and-secrets).

For a real installation with HTTPS behind Traefik, follow [docs/installation.md](docs/installation.md).

## Documentation

| Document | Content |
|---|---|
| [Installation](docs/installation.md) | Docker, Traefik with HTTPS, first start, updates, troubleshooting |
| [Configuration](docs/configuration.md) | All environment variables |
| [User guide](docs/user-guide.md) | Accounts, holdings, brokers, monthly entry, CSV import, ETF analysis, distributions, taxes, performance, export, deleting data, admin panel |
| [Single sign-on](docs/oidc.md) | PocketID / OpenID Connect setup, switching off password login |
| [Security](docs/security.md) | Encryption at rest, who can read what, login and sessions, keys |
| [Logging](docs/logging.md) | Container log, log levels and formats, audit entries, what is never logged |
| [Backup and restore](docs/backup.md) | What to back up, nightly backup and retention, restore, testing backups |
| [Releases](docs/releases.md) | Versions, image tags, making a release |
| [Development](docs/development.md) | Local setup, architecture, API, tests, translations, CI |
| [Changelog](CHANGELOG.md) | Changes per version |

## Tech stack

Node.js 26 with Express 5 and the built-in `node:sqlite`, a plain JavaScript frontend without build step or frameworks, Vitest and Supertest, Docker images for `amd64` and `arm64` on GHCR.

## Made with AI

Wealth Deck was generated completely with AI: all code, tests and documentation in this repository were written by an AI coding assistant ([Claude Code](https://claude.com/claude-code)). The maintainer set the requirements, made the decisions and tested the app. Keep this in mind when you evaluate it, especially for the handling of financial data.

## Contributing

Bugs and ideas are welcome as GitHub issues. See [docs/development.md](docs/development.md) for setup and conventions.

## License

Copyright (c) 2026 Scifire. Wealth Deck is free software under the [GNU Affero General Public License v3.0 or later](LICENSE) (AGPL-3.0-or-later).

- You may use, study, change and self-host it, privately or commercially.
- If you distribute it, or let others use a **modified** version over a network (for example as a hosted service), you must offer them the complete source code of that version under the same license.
- It comes without any warranty.
