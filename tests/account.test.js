import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { ensureInitialAdmin } from '../src/auth/initial-admin.js';
import { signSessionToken } from '../src/auth/crypto.js';
import { SESSION_COOKIE_NAME } from '../src/middleware/auth.js';

const SECRET = 'test-secret-key-123456';
const doc = { format: 'wealth-deck-portfolio', version: 1, accounts: [{ id: 1, name: 'Giro' }] };

describe('Delete data / delete account (#41)', () => {
  let app;
  let db;

  beforeEach(() => {
    app = createApp({ dbPath: ':memory:', sessionSecret: SECRET, allowRegistration: true, cookieSecure: false });
    db = app.locals.db;
  });

  async function registerWithPortfolio(username) {
    const agent = request.agent(app);
    const reg = await agent.post('/api/auth/register').send({ username, password: 'password123' });
    expect(reg.status).toBe(201);
    expect((await agent.put('/api/portfolio').send({ doc, baseRevision: 0 })).status).toBe(200);
    return { agent, id: reg.body.user.id };
  }

  const portfolioRows = (userId) => db.prepare('SELECT COUNT(*) AS c FROM portfolios WHERE user_id = ?').get(userId).c;

  it('requires login', async () => {
    expect((await request(app).delete('/api/account/data').send({})).status).toBe(401);
    expect((await request(app).delete('/api/account').send({})).status).toBe(401);
  });

  it('requires the typed username and the current password', async () => {
    const { agent, id } = await registerWithPortfolio('alex');

    const noConfirm = await agent.delete('/api/account/data').send({ password: 'password123' });
    expect(noConfirm.status).toBe(400);
    expect(noConfirm.body.code).toBe('CONFIRMATION_REQUIRED');

    const wrongName = await agent.delete('/api/account').send({ confirmUsername: 'anna', password: 'password123' });
    expect(wrongName.status).toBe(400);

    const wrongPw = await agent.delete('/api/account').send({ confirmUsername: 'alex', password: 'nope' });
    expect(wrongPw.status).toBe(401);
    expect(wrongPw.body.code).toBe('WRONG_CURRENT_PASSWORD');

    expect(portfolioRows(id)).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS c FROM users WHERE id = ?').get(id).c).toBe(1);
  });

  it('deletes only the own portfolio and keeps the account', async () => {
    const alex = await registerWithPortfolio('alex');
    const anna = await registerWithPortfolio('anna');

    const res = await alex.agent.delete('/api/account/data').send({ confirmUsername: 'Alex', password: 'password123' });
    expect(res.status).toBe(200);

    expect(portfolioRows(alex.id)).toBe(0);
    expect(portfolioRows(anna.id)).toBe(1);

    // Still logged in, starting with an empty portfolio
    expect((await alex.agent.get('/api/auth/status')).body.user.username).toBe('alex');
    expect((await alex.agent.get('/api/portfolio')).body).toMatchObject({ doc: null, revision: 0 });
    expect((await alex.agent.put('/api/portfolio').send({ doc, baseRevision: 0 })).status).toBe(200);
  });

  it('deletes the account with all data and ends the session', async () => {
    const alex = await registerWithPortfolio('alex');
    const anna = await registerWithPortfolio('anna');
    db.prepare("INSERT INTO user_identities (user_id, issuer, subject) VALUES (?, 'https://id.example', 'sub-1')")
      .run(alex.id);
    const token = signSessionToken({ userId: alex.id, role: 'user', sv: 0 }, SECRET);

    const res = await alex.agent.delete('/api/account').send({ confirmUsername: 'alex', password: 'password123' });
    expect(res.status).toBe(200);
    expect(res.headers['set-cookie'].join(';')).toContain(`${SESSION_COOKIE_NAME}=;`);

    expect(db.prepare('SELECT COUNT(*) AS c FROM users WHERE id = ?').get(alex.id).c).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS c FROM user_identities WHERE user_id = ?').get(alex.id).c).toBe(0);
    expect(portfolioRows(alex.id)).toBe(0);
    expect(portfolioRows(anna.id)).toBe(1);

    // A copy of the old session token no longer works
    const stale = await request(app).get('/api/portfolio').set('Cookie', `${SESSION_COOKIE_NAME}=${token}`);
    expect(stale.status).toBe(401);

    // Login is gone; a new account with the same name gets a new id
    expect((await request(app).post('/api/auth/login').send({ identifier: 'alex', password: 'password123' })).status).toBe(401);
    const again = await request(app).post('/api/auth/register').send({ username: 'alex', password: 'password123' });
    expect(again.status).toBe(201);
    expect(again.body.user.id).not.toBe(alex.id);
  });

  it('confirms OIDC-only accounts by username alone', async () => {
    const { lastInsertRowid } = db.prepare(
      "INSERT INTO users (username, email, display_name, password_hash, role) VALUES ('sso', 'sso@example.com', 'SSO', NULL, 'user')"
    ).run();
    const cookie = `${SESSION_COOKIE_NAME}=${signSessionToken({ userId: Number(lastInsertRowid), role: 'user', sv: 0 }, SECRET)}`;

    const res = await request(app).delete('/api/account').set('Cookie', cookie).send({ confirmUsername: 'sso' });
    expect(res.status).toBe(200);
    expect(db.prepare('SELECT COUNT(*) AS c FROM users WHERE id = ?').get(lastInsertRowid).c).toBe(0);
  });

  it('refuses to delete the only admin, but allows it when another admin exists', async () => {
    ensureInitialAdmin(db, { username: 'admin1', password: 'password123' });
    const admin = request.agent(app);
    await admin.post('/api/auth/login').send({ identifier: 'admin1', password: 'password123' });

    const blocked = await admin.delete('/api/account').send({ confirmUsername: 'admin1', password: 'password123' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('LAST_ADMIN');

    // Deleting data is still allowed for the only admin
    expect((await admin.delete('/api/account/data').send({ confirmUsername: 'admin1', password: 'password123' })).status).toBe(200);

    await admin.post('/api/admin/users').send({ username: 'admin2', password: 'password123', role: 'admin' });
    const ok = await admin.delete('/api/account').send({ confirmUsername: 'admin1', password: 'password123' });
    expect(ok.status).toBe(200);
    expect(db.prepare("SELECT username FROM users WHERE role = 'admin'").all()).toEqual([{ username: 'admin2' }]);
  });
});
