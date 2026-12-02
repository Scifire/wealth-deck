import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as store from '../public/shared/portfolio-store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../public/samples/sample-portfolio.json'), 'utf8'));

const expectCode = (fn, code) => {
  let error;
  try {
    fn();
  } catch (err) {
    error = err;
  }
  expect(error).toBeInstanceOf(store.StoreError);
  expect(error.code).toBe(code);
};

const accountByName = (view, name) => view.accounts.find(a => a.name === name);

describe('portfolio store: accounts, tax exemptions, brokers and holdings', () => {
  let doc;

  beforeEach(() => {
    doc = store.emptyDoc();
  });

  it('starts empty with the current year', () => {
    const view = store.toView(doc);
    expect(view).toEqual({
      years: [new Date().getFullYear()],
      accounts: [],
      taxExemptions: [],
      brokers: [],
      assetClasses: [],
      holdings: [],
      monthly: {},
      transactions: [],
      etfData: {},
      layouts: {},
      distributions: [],
      baseRates: {}
    });
  });

  it('edits account name, category and several yearly values at once (#5)', () => {
    const id = store.createAccount(doc, { name: 'Savings', category: 'available', year: 2024, value: 1000 });
    store.updateAccount(doc, id, {
      name: 'Savings Musterbank',
      category: 'unavailable',
      values: { 2024: null, 2025: 1500.5, 2026: '2000' }
    });
    const acc = store.toView(doc).accounts[0];
    expect(acc.name).toBe('Savings Musterbank');
    expect(acc.category).toBe('unavailable');
    expect(acc.values).toEqual({ 2025: 1500.5, 2026: 2000 });
  });

  it('rejects invalid account edits', () => {
    const id = store.createAccount(doc, { name: 'Cash', year: 2025, value: 10 });
    expectCode(() => store.updateAccount(doc, id, { values: { 2025: 'abc' } }), 'INVALID_ACCOUNT_VALUE');
    expectCode(() => store.updateAccount(doc, id, { values: { 12: 5 } }), 'INVALID_YEAR');
    expectCode(() => store.updateAccount(doc, id, { name: '  ' }), 'ACCOUNT_NAME_REQUIRED');
    expectCode(() => store.updateAccount(doc, id, { year: 2026, month: 12, value: 1 }), 'INVALID_MONTH');
    expectCode(() => store.updateAccount(doc, 999, { name: 'x' }), 'ACCOUNT_NOT_FOUND');
    expectCode(() => store.createAccount(doc, { name: '' }), 'ACCOUNT_NAME_REQUIRED');
    expect(store.toView(doc).accounts[0]).toMatchObject({ name: 'Cash', values: { 2025: 10 } });
  });

  it('adds and removes tax exemption orders freely (#6)', () => {
    store.setTaxExemptions(doc, [
      { bank: 'Musterbank', amount: 300 },
      { bank: 'Lindenbank', amount: 300 },
      { bank: 'Crowd platform', amount: 200 },
      { bank: 'DKB', amount: 200 }
    ]);
    let view = store.toView(doc);
    expect(view.taxExemptions.map(f => f.bank)).toEqual(['Musterbank', 'Lindenbank', 'Crowd platform', 'DKB']);
    expect(view.taxExemptions[0].year).toBe(new Date().getFullYear());

    store.setTaxExemptions(doc, [{ bank: 'Musterbank', amount: 1000 }]);
    expect(store.toView(doc).taxExemptions).toHaveLength(1);

    store.setTaxExemptions(doc, []);
    view = store.toView(doc);
    expect(view.taxExemptions).toHaveLength(0);

    expectCode(() => store.setTaxExemptions(doc, [{ bank: 'Musterbank', amount: -5 }]), 'INVALID_EXEMPTION_AMOUNT');
  });

  it('manages brokers and requires holdings to use a known broker (#8)', () => {
    expectCode(() => store.createHolding(doc, { name: 'World', broker: 'Musterbank' }), 'UNKNOWN_BROKER');

    const brokerId = store.createBroker(doc, { name: 'Musterbank' });
    expect(store.toView(doc).brokers).toEqual([{ id: brokerId, name: 'Musterbank', accountId: null }]);
    expectCode(() => store.createBroker(doc, { name: 'musterbank' }), 'BROKER_EXISTS');
    expectCode(() => store.createBroker(doc, { name: ' ' }), 'BROKER_NAME_REQUIRED');

    // Broker lookup is case-insensitive and stores the broker's spelling
    const worldId = store.createHolding(doc, { name: 'World', broker: 'musterbank' });
    expect(store.toView(doc).holdings[0].broker).toBe('Musterbank');

    // Holdings without broker and without numbers are fine (blank fields)
    store.createHolding(doc, { name: 'Gold', defaultSavingsPlan: '', startInv: '' });
    expect(store.toView(doc).holdings.find(h => h.name === 'Gold')).toMatchObject({ broker: '', defaultSavingsPlan: 0 });

    // Renaming carries over to holdings
    store.updateBroker(doc, brokerId, { name: 'Musterbank Direct' });
    expect(store.toView(doc).holdings.find(h => h.name === 'World').broker).toBe('Musterbank Direct');

    // A broker in use cannot be deleted; deleting the holding frees it
    expectCode(() => store.deleteBroker(doc, brokerId), 'BROKER_IN_USE');
    store.deleteHolding(doc, worldId);
    store.deleteBroker(doc, brokerId);
    expect(store.toView(doc).brokers).toHaveLength(0);
    expectCode(() => store.deleteBroker(doc, brokerId), 'BROKER_NOT_FOUND');
  });

  it('reactivates an archived holding and edits it', () => {
    store.createBroker(doc, { name: 'Musterbank' });
    const id = store.createHolding(doc, { name: 'World', broker: 'Musterbank' });
    store.updateHolding(doc, id, { active: false });
    expect(store.toView(doc).holdings[0].active).toBe(false);
    store.updateHolding(doc, id, { active: true, defaultSavingsPlan: 75, broker: '' });
    expect(store.toView(doc).holdings[0]).toMatchObject({ active: true, defaultSavingsPlan: 75, broker: '' });
    expectCode(() => store.updateHolding(doc, id, { name: '' }), 'NAME_REQUIRED');
    expectCode(() => store.updateHolding(doc, 999, { name: 'x' }), 'HOLDING_NOT_FOUND');
  });

  it('syncs holding totals into the account linked to a broker', () => {
    const accountId = store.createAccount(doc, { name: 'My depot', category: 'unavailable' });
    store.createBroker(doc, { name: 'Musterbank', accountId });
    const h1 = store.createHolding(doc, { name: 'A', broker: 'Musterbank' });
    const h2 = store.createHolding(doc, { name: 'B', broker: 'Musterbank' });
    const h3 = store.createHolding(doc, { name: 'Archived', broker: 'Musterbank' });
    store.updateHolding(doc, h3, { active: false });

    store.saveMonth(doc, {
      year: 2026,
      month: 3,
      entries: [{ holdingId: h1, value: 100.25 }, { holdingId: h2, value: 50 }, { holdingId: h3, value: 999 }],
      syncBrokerageAccounts: true
    });
    expect(store.toView(doc).accounts[0].monthlyValues[2026][3]).toBe(150.25);
  });

  it('syncs broker accounts without touching other balances when none are sent', () => {
    const depotId = store.createAccount(doc, { name: 'Depot' });
    const savingsId = store.createAccount(doc, { name: 'Savings' });
    store.createBroker(doc, { name: 'Musterbank', accountId: depotId });
    const h = store.createHolding(doc, { name: 'A', broker: 'Musterbank' });

    store.saveMonth(doc, { year: 2026, month: 4, entries: [{ holdingId: h, value: 80 }], accounts: [], syncBrokerageAccounts: true });
    const view = store.toView(doc).accounts;
    expect(view.find(a => a.id === depotId).monthlyValues[2026][4]).toBe(80);
    expect(view.find(a => a.id === savingsId).monthlyValues?.[2026]?.[4] ?? null).toBeNull();
  });

  it('unlinks brokers when their account is deleted', () => {
    const accountId = store.createAccount(doc, { name: 'Depot' });
    const brokerId = store.createBroker(doc, { name: 'Musterbank', accountId });
    store.deleteAccount(doc, accountId);
    expect(store.toView(doc).brokers).toEqual([{ id: brokerId, name: 'Musterbank', accountId: null }]);
  });
});

