import crypto from 'node:crypto';
import { runInTransaction } from '../db/database.js';
import { signSessionToken, verifySessionToken } from './crypto.js';
import {
  generateRecoveryCodes, generateTotpSecret, hashRecoveryCode, looksLikeTotp, verifyTotp
} from './totp.js';

/**
 * Two-factor login with TOTP for password accounts (#76). OIDC logins are not
 * affected: a second factor there is the identity provider's job.
 */

export const MFA_PENDING_COOKIE = 'wealth_deck_mfa';
export const MFA_PENDING_TTL_SECONDS = 5 * 60;

// The pending-login token is signed with a key derived from the session secret,
// so it can never be accepted as a session token (and the other way round).
const pendingKey = (sessionSecret) =>
  crypto.createHmac('sha256', sessionSecret).update('wealth-deck/mfa-pending/v1').digest('base64url');

export function signPendingLogin({ userId, sv }, sessionSecret) {
  return signSessionToken({ mfaUserId: userId, sv }, pendingKey(sessionSecret), MFA_PENDING_TTL_SECONDS);
}

export function verifyPendingLogin(token, sessionSecret) {
  const payload = verifySessionToken(token, pendingKey(sessionSecret));
  return payload?.mfaUserId ? { userId: payload.mfaUserId, sv: payload.sv } : null;
}

export function setPendingCookie(res, token, cookieSecure) {
  res.cookie(MFA_PENDING_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: Boolean(cookieSecure),
    path: '/api/auth',
    maxAge: MFA_PENDING_TTL_SECONDS * 1000
  });
}

export function clearPendingCookie(res, cookieSecure) {
  res.clearCookie(MFA_PENDING_COOKIE, {
    httpOnly: true, sameSite: 'lax', secure: Boolean(cookieSecure), path: '/api/auth'
  });
}

export function createMfaService(db, encryption) {
  const row = (userId) => db.prepare(
    'SELECT secret, enabled_at, last_used_step FROM user_mfa WHERE user_id = ?'
  ).get(userId);

  function isEnabled(userId) {
    return Boolean(row(userId)?.enabled_at);
  }

  function recoveryCodesLeft(userId) {
    return db.prepare(
      'SELECT COUNT(*) AS cnt FROM user_recovery_codes WHERE user_id = ? AND used_at IS NULL'
    ).get(userId).cnt;
  }

  /** Starts (or restarts) a setup: a new secret that is not active until confirmed. */
  function beginSetup(userId) {
    const secret = generateTotpSecret();
    db.prepare(`
      INSERT INTO user_mfa (user_id, secret, enabled_at, last_used_step) VALUES (?, ?, NULL, -1)
      ON CONFLICT(user_id) DO UPDATE SET secret = excluded.secret, enabled_at = NULL,
        last_used_step = -1, created_at = datetime('now')
    `).run(userId, encryption.encryptTotpSecret(userId, secret));
    return secret;
  }

  function replaceRecoveryCodes(userId) {
    const codes = generateRecoveryCodes();
    db.prepare('DELETE FROM user_recovery_codes WHERE user_id = ?').run(userId);
    const insert = db.prepare('INSERT INTO user_recovery_codes (user_id, code_hash) VALUES (?, ?)');
    for (const code of codes) insert.run(userId, hashRecoveryCode(userId, code));
    return codes;
  }

  /**
   * Confirms a pending setup with a code from the app. Returns the new recovery
   * codes, or null when the code is wrong or there is no pending setup.
   */
  function confirmSetup(userId, code) {
    const current = row(userId);
    if (!current || current.enabled_at) return null;
    const step = verifyTotp(encryption.decryptTotpSecret(userId, current.secret), code);
    if (step === null) return null;
    return runInTransaction(db, () => {
      db.prepare("UPDATE user_mfa SET enabled_at = datetime('now'), last_used_step = ? WHERE user_id = ?")
        .run(step, userId);
      return replaceRecoveryCodes(userId);
    });
  }

  /**
   * Checks a second-factor code for an account with MFA enabled: a 6-digit code
   * from the app, or an unused recovery code (which is used up by this).
   * Returns 'totp', 'recovery' or null.
   */
  function verifyCode(userId, code) {
    const current = row(userId);
    if (!current?.enabled_at) return null;
    if (looksLikeTotp(code)) {
      const step = verifyTotp(encryption.decryptTotpSecret(userId, current.secret), code, {
        lastUsedStep: current.last_used_step
      });
      if (step === null) return null;
      // Only a newer step wins, so two concurrent requests cannot both use one code.
      const { changes } = db.prepare(
        'UPDATE user_mfa SET last_used_step = ? WHERE user_id = ? AND last_used_step < ?'
      ).run(step, userId, step);
      return changes ? 'totp' : null;
    }
    const { changes } = db.prepare(`
      UPDATE user_recovery_codes SET used_at = datetime('now')
      WHERE id = (SELECT id FROM user_recovery_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL LIMIT 1)
    `).run(userId, hashRecoveryCode(userId, code));
    return changes ? 'recovery' : null;
  }

  function disable(userId) {
    return runInTransaction(db, () => {
      db.prepare('DELETE FROM user_recovery_codes WHERE user_id = ?').run(userId);
      return db.prepare('DELETE FROM user_mfa WHERE user_id = ?').run(userId).changes > 0;
    });
  }

  return { isEnabled, recoveryCodesLeft, beginSetup, confirmSetup, verifyCode, replaceRecoveryCodes, disable };
}
