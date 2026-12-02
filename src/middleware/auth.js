import { parseCookies, signSessionToken, verifySessionToken } from '../auth/crypto.js';
import { sendError } from '../http-errors.js';

export const SESSION_COOKIE_NAME = 'wealth_deck_session';
export const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function setSessionCookie(res, token, cookieSecure) {
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: Boolean(cookieSecure),
    path: '/',
    maxAge: SESSION_MAX_AGE_MS
  });
}

/**
 * Signs a session for the user and sets the cookie. The token carries the user's
 * session_version, so raising that version ends this session (#36).
 */
export function startSession(res, db, userId, { sessionSecret, cookieSecure }) {
  const { session_version: sv } = db.prepare('SELECT session_version FROM users WHERE id = ?').get(userId);
  setSessionCookie(res, signSessionToken({ userId, sv }, sessionSecret), cookieSecure);
}

export function clearSessionCookie(res, cookieSecure) {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true, sameSite: 'lax', secure: Boolean(cookieSecure), path: '/'
  });
}

export function attachOptionalUser(db, sessionSecret) {
  return (req, _res, next) => {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE_NAME];
    if (!token) {
      req.user = null;
      return next();
    }
    const payload = verifySessionToken(token, sessionSecret);
    if (!payload?.userId) {
      req.user = null;
      return next();
    }
    const user = db.prepare(
      `SELECT u.id, u.username, u.email, u.display_name, u.role, u.created_at,
              u.password_hash IS NOT NULL AS has_password,
              EXISTS (SELECT 1 FROM user_identities i WHERE i.user_id = u.id) AS oidc_linked,
              EXISTS (SELECT 1 FROM user_mfa m WHERE m.user_id = u.id AND m.enabled_at IS NOT NULL) AS mfa_enabled,
              u.session_version
       FROM users u WHERE u.id = ?`
    ).get(payload.userId);
    // Tokens from before #36 have no sv and are no longer accepted.
    if (!user || payload.sv !== user.session_version) {
      req.user = null;
      return next();
    }
    delete user.session_version;
    user.has_password = Boolean(user.has_password);
    user.oidc_linked = Boolean(user.oidc_linked);
    user.mfa_enabled = Boolean(user.mfa_enabled);
    req.user = user;
    return next();
  };
}

export function requireAuth(req, res, next) {
  if (!req.user) {
    return sendError(res, 401, 'AUTH_REQUIRED', 'Authentication required.');
  }
  return next();
}

export function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return sendError(res, 403, 'ADMIN_REQUIRED', 'Administrator privileges required.');
  }
  return next();
}