describe('portfolio store: monthly entries', () => {
  it('saves values and contributions and derives start investments', () => {
    const doc = store.emptyDoc();
    const id = store.createHolding(doc, { name: 'World', startInv: 1000, year: 2024 });

    store.saveMonth(doc, { year: 2024, month: 0, entries: [{ holdingId: id, value: 1100, contribution: 100 }] });
    store.saveMonth(doc, { year: 2024, month: 1, entries: [{ holdingId: id, value: 1250, contribution: '50' }] });
    // A new year starts with last year's start + contributions
    store.saveMonth(doc, { year: 2025, month: 0, entries: [{ holdingId: id, value: 1300, contribution: 0 }] });
    let view = store.toView(doc);
    expect(view.monthly[2024][String(id)].values.slice(0, 2)).toEqual([1100, 1250]);
    expect(view.monthly[2024][String(id)].contributions.slice(0, 2)).toEqual([100, 50]);
    expect(view.monthly[2025][String(id)].startInv).toBe(1150);

    // Changing an earlier contribution propagates to later consecutive years
    store.saveMonth(doc, { year: 2024, month: 2, entries: [{ holdingId: id, value: null, contribution: 25.5 }] });
    view = store.toView(doc);
    expect(view.monthly[2025][String(id)].startInv).toBe(1175.5);
  });

  it('validates the month, year and numbers and skips unknown holdings and accounts', () => {
    const doc = store.emptyDoc();
    const id = store.createHolding(doc, { name: 'World' });
    expectCode(() => store.saveMonth(doc, { year: 1800, month: 0 }), 'INVALID_YEAR');
    expectCode(() => store.saveMonth(doc, { year: 2026, month: 12 }), 'INVALID_MONTH');
    expectCode(() => store.saveMonth(doc, { year: 2026, month: 0, entries: [{ holdingId: id, value: 'x' }] }),
      'INVALID_HOLDING_VALUE');
    const accountId = store.createAccount(doc, { name: 'Cash' });
    expectCode(() => store.saveMonth(doc, { year: 2026, month: 0, accounts: [{ accountId, value: 'x' }] }),
      'INVALID_ACCOUNT_VALUE');
    store.saveMonth(doc, {
      year: 2026, month: 0,
      entries: [{ holdingId: 999, value: 1 }],
      accounts: [{ accountId: 999, value: 1 }, { accountId, value: '' }]
    });
    expect(store.toView(doc).monthly[2026]?.['999']).toBeUndefined();
    expect(store.toView(doc).accounts[0].monthlyValues).toEqual({});
  });
});

