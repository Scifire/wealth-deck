import { Router } from 'express';
import { parseCookies, signSessionToken, verifySessionToken } from '../auth/crypto.js';
import { linkOidcIdentity, OidcLoginError, resolveOidcUser } from '../auth/oidc-users.js';
import { sendError } from '../http-errors.js';
import { startSession } from '../middleware/auth.js';
import { audit } from '../logger.js';

export const OIDC_COOKIE_NAME = 'wealth_deck_oidc';
const OIDC_COOKIE_PATH = '/api/auth/oidc';
const OIDC_FLOW_TTL_SECONDS = 10 * 60;

function redirectWithError(res, code) {
  res.redirect(302, `/?login_error=${encodeURIComponent(code)}`);
}

/**
 * OIDC login (#1): /login starts the authorization code flow with PKCE, /callback
 * finishes it and sets the normal session cookie. Browser-facing errors are
 * redirects to /?login_error=<CODE>, never JSON.
 */
export function createOidcRouter(db, { oidcClient, settings, sessionSecret, cookieSecure }) {
  const router = Router();
  const flowCookieOptions = {
    httpOnly: true,
    sameSite: 'lax',
    secure: Boolean(cookieSecure),
    path: OIDC_COOKIE_PATH
  };

  router.use((_req, res, next) => {
    if (!oidcClient) {
      return sendError(res, 404, 'OIDC_DISABLED', 'OIDC login is not configured.');
    }
    return next();
  });

  // /login?link=1 while signed in links the login to the current account (#34).
  router.get('/login', async (req, res) => {
    const linkUserId = req.query.link === '1' && req.user ? req.user.id : undefined;
    let request;
    try {
      request = await oidcClient.getAuthorizationRequest();
    } catch (err) {
      req.log.error('OIDC login could not start', { err });
      return redirectWithError(res, 'OIDC_UNAVAILABLE');
    }
    const { url, state, nonce, codeVerifier } = request;
    const flowToken = signSessionToken({ state, nonce, codeVerifier, linkUserId }, sessionSecret, OIDC_FLOW_TTL_SECONDS);
    res.cookie(OIDC_COOKIE_NAME, flowToken, { ...flowCookieOptions, maxAge: OIDC_FLOW_TTL_SECONDS * 1000 });
    return res.redirect(302, url);
  });

  router.get('/callback', async (req, res) => {
    const flow = verifySessionToken(parseCookies(req.headers.cookie)[OIDC_COOKIE_NAME], sessionSecret);
    res.clearCookie(OIDC_COOKIE_NAME, flowCookieOptions);

    if (!flow?.state || !flow.nonce || !flow.codeVerifier) {
      return redirectWithError(res, 'OIDC_SESSION_EXPIRED');
    }
    if (req.query.error) {
      audit(req, 'warn', 'oidc.login.provider_error', { error: String(req.query.error) });
      return redirectWithError(res, req.query.error === 'access_denied' ? 'OIDC_ACCESS_DENIED' : 'OIDC_FAILED');
    }
    if (req.query.state !== flow.state) {
      audit(req, 'warn', 'oidc.login.state_mismatch');
      return redirectWithError(res, 'OIDC_STATE_MISMATCH');
    }

    // Validate against the configured redirect URI, not the Host header behind the proxy.
    const currentUrl = new URL(settings.redirectUri);
    const queryIndex = req.originalUrl.indexOf('?');
    currentUrl.search = queryIndex === -1 ? '' : req.originalUrl.slice(queryIndex);

    try {
      const claims = await oidcClient.handleCallback(currentUrl, flow);
      if (flow.linkUserId != null) {
        // Only the same signed-in user who started the link may finish it.
        if (req.user?.id !== flow.linkUserId) return redirectWithError(res, 'OIDC_SESSION_EXPIRED');
        linkOidcIdentity(db, req.user.id, claims);
        audit(req, 'info', 'oidc.linked');
        return res.redirect(302, '/?oidc_linked=1');
      }
      const user = resolveOidcUser(db, claims, {
        autoRegister: settings.autoRegister,
        adminGroup: settings.adminGroup,
        linkByEmail: settings.linkByEmail
      });
      startSession(res, db, user.id, { sessionSecret, cookieSecure });
      audit(req, 'info', 'oidc.login.success', { userId: user.id });
      return res.redirect(302, '/');
    } catch (err) {
      if (err instanceof OidcLoginError) {
        audit(req, 'warn', 'oidc.login.denied', { reason: err.code });
        return redirectWithError(res, err.code);
      }
      req.log.error('OIDC login failed', { err });
      return redirectWithError(res, 'OIDC_FAILED');
    }
  });

  return router;
}
