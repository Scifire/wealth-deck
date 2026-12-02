import { Router } from 'express';
import { hashPassword } from '../auth/crypto.js';
import { sendError } from '../http-errors.js';
import { getAllowRegistration, setAllowRegistration } from '../db/database.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { USERNAME_RE } from '../auth/initial-admin.js';
import { audit } from '../logger.js';


export function createAdminRouter(db, { localLogin = true, mfa = null } = {}) {
  const router = Router();
  router.use(requireAuth, requireAdmin);

  router.get('/users', (_req, res) => {
    const users = db.prepare(`
      SELECT u.id, u.username, u.email, u.display_name, u.role, u.created_at,
             u.password_hash IS NOT NULL AS has_password,
             EXISTS (SELECT 1 FROM user_identities i WHERE i.user_id = u.id) AS oidc_linked,
             EXISTS (SELECT 1 FROM user_mfa m WHERE m.user_id = u.id AND m.enabled_at IS NOT NULL) AS mfa_enabled
      FROM users u ORDER BY u.id ASC
    `).all().map(u => ({
      ...u,
      has_password: Boolean(u.has_password),
      oidc_linked: Boolean(u.oidc_linked),
      mfa_enabled: Boolean(u.mfa_enabled)
    }));
    res.json({ users, allowRegistration: getAllowRegistration(db) });
  });

  router.patch('/settings', (req, res) => {
    const { allowRegistration } = req.body || {};
    if (typeof allowRegistration !== 'boolean') {
      return sendError(res, 400, 'INVALID_SETTING', 'allowRegistration must be boolean.');
    }
    setAllowRegistration(db, allowRegistration);
    audit(req, 'info', 'admin.settings_changed', { allowRegistration });
    return res.json({ allowRegistration: getAllowRegistration(db) });
  });

  router.post('/users', async (req, res) => {
    const { username, email, displayName, password, role = 'user' } = req.body || {};
    const cleanUsername = String(username || '').trim();
    const cleanEmail = email ? String(email).trim() : null;
    if (!USERNAME_RE.test(cleanUsername)) {
      return sendError(res, 400, 'INVALID_USERNAME', 'Username must be 3–32 characters (letters, digits, _, ., -).');
    }
    // With local login off, accounts sign in through OIDC (linked by email), so no password.
    const passwordGiven = password != null && password !== '';
    if (localLogin ? (!passwordGiven || String(password).length < 8) : (passwordGiven && String(password).length < 8)) {
      return sendError(res, 400, 'PASSWORD_TOO_SHORT', 'Password must be at least 8 characters.');
    }
    if (!localLogin && !cleanEmail) {
      return sendError(res, 400, 'EMAIL_REQUIRED', 'An email address is required to link the account to the login provider.');
    }
    // Hash first: no await between the uniqueness check and the insert.
    const pwHash = passwordGiven ? await hashPassword(String(password)) : null;
    const existing = db.prepare(
      'SELECT id FROM users WHERE username = ? OR (email IS NOT NULL AND email = ?)'
    ).get(cleanUsername, cleanEmail);
    if (existing) {
      return sendError(res, 409, 'USER_EXISTS', 'Username or email is already taken.');
    }

    const userRole = role === 'admin' ? 'admin' : 'user';
    const { lastInsertRowid } = db.prepare(
      'INSERT INTO users (username, email, display_name, password_hash, role) VALUES (?, ?, ?, ?, ?)'
    ).run(
      cleanUsername,
      cleanEmail,
      String(displayName || cleanUsername).trim(),
      pwHash,
      userRole
    );

    const user = db.prepare(
      'SELECT id, username, email, display_name, role, created_at FROM users WHERE id = ?'
    ).get(lastInsertRowid);
    audit(req, 'info', 'admin.user_created', { targetUserId: user.id, role: user.role });
    return res.status(201).json({ user });
  });

  router.delete('/users/:id', (req, res) => {
    const targetId = Number(req.params.id);
    if (targetId === req.user.id) {
      return sendError(res, 400, 'CANNOT_DELETE_SELF', 'You cannot delete your own admin account.');
    }
    const info = db.prepare('DELETE FROM users WHERE id = ?').run(targetId);
    if (info.changes === 0) return sendError(res, 404, 'USER_NOT_FOUND', 'User not found.');
    audit(req, 'info', 'admin.user_deleted', { targetUserId: targetId });
    return res.json({ ok: true });
  });

  // Switches off two-factor login of another user who lost their phone and
  // their recovery codes (#76). The user can set it up again after logging in.
  router.delete('/users/:id/mfa', (req, res) => {
    const targetId = Number(req.params.id);
    if (targetId === req.user.id) {
      return sendError(res, 400, 'CANNOT_RESET_OWN_MFA', 'Switch off your own two-factor login in the tools dialog.');
    }
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(targetId)) {
      return sendError(res, 404, 'USER_NOT_FOUND', 'User not found.');
    }
    mfa?.disable(targetId);
    audit(req, 'warn', 'admin.mfa_reset', { targetUserId: targetId });
    return res.json({ ok: true });
  });

  return router;
}
