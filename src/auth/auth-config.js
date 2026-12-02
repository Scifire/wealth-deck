/**
 * Reads the login configuration (local password login and optional OIDC, #1)
 * from environment variables. Throws on an incomplete or unsafe setup so the
 * app refuses to start instead of locking everybody out.
 */

const DEFAULT_SCOPES = 'openid profile email';
const DEFAULT_PROVIDER_NAME = 'PocketID';
// Which existing accounts an OIDC login may take over by a verified email (#34).
export const LINK_BY_EMAIL_MODES = ['passwordless', 'all', 'off'];

function readBool(value, fallback) {
  if (value == null || String(value).trim() === '') return fallback;
  const v = String(value).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(v)) return true;
  if (['false', '0', 'no', 'off'].includes(v)) return false;
  throw new Error(`Invalid boolean value "${value}".`);
}

function clean(value) {
  const v = value == null ? '' : String(value).trim();
  return v || null;
}

export function readOidcSettings(env = process.env) {
  const issuerUrl = clean(env.OIDC_ISSUER_URL);
  if (!issuerUrl) return null;

  const clientId = clean(env.OIDC_CLIENT_ID);
  if (!clientId) {
    throw new Error('OIDC_CLIENT_ID is required when OIDC_ISSUER_URL is set.');
  }

  let redirectUri = clean(env.OIDC_REDIRECT_URI);
  if (!redirectUri) {
    const domain = clean(env.DOMAIN);
    if (!domain) {
      throw new Error('Set OIDC_REDIRECT_URI (or DOMAIN) when OIDC_ISSUER_URL is set.');
    }
    redirectUri = `https://${domain}/api/auth/oidc/callback`;
  }
  for (const [name, value] of [['OIDC_ISSUER_URL', issuerUrl], ['OIDC_REDIRECT_URI', redirectUri]]) {
    try {
      new URL(value);
    } catch {
      throw new Error(`${name} is not a valid URL: ${value}`);
    }
  }

  const scopes = clean(env.OIDC_SCOPES) || DEFAULT_SCOPES;
  if (!scopes.split(/\s+/).includes('openid')) {
    throw new Error('OIDC_SCOPES must include "openid".');
  }

  return {
    issuerUrl,
    clientId,
    clientSecret: clean(env.OIDC_CLIENT_SECRET),
    redirectUri,
    scopes,
    providerName: clean(env.OIDC_PROVIDER_NAME) || DEFAULT_PROVIDER_NAME,
    autoRegister: readBool(env.OIDC_AUTO_REGISTER, true),
    adminGroup: clean(env.OIDC_ADMIN_GROUP),
    linkByEmail: readLinkByEmail(env.OIDC_LINK_BY_EMAIL)
  };
}

function readLinkByEmail(value) {
  const v = clean(value)?.toLowerCase() || 'passwordless';
  if (!LINK_BY_EMAIL_MODES.includes(v)) {
    throw new Error(`OIDC_LINK_BY_EMAIL must be one of ${LINK_BY_EMAIL_MODES.join(', ')}.`);
  }
  return v;
}

export function readAuthConfig(env = process.env) {
  const oidc = readOidcSettings(env);
  const localLogin = readBool(env.LOCAL_LOGIN, true);
  assertLoginPossible({ localLogin, oidc });
  return { localLogin, oidc };
}

export function assertLoginPossible({ localLogin, oidc }) {
  if (!localLogin && !oidc) {
    throw new Error('LOCAL_LOGIN=false requires OIDC to be configured (OIDC_ISSUER_URL, OIDC_CLIENT_ID).');
  }
}
