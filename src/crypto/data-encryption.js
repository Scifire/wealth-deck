import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { logger } from '../logger.js';

/**
 * Encryption at rest for portfolio data (#48).
 *
 * Envelope encryption: every user has a random 256-bit data key that encrypts
 * their portfolio (AES-256-GCM). The data keys are stored wrapped (encrypted)
 * with the master key. The master key is never written to the database: it comes
 * from DATA_ENCRYPTION_KEY or DATA_ENCRYPTION_KEY_FILE (e.g. a Docker secret).
 *
 * So the database file or a backup of it cannot be read on its own. Whoever has
 * the running server's environment (the master key) can decrypt; see docs/security.md.
 */

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_CHECK_SETTING = 'data_encryption_key_check';
export const DEV_KEY_FILENAME = '.data-encryption-key';

export class DataEncryptionError extends Error {}

const GENERATE_HINT = 'Generate one with: openssl rand -base64 32';

/** Parse a master key given as base64 (44 chars) or hex (64 chars). */
export function parseMasterKey(value, source = 'DATA_ENCRYPTION_KEY') {
  const text = String(value).trim();
  let key = null;
  if (/^[0-9a-fA-F]{64}$/.test(text)) key = Buffer.from(text, 'hex');
  else if (/^[A-Za-z0-9+/_-]{43}=?$/.test(text)) key = Buffer.from(text.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (!key || key.length !== KEY_BYTES) {
    throw new DataEncryptionError(`${source} must be 32 random bytes in base64 or hex. ${GENERATE_HINT}`);
  }
  return key;
}

/**
 * Find the master key: an explicit value (tests), DATA_ENCRYPTION_KEY, or the file
 * named by DATA_ENCRYPTION_KEY_FILE. In production one of them is required.
 * Outside production a key file next to the database is created and reused, so
 * development data survives restarts; an in-memory database gets a random key.
 */
export function resolveMasterKey({
  value,
  env = process.env,
  dbPath,
  production = env.NODE_ENV === 'production',
  log = logger
} = {}) {
  if (value) return Buffer.isBuffer(value) ? value : parseMasterKey(value);
  if (env.DATA_ENCRYPTION_KEY) return parseMasterKey(env.DATA_ENCRYPTION_KEY);
  if (env.DATA_ENCRYPTION_KEY_FILE) {
    let content;
    try {
      content = fs.readFileSync(env.DATA_ENCRYPTION_KEY_FILE, 'utf8');
    } catch (err) {
      throw new DataEncryptionError(`DATA_ENCRYPTION_KEY_FILE could not be read: ${err.message}`);
    }
    return parseMasterKey(content, 'DATA_ENCRYPTION_KEY_FILE');
  }
  if (production) {
    throw new DataEncryptionError(
      `DATA_ENCRYPTION_KEY (or DATA_ENCRYPTION_KEY_FILE) is not set. It encrypts all portfolio data. ${GENERATE_HINT}`
    );
  }
  if (!dbPath || dbPath === ':memory:') return crypto.randomBytes(KEY_BYTES);

  const file = path.join(path.dirname(dbPath), DEV_KEY_FILENAME);
  if (fs.existsSync(file)) return parseMasterKey(fs.readFileSync(file, 'utf8'), file);
  const key = crypto.randomBytes(KEY_BYTES);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, key.toString('base64') + '\n', { mode: 0o600 });
  log.warn(`DATA_ENCRYPTION_KEY is not set: created a development key in ${file}. Set DATA_ENCRYPTION_KEY in production.`);
  return key;
}

const keyCheckValue = (masterKey) =>
  crypto.createHmac('sha256', masterKey).update('wealth-deck/master-key-check/v1').digest('base64');

/**
 * Remember a fingerprint of the master key in the database and refuse a different
 * key later, so a typo in the environment stops the app instead of locking users out.
 */
export function assertMasterKeyMatches(db, masterKey) {
  const expected = keyCheckValue(masterKey);
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY_CHECK_SETTING);
  if (!row) {
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(KEY_CHECK_SETTING, expected);
    return;
  }
  const a = Buffer.from(row.value);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new DataEncryptionError(
      'DATA_ENCRYPTION_KEY does not match the key this database was encrypted with. ' +
      'Use the original key; with a different key the stored portfolios cannot be read.'
    );
  }
}

function seal(key, plaintext, aad) {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
}

function open(key, sealedBase64, aad) {
  const bytes = Buffer.from(sealedBase64, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(0, IV_BYTES));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  try {
    return Buffer.concat([decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]);
  } catch {
    throw new DataEncryptionError('Stored data could not be decrypted (wrong key or modified data).');
  }
}

// The user id is part of the authenticated data, so encrypted rows cannot be
// moved to another user without decryption failing.
const keyAad = (userId) => `wealth-deck/user-key/v1/${userId}`;
const dataAad = (userId) => `wealth-deck/portfolio/v1/${userId}`;
const totpAad = (userId) => `wealth-deck/totp-secret/v1/${userId}`;

export function createDataEncryption(masterKey) {
  if (!Buffer.isBuffer(masterKey) || masterKey.length !== KEY_BYTES) {
    throw new DataEncryptionError('The master key must be 32 bytes.');
  }
  return {
    /** A new random data key for a user, returned wrapped (for storage) and plain (for use). */
    newUserKey(userId) {
      const dataKey = crypto.randomBytes(KEY_BYTES);
      return { dataKey, wrappedKey: seal(masterKey, dataKey, keyAad(userId)) };
    },
    unwrapUserKey(userId, wrappedKey) {
      return open(masterKey, wrappedKey, keyAad(userId));
    },
    encryptJson(userId, dataKey, value) {
      return seal(dataKey, zlib.gzipSync(Buffer.from(JSON.stringify(value))), dataAad(userId));
    },
    decryptJson(userId, dataKey, ciphertext) {
      return JSON.parse(zlib.gunzipSync(open(dataKey, ciphertext, dataAad(userId))).toString('utf8'));
    },
    /** TOTP secrets (#76) are sealed with the master key and bound to the user id. */
    encryptTotpSecret(userId, secret) {
      return seal(masterKey, secret, totpAad(userId));
    },
    decryptTotpSecret(userId, sealed) {
      return open(masterKey, sealed, totpAad(userId));
    }
  };
}
