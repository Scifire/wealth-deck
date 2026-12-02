import crypto from 'node:crypto';
import { hashPasswordSync } from './crypto.js';

export const USERNAME_RE = /^[a-zA-Z0-9_.-]{3,32}$/;
export const MIN_PASSWORD_LENGTH = 8;
export const DEFAULT_ADMIN_USERNAME = 'admin';

export function generatePassword() {
  // 18 random bytes -> 24 URL-safe characters
  return crypto.randomBytes(18).toString('base64url');
}

/**
 * Creates the initial admin account if the database has no users yet.
 * Returns { created: false } when users already exist, otherwise the
 * credentials that were used (generatedPassword tells whether the password
 * was generated and therefore has to be shown to the operator).
 */
export function ensureInitialAdmin(db, { username, password, email } = {}) {
  const { cnt } = db.prepare('SELECT COUNT(*) AS cnt FROM users').get();
  if (cnt > 0) return { created: false };

  const cleanUsername = String(username || DEFAULT_ADMIN_USERNAME).trim();
  if (!USERNAME_RE.test(cleanUsername)) {
    throw new Error('ADMIN_USERNAME must be 3–32 characters (letters, digits, _, ., -).');
  }
  const cleanEmail = email ? String(email).trim() : null;
  if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error('ADMIN_EMAIL is not a valid email address.');
  }
  const generatedPassword = !password;
  const finalPassword = generatedPassword ? generatePassword() : String(password);
  if (finalPassword.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`ADMIN_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }

  db.prepare(
    "INSERT INTO users (username, email, display_name, password_hash, role) VALUES (?, ?, ?, ?, 'admin')"
  ).run(cleanUsername, cleanEmail, cleanUsername, hashPasswordSync(finalPassword));

  return { created: true, username: cleanUsername, password: finalPassword, generatedPassword };
}

export function formatInitialAdminBanner({ username, password, generatedPassword }) {
  const line = '='.repeat(64);
  const pwLine = generatedPassword
    ? `  Password: ${password}`
    : '  Password: (taken from ADMIN_PASSWORD)';
  return [
    line,
    '  Wealth Deck: initial admin account created',
    `  Username: ${username}`,
    pwLine,
    generatedPassword
      ? '  Log in and change this password right away.'
      : '  Remove ADMIN_PASSWORD from your environment after first login.',
    '  This message is only shown once, on the very first start.',
    line
  ].join('\n');
}

export function formatOidcAdminNotice({ providerName, adminGroup }) {
  const line = '='.repeat(64);
  return [
    line,
    '  Wealth Deck: password login is disabled (LOCAL_LOGIN=false)',
    adminGroup
      ? `  ${providerName} logins from group "${adminGroup}" become admins.`
      : `  The first person to sign in with ${providerName} becomes admin.`,
    line
  ].join('\n');
}
