// Net worth by asset class (#74): user-managed classes.
import { describe, expect, it } from 'vitest';
import { computeAccountStats } from '../public/shared/calculations.js';
import { UNASSIGNED, assetClassColorAt, computeAssetClassBreakdown } from '../public/shared/asset-classes.js';
import * as store from '../public/shared/portfolio-store.js';

const NOW = new Date('2026-11-27T12:00:00Z');
const DEFAULTS = ['Cash', 'ETF', 'Aktien', 'Private Altersvorsorge', 'P2P-Kredite', 'Anleihen', 'CrowdInvest'];

function breakdown(doc) {
  const view = store.toView(doc, NOW);
  return computeAssetClassBreakdown(view, computeAccountStats(view, NOW));
}

const classId = (doc, name) => doc.assetClasses.find(c => c.name === name).id;

describe('managing asset classes', () => {
  it('adds the defaults only to a document without a list', () => {
    const doc = store.emptyDoc();
    expect(store.ensureAssetClasses(doc, DEFAULTS)).toBe(true);
    expect(doc.assetClasses.map(c => c.name)).toEqual(DEFAULTS);
    expect(store.ensureAssetClasses(doc, ['Other'])).toBe(false);

    const emptied = store.emptyDoc();
    emptied.assetClasses = [];
    store.ensureAssetClasses(emptied, DEFAULTS);
    expect(emptied.assetClasses).toEqual([]);
  });

  it('creates, renames and deletes classes; names are unique', () => {
    const doc = store.emptyDoc();
    const gold = store.createAssetClass(doc, { name: 'Gold' });
    expect(() => store.createAssetClass(doc, { name: 'gold' })).toThrow(expect.objectContaining({ code: 'ASSET_CLASS_EXISTS' }));
    expect(() => store.createAssetClass(doc, { name: ' ' })).toThrow(expect.objectContaining({ code: 'ASSET_CLASS_NAME_REQUIRED' }));
    store.updateAssetClass(doc, gold, { name: 'Edelmetalle' });
    expect(store.toView(doc, NOW).assetClasses).toEqual([{ id: gold, name: 'Edelmetalle' }]);

    const account = store.createAccount(doc, { name: 'Tresor', assetClassId: gold });
    store.createBroker(doc, { name: 'ING' });
    const holding = store.createHolding(doc, { name: 'Gold ETC', broker: 'ING', assetClassId: gold });
    store.deleteAssetClass(doc, gold);
    expect(doc.assetClasses).toEqual([]);
    expect(doc.accounts.find(a => a.id === account).assetClassId).toBeNull();
    expect(doc.holdings.find(h => h.id === holding).assetClassId).toBeNull();
  });

  it('assigns classes to accounts and holdings and rejects unknown ids', () => {
    const doc = store.emptyDoc();
    store.ensureAssetClasses(doc, DEFAULTS);
    const giro = store.createAccount(doc, { name: 'Giro' });
    expect(doc.accounts[0].assetClassId).toBeNull();
    store.updateAccount(doc, giro, { assetClassId: classId(doc, 'Cash') });
    expect(doc.accounts[0].assetClassId).toBe(classId(doc, 'Cash'));
    store.updateAccount(doc, giro, { name: 'Giro 2' });
    expect(doc.accounts[0].assetClassId).toBe(classId(doc, 'Cash'));
    store.updateAccount(doc, giro, { assetClassId: null });
    expect(doc.accounts[0].assetClassId).toBeNull();
    expect(() => store.updateAccount(doc, giro, { assetClassId: 9999 })).toThrow(expect.objectContaining({ code: 'ASSET_CLASS_NOT_FOUND' }));
  });

  it('keeps classes and assignments through export and import', () => {
    const doc = store.emptyDoc();
    store.ensureAssetClasses(doc, DEFAULTS);
    store.createAccount(doc, { name: 'Bondora', assetClassId: classId(doc, 'P2P-Kredite') });
    store.createBroker(doc, { name: 'ING' });
    store.createHolding(doc, { name: 'Hello Fresh', type: 'Stock', broker: 'ING', assetClassId: classId(doc, 'Aktien') });

    const copy = store.importPortfolio(JSON.parse(JSON.stringify(store.toView(doc, NOW))));
    expect(copy.assetClasses.map(c => c.name)).toEqual(DEFAULTS);
    expect(copy.accounts[0].assetClassId).toBe(classId(copy, 'P2P-Kredite'));
    expect(copy.holdings[0].assetClassId).toBe(classId(copy, 'Aktien'));
  });

  it('leaves older exports without classes for the defaults and unassigned', () => {
    const doc = store.importPortfolio({ accounts: [{ name: 'RiesterRente', category: 'unavailable', values: { 2025: 100 } }] });
    expect(doc.assetClasses).toBeUndefined();
    expect(doc.accounts[0].assetClassId).toBeNull();
  });

  it('drops references to missing classes when a stored document is loaded', () => {
    const doc = store.emptyDoc();
    store.ensureAssetClasses(doc, ['Cash']);
    store.createAccount(doc, { name: 'Giro', assetClassId: classId(doc, 'Cash') });
    store.createHolding(doc, { name: 'X' });
    delete doc.holdings[0].assetClassId;
    doc.assetClasses = [];
    const loaded = store.loadDoc(doc);
    expect(loaded.accounts[0].assetClassId).toBeNull();
    expect(loaded.holdings[0].assetClassId).toBeNull();
  });
});

