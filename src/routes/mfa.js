import { Router } from 'express';
import QRCode from 'qrcode';
import { verifyPassword } from '../auth/crypto.js';
import { base32Encode, otpauthUri } from '../auth/totp.js';
import { bumpSessionVersion } from '../db/database.js';
import { sendError } from '../http-errors.js';
import { requireAuth, startSession } from '../middleware/auth.js';
import { audit } from '../logger.js';

export const MFA_ISSUER = 'Wealth Deck';

/**
 * Managing the second login factor (#76), for the logged-in user only.
 * Only accounts that log in with a password can use it; OIDC accounts get their
 * second factor from the identity provider.
 *
 * Every change asks for the current password, and switching off or creating new
 * recovery codes also asks for a code, so an unlocked browser alone is not enough.
 * Failed checks count towards the same limit as failed codes at login.
 */
export function createMfaRouter(db, { mfa, loginLimiter, sessionSecret, cookieSecure, localLogin = true }) {
  const router = Router();
  router.use(requireAuth);
  router.use((req, res, next) => {
    if (!localLogin || !req.user.has_password) {
      return sendError(res, 400, 'MFA_NOT_AVAILABLE',
        'Two-factor login is only available for accounts that sign in with a password.');
    }
    return next();
  });

  const limitKey = (req) => `mfa#${req.user.id}`;

  function blocked(req, res) {
    const wait = loginLimiter.retryAfter(req.ip, limitKey(req));
    if (wait <= 0) return false;
    audit(req, 'warn', 'mfa.blocked', { retryAfter: wait });
    res.set('Retry-After', String(wait));
    sendError(res, 429, 'TOO_MANY_ATTEMPTS', 'Too many failed attempts. Try again later.');
    return true;
  }

  async function checkPassword(req, res, action) {
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
    if (row && await verifyPassword(String(req.body?.password ?? ''), row.password_hash)) return true;
    loginLimiter.recordFailure(req.ip, limitKey(req));
    audit(req, 'warn', 'mfa.password_failed', { action });
    sendError(res, 401, 'WRONG_CURRENT_PASSWORD', 'Current password is incorrect.');
    return false;
  }

  function checkCode(req, res, action) {
    if (mfa.verifyCode(req.user.id, String(req.body?.code ?? '').trim())) return true;
    loginLimiter.recordFailure(req.ip, limitKey(req));
    audit(req, 'warn', 'mfa.code_failed', { action });
    sendError(res, 401, 'INVALID_MFA_CODE', 'The code is not valid.');
    return false;
  }

  router.get('/', (req, res) => {
    const enabled = mfa.isEnabled(req.user.id);
    res.json({ enabled, recoveryCodesLeft: enabled ? mfa.recoveryCodesLeft(req.user.id) : 0 });
  });

  // Step 1: a new secret, shown as QR code and as text. Not active yet.
  router.post('/setup', async (req, res) => {
    if (mfa.isEnabled(req.user.id)) {
      return sendError(res, 409, 'MFA_ALREADY_ENABLED', 'Two-factor login is already switched on.');
    }
    if (blocked(req, res) || !(await checkPassword(req, res, 'setup'))) return undefined;
    const secret = mfa.beginSetup(req.user.id);
    const uri = otpauthUri(secret, { issuer: MFA_ISSUER, account: req.user.username });
    const qrSvg = await QRCode.toString(uri, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
    audit(req, 'info', 'mfa.setup_started');
    return res.json({ secret: base32Encode(secret), otpauthUri: uri, qrSvg });
  });

  // Step 2: the first code from the app switches it on and returns the recovery codes once.
  router.post('/enable', (req, res) => {
    if (mfa.isEnabled(req.user.id)) {
      return sendError(res, 409, 'MFA_ALREADY_ENABLED', 'Two-factor login is already switched on.');
    }
    if (blocked(req, res)) return undefined;
    const recoveryCodes = mfa.confirmSetup(req.user.id, String(req.body?.code ?? '').trim());
    if (!recoveryCodes) {
      loginLimiter.recordFailure(req.ip, limitKey(req));
      audit(req, 'warn', 'mfa.code_failed', { action: 'enable' });
      return sendError(res, 401, 'INVALID_MFA_CODE', 'The code is not valid.');
    }
    // Other devices were signed in without the second factor: end those sessions (#36).
    bumpSessionVersion(db, req.user.id);
    startSession(res, db, req.user.id, { sessionSecret, cookieSecure });
    audit(req, 'info', 'mfa.enabled');
    return res.json({ enabled: true, recoveryCodes });
  });

  router.post('/disable', async (req, res) => {
    if (!mfa.isEnabled(req.user.id)) {
      return sendError(res, 409, 'MFA_NOT_ENABLED', 'Two-factor login is not switched on.');
    }
    if (blocked(req, res) || !(await checkPassword(req, res, 'disable')) || !checkCode(req, res, 'disable')) {
      return undefined;
    }
    mfa.disable(req.user.id);
    bumpSessionVersion(db, req.user.id);
    startSession(res, db, req.user.id, { sessionSecret, cookieSecure });
    audit(req, 'info', 'mfa.disabled');
    return res.json({ enabled: false });
  });

  router.post('/recovery-codes', async (req, res) => {
    if (!mfa.isEnabled(req.user.id)) {
      return sendError(res, 409, 'MFA_NOT_ENABLED', 'Two-factor login is not switched on.');
    }
    if (blocked(req, res) || !(await checkPassword(req, res, 'recovery_codes')) || !checkCode(req, res, 'recovery_codes')) {
      return undefined;
    }
    const recoveryCodes = mfa.replaceRecoveryCodes(req.user.id);
    audit(req, 'info', 'mfa.recovery_codes_renewed');
    return res.json({ recoveryCodes });
  });

  return router;
}
