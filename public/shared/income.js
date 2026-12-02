/**
 * Distributions (#91): dividends, fund distributions and interest.
 *
 * Bookings come from two places: the ones entered in the app
 * (`portfolio.distributions`) and dividend rows of imported broker CSV files
 * (`portfolio.transactions` with type 'dividend'). listDistributions() merges
 * both into one list; imported rows are marked `imported: true` and are edited
 * in the transactions dialog, not here.
 */

export const KINDS = ['dividend', 'distribution', 'interest'];

const round2 = (n) => Math.round(n * 100) / 100;
const yearOf = (d) => Number(d.date.slice(0, 4));
const monthOf = (d) => Number(d.date.slice(5, 7)) - 1;

/** All bookings, newest first. */
export function listDistributions(portfolio) {
  const holdings = new Map((portfolio.holdings || []).map(h => [h.id, h]));
  const own = (portfolio.distributions || []).map(d => ({ ...d, imported: false }));
  const imported = (portfolio.transactions || [])
    .filter(tx => tx.type === 'dividend' && holdings.has(tx.holdingId))
    .map(tx => ({
      id: `tx-${tx.id}`,
      date: tx.date,
      kind: holdings.get(tx.holdingId).type === 'Stock' ? 'dividend' : 'distribution',
      holdingId: tx.holdingId,
      accountId: null,
      amount: Number(tx.amount || 0),
      tax: tx.taxes ?? null,
      note: tx.source || '',
      imported: true
    }));
  return [...own, ...imported].sort((a, b) => b.date.localeCompare(a.date) || String(b.id).localeCompare(String(a.id)));
}

const emptyTotals = () => ({ dividend: 0, distribution: 0, interest: 0, total: 0, tax: 0, count: 0 });

function add(totals, d) {
  totals[d.kind] = round2(totals[d.kind] + d.amount);
  totals.total = round2(totals.total + d.amount);
  totals.tax = round2(totals.tax + Number(d.tax || 0));
  totals.count++;
}

/** Totals per calendar year: `{ [year]: { dividend, distribution, interest, total, tax, count } }`. */
export function distributionsByYear(list) {
  const out = {};
  for (const d of list) {
    const y = yearOf(d);
    if (!out[y]) out[y] = emptyTotals();
    add(out[y], d);
  }
  return out;
}

/** Totals per month (12 entries) of one year. */
export function distributionsByMonth(list, year) {
  const months = Array.from({ length: 12 }, emptyTotals);
  for (const d of list) if (yearOf(d) === Number(year)) add(months[monthOf(d)], d);
  return months;
}

/** Sum of all bookings per holding id. */
export function distributionsByHolding(list) {
  const out = new Map();
  for (const d of list) {
    if (d.holdingId == null) continue;
    out.set(d.holdingId, round2((out.get(d.holdingId) || 0) + d.amount));
  }
  return out;
}

/** Sum per holding and month: key `${holdingId}|${year}|${month}`. */
export function distributionsByHoldingMonth(list) {
  const out = new Map();
  for (const d of list) {
    if (d.holdingId == null) continue;
    const key = `${d.holdingId}|${yearOf(d)}|${monthOf(d)}`;
    out.set(key, round2((out.get(key) || 0) + d.amount));
  }
  return out;
}

/** Sum per holding and year: key `${holdingId}|${year}`. */
export function distributionsByHoldingYear(list) {
  const out = new Map();
  for (const d of list) {
    if (d.holdingId == null) continue;
    const key = `${d.holdingId}|${yearOf(d)}`;
    out.set(key, round2((out.get(key) || 0) + d.amount));
  }
  return out;
}
