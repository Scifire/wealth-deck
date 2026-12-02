import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import { openDatabase } from './db/database.js';
import { attachOptionalUser } from './middleware/auth.js';
import { createAuthRouter } from './routes/auth.js';
import { createPortfolioRouter } from './routes/portfolio.js';
import { assertMasterKeyMatches, createDataEncryption, resolveMasterKey } from './crypto/data-encryption.js';
import { createAdminRouter } from './routes/admin.js';
import { createAccountRouter } from './routes/account.js';
import { createOidcRouter } from './routes/oidc.js';
import { createMfaRouter } from './routes/mfa.js';
import { createMfaService } from './auth/mfa.js';
import { assertLoginPossible, readAuthConfig } from './auth/auth-config.js';
import { createOidcClient } from './auth/oidc-client.js';
import { resolveSessionSecret } from './auth/session-secret.js';
import { createLoginLimiter } from './auth/login-limiter.js';
import { logger as defaultLogger } from './logger.js';
import { requestLogger } from './middleware/request-log.js';
import { errorHandler } from './middleware/error-handler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { version: APP_VERSION } = JSON.parse(readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
const PUBLIC_DIR = path.resolve(__dirname, '../public');

const DEFAULT_DB_PATH = './data/wealth-deck.db';

function envBool(name) {
  const value = process.env[name];
  return value == null || value.trim() === '' ? undefined : value.trim().toLowerCase() === 'true';
}

/**
 * Value for Express "trust proxy" (#35): unset means the client address is the
 * TCP peer. Behind Traefik set TRUST_PROXY=1 so the rate limit sees the real client.
 */
function readTrustProxy(value) {
  const v = value == null ? '' : String(value).trim();
  if (!v || v === 'false') return false;
  if (v === 'true') return true;
  return /^\d+$/.test(v) ? Number(v) : v;
}

export function createApp(options = {}) {
  const {
    dbPath = process.env.DB_PATH || DEFAULT_DB_PATH,
    allowRegistration = process.env.ALLOW_REGISTRATION === 'true',
    allowHttp = process.env.ALLOW_HTTP === 'true',
    trustProxy = readTrustProxy(process.env.TRUST_PROXY)
  } = options;
  const log = options.logger ?? defaultLogger;
  const sessionSecret = resolveSessionSecret(options.sessionSecret ?? process.env.SESSION_SECRET);
  // Secure cookies unless plain HTTP is explicitly allowed (#37).
  const cookieSecure = options.cookieSecure ?? envBool('COOKIE_SECURE') ?? !allowHttp;
  if (!cookieSecure && !allowHttp) {
    log.warn('COOKIE_SECURE=false while ALLOW_HTTP=false: session cookies may be sent over plain HTTP.');
  }
  const loginLimiter = options.loginLimiter ?? createLoginLimiter();

  // Login methods (#1): explicit options win, otherwise the environment is read.
  const envAuth = options.localLogin === undefined && options.oidc === undefined
    ? readAuthConfig(process.env)
    : null;
  const localLogin = options.localLogin ?? envAuth?.localLogin ?? true;
  const oidc = options.oidc !== undefined ? options.oidc : (envAuth?.oidc ?? null);
  assertLoginPossible({ localLogin, oidc });
  const oidcClient = oidc ? (options.oidcClient ?? createOidcClient(oidc, { log })) : null;

  const db = openDatabase(dbPath, { allowRegistration });
  // Encryption at rest (#48): the master key comes from the environment, never from the DB.
  const masterKey = resolveMasterKey({ value: options.dataEncryptionKey, dbPath, log });
  assertMasterKeyMatches(db, masterKey);
  const encryption = createDataEncryption(masterKey);
  const mfa = createMfaService(db, encryption);
  const app = express();
  app.set('trust proxy', trustProxy);
  app.use(requestLogger(log));

  app.use(helmet({
    hsts: allowHttp ? false : undefined,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        upgradeInsecureRequests: allowHttp ? null : []
      }
    }
  }));

  app.use(express.json({ limit: '3mb' }));
  app.use(attachOptionalUser(db, sessionSecret));

  app.get('/api/health', (_req, res) => {
    db.prepare('SELECT 1').get();
    res.json({ status: 'ok', version: APP_VERSION, timestamp: new Date().toISOString() });
  });

  app.use('/api/auth/oidc', createOidcRouter(db, { oidcClient, settings: oidc, sessionSecret, cookieSecure }));
  app.use('/api/auth/mfa', createMfaRouter(db, { mfa, loginLimiter, sessionSecret, cookieSecure, localLogin }));
  app.use('/api/auth', createAuthRouter(db, { sessionSecret, cookieSecure, localLogin, oidcClient, loginLimiter, mfa }));
  app.use('/api/portfolio', createPortfolioRouter(db, { encryption }));
  app.use('/api/admin', createAdminRouter(db, { localLogin, mfa }));
  app.use('/api/account', createAccountRouter(db, { localLogin, cookieSecure }));

  app.use(express.static(PUBLIC_DIR));

  app.get(/^(?!\/api\/).*/, (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  app.use(errorHandler());

  app.locals.db = db;
  app.locals.auth = { localLogin, oidc, oidcClient };
  app.locals.logger = log;
  return app;
}