describe('portfolio store: sample, export and import', () => {
  it('loads the sample portfolio with brokers linked to their accounts', () => {
    const view = store.toView(store.importPortfolio(SAMPLE));
    expect(view.holdings).toHaveLength(8);
    expect(view.accounts.length).toBeGreaterThan(5);
    const accountName = (id) => view.accounts.find(a => a.id === id)?.name;
    expect(view.brokers.map(b => [b.name, accountName(b.accountId)])).toEqual([
      ['Lindenbank', 'Brokerage Lindenbank'],
      ['Musterbank', 'Brokerage Musterbank']
    ]);
    // Yearly sample values are imported as December balances
    const giro = accountByName(view, 'Checking Musterbank');
    expect(giro.monthlyValues[2025][11]).toBe(2780.45);
    expect(giro.valueMonths[2025]).toBe(11);
  });

  it('stores account balances per month and reports the latest month per year (#7)', () => {
    const doc = store.importPortfolio(SAMPLE);
    const giro = accountByName(store.toView(doc), 'Checking Musterbank');
    const depotMuster = accountByName(store.toView(doc), 'Brokerage Musterbank');

    store.saveMonth(doc, { year: 2026, month: 2, accounts: [{ accountId: giro.id, value: 3000 }] });
    store.saveMonth(doc, { year: 2026, month: 9, accounts: [{ accountId: giro.id, value: 3500 }], syncBrokerageAccounts: true });
    let view = store.toView(doc);
    let g = view.accounts.find(a => a.id === giro.id);
    expect(g.monthlyValues[2026][2]).toBe(3000);
    expect(g.values[2026]).toBe(3500);
    expect(g.valueMonths[2026]).toBe(9);

    // The Musterbank brokerage account is synced for October, matching the Musterbank holdings of that month
    const musterIds = new Set(view.holdings.filter(h => h.broker === 'Musterbank' && h.active).map(h => String(h.id)));
    const musterOct = Object.entries(view.monthly[2026])
      .filter(([hid]) => musterIds.has(hid))
      .reduce((sum, [, h]) => sum + (h.values[9] || 0), 0);
    const depot = view.accounts.find(a => a.id === depotMuster.id);
    expect(depot.valueMonths[2026]).toBe(9);
    expect(depot.values[2026]).toBeCloseTo(musterOct, 2);

    // In the running year, editing by year stores the current month and keeps
    // the earlier months (#72)
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-27T12:00:00Z'));
    try {
      store.updateAccount(doc, giro.id, { year: 2026, value: 3600 });
    } finally {
      vi.useRealTimers();
    }
    g = store.toView(doc).accounts.find(a => a.id === giro.id);
    expect(g.monthlyValues[2026][10]).toBe(3600);
    expect(g.monthlyValues[2026][9]).toBe(3500);
    expect(g.valueMonths[2026]).toBe(10);

    // In a past year, editing by year changes the balance shown (its latest month)
    store.updateAccount(doc, giro.id, { year: 2025, value: 2800 });
    g = store.toView(doc).accounts.find(a => a.id === giro.id);
    expect(g.monthlyValues[2025][11]).toBe(2800);

    // A single month can be cleared; the year then falls back to the earlier month
    store.updateAccount(doc, giro.id, { year: 2026, month: 10, value: null });
    store.updateAccount(doc, giro.id, { year: 2026, month: 9, value: null });
    g = store.toView(doc).accounts.find(a => a.id === giro.id);
    expect(g.values[2026]).toBe(3000);
    expect(g.valueMonths[2026]).toBe(2);

    // Export/import keeps the monthly history
    view = store.toView(store.importPortfolio(JSON.parse(JSON.stringify(store.toView(doc)))));
    const imported = accountByName(view, 'Checking Musterbank');
    expect(imported.monthlyValues[2026][2]).toBe(3000);
    expect(imported.monthlyValues[2025][11]).toBe(2800);
  });

  it('round-trips an export through import, including brokers and holdings', () => {
    const doc = store.importPortfolio(SAMPLE);
    store.createHolding(doc, { name: 'Core MSCI EM', wkn: 'A2AFCZ', broker: 'Musterbank', defaultSavingsPlan: 50, startInv: 500, year: 2026 });
    const exported = JSON.parse(JSON.stringify(store.toView(doc)));
    const reimported = store.toView(store.importPortfolio(exported));

    const strip = (view) => ({
      accounts: view.accounts.map(({ id: _id, ...rest }) => rest),
      holdings: view.holdings.map(({ id: _id, ...rest }) => rest),
      brokers: view.brokers.map(b => [b.name, view.accounts.find(a => a.id === b.accountId)?.name ?? null]),
      taxExemptions: view.taxExemptions.map(({ id: _id, ...rest }) => rest),
      monthly: Object.fromEntries(Object.entries(view.monthly).map(([y, slots]) => [y,
        Object.fromEntries(Object.entries(slots).map(([hid, slot]) =>
          [view.holdings.find(h => String(h.id) === hid).name, slot]))]))
    });
    expect(strip(reimported)).toEqual(strip(exported));

    // Older exports without a broker list get brokers from their holdings
    const legacy = { ...exported };
    delete legacy.brokers;
    expect(store.toView(store.importPortfolio(legacy)).brokers.map(b => b.name)).toEqual(['Lindenbank', 'Musterbank']);
  });

  it('imports older exports with watchlist fields and keeps ISINs (#57)', () => {
    const exported = {
      ...store.toView(store.importPortfolio(SAMPLE)),
      watchlist: [{ id: 1, isin: 'IE00B4L5Y983', name: 'MSCI World', note: '' }],
      manualPrices: { IE00B4L5Y983: { price: 100, date: '2026-11-25' } }
    };
    exported.holdings[0].isin = 'IE00B4L5Y983';
    const doc = store.importPortfolio(exported);
    expect(doc).not.toHaveProperty('watchlist');
    expect(doc).not.toHaveProperty('manualPrices');
    expect(store.toView(doc).holdings[0].isin).toBe('IE00B4L5Y983');
  });

  it('rejects payloads that are not a portfolio and unknown portfolio formats', () => {
    expect(() => store.importPortfolio(null)).toThrow(store.StoreError);
    expect(() => store.importPortfolio([1, 2])).toThrow(store.StoreError);
    expect(store.loadDoc(null)).toEqual(store.emptyDoc());
    expectCode(() => store.loadDoc({ format: 'other', version: 1 }), 'PORTFOLIO_FORMAT_UNSUPPORTED');
  });
});

