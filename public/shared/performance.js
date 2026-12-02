/**
 * Time-weighted return (TTWROR) and internal rate of return (IRR, "IZF") (#91).
 *
 * Both are computed from what the app already stores: the monthly value and the
 * monthly contribution of each holding, plus distributions (income.js).
 *
 *  - Monthly return (Modified Dietz):
 *      r = (end + distributions − start − flow) / (start + w · inflow)
 *    Inflows count from the middle of the month (w = 0.5), or from its start when
 *    the holding had no value before (first purchase, w = 1). Outflows (sales)
 *    count at the end of the month. Distributions are paid out and count as
 *    return. TTWROR chains the monthly returns, so deposits and withdrawals do not
 *    change it.
 *  - IRR: the rate at which all cash flows (start value, contributions,
 *    distributions, end value) have a net present value of 0, with the same
 *    timing within the month. Deposits at good or bad times change it.
 *
 * A holding without a value in a month counts with its latest earlier value; an
 * archived holding leaves after its last recorded value (counted as a withdrawal).
 */
import { computeHoldingSeries, getHoldingValueAt } from './calculations.js';
import { distributionsByHoldingMonth, listDistributions } from './income.js';

const idx = (year, month) => year * 12 + month;
const fromIdx = (i) => ({ year: Math.floor(i / 12), month: i % 12 });

/** First and last month index with a recorded value, over the given holdings. */
function dataRange(portfolio, keys) {
  let first = null;
  let last = null;
  for (const [yearStr, slots] of Object.entries(portfolio.monthly || {})) {
    const year = Number(yearStr);
    if (!Number.isInteger(year)) continue;
    for (const key of keys) {
      const values = slots?.[key]?.values;
      if (!values) continue;
      values.forEach((v, m) => {
        if (v == null) return;
        const i = idx(year, m);
        if (first == null || i < first) first = i;
        if (last == null || i > last) last = i;
      });
    }
  }
  return { first, last };
}

/** Month records of one holding between `first` and `last` (month indexes). */
function holdingMonths(portfolio, holding, first, last, distMap) {
  const key = String(holding.id);
  const seriesCache = new Map();
  const series = (year) => {
    if (!seriesCache.has(year)) seriesCache.set(year, computeHoldingSeries(portfolio, year, key));
    return seriesCache.get(year);
  };
  const out = new Map();
  const before = fromIdx(first - 1);
  let prevEnd = getHoldingValueAt(portfolio, key, before.year, before.month)?.value ?? null;
  if (!holding.active && prevEnd) {
    // An archived holding counts only up to its last recorded value
    const at = getHoldingValueAt(portfolio, key, before.year, before.month);
    if (at && idx(at.year, at.month) !== first - 1) prevEnd = null;
  }

  for (let i = first; i <= last; i++) {
    const { year, month } = fromIdx(i);
    const slot = portfolio.monthly?.[year]?.[key];
    const recorded = slot?.values?.[month] ?? null;
    let end = recorded;
    if (end == null && prevEnd != null && (holding.active || prevEnd === 0)) end = prevEnd;
    const dist = distMap.get(`${holding.id}|${year}|${month}`) || 0;
    if (end == null) {
      // An archived holding without a recorded sale leaves the depot at its
      // last value, like a withdrawal, so it is no loss.
      if (prevEnd > 0) out.set(i, { start: prevEnd, end: 0, flow: -prevEnd, dist, fresh: false });
      prevEnd = null;
      continue;
    }
    const start = prevEnd ?? 0;
    let flow = Number(slot?.contributions?.[month] || 0);
    const fresh = start === 0 && end > 0;
    if (fresh) {
      // First month with a value: the start investment counts as the inflow
      const invested = slot ? series(year)[month]?.investedCapital : null;
      if (invested != null && invested > flow) flow = invested;
    }
    prevEnd = end;
    if (start === 0 && end === 0 && flow === 0 && dist === 0) continue;
    out.set(i, { start, end, flow, dist, fresh });
  }
  return out;
}

function emptyMonth(i) {
  const { year, month } = fromIdx(i);
  return { year, month, start: 0, end: 0, flow: 0, dist: 0, inFresh: 0, inMid: 0, out: 0, denom: 0, r: 0, active: false };
}

/** Aggregated month records over the given holdings, with the monthly return. */
export function monthlyPerformance(portfolio, { holdingIds = null, distributions = null } = {}) {
  const holdings = (portfolio.holdings || []).filter(h => !holdingIds || holdingIds.includes(h.id));
  const keys = holdings.map(h => String(h.id));
  const { first, last } = dataRange(portfolio, keys);
  if (first == null) return [];
  const distMap = distributionsByHoldingMonth(distributions || listDistributions(portfolio));

  const months = [];
  for (let i = first; i <= last; i++) months.push(emptyMonth(i));
  for (const holding of holdings) {
    for (const [i, rec] of holdingMonths(portfolio, holding, first, last, distMap)) {
      const m = months[i - first];
      m.active = true;
      m.start += rec.start;
      m.end += rec.end;
      m.flow += rec.flow;
      m.dist += rec.dist;
      if (rec.flow > 0) {
        if (rec.fresh) m.inFresh += rec.flow;
        else m.inMid += rec.flow;
      } else {
        m.out += -rec.flow;
      }
    }
  }
  for (const m of months) {
    m.denom = m.start + m.inFresh + 0.5 * m.inMid;
    m.r = m.denom > 0 ? (m.end + m.dist - m.start - m.flow) / m.denom : 0;
  }
  // Leading months without any holding are no part of the period
  while (months.length && !months[0].active) months.shift();
  return months;
}

