import crypto from 'node:crypto';
import { promisify } from 'node:util';

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
const scryptAsync = promisify(crypto.scrypt);

// Hashed once so that a login for an unknown user costs as much as a real one (#35).
const DUMMY_SALT = crypto.randomBytes(16).toString('hex');

/** Sync variant, only for the one-off initial admin at startup. */
export function hashPasswordSync(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64, SCRYPT_PARAMS).toString('hex');
  return `${salt}:${derived}`;
}

/** scrypt runs in the libuv thread pool, so logins do not block other requests (#35). */
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scryptAsync(password, salt, 64, SCRYPT_PARAMS);
  return `${salt}:${derived.toString('hex')}`;
}

/**
 * Resolves to true when the password matches. A missing or malformed hash still
 * runs scrypt, so response times do not reveal whether an account exists.
 */
export async function verifyPassword(password, storedHash) {
  const valid = typeof storedHash === 'string' && /^[0-9a-f]+:[0-9a-f]{128}$/.test(storedHash);
  const [salt, keyHex] = valid ? storedHash.split(':') : [DUMMY_SALT, '00'.repeat(64)];
  const derived = await scryptAsync(String(password), salt, 64, SCRYPT_PARAMS);
  const keyBuf = Buffer.from(keyHex, 'hex');
  return valid && keyBuf.length === derived.length && crypto.timingSafeEqual(keyBuf, derived);
}

function base64UrlEncode(input) {
  return Buffer.from(input).toString('base64url');
}

function base64UrlDecode(input) {
  return Buffer.from(input, 'base64url').toString('utf8');
}

export function signSessionToken(payload, secret, ttlSeconds = 7 * 86400) {
  const body = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds
  };
  const encoded = base64UrlEncode(JSON.stringify(body));
  const sig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token, secret) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(base64UrlDecode(encoded));
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      // Malformed percent-encoding: ignore this cookie instead of failing the request.
    }
  }
  return out;
}
