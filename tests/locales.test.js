import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import en from '../public/locales/en.js';
import de from '../public/locales/de.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');

const flattenKeys = (obj, prefix = '') => Object.entries(obj).flatMap(([key, value]) =>
  (value && typeof value === 'object' && !Array.isArray(value))
    ? flattenKeys(value, `${prefix}${key}.`)
    : [`${prefix}${key}`]
);
const lookup = (messages, key) => key.split('.').reduce((node, part) => node?.[part], messages);

describe('locales', () => {
  it('German has exactly the same keys as English', () => {
    expect(flattenKeys(de).sort()).toEqual(flattenKeys(en).sort());
  });

  it('defines every key used by the frontend', () => {
    const sources = ['app.js', 'charts.js', 'i18n.js', 'index.html', 'lookthrough.js', 'income-views.js']
      .map(f => fs.readFileSync(path.join(PUBLIC_DIR, f), 'utf8'))
      .join('\n');
    const used = new Set([
      ...[...sources.matchAll(/\bt\('([a-zA-Z.]+)'/g)].map(m => m[1]),
      ...[...sources.matchAll(/data-i18n(?:-[a-z-]+)?="([a-zA-Z.]+)"/g)].map(m => m[1])
    ]);
    const missing = [...used].filter(key => lookup(en, key) == null);
    expect(missing).toEqual([]);
  });

  it('translates every API error code', () => {
    const routes = ['src/routes/auth.js', 'src/routes/oidc.js', 'src/routes/admin.js', 'src/routes/portfolio.js', 'src/routes/account.js', 'src/middleware/auth.js']
      .map(f => fs.readFileSync(path.resolve(__dirname, '..', f), 'utf8'))
      .join('\n');
    const codes = new Set([...routes.matchAll(/(?:sendError\(res, \d+|ApiError\(\d+), '([A-Z_]+)'/g)].map(m => m[1]));
    expect(codes.size).toBeGreaterThan(10);

    // OIDC login errors reach the browser as /?login_error=<CODE> (#1)
    const oidc = ['src/routes/oidc.js', 'src/auth/oidc-users.js']
      .map(f => fs.readFileSync(path.resolve(__dirname, '..', f), 'utf8'))
      .join('\n');
    for (const m of oidc.matchAll(/(?:redirectWithError\(res, |OidcLoginError\()'([A-Z_]+)'/g)) codes.add(m[1]);
    for (const m of oidc.matchAll(/'(OIDC_[A-Z_]+)'/g)) codes.add(m[1]);

    // Errors raised in the browser by the portfolio store and the CSV import
    const client = ['public/shared/portfolio-store.js', 'public/shared/broker-csv.js', 'public/shared/etf-lookthrough.js',
      'public/shared/xlsx-reader.js', 'public/app.js']
      .map(f => fs.readFileSync(path.resolve(__dirname, '..', f), 'utf8'))
      .join('\n');
    for (const m of client.matchAll(/(?:StoreError|CsvImportError|LookThroughError|XlsxError)\('([A-Z_]+)'/g)) codes.add(m[1]);
    for (const m of client.matchAll(/(?:codedError\(|code = )'([A-Z_]+)'/g)) codes.add(m[1]);
    expect([...codes].filter(code => !en.errors[code])).toEqual([]);
  });

  it('provides 12 month names per language', () => {
    for (const messages of [en, de]) {
      expect(messages.months.long).toHaveLength(12);
      expect(messages.months.short).toHaveLength(12);
    }
  });
});
