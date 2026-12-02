import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  computeAccountStats,
  computeHoldingSeries,
  computeLatestHoldingsSnapshot,
  computeMonthlyAggregate,
  fmtCompactEUR,
  fmtEUR,
  fmtPct,
  setNumberLocale
} from '../public/shared/calculations.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const seed = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../public/samples/sample-portfolio.json'), 'utf8')
);

describe('calculations.js', () => {
  it('computes exact annual net worth stats from the sample portfolio', () => {
    const { summary } = computeAccountStats(seed);
    const y2025 = summary.find(s => s.year === 2025);
    expect(y2025).toBeDefined();
    expect(y2025.available).toBeCloseTo(21581.55, 2);
    expect(y2025.unavailable).toBeCloseTo(76912.14, 2);
    expect(y2025.total).toBeCloseTo(98493.69, 2);
    expect(y2025.growthTotal).toBeCloseTo(12593.88, 2);
    expect(y2025.growthPct).toBeCloseTo(0.1466113, 5);
  });

  it('always counts a Riester account as unavailable wealth in totals', () => {
    const { accounts } = computeAccountStats(seed);
    const riester = accounts.find(a => a.name.toLowerCase().includes('riester'));
    expect(riester.category).toBe('unavailable');
  });

  it('computes monthly holding series with cashflow-adjusted price change and cross-year January continuity', () => {
    const tech2026 = computeHoldingSeries(seed, 2026, 'tech_etf');
    expect(tech2026).toHaveLength(12);
    // Jan 2026: startInv=7800 + contribution=100 -> 7900, val=9789.12, prev(Dec 2025)=9709.12
    expect(tech2026[0].investedCapital).toBe(7900);
    expect(tech2026[0].totalReturn).toBeCloseTo(9789.12 / 7900 - 1, 5);
    expect(tech2026[0].monthlyChange).toBeCloseTo((9789.12 - 100) / 9709.12 - 1, 5);

    // Oct 2026 (index 9)
    expect(tech2026[9].investedCapital).toBe(8800);
    expect(tech2026[9].totalReturn).toBeCloseTo(11931.09 / 8800 - 1, 5);

    // Nov & Dec 2026 are empty -> null return & null change (no #DIV/0! or -100%)
    expect(tech2026[10].value).toBeNull();
    expect(tech2026[10].totalReturn).toBeNull();
    expect(tech2026[10].monthlyChange).toBeNull();
  });

  it('computes latest active holdings snapshot for October 2026', () => {
    const snap = computeLatestHoldingsSnapshot(seed);
    expect(snap.latestYear).toBe(2026);
    expect(snap.latestMonth).toBe(9); // October
    expect(snap.activeItems).toHaveLength(7); // Clean Energy ETF is inactive/sold
    expect(snap.totalVal).toBeCloseTo(40218.23, 2);
    expect(snap.totalInv).toBeCloseTo(34800, 2);
    expect(snap.totalProfit).toBeCloseTo(5418.23, 2);
    expect(snap.totalReturn).toBeCloseTo(5418.23 / 34800, 5);
  });

  it('keeps a new holding without values active but out of the totals', () => {
    const withNew = {
      ...seed,
      holdings: [...seed.holdings, { id: 'fresh', name: 'Fresh ETF', wkn: '', broker: 'Musterbank', active: true }],
      monthly: { ...seed.monthly, 2026: { ...seed.monthly[2026], fresh: { startInv: 500, values: Array(12).fill(null), contributions: Array(12).fill(0) } } }
    };
    const snap = computeLatestHoldingsSnapshot(withNew);
    const fresh = snap.items.find(h => h.id === 'fresh');
    expect(fresh.isExited).toBe(false);
    expect(fresh.hasCurrentValue).toBe(false);
    expect(snap.activeItems).toHaveLength(7);
    expect(snap.totalInv).toBeCloseTo(34800, 2);
  });

  it('aggregates monthly portfolio totals cleanly', () => {
    const agg = computeMonthlyAggregate(seed, 2026);
    expect(agg[0].sum).toBeCloseTo(39643.5, 2);
    expect(agg[10].sum).toBeNull();
  });

  it('uses the latest month of each account for the running year (#7)', () => {
    const months = (entries) => Object.assign(Array(12).fill(null), entries);
    const portfolio = {
      years: [2025, 2026],
      accounts: [
        {
          name: 'Giro', category: 'available',
          values: { 2025: 1000, 2026: 1500 }, valueMonths: { 2025: 11, 2026: 9 },
          monthlyValues: { 2025: months({ 11: 1000 }), 2026: months({ 2: 1200, 9: 1500 }) }
        },
        {
          name: 'Fixed', category: 'unavailable',
          values: { 2025: 5000, 2026: 5100 }, valueMonths: { 2025: 11, 2026: 3 },
          monthlyValues: { 2025: months({ 11: 5000 }), 2026: months({ 3: 5100 }) }
        }
      ]
    };
    const { summary } = computeAccountStats(portfolio);
    const y2026 = summary.find(s => s.year === 2026);
    expect(y2026.total).toBe(6600);
    expect(y2026.month).toBe(9);
    expect(summary.find(s => s.year === 2025).month).toBe(11);
  });

  it('formats currency and percentages in the default English locale', () => {
    setNumberLocale('en-GB');
    expect(fmtEUR(1234.5)).toBe('€1,234.50');
    expect(fmtPct(0.18067)).toBe('+18.07%');
    expect(fmtPct(-0.1432)).toBe('-14.32%');
    expect(fmtCompactEUR(156000)).toBe('€156k');
  });

  it('formats currency and percentages in de-DE locale', () => {
    setNumberLocale('de-DE');
    expect(fmtEUR(1234.5)).toContain('1.234,50');
    expect(fmtEUR(null)).toBe('—');
    expect(fmtPct(0.18067)).toBe('+18,07\u00a0%');
    expect(fmtPct(-0.1432)).toBe('-14,32\u00a0%');
    expect(fmtPct(null)).toBe('—');
    expect(fmtCompactEUR(156000)).toBe('156k\u00a0€');
    setNumberLocale('en-GB');
  });
});
