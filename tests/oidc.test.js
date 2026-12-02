import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { readAuthConfig } from '../src/auth/auth-config.js';
import { ensureInitialAdmin } from '../src/auth/initial-admin.js';

const ISSUER = 'https://id.example.com';
const REDIRECT_URI = 'https://wealth.example.com/api/auth/oidc/callback';

function settings(overrides = {}) {
  return {
    issuerUrl: ISSUER,
    clientId: 'wealth-deck',
    clientSecret: null,
    redirectUri: REDIRECT_URI,
    scopes: 'openid profile email groups',
    providerName: 'PocketID',
    autoRegister: true,
    adminGroup: null,
    ...overrides
  };
}

/** Stand-in for src/auth/oidc-client.js; `claims` is what the IdP "returns". */
function fakeOidcClient() {
  const fake = {
    providerName: 'PocketID',
    claims: null,
    callbackUrls: [],
    warmUp: async () => true,
    getAuthorizationRequest: async () => ({
      url: `${ISSUER}/authorize?client_id=wealth-deck&state=state-1`,
      state: 'state-1',
      nonce: 'nonce-1',
      codeVerifier: 'verifier-1'
    }),
    handleCallback: vi.fn(async (url, checks) => {
      fake.callbackUrls.push(url.href);
      expect(checks).toMatchObject({ state: 'state-1', nonce: 'nonce-1', codeVerifier: 'verifier-1' });
      if (fake.claims instanceof Error) throw fake.claims;
      return { iss: ISSUER, ...fake.claims };
    })
  };
  return fake;
}

function newApp({ oidc = settings(), localLogin = true, oidcClient = fakeOidcClient(), ...rest } = {}) {
  const app = createApp({
    dbPath: ':memory:',
    sessionSecret: 'test-secret-key-123456',
    cookieSecure: false,
    oidc,
    localLogin,
    oidcClient,
    ...rest
  });
  return { app, oidcClient, db: app.locals.db };
}

async function oidcLogin(app, oidcClient, claims) {
  oidcClient.claims = claims;
  const agent = request.agent(app);
  const start = await agent.get('/api/auth/oidc/login');
  expect(start.status).toBe(302);
  const callback = await agent.get('/api/auth/oidc/callback?code=abc&state=state-1');
  const status = await agent.get('/api/auth/status');
  return { agent, callback, user: status.body.user };
}

