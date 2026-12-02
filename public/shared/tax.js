/**
 * German capital income tax overview (#91). An estimate for one person without
 * church tax, not tax advice.
 *
 *  - Taxable income per calendar year: interest, dividends, fund distributions,
 *    realised gains and losses of sales, and the Vorabpauschale of the previous
 *    year (it is deemed received on the first working day of the next year).
 *  - Teilfreistellung by tax type of the holding (equity fund 30 %, mixed fund
 *    15 %, real estate fund 60 %) on fund distributions, fund gains and the
 *    Vorabpauschale.
 *  - Losses from selling stocks only offset gains from selling stocks; other
 *    losses offset any income. Remaining losses are carried forward.
 *  - Sparerpauschbetrag: 801 € until 2022, 1,000 € since 2023 (twice that for a
 *    couple, when the exemption orders of the year add up to more).
 *  - Vorabpauschale per fund and year: value on 1 January × Basiszins × 0.7
 *    (purchases during the year pro rata per month), capped at the year's value
 *    increase plus distributions, minus the distributions. A Vorabpauschale
 *    already taxed is deducted from the gain when the fund is sold.
 *
 * Realised gains come from the app's sale model (#79): proceeds minus invested
 * capital. Banks compute them per share (FIFO), so they can differ slightly.
 */
import { computeHoldingSeries, getHoldingValueAt } from './calculations.js';
import { distributionsByHoldingYear, listDistributions } from './income.js';

/** Tax types of a holding: partial exemption and whether it is an investment fund. */
export const TAX_TYPES = {
  stock: { exemption: 0, fund: false },
  equityFund: { exemption: 0.3, fund: true },
  mixedFund: { exemption: 0.15, fund: true },
  realEstateFund: { exemption: 0.6, fund: true },
  otherFund: { exemption: 0, fund: true },
  other: { exemption: 0, fund: false }
};

/** Basiszins in percent, published by the Federal Ministry of Finance each January. */
export const DEFAULT_BASE_RATES = {
  2018: 0.87,
  2019: 0.52,
  2020: 0.07,
  2021: -0.45,
  2022: -0.05,
  2023: 2.55,
  2024: 2.29,
  2025: 2.53,
  2026: 3.2
};

export const TAX_RATE = 0.26375; // 25 % + 5.5 % solidarity surcharge

const round2 = (n) => Math.round(n * 100) / 100;
const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

export function saverAllowance(year) {
  return Number(year) <= 2022 ? 801 : 1000;
}

export function defaultTaxType(holdingType) {
  if (holdingType === 'Stock') return 'stock';
  if (holdingType === 'ETF' || holdingType === 'Fund') return 'equityFund';
  return 'other';
}

export function holdingTaxType(holding) {
  return Object.hasOwn(TAX_TYPES, holding?.taxType ?? '') ? holding.taxType : defaultTaxType(holding?.type);
}

/** Basiszins of a year in percent (user override first), or null when unknown. */
export function baseRate(year, overrides = {}) {
  const own = overrides?.[year];
  if (own != null && Number.isFinite(Number(own))) return Number(own);
  return DEFAULT_BASE_RATES[year] ?? null;
}

/**
 * Vorabpauschale of one fund holding for one year, or null when the holding is
 * no fund or not held in that year. `forecast` marks the running year, where the
 * latest value stands in for the value at year end.
 */
export function vorabpauschale(portfolio, holding, year, { baseRates = {}, distByYear, now = new Date() } = {}) {
  const type = TAX_TYPES[holdingTaxType(holding)];
  if (!type.fund) return null;
  const key = String(holding.id);
  const slot = portfolio.monthly?.[year]?.[key];
  const valueStart = getHoldingValueAt(portfolio, key, year - 1, 11)?.value ?? 0;
  if (!slot && !(valueStart > 0)) return null;
  if (!slot && !holding.active) return null;
  const forecast = year >= now.getFullYear();
  const valueEnd = getHoldingValueAt(portfolio, key, year, 11)?.value ?? 0;
  if (!(valueStart > 0) && !(valueEnd > 0)) return null;

  const contributions = slot?.contributions || [];
  const netContributions = contributions.reduce((s, c) => s + Number(c || 0), 0);
  const dist = distByYear?.get(`${holding.id}|${year}`) || 0;
  const rate = baseRate(year, baseRates);
  const factor = rate != null && rate > 0 ? (rate / 100) * 0.7 : 0;
  // Shares bought during the year count for each month from the month of purchase
  let base = valueStart * factor;
  contributions.forEach((c, m) => {
    if (Number(c) > 0) base += Number(c) * factor * ((12 - m) / 12);
  });
  const increase = valueEnd - valueStart - netContributions;
  const cap = Math.max(0, increase + dist);
  const amount = valueEnd > 0 ? Math.max(0, Math.min(base, cap) - dist) : 0;
  return {
    year,
    holdingId: holding.id,
    name: holding.name,
    taxType: holdingTaxType(holding),
    rate,
    valueStart: round2(valueStart),
    valueEnd: round2(valueEnd),
    base: round2(base),
    increase: round2(increase),
    distributions: dist,
    amount: round2(amount),
    taxable: round2(amount * (1 - type.exemption)),
    capped: valueEnd > 0 && cap < base,
    coveredByDistributions: valueEnd > 0 && Math.min(base, cap) > 0 && dist >= Math.min(base, cap),
    soldOut: !(valueEnd > 0),
    forecast,
    missingRate: rate == null
  };
}

