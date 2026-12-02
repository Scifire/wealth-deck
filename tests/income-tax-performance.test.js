// Distributions, tax overview and time-weighted return (#91).
import { describe, expect, it } from 'vitest';
import * as store from '../public/shared/portfolio-store.js';
import { distributionsByMonth, distributionsByYear, listDistributions } from '../public/shared/income.js';
import { computeHoldingPerformance, computePerformance, irrOfMonths } from '../public/shared/performance.js';
import { baseRate, computeTaxOverview, holdingTaxType, saverAllowance, vorabpauschale } from '../public/shared/tax.js';

const NOW = new Date('2026-11-28T12:00:00Z');

function record(doc, holdingId, year, values, contributions = []) {
  values.forEach((value, month) => {
    if (value === undefined) return;
    store.saveMonth(doc, { year, month, entries: [{ holdingId, value, contribution: contributions[month] || 0 }] });
  });
}

describe('distribution bookings', () => {
  it('creates, updates and deletes bookings on holdings and accounts', () => {
    const doc = store.emptyDoc();
    const h = store.createHolding(doc, { name: 'Allianz', type: 'Stock', year: 2026 });
    const a = store.createAccount(doc, { name: 'Tagesgeld ING' });
    const d1 = store.createDistribution(doc, { date: '2026-05-10', kind: 'dividend', holdingId: h, amount: '114.40', tax: '30.17' });
    store.createDistribution(doc, { date: '2026-06-30', kind: 'interest', accountId: a, amount: 40 });
    expect(doc.distributions).toHaveLength(2);
    expect(doc.distributions[0]).toMatchObject({ amount: 114.4, tax: 30.17, holdingId: h, accountId: null });

    store.updateDistribution(doc, d1, { date: '2026-05-11', kind: 'dividend', holdingId: h, amount: 120 });
    expect(doc.distributions[0]).toMatchObject({ date: '2026-05-11', amount: 120, tax: null });

    expect(() => store.createDistribution(doc, { date: '2026-01-01', kind: 'interest', amount: 1 })).toThrow(/holding or an account/);
    expect(() => store.createDistribution(doc, { date: '2026-13-01', kind: 'interest', accountId: a, amount: 1 })).toThrow();
    expect(() => store.createDistribution(doc, { date: '2026-01-01', kind: 'bonus', accountId: a, amount: 1 })).toThrow();
    expect(() => store.createDistribution(doc, { date: '2026-01-01', kind: 'interest', accountId: a, amount: -1 })).toThrow();

    store.deleteAccount(doc, a);
    expect(doc.distributions).toHaveLength(1);
    store.deleteDistribution(doc, d1);
    expect(doc.distributions).toHaveLength(0);
  });

  it('survives export and import and merges imported dividend transactions', () => {
    const doc = store.emptyDoc();
    const h = store.createHolding(doc, { name: 'Vanguard FTSE All-World', type: 'ETF', taxType: 'equityFund', year: 2026 });
    const a = store.createAccount(doc, { name: 'Tagesgeld' });
    store.createDistribution(doc, { date: '2026-03-25', kind: 'distribution', holdingId: h, amount: 100 });
    store.createDistribution(doc, { date: '2026-03-31', kind: 'interest', accountId: a, amount: 20 });
    store.setBaseRates(doc, { 2026: '3.1', 2025: '' });
    doc.transactions.push({ id: 999, holdingId: h, date: '2026-06-20', type: 'dividend', shares: 0, amount: 50, taxes: 5, source: 'umweltbank' });

    const copy = store.importPortfolio(store.toView(doc, NOW));
    const view = store.toView(copy, NOW);
    expect(view.distributions).toHaveLength(2);
    expect(view.baseRates).toEqual({ 2026: 3.1 });
    expect(view.holdings[0].taxType).toBe('equityFund');

    const list = listDistributions(view);
    expect(list.map(d => d.amount)).toEqual([50, 20, 100]);
    expect(list[0]).toMatchObject({ imported: true, kind: 'distribution' });
    expect(distributionsByYear(list)[2026]).toMatchObject({ distribution: 150, interest: 20, total: 170, tax: 5 });
    expect(distributionsByMonth(list, 2026)[2].total).toBe(120);
  });

  it('loads stored documents without the new fields', () => {
    const doc = store.emptyDoc();
    delete doc.distributions;
    delete doc.baseRates;
    const loaded = store.loadDoc(doc);
    expect(loaded.distributions).toEqual([]);
    expect(loaded.baseRates).toEqual({});
  });
});

