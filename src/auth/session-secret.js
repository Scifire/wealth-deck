import crypto from 'node:crypto';

/**
 * SESSION_SECRET signs the session cookies. Anyone who knows it can sign in as any
 * user, so known example values and short secrets are refused (#33).
 */
export const MIN_SESSION_SECRET_LENGTH = 32;

export const KNOWN_PLACEHOLDER_SECRETS = [
  'change-this-to-a-long-random-secret-string',
  'dev-secret-change-in-production',
  'replace-with-a-long-random-secret',
  'change-me',
  'changeme',
  'secret'
];

export class SessionSecretError extends Error {}

/**
 * Returns the secret to use. In production a missing, short or placeholder secret
 * stops the app. Elsewhere (development, tests) a missing secret becomes a random
 * one and a short one is accepted; placeholders are always refused.
 */
export function resolveSessionSecret(value, { production = process.env.NODE_ENV === 'production' } = {}) {
  const secret = value == null ? '' : String(value);
  if (!secret) {
    if (production) {
      throw new SessionSecretError(
        'SESSION_SECRET is not set. Generate one with: openssl rand -hex 32'
      );
    }
    return crypto.randomBytes(32).toString('hex');
  }
  if (KNOWN_PLACEHOLDER_SECRETS.includes(secret.trim().toLowerCase())) {
    throw new SessionSecretError(
      'SESSION_SECRET is still the example value. Generate a new one with: openssl rand -hex 32'
    );
  }
  if (production && secret.length < MIN_SESSION_SECRET_LENGTH) {
    throw new SessionSecretError(
      `SESSION_SECRET must be at least ${MIN_SESSION_SECRET_LENGTH} characters. Generate one with: openssl rand -hex 32`
    );
  }
  return secret;
}
