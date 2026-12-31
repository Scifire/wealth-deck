// Issue #9: a broker-linked account must agree with the holdings in every year.
import { describe, expect, it } from 'vitest';
import { computeAccountStats } from '../public/shared/calculations.js';
import { computeAssetClassBreakdown } from '../public/shared/asset-classes.js';
import * as store from '../public/shared/portfolio-store.js';

const NOW = new Date('2026-12-31T12:00:00Z');

function setup() {
  const doc = store.emptyDoc();
  store.ensureAssetClasses(doc, ['ETF']);
  const etfClass = doc.assetClasses[0].id;
  // Stored balances which do not match the holdings, e.g. from an import
  const depot = store.createAccount(doc, { name: 'Depot', year: 2025, month: 11, value: 100, assetClassId: etfClass });
  store.updateAccount(doc, depot, { year: 2026, month: 11, value: 200 });
  store.createBroker(doc, { name: 'ING', accountId: depot });
  const a = store.createHolding(doc, { name: 'A', broker: 'ING' });
  const b = store.createHolding(doc, { name: 'B', broker: 'ING' });
  const save = (year, month, va, vb) => store.saveMonth(doc, {
    year, month, entries: [{ holdingId: a, value: va }, { holdingId: b, value: vb }]
  });
  return { doc, depot, etfClass, b, save };
}

function results(doc, etfClass) {
  const view = store.toView(doc, NOW);
  const stats = computeAccountStats(view, NOW);
  return {
    net: Object.fromEntries(stats.summary.filter(s => s.hasData).map(s => [s.year, s.total])),
    etf: Object.fromEntries(computeAssetClassBreakdown(view, stats).map(r => [r.year, r.values[etfClass]]))
  };
}

describe('broker-linked accounts (#9)', () => {
  it('show the holdings total in every year', () => {
    const { doc, etfClass, save } = setup();
    save(2025, 11, 1000, 500);
    save(2026, 11, 2000, 700);
    const { net, etf } = results(doc, etfClass);
    expect(net).toEqual({ 2025: 1500, 2026: 2700 });
    expect(etf).toEqual({ 2025: 1500, 2026: 2700 });
  });

  it('keep the stored balance for years without holding values', () => {
    const { doc, etfClass, save } = setup();
    save(2026, 11, 2000, 700);
    expect(results(doc, etfClass).net).toEqual({ 2025: 100, 2026: 2700 });
  });

  it('keep a holding that was archived later in its earlier years', () => {
    const { doc, etfClass, b, save } = setup();
    save(2025, 11, 1000, 500);
    store.updateHolding(doc, b, { active: false });
    expect(results(doc, etfClass).net[2025]).toBe(1500);
  });
});
