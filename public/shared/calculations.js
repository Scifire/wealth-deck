// Number formatting follows the UI language; set via setNumberLocale().
let numberLocale = 'en-GB';

export function setNumberLocale(locale) {
  numberLocale = locale;
}

export function fmtNumber(n, decimals = 2) {
  return new Intl.NumberFormat(numberLocale, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  }).format(n);
}

export function fmtEUR(n, decimals = 2) {
  if (n == null || Number.isNaN(n)) return '—';
  return new Intl.NumberFormat(numberLocale, {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  }).format(n);
}

export function fmtCompactEUR(n) {
  if (n == null || Number.isNaN(n)) return '—';
  const thousands = Math.abs(n) >= 1000;
  const parts = new Intl.NumberFormat(numberLocale, {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: 0
  }).formatToParts(thousands ? n / 1000 : n);
  // Axis labels: "€12k" / "12k €" (Intl's German compact notation has no thousands suffix)
  let lastNumberIdx = -1;
  parts.forEach((p, i) => { if (p.type === 'integer') lastNumberIdx = i; });
  return parts.map((p, i) => (thousands && i === lastNumberIdx ? `${p.value}k` : p.value)).join('');
}

export function fmtPct(ratio, showSign = true) {
  if (ratio == null || !Number.isFinite(ratio)) return '—';
  return new Intl.NumberFormat(numberLocale, {
    style: 'percent',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    signDisplay: showSign ? 'exceptZero' : 'auto'
  }).format(ratio);
}

/** Holdings per broker-linked account: Map(accountId -> holdings). */
export function holdingsByLinkedAccount(portfolio) {
  const map = new Map();
  for (const broker of portfolio.brokers || []) {
    if (broker.accountId == null) continue;
    const name = String(broker.name).toLowerCase();
    const holdings = (portfolio.holdings || []).filter(h => String(h.broker).toLowerCase() === name);
    map.set(broker.accountId, [...(map.get(broker.accountId) || []), ...holdings]);
  }
  return map;
}

/**
 * The holdings that make up a depot at a month, with their values. A holding
 * without a value in that month counts with its latest earlier one. Archived
 * holdings count only in past years, with a value recorded in that very month
 * (as in the Holdings tab).
 */
export function depotPositionsAt(portfolio, holdings, year, month, now = new Date()) {
  const positions = [];
  for (const holding of holdings) {
    const at = getHoldingValueAt(portfolio, String(holding.id), year, month);
    if (!at) continue;
    const recorded = at.year === year && at.month === month;
    if (holding.active === false && (!recorded || year >= now.getFullYear())) continue;
    positions.push({ holding, value: at.value });
  }
  return positions;
}

/**
 * A broker-linked account takes its value from its holdings in every year they
 * have values in (#9). The stored balance only counts for years without any.
 */
function withDepotValues(portfolio, now) {
  const linked = holdingsByLinkedAccount(portfolio);
  return (portfolio.accounts || []).map((acc) => {
    const holdings = linked.get(acc.id);
    if (!holdings) return acc;
    const values = { ...acc.values };
    const valueMonths = { ...acc.valueMonths };
    for (const year of (portfolio.years || [])) {
      const months = holdings.flatMap((h) => {
        const slot = portfolio.monthly?.[year]?.[String(h.id)];
        return (slot?.values || []).map((v, m) => (v != null ? m : -1));
      });
      const month = Math.max(-1, ...months);
      if (month < 0) continue;
      const total = depotPositionsAt(portfolio, holdings, year, month, now).reduce((s, p) => s + p.value, 0);
      values[year] = Math.round(total * 100) / 100;
      valueMonths[year] = month;
    }
    return { ...acc, values, valueMonths };
  });
}

/**
 * Compute annual net worth stats across all configured years.
 * Each account counts with its latest recorded month of a year (December for
 * finished years, the most recent entry for the running year). `month` is the
 * latest month any account has in that year.
 *
 * In the running year (`now`), an account without an entry yet keeps its latest
 * balance from an earlier year, so a single monthly entry does not make the other
 * accounts drop to zero. Such balances are listed in `account.carriedFrom[year]`.
 * Growth compares a year with the previous year that has data, so a year
 * without any entries does not break the chain.
 */