describe('tax overview', () => {
  it('derives tax types and allowances', () => {
    expect(holdingTaxType({ type: 'Stock' })).toBe('stock');
    expect(holdingTaxType({ type: 'ETF' })).toBe('equityFund');
    expect(holdingTaxType({ type: 'Other' })).toBe('other');
    expect(holdingTaxType({ type: 'ETF', taxType: 'mixedFund' })).toBe('mixedFund');
    expect(saverAllowance(2022)).toBe(801);
    expect(saverAllowance(2023)).toBe(1000);
    expect(baseRate(2025)).toBe(2.53);
    expect(baseRate(2025, { 2025: 2.6 })).toBe(2.6);
  });

  it('computes the Vorabpauschale of an accumulating ETF', () => {
    const doc = store.emptyDoc();
    const h = store.createHolding(doc, { name: 'MSCI World Acc', type: 'ETF', year: 2024 });
    record(doc, h, 2024, [...Array(11), 30000]);
    record(doc, h, 2025, [...Array(11), 35900]);
    const view = store.toView(doc, NOW);
    const row = vorabpauschale(view, view.holdings[0], 2025, { now: NOW, distByYear: new Map() });
    expect(row.base).toBeCloseTo(30000 * 0.0253 * 0.7, 2); // 531.30
    expect(row.amount).toBeCloseTo(531.3, 2);
    expect(row.taxable).toBeCloseTo(371.91, 2);
    expect(row.forecast).toBe(false);
  });

  it('caps the Vorabpauschale at the value increase and deducts distributions', () => {
    const doc = store.emptyDoc();
    const em = store.createHolding(doc, { name: 'EM', type: 'ETF', year: 2024 });
    const dist = store.createHolding(doc, { name: 'All-World Dist', type: 'ETF', year: 2024 });
    record(doc, em, 2024, [...Array(11), 8000]);
    record(doc, em, 2025, [...Array(11), 8090]);
    record(doc, dist, 2024, [...Array(11), 34000]);
    record(doc, dist, 2025, [...Array(11), 37100]);
    store.createDistribution(doc, { date: '2025-09-25', kind: 'distribution', holdingId: dist, amount: 640 });
    const view = store.toView(doc, NOW);
    const { vorab } = computeTaxOverview(view, { now: NOW });
    const emRow = vorab.find(r => r.holdingId === em && r.year === 2025);
    expect(emRow.amount).toBe(90);
    expect(emRow.capped).toBe(true);
    const distRow = vorab.find(r => r.holdingId === dist && r.year === 2025);
    expect(distRow.amount).toBe(0);
    expect(distRow.coveredByDistributions).toBe(true);
  });

  it('adds up a year with partial exemption, loss pots and the allowance', () => {
    const doc = store.emptyDoc();
    const stockA = store.createHolding(doc, { name: 'Stock A', type: 'Stock', year: 2026, startInv: 1000 });
    const stockB = store.createHolding(doc, { name: 'Stock B', type: 'Stock', year: 2026, startInv: 1000 });
    const fund = store.createHolding(doc, { name: 'Fund', type: 'ETF', year: 2026, startInv: 2000 });
    const tagesgeld = store.createAccount(doc, { name: 'Tagesgeld ING' });
    record(doc, stockA, 2026, [1100, 0], [0, -2240]); // gain 1,240
    record(doc, stockB, 2026, [900, 0], [0, -580]); // loss 420
    record(doc, fund, 2026, [2500, 0], [0, -4180]); // gain 2,180, 30 % exempt
    store.createDistribution(doc, { date: '2026-03-31', kind: 'interest', accountId: tagesgeld, amount: 470 });
    store.createDistribution(doc, { date: '2026-05-10', kind: 'dividend', holdingId: stockA, amount: 560 });
    store.setTaxExemptions(doc, [{ year: 2026, bank: 'ING', amount: 700 }, { year: 2026, bank: 'UmweltBank', amount: 300 }]);

    const { years } = computeTaxOverview(store.toView(doc, NOW), { now: NOW });
    const y = years.find(x => x.year === 2026);
    expect(y.stockSalesNet).toBe(820);
    expect(y.fundSalesTaxable).toBe(1526);
    expect(y.taxable).toBe(470 + 560 + 820 + 1526);
    expect(y.allowance).toBe(1000);
    expect(y.allowanceUsed).toBe(1000);
    expect(y.tax).toBeCloseTo((3376 - 1000) * 0.26375, 2);
    // Interest from "Tagesgeld ING" is matched to the ING order; the holdings have no broker
    const ing = y.banks.find(b => b.bank === 'ING');
    expect(ing).toMatchObject({ income: 470, used: 470, free: 230 });
  });

  it('carries stock losses forward and keeps them away from other income', () => {
    const doc = store.emptyDoc();
    const stock = store.createHolding(doc, { name: 'Loser', type: 'Stock', year: 2025, startInv: 1000 });
    const acc = store.createAccount(doc, { name: 'Giro' });
    record(doc, stock, 2025, [800, 0], [0, -620]); // loss 380
    store.createDistribution(doc, { date: '2025-12-31', kind: 'interest', accountId: acc, amount: 400 });
    const { years } = computeTaxOverview(store.toView(doc, NOW), { now: NOW });
    const y2025 = years.find(x => x.year === 2025);
    expect(y2025.taxable).toBe(400);
    expect(y2025.lossCarryStock).toBe(380);
  });
});

