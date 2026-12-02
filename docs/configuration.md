# Configuration reference

Wealth Deck is configured only through environment variables. In Docker you set them in an `.env` file next to the Compose file and pass them through the `environment:` section (see [`examples/`](../examples/)). Outside Docker, export them in the shell before `npm start`.

Values are read once at startup. After changing one, recreate the container (`docker compose up -d --force-recreate`).

Booleans are `true` or `false` (anything other than `true` counts as `false`). Empty values count as unset.

## Required in production

The Docker image sets `NODE_ENV=production`. In that mode the app refuses to start without these two values.

| Variable | Description |
|---|---|
| `DATA_ENCRYPTION_KEY` | **Master key for all portfolio data.** 32 random bytes, base64 or hex. Generate with `openssl rand -base64 32`. Every user's portfolio is encrypted with a data key that is wrapped with this master key. **Back it up separately from the database and never change it:** without the exact key, no portfolio can be read again, not even from a backup. The app refuses to start with a different key than the database was created with. See [security.md](security.md#keys-and-secrets). |
| `DATA_ENCRYPTION_KEY_FILE` | Alternative to `DATA_ENCRYPTION_KEY`: path to a file that holds the key, for example a Docker secret under `/run/secrets/`. |
| `SESSION_SECRET` | Signs the login cookies. At least 32 characters; generate with `openssl rand -hex 32`. The app refuses to start when it is missing, too short or one of the example values. Changing it only logs everyone out. Use a different value than `DATA_ENCRYPTION_KEY`. |

Outside production (`NODE_ENV` not `production`, e.g. `npm start` on your machine):
- without `SESSION_SECRET` a random secret is used per start, so you have to log in again after each restart;
- without `DATA_ENCRYPTION_KEY` a key file `.data-encryption-key` is created next to the database. That is fine for development, but not for real data, because the key then sits next to the data it protects.

## Server and network

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP port the server listens on (inside the container). |
| `DB_PATH` | `./data/wealth-deck.db` (Docker: `/data/wealth-deck.db`) | Path of the SQLite database file. Its folder is created if needed. In Docker, mount a volume on `/data`. |
| `DOMAIN` | `localhost` | Public host name, e.g. `wealth.example.com`. Used to build the OIDC callback URL and by the Traefik example for the router rule. |
| `TRUST_PROXY` | unset | Set to `1` when the app runs behind exactly one reverse proxy (Traefik, nginx, Caddy). Then the login rate limit uses the real client address from `X-Forwarded-For` instead of the proxy's address. Leave it unset when clients reach the app directly, otherwise they could fake their address. Also accepts `true`, a hop count or a list of trusted addresses ([Express "trust proxy"](https://expressjs.com/en/guide/behind-proxies.html)). |
| `ALLOW_HTTP` | `false` | Set `true` only for plain-HTTP access without a TLS proxy (e.g. `http://192.168.1.10:3000` in a LAN). It turns off HSTS and the `upgrade-insecure-requests` policy and makes the session cookie non-`Secure` by default. Leave it `false` behind an HTTPS proxy. |
| `COOKIE_SECURE` | `true` unless `ALLOW_HTTP=true` | Whether the session cookie carries the `Secure` flag (sent over HTTPS only). Normally you do not set it. Setting it to `false` without `ALLOW_HTTP=true` logs a warning. |
| `NODE_ENV` | `production` in Docker | `production` enforces `SESSION_SECRET` and `DATA_ENCRYPTION_KEY`. Do not change it in the image. |

## Accounts and login

| Variable | Default | Description |
|---|---|---|
| `ADMIN_USERNAME` | `admin` | Username of the admin account created on the very first start (empty database). |
| `ADMIN_PASSWORD` | generated | Password of that admin account. If unset, a random password is generated and printed once to the log (`docker logs wealth-deck`). Remove it from the environment after the first login. |
| `ADMIN_EMAIL` | none | Optional email of that admin account. Useful if the admin should later sign in with PocketID by email. |
| `ALLOW_REGISTRATION` | `false` | Initial value of "Allow self-registration". Only applied when the database is created; afterwards the admin switches it in the admin panel. |
| `LOCAL_LOGIN` | `true` | `false` turns off password login, registration and password change, so only single sign-on is possible. Requires OIDC to be configured; the app refuses to start otherwise. |

