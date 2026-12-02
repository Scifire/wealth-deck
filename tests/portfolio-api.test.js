import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';

const SECRET = 'test-secret-key-123456';
const KEY = crypto.randomBytes(32);
const doc = (name) => ({ format: 'wealth-deck-portfolio', version: 1, nextId: 2, accounts: [{ id: 1, name }] });

describe('portfolio storage encrypted at rest (#48)', () => {
  let app;
  let alice;
  let bob;
  let dir;
  let dbPath;

  const newApp = (key = KEY) => createApp({ dbPath, sessionSecret: SECRET, allowRegistration: true, cookieSecure: false, dataEncryptionKey: key });

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wealth-deck-'));
    dbPath = path.join(dir, 'w.db');
    app = newApp();
    alice = request.agent(app);
    bob = request.agent(app);
    await alice.post('/api/auth/register').send({ username: 'alice', password: 'password123' });
    await bob.post('/api/auth/register').send({ username: 'bob', password: 'password123' });
  });

  afterEach(() => {
    app.locals.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('requires a login', async () => {
    expect((await request(app).get('/api/portfolio')).status).toBe(401);
    expect((await request(app).put('/api/portfolio').send({ doc: doc('x'), baseRevision: 0 })).status).toBe(401);
  });

  it('starts empty, saves and loads the document right after login', async () => {
    expect((await alice.get('/api/portfolio')).body).toEqual({ doc: null, revision: 0 });
    const saved = await alice.put('/api/portfolio').send({ doc: doc('Giro Konto Alice'), baseRevision: 0 });
    expect(saved.body).toEqual({ revision: 1 });
    const loaded = await alice.get('/api/portfolio');
    expect(loaded.body).toMatchObject({ doc: doc('Giro Konto Alice'), revision: 1 });
  });

  it('stores nothing readable in the database file', async () => {
    await alice.put('/api/portfolio').send({ doc: doc('Giro Konto Alice'), baseRevision: 0 });
    await alice.put('/api/portfolio').send({ doc: doc('Tagesgeld Alice'), baseRevision: 1 });
    app.locals.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    for (const file of fs.readdirSync(dir)) {
      const bytes = fs.readFileSync(path.join(dir, file));
      expect(bytes.includes('Alice'), file).toBe(false);
    }
    const row = app.locals.db.prepare('SELECT wrapped_key, ciphertext FROM portfolios').get();
    expect(row.ciphertext).not.toContain('Giro');
  });

  it('reads the data again after a restart with the same key, and refuses a different key', async () => {
    await alice.put('/api/portfolio').send({ doc: doc('Giro'), baseRevision: 0 });
    app.locals.db.close();

    app = newApp();
    const again = request.agent(app);
    await again.post('/api/auth/login').send({ identifier: 'alice', password: 'password123' });
    expect((await again.get('/api/portfolio')).body.doc).toEqual(doc('Giro'));
    app.locals.db.close();

    expect(() => { app = newApp(crypto.randomBytes(32)); }).toThrow(/does not match/);
    app = newApp(); // for afterEach
  });

  it('saves with optimistic locking', async () => {
    await alice.put('/api/portfolio').send({ doc: doc('v1'), baseRevision: 0 });
    expect((await alice.put('/api/portfolio').send({ doc: doc('v2'), baseRevision: 1 })).body).toEqual({ revision: 2 });

    for (const baseRevision of [1, 0, 7]) {
      const stale = await alice.put('/api/portfolio').send({ doc: doc('stale'), baseRevision });
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe('PORTFOLIO_CONFLICT');
    }
    expect((await alice.get('/api/portfolio')).body).toMatchObject({ doc: doc('v2'), revision: 2 });
    expect((await bob.put('/api/portfolio').send({ doc: doc('x'), baseRevision: 3 })).body.code).toBe('PORTFOLIO_CONFLICT');
  });

  it('validates the document', async () => {
    const bad = [
      { doc: null, baseRevision: 0 },
      { doc: [], baseRevision: 0 },
      { doc: { format: 'other', version: 1 }, baseRevision: 0 },
      { doc: { format: 'wealth-deck-portfolio' }, baseRevision: 0 },
      { doc: doc('x'), baseRevision: -1 },
      { doc: doc('x') },
      { doc: { ...doc('x'), padding: 'A'.repeat(2_600_000) }, baseRevision: 0 }
    ];
    for (const body of bad) {
      const res = await alice.put('/api/portfolio').send(body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('INVALID_PORTFOLIO');
    }
  });

  it('keeps portfolios of different users apart', async () => {
    await alice.put('/api/portfolio').send({ doc: doc('alice'), baseRevision: 0 });
    await bob.put('/api/portfolio').send({ doc: doc('bob'), baseRevision: 0 });
    expect((await alice.get('/api/portfolio')).body.doc).toEqual(doc('alice'));
    expect((await bob.get('/api/portfolio')).body.doc).toEqual(doc('bob'));

    // Copying Alice's row onto Bob's does not let Bob read it: the user id is authenticated
    const db = app.locals.db;
    const aliceRow = db.prepare("SELECT p.* FROM portfolios p JOIN users u ON u.id = p.user_id WHERE u.username = 'alice'").get();
    db.prepare("UPDATE portfolios SET wrapped_key = ?, ciphertext = ? WHERE user_id = (SELECT id FROM users WHERE username = 'bob')")
      .run(aliceRow.wrapped_key, aliceRow.ciphertext);
    expect((await bob.get('/api/portfolio')).status).toBe(500);
  });

  it('removes the portfolio with its user and gives admins no endpoint to read it', async () => {
    await alice.put('/api/portfolio').send({ doc: doc('alice'), baseRevision: 0 });
    const db = app.locals.db;
    db.prepare("UPDATE users SET role = 'admin' WHERE username = 'bob'").run();
    const users = await bob.get('/api/admin/users');
    expect(JSON.stringify(users.body)).not.toMatch(/alice'?s?\s*giro|ciphertext|wrapped/i);
    const aliceId = users.body.users.find(u => u.username === 'alice').id;
    expect((await bob.delete(`/api/admin/users/${aliceId}`)).status).toBe(200);
    expect(db.prepare('SELECT COUNT(*) AS n FROM portfolios').get().n).toBe(0);
  });
});
