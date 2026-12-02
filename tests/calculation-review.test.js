// Regression tests for the calculation review (issue #40).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  computeAccountStats,
  computeHoldingSeries,
  computeLatestHoldingsSnapshot,
  getHoldingValueAt
} from '../public/shared/calculations.js';
import * as store from '../public/shared/portfolio-store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sample = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../public/samples/sample-portfolio.json'), 'utf8')
);
const NOW = new Date('2026-11-25T12:00:00Z');

describe('net worth in the running year (#40, 1)', () => {
  it('carries accounts without an entry this year over instead of counting them as 0', () => {
    const doc = store.emptyDoc();
    const giro = store.createAccount(doc, { name: 'Giro', category: 'available', year: 2025, month: 11, value: 10000 });
    store.createAccount(doc, { name: 'Riester', category: 'unavailable', year: 2025, month: 11, value: 20000 });
    store.updateAccount(doc, giro, { year: 2026, month: 10, value: 11000 });

    const { accounts, summary } = computeAccountStats(store.toView(doc, NOW), NOW);
    const y2026 = summary.find(s => s.year === 2026);
    expect(y2026.total).toBe(31000);
    expect(y2026.unavailable).toBe(20000);
    expect(y2026.growthTotal).toBe(1000);
    expect(y2026.growthPct).toBeCloseTo(1000 / 30000, 10);
    expect(accounts.find(a => a.name === 'Riester').carriedFrom).toEqual({ 2026: 2025 });
  });

  it('keeps the sample net worth when one month is saved with broker sync', () => {
    const doc = store.importPortfolio(sample);
    const view = store.toView(doc, NOW);
    const snap = computeLatestHoldingsSnapshot(view);
    const entries = view.holdings.filter(h => h.active).map(h => ({
      holdingId: h.id,
      value: view.monthly[2026]?.[h.id]?.values[snap.latestMonth] ?? null,
      contribution: 0
    }));
    store.saveMonth(doc, { year: 2026, month: 10, entries, syncBrokerageAccounts: true });

    const { summary } = computeAccountStats(store.toView(doc, NOW), NOW);
    const y2025 = summary.find(s => s.year === 2025);
    const y2026 = summary.find(s => s.year === 2026);
    // Before the fix, 2026 dropped to the brokerage accounts only (about −59 %).
    expect(y2026.available).toBeCloseTo(y2025.available, 2);
    expect(y2026.growthPct).toBeGreaterThan(-0.2);
  });

  it('does not carry balances into finished years', () => {
    const doc = store.emptyDoc();
    store.createAccount(doc, { name: 'Old', year: 2020, month: 11, value: 500 });
    store.createAccount(doc, { name: 'New', year: 2021, month: 11, value: 700 });
    const { summary } = computeAccountStats(store.toView(doc, NOW), NOW);
    expect(summary.find(s => s.year === 2021).total).toBe(700);
  });

  it('computes growth against the previous year with data across a gap (#40, 10)', () => {
    const portfolio = {
      years: [2022, 2023, 2024],
      accounts: [{ id: 1, name: 'A', category: 'available', values: { 2022: 1000, 2024: 1500 } }]
    };
    const { summary } = computeAccountStats(portfolio, NOW);
    const y2024 = summary.find(s => s.year === 2024);
    expect(y2024.growthBaseYear).toBe(2022);
    expect(y2024.growthTotal).toBe(500);
    expect(y2024.growthPct).toBeCloseTo(0.5, 10);
  });
});

describe('depot snapshot (#40, 2 and 9)', () => {
  it('counts a holding without a value in the latest month with its latest earlier value', () => {
    const doc = store.emptyDoc();
    const h1 = store.createHolding(doc, { name: 'ETF1', year: 2026 });
    const h2 = store.createHolding(doc, { name: 'ETF2', year: 2026 });
    store.saveMonth(doc, { year: 2026, month: 9, entries: [
      { holdingId: h1, value: 1000, contribution: 1000 },
      { holdingId: h2, value: 5000, contribution: 4000 }
    ] });
    store.saveMonth(doc, { year: 2026, month: 10, entries: [{ holdingId: h1, value: 1100, contribution: 0 }] });

    const snap = computeLatestHoldingsSnapshot(store.toView(doc, NOW));
    expect(snap.latestMonth).toBe(10);
    expect(snap.totalVal).toBe(6100);
    expect(snap.totalInv).toBe(5000);
    expect(snap.totalReturn).toBeCloseTo(0.22, 10);
    const etf2 = snap.items.find(i => i.name === 'ETF2');
    expect(etf2).toMatchObject({ curVal: 5000, curInv: 4000, isStale: true, valueYear: 2026, valueMonth: 9 });
  });

  it('returns no total return instead of 0 % without invested capital', () => {
    const snap = computeLatestHoldingsSnapshot({ holdings: [], monthly: {} });
    expect(snap.totalReturn).toBeNull();
  });

  it('finds values across years and counts a recorded 0', () => {
    const portfolio = { monthly: { 2025: { 1: { values: [null, 0, ...Array(10).fill(null)] } } } };
    expect(getHoldingValueAt(portfolio, '1', 2026, 3)).toEqual({ value: 0, year: 2025, month: 1 });
    expect(getHoldingValueAt(portfolio, '1', 2025, 0)).toBeNull();
  });
});

