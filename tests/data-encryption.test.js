import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/database.js';
import {
  DEV_KEY_FILENAME,
  DataEncryptionError,
  assertMasterKeyMatches,
  createDataEncryption,
  parseMasterKey,
  resolveMasterKey
} from '../src/crypto/data-encryption.js';

const KEY = crypto.randomBytes(32);
const DOC = { format: 'wealth-deck-portfolio', version: 1, accounts: [{ name: 'Giro Konto' }], note: 'Grüße €' };

describe('data encryption (#48)', () => {
  let dir;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wealth-deck-key-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('accepts 32-byte keys in base64 or hex and rejects anything else', () => {
    expect(parseMasterKey(KEY.toString('base64'))).toEqual(KEY);
    expect(parseMasterKey(KEY.toString('hex') + '\n')).toEqual(KEY);
    for (const bad of ['', 'secret', 'change-me', crypto.randomBytes(16).toString('base64')]) {
      expect(() => parseMasterKey(bad)).toThrow(DataEncryptionError);
    }
  });

  it('requires a key in production and reads it from the environment or a file', () => {
    expect(() => resolveMasterKey({ env: {}, production: true, dbPath: path.join(dir, 'w.db') }))
      .toThrow(/DATA_ENCRYPTION_KEY/);
    expect(resolveMasterKey({ env: { DATA_ENCRYPTION_KEY: KEY.toString('base64') }, production: true })).toEqual(KEY);

    const file = path.join(dir, 'secret');
    fs.writeFileSync(file, KEY.toString('base64') + '\n');
    expect(resolveMasterKey({ env: { DATA_ENCRYPTION_KEY_FILE: file }, production: true })).toEqual(KEY);
    expect(() => resolveMasterKey({ env: { DATA_ENCRYPTION_KEY_FILE: path.join(dir, 'missing') }, production: true }))
      .toThrow(/could not be read/);
  });

  it('creates and reuses a development key file next to the database outside production', () => {
    const dbPath = path.join(dir, 'w.db');
    const first = resolveMasterKey({ env: {}, production: false, dbPath });
    const file = path.join(dir, DEV_KEY_FILENAME);
    expect(fs.existsSync(file)).toBe(true);
    expect((fs.statSync(file).mode & 0o777).toString(8)).toBe('600');
    expect(resolveMasterKey({ env: {}, production: false, dbPath })).toEqual(first);
  });

  it('stops when the configured key does not match the database', () => {
    const db = openDatabase(':memory:');
    assertMasterKeyMatches(db, KEY);
    expect(() => assertMasterKeyMatches(db, KEY)).not.toThrow();
    expect(() => assertMasterKeyMatches(db, crypto.randomBytes(32))).toThrow(/does not match/);
  });

  it('encrypts per user with wrapped data keys bound to the user', () => {
    const enc = createDataEncryption(KEY);
    const { dataKey, wrappedKey } = enc.newUserKey(7);
    const ciphertext = enc.encryptJson(7, dataKey, DOC);
    expect(Buffer.from(ciphertext, 'base64').toString('latin1')).not.toContain('Giro');
    expect(wrappedKey).not.toContain(dataKey.toString('base64'));

    const unwrapped = enc.unwrapUserKey(7, wrappedKey);
    expect(enc.decryptJson(7, unwrapped, ciphertext)).toEqual(DOC);
    // A fresh IV every time
    expect(enc.encryptJson(7, dataKey, DOC)).not.toBe(ciphertext);

    // Rows moved to another user, or read with another master key, do not decrypt
    expect(() => enc.unwrapUserKey(8, wrappedKey)).toThrow(DataEncryptionError);
    expect(() => enc.decryptJson(8, dataKey, ciphertext)).toThrow(DataEncryptionError);
    expect(() => createDataEncryption(crypto.randomBytes(32)).unwrapUserKey(7, wrappedKey)).toThrow(DataEncryptionError);

    const tampered = Buffer.from(ciphertext, 'base64');
    tampered[tampered.length - 1] ^= 1;
    expect(() => enc.decryptJson(7, dataKey, tampered.toString('base64'))).toThrow(DataEncryptionError);
  });
});
