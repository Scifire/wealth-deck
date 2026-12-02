import { createApp } from './app.js';
import {
  ensureInitialAdmin,
  formatInitialAdminBanner,
  formatOidcAdminNotice
} from './auth/initial-admin.js';
import { logger } from './logger.js';
import { readBackupConfig, startBackupScheduler } from './backup/backup-service.js';

const PORT = Number(process.env.PORT || 3000);
const app = createApp();

const { localLogin, oidc, oidcClient } = app.locals.auth;
if (localLogin) {
  const initialAdmin = ensureInitialAdmin(app.locals.db, {
    username: process.env.ADMIN_USERNAME,
    password: process.env.ADMIN_PASSWORD,
    email: process.env.ADMIN_EMAIL
  });
  if (initialAdmin.created) {
    // Printed directly, not through the logger: it must appear whatever LOG_LEVEL says.
    console.log(formatInitialAdminBanner(initialAdmin));
  }
} else {
  // Without password login, the first OIDC login becomes the admin (#1).
  const { cnt } = app.locals.db.prepare('SELECT COUNT(*) AS cnt FROM users').get();
  if (cnt === 0) logger.info(formatOidcAdminNotice(oidc));
}

if (oidc && !localLogin && oidc.linkByEmail !== 'all') {
  // Accounts with a password link to OIDC from a signed-in session (#34). Without
  // password login that is impossible, so point out accounts that would be stuck.
  const stuck = app.locals.db.prepare(`
    SELECT username FROM users u
    WHERE password_hash IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM user_identities i WHERE i.user_id = u.id)
  `).all().map(u => u.username);
  if (stuck.length) {
    logger.warn(
      `These accounts have a password but no ${oidc.providerName} login yet and cannot sign in ` +
      `while LOCAL_LOGIN=false: ${stuck.join(', ')}. Link them while password login is on, ` +
      'or set OIDC_LINK_BY_EMAIL=all for their first sign-in.'
    );
  }
}

if (oidcClient) {
  oidcClient.warmUp()
    .then(() => logger.info(`OIDC login enabled (${oidc.providerName}, ${oidc.issuerUrl}).`))
    .catch(err => logger.error(
      `OIDC discovery failed for ${oidc.issuerUrl}. It is retried on the next login.`, { err }
    ));
}

// Nightly backup (#55)
const backupConfig = readBackupConfig(process.env, { dbPath: process.env.DB_PATH || './data/wealth-deck.db' });
for (const problem of backupConfig.problems) logger.warn(problem);
const backups = startBackupScheduler(app.locals.db, backupConfig, { log: logger });

const server = app.listen(PORT, '0.0.0.0', () => {
  logger.info(`Wealth Deck server running on http://0.0.0.0:${PORT}`, { logLevel: logger.level, logFormat: logger.format });
});

function shutdown(signal) {
  logger.info(`${signal} received, shutting down`);
  backups.stop();
  server.close(() => {
    try {
      app.locals.db?.close();
    } catch {
      // ignore
    }
    process.exit(0);
  });
}

process.on('unhandledRejection', (err) => {
  logger.error('Unhandled promise rejection', { err });
});
process.on('uncaughtException', (err) => {
  logger.error('Uncaught exception, shutting down', { err });
  process.exit(1);
});

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