describe('OIDC login (#1)', () => {
  it('reports the available login methods', async () => {
    const { app } = newApp();
    const res = await request(app).get('/api/auth/status');
    expect(res.body.authMethods).toEqual({ local: true, oidc: { name: 'PocketID' } });

    const plain = createApp({ dbPath: ':memory:', sessionSecret: 'x'.repeat(20), oidc: null, localLogin: true });
    const res2 = await request(plain).get('/api/auth/status');
    expect(res2.body.authMethods).toEqual({ local: true, oidc: null });
    const disabled = await request(plain).get('/api/auth/oidc/login');
    expect(disabled.status).toBe(404);
    expect(disabled.body.code).toBe('OIDC_DISABLED');
  });

  it('redirects to the provider and keeps the flow in a short-lived httpOnly cookie', async () => {
    const { app } = newApp();
    const res = await request(app).get('/api/auth/oidc/login');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${ISSUER}/authorize?client_id=wealth-deck&state=state-1`);
    const cookie = res.headers['set-cookie'].find(c => c.startsWith('wealth_deck_oidc='));
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Path=\/api\/auth\/oidc/);
    expect(cookie).toMatch(/SameSite=Lax/);
  });

  it('redirects with an error code when the provider cannot be reached', async () => {
    const oidcClient = fakeOidcClient();
    oidcClient.getAuthorizationRequest = async () => { throw new Error('ECONNREFUSED'); };
    const { app } = newApp({ oidcClient });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await request(app).get('/api/auth/oidc/login');
    errorSpy.mockRestore();
    expect(res.headers.location).toBe('/?login_error=OIDC_UNAVAILABLE');
  });

  it('rejects callbacks without a flow cookie, with a wrong state, or with a provider error', async () => {
    const { app, oidcClient } = newApp();
    const noCookie = await request(app).get('/api/auth/oidc/callback?code=abc&state=state-1');
    expect(noCookie.headers.location).toBe('/?login_error=OIDC_SESSION_EXPIRED');

    const agent = request.agent(app);
    await agent.get('/api/auth/oidc/login');
    const wrongState = await agent.get('/api/auth/oidc/callback?code=abc&state=evil');
    expect(wrongState.headers.location).toBe('/?login_error=OIDC_STATE_MISMATCH');

    await agent.get('/api/auth/oidc/login');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const denied = await agent.get('/api/auth/oidc/callback?error=access_denied&state=state-1');
    warnSpy.mockRestore();
    expect(denied.headers.location).toBe('/?login_error=OIDC_ACCESS_DENIED');
    expect(oidcClient.handleCallback).not.toHaveBeenCalled();
  });

  it('redirects with OIDC_FAILED when the token exchange fails', async () => {
    const { app, oidcClient } = newApp();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { callback, user } = await oidcLogin(app, oidcClient, new Error('invalid_grant'));
    errorSpy.mockRestore();
    expect(callback.headers.location).toBe('/?login_error=OIDC_FAILED');
    expect(user).toBeNull();
  });

  it('creates a user on first login (first user is admin) and reuses it afterwards', async () => {
    const { app, oidcClient, db } = newApp();
    const claims = { sub: 'sub-alex', preferred_username: 'alex', name: 'Alex', email: 'alex@example.com', email_verified: true };

    const first = await oidcLogin(app, oidcClient, claims);
    expect(first.callback.status).toBe(302);
    expect(first.callback.headers.location).toBe('/');
    expect(first.user).toMatchObject({ username: 'alex', display_name: 'Alex', email: 'alex@example.com', role: 'admin', has_password: false });
    // The code is validated against the configured redirect URI, not the request host
    expect(oidcClient.callbackUrls[0]).toBe(`${REDIRECT_URI}?code=abc&state=state-1`);

    const again = await oidcLogin(app, oidcClient, { ...claims, preferred_username: 'renamed' });
    expect(again.user.id).toBe(first.user.id);
    expect(db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt).toBe(1);

    // The session works for the API
    const portfolio = await again.agent.get('/api/portfolio');
    expect(portfolio.body).toMatchObject({ doc: null, revision: 0 });

    const second = await oidcLogin(app, oidcClient, { sub: 'sub-anna', preferred_username: 'alex', email: 'anna@example.com', email_verified: true });
    expect(second.user).toMatchObject({ username: 'alex-2', role: 'user' });
  });

  it('never takes over an account with a password by email by default (#34)', async () => {
    const { app, oidcClient, db } = newApp();
    ensureInitialAdmin(db, { username: 'admin', password: 'password123', email: 'Alex@Example.com' });
    const adminId = db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id;

    const unverified = await oidcLogin(app, oidcClient, { sub: 'sub-x', preferred_username: 'mallory', email: 'alex@example.com', email_verified: false });
    expect(unverified.user.id).not.toBe(adminId);
    expect(unverified.user.email).toBeNull(); // email already taken, not copied

    // Someone who set the admin's email at the IdP gets a separate, normal account
    const spoofed = await oidcLogin(app, oidcClient, { sub: 'sub-eve', preferred_username: 'eve', email: 'alex@example.com', email_verified: true });
    expect(spoofed.user.id).not.toBe(adminId);
    expect(spoofed.user.role).toBe('user');
    expect(db.prepare('SELECT COUNT(*) AS n FROM user_identities WHERE user_id = ?').get(adminId).n).toBe(0);
  });

  it('links an account with a password by email only with OIDC_LINK_BY_EMAIL=all', async () => {
    const { app, oidcClient, db } = newApp({ oidc: settings({ linkByEmail: 'all' }) });
    ensureInitialAdmin(db, { username: 'admin', password: 'password123', email: 'Alex@Example.com' });
    const adminId = db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id;

    const verified = await oidcLogin(app, oidcClient, { sub: 'sub-alex', preferred_username: 'alex', email: 'alex@example.com', email_verified: true });
    expect(verified.user).toMatchObject({ id: adminId, username: 'admin', role: 'admin', has_password: true, oidc_linked: true });

    // Password login still works for the linked account
    const local = await request(app).post('/api/auth/login').send({ identifier: 'admin', password: 'password123' });
    expect(local.status).toBe(200);
  });

  it('never links by email with OIDC_LINK_BY_EMAIL=off', async () => {
    const { app, oidcClient, db } = newApp({ oidc: settings({ linkByEmail: 'off' }) });
    db.prepare("INSERT INTO users (username, email, display_name, role) VALUES ('anna', 'anna@example.com', 'Anna', 'user')").run();
    const anna = await oidcLogin(app, oidcClient, { sub: 'anna-sub', preferred_username: 'anna', email: 'anna@example.com', email_verified: true });
    expect(anna.user.username).not.toBe('anna');
  });

  it('links the login to the signed-in account from the profile (#34)', async () => {
    const { app, oidcClient, db } = newApp();
    ensureInitialAdmin(db, { username: 'admin', password: 'password123', email: 'alex@example.com' });
    const adminId = db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id;

    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ identifier: 'admin', password: 'password123' }).expect(200);
    oidcClient.claims = { sub: 'sub-alex', email: 'other@example.com' };
    await agent.get('/api/auth/oidc/login?link=1').expect(302);
    const callback = await agent.get('/api/auth/oidc/callback?code=abc&state=state-1');
    expect(callback.headers.location).toBe('/?oidc_linked=1');
    expect((await agent.get('/api/auth/status')).body.user).toMatchObject({ id: adminId, oidc_linked: true });

    // From now on the OIDC login signs in to the admin account
    const viaOidc = await oidcLogin(app, oidcClient, { sub: 'sub-alex' });
    expect(viaOidc.user.id).toBe(adminId);

    // The same OIDC login cannot be linked to a second account
    db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('anna', 'Anna', ?, 'user')")
      .run(db.prepare('SELECT password_hash FROM users WHERE id = ?').get(adminId).password_hash);
    const anna = request.agent(app);
    await anna.post('/api/auth/login').send({ identifier: 'anna', password: 'password123' }).expect(200);
    await anna.get('/api/auth/oidc/login?link=1');
    const taken = await anna.get('/api/auth/oidc/callback?code=abc&state=state-1');
    expect(taken.headers.location).toBe('/?login_error=OIDC_ALREADY_LINKED');
  });

  it('does not finish a link when the signed-in user changed in between', async () => {
    const { app, oidcClient, db } = newApp();
    ensureInitialAdmin(db, { username: 'admin', password: 'password123' });
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ identifier: 'admin', password: 'password123' }).expect(200);
    oidcClient.claims = { sub: 'sub-alex' };
    await agent.get('/api/auth/oidc/login?link=1');
    await agent.post('/api/auth/logout');
    const callback = await agent.get('/api/auth/oidc/callback?code=abc&state=state-1');
    expect(callback.headers.location).toBe('/?login_error=OIDC_SESSION_EXPIRED');
    expect(db.prepare('SELECT COUNT(*) AS n FROM user_identities').get().n).toBe(0);
  });

  it('only creates users automatically when OIDC_AUTO_REGISTER is on (except the very first user)', async () => {
    const { app, oidcClient } = newApp({ oidc: settings({ autoRegister: false }) });
    const first = await oidcLogin(app, oidcClient, { sub: 'a', preferred_username: 'first' });
    expect(first.user).toMatchObject({ username: 'first', role: 'admin' });

    const other = await oidcLogin(app, oidcClient, { sub: 'b', preferred_username: 'other' });
    expect(other.callback.headers.location).toBe('/?login_error=OIDC_NOT_ALLOWED');
    expect(other.user).toBeNull();
  });

  it('syncs the admin role from OIDC_ADMIN_GROUP but never demotes the last admin', async () => {
    const { app, oidcClient } = newApp({ oidc: settings({ adminGroup: 'wealth-admins' }) });
    const anna = await oidcLogin(app, oidcClient, { sub: 'anna', preferred_username: 'anna', groups: ['family'] });
    expect(anna.user.role).toBe('user');

    const alex = await oidcLogin(app, oidcClient, { sub: 'alex', preferred_username: 'alex', groups: ['wealth-admins'] });
    expect(alex.user.role).toBe('admin');

    const annaPromoted = await oidcLogin(app, oidcClient, { sub: 'anna', groups: ['wealth-admins'] });
    expect(annaPromoted.user.role).toBe('admin');

    const alexDemoted = await oidcLogin(app, oidcClient, { sub: 'alex', groups: [] });
    expect(alexDemoted.user.role).toBe('user');

    // Anna is now the only admin and keeps the role even without the group
    const annaLast = await oidcLogin(app, oidcClient, { sub: 'anna', groups: [] });
    expect(annaLast.user.role).toBe('admin');
  });
});

describe('LOCAL_LOGIN=false (#1)', () => {
  it('blocks password login, registration and password change', async () => {
    const { app, oidcClient } = newApp({ localLogin: false, allowRegistration: true });
    const status = await request(app).get('/api/auth/status');
    expect(status.body.authMethods.local).toBe(false);
    expect(status.body.allowRegistration).toBe(false);

    for (const [url, body] of [
      ['/api/auth/login', { identifier: 'x', password: 'password123' }],
      ['/api/auth/register', { username: 'xyz', password: 'password123' }],
      ['/api/auth/password', { currentPassword: 'a', newPassword: 'password123' }]
    ]) {
      const res = await request(app).post(url).send(body);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('LOCAL_LOGIN_DISABLED');
    }

    // OIDC still works, and admins can create password-less accounts linked by email
    const { agent, user } = await oidcLogin(app, oidcClient, { sub: 'p', preferred_username: 'alex' });
    expect(user.role).toBe('admin');
    const missingEmail = await agent.post('/api/admin/users').send({ username: 'anna' });
    expect(missingEmail.body.code).toBe('EMAIL_REQUIRED');
    const created = await agent.post('/api/admin/users').send({ username: 'anna', email: 'anna@example.com' });
    expect(created.status).toBe(201);
    const list = await agent.get('/api/admin/users');
    expect(list.body.users.find(u => u.username === 'anna')).toMatchObject({ has_password: false, oidc_linked: false });
    expect(list.body.users.find(u => u.username === 'alex')).toMatchObject({ has_password: false, oidc_linked: true });

    const anna = await oidcLogin(app, oidcClient, { sub: 'anna-sub', email: 'anna@example.com', email_verified: true });
    expect(anna.user.username).toBe('anna');
  });

  it('refuses to start without OIDC', () => {
    expect(() => createApp({ dbPath: ':memory:', localLogin: false, oidc: null }))
      .toThrow(/LOCAL_LOGIN=false requires OIDC/);
  });
});

describe('auth configuration from the environment (#1)', () => {
  it('is local-only by default', () => {
    expect(readAuthConfig({})).toEqual({ localLogin: true, oidc: null });
  });

  it('reads the OIDC settings and derives the redirect URI from DOMAIN', () => {
    const config = readAuthConfig({
      OIDC_ISSUER_URL: ISSUER,
      OIDC_CLIENT_ID: 'wealth-deck',
      OIDC_CLIENT_SECRET: 'secret',
      DOMAIN: 'wealth.example.com',
      OIDC_AUTO_REGISTER: 'false',
      OIDC_ADMIN_GROUP: 'wealth-admins',
      LOCAL_LOGIN: 'false'
    });
    expect(config).toEqual({
      localLogin: false,
      oidc: {
        issuerUrl: ISSUER,
        clientId: 'wealth-deck',
        clientSecret: 'secret',
        redirectUri: REDIRECT_URI,
        scopes: 'openid profile email',
        providerName: 'PocketID',
        autoRegister: false,
        adminGroup: 'wealth-admins',
        linkByEmail: 'passwordless'
      }
    });
  });

  it('rejects incomplete or unsafe setups', () => {
    expect(() => readAuthConfig({ LOCAL_LOGIN: 'false' })).toThrow(/requires OIDC/);
    expect(() => readAuthConfig({ OIDC_ISSUER_URL: ISSUER, DOMAIN: 'x.example.com' })).toThrow(/OIDC_CLIENT_ID/);
    expect(() => readAuthConfig({ OIDC_ISSUER_URL: ISSUER, OIDC_CLIENT_ID: 'c' })).toThrow(/OIDC_REDIRECT_URI/);
    expect(() => readAuthConfig({ OIDC_ISSUER_URL: 'not a url', OIDC_CLIENT_ID: 'c', DOMAIN: 'x' })).toThrow(/not a valid URL/);
    expect(() => readAuthConfig({ OIDC_ISSUER_URL: ISSUER, OIDC_CLIENT_ID: 'c', DOMAIN: 'x', OIDC_SCOPES: 'profile' })).toThrow(/openid/);
    expect(() => readAuthConfig({ LOCAL_LOGIN: 'maybe' })).toThrow(/Invalid boolean/);
    expect(() => readAuthConfig({ OIDC_ISSUER_URL: ISSUER, OIDC_CLIENT_ID: 'c', DOMAIN: 'x', OIDC_LINK_BY_EMAIL: 'yes' }))
      .toThrow(/OIDC_LINK_BY_EMAIL/);
  });
});
