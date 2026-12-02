import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createLoginLimiter } from '../src/auth/login-limiter.js';
import { signSessionToken } from '../src/auth/crypto.js';
import { MFA_PENDING_COOKIE } from '../src/auth/mfa.js';
import { SESSION_COOKIE_NAME } from '../src/middleware/auth.js';
import {
  base32Decode, base32Encode, generateRecoveryCodes, otpauthUri, timeStep, totpCode, verifyTotp
} from '../src/auth/totp.js';

const SECRET = 'test-secret-key-123456';

describe('TOTP primitives (#76)', () => {
  it('matches the RFC 6238 SHA-1 test vectors (last 6 digits)', () => {
    const secret = Buffer.from('12345678901234567890');
    const vectors = [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037']];
    for (const [seconds, code] of vectors) {
      expect(totpCode(secret, timeStep(seconds * 1000))).toBe(code);
    }
  });

  it('round-trips base32', () => {
    const buf = Buffer.from('12345678901234567890');
    expect(base32Encode(buf)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode('gezd gnbv gy3t qojq gezd gnbv gy3t qojq')).toEqual(buf);
  });

  it('accepts one step of clock drift and refuses used steps', () => {
    const secret = Buffer.from('12345678901234567890');
    const nowMs = 1_700_000_000_000;
    const step = timeStep(nowMs);
    expect(verifyTotp(secret, totpCode(secret, step), { nowMs })).toBe(step);
    expect(verifyTotp(secret, totpCode(secret, step - 1), { nowMs })).toBe(step - 1);
    expect(verifyTotp(secret, totpCode(secret, step + 2), { nowMs })).toBeNull();
    expect(verifyTotp(secret, totpCode(secret, step), { nowMs, lastUsedStep: step })).toBeNull();
    expect(verifyTotp(secret, 'abcdef', { nowMs })).toBeNull();
  });

  it('builds an otpauth URI and distinct recovery codes', () => {
    const uri = otpauthUri(Buffer.from('12345678901234567890'), { issuer: 'Wealth Deck', account: 'alex' });
    expect(uri).toMatch(/^otpauth:\/\/totp\/Wealth%20Deck%3Aalex\?secret=GEZDGNBV/);
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    codes.forEach(c => expect(c).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/));
  });
});

