/**
 * Net worth by asset class (#74). The asset classes are a list the user manages
 * (portfolio.assetClasses); accounts and holdings refer to one by id.
 */

import { getHoldingValueAt } from './calculations.js';

/** Key of the bucket for accounts (and depot holdings) without an asset class. */
export const UNASSIGNED = 'none';

/**
 * Chart colors for asset classes (#97): the 16 chart colors without --chart-8
 * (slate), which is too close to the grey of "unassigned".
 */
const CLASS_PALETTE = [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16].map(n => `var(--chart-${n})`);

/**
 * Color of the asset class at `index` in the user's list. Every class gets its
 * own color: past the palette, hues are spread by the golden angle so that
 * neighbouring classes still look different. A negative index (class not found)
 * gets the muted grey used for "unassigned".
 */
export function assetClassColorAt(index) {
  if (!Number.isInteger(index) || index < 0) return 'var(--muted)';
  if (index < CLASS_PALETTE.length) return CLASS_PALETTE[index];
  const n = index - CLASS_PALETTE.length;
  const hue = Math.round((n * 137.508 + 15) % 360);
  const lightness = [55, 42, 68][n % 3];
  return `hsl(${hue} 70% ${lightness}%)`;
}

/**
 * Net worth per asset class and year, for the years with data in `accountStats`
 * (from computeAccountStats). The totals equal the net worth: an account counts
 * with its balance in its asset class. An account linked to a broker (a depot) is
 * split in proportion to the values of its holdings at that account's month; a
 * holding without an asset class counts with the account's class. Archived
 * holdings count only in years they have a value in.
 *
 * Returns [{ year, month, total, values: { [classId | UNASSIGNED]: number } }].
 */
export function computeAssetClassBreakdown(portfolio, accountStats) {
  const classIds = new Set((portfolio.assetClasses || []).map(c => c.id));
  const classKey = (id) => (id != null && classIds.has(id) ? id : UNASSIGNED);

  const holdingsByAccount = new Map();
  for (const broker of portfolio.brokers || []) {
    if (broker.accountId == null) continue;
    const holdings = (portfolio.holdings || []).filter(h => String(h.broker).toLowerCase() === broker.name.toLowerCase());
    holdingsByAccount.set(broker.accountId, [...(holdingsByAccount.get(broker.accountId) || []), ...holdings]);
  }

  return accountStats.summary.filter(s => s.hasData).map(({ year, month, total }) => {
    const values = { [UNASSIGNED]: 0 };
    for (const id of classIds) values[id] = 0;

    for (const acc of accountStats.accounts) {
      const balance = acc.effectiveValues?.[year];
      if (balance == null) continue;
      const ownKey = classKey(acc.assetClassId);
      const valueYear = acc.carriedFrom?.[year] ?? year;
      const valueMonth = acc.valueMonths?.[valueYear] ?? 11;

      const parts = new Map();
      let partsTotal = 0;
      for (const h of holdingsByAccount.get(acc.id) || []) {
        const at = getHoldingValueAt(portfolio, String(h.id), valueYear, valueMonth);
        if (!at || !(at.value > 0) || (!h.active && at.year !== valueYear)) continue;
        const key = h.assetClassId != null && classIds.has(h.assetClassId) ? h.assetClassId : ownKey;
        parts.set(key, (parts.get(key) || 0) + at.value);
        partsTotal += at.value;
      }

      if (partsTotal > 0) {
        for (const [key, v] of parts) values[key] += balance * (v / partsTotal);
      } else {
        values[ownKey] += balance;
      }
    }
    return { year, month, total, values };
  });
}