describe('time-weighted return and IRR', () => {
  it('is not changed by a large deposit, unlike the simple return', () => {
    const doc = store.emptyDoc();
    const h = store.createHolding(doc, { name: 'ETF', type: 'ETF', year: 2025, startInv: 10000 });
    // +10 % in January, then a deposit of 90,000 in a flat February
    record(doc, h, 2025, [11000, 101000], [0, 90000]);
    const perf = computePerformance(store.toView(doc, NOW));
    expect(perf.months).toHaveLength(2);
    expect(perf.months[0].r).toBeCloseTo(0.1, 6); // first month: start investment counts from the start
    expect(perf.months[1].r).toBeCloseTo(0, 6);
    const y = perf.years[0];
    expect(y.partial).toBe(true);
    expect(y.ttwror).toBeCloseTo(0.1, 6);
    expect(y.simpleReturn).toBeCloseTo(1000 / 100000, 6);
    expect(y.irr).toBeGreaterThan(0);
    expect(y.irr).toBeLessThan(0.1);
  });

  it('chains years and annualises over the whole period', () => {
    const doc = store.emptyDoc();
    const h = store.createHolding(doc, { name: 'ETF', type: 'ETF', year: 2024, startInv: 1000 });
    const values2024 = Array.from({ length: 12 }, (_, m) => 1000 * 1.01 ** (m + 1));
    const values2025 = Array.from({ length: 12 }, (_, m) => 1000 * 1.01 ** (m + 13));
    record(doc, h, 2024, values2024);
    record(doc, h, 2025, values2025);
    const perf = computePerformance(store.toView(doc, NOW));
    expect(perf.years.map(y => y.year)).toEqual([2024, 2025]);
    expect(perf.years[1].ttwror).toBeCloseTo(1.01 ** 12 - 1, 6);
    expect(perf.total.ttwror).toBeCloseTo(1.01 ** 24 - 1, 6);
    expect(perf.total.ttwrorPa).toBeCloseTo(1.01 ** 12 - 1, 6);
    expect(perf.total.irrPa).toBeCloseTo(1.01 ** 12 - 1, 4);
  });

  it('counts distributions as return and ends a holding with its sale', () => {
    const doc = store.emptyDoc();
    const h = store.createHolding(doc, { name: 'Dist', type: 'ETF', year: 2025, startInv: 1000 });
    record(doc, h, 2025, [1000, 1000, 0], [0, 0, -1000]);
    store.createDistribution(doc, { date: '2025-02-15', kind: 'distribution', holdingId: h, amount: 30 });
    const [p] = computeHoldingPerformance(store.toView(doc, NOW));
    expect(p.months).toBe(3);
    expect(p.ttwror).toBeCloseTo(0.03, 6);
    expect(p.dist).toBe(30);
  });

  it('treats an archived holding without a sale as leaving the depot, not as a loss', () => {
    const doc = store.emptyDoc();
    const kept = store.createHolding(doc, { name: 'Kept', type: 'ETF', year: 2025, startInv: 1000 });
    const gone = store.createHolding(doc, { name: 'Gone', type: 'ETF', year: 2025, startInv: 1000 });
    record(doc, kept, 2025, [1000, 1000, 1000]);
    record(doc, gone, 2025, [1000]);
    store.updateHolding(doc, gone, { active: false });
    const perf = computePerformance(store.toView(doc, NOW));
    expect(perf.total.ttwror).toBeCloseTo(0, 8);
    expect(perf.total.gain).toBeCloseTo(0, 8);
    expect(perf.total.irr).toBeCloseTo(0, 6);
  });

  it('solves the IRR of a simple cash flow', () => {
    const monthly = irrOfMonths([{ start: 100, end: 101, inFresh: 0, inMid: 0, out: 0, dist: 0 }]);
    expect(monthly).toBeCloseTo(0.01, 8);
    expect(irrOfMonths([])).toBeNull();
  });
});
