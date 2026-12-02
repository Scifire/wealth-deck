import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// password_hash is NULL for accounts that only sign in through OIDC (#1).
// session_version is part of every session token; raising it ends all sessions (#36).
const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    email TEXT UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT,
    role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
    session_version INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS user_identities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (issuer, subject)
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  -- Portfolio per user, encrypted at rest (#48): ciphertext is the portfolio
  -- document encrypted with the user's data key; wrapped_key is that data key
  -- encrypted with the master key, which is not stored in the database.
  CREATE TABLE IF NOT EXISTS portfolios (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    wrapped_key TEXT NOT NULL,
    ciphertext TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Two-factor login with TOTP (#76). secret is encrypted with the master key.
  -- enabled_at is NULL while the setup is not confirmed yet. last_used_step
  -- refuses a code that was already used (replay).
  CREATE TABLE IF NOT EXISTS user_mfa (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    secret TEXT NOT NULL,
    enabled_at TEXT,
    last_used_step INTEGER NOT NULL DEFAULT -1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- One-time recovery codes (#76), stored as hashes only.
  CREATE TABLE IF NOT EXISTS user_recovery_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    used_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_recovery_codes_user ON user_recovery_codes(user_id);
`;

export function openDatabase(dbPath, { allowRegistration = false } = {}) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  // secure_delete overwrites deleted content instead of leaving it in free pages.
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;');
  db.exec(SCHEMA_SQL);

  db.prepare(`
    INSERT OR IGNORE INTO settings (key, value) VALUES ('allow_registration', ?)
  `).run(allowRegistration ? 'true' : 'false');

  return db;
}

/** Delete all portfolio data of a user (#41). */
export function deletePortfolioData(db, userId) {
  db.prepare('DELETE FROM portfolios WHERE user_id = ?').run(userId);
}

/** Ends every session of a user, e.g. after a password change (#36). Returns the new version. */
export function bumpSessionVersion(db, userId) {
  db.prepare('UPDATE users SET session_version = session_version + 1 WHERE id = ?').run(userId);
  return db.prepare('SELECT session_version FROM users WHERE id = ?').get(userId)?.session_version;
}

export function getAllowRegistration(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'allow_registration'").get();
  return row ? row.value === 'true' : false;
}

export function setAllowRegistration(db, enabled) {
  db.prepare(`
    INSERT INTO settings (key, value) VALUES ('allow_registration', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(enabled ? 'true' : 'false');
}

export function runInTransaction(db, fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
