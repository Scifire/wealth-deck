import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { ensureInitialAdmin } from '../src/auth/initial-admin.js';
import { createLogger, readLogConfig } from '../src/logger.js';
import { errorHandler } from '../src/middleware/error-handler.js';
import { requestLogger } from '../src/middleware/request-log.js';

const FIXED_TIME = new Date('2026-11-25T12:00:00.000Z');

/** Logger that collects its lines instead of printing them. */
function captureLogger({ level = 'debug', format = 'text' } = {}) {
  const lines = [];
  const push = (lvl) => (line) => lines.push({ level: lvl, line });
  const log = createLogger({
    level,
    format,
    now: () => FIXED_TIME,
    sink: { debug: push('debug'), info: push('info'), warn: push('warn'), error: push('error') }
  });
  const text = () => lines.map(l => l.line).join('\n');
  return { log, lines, text };
}

function newApp(log, extra = {}) {
  const app = createApp({
    dbPath: ':memory:',
    sessionSecret: 'test-secret-key-123456',
    cookieSecure: false,
    allowRegistration: true,
    logger: log,
    ...extra
  });
  ensureInitialAdmin(app.locals.db, { username: 'admin', password: 'admin-password-1' });
  return app;
}

describe('logger (#50)', () => {
  it('writes text lines with level, message and fields', () => {
    const { log, lines } = captureLogger();
    log.info('Server started', { port: 3000, note: 'two words' });
    expect(lines).toEqual([{
      level: 'info',
      line: '2026-11-25T12:00:00.000Z INFO  Server started port=3000 note="two words"'
    }]);
  });

  it('writes one JSON object per line in json format', () => {
    const { log, lines } = captureLogger({ format: 'json' });
    log.warn('Disk almost full', { freeMb: 12 });
    expect(JSON.parse(lines[0].line)).toEqual({
      time: '2026-11-25T12:00:00.000Z', level: 'warn', msg: 'Disk almost full', freeMb: 12
    });
  });

  it('drops lines below the configured level', () => {
    const { log, lines } = captureLogger({ level: 'warn' });
    log.debug('a');
    log.info('b');
    log.warn('c');
    log.error('d');
    expect(lines.map(l => l.level)).toEqual(['warn', 'error']);
    const silent = captureLogger({ level: 'silent' });
    silent.log.error('nothing');
    expect(silent.lines).toEqual([]);
  });

  it('redacts fields that look like secrets, also nested ones', () => {
    const { log, text } = captureLogger();
    log.info('x', {
      password: 'hunter2', apiKey: 'k-123', sessionToken: 't-1', code: 'oidc-code', state: 'st',
      nested: { clientSecret: 's-1', cookie: 'c=1', ok: 'visible' }
    });
    const out = text();
    for (const secret of ['hunter2', 'k-123', 't-1', 'oidc-code', '"st"', 's-1', 'c=1']) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain('visible');
  });

  it('adds the stack of errors to error lines only', () => {
    const { log, lines } = captureLogger();
    const err = new Error('boom');
    log.warn('soft', { err });
    log.error('hard', { err });
    expect(lines[0].line).not.toContain('\n');
    expect(lines[0].line).toContain('err=boom');
    expect(lines[1].line).toContain('Error: boom\n');
  });

  it('keeps one entry per line when values contain newlines', () => {
    const { log, lines } = captureLogger();
    log.warn('provider error', { error: 'evil\n2026-01-01 INFO  audit login.success' });
    expect(lines[0].line).not.toContain('\n');
  });

  it('child loggers add their fields', () => {
    const { log, text } = captureLogger();
    log.child({ component: 'quotes' }).info('hello');
    expect(text()).toContain('component=quotes');
  });

  it('reads LOG_LEVEL and LOG_FORMAT and falls back on invalid values', () => {
    expect(readLogConfig({})).toMatchObject({ level: 'info', format: 'text', problems: [] });
    expect(readLogConfig({ VITEST: 'true' }).level).toBe('silent');
    expect(readLogConfig({ LOG_LEVEL: 'DEBUG', LOG_FORMAT: 'json' })).toMatchObject({ level: 'debug', format: 'json' });
    const bad = readLogConfig({ LOG_LEVEL: 'loud', LOG_FORMAT: 'xml' });
    expect(bad).toMatchObject({ level: 'info', format: 'text' });
    expect(bad.problems).toHaveLength(2);
  });
});

