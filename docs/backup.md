# Backup and restore

All server-side state is in one SQLite database (default `/data/wealth-deck.db` in the container, `./data/` on the host in the Compose examples). A complete backup needs **two things, stored apart from each other**:

1. **The database** (the `data` folder). The app does this by itself every night, see [Nightly backup](#nightly-backup-built-in).
2. **The master key `DATA_ENCRYPTION_KEY`**, kept somewhere else, e.g. in a password manager.

A database backup without the key cannot be read by anyone, including you. That is intended (a stolen backup is useless), but it means a lost key cannot be recovered. See [security.md](security.md#keys-and-secrets).

`SESSION_SECRET` does not need a backup; if it is lost, set a new one and everyone logs in again.

## What is where

| Data | Location | Encrypted |
|---|---|---|
| Portfolios (accounts, holdings, monthly values, transactions, brokers, tax exemption orders) | Table `portfolios` | Yes |
| Users (username, display name, email, password hash, role), single sign-on links | Tables `users`, `user_identities` | No (passwords are hashed with scrypt) |
| Settings (registration on/off, master key fingerprint) | Table `settings` | No |

The database runs in WAL mode, so next to `wealth-deck.db` you may see `wealth-deck.db-wal` and `wealth-deck.db-shm`. They belong to the database.

## Nightly backup (built in)

The server backs up the database by itself every night. Nothing to install, no cron job on the host.

- **When:** daily at `BACKUP_TIME` (default `03:15`) in the time zone `TZ` (the Compose examples set `Europe/Berlin`).
- **What:** a consistent copy of the database, made with SQLite's online backup API while the app keeps running. Each copy is a single self-contained file, checked with SQLite's `quick_check` before it is kept. A failed or broken copy is deleted and logged as an error.
- **Where:** `BACKUP_DIR`. The Compose examples mount `./backups` on the host (next to `./data`) as `/backups` in the container. Files are named `wealth-deck-2026-11-26_031500.db` and readable only by the container user.
- **How long:** `BACKUP_RETENTION_DAYS` days (default `7`, today included). After each backup, older backups are deleted. `0` keeps all of them. The newest backup is never deleted, and files the app did not create are never touched.
- **Missed nights:** if the server was off at backup time and the newest backup is older than a day, a backup is taken one minute after start.
- **Off switch:** `BACKUP_ENABLED=false`.

All settings: [configuration.md](configuration.md#backup).

The backups are **as encrypted as the database itself**: portfolios stay encrypted, the master key is not in them. The key (`DATA_ENCRYPTION_KEY`, or the development key file `.data-encryption-key`) is never copied into a backup. Keep it separately, see above.

### What the log says

```text
INFO  Nightly backup at 03:15 (Europe/Berlin) to /backups, kept 7 days. component=backup
INFO  Backup written file=/backups/wealth-deck-2026-11-26_031500.db sizeKb=212 durationMs=38 component=backup
ERROR Backup failed dir=/backups err="EACCES: permission denied …" component=backup
```

`docker logs wealth-deck 2>&1 | grep component=backup` shows the backup history. A size of a few hundred KB per backup is normal.

### Take a backup now

Before an update, or to test the backup folder:

```bash
docker exec -u node wealth-deck node src/backup/cli.js
```

It uses the same settings and the same retention as the nightly run. Run it with `-u node` so the file belongs to the same user as the nightly backups.

### Where to keep backups

A backup on the same disk as the data does not help if that disk dies, which is the most likely failure of a Raspberry Pi SD card. In order of preference:

1. **Another disk or a NAS share** mounted on the host, set as `BACKUP_HOST_DIR` in `.env`:
   ```dotenv
   BACKUP_HOST_DIR=/mnt/usb/wealth-deck-backups
   ```
   The container's entrypoint makes the folder writable for the container user. Network shares that do not allow changing the owner (some SMB/CIFS mounts) must be mounted with `uid=1000,gid=1000` (the `node` user).
2. **Copy the backup folder off the machine** regularly, for example with a host cron job after the backup time:
   ```cron
   45 3 * * * rsync -a --delete /opt/wealth-deck/backups/ nas:/backup/wealth-deck/
   ```
3. Keep them next to the data (the default `./backups`). That protects against mistakes (a deleted portfolio, a broken update), not against a dead disk.

The nightly backup writes one file per night and no temporary copies beyond that file, so it adds little wear to an SD card.

## Back up by hand while the app is running

Without the built-in backup (or for a one-off copy elsewhere), SQLite's `VACUUM INTO` writes a consistent single-file copy while the app keeps running. The image has no `sqlite3` binary, but Node's built-in SQLite can do it:

```bash
docker exec -u node wealth-deck node -e "
  const { DatabaseSync } = require('node:sqlite');
  const target = '/data/backup-' + new Date().toISOString().slice(0, 10) + '.db';
  new DatabaseSync('/data/wealth-deck.db').exec(\"VACUUM INTO '\" + target + \"'\");
  console.log('Backup written to', target);
"
```

`VACUUM INTO` fails if the target file already exists.

## Back up with the container stopped

The simplest consistent backup: stop the container, copy the folder, start it again.

```bash
docker compose -f examples/docker-compose.traefik.yml --env-file examples/.env stop
tar czf wealth-deck-$(date +%F).tar.gz -C /path/to data
docker compose -f examples/docker-compose.traefik.yml --env-file examples/.env start
```

Do **not** copy only `wealth-deck.db` of a running instance: recent changes may still be in the `-wal` file.

## Per-user export (JSON)

Every user can download their own portfolio under *Data & Profile → JSON export* and load it again with *JSON import* (this replaces the current portfolio). It is useful to move a portfolio to another instance or user, or as a personal extra copy.

The JSON file is **not encrypted**. It does not contain the login or the account itself.

## Restore

1. Stop the container.
2. Replace the content of the `data` folder with the backup. For a nightly backup (`wealth-deck-YYYY-MM-DD_HHMMSS.db`) or a `VACUUM INTO` copy, copy it to `data/wealth-deck.db` and remove any old `wealth-deck.db-wal` and `wealth-deck.db-shm`:
   ```bash
   cp backups/wealth-deck-2026-11-26_031500.db data/wealth-deck.db
   rm -f data/wealth-deck.db-wal data/wealth-deck.db-shm
   ```
3. Make sure the files belong to the container user (the entrypoint fixes ownership of the data folder on start).
4. Start the container with the **same `DATA_ENCRYPTION_KEY`** the backup was made with.

If the key does not match, the app stops at startup with `DATA_ENCRYPTION_KEY does not match the key this database was encrypted with`. Nothing is changed in the database in that case; start again with the right key.

## Test your backups

Restore a backup now and then into a separate container (other name, other port, copy of the data, same key) and log in. Because the app refuses a wrong key at startup, a successful start also proves that the backed-up key is the right one.

```bash
mkdir -p /tmp/wd-restore && cp backups/wealth-deck-2026-11-26_031500.db /tmp/wd-restore/wealth-deck.db
docker run --rm -p 3999:3000 -v /tmp/wd-restore:/data \
  -e SESSION_SECRET=$(openssl rand -hex 32) -e DATA_ENCRYPTION_KEY='<your key>' -e ALLOW_HTTP=true \
  ghcr.io/scifire/wealth-deck:latest
```

Then open `http://<host>:3999`, log in and check your data. Delete `/tmp/wd-restore` afterwards.