/**
 * Monthly IRR of a run of month records (null when there is no solution):
 * the start value is invested at t = 0, the end value received at t = n.
 */
export function irrOfMonths(months) {
  if (!months.length) return null;
  const flows = [{ t: 0, a: -months[0].start }];
  months.forEach((m, k) => {
    if (m.inFresh) flows.push({ t: k, a: -m.inFresh });
    if (m.inMid) flows.push({ t: k + 0.5, a: -m.inMid });
    if (m.out) flows.push({ t: k + 1, a: m.out });
    if (m.dist) flows.push({ t: k + 0.5, a: m.dist });
  });
  flows.push({ t: months.length, a: months[months.length - 1].end });
  const invested = flows.some(f => f.a < 0);
  const returned = flows.some(f => f.a > 0);
  if (!invested || !returned) return null;
  const npv = (x) => flows.reduce((s, f) => s + f.a / (1 + x) ** f.t, 0);
  let lo = -0.95;
  let hi = 1;
  let fLo = npv(lo);
  const fHi = npv(hi);
  if (!Number.isFinite(fLo) || !Number.isFinite(fHi) || fLo * fHi > 0) return null;
  for (let n = 0; n < 200; n++) {
    const mid = (lo + hi) / 2;
    const fMid = npv(mid);
    if (Math.abs(fMid) < 1e-9) return mid;
    if (fLo * fMid < 0) hi = mid;
    else {
      lo = mid;
      fLo = fMid;
    }
  }
  return (lo + hi) / 2;
}

function summarize(months) {
  const growth = months.reduce((g, m) => g * (1 + m.r), 1);
  const n = months.length;
  const monthlyIrr = irrOfMonths(months);
  const inflow = months.reduce((s, m) => s + m.inFresh + m.inMid, 0);
  const flow = months.reduce((s, m) => s + m.flow, 0);
  const dist = months.reduce((s, m) => s + m.dist, 0);
  const start = n ? months[0].start : 0;
  const end = n ? months[n - 1].end : 0;
  const gain = end + dist - start - flow;
  const base = start + inflow;
  return {
    months: n,
    start,
    end,
    flow,
    inflow,
    dist,
    gain,
    simpleReturn: base > 0 ? gain / base : null,
    ttwror: n ? growth - 1 : null,
    ttwrorPa: n >= 12 ? growth ** (12 / n) - 1 : null,
    irr: monthlyIrr == null ? null : (1 + monthlyIrr) ** n - 1,
    irrPa: monthlyIrr == null || n < 12 ? null : (1 + monthlyIrr) ** 12 - 1
  };
}

/**
 * Performance of the given holdings (default: all): per calendar year and over
 * the whole period. Years cover only their months with data; a year with fewer
 * than 12 months is `partial` and its returns are for those months.
 */
export function computePerformance(portfolio, options = {}) {
  const months = monthlyPerformance(portfolio, options);
  const byYear = new Map();
  for (const m of months) {
    if (!byYear.has(m.year)) byYear.set(m.year, []);
    byYear.get(m.year).push(m);
  }
  const years = [...byYear.entries()].map(([year, list]) => ({
    year,
    firstMonth: list[0].month,
    lastMonth: list[list.length - 1].month,
    partial: list.length < 12,
    ...summarize(list)
  }));
  // Cumulated TTWROR at the end of each year, for the chart
  let growth = 1;
  for (const y of years) {
    growth *= 1 + y.ttwror;
    y.cumulative = growth - 1;
  }
  return {
    months,
    years,
    total: months.length ? { ...summarize(months), first: { year: months[0].year, month: months[0].month } } : null
  };
}

/** Performance per holding since its first value (archived holdings included). */
export function computeHoldingPerformance(portfolio, options = {}) {
  const distributions = options.distributions || listDistributions(portfolio);
  return (portfolio.holdings || []).map(h => {
    const months = monthlyPerformance(portfolio, { holdingIds: [h.id], distributions });
    // A sold position ends with its sale month
    let lastActive = months.length - 1;
    while (lastActive >= 0 && months[lastActive].end === 0 && months[lastActive].flow === 0 && !months[lastActive].dist) lastActive--;
    const used = months.slice(0, lastActive + 1);
    return {
      holding: h,
      first: used.length ? { year: used[0].year, month: used[0].month } : null,
      ...summarize(used)
    };
  }).filter(p => p.months > 0);
}
