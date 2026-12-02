import { runInTransaction } from '../db/database.js';
import { USERNAME_RE } from './initial-admin.js';

/**
 * Error raised when an OIDC login is valid but may not be turned into a session.
 * The code is shown to the user as /?login_error=<code>.
 */
export class OidcLoginError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const USER_COLUMNS = 'id, username, email, display_name, role, created_at';

function countUsers(db) {
  return db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
}

function countAdmins(db) {
  return db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'").get().cnt;
}

function getUser(db, id) {
  return db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).get(id);
}

function groupsOf(claims) {
  const groups = claims.groups;
  if (Array.isArray(groups)) return groups.map(String);
  if (typeof groups === 'string') return [groups];
  return [];
}

function isEmailVerified(claims) {
  return claims.email_verified === true || claims.email_verified === 'true';
}

/** Builds a username that is valid and not yet taken, based on the IdP claims. */
export function pickUsername(db, claims) {
  const candidates = [claims.preferred_username, claims.email?.split('@')[0], claims.name, 'user'];
  let base = 'user';
  for (const candidate of candidates) {
    const sanitized = String(candidate || '')
      .trim()
      .replace(/\s+/g, '.')
      .replace(/[^a-zA-Z0-9_.-]/g, '')
      .slice(0, 28);
    if (USERNAME_RE.test(sanitized)) {
      base = sanitized;
      break;
    }
  }
  const taken = db.prepare('SELECT 1 FROM users WHERE username = ?');
  if (!taken.get(base)) return base;
  for (let i = 2; i < 10000; i++) {
    const name = `${base}-${i}`;
    if (!taken.get(name)) return name;
  }
  throw new OidcLoginError('OIDC_USERNAME_UNAVAILABLE', 'No free username found.');
}

/**
 * Maps the verified claims of an OIDC login to a local user, in this order:
 *  1. an identity (issuer + subject) that is already linked,
 *  2. an existing user with the same email, if the IdP marks it as verified (links it).
 *     linkByEmail limits this (#34): 'passwordless' (default) only matches accounts
 *     without a password, i.e. accounts an admin created for OIDC; 'all' also matches
 *     password accounts, including admins; 'off' never links by email. Accounts with
 *     a password link from a logged-in session instead (linkOidcIdentity),
 *  3. a new user, if auto-registration is on or no user exists yet.
 * With adminGroup set, the role follows the groups claim on every login, but the
 * last admin is never demoted. Without it, only the very first user becomes admin.
 */
export function resolveOidcUser(db, claims, { autoRegister = true, adminGroup = null, linkByEmail = 'passwordless' } = {}) {
  const issuer = String(claims.iss || '');
  const subject = String(claims.sub || '');
  if (!issuer || !subject) {
    throw new OidcLoginError('OIDC_FAILED', 'ID token has no issuer or subject.');
  }
  const email = claims.email ? String(claims.email).trim() : null;
  const inAdminGroup = adminGroup ? groupsOf(claims).includes(adminGroup) : false;

  return runInTransaction(db, () => {
    let userId = db.prepare(
      'SELECT user_id FROM user_identities WHERE issuer = ? AND subject = ?'
    ).get(issuer, subject)?.user_id;

    if (!userId && email && isEmailVerified(claims) && linkByEmail !== 'off') {
      const match = db.prepare(`
        SELECT u.id FROM users u
        WHERE u.email = ?
          AND NOT EXISTS (SELECT 1 FROM user_identities i WHERE i.user_id = u.id AND i.issuer = ?)
          ${linkByEmail === 'all' ? '' : 'AND u.password_hash IS NULL'}
      `).get(email, issuer);
      if (match) {
        userId = match.id;
        db.prepare('INSERT INTO user_identities (user_id, issuer, subject) VALUES (?, ?, ?)')
          .run(userId, issuer, subject);
      }
    }

    if (!userId) {
      const firstUser = countUsers(db) === 0;
      if (!autoRegister && !firstUser) {
        throw new OidcLoginError('OIDC_NOT_ALLOWED', 'No account is linked to this login.');
      }
      const emailTaken = email
        ? db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)
        : null;
      const username = pickUsername(db, claims);
      const displayName = String(claims.name || claims.preferred_username || username).trim() || username;
      const role = (adminGroup ? inAdminGroup : firstUser) ? 'admin' : 'user';
      const { lastInsertRowid } = db.prepare(
        'INSERT INTO users (username, email, display_name, password_hash, role) VALUES (?, ?, ?, NULL, ?)'
      ).run(username, emailTaken ? null : email, displayName, role);
      userId = Number(lastInsertRowid);
      db.prepare('INSERT INTO user_identities (user_id, issuer, subject) VALUES (?, ?, ?)')
        .run(userId, issuer, subject);
    } else if (adminGroup) {
      const current = getUser(db, userId);
      const wanted = inAdminGroup ? 'admin' : 'user';
      const isLastAdmin = current.role === 'admin' && countAdmins(db) <= 1;
      if (current.role !== wanted && !(wanted === 'user' && isLastAdmin)) {
        db.prepare('UPDATE users SET role = ? WHERE id = ?').run(wanted, userId);
      }
    }

    return getUser(db, userId);
  });
}

/**
 * Links an OIDC login to the account that is signed in right now (#34). This is the
 * safe way to move an account with a password (e.g. the initial admin) to OIDC.
 */
export function linkOidcIdentity(db, userId, claims) {
  const issuer = String(claims.iss || '');
  const subject = String(claims.sub || '');
  if (!issuer || !subject) {
    throw new OidcLoginError('OIDC_FAILED', 'ID token has no issuer or subject.');
  }
  return runInTransaction(db, () => {
    const owner = db.prepare(
      'SELECT user_id FROM user_identities WHERE issuer = ? AND subject = ?'
    ).get(issuer, subject)?.user_id;
    if (owner === userId) return getUser(db, userId);
    if (owner != null) {
      throw new OidcLoginError('OIDC_ALREADY_LINKED', 'This login belongs to another account.');
    }
    const existing = db.prepare(
      'SELECT 1 FROM user_identities WHERE user_id = ? AND issuer = ?'
    ).get(userId, issuer);
    if (existing) {
      throw new OidcLoginError('OIDC_ACCOUNT_HAS_LOGIN', 'This account is already linked to another login.');
    }
    db.prepare('INSERT INTO user_identities (user_id, issuer, subject) VALUES (?, ?, ?)')
      .run(userId, issuer, subject);
    return getUser(db, userId);
  });
}
