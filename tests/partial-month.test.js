// Recording single holdings before the month is complete, e.g. a sale (#63).
import { describe, expect, it } from 'vitest';
import {
  computeHoldingSeries,
  investedCapitalAtYearEnd,
  computeLatestHoldingsSnapshot,
  computeMonthlyAggregate
} from '../public/shared/calculations.js';
import * as store from '../public/shared/portfolio-store.js';

const NOW = new Date('2026-11-27T12:00:00Z');

function setup() {
  const doc = store.emptyDoc();
  const kept = store.createHolding(doc, { name: 'World ETF', year: 2026 });
  const sold = store.createHolding(doc, { name: 'Sold ETF', year: 2026 });
  store.saveMonth(doc, { year: 2026, month: 9, entries: [
    { holdingId: kept, value: 10000, contribution: 9000 },
    { holdingId: sold, value: 5000, contribution: 4000 }
  ] });
  return { doc, kept, sold };
}

describe('partial monthly entry (#63)', () => {
  it('records a sale alone and leaves the other holdings untouched', () => {
    const { doc, kept, sold } = setup();
    store.saveMonth(doc, { year: 2026, month: 10, archiveSold: true, entries: [
      { holdingId: sold, value: 0, contribution: -5100 }
    ] });

    expect(doc.monthly[2026][String(kept)].values[10]).toBeNull();
    expect(doc.monthly[2026][String(sold)].values[10]).toBe(0);
    expect(doc.holdings.find(h => h.id === sold).active).toBe(false);
    expect(doc.holdings.find(h => h.id === kept).active).toBe(true);
  });

  it('keeps the holding active without archiveSold', () => {
    const { doc, sold } = setup();
    store.saveMonth(doc, { year: 2026, month: 10, entries: [{ holdingId: sold, value: 0, contribution: -5100 }] });
    expect(doc.holdings.find(h => h.id === sold).active).toBe(true);
  });

  it('carries active holdings without a value into the month total', () => {
    const { doc, sold } = setup();
    store.saveMonth(doc, { year: 2026, month: 10, archiveSold: true, entries: [
      { holdingId: sold, value: 0, contribution: -5100 }
    ] });
    const view = store.toView(doc, NOW);
    const agg = computeMonthlyAggregate(view, 2026);
    expect(agg[10]).toMatchObject({ sum: 10000, contributions: -5100, carried: 1 });
    expect(agg[11].sum).toBeNull();

    // The depot snapshot stays on October and leaves the sold holding out
    const snap = computeLatestHoldingsSnapshot(view);
    expect(snap.latestMonth).toBe(9);
    expect(snap.totalVal).toBe(10000);
  });

  it('does not carry archived holdings', () => {
    const { doc, sold } = setup();
    store.updateHolding(doc, sold, { active: false });
    const kept = doc.holdings.find(h => h.active).id;
    store.saveMonth(doc, { year: 2026, month: 10, entries: [{ holdingId: kept, value: 10200, contribution: 0 }] });
    const agg = computeMonthlyAggregate(store.toView(doc, NOW), 2026);
    expect(agg[10]).toMatchObject({ sum: 10200, carried: 0 });
  });

  it('completes the month later without touching the sale', () => {
    const { doc, kept, sold } = setup();
    store.saveMonth(doc, { year: 2026, month: 10, archiveSold: true, entries: [
      { holdingId: sold, value: 0, contribution: -5100 }
    ] });
    store.saveMonth(doc, { year: 2026, month: 10, entries: [{ holdingId: kept, value: 10300, contribution: 100 }] });
    const view = store.toView(doc, NOW);
    expect(computeMonthlyAggregate(view, 2026)[10]).toMatchObject({ sum: 10300, contributions: -5000, carried: 0 });
    const snap = computeLatestHoldingsSnapshot(view);
    expect(snap.latestMonth).toBe(10);
    expect(snap.totalVal).toBe(10300);
  });

  it('shows the price change of the sale month', () => {
    const { doc, sold } = setup();
    store.saveMonth(doc, { year: 2026, month: 10, entries: [{ holdingId: sold, value: 0, contribution: -5100 }] });
    const row = computeHoldingSeries(store.toView(doc, NOW), 2026, String(sold))[10];
    expect(row.monthlyChange).toBeCloseTo(0.02, 10);
    // The sale closes the position: no invested capital left, the gain is realised (#79)
    expect(row.investedCapital).toBe(0);
    expect(row.isSale).toBe(true);
    expect(row.realizedGain).toBe(1100);
    expect(row.totalReturn).toBeCloseTo(5100 / 4000 - 1, 10);
  });

  it('starts the next year with no invested capital after a sale (#79)', () => {
    const { doc, sold } = setup();
    store.saveMonth(doc, { year: 2026, month: 10, entries: [{ holdingId: sold, value: 0, contribution: -5100 }] });
    expect(investedCapitalAtYearEnd(doc.monthly[2026][String(sold)])).toBe(0);
    store.saveMonth(doc, { year: 2027, month: 0, entries: [{ holdingId: sold, value: 1000, contribution: 1000 }] });
    expect(doc.monthly[2027][String(sold)].startInv).toBe(0);
    const row = computeHoldingSeries(store.toView(doc, NOW), 2027, String(sold))[0];
    expect(row.investedCapital).toBe(1000);
  });

  it('keeps a loss as negative realised gain', () => {
    const { doc, sold } = setup();
    store.saveMonth(doc, { year: 2026, month: 10, entries: [{ holdingId: sold, value: 0, contribution: -3000 }] });
    const row = computeHoldingSeries(store.toView(doc, NOW), 2026, String(sold))[10];
    expect(row.realizedGain).toBe(-1000);
    expect(row.totalReturn).toBeCloseTo(-0.25, 10);
  });
});