export function computeAccountStats(portfolio, now = new Date()) {
  const years = portfolio.years || [];
  const runningYear = now.getFullYear();
  const isSet = (v) => v != null && v !== '';

  const accounts = withDepotValues(portfolio, now).map((acc) => {
    const effectiveValues = {};
    const carriedFrom = {};
    for (const y of years) {
      const own = acc.values?.[y];
      if (isSet(own)) {
        effectiveValues[y] = Number(own);
      } else if (y === runningYear) {
        const earlier = Object.keys(acc.values || {})
          .map(Number)
          .filter(py => py < y && isSet(acc.values[py]))
          .sort((a, b) => b - a)[0];
        if (earlier !== undefined) {
          effectiveValues[y] = Number(acc.values[earlier]);
          carriedFrom[y] = earlier;
        }
      }
    }
    return { ...acc, effectiveValues, carriedFrom };
  });

  const summary = years.map((y) => {
    let available = 0;
    let unavailable = 0;
    let hasData = false;
    let month = null;
    for (const acc of accounts) {
      if (isSet(acc.values?.[y])) {
        hasData = true;
        const accMonth = acc.valueMonths?.[y] ?? 11;
        month = month == null ? accMonth : Math.max(month, accMonth);
      }
    }
    if (hasData) {
      for (const acc of accounts) {
        const val = acc.effectiveValues[y];
        if (val == null) continue;
        if (acc.category === 'available') available += val;
        else unavailable += val;
      }
    }
    return {
      year: y,
      month,
      hasData,
      available,
      unavailable,
      total: available + unavailable
    };
  });

  let prev = null;
  for (const cur of summary) {
    cur.growthBaseYear = null;
    cur.growthTotal = null;
    cur.growthAvailable = null;
    cur.growthUnavailable = null;
    cur.growthPct = null;
    if (!cur.hasData) continue;
    if (prev) {
      cur.growthBaseYear = prev.year;
      cur.growthTotal = cur.total - prev.total;
      cur.growthAvailable = cur.available - prev.available;
      cur.growthUnavailable = cur.unavailable - prev.unavailable;
      cur.growthPct = prev.total > 0 ? cur.growthTotal / prev.total : null;
    }
    prev = cur;
  }

  return { accounts, summary, now };
}

export function getLastValueOfYear(portfolio, year, holdingKey) {
  const yData = portfolio.monthly?.[year]?.[holdingKey];
  if (!yData) return null;
  for (let m = 11; m >= 0; m--) {
    if (yData.values[m] != null) return yData.values[m];
  }
  return null;
}

/**
 * Latest value of a holding at or before the given month, also across years:
 * `{ value, year, month }`, or null when there is none. A recorded 0 counts.
 */
export function getHoldingValueAt(portfolio, holdingKey, year, month) {
  const years = Object.keys(portfolio.monthly || {})
    .map(Number)
    .filter(y => !Number.isNaN(y) && y <= year)
    .sort((a, b) => b - a);
  for (const y of years) {
    const values = portfolio.monthly[y]?.[holdingKey]?.values;
    if (!values) continue;
    for (let m = y === year ? month : 11; m >= 0; m--) {
      if (values[m] != null) return { value: values[m], year: y, month: m };
    }
  }
  return null;
}

/**
 * A sale closes a position (#63): value 0 with the proceeds as negative
 * contribution. The invested capital then drops to 0 and the difference to the
 * proceeds is the realised gain (#79).
 */
export function isSaleMonth(value, contribution) {
  return value === 0 && Number(contribution || 0) < 0;
}

/** Invested capital at the end of a year slot `{ startInv, values, contributions }`. */
export function investedCapitalAtYearEnd(slot) {
  let cumInv = Number(slot?.startInv || 0);
  for (let m = 0; m < 12; m++) {
    const contribution = Number(slot?.contributions?.[m] || 0);
    cumInv = isSaleMonth(slot?.values?.[m], contribution) ? 0 : cumInv + contribution;
  }
  return cumInv;
}

/**
 * Compute monthly series for one holding in a given year:
 * cumulative invested capital, total return, and cashflow-adjusted monthly price change.
 * In a sale month the invested capital is 0, `realizedGain` holds proceeds minus the
 * capital invested before, and the total return is that gain relative to it.
 */
export function computeHoldingSeries(portfolio, year, holdingKey) {
  const entry = portfolio.monthly?.[year]?.[holdingKey];
  if (!entry) return [];
  let cumInv = Number(entry.startInv || 0);
  const rows = [];

  for (let m = 0; m < 12; m++) {
    const val = entry.values[m];
    const contribution = Number(entry.contributions?.[m] || 0);
    const isSale = isSaleMonth(val, contribution);

    let totalReturn;
    let realizedGain = null;
    if (isSale) {
      const investedBefore = cumInv;
      const proceeds = -contribution;
      realizedGain = Math.round((proceeds - investedBefore) * 100) / 100;
      totalReturn = investedBefore > 0 ? (proceeds / investedBefore) - 1 : null;
      cumInv = 0;
    } else {
      cumInv += contribution;
      totalReturn = (val != null && val > 0 && cumInv > 0) ? (val / cumInv) - 1 : null;
    }

    const prevVal = m === 0
      ? getLastValueOfYear(portfolio, year - 1, holdingKey)
      : entry.values[m - 1];

    // A sale month still has a price change: proceeds against last month's value.
    let monthlyChange = null;
    if (val != null && (val > 0 || isSale) && prevVal != null && prevVal > 0) {
      monthlyChange = ((val - contribution) / prevVal) - 1;
    }

    rows.push({
      month: m,
      value: val,
      contribution,
      investedCapital: cumInv,
      totalReturn,
      monthlyChange,
      isSale,
      realizedGain
    });
  }
  return rows;
}

