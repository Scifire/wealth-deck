import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { ensureInitialAdmin, formatInitialAdminBanner } from '../src/auth/initial-admin.js';

function newApp(options = {}) {
  return createApp({ dbPath: ':memory:', sessionSecret: 'test-secret-key-123456', cookieSecure: false, ...options });
}

describe('Initial admin account', () => {
  it('creates an admin with a generated password when no users exist', async () => {
    const app = newApp();
    const result = ensureInitialAdmin(app.locals.db);
    expect(result.created).toBe(true);
    expect(result.username).toBe('admin');
    expect(result.generatedPassword).toBe(true);
    expect(result.password.length).toBeGreaterThanOrEqual(20);

    const login = await request(app).post('/api/auth/login')
      .send({ identifier: 'admin', password: result.password });
    expect(login.status).toBe(200);
    expect(login.body.user.role).toBe('admin');

    const banner = formatInitialAdminBanner(result);
    expect(banner).toContain('Username: admin');
    expect(banner).toContain(result.password);
  });

  it('uses ADMIN_* values when given and does not print the password', () => {
    const app = newApp();
    const result = ensureInitialAdmin(app.locals.db, {
      username: 'alex', password: 'supersecret1', email: 'alex@example.com'
    });
    expect(result).toMatchObject({ created: true, username: 'alex', generatedPassword: false });
    expect(formatInitialAdminBanner(result)).not.toContain('supersecret1');
  });

  it('does nothing when users already exist', () => {
    const app = newApp();
    ensureInitialAdmin(app.locals.db);
    expect(ensureInitialAdmin(app.locals.db)).toEqual({ created: false });
    const { cnt } = app.locals.db.prepare('SELECT COUNT(*) AS cnt FROM users').get();
    expect(cnt).toBe(1);
  });

  it('rejects invalid configured credentials', () => {
    const app = newApp();
    expect(() => ensureInitialAdmin(app.locals.db, { username: 'x' })).toThrow(/ADMIN_USERNAME/);
    expect(() => ensureInitialAdmin(app.locals.db, { password: 'short' })).toThrow(/ADMIN_PASSWORD/);
  });

  it('never makes a self-registered user an admin and keeps registration closed by default', async () => {
    const open = newApp({ allowRegistration: true });
    const reg = await request(open).post('/api/auth/register')
      .send({ username: 'first', password: 'password123' });
    expect(reg.status).toBe(201);
    expect(reg.body.user.role).toBe('user');

    const closed = newApp();
    const blocked = await request(closed).post('/api/auth/register')
      .send({ username: 'first', password: 'password123' });
    expect(blocked.status).toBe(403);
  });
});