describe('computeAssetClassBreakdown', () => {
  function portfolioWithDepot() {
    const doc = store.emptyDoc();
    store.ensureAssetClasses(doc, DEFAULTS);
    store.createAccount(doc, { name: 'Giro', year: 2025, month: 11, value: 1000, assetClassId: classId(doc, 'Cash') });
    store.createAccount(doc, { name: 'Bondora', year: 2025, month: 11, value: 500 });
    const depot = store.createAccount(doc, { name: 'Depot', year: 2025, month: 11, value: 0, assetClassId: classId(doc, 'ETF') });
    store.createBroker(doc, { name: 'ING', accountId: depot });
    const etf = store.createHolding(doc, { name: 'World', broker: 'ing', year: 2025 });
    const stock = store.createHolding(doc, { name: 'Stock', type: 'Stock', broker: 'ING', year: 2025, assetClassId: classId(doc, 'Aktien') });
    const bond = store.createHolding(doc, { name: 'Bond ETF', broker: 'ING', year: 2025, assetClassId: classId(doc, 'Anleihen') });
    store.saveMonth(doc, {
      year: 2025,
      month: 11,
      entries: [{ holdingId: etf, value: 3000 }, { holdingId: stock, value: 1000 }, { holdingId: bond, value: 2000 }],
      syncBrokerageAccounts: true
    });
    return { doc, depot, stock };
  }

  it('splits a broker-linked account by its holdings and matches the net worth', () => {
    const { doc } = portfolioWithDepot();
    const [row] = breakdown(doc);
    expect(row.year).toBe(2025);
    expect(row.values[classId(doc, 'Cash')]).toBe(1000);
    expect(row.values[UNASSIGNED]).toBe(500);
    expect(row.values[classId(doc, 'ETF')]).toBe(3000);
    expect(row.values[classId(doc, 'Aktien')]).toBe(1000);
    expect(row.values[classId(doc, 'Anleihen')]).toBe(2000);
    const sum = Object.values(row.values).reduce((s, v) => s + v, 0);
    expect(row.total).toBe(7500);
    expect(sum).toBeCloseTo(row.total, 6);
  });

  it('follows the holdings when the stored balance is out of sync', () => {
    const { doc, depot } = portfolioWithDepot();
    store.updateAccount(doc, depot, { year: 2025, month: 11, value: 3000 });
    const [row] = breakdown(doc);
    expect(row.values[classId(doc, 'ETF')]).toBeCloseTo(3000, 6);
    expect(row.values[classId(doc, 'Aktien')]).toBeCloseTo(1000, 6);
    expect(row.values[classId(doc, 'Anleihen')]).toBeCloseTo(2000, 6);
    expect(row.total).toBe(7500);
  });

  it('uses the account class for a linked account without holding values', () => {
    const doc = store.emptyDoc();
    store.ensureAssetClasses(doc, DEFAULTS);
    const depot = store.createAccount(doc, { name: 'Depot', year: 2025, month: 11, value: 800, assetClassId: classId(doc, 'ETF') });
    store.createBroker(doc, { name: 'ING', accountId: depot });
    store.createHolding(doc, { name: 'World', broker: 'ING', year: 2025 });
    expect(breakdown(doc)[0].values[classId(doc, 'ETF')]).toBe(800);
  });

  it('leaves out archived holdings in years after their last value', () => {
    const { doc, depot, stock } = portfolioWithDepot();
    store.updateHolding(doc, stock, { active: false });
    store.updateAccount(doc, depot, { year: 2026, month: 10, value: 5000 });
    const rows = breakdown(doc);
    const row2026 = rows.find(r => r.year === 2026);
    expect(row2026.values[classId(doc, 'Aktien')]).toBe(0);
    expect(row2026.values[classId(doc, 'ETF')] + row2026.values[classId(doc, 'Anleihen')]).toBeCloseTo(5000, 6);
    expect(rows.find(r => r.year === 2025).values[classId(doc, 'Aktien')]).toBe(1000);
  });
});

describe('asset class colors (#97)', () => {
  it('gives every class its own color, also past the palette', () => {
    const colors = Array.from({ length: 40 }, (_, i) => assetClassColorAt(i));
    expect(new Set(colors).size).toBe(colors.length);
    expect(colors).not.toContain('var(--chart-8)');
    expect(colors).not.toContain('var(--muted)');
    expect(assetClassColorAt(-1)).toBe('var(--muted)');
  });
});