/**
 * Determine the latest populated year/month across the portfolio and aggregate active holdings.
 */
export function computeLatestHoldingsSnapshot(portfolio) {
  const monthlyYears = Object.keys(portfolio.monthly || {})
    .map(Number)
    .filter(n => !Number.isNaN(n))
    .sort((a, b) => a - b);

  let latestYear = monthlyYears.length ? monthlyYears[monthlyYears.length - 1] : new Date().getFullYear();
  let latestMonth = -1;

  for (let yi = monthlyYears.length - 1; yi >= 0; yi--) {
    const y = monthlyYears[yi];
    const yearMap = portfolio.monthly[y] || {};
    for (let m = 11; m >= 0; m--) {
      const hasVal = Object.values(yearMap).some(h => h.values?.[m] != null && h.values[m] > 0);
      if (hasVal) {
        latestYear = y;
        latestMonth = m;
        break;
      }
    }
    if (latestMonth >= 0) break;
  }

  const holdings = portfolio.holdings || [];
  const items = holdings.map((h) => {
    const key = String(h.id);
    const series = computeHoldingSeries(portfolio, latestYear, key);
    let curVal = 0;
    let curInv = 0;
    let ytdContributions = 0;
    let lastMonthlyChange = null;
    let valueYear = null;
    let valueMonth = null;
    const spark = [];

    series.forEach((r, m) => {
      ytdContributions += r.contribution;
      if (m <= latestMonth && r.value != null) {
        spark.push(r.value);
      }
    });

    // A holding without a value in the latest month counts with its latest
    // earlier value (and the invested capital of that month), marked as stale.
    const at = latestMonth >= 0 ? getHoldingValueAt(portfolio, key, latestYear, latestMonth) : null;
    if (at) {
      const row = computeHoldingSeries(portfolio, at.year, key)[at.month];
      curVal = at.value || 0;
      curInv = row.investedCapital;
      lastMonthlyChange = row.monthlyChange;
      valueYear = at.year;
      valueMonth = at.month;
    }
    const isStale = at != null && (at.year !== latestYear || at.month !== latestMonth);

    // Archived holdings are "exited". Active holdings without a value for the
    // latest month (e.g. just created) stay active but are left out of totals.
    const isExited = !h.active;
    const hasCurrentValue = curVal > 0;
    const counted = !isExited && hasCurrentValue;
    const profit = counted ? (curVal - curInv) : 0;
    const totalReturn = (counted && curInv > 0) ? (profit / curInv) : null;

    const yearlyValues = {};
    for (const y of monthlyYears) {
      yearlyValues[y] = y === latestYear ? (curVal > 0 ? curVal : null) : getLastValueOfYear(portfolio, y, key);
    }

    return {
      ...h,
      latestYear,
      latestMonth,
      curVal,
      curInv: isExited ? 0 : curInv,
      ytdContributions,
      profit,
      totalReturn,
      lastMonthlyChange,
      valueYear,
      valueMonth,
      isStale,
      spark,
      isExited,
      hasCurrentValue,
      yearlyValues
    };
  });

  const activeItems = items.filter(x => !x.isExited && x.hasCurrentValue);
  const totalVal = activeItems.reduce((s, x) => s + x.curVal, 0);
  const totalInv = activeItems.reduce((s, x) => s + x.curInv, 0);
  const totalProfit = totalVal - totalInv;
  const totalReturn = totalInv > 0 ? totalProfit / totalInv : null;
  const totalYtdContributions = items.reduce((s, x) => s + x.ytdContributions, 0);

  return {
    items,
    activeItems,
    latestYear,
    latestMonth,
    monthlyYears,
    totalVal,
    totalInv,
    totalProfit,
    totalReturn,
    totalYtdContributions
  };
}

export function computeMonthlyAggregate(portfolio, year) {
  const yData = portfolio.monthly?.[year] || {};
  const activeKeys = (portfolio.holdings || []).filter(h => h.active !== false).map(h => String(h.id));
  return Array.from({ length: 12 }, (_, month) => {
    let sum = 0;
    let any = false;
    let contributions = 0;
    for (const hid of Object.keys(yData)) {
      const val = yData[hid].values?.[month];
      if (val != null) {
        sum += val;
        any = true;
      }
      contributions += Number(yData[hid].contributions?.[month] || 0);
    }
    // A partially entered month (#63, e.g. a sale recorded mid-month): active
    // holdings without a value yet count with their latest earlier value, the
    // same rule as stale holdings in the depot snapshot. Archived ones don't.
    let carried = 0;
    if (any) {
      for (const hid of activeKeys) {
        if (yData[hid]?.values?.[month] != null) continue;
        const earlier = month > 0
          ? getHoldingValueAt(portfolio, hid, year, month - 1)
          : getHoldingValueAt(portfolio, hid, year - 1, 11);
        if (earlier?.value) {
          sum += earlier.value;
          carried++;
        }
      }
    }
    return { month, sum: any ? sum : null, contributions, carried };
  });
}
