import crypto from 'node:crypto';

/**
 * TOTP (RFC 6238, HMAC-SHA1, 6 digits, 30 s) as used by common authenticator
 * apps, plus one-time recovery codes (#76). No external dependency.
 */

export const TOTP_DIGITS = 6;
export const TOTP_PERIOD = 30;
export const TOTP_SECRET_BYTES = 20;
export const RECOVERY_CODE_COUNT = 10;

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text) {
  const clean = String(text).toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = BASE32.indexOf(ch);
    if (idx === -1) throw new Error('Invalid base32 character.');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecret() {
  return crypto.randomBytes(TOTP_SECRET_BYTES);
}

export const timeStep = (nowMs = Date.now()) => Math.floor(nowMs / 1000 / TOTP_PERIOD);

/** The code for a given time step (RFC 4226 dynamic truncation). */
export function totpCode(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = crypto.createHmac('sha1', secret).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary = hmac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

/**
 * Checks a code against the current step and one step either side (clock drift).
 * A step at or before lastUsedStep is refused, so a code works only once.
 * Returns the matching step, or null.
 */
export function verifyTotp(secret, code, { nowMs = Date.now(), lastUsedStep = -1, window = 1 } = {}) {
  const clean = String(code ?? '').replace(/\s/g, '');
  if (!new RegExp(`^\\d{${TOTP_DIGITS}}$`).test(clean)) return null;
  const current = timeStep(nowMs);
  let match = null;
  // Every candidate is compared, so timing does not reveal which step matched.
  for (let step = current - window; step <= current + window; step += 1) {
    const expected = Buffer.from(totpCode(secret, step));
    if (crypto.timingSafeEqual(expected, Buffer.from(clean)) && step > lastUsedStep && match === null) {
      match = step;
    }
  }
  return match;
}

/** otpauth:// URI read by authenticator apps from the QR code. */
export function otpauthUri(secret, { issuer, account }) {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const params = new URLSearchParams({
    secret: base32Encode(secret),
    issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD)
  });
  return `otpauth://totp/${label}?${params}`;
}

// Recovery codes: 10 characters from an alphabet without look-alikes (~50 bits),
// shown as xxxxx-xxxxx. Only a hash is stored.
const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT) {
  return Array.from({ length: count }, () => {
    let code = '';
    for (let i = 0; i < 10; i += 1) code += RECOVERY_ALPHABET[crypto.randomInt(RECOVERY_ALPHABET.length)];
    return `${code.slice(0, 5)}-${code.slice(5)}`;
  });
}

export const normalizeRecoveryCode = (code) => String(code ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

export function hashRecoveryCode(userId, code) {
  return crypto.createHash('sha256')
    .update(`wealth-deck/recovery-code/v1/${userId}/${normalizeRecoveryCode(code)}`)
    .digest('hex');
}

/** True when the input looks like an authenticator code rather than a recovery code. */
export const looksLikeTotp = (code) => /^\d{6}$/.test(String(code ?? '').replace(/\s/g, ''));
