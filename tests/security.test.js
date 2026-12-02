import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { ensureInitialAdmin } from '../src/auth/initial-admin.js';
import { hashPassword, parseCookies, signSessionToken, verifyPassword } from '../src/auth/crypto.js';
import { createLoginLimiter } from '../src/auth/login-limiter.js';
import { resolveSessionSecret } from '../src/auth/session-secret.js';
import { SESSION_COOKIE_NAME } from '../src/middleware/auth.js';

const SECRET = 'test-secret-key-123456';

function newApp(options = {}) {
  const app = createApp({ dbPath: ':memory:', sessionSecret: SECRET, cookieSecure: false, ...options });
  ensureInitialAdmin(app.locals.db, { username: 'admin', password: 'password123' });
  return app;
}

async function signIn(app, password = 'password123') {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').send({ identifier: 'admin', password });
  return { agent, res };
}

describe('SESSION_SECRET (#33)', () => {
  it('refuses the example placeholders everywhere', () => {
    for (const value of ['change-this-to-a-long-random-secret-string', 'dev-secret-change-in-production']) {
      expect(() => resolveSessionSecret(value, { production: false })).toThrow(/example value/);
      expect(() => createApp({ dbPath: ':memory:', sessionSecret: value })).toThrow(/example value/);
    }
  });

  it('requires a long secret in production', () => {
    expect(() => resolveSessionSecret('', { production: true })).toThrow(/not set/);
    expect(() => resolveSessionSecret('short-secret', { production: true })).toThrow(/at least 32/);
    const strong = 'a'.repeat(64);
    expect(resolveSessionSecret(strong, { production: true })).toBe(strong);
  });

  it('falls back to a random secret outside production', () => {
    const a = resolveSessionSecret(undefined, { production: false });
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(resolveSessionSecret(undefined, { production: false })).not.toBe(a);
  });
});

describe('session cookie (#37)', () => {
  it('is Secure by default and only plain with ALLOW_HTTP', async () => {
    const secure = createApp({ dbPath: ':memory:', sessionSecret: SECRET });
    ensureInitialAdmin(secure.locals.db, { username: 'admin', password: 'password123' });
    const res = await request(secure).post('/api/auth/login').send({ identifier: 'admin', password: 'password123' });
    expect(res.headers['set-cookie'][0]).toMatch(/; Secure/);

    const http = createApp({ dbPath: ':memory:', sessionSecret: SECRET, allowHttp: true });
    ensureInitialAdmin(http.locals.db, { username: 'admin', password: 'password123' });
    const plain = await request(http).post('/api/auth/login').send({ identifier: 'admin', password: 'password123' });
    expect(plain.headers['set-cookie'][0]).not.toMatch(/; Secure/);
  });

  it('ignores a malformed cookie instead of failing with 500', async () => {
    expect(parseCookies('a=%E0%A4%A; b=ok')).toEqual({ b: 'ok' });
    const res = await request(newApp()).get('/api/auth/status').set('Cookie', `${SESSION_COOKIE_NAME}=%E0%A4%A`);
    expect(res.status).toBe(200);
    expect(res.body.user).toBeNull();
  });
});