describe('invested capital across year gaps (#40, 3)', () => {
  it('derives the start investment from the latest earlier year', () => {
    const doc = store.emptyDoc();
    const h = store.createHolding(doc, { name: 'E', year: 2024 });
    store.saveMonth(doc, { year: 2024, month: 0, entries: [{ holdingId: h, value: 1000, contribution: 1000 }] });
    store.saveMonth(doc, { year: 2026, month: 0, entries: [{ holdingId: h, value: 1300, contribution: 0 }] });
    expect(doc.monthly[2026][h].startInv).toBe(1000);
    const jan = computeHoldingSeries(store.toView(doc, NOW), 2026, String(h))[0];
    expect(jan.investedCapital).toBe(1000);
    expect(jan.totalReturn).toBeCloseTo(0.3, 10);
  });

  it('propagates later contribution changes across a gap', () => {
    const doc = store.emptyDoc();
    const h = store.createHolding(doc, { name: 'E', year: 2024 });
    store.saveMonth(doc, { year: 2026, month: 0, entries: [{ holdingId: h, value: 1300, contribution: 0 }] });
    store.saveMonth(doc, { year: 2024, month: 0, entries: [{ holdingId: h, value: 1000, contribution: 1000 }] });
    expect(doc.monthly[2026][h].startInv).toBe(1000);
  });

  it('keeps contributions from a CSV import with a year without orders (newest first)', () => {
    const doc = store.emptyDoc();
    const base = { isin: 'DE000TEST001', name: 'Test ETF', currency: 'EUR' };
    store.importTransactions(doc, {
      source: 'test',
      broker: 'Bank',
      syncContributions: true,
      transactions: [
        { ...base, date: '2026-01-15', type: 'buy', shares: 1, price: 120, amount: 120, orderNo: '2' },
        { ...base, date: '2024-01-15', type: 'buy', shares: 10, price: 100, amount: 1000, orderNo: '1' }
      ]
    });
    const id = doc.holdings[0].id;
    expect(doc.monthly[2024][id].startInv).toBe(0);
    expect(doc.monthly[2026][id].startInv).toBe(1000);
  });

  it('repairs stored documents whose slot after a gap lost its start investment', () => {
    const doc = store.emptyDoc();
    const h = store.createHolding(doc, { name: 'E', year: 2024 });
    store.saveMonth(doc, { year: 2024, month: 0, entries: [{ holdingId: h, value: 1000, contribution: 1000 }] });
    store.saveMonth(doc, { year: 2026, month: 0, entries: [{ holdingId: h, value: 1300, contribution: 50 }] });
    store.saveMonth(doc, { year: 2027, month: 0, entries: [{ holdingId: h, value: 1400, contribution: 0 }] });
    doc.monthly[2026][h].startInv = 0; // as saved by the old code
    doc.monthly[2027][h].startInv = 50;
    const loaded = store.loadDoc(JSON.parse(JSON.stringify(doc)));
    expect(loaded.monthly[2026][h].startInv).toBe(1000);
    expect(loaded.monthly[2027][h].startInv).toBe(1050);
  });
});

describe('broker account sync (#40, 4)', () => {
  it('counts holdings left blank this month with their latest value', () => {
    const doc = store.emptyDoc();
    const acc = store.createAccount(doc, { name: 'Depot', category: 'unavailable' });
    store.createBroker(doc, { name: 'Bank', accountId: acc });
    const h1 = store.createHolding(doc, { name: 'A', broker: 'Bank', year: 2026 });
    const h2 = store.createHolding(doc, { name: 'B', broker: 'Bank', year: 2026 });
    store.saveMonth(doc, { year: 2026, month: 9, entries: [
      { holdingId: h1, value: 100, contribution: 0 }, { holdingId: h2, value: 200, contribution: 0 }
    ] });
    store.saveMonth(doc, { year: 2026, month: 10, entries: [{ holdingId: h1, value: 110, contribution: 0 }], syncBrokerageAccounts: true });
    expect(doc.accounts[0].monthlyValues[2026][10]).toBe(310);
  });
});
