import fs from 'node:fs';
import path from 'node:path';
import { backup as sqliteBackup, DatabaseSync } from 'node:sqlite';
import { logger as defaultLogger } from '../logger.js';

/**
 * Nightly backup (#55). Once a day the database is copied with SQLite's online
 * backup API into BACKUP_DIR, then backups older than BACKUP_RETENTION_DAYS are
 * deleted. The copy is consistent while the app keeps running (WAL mode), unlike
 * a plain file copy.
 *
 * The database is the only server-side state. It is backed up as it is: the
 * portfolios stay encrypted, and the master key (DATA_ENCRYPTION_KEY, or the
 * development key file .data-encryption-key) is never part of a backup. It has to
 * be kept somewhere else, see docs/backup.md.
 *
 * Kept light for a Raspberry Pi on an SD card: one file per day, written once to a
 * temporary name and renamed, no compression, no extra copies.
 */

export const BACKUP_PREFIX = 'wealth-deck-';
export const BACKUP_SUFFIX = '.db';
const PARTIAL_SUFFIX = '.partial';
// wealth-deck-2026-11-26_031500.db (local time of the run)
const BACKUP_NAME_RE = /^wealth-deck-(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})(\d{2})(?:-\d+)?\.db$/;
const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

export const BACKUP_DEFAULTS = { enabled: true, time: '03:15', retentionDays: 7 };
/** Delay of the catch-up backup after start when the last one is missing or too old. */
export const CATCH_UP_DELAY_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Reads BACKUP_ENABLED, BACKUP_DIR, BACKUP_TIME and BACKUP_RETENTION_DAYS. Invalid
 * values fall back to the default and are reported in `problems` (logged as warnings).
 */
export function readBackupConfig(env = process.env, { dbPath = env.DB_PATH } = {}) {
  const problems = [];
  const raw = (name) => String(env[name] ?? '').trim();

  let enabled = BACKUP_DEFAULTS.enabled;
  const rawEnabled = raw('BACKUP_ENABLED').toLowerCase();
  if (rawEnabled === 'false') enabled = false;
  else if (rawEnabled && rawEnabled !== 'true') {
    problems.push(`BACKUP_ENABLED "${env.BACKUP_ENABLED}" is not true or false; using true.`);
  }

  let time = raw('BACKUP_TIME') || BACKUP_DEFAULTS.time;
  const match = TIME_RE.exec(time);
  if (!match) {
    problems.push(`BACKUP_TIME "${env.BACKUP_TIME}" is not HH:MM (e.g. 03:15); using ${BACKUP_DEFAULTS.time}.`);
    time = BACKUP_DEFAULTS.time;
  }
  const [hour, minute] = time.split(':').map(Number);

  let retentionDays = BACKUP_DEFAULTS.retentionDays;
  const rawRetention = raw('BACKUP_RETENTION_DAYS');
  if (rawRetention) {
    if (/^\d+$/.test(rawRetention)) retentionDays = Number(rawRetention);
    else problems.push(`BACKUP_RETENTION_DAYS "${env.BACKUP_RETENTION_DAYS}" is not a whole number; using ${retentionDays}.`);
  }

  const dbDir = dbPath && dbPath !== ':memory:' ? path.dirname(path.resolve(dbPath)) : null;
  const dir = raw('BACKUP_DIR') ? path.resolve(raw('BACKUP_DIR')) : (dbDir ? path.join(dbDir, 'backups') : null);
  if (enabled && !dir) {
    enabled = false;
  }

  return {
    enabled,
    dir,
    time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    hour,
    minute,
    retentionDays,
    problems
  };
}

function pad(n, len = 2) {
  return String(n).padStart(len, '0');
}

/** File name of a backup taken at `date` (local time). */
export function backupFileName(date) {
  return `${BACKUP_PREFIX}${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}${BACKUP_SUFFIX}`;
}

/** Time a backup was taken, from its file name; null for files the app did not create. */
export function parseBackupFileName(name) {
  const m = BACKUP_NAME_RE.exec(name);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number);
  return new Date(y, mo - 1, d, h, mi, s);
}

/** Next local time HH:MM after `now`. Handles DST through Date's local-time arithmetic. */
export function nextRunAt(now, { hour, minute }) {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next;
}

/** Backups the app created in `dir`, newest first. */
export function listBackups(dir) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return names
    .map(name => ({ name, file: path.join(dir, name), takenAt: parseBackupFileName(name) }))
    .filter(b => b.takenAt)
    .sort((a, b) => b.takenAt - a.takenAt);
}

/**
 * Backups to delete: everything from before the last `retentionDays` calendar days
 * (today counts as one). 0 keeps everything. The newest backup is always kept, so a
 * wrong clock can never remove the last good copy.
 */
export function selectExpired(backups, { retentionDays, now }) {
  if (!retentionDays) return [];
  const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (retentionDays - 1));
  return backups.slice(1).filter(b => b.takenAt < cutoff);
}

/**
 * Takes one backup of `db` into `dir` and removes expired ones.
 * Returns { file, bytes, durationMs, deleted }.
 */