describe('login brute-force protection (#35)', () => {
  it('hashes and verifies asynchronously, also for unknown users', async () => {
    const hash = await hashPassword('password123');
    expect(await verifyPassword('password123', hash)).toBe(true);
    expect(await verifyPassword('wrong', hash)).toBe(false);
    expect(await verifyPassword('anything', undefined)).toBe(false);
    expect(await verifyPassword('anything', 'garbage')).toBe(false);
  });

  it('blocks an account after too many failures, even across IPs', async () => {
    const app = newApp({ loginLimiter: createLoginLimiter({ windowMs: 60_000, maxPerIp: 100, maxPerAccount: 3 }) });
    for (let i = 0; i < 3; i++) {
      expect((await signIn(app, 'wrong-password')).res.status).toBe(401);
    }
    const blocked = await signIn(app);
    expect(blocked.res.status).toBe(429);
    expect(blocked.res.body.code).toBe('TOO_MANY_ATTEMPTS');
    expect(Number(blocked.res.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('blocks an IP that tries many accounts', async () => {
    const app = newApp({ loginLimiter: createLoginLimiter({ windowMs: 60_000, maxPerIp: 2, maxPerAccount: 100 }) });
    for (const name of ['a1x', 'b2x']) {
      await request(app).post('/api/auth/login').send({ identifier: name, password: 'whatever1' }).expect(401);
    }
    const res = await request(app).post('/api/auth/login').send({ identifier: 'admin', password: 'password123' });
    expect(res.status).toBe(429);
  });

  it('resets the account counter after a successful login and expires', () => {
    let now = 0;
    const limiter = createLoginLimiter({ windowMs: 1000, maxPerIp: 100, maxPerAccount: 2 }, () => now);
    limiter.recordFailure('1.1.1.1', 'Admin');
    limiter.recordFailure('2.2.2.2', 'admin');
    expect(limiter.retryAfter('3.3.3.3', 'ADMIN')).toBe(1);
    now = 1001;
    expect(limiter.retryAfter('3.3.3.3', 'admin')).toBe(0);
    limiter.recordFailure('1.1.1.1', 'admin');
    limiter.recordSuccess('admin');
    limiter.recordFailure('1.1.1.1', 'admin');
    expect(limiter.retryAfter('1.1.1.1', 'admin')).toBe(0);
  });

  it('uses the client address from the proxy only when TRUST_PROXY is set', async () => {
    const limiter = createLoginLimiter({ windowMs: 60_000, maxPerIp: 1, maxPerAccount: 100 });
    const app = newApp({ loginLimiter: limiter, trustProxy: 1 });
    await request(app).post('/api/auth/login').set('X-Forwarded-For', '10.0.0.1')
      .send({ identifier: 'x1x', password: 'whatever1' }).expect(401);
    // Another client behind the same proxy is not affected
    await request(app).post('/api/auth/login').set('X-Forwarded-For', '10.0.0.2')
      .send({ identifier: 'admin', password: 'password123' }).expect(200);
    await request(app).post('/api/auth/login').set('X-Forwarded-For', '10.0.0.1')
      .send({ identifier: 'admin', password: 'password123' }).expect(429);
  });
});

describe('revocable sessions (#36)', () => {
  it('rejects tokens without the current session version', async () => {
    const app = newApp();
    const adminId = app.locals.db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id;
    const legacy = signSessionToken({ userId: adminId, role: 'admin' }, SECRET);
    const res = await request(app).get('/api/auth/status').set('Cookie', `${SESSION_COOKIE_NAME}=${legacy}`);
    expect(res.body.user).toBeNull();
  });

  it('logs out every device with /logout-all', async () => {
    const app = newApp();
    const laptop = (await signIn(app)).agent;
    const phone = (await signIn(app)).agent;
    expect((await phone.get('/api/auth/status')).body.user.username).toBe('admin');

    await laptop.post('/api/auth/logout-all').expect(200);
    expect((await laptop.get('/api/auth/status')).body.user).toBeNull();
    expect((await phone.get('/api/auth/status')).body.user).toBeNull();
    expect((await phone.get('/api/portfolio')).status).toBe(401);
  });

  it('ends other sessions on password change but keeps the current one', async () => {
    const app = newApp();
    const laptop = (await signIn(app)).agent;
    const stolen = (await signIn(app)).agent;
    await laptop.post('/api/auth/password')
      .send({ currentPassword: 'password123', newPassword: 'new-password-456' }).expect(200);
    expect((await laptop.get('/api/auth/status')).body.user.username).toBe('admin');
    expect((await stolen.get('/api/auth/status')).body.user).toBeNull();
  });

  it('keeps a stolen cookie working after a normal logout elsewhere only until logout-all', async () => {
    const app = newApp();
    const { agent, res } = await signIn(app);
    const cookie = res.headers['set-cookie'][0].split(';')[0];
    await agent.post('/api/auth/logout');
    // A plain logout only clears this browser's cookie ...
    expect((await request(app).get('/api/auth/status').set('Cookie', cookie)).body.user).not.toBeNull();
    // ... "log out on all devices" invalidates it
    const again = (await signIn(app)).agent;
    await again.post('/api/auth/logout-all');
    expect((await request(app).get('/api/auth/status').set('Cookie', cookie)).body.user).toBeNull();
  });
});
