import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/database.js';
import { createLogger } from '../src/logger.js';
import {
  backupFileName,
  listBackups,
  nextRunAt,
  parseBackupFileName,
  readBackupConfig,
  runBackup,
  selectExpired,
  startBackupScheduler
} from '../src/backup/backup-service.js';

function captureLogger() {
  const lines = [];
  const push = (level) => (line) => lines.push({ level, line });
  const log = createLogger({ level: 'debug', sink: { debug: push('debug'), info: push('info'), warn: push('warn'), error: push('error') } });
  return { log, lines };
}

let tmp;
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-backup-')); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

function touchBackup(dir, date) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, backupFileName(date));
  fs.writeFileSync(file, 'x');
  return file;
}

describe('backup configuration (#55)', () => {
  it('uses defaults: on, 03:15, 7 days, backups folder next to the database', () => {
    const config = readBackupConfig({}, { dbPath: '/data/wealth-deck.db' });
    expect(config).toMatchObject({ enabled: true, time: '03:15', hour: 3, minute: 15, retentionDays: 7, dir: '/data/backups', problems: [] });
  });

  it('reads all settings', () => {
    const config = readBackupConfig({
      BACKUP_ENABLED: 'true', BACKUP_DIR: '/backups', BACKUP_TIME: '1:05', BACKUP_RETENTION_DAYS: '30'
    }, { dbPath: '/data/wealth-deck.db' });
    expect(config).toMatchObject({ enabled: true, dir: '/backups', time: '01:05', retentionDays: 30, problems: [] });
  });

  it('can be switched off', () => {
    expect(readBackupConfig({ BACKUP_ENABLED: 'false' }, { dbPath: '/data/x.db' }).enabled).toBe(false);
  });

  it('falls back to defaults with a warning for invalid values', () => {
    const config = readBackupConfig({ BACKUP_TIME: '25:00', BACKUP_RETENTION_DAYS: 'week', BACKUP_ENABLED: 'yes' }, { dbPath: '/data/x.db' });
    expect(config).toMatchObject({ enabled: true, time: '03:15', retentionDays: 7 });
    expect(config.problems).toHaveLength(3);
  });

  it('is off for an in-memory database without BACKUP_DIR', () => {
    expect(readBackupConfig({}, { dbPath: ':memory:' }).enabled).toBe(false);
  });
});

describe('backup file names and schedule (#55)', () => {
  it('round-trips the time of a backup through its file name', () => {
    const date = new Date(2026, 10, 26, 3, 15, 7);
    expect(backupFileName(date)).toBe('wealth-deck-2026-11-26_031507.db');
    expect(parseBackupFileName(backupFileName(date))).toEqual(date);
    expect(parseBackupFileName('wealth-deck-2026-11-26_031507-2.db')).toEqual(date);
  });

  it('ignores files it did not create', () => {
    expect(parseBackupFileName('wealth-deck.db')).toBeNull();
    expect(parseBackupFileName('my-notes.db')).toBeNull();
    expect(parseBackupFileName('wealth-deck-2026-11-26_031507.db.partial')).toBeNull();
  });

  it('plans the next run today or tomorrow', () => {
    expect(nextRunAt(new Date(2026, 10, 25, 1, 0), { hour: 3, minute: 15 })).toEqual(new Date(2026, 10, 25, 3, 15));
    expect(nextRunAt(new Date(2026, 10, 25, 3, 15), { hour: 3, minute: 15 })).toEqual(new Date(2026, 10, 26, 3, 15));
    expect(nextRunAt(new Date(2026, 10, 25, 22, 0), { hour: 3, minute: 15 })).toEqual(new Date(2026, 10, 26, 3, 15));
  });
});

describe('retention (#55)', () => {
  const now = new Date(2026, 10, 25, 3, 15, 30);
  const daysAgo = (n) => new Date(2026, 10, 25 - n, 3, 15, 2);
  const backups = (days) => days.map(n => ({ name: `d${n}`, takenAt: daysAgo(n) }));

  it('keeps backups of the last N calendar days, today included', () => {
    const expired = selectExpired(backups([0, 1, 2, 3, 4, 5, 6, 7, 8]), { retentionDays: 7, now });
    expect(expired.map(b => b.name)).toEqual(['d7', 'd8']);
  });

  it('keeps everything with retention 0', () => {
    expect(selectExpired(backups([0, 100, 1000]), { retentionDays: 0, now })).toEqual([]);
  });

  it('never deletes the newest backup, even if it is old', () => {
    const expired = selectExpired(backups([30, 31]), { retentionDays: 7, now });
    expect(expired.map(b => b.name)).toEqual(['d31']);
  });
});

