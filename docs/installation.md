# Installation

Wealth Deck runs as a single Docker container with an SQLite database in a mounted folder. Images for `linux/amd64` and `linux/arm64` (e.g. Raspberry Pi 4/5) are published to the GitHub Container Registry as `ghcr.io/scifire/wealth-deck`.

- [Requirements](#requirements)
- [1. Create the keys](#1-create-the-keys)
- [2a. Plain Docker (LAN, no proxy)](#2a-plain-docker-lan-no-proxy)
- [2b. Docker behind Traefik (HTTPS)](#2b-docker-behind-traefik-https)
- [3. First start: the admin account](#3-first-start-the-admin-account)
- [4. After the installation](#4-after-the-installation)
- [Choosing an image tag](#choosing-an-image-tag)
- [Running without Docker](#running-without-docker)
- [Troubleshooting](#troubleshooting)

## Requirements

- Docker with the Compose plugin (`docker compose`).
- For HTTPS: a reverse proxy such as Traefik with a certificate. The example below uses Traefik.
- Outbound internet access from the container if you want single sign-on with an external provider.

## 1. Create the keys

Two secrets are required. Create them once:

```bash
openssl rand -base64 32   # DATA_ENCRYPTION_KEY
openssl rand -hex 32      # SESSION_SECRET
```

> [!IMPORTANT]
> **`DATA_ENCRYPTION_KEY` is the only key to your data.** Store a copy **outside** the data folder right now, for example in your password manager. Without this exact key no portfolio can be read again, not even from a backup. Never change it. See [security.md](security.md#keys-and-secrets).

`SESSION_SECRET` only signs login cookies; losing or changing it just logs everyone out.

## 2a. Plain Docker (LAN, no proxy)

Use this to try Wealth Deck or to run it in a trusted LAN over plain HTTP.

```bash
git clone https://github.com/Scifire/wealth-deck.git
cd wealth-deck
cp examples/.env.example examples/.env
```

Edit `examples/.env`:

```dotenv
DOMAIN=192.168.1.10          # host name or IP you open in the browser
SESSION_SECRET=<from step 1>
DATA_ENCRYPTION_KEY=<from step 1>
ALLOW_HTTP=true              # plain HTTP without TLS
```

Start it:

```bash
docker compose -f examples/docker-compose.yml --env-file examples/.env up -d
```

Open `http://<host>:3000`. The database is stored in `./data/wealth-deck.db` (the repository's `data/` folder, mounted to `/data` in the container).

You do not need the whole repository: copying `examples/docker-compose.yml` and a filled-in `.env` into one folder is enough. Adjust the volume path `../data` in that case.

> [!WARNING]
> With `ALLOW_HTTP=true`, passwords and session cookies travel unencrypted. Only use it in a network you trust, or put a TLS proxy in front.

## 2b. Docker behind Traefik (HTTPS)

[`examples/docker-compose.traefik.yml`](../examples/docker-compose.traefik.yml) is a complete, standalone example. It publishes no port; Traefik routes `https://${DOMAIN}` to the container.

Prerequisites in Traefik:
- an entrypoint named `websecure` (port 443),
- a certificate resolver (default name `letsencrypt`, change with `TRAEFIK_CERT_RESOLVER`),
- an external Docker network that Traefik is attached to (default name `traefik`, change with `TRAEFIK_NETWORK`).

`examples/.env`:

```dotenv
DOMAIN=wealth.example.com
TRAEFIK_NETWORK=traefik
TRAEFIK_CERT_RESOLVER=letsencrypt
SESSION_SECRET=<from step 1>
DATA_ENCRYPTION_KEY=<from step 1>
TRUST_PROXY=1
ALLOW_HTTP=false
```

Start it:

```bash
docker network create traefik   # only if it does not exist yet
docker compose -f examples/docker-compose.traefik.yml --env-file examples/.env up -d
```

`TRUST_PROXY=1` is important: without it, the login rate limit sees every request as coming from Traefik and would lock out all users together after a few failed logins.

### Restricting access to the LAN

A personal finance app usually does not need to be reachable from the internet. If your Traefik has an IP allow-list middleware, attach it to the router by adding a label, for example:

```yaml
labels:
  - traefik.http.routers.wealth-deck.middlewares=lan-only@file
```

with a middleware defined in Traefik's dynamic configuration:

```yaml
http:
  middlewares:
    lan-only:
      ipAllowList:
        sourceRange:
          - 192.168.0.0/16
          - 10.0.0.0/8
```

Use a local DNS entry (e.g. in your router or Pi-hole) that points `DOMAIN` to the Traefik host. For a certificate without opening port 80/443 to the internet, use a DNS challenge in the certificate resolver.

## 3. First start: the admin account

On the very first start (empty database) Wealth Deck creates an admin account and prints its credentials once to the log:

```bash
docker logs wealth-deck
# ================================================================
#   Wealth Deck: initial admin account created
#   Username: admin
#   Password: <generated>
# ...
```

Log in and change the password under **Data & Profile → Change password**. To choose the credentials yourself, set `ADMIN_USERNAME`, `ADMIN_PASSWORD` (and optionally `ADMIN_EMAIL`) before the first start; the password is then not printed. Remove `ADMIN_PASSWORD` from the `.env` after the first login. These variables are ignored once any user exists.

If you want to log in only with PocketID or another OIDC provider, follow [oidc.md](oidc.md) instead.

## 4. After the installation

1. **Back up `DATA_ENCRYPTION_KEY`** separately from the data (if you have not yet).
2. Check the nightly backup: it runs at 03:15 into `./backups` and keeps 7 days. Better put it on another disk (`BACKUP_HOST_DIR`) or copy it off the machine: [backup.md](backup.md#nightly-backup-built-in).
3. Decide who may use the instance: create accounts in the admin panel, or turn on "Allow self-registration" there. Registration is off by default.
4. Optional: single sign-on ([oidc.md](oidc.md)).
5. Start entering data: [user-guide.md](user-guide.md).

## Choosing an image tag

| Tag | Content |
|---|---|
| `latest` | Latest build from `main`. Gets every change as soon as it is merged. |
| `0.0.1`, `0.0` | A release, see [CHANGELOG.md](../CHANGELOG.md). Recommended for production. |
| `sha-<commit>` | Exact build of one commit. |

Set the tag in the Compose file (`image: ghcr.io/scifire/wealth-deck:0.0.1`). To update, change the tag (or keep `latest`) and run:

```bash
docker compose -f examples/docker-compose.traefik.yml --env-file examples/.env pull
docker compose -f examples/docker-compose.traefik.yml --env-file examples/.env up -d
```

Take a backup before you update. Read the CHANGELOG for breaking changes: while the version is `0.x`, any release may contain them.

To build the image from your checkout instead of pulling it, add `--build` and replace `image:` with `build: ..` in the Compose file.

## Running without Docker

Requires Node.js 26 or newer (the app uses the built-in `node:sqlite`).

```bash
npm ci --omit=dev
export NODE_ENV=production DB_PATH=/var/lib/wealth-deck/wealth-deck.db
export SESSION_SECRET=... DATA_ENCRYPTION_KEY=...
npm start
```

Run it under a process manager (systemd) as an unprivileged user and put a TLS proxy in front. For development see [development.md](development.md).

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Container exits: `SESSION_SECRET ...` | Missing, shorter than 32 characters or still the example value. Generate one with `openssl rand -hex 32`. |
| Container exits: `DATA_ENCRYPTION_KEY does not match the key this database was encrypted with` | The key in the environment is not the one the database was created with. Use the original key. There is no way around this. |
| Container exits: `DATA_ENCRYPTION_KEY (or DATA_ENCRYPTION_KEY_FILE) is not set` | Set one of them. |
| Container exits: `... must be 32 random bytes in base64 or hex` | The key is malformed. Generate it with `openssl rand -base64 32` (on a new installation only). |
| Login works, but you are logged out right away (plain HTTP) | The session cookie is `Secure` and the browser drops it over HTTP. Set `ALLOW_HTTP=true` or use HTTPS. |
| "Too many failed attempts" for everyone at once | The app is behind a proxy without `TRUST_PROXY=1`, so all users share the proxy's address. |
| 404 or Traefik default certificate | Container not on the Traefik network, wrong `TRAEFIK_NETWORK`, or `DOMAIN` does not match the host you open. |
| Anything else | Read the log: `docker logs wealth-deck`. For more detail set `LOG_LEVEL=debug`, see [logging.md](logging.md). |
| Health check | `curl https://<domain>/api/health` returns `{"status":"ok","version":"…"}`. |
