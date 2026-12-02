import { Router } from 'express';
import { hashPassword, parseCookies, verifyPassword } from '../auth/crypto.js';
import { bumpSessionVersion, getAllowRegistration } from '../db/database.js';
import { USERNAME_RE } from '../auth/initial-admin.js';
import { createLoginLimiter } from '../auth/login-limiter.js';
import { sendError } from '../http-errors.js';
import { clearSessionCookie, requireAuth, startSession } from '../middleware/auth.js';
import { audit } from '../logger.js';
import {
  MFA_PENDING_COOKIE, clearPendingCookie, setPendingCookie, signPendingLogin, verifyPendingLogin
} from '../auth/mfa.js';

function sendRateLimited(req, res, seconds, event) {
  audit(req, 'warn', event, { retryAfter: seconds });
  res.set('Retry-After', String(seconds));
  return sendError(res, 429, 'TOO_MANY_ATTEMPTS', 'Too many failed attempts. Try again later.');
}


const safeUserFields = (u) => ({
  id: u.id,
  username: u.username,
  email: u.email,
  display_name: u.display_name,
  role: u.role,
  created_at: u.created_at
});

function requireLocalLogin(localLogin) {
  return (_req, res, next) => {
    if (!localLogin) {
      return sendError(res, 403, 'LOCAL_LOGIN_DISABLED', 'Password login is disabled on this server.');
    }
    return next();
  };
}