export async function runBackup(db, { dir, retentionDays, now = () => new Date(), log = defaultLogger } = {}) {
  const started = Date.now();
  const takenAt = now();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  // Leftovers of an interrupted run
  for (const name of fs.readdirSync(dir)) {
    if (name.startsWith(BACKUP_PREFIX) && name.includes(PARTIAL_SUFFIX)) {
      fs.rmSync(path.join(dir, name), { force: true });
    }
  }

  let name = backupFileName(takenAt);
  for (let i = 2; fs.existsSync(path.join(dir, name)); i++) {
    name = backupFileName(takenAt).replace(BACKUP_SUFFIX, `-${i}${BACKUP_SUFFIX}`);
  }
  const file = path.join(dir, name);
  const partial = file + PARTIAL_SUFFIX;

  try {
    // Online backup API: copies page by page, consistent even while the app writes.
    await sqliteBackup(db, partial);
    fs.chmodSync(partial, 0o600);
    finalizeBackup(partial);
    fs.renameSync(partial, file);
  } catch (err) {
    for (const leftover of [partial, `${partial}-wal`, `${partial}-shm`, `${partial}-journal`]) {
      fs.rmSync(leftover, { force: true });
    }
    throw err;
  }
  const bytes = fs.statSync(file).size;

  const deleted = [];
  for (const old of selectExpired(listBackups(dir), { retentionDays, now: takenAt })) {
    try {
      fs.rmSync(old.file);
      deleted.push(old.name);
    } catch (err) {
      log.warn('Could not delete an old backup', { file: old.file, err });
    }
  }

  return { file, bytes, durationMs: Date.now() - started, deleted };
}

/**
 * Turns the copy into a single self-contained file (the source runs in WAL mode,
 * which the copy inherits) and runs SQLite's quick check, so a broken copy is never kept.
 */
function finalizeBackup(file) {
  const copy = new DatabaseSync(file);
  try {
    copy.exec('PRAGMA journal_mode = DELETE');
    const rows = copy.prepare('PRAGMA quick_check').all();
    const result = rows.map(r => Object.values(r)[0]).join('; ');
    if (result !== 'ok') throw new Error(`Backup failed the integrity check: ${result}`);
  } finally {
    copy.close();
  }
}

/**
 * Starts the daily schedule. Returns { stop(), runNow(), nextRun } ; with backups
 * switched off, a scheduler that does nothing.
 */
export function startBackupScheduler(db, config, {
  log = defaultLogger,
  now = () => new Date(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (t) => clearTimeout(t)
} = {}) {
  const blog = log.child ? log.child({ component: 'backup' }) : log;
  if (!config.enabled) {
    blog.info('Nightly backup is off (BACKUP_ENABLED=false).');
    return { stop() {}, runNow: async () => null, get nextRun() { return null; } };
  }

  let timer = null;
  let running = null;
  let stopped = false;
  let nextRun = null;

  function arm(at) {
    if (stopped) return;
    nextRun = at;
    const delay = Math.max(0, at - now());
    // setTimeout cannot wait longer than ~24.8 days; one day is far below that.
    timer = setTimer(tick, delay);
    timer?.unref?.();
  }

  async function runNow() {
    if (running) return running;
    running = (async () => {
      try {
        const result = await runBackup(db, { dir: config.dir, retentionDays: config.retentionDays, now, log: blog });
        blog.info('Backup written', {
          file: result.file,
          sizeKb: Math.round(result.bytes / 1024),
          durationMs: result.durationMs,
          deleted: result.deleted.length || undefined
        });
        return result;
      } catch (err) {
        blog.error('Backup failed', { dir: config.dir, err });
        return null;
      } finally {
        running = null;
      }
    })();
    return running;
  }

  async function tick() {
    timer = null;
    await runNow();
    arm(nextRunAt(now(), config));
  }

  const newest = safeListBackups(config.dir, blog)[0];
  const scheduled = nextRunAt(now(), config);
  const keep = config.retentionDays ? `${config.retentionDays} days` : 'forever';
  blog.info(`Nightly backup at ${config.time} (${Intl.DateTimeFormat().resolvedOptions().timeZone}) to ${config.dir}, kept ${keep}.`);

  // Server was off at backup time (or there is no backup yet): catch up shortly after start,
  // unless the regular run is close anyway.
  const stale = !newest || now() - newest.takenAt > DAY_MS;
  const catchUpAt = new Date(now().getTime() + CATCH_UP_DELAY_MS);
  if (stale && scheduled - catchUpAt > 60 * 60 * 1000) {
    blog.info(newest ? `Last backup is from ${newest.takenAt.toISOString()}; taking one now.` : 'No backup yet; taking one now.');
    arm(catchUpAt);
  } else {
    arm(scheduled);
  }

  return {
    stop() {
      stopped = true;
      if (timer) clearTimer(timer);
      timer = null;
    },
    runNow,
    get nextRun() { return nextRun; }
  };
}

function safeListBackups(dir, log) {
  try {
    return listBackups(dir);
  } catch (err) {
    log.warn('Could not read the backup folder', { dir, err });
    return [];
  }
}
