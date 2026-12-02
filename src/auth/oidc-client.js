import * as client from 'openid-client';
import { logger } from '../logger.js';

/**
 * Thin wrapper around openid-client. The routes only talk to this interface,
 * so tests can pass a fake client to createApp({ oidcClient }).
 *
 *   getAuthorizationRequest() -> { url, state, nonce, codeVerifier }
 *   handleCallback(currentUrl, { state, nonce, codeVerifier }) -> claims
 *
 * Discovery runs lazily and is retried after a failure, so an IdP that is down
 * while the app starts does not break the app.
 */
export function createOidcClient(settings, { log = logger } = {}) {
  let configPromise = null;

  function getConfig() {
    if (!configPromise) {
      const clientAuth = settings.clientSecret
        ? client.ClientSecretPost(settings.clientSecret)
        : client.None();
      const issuer = new URL(settings.issuerUrl);
      const options = issuer.protocol === 'http:'
        ? { execute: [client.allowInsecureRequests] }
        : undefined;
      configPromise = client.discovery(issuer, settings.clientId, undefined, clientAuth, options)
        .catch(err => {
          configPromise = null;
          throw err;
        });
    }
    return configPromise;
  }

  return {
    providerName: settings.providerName,

    warmUp: () => getConfig().then(() => true),

    async getAuthorizationRequest() {
      const config = await getConfig();
      const state = client.randomState();
      const nonce = client.randomNonce();
      const codeVerifier = client.randomPKCECodeVerifier();
      const codeChallenge = await client.calculatePKCECodeChallenge(codeVerifier);
      const url = client.buildAuthorizationUrl(config, {
        redirect_uri: settings.redirectUri,
        scope: settings.scopes,
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256'
      });
      return { url: url.href, state, nonce, codeVerifier };
    },

    async handleCallback(currentUrl, { state, nonce, codeVerifier }) {
      const config = await getConfig();
      const tokens = await client.authorizationCodeGrant(config, currentUrl, {
        pkceCodeVerifier: codeVerifier,
        expectedState: state,
        expectedNonce: nonce,
        idTokenExpected: true
      });
      const idClaims = tokens.claims();
      let userInfo = {};
      try {
        userInfo = await client.fetchUserInfo(config, tokens.access_token, idClaims.sub);
      } catch (err) {
        log.warn('OIDC userinfo request failed, using ID token claims only', { err });
      }
      // ID token claims win; userinfo only fills in what the ID token lacks (e.g. groups).
      return { ...userInfo, ...idClaims };
    }
  };
}
