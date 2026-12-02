# Security: portfolio data encrypted at rest

Wealth Deck stores each user's portfolio encrypted in the database. Users see
their data right after login, with no extra password. The database file and its
backups cannot be read on their own.

> [!IMPORTANT]
> Without the exact `DATA_ENCRYPTION_KEY` the database was created with, **no portfolio can
> ever be read again**. Back the key up separately from the data and never change it. See
> [Keys and secrets](#keys-and-secrets).

## How it works

- Each user's portfolio (accounts, balances, holdings, monthly entries, transactions,
  brokers, tax exemption orders) is one JSON document. It is
  gzip-compressed and encrypted with **AES-256-GCM** using a random 256-bit
  **data key** that belongs to that user.
- The data keys are stored only in wrapped (encrypted) form. They are wrapped with the
  **master key**.
- The master key is **not stored in the database**. It comes from the environment:
  - `DATA_ENCRYPTION_KEY`: 32 random bytes, base64 or hex. Generate it with
    `openssl rand -base64 32`.
  - or `DATA_ENCRYPTION_KEY_FILE`: a file that holds the key, for example a Docker
    secret under `/run/secrets/`.
- The user id is part of the authenticated data of every encrypted value. Copying one
  user's row onto another user makes decryption fail.
- A fingerprint (HMAC) of the master key is kept in the `settings` table. If the app is
  started with a different key, it stops with a clear error instead of locking
  everyone out.
- The portfolio logic runs in the browser (`public/shared/portfolio-store.js`). The
  browser loads and saves the whole document through `GET/PUT /api/portfolio`, and the
  server encrypts and decrypts it. Saves use the revision they were based on. If
  another tab or device saved in between, the save is rejected (HTTP 409) and the
  latest version is loaded.
- `PRAGMA secure_delete` is on, so overwritten or deleted rows do not stay readable in
  free pages of the database file.

Code: `src/crypto/data-encryption.js`, `src/routes/portfolio.js`.

## What the server stores

| Table | Content |
| --- | --- |
| `portfolios` | User id, data key wrapped with the master key, encrypted portfolio, revision, last change time |
| `user_mfa` | Two-factor login: TOTP secret encrypted with the master key (AES-256-GCM, bound to the user id), when it was turned on, last used time step |
| `user_recovery_codes` | SHA-256 hashes of the one-time recovery codes and when each was used |
| `settings` | Among others, the master-key fingerprint (`data_encryption_key_check`) |

## Who can read the data

| Has access to | Can read portfolios? |
| --- | --- |
| The database file or a backup of it | **No.** The master key is not in it. |
| The admin panel of the app | **No.** No endpoint returns other users' portfolios. |
| The running server **and** its environment or secret (the master key) | **Yes.** The server has to decrypt the data to serve it after login, so whoever controls the server and its key can decrypt too. |

This is a deliberate trade-off. Version 0.0.1 encrypted end-to-end with a separate
vault passphrase, which kept even the server operator out, but it needed a second
password after every login. Without an extra secret on the user's side, a server
that can open the data after login can also open it for its operator.

### What an admin can and cannot do

An admin **in the app** (the Admin tab) can:
- see the list of users: username, display name, email, role, login method, creation date;
- create users, delete users (which deletes their portfolio), and turn self-registration on or off;
- switch off another user's two-factor login (for a lost phone). They cannot see or set the TOTP secret.

An admin in the app **cannot**:
- open, read, export or change another user's portfolio. There is no endpoint for it;
- see passwords (only scrypt hashes are stored) or log in as another user.

The **server operator** (whoever controls the host, the container and its environment) is a different role: with shell access and the master key they can decrypt every portfolio, as described above. On a self-hosted instance that is usually the same person as the admin, so users have to trust the operator.

Further limits:
- The server sees metadata: usernames, email addresses, the size of each portfolio and
  when it changes.
- The JSON export is unencrypted. Keep it somewhere safe.

## Login and sessions

- Passwords are hashed with scrypt (salted). Minimum length is 8 characters.
- A login creates an `httpOnly`, `SameSite`, HMAC-signed session cookie (signed with `SESSION_SECRET`), valid for 7 days. It is `Secure` (HTTPS only) unless `ALLOW_HTTP=true`.
- Changing the password or *Log out on all devices* ends every other session of that user.
- Failed logins are limited per client address (20 per 15 minutes) and per account (10 per 15 minutes). Behind a reverse proxy set `TRUST_PROXY=1`, otherwise all clients share the proxy's address.
- Optional two-factor login (TOTP, RFC 6238) for password accounts:
  - After a correct password, the server sets only a short-lived pending-login cookie (5 minutes, signed with a key derived from `SESSION_SECRET` so it can never pass as a session). The session starts after a valid code.
  - Codes are accepted for the current 30-second step and one step either side; each step is accepted once per user (no replay). Recovery codes (10, about 50 bits each) are stored as hashes and work once.
  - Failed codes count per client address (20 per 15 minutes) and per account (10 per 15 minutes), separately from failed passwords.
  - Turning it on, turning it off and new recovery codes need the current password; turning off and new codes also need a code. Turning it on or off ends the other sessions.
  - The TOTP secret is encrypted with the master key, so a database backup alone does not reveal it.
  - Single sign-on logins skip it; the identity provider handles the second factor there.
- Self-registration is off by default and never creates admins.
- Single sign-on (OIDC) uses PKCE and `state`; existing password accounts are not taken over by email unless `OIDC_LINK_BY_EMAIL=all`. See [oidc.md](oidc.md).
- HTTP security headers (Content Security Policy without inline scripts, HSTS unless `ALLOW_HTTP=true`, and others) are set with Helmet.

## Keys and secrets

| | `DATA_ENCRYPTION_KEY` | `SESSION_SECRET` |
| --- | --- | --- |
| Purpose | Master key: unlocks every user's data key, and with it every portfolio | Signs the login (session) cookies |
| Generate | `openssl rand -base64 32` | `openssl rand -hex 32` |
| If it is lost | **All portfolio data is lost for good.** There is no recovery, not even with a database backup | Nothing is lost. Set a new one; everyone has to log in again |
| If it is changed | The app refuses to start (fingerprint mismatch) | Everyone is logged out |
| If it leaks | Together with the database file or a backup, every portfolio can be decrypted | Someone could forge a login as any user and read their data through the app. Replace it right away |
| Backup | **Required**, stored apart from the `data` folder and its backups | Not required |

Use two different random values. Never commit them or put them in the database folder.

## Operating

- **Back up the master key separately from the data folder**, for example in a password
  manager or on an offline medium. Without it the stored portfolios cannot be read, even
  from a good backup. Keeping them apart is also what makes a stolen backup useless.
  Check now and then that the backed-up key is the one in use (the app refuses to start
  with a wrong key, so a test restore shows it right away).
- Do not change the key. There is no key rotation yet. A different key is refused at
  startup.
- Outside production (`NODE_ENV` is not `production`), when no key is set, a key file
  `.data-encryption-key` (mode 600) is created next to the database for development.
  That file sits next to the data, so it is not suitable for real data.