export function createAuthRouter(db, {
  sessionSecret, cookieSecure, localLogin = true, oidcClient = null, loginLimiter = createLoginLimiter(), mfa
}) {
  const router = Router();
  const session = { sessionSecret, cookieSecure };
  const localOnly = requireLocalLogin(localLogin);

  router.get('/status', (req, res) => {
    const row = db.prepare('SELECT COUNT(*) AS cnt FROM users').get();
    res.json({
      user: req.user,
      hasUsers: row.cnt > 0,
      allowRegistration: localLogin && getAllowRegistration(db),
      authMethods: {
        local: localLogin,
        oidc: oidcClient ? { name: oidcClient.providerName } : null
      }
    });
  });

  router.post('/register', localOnly, async (req, res) => {
    const { username, email, displayName, password } = req.body || {};
    const cleanUsername = String(username || '').trim();
    const cleanEmail = email ? String(email).trim() : null;
    const cleanDisplay = String(displayName || cleanUsername).trim();

    if (!USERNAME_RE.test(cleanUsername)) {
      return sendError(res, 400, 'INVALID_USERNAME',
        'Username must be 3–32 characters (letters, digits, _, ., -).');
    }
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return sendError(res, 400, 'INVALID_EMAIL', 'Invalid email address.');
    }
    if (!password || String(password).length < 8) {
      return sendError(res, 400, 'PASSWORD_TOO_SHORT', 'Password must be at least 8 characters.');
    }

    // The admin account is created on first start (see src/auth/initial-admin.js),
    // so self-registration only ever creates regular users.
    if (!getAllowRegistration(db)) {
      return sendError(res, 403, 'REGISTRATION_DISABLED', 'Registration is currently disabled.');
    }

    // Hash first: no await between the uniqueness check and the insert.
    const pwHash = await hashPassword(String(password));
    const existing = db.prepare(
      'SELECT id FROM users WHERE username = ? OR (email IS NOT NULL AND email = ?)'
    ).get(cleanUsername, cleanEmail);
    if (existing) {
      return sendError(res, 409, 'USER_EXISTS', 'Username or email is already taken.');
    }

    const { lastInsertRowid } = db.prepare(
      "INSERT INTO users (username, email, display_name, password_hash, role) VALUES (?, ?, ?, ?, 'user')"
    ).run(cleanUsername, cleanEmail, cleanDisplay || cleanUsername, pwHash);

    const user = db.prepare(
      'SELECT id, username, email, display_name, role, created_at FROM users WHERE id = ?'
    ).get(lastInsertRowid);

    startSession(res, db, user.id, session);
    audit(req, 'info', 'user.registered', { userId: user.id });
    return res.status(201).json({ user });
  });

  router.post('/login', localOnly, async (req, res) => {
    const { identifier, username, password } = req.body || {};
    const loginId = String(identifier || username || '').trim();
    if (!loginId || !password) {
      return sendError(res, 400, 'CREDENTIALS_REQUIRED', 'Username/email and password are required.');
    }
    const wait = loginLimiter.retryAfter(req.ip, loginId);
    if (wait > 0) return sendRateLimited(req, res, wait, 'login.blocked');

    const userRow = db.prepare(
      'SELECT id, username, email, display_name, password_hash, role, created_at FROM users WHERE username = ? OR email = ?'
    ).get(loginId, loginId);

    // verifyPassword also runs for unknown users, so timing does not reveal accounts (#35).
    const ok = await verifyPassword(String(password), userRow?.password_hash);
    if (!userRow || !ok) {
      loginLimiter.recordFailure(req.ip, loginId);
      // The typed name is logged only when it belongs to an account: a password
      // typed into the wrong field must not end up in the log.
      audit(req, 'warn', 'login.failed', userRow ? { userId: userRow.id } : { unknownAccount: true });
      return sendError(res, 401, 'INVALID_CREDENTIALS', 'Invalid credentials.');
    }
    loginLimiter.recordSuccess(loginId);

    // Two-factor login (#76): the password was right, but the session starts only
    // after the code. Until then the browser holds a short-lived pending token.
    if (mfa?.isEnabled(userRow.id)) {
      const { session_version: sv } = db.prepare('SELECT session_version FROM users WHERE id = ?').get(userRow.id);
      setPendingCookie(res, signPendingLogin({ userId: userRow.id, sv }, sessionSecret), cookieSecure);
      audit(req, 'info', 'login.mfa_required', { userId: userRow.id });
      return res.json({ mfaRequired: true });
    }

    startSession(res, db, userRow.id, session);
    audit(req, 'info', 'login.success', { userId: userRow.id });
    return res.json({ user: safeUserFields(userRow) });
  });

  // Second login step (#76): a code from the authenticator app or a recovery code.
  router.post('/login/mfa', localOnly, (req, res) => {
    const pending = verifyPendingLogin(parseCookies(req.headers.cookie)[MFA_PENDING_COOKIE], sessionSecret);
    const userRow = pending && db.prepare(
      'SELECT id, username, email, display_name, role, created_at, session_version FROM users WHERE id = ?'
    ).get(pending.userId);
    // A password change or "log out everywhere" in the meantime ends the pending login too.
    if (!userRow || userRow.session_version !== pending.sv || !mfa?.isEnabled(userRow.id)) {
      clearPendingCookie(res, cookieSecure);
      return sendError(res, 401, 'MFA_LOGIN_EXPIRED', 'The login has expired. Sign in again.');
    }
    const code = String(req.body?.code ?? '').trim();
    if (!code) return sendError(res, 400, 'MFA_CODE_REQUIRED', 'Enter the code from your authenticator app.');

    const account = `mfa#${userRow.id}`;
    const wait = loginLimiter.retryAfter(req.ip, account);
    if (wait > 0) return sendRateLimited(req, res, wait, 'login.mfa_blocked');

    const method = mfa.verifyCode(userRow.id, code);
    if (!method) {
      loginLimiter.recordFailure(req.ip, account);
      audit(req, 'warn', 'login.mfa_failed', { userId: userRow.id });
      return sendError(res, 401, 'INVALID_MFA_CODE', 'The code is not valid.');
    }
    loginLimiter.recordSuccess(account);
    clearPendingCookie(res, cookieSecure);
    startSession(res, db, userRow.id, session);
    audit(req, 'info', 'login.success', { userId: userRow.id, mfa: method });
    if (method === 'recovery') {
      audit(req, 'warn', 'mfa.recovery_code_used', { userId: userRow.id, left: mfa.recoveryCodesLeft(userRow.id) });
    }
    return res.json({ user: safeUserFields(userRow) });
  });

  router.post('/logout', (req, res) => {
    if (req.user) audit(req, 'info', 'logout');
    clearSessionCookie(res, cookieSecure);
    res.json({ ok: true });
  });

  // Ends the sessions on all devices, including this one (#36).
  router.post('/logout-all', requireAuth, (req, res) => {
    bumpSessionVersion(db, req.user.id);
    audit(req, 'info', 'logout.all_devices');
    clearSessionCookie(res, cookieSecure);
    res.json({ ok: true });
  });

  router.post('/password', localOnly, requireAuth, async (req, res) => {
    const { currentPassword, newPassword } = req.body || {};
    if (!newPassword || String(newPassword).length < 8) {
      return sendError(res, 400, 'PASSWORD_TOO_SHORT', 'Password must be at least 8 characters.');
    }
    const account = `user#${req.user.id}`;
    const wait = loginLimiter.retryAfter(req.ip, account);
    if (wait > 0) return sendRateLimited(req, res, wait, 'password_change.blocked');
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
    if (!row || !(await verifyPassword(String(currentPassword || ''), row.password_hash))) {
      loginLimiter.recordFailure(req.ip, account);
      audit(req, 'warn', 'password_change.failed');
      return sendError(res, 401, 'WRONG_CURRENT_PASSWORD', 'Current password is incorrect.');
    }
    const newHash = await hashPassword(String(newPassword));
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(newHash, req.user.id);
    // Other devices are signed out; this browser gets a fresh session (#36).
    bumpSessionVersion(db, req.user.id);
    startSession(res, db, req.user.id, session);
    audit(req, 'info', 'password_change.success');
    return res.json({ ok: true });
  });

  return router;
}