describe('portfolio store: holding identifiers (#31)', () => {
  const freshDoc = () => store.loadDoc(null);

  it('validates ISIN check digits', () => {
    expect(store.isValidIsin('LU2195226068')).toBe(true);
    expect(store.isValidIsin('IE00B4L5Y983')).toBe(true);
    expect(store.isValidIsin('DE000A1JA1R6')).toBe(false);
    expect(store.isValidIsin('IE00B4L5Y984')).toBe(false);
    expect(store.isValidIsin('A1JA1R')).toBe(false);
  });

  it('rejects an invalid ISIN', () => {
    expect(() => store.createHolding(freshDoc(), { name: 'X', isin: 'IE00B4L5Y984' })).toThrow(/Invalid ISIN/);
  });

  it('moves an ISIN typed into the WKN field to the ISIN field', () => {
    const doc = freshDoc();
    const id = store.createHolding(doc, { name: 'S&P 500', wkn: 'lu2195226068' });
    const h = doc.holdings.find(x => x.id === id);
    expect(h.isin).toBe('LU2195226068');
    expect(h.wkn).toBe('');
  });

  it('derives the WKN from a German ISIN', () => {
    const doc = freshDoc();
    const id = store.createHolding(doc, { name: 'DE fund', wkn: 'DE0008474503' });
    const h = doc.holdings.find(x => x.id === id);
    expect(h.isin).toBe('DE0008474503');
    expect(h.wkn).toBe('847450');
  });

  it('keeps WKN and ISIN when both are entered correctly', () => {
    const doc = freshDoc();
    const id = store.createHolding(doc, { name: 'World', wkn: 'A0RPWH', isin: 'ie00b4l5y983' });
    store.updateHolding(doc, id, { name: 'World' });
    const h = doc.holdings.find(x => x.id === id);
    expect(h).toMatchObject({ wkn: 'A0RPWH', isin: 'IE00B4L5Y983' });
  });
});
