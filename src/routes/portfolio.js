import { Router } from 'express';
import { runInTransaction } from '../db/database.js';
import { requireAuth } from '../middleware/auth.js';
import { sendError } from '../http-errors.js';

/**
 * The user's portfolio document, encrypted at rest (#48). The portfolio logic
 * runs in the browser (public/shared/portfolio-store.js); this router loads and
 * saves the whole document and encrypts it with the user's data key.
 */

export const DOC_FORMAT = 'wealth-deck-portfolio';
export const MAX_DOC_BYTES = 2_500_000;

function isPortfolioDoc(doc) {
  return doc && typeof doc === 'object' && !Array.isArray(doc)
    && doc.format === DOC_FORMAT && Number.isInteger(doc.version);
}

export function createPortfolioRouter(db, { encryption }) {
  const router = Router();
  router.use(requireAuth);

  const getRow = (userId) => db.prepare(
    'SELECT wrapped_key, ciphertext, revision, updated_at FROM portfolios WHERE user_id = ?'
  ).get(userId);

  router.get('/', (req, res) => {
    const row = getRow(req.user.id);
    if (!row) return res.json({ doc: null, revision: 0 }); // nothing saved yet
    const dataKey = encryption.unwrapUserKey(req.user.id, row.wrapped_key);
    const doc = encryption.decryptJson(req.user.id, dataKey, row.ciphertext);
    return res.json({ doc, revision: row.revision, updatedAt: row.updated_at });
  });

  // Save the whole document. baseRevision guards against overwriting a newer
  // version saved from another tab or device (0 = nothing saved yet).
  router.put('/', (req, res) => {
    const { doc, baseRevision } = req.body || {};
    if (!isPortfolioDoc(doc) || !Number.isInteger(baseRevision) || baseRevision < 0
      || Buffer.byteLength(JSON.stringify(doc)) > MAX_DOC_BYTES) {
      return sendError(res, 400, 'INVALID_PORTFOLIO', 'Invalid portfolio data.');
    }
    const userId = req.user.id;

    const result = runInTransaction(db, () => {
      const row = getRow(userId);
      if (!row) {
        if (baseRevision !== 0) return 'conflict';
        const { dataKey, wrappedKey } = encryption.newUserKey(userId);
        db.prepare('INSERT INTO portfolios (user_id, wrapped_key, ciphertext, revision) VALUES (?, ?, ?, 1)')
          .run(userId, wrappedKey, encryption.encryptJson(userId, dataKey, doc));
        return 1;
      }
      if (row.revision !== baseRevision) return 'conflict';
      const dataKey = encryption.unwrapUserKey(userId, row.wrapped_key);
      db.prepare(`
        UPDATE portfolios SET ciphertext = ?, revision = revision + 1, updated_at = datetime('now')
        WHERE user_id = ?
      `).run(encryption.encryptJson(userId, dataKey, doc), userId);
      return row.revision + 1;
    });

    if (result === 'conflict') {
      return sendError(res, 409, 'PORTFOLIO_CONFLICT', 'The portfolio was changed elsewhere.');
    }
    return res.json({ revision: result });
  });

  return router;
}
