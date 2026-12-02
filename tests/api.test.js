import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { ensureInitialAdmin } from '../src/auth/initial-admin.js';

describe('Multi-user Wealth Deck API', () => {
  let app;

  beforeEach(() => {
    app = createApp({
      dbPath: ':memory:',
      sessionSecret: 'test-secret-key-123456',
      allowRegistration: true,
      cookieSecure: false
    });
  });

  it('returns health status', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.version).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('allows HTTP only when explicitly configured', async () => {
    const httpApp = createApp({
      dbPath: ':memory:',
      sessionSecret: 'test-secret-key-123456',
      allowRegistration: true,
      cookieSecure: false,
      allowHttp: true
    });

    const res = await request(httpApp).get('/');
    expect(res.status).toBe(200);
    expect(res.headers['strict-transport-security']).toBeUndefined();

    const csp = res.headers['content-security-policy'];
    expect(csp).not.toContain('upgrade-insecure-requests');
  });

  it('uses HTTPS security headers by default', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.headers['strict-transport-security']).toContain('max-age');

    const csp = res.headers['content-security-policy'];
    expect(csp).toContain('upgrade-insecure-requests');
  });

  it('blocks unauthenticated access to portfolio and admin endpoints', async () => {
    const r1 = await request(app).get('/api/portfolio');
    expect(r1.status).toBe(401);
    expect(r1.body.code).toBe('AUTH_REQUIRED');
    const r2 = await request(app).get('/api/admin/users');
    expect(r2.status).toBe(401);
  });

  it('registers users with the user role', async () => {
    const agentA = request.agent(app);
    const agentB = request.agent(app);

    const regA = await agentA.post('/api/auth/register').send({
      username: 'alex',
      displayName: 'Alex',
      email: 'alex@example.com',
      password: 'password123'
    });
    expect(regA.status).toBe(201);
    expect(regA.body.user.role).toBe('user');

    const regB = await agentB.post('/api/auth/register').send({
      username: 'anna',
      displayName: 'Anna',
      password: 'password123'
    });
    expect(regB.status).toBe(201);
    expect(regB.body.user.role).toBe('user');
  });

  it('enforces admin registration toggle, user management, and password change', async () => {
    const admin = request.agent(app);
    const user = request.agent(app);

    ensureInitialAdmin(app.locals.db, { username: 'admin1', password: 'password123' });
    const adminLogin = await admin.post('/api/auth/login').send({ identifier: 'admin1', password: 'password123' });
    expect(adminLogin.body.user.role).toBe('admin');
    await user.post('/api/auth/register').send({ username: 'user1', password: 'password123' });

    // Non-admin blocked from admin endpoints
    const forbid = await user.get('/api/admin/users');
    expect(forbid.status).toBe(403);

    // Admin disables public registration
    const toggle = await admin.patch('/api/admin/settings').send({ allowRegistration: false });
    expect(toggle.status).toBe(200);
    expect(toggle.body.allowRegistration).toBe(false);

    // Public registration now rejected
    const blockedReg = await request(app).post('/api/auth/register').send({
      username: 'outsider',
      password: 'password123'
    });
    expect(blockedReg.status).toBe(403);

    // Admin can still create user manually
    const admCreate = await admin.post('/api/admin/users').send({
      username: 'invited',
      password: 'password123',
      role: 'user'
    });
    expect(admCreate.status).toBe(201);

    // User changes password and logs back in
    const pwRes = await user.post('/api/auth/password').send({
      currentPassword: 'password123',
      newPassword: 'newpassword456'
    });
    expect(pwRes.status).toBe(200);
    await user.post('/api/auth/logout');

    const badLogin = await user.post('/api/auth/login').send({
      identifier: 'user1',
      password: 'password123'
    });
    expect(badLogin.status).toBe(401);

    const goodLogin = await user.post('/api/auth/login').send({
      identifier: 'user1',
      password: 'newpassword456'
    });
    expect(goodLogin.status).toBe(200);
  });

  it('returns translatable error codes with English messages', async () => {
    const res = await request(app).post('/api/auth/login').send({ identifier: 'nobody', password: 'x' });
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ code: 'INVALID_CREDENTIALS', error: 'Invalid credentials.' });
  });
});
