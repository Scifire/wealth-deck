# Logging

Wealth Deck writes its log to stdout and stderr only. Read it with:

```sh
docker logs -f wealth-deck
docker logs --since 1h wealth-deck 2>&1 | grep audit
```

There are no log files and no log table in the database. Docker keeps and rotates the
log. The example Compose files limit it to 5 × 10 MB (`logging:` section). Without such a
limit, Docker's default `json-file` driver never rotates.

## Settings

| Variable | Default | Values |
|---|---|---|
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`, `silent` |
| `LOG_FORMAT` | `text` | `text`, `json` |

An invalid value falls back to the default, and a warning is logged at start.

## What is logged

`text` format, one entry per line:

```
2026-11-25T13:00:00.000Z INFO  Wealth Deck server running on http://0.0.0.0:3000 logLevel=info logFormat=text
2026-11-25T13:00:05.120Z WARN  audit login.failed userId=1 ip=192.168.178.20
2026-11-25T13:00:09.481Z INFO  audit login.success userId=1 ip=192.168.178.20
2026-11-25T13:00:09.483Z INFO  POST /api/auth/login 200 ms=212 userId=1
```

With `LOG_FORMAT=json`, every line is one JSON object with `time`, `level`, `msg` and the fields.

| Level | Entries |
|---|---|
| `debug` | `GET /api/health` (Docker/Traefik health checks) |
| `info` | Start and shutdown, login methods in use, one line per API request (method, path, status, duration, user id), successful logins (`mfa=totp` or `mfa=recovery` after a second factor), logins waiting for the code (`login.mfa_required`), logouts, password changes, two-factor login set up/turned on/off and new recovery codes (`mfa.*`), account and data deletion, admin actions |
| `warn` | Failed logins, failed or blocked two-factor codes (`login.mfa_failed`, `login.mfa_blocked`, `mfa.code_failed`), a used recovery code with the number left (`mfa.recovery_code_used`), an admin resetting two-factor login (`admin.mfa_reset`), blocked logins (rate limit), failed password confirmations, OIDC logins that were refused, configuration problems |
| `error` | Unexpected server errors with stack trace (the client only gets `INTERNAL_ERROR`), OIDC provider unreachable, API requests that ended with status 5xx |

Audit entries start with `audit` and carry the acting `userId` and the client address
`ip`. The address is only the real client when `TRUST_PROXY` is set correctly behind a
reverse proxy (see [configuration.md](configuration.md#server-and-network)).

## What is never logged

- Request bodies: portfolio data, balances, holdings, passwords
- Query strings: the OIDC callback carries the authorization code and state there
- TOTP secrets, two-factor codes and recovery codes
- Cookies, session tokens, OIDC tokens, `SESSION_SECRET`, `DATA_ENCRYPTION_KEY`
- The name typed into a failed login when no account has it. A password typed into the
  wrong field would otherwise end up in the log.

As a safety net, the logger replaces any field whose name looks like a secret (password,
secret, token, key, cookie, code, state, …) with `[redacted]`.

The one deliberate exception is the generated password of the first admin account. It is
printed once on the first start, whatever `LOG_LEVEL` says, so that you can sign in.

Code: `src/logger.js`, `src/middleware/request-log.js`, `src/middleware/error-handler.js`.