/** Bank of an income item: a holding's broker, else the broker linked to the account, else the account name. */
function bankOf(portfolio, { holdingId, accountId }) {
  if (holdingId != null) return portfolio.holdings.find(h => h.id === holdingId)?.broker || '';
  const broker = (portfolio.brokers || []).find(b => b.accountId === accountId);
  if (broker) return broker.name;
  return (portfolio.accounts || []).find(a => a.id === accountId)?.name || '';
}

/** Exemption order matching a bank name (same name, or one contains the other). */
function matchExemption(exemptions, bank) {
  if (!bank) return null;
  const b = bank.toLowerCase();
  return exemptions.find(f => sameName(f.bank, bank))
    || exemptions.find(f => {
      const name = String(f.bank).trim().toLowerCase();
      return name && (b.includes(name) || name.includes(b));
    })
    || null;
}

/**
 * Full overview: `{ years: [...], vorab: [...] }`, oldest year first.
 * Each year: { year, interest, dividends, fundDistributions, gains, losses, vorabPrev,
 *   items, stockGains, otherGains, taxable, allowance, allowanceUsed, taxBase, tax,
 *   withheld, lossCarryStock, lossCarryOther, banks, unassigned }.
 */
export function computeTaxOverview(portfolio, { now = new Date(), distributions = null } = {}) {
  const list = distributions || listDistributions(portfolio);
  const distByYear = distributionsByHoldingYear(list);
  const baseRates = portfolio.baseRates || {};
  const holdings = portfolio.holdings || [];
  const currentYear = now.getFullYear();

  const yearSet = new Set();
  for (const y of Object.keys(portfolio.monthly || {})) if (Number.isInteger(Number(y))) yearSet.add(Number(y));
  for (const d of list) yearSet.add(Number(d.date.slice(0, 4)));
  if (!yearSet.size) return { years: [], vorab: [] };
  const firstYear = Math.min(...yearSet);
  const lastYear = Math.max(currentYear, ...yearSet);

  // Vorabpauschale per holding and year
  const vorab = [];
  const vorabByKey = new Map();
  for (const h of holdings) {
    for (let y = firstYear; y <= lastYear; y++) {
      const row = vorabpauschale(portfolio, h, y, { baseRates, distByYear, now });
      if (!row) continue;
      vorab.push(row);
      vorabByKey.set(`${h.id}|${y}`, row);
    }
  }

  // Realised gains per sale, minus the Vorabpauschale already taxed since the position was opened
  const sales = [];
  for (const h of holdings) {
    const type = TAX_TYPES[holdingTaxType(h)];
    let openedAfter = firstYear - 1;
    for (let y = firstYear; y <= lastYear; y++) {
      if (!portfolio.monthly?.[y]?.[String(h.id)]) continue;
      for (const row of computeHoldingSeries(portfolio, y, String(h.id))) {
        if (!row.isSale || row.realizedGain == null) continue;
        let taxedBefore = 0;
        for (let py = openedAfter + 1; py < y; py++) taxedBefore += vorabByKey.get(`${h.id}|${py}`)?.amount || 0;
        const gain = round2(row.realizedGain - taxedBefore);
        sales.push({ year: y, month: row.month, holdingId: h.id, name: h.name, stock: !type.fund && holdingTaxType(h) === 'stock', exemption: type.exemption, realizedGain: row.realizedGain, vorabDeducted: round2(taxedBefore), gain });
        openedAfter = y;
      }
    }
  }

  const exemptionsAll = portfolio.taxExemptions || [];
  let carryStock = 0;
  let carryOther = 0;
  const years = [];
  for (let y = firstYear; y <= lastYear; y++) {
    // Income items: { kind, amount (taxable), gross, holdingId, accountId, stockSale }
    const items = [];
    for (const d of list) {
      if (Number(d.date.slice(0, 4)) !== y) continue;
      const holding = d.holdingId != null ? holdings.find(h => h.id === d.holdingId) : null;
      const type = holding ? TAX_TYPES[holdingTaxType(holding)] : TAX_TYPES.other;
      const kind = d.kind === 'interest' ? 'interest' : (type.fund ? 'fundDistribution' : 'dividend');
      items.push({ kind, gross: d.amount, amount: round2(d.amount * (1 - (d.kind === 'interest' ? 0 : type.exemption))), holdingId: d.holdingId, accountId: d.accountId });
    }
    for (const s of sales.filter(x => x.year === y)) {
      items.push({ kind: s.stock ? 'stockSale' : 'fundSale', gross: s.gain, amount: round2(s.gain * (1 - s.exemption)), holdingId: s.holdingId, accountId: null, name: s.name, vorabDeducted: s.vorabDeducted });
    }
    for (const v of vorab.filter(x => x.year === y - 1 && x.taxable > 0)) {
      items.push({ kind: 'vorab', gross: v.amount, amount: v.taxable, holdingId: v.holdingId, accountId: null, name: v.name });
    }

    const sum = (pred) => round2(items.filter(pred).reduce((s, i) => s + i.amount, 0));
    const grossSum = (pred) => round2(items.filter(pred).reduce((s, i) => s + i.gross, 0));
    const stockGains = sum(i => i.kind === 'stockSale' && i.amount > 0);
    const stockLosses = -sum(i => i.kind === 'stockSale' && i.amount < 0);
    const other = sum(i => i.kind !== 'stockSale');

    // Loss offsetting with carry-forward
    let stockNet = stockGains - stockLosses - carryStock;
    carryStock = stockNet < 0 ? -stockNet : 0;
    stockNet = Math.max(0, stockNet);
    let total = stockNet + other - carryOther;
    carryOther = total < 0 ? -total : 0;
    total = Math.max(0, total);

    const exemptions = exemptionsAll.filter(f => Number(f.year) === y);
    const exemptionTotal = exemptions.reduce((s, f) => s + Number(f.amount || 0), 0);
    const single = saverAllowance(y);
    const allowance = exemptionTotal > single ? Math.min(exemptionTotal, 2 * single) : single;
    const allowanceUsed = Math.min(total, allowance);
    const taxBase = round2(total - allowanceUsed);

    // Exemption orders: income per bank against the order of that bank
    const perBank = new Map();
    let unassigned = 0;
    for (const item of items) {
      const order = matchExemption(exemptions, bankOf(portfolio, item));
      if (!order) {
        unassigned += item.amount;
        continue;
      }
      perBank.set(order.id, (perBank.get(order.id) || 0) + item.amount);
    }
    const banks = exemptions.map(f => {
      const income = Math.max(0, round2(perBank.get(f.id) || 0));
      const used = Math.min(income, Number(f.amount || 0));
      return { id: f.id, bank: f.bank, amount: Number(f.amount || 0), income, used: round2(used), free: round2(Number(f.amount || 0) - used), exceeded: round2(Math.max(0, income - Number(f.amount || 0))) };
    });

    years.push({
      year: y,
      partial: y >= currentYear,
      items,
      interest: grossSum(i => i.kind === 'interest'),
      dividends: grossSum(i => i.kind === 'dividend'),
      fundDistributions: grossSum(i => i.kind === 'fundDistribution'),
      fundDistributionsTaxable: sum(i => i.kind === 'fundDistribution'),
      gains: grossSum(i => (i.kind === 'stockSale' || i.kind === 'fundSale') && i.gross > 0),
      losses: grossSum(i => (i.kind === 'stockSale' || i.kind === 'fundSale') && i.gross < 0),
      stockGains,
      stockLosses,
      fundSalesTaxable: sum(i => i.kind === 'fundSale'),
      fundSalesGross: grossSum(i => i.kind === 'fundSale'),
      stockSalesNet: round2(stockGains - stockLosses),
      vorabPrev: sum(i => i.kind === 'vorab'),
      vorabPrevGross: grossSum(i => i.kind === 'vorab'),
      taxable: round2(total),
      allowance,
      allowanceUsed: round2(allowanceUsed),
      exemptionTotal: round2(exemptionTotal),
      taxBase,
      tax: round2(taxBase * TAX_RATE),
      withheld: round2(list.filter(d => Number(d.date.slice(0, 4)) === y).reduce((s, d) => s + Number(d.tax || 0), 0)),
      lossCarryStock: round2(carryStock),
      lossCarryOther: round2(carryOther),
      banks,
      unassigned: round2(unassigned)
    });
  }
  return { years, vorab, sales };
}
