import { Router } from 'express';
import { verifyPassword } from '../auth/crypto.js';
import { deletePortfolioData, runInTransaction } from '../db/database.js';
import { sendError } from '../http-errors.js';
import { clearSessionCookie, requireAuth } from '../middleware/auth.js';
import { audit } from '../logger.js';

/**
 * Self-service deletion for the logged-in user (#41). Every route acts on
 * req.user only; there is no way to target another account here.
 *
 * Both actions need a confirmation checked on the server: the user types their
 * username, and accounts that can log in with a password also give that password.
 * Accounts that only sign in through OIDC confirm with the username alone.
 */
export function createAccountRouter(db, { localLogin = true, cookieSecure = false } = {}) {
  const router = Router();
  router.use(requireAuth);

  // verifyPassword is awaited so this works whether it is sync or async (#35 makes it async).
  async function checkConfirmation(req, res) {
    const { confirmUsername, password } = req.body || {};
    if (typeof confirmUsername !== 'string'
      || confirmUsername.trim().toLowerCase() !== req.user.username.toLowerCase()) {
      sendError(res, 400, 'CONFIRMATION_REQUIRED', 'Type your username to confirm.');
      return false;
    }
    if (localLogin && req.user.has_password) {
      const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
      if (!row || !(await verifyPassword(String(password || ''), row.password_hash))) {
        audit(req, 'warn', 'account.confirmation_failed', { action: req.path === '/data' ? 'delete_data' : 'delete_account' });
        sendError(res, 401, 'WRONG_CURRENT_PASSWORD', 'Current password is incorrect.');
        return false;
      }
    }
    return true;
  }

  // Delete all portfolio data (the encrypted portfolio and its wrapped data key).
  // The account stays and starts with an empty portfolio.
  router.delete('/data', async (req, res) => {
    if (!(await checkConfirmation(req, res))) return undefined;
    runInTransaction(db, () => deletePortfolioData(db, req.user.id));
    audit(req, 'info', 'account.data_deleted');
    return res.json({ ok: true });
  });

  // Delete the account and everything linked to it. Portfolio data, OIDC
  // identities and the two-factor secret and recovery codes (#76) are removed
  // explicitly and via ON DELETE CASCADE.
  router.delete('/', async (req, res) => {
    if (!(await checkConfirmation(req, res))) return undefined;
    const deleted = runInTransaction(db, () => {
      if (req.user.role === 'admin') {
        const admins = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'").get().cnt;
        if (admins <= 1) return false;
      }
      deletePortfolioData(db, req.user.id);
      db.prepare('DELETE FROM user_identities WHERE user_id = ?').run(req.user.id);
      db.prepare('DELETE FROM user_recovery_codes WHERE user_id = ?').run(req.user.id);
      db.prepare('DELETE FROM user_mfa WHERE user_id = ?').run(req.user.id);
      db.prepare('DELETE FROM users WHERE id = ?').run(req.user.id);
      return true;
    });
    if (!deleted) {
      return sendError(res, 409, 'LAST_ADMIN',
        'The only administrator account cannot be deleted. Create another administrator account first.');
    }
    audit(req, 'info', 'account.deleted', { username: req.user.username });
    // Session tokens only resolve to a user while the row exists, and user ids are
    // never reused (AUTOINCREMENT), so every session of this account has ended.
    clearSessionCookie(res, cookieSecure);
    return res.json({ ok: true });
  });

  return router;
}