describe('request and audit logging (#50)', () => {
  it('logs API requests without query string or body, and the health check only at debug', async () => {
    const { log, lines, text } = captureLogger();
    const app = newApp(log);
    await request(app).post('/api/auth/login?secret=q1').send({ identifier: 'admin', password: 'admin-password-1' });
    await request(app).get('/api/health');
    await request(app).get('/');

    const login = lines.find(l => l.line.includes('POST /api/auth/login 200'));
    expect(login.level).toBe('info');
    expect(login.line).toMatch(/ms=\d+/);
    expect(text()).not.toContain('q1');
    expect(text()).not.toContain('admin-password-1');
    expect(lines.find(l => l.line.includes('GET /api/health 200')).level).toBe('debug');
    // Static files and the SPA are not logged.
    expect(lines.some(l => / GET \/ /.test(l.line))).toBe(false);
  });

  it('logs successful and failed logins with user id and IP, never the typed name of unknown accounts', async () => {
    const { log, lines, text } = captureLogger();
    const app = newApp(log);
    await request(app).post('/api/auth/login').send({ identifier: 'admin', password: 'wrong-password' });
    await request(app).post('/api/auth/login').send({ identifier: 'my-secret-pw', password: 'x' });
    await request(app).post('/api/auth/login').send({ identifier: 'admin', password: 'admin-password-1' });

    const audits = lines.filter(l => l.line.includes('audit '));
    expect(audits.map(l => [l.level, l.line.match(/audit (\S+)/)[1]])).toEqual([
      ['warn', 'login.failed'], ['warn', 'login.failed'], ['info', 'login.success']
    ]);
    expect(audits[0].line).toMatch(/userId=1 /);
    expect(audits[1].line).toContain('unknownAccount=true');
    expect(audits[2].line).toMatch(/userId=1 ip=\S+/);
    expect(text()).not.toContain('my-secret-pw');
    expect(text()).not.toContain('wrong-password');
  });

  it('logs blocked logins', async () => {
    const { log, text } = captureLogger();
    const loginLimiter = { retryAfter: () => 60, recordFailure() {}, recordSuccess() {} };
    const app = newApp(log, { loginLimiter });
    const res = await request(app).post('/api/auth/login').send({ identifier: 'admin', password: 'x' });
    expect(res.status).toBe(429);
    expect(text()).toMatch(/WARN {2}audit login\.blocked retryAfter=60/);
  });

  it('logs account deletion and admin actions', async () => {
    const { log, text } = captureLogger();
    const app = newApp(log);
    const admin = request.agent(app);
    await admin.post('/api/auth/login').send({ identifier: 'admin', password: 'admin-password-1' });
    const created = await admin.post('/api/admin/users').send({ username: 'bob', password: 'bob-password-1' });
    expect(created.status).toBe(201);

    const bob = request.agent(app);
    await bob.post('/api/auth/login').send({ identifier: 'bob', password: 'bob-password-1' });
    const deleted = await bob.delete('/api/account').send({ confirmUsername: 'bob', password: 'bob-password-1' });
    expect(deleted.status).toBe(200);

    const out = text();
    expect(out).toMatch(/audit admin\.user_created userId=1 targetUserId=2 role=user/);
    expect(out).toMatch(/audit account\.deleted userId=2 username=bob/);
    expect(out).not.toContain('bob-password-1');
  });
});

describe('error handler (#50)', () => {
  function brokenApp(log) {
    const app = express();
    app.use(requestLogger(log));
    app.use(express.json({ limit: '10b' }));
    app.post('/api/echo', (req, res) => res.json(req.body));
    app.get('/api/broken', () => { throw new Error('database exploded'); });
    app.use(errorHandler());
    return app;
  }

  it('answers unexpected errors with a generic 500 and logs the stack', async () => {
    const { log, lines } = captureLogger();
    const res = await request(brokenApp(log)).get('/api/broken?token=abc');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Internal server error.', code: 'INTERNAL_ERROR' });
    expect(JSON.stringify(res.body)).not.toContain('exploded');
    const logged = lines.find(l => l.line.includes('Unhandled error'));
    expect(logged.level).toBe('error');
    expect(logged.line).toContain('path=/api/broken');
    expect(logged.line).toContain('Error: database exploded');
    expect(lines.map(l => l.line).join('\n')).not.toContain('abc');
  });

  it('turns malformed and oversized JSON into API errors', async () => {
    const { log } = captureLogger();
    const app = brokenApp(log);
    const bad = await request(app).post('/api/echo').set('Content-Type', 'application/json').send('{oops');
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('INVALID_JSON');
    const big = await request(app).post('/api/echo').send({ text: 'x'.repeat(100) });
    expect(big.status).toBe(413);
    expect(big.body.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('is used by the app', async () => {
    const { log } = captureLogger();
    const res = await request(newApp(log)).post('/api/auth/login').set('Content-Type', 'application/json').send('{oops');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_JSON');
  });
});

describe('default logger output', () => {
  it('uses console.warn for warnings so existing spies and docker logs see them', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    createLogger({ level: 'info' }).warn('hello');
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('WARN  hello'));
    spy.mockRestore();
  });
});