describe('Two-factor login (#76)', () => {
  let app;
  let db;

  beforeEach(() => {
    app = createApp({
      dbPath: ':memory:', sessionSecret: SECRET, allowRegistration: true, cookieSecure: false,
      loginLimiter: createLoginLimiter({ windowMs: 60_000, maxPerIp: 1000, maxPerAccount: 5 })
    });
    db = app.locals.db;
  });

  async function register(username = 'alex') {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/register').send({ username, password: 'password123' });
    expect(res.status).toBe(201);
    return { agent, id: res.body.user.id };
  }

  const codeAt = (secret, offset = 0) => totpCode(base32Decode(secret), timeStep() + offset);

  async function enable(agent) {
    const setup = await agent.post('/api/auth/mfa/setup').send({ password: 'password123' });
    expect(setup.status).toBe(200);
    const enabled = await agent.post('/api/auth/mfa/enable').send({ code: codeAt(setup.body.secret, -1) });
    expect(enabled.status).toBe(200);
    return { secret: setup.body.secret, recoveryCodes: enabled.body.recoveryCodes };
  }

  it('sets up with password, QR code and a confirming code', async () => {
    const { agent, id } = await register();
    expect((await agent.post('/api/auth/mfa/setup').send({ password: 'wrong' })).status).toBe(401);

    const setup = await agent.post('/api/auth/mfa/setup').send({ password: 'password123' });
    expect(setup.status).toBe(200);
    expect(setup.body.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(setup.body.otpauthUri).toContain(`secret=${setup.body.secret}`);
    expect(setup.body.qrSvg).toMatch(/^<svg/);

    // Pending setup is not active yet.
    expect((await agent.get('/api/auth/status')).body.user.mfa_enabled).toBe(false);
    expect((await agent.post('/api/auth/mfa/enable').send({ code: '000000' })).body.code).toBe('INVALID_MFA_CODE');

    const enabled = await agent.post('/api/auth/mfa/enable').send({ code: codeAt(setup.body.secret) });
    expect(enabled.status).toBe(200);
    expect(enabled.body.recoveryCodes).toHaveLength(10);
    expect((await agent.get('/api/auth/status')).body.user.mfa_enabled).toBe(true);
    expect((await agent.get('/api/auth/mfa')).body).toEqual({ enabled: true, recoveryCodesLeft: 10 });

    // The secret is stored encrypted and recovery codes only as hashes.
    const row = db.prepare('SELECT secret FROM user_mfa WHERE user_id = ?').get(id);
    expect(row.secret).not.toContain(setup.body.secret);
    const hashes = db.prepare('SELECT code_hash FROM user_recovery_codes WHERE user_id = ?').all(id).map(r => r.code_hash);
    expect(hashes.some(h => enabled.body.recoveryCodes.includes(h))).toBe(false);
  });

  it('ends other sessions when switched on', async () => {
    const { agent } = await register();
    const other = request.agent(app);
    expect((await other.post('/api/auth/login').send({ identifier: 'alex', password: 'password123' })).status).toBe(200);
    await enable(agent);
    expect((await other.get('/api/auth/status')).body.user).toBeNull();
    expect((await agent.get('/api/auth/status')).body.user.username).toBe('alex');
  });

  it('asks for the code after the password and starts the session only then', async () => {
    const { agent } = await register();
    const { secret } = await enable(agent);

    const browser = request.agent(app);
    const first = await browser.post('/api/auth/login').send({ identifier: 'alex', password: 'password123' });
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ mfaRequired: true });
    expect(String(first.headers['set-cookie'])).not.toContain(`${SESSION_COOKIE_NAME}=`);
    expect((await browser.get('/api/auth/status')).body.user).toBeNull();
    expect((await browser.get('/api/portfolio')).status).toBe(401);

    const wrong = await browser.post('/api/auth/login/mfa').send({ code: '000000' });
    expect(wrong.status).toBe(401);
    expect(wrong.body.code).toBe('INVALID_MFA_CODE');

    const ok = await browser.post('/api/auth/login/mfa').send({ code: codeAt(secret, 0) });
    expect(ok.status).toBe(200);
    expect(ok.body.user.username).toBe('alex');
    expect((await browser.get('/api/auth/status')).body.user.username).toBe('alex');

    // The same code cannot be used a second time.
    const again = request.agent(app);
    await again.post('/api/auth/login').send({ identifier: 'alex', password: 'password123' });
    expect((await again.post('/api/auth/login/mfa').send({ code: codeAt(secret, 0) })).status).toBe(401);
  });

  it('refuses the second step without a valid pending login', async () => {
    expect((await request(app).post('/api/auth/login/mfa').send({ code: '123456' })).body.code).toBe('MFA_LOGIN_EXPIRED');

    const { agent, id } = await register();
    await enable(agent);
    // A session token is not a pending-login token.
    const session = signSessionToken({ userId: id, sv: 1 }, SECRET);
    const res = await request(app).post('/api/auth/login/mfa')
      .set('Cookie', `${MFA_PENDING_COOKIE}=${session}`).send({ code: '123456' });
    expect(res.body.code).toBe('MFA_LOGIN_EXPIRED');
  });

  it('a pending login ends when the password changes meanwhile', async () => {
    const { agent } = await register();
    const { secret } = await enable(agent);
    const browser = request.agent(app);
    await browser.post('/api/auth/login').send({ identifier: 'alex', password: 'password123' });
    expect((await agent.post('/api/auth/password').send({ currentPassword: 'password123', newPassword: 'password456' })).status).toBe(200);
    const res = await browser.post('/api/auth/login/mfa').send({ code: codeAt(secret, 1) });
    expect(res.body.code).toBe('MFA_LOGIN_EXPIRED');
  });

  it('accepts each recovery code once', async () => {
    const { agent } = await register();
    const { recoveryCodes } = await enable(agent);
    const login = async (code) => {
      const browser = request.agent(app);
      await browser.post('/api/auth/login').send({ identifier: 'alex', password: 'password123' });
      return browser.post('/api/auth/login/mfa').send({ code });
    };
    expect((await login(recoveryCodes[0].toUpperCase())).status).toBe(200);
    expect((await login(recoveryCodes[0])).status).toBe(401);
    expect((await agent.get('/api/auth/mfa')).body.recoveryCodesLeft).toBe(9);
  });

  it('limits failed codes per account', async () => {
    const { agent } = await register();
    await enable(agent);
    const browser = request.agent(app);
    await browser.post('/api/auth/login').send({ identifier: 'alex', password: 'password123' });
    for (let i = 0; i < 5; i += 1) {
      expect((await browser.post('/api/auth/login/mfa').send({ code: '000000' })).status).toBe(401);
    }
    const blocked = await browser.post('/api/auth/login/mfa').send({ code: '000000' });
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();
  });

  it('switches off only with password and code', async () => {
    const { agent, id } = await register();
    const { secret } = await enable(agent);
    expect((await agent.post('/api/auth/mfa/disable').send({ password: 'password123', code: '000000' })).status).toBe(401);
    expect((await agent.post('/api/auth/mfa/disable').send({ password: 'nope', code: codeAt(secret, 0) })).status).toBe(401);
    const res = await agent.post('/api/auth/mfa/disable').send({ password: 'password123', code: codeAt(secret, 0) });
    expect(res.status).toBe(200);
    expect(db.prepare('SELECT COUNT(*) AS c FROM user_mfa WHERE user_id = ?').get(id).c).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS c FROM user_recovery_codes WHERE user_id = ?').get(id).c).toBe(0);
    const login = await request(app).post('/api/auth/login').send({ identifier: 'alex', password: 'password123' });
    expect(login.body.user.username).toBe('alex');
  });

  it('renews recovery codes with password and code', async () => {
    const { agent } = await register();
    const { secret, recoveryCodes } = await enable(agent);
    const res = await agent.post('/api/auth/mfa/recovery-codes').send({ password: 'password123', code: codeAt(secret, 0) });
    expect(res.status).toBe(200);
    expect(res.body.recoveryCodes).toHaveLength(10);
    expect(res.body.recoveryCodes).not.toContain(recoveryCodes[0]);
  });

  it('is not available for accounts without a password', async () => {
    const { lastInsertRowid } = db.prepare(
      "INSERT INTO users (username, display_name, password_hash) VALUES ('oidc', 'OIDC', NULL)"
    ).run();
    const cookie = `${SESSION_COOKIE_NAME}=${signSessionToken({ userId: Number(lastInsertRowid), sv: 0 }, SECRET)}`;
    const res = await request(app).post('/api/auth/mfa/setup').set('Cookie', cookie).send({ password: '' });
    expect(res.body.code).toBe('MFA_NOT_AVAILABLE');
  });

  it('lets an admin reset another user\'s two-factor login', async () => {
    const admin = await register('admin1');
    db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(admin.id);
    const user = await register('anna');
    await enable(user.agent);

    expect((await user.agent.delete(`/api/admin/users/${user.id}/mfa`)).status).toBe(403);
    expect((await admin.agent.delete(`/api/admin/users/${admin.id}/mfa`)).body.code).toBe('CANNOT_RESET_OWN_MFA');
    const list = await admin.agent.get('/api/admin/users');
    expect(list.body.users.find(u => u.id === user.id).mfa_enabled).toBe(true);
    expect((await admin.agent.delete(`/api/admin/users/${user.id}/mfa`)).status).toBe(200);
    const login = await request(app).post('/api/auth/login').send({ identifier: 'anna', password: 'password123' });
    expect(login.body.user.username).toBe('anna');
  });

  it('removes the second factor with the account (#41)', async () => {
    const { agent, id } = await register();
    await enable(agent);
    expect((await agent.delete('/api/account').send({ confirmUsername: 'alex', password: 'password123' })).status).toBe(200);
    expect(db.prepare('SELECT COUNT(*) AS c FROM user_mfa WHERE user_id = ?').get(id).c).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS c FROM user_recovery_codes WHERE user_id = ?').get(id).c).toBe(0);
  });
});