`ADMIN_*` are ignored once any user exists. With `LOCAL_LOGIN=false` on a fresh install no password admin is created; the first OIDC login becomes admin instead.

## Single sign-on (OpenID Connect)

OIDC is on when `OIDC_ISSUER_URL` is set. Step-by-step setup for PocketID: [oidc.md](oidc.md).

| Variable | Default | Description |
|---|---|---|
| `OIDC_ISSUER_URL` | none | URL of the provider, e.g. `https://id.example.com`. Endpoints are read from `/.well-known/openid-configuration`. |
| `OIDC_CLIENT_ID` | none | Client ID from the provider. Required when OIDC is on. |
| `OIDC_CLIENT_SECRET` | none | Client secret. Leave empty for a public client (PKCE only). |
| `OIDC_REDIRECT_URI` | `https://${DOMAIN}/api/auth/oidc/callback` | Must match the callback URL registered at the provider exactly. Either this or `DOMAIN` is required when OIDC is on. |
| `OIDC_SCOPES` | `openid profile email` | Add `groups` when you use `OIDC_ADMIN_GROUP`. |
| `OIDC_PROVIDER_NAME` | `PocketID` | Name on the login button ("Sign in with …"). |
| `OIDC_AUTO_REGISTER` | `true` | Create an account on the first login of an unknown person. With `false`, only accounts an admin created can log in. |
| `OIDC_ADMIN_GROUP` | none | Members of this provider group become admins, everyone else becomes a user. Checked on every login. The last admin is never demoted. |
| `OIDC_LINK_BY_EMAIL` | `passwordless` | Which existing accounts a first OIDC login may be linked to by verified email: `passwordless` (only accounts without a password), `all` or `off`. See [oidc.md](oidc.md#how-logins-are-matched-to-accounts). |

## Logging

The log goes to stdout/stderr only (`docker logs wealth-deck`). Details: [logging.md](logging.md).

| Variable | Default | Description |
|---|---|---|
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` or `silent`. `debug` adds the health-check requests. An invalid value falls back to `info` with a warning. |
| `LOG_FORMAT` | `text` | `text` (one readable line per entry) or `json` (one JSON object per line, for log collectors). An invalid value falls back to `text` with a warning. |

## Backup

Nightly backup of the database. Details: [backup.md](backup.md).

| Variable | Default | Description |
|---|---|---|
| `BACKUP_ENABLED` | `true` | `false` switches the nightly backup off. |
| `BACKUP_DIR` | `backups` next to the database (`/data/backups`); the Compose examples set `/backups` | Folder the backups are written to. Created if needed. Put it on another disk or volume if you can (see [backup.md](backup.md#where-to-keep-backups)). The app only ever deletes its own files there (`wealth-deck-YYYY-MM-DD_HHMMSS.db`). |
| `BACKUP_TIME` | `03:15` | Time of the daily backup, `HH:MM`, 24-hour clock, in the time zone of `TZ`. An invalid value falls back to `03:15` with a warning. |
| `BACKUP_RETENTION_DAYS` | `7` | How many days of backups are kept, today included. Older ones are deleted after each backup. `0` keeps all backups. The newest backup is never deleted. |
| `TZ` | `UTC` (Compose examples: `Europe/Berlin`) | Time zone of the server, used for `BACKUP_TIME` and the backup file names, e.g. `Europe/Berlin`. The log itself always uses UTC. |

## Traefik example only

These are used by [`examples/docker-compose.traefik.yml`](../examples/docker-compose.traefik.yml), not by the app.

| Variable | Default | Description |
|---|---|---|
| `TRAEFIK_NETWORK` | `traefik` | Name of the external Docker network Traefik is attached to. |
| `TRAEFIK_CERT_RESOLVER` | `letsencrypt` | Name of the Traefik certificate resolver for the router. |

## Example `.env`

A complete template is in [`examples/.env.example`](../examples/.env.example). A minimal production file behind Traefik:

```dotenv
DOMAIN=wealth.example.com
SESSION_SECRET=<openssl rand -hex 32>
DATA_ENCRYPTION_KEY=<openssl rand -base64 32>
TRUST_PROXY=1
```

Never commit a filled-in `.env` file.