describe('runBackup (#55)', () => {
  it('writes a consistent, readable copy of the database and removes old backups', async () => {
    const dbPath = path.join(tmp, 'data', 'wealth-deck.db');
    const db = openDatabase(dbPath);
    db.prepare("INSERT INTO users (username, display_name) VALUES ('alice', 'Alice')").run();
    // Data still in the WAL file must be part of the backup
    expect(fs.existsSync(dbPath + '-wal')).toBe(true);

    const dir = path.join(tmp, 'backups');
    const old = touchBackup(dir, new Date(2026, 10, 1, 3, 15));
    const foreign = path.join(dir, 'keep-me.db');
    fs.writeFileSync(foreign, 'x');
    fs.writeFileSync(path.join(dir, 'wealth-deck-2026-11-24_031500.db.partial'), 'broken');

    const result = await runBackup(db, { dir, retentionDays: 7, now: () => new Date(2026, 10, 25, 3, 15) });
    expect(path.basename(result.file)).toBe('wealth-deck-2026-11-25_031500.db');
    expect(result.deleted).toEqual([path.basename(old)]);
    expect(fs.existsSync(old)).toBe(false);
    expect(fs.existsSync(foreign)).toBe(true);
    expect(fs.readdirSync(dir).sort()).toEqual(['keep-me.db', 'wealth-deck-2026-11-25_031500.db']);
    if (process.platform !== 'win32') expect(fs.statSync(result.file).mode & 0o777).toBe(0o600);

    const copy = new DatabaseSync(result.file, { readOnly: true });
    expect(copy.prepare('SELECT username FROM users').all().map(r => r.username)).toEqual(['alice']);
    copy.close();
    db.close();
  });

  it('does not overwrite a backup taken in the same second', async () => {
    const db = openDatabase(path.join(tmp, 'wd.db'));
    const dir = path.join(tmp, 'b');
    const now = () => new Date(2026, 10, 25, 3, 15);
    const a = await runBackup(db, { dir, retentionDays: 7, now });
    const b = await runBackup(db, { dir, retentionDays: 7, now });
    expect(a.file).not.toBe(b.file);
    expect(listBackups(dir)).toHaveLength(2);
    db.close();
  });

  it('never includes the development key file', async () => {
    const dataDir = path.join(tmp, 'data');
    fs.mkdirSync(dataDir);
    fs.writeFileSync(path.join(dataDir, '.data-encryption-key'), 'secret');
    const db = openDatabase(path.join(dataDir, 'wealth-deck.db'));
    const dir = path.join(dataDir, 'backups');
    await runBackup(db, { dir, retentionDays: 7 });
    expect(fs.readdirSync(dir).every(name => name.startsWith('wealth-deck-'))).toBe(true);
    db.close();
  });
});

describe('backup scheduler (#55)', () => {
  function fakeTimers() {
    const timers = [];
    return {
      timers,
      setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
      clearTimer: (t) => { t.cleared = true; }
    };
  }

  it('does nothing when switched off', () => {
    const { log, lines } = captureLogger();
    const clock = fakeTimers();
    const s = startBackupScheduler(null, { enabled: false }, { log, ...clock });
    expect(clock.timers).toHaveLength(0);
    expect(s.nextRun).toBeNull();
    expect(lines[0].line).toContain('Nightly backup is off');
  });

  it('catches up shortly after start when there is no recent backup', () => {
    const { log } = captureLogger();
    const clock = fakeTimers();
    const now = new Date(2026, 10, 25, 12, 0);
    const config = { enabled: true, dir: path.join(tmp, 'b'), time: '03:15', hour: 3, minute: 15, retentionDays: 7 };
    const s = startBackupScheduler(null, config, { log, now: () => now, ...clock });
    expect(clock.timers[0].ms).toBe(60_000);
    s.stop();
    expect(clock.timers[0].cleared).toBe(true);
  });

  it('waits for the nightly time when the last backup is recent', () => {
    const { log } = captureLogger();
    const clock = fakeTimers();
    const dir = path.join(tmp, 'b');
    touchBackup(dir, new Date(2026, 10, 25, 3, 15));
    const now = new Date(2026, 10, 25, 12, 0);
    const config = { enabled: true, dir, time: '03:15', hour: 3, minute: 15, retentionDays: 7 };
    const s = startBackupScheduler(null, config, { log, now: () => now, ...clock });
    expect(s.nextRun).toEqual(new Date(2026, 10, 26, 3, 15));
    s.stop();
  });

  it('runs the backup, logs it and plans the next night', async () => {
    const { log, lines } = captureLogger();
    const clock = fakeTimers();
    const db = openDatabase(path.join(tmp, 'wd.db'));
    const dir = path.join(tmp, 'b');
    touchBackup(dir, new Date(2026, 10, 24, 3, 15));
    let now = new Date(2026, 10, 24, 12, 0);
    const config = { enabled: true, dir, time: '03:15', hour: 3, minute: 15, retentionDays: 7 };
    const s = startBackupScheduler(db, config, { log, now: () => now, ...clock });
    now = new Date(2026, 10, 25, 3, 15);
    await clock.timers[0].fn();
    expect(listBackups(dir)).toHaveLength(2);
    expect(lines.some(l => l.level === 'info' && l.line.includes('Backup written') && l.line.includes('component=backup'))).toBe(true);
    expect(s.nextRun).toEqual(new Date(2026, 10, 26, 3, 15));
    s.stop();
    db.close();
  });

  it('logs an error and keeps the schedule when a backup fails', async () => {
    const { log, lines } = captureLogger();
    const clock = fakeTimers();
    const blocker = path.join(tmp, 'not-a-folder');
    fs.writeFileSync(blocker, 'x');
    const db = openDatabase(path.join(tmp, 'wd.db'));
    const now = new Date(2026, 10, 25, 12, 0);
    const config = { enabled: true, dir: blocker, time: '03:15', hour: 3, minute: 15, retentionDays: 7 };
    const s = startBackupScheduler(db, config, { log, now: () => now, ...clock });
    await clock.timers[0].fn();
    expect(lines.some(l => l.level === 'error' && l.line.includes('Backup failed'))).toBe(true);
    expect(clock.timers).toHaveLength(2);
    s.stop();
    db.close();
  });
});
