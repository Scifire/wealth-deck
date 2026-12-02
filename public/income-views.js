/**
 * Tabs "Distributions", "Taxes" and "Performance" (#91), and the dialogs to book
 * a distribution and to override the Basiszins.
 */
import { t, getLanguage, LANGUAGES } from '/i18n.js';
import { fmtEUR, computeLatestHoldingsSnapshot } from '/shared/calculations.js';
import * as store from '/shared/portfolio-store.js';
import {
  KINDS, distributionsByHolding, distributionsByMonth, distributionsByYear, listDistributions
} from '/shared/income.js';
import { DEFAULT_BASE_RATES, TAX_RATE, baseRate, computeTaxOverview } from '/shared/tax.js';
import { computeHoldingPerformance, computePerformance } from '/shared/performance.js';
import { renderBarComparisonChart } from '/charts.js';
import { applyTileLayout } from '/tile-grid.js';

let ctx = null;
const state = { year: null };

const escapeHtml = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const locale = () => LANGUAGES[getLanguage()].locale;
const fmtDate = (iso) => new Intl.DateTimeFormat(locale(), { timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
const today = () => new Date().toISOString().slice(0, 10);
const valClass = (v) => (v == null || !Number.isFinite(v) || Math.abs(v) < 0.005 ? 'text-muted' : (v > 0 ? 'text-pos' : 'text-neg'));
const pillClass = (v) => (v == null || !Number.isFinite(v) ? 'pill-neutral' : (v >= 0 ? 'pill-pos' : 'pill-neg'));
const pct1 = (ratio) => (ratio == null || !Number.isFinite(ratio) ? '—' : new Intl.NumberFormat(locale(), {
  style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: 'exceptZero'
}).format(ratio));
/** Percentage points, e.g. "+1.4 pts" */
const points = (ratio) => t('distributions.points', { value: new Intl.NumberFormat(locale(), {
  minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: 'exceptZero'
}).format(ratio * 100) });
const KIND_COLORS = { dividend: 'var(--chart-1)', distribution: 'var(--chart-2)', interest: 'var(--chart-3)' };

/**
 * @param context { getPortfolio, mutate, refresh, openModal, closeModal, errorMessage, openTaxExemptions }
 */
export function initIncomeViews(context) {
  ctx = context;
}

function availableYears(portfolio, extra = []) {
  const years = new Set([new Date().getFullYear(), ...extra]);
  for (const y of Object.keys(portfolio.monthly || {})) if (Number.isInteger(Number(y))) years.add(Number(y));
  return [...years].sort((a, b) => b - a);
}

function selectedYear(years) {
  if (!years.includes(state.year)) state.year = years.includes(new Date().getFullYear()) ? new Date().getFullYear() : years[0];
  return state.year;
}

function yearSelectHtml(id, years, year) {
  return `<label class="flex-row gap-2 text-xs text-muted" for="${id}">${t('income.year')}
    <select id="${id}" class="input-sm">${years.map(y => `<option value="${y}" ${y === year ? 'selected' : ''}>${y}</option>`).join('')}</select>
  </label>`;
}

function bindYearSelect(container, id, rerender) {
  container.querySelector(`#${id}`)?.addEventListener('change', (e) => {
    state.year = Number(e.target.value);
    rerender();
  });
}

/** Months of a year that count for averages: up to the current month in the running year. */
const monthsInYear = (year) => (year === new Date().getFullYear() ? new Date().getMonth() + 1 : 12);
const partialMark = (year) => (year === new Date().getFullYear() ? '*' : '');

function targetName(portfolio, d) {
  if (d.holdingId != null) return portfolio.holdings.find(h => h.id === d.holdingId)?.name ?? '—';
  return portfolio.accounts.find(a => a.id === d.accountId)?.name ?? '—';
}

// ===========================================================================
// Distributions tab
// ===========================================================================
export function renderDistributionsView() {
  const container = document.getElementById('view-container');
  const portfolio = ctx.getPortfolio();
  const list = listDistributions(portfolio);
  const byYear = distributionsByYear(list);
  const years = availableYears(portfolio, Object.keys(byYear).map(Number));
  const year = selectedYear(years);
  const cur = byYear[year] || { dividend: 0, distribution: 0, interest: 0, total: 0, tax: 0, count: 0 };
  const prev = byYear[year - 1];
  const months = monthsInYear(year);
  const perf = computePerformance(portfolio, { distributions: list });
  const perfYear = perf.years.find(y => y.year === year);
  const holdingDist = list.filter(d => d.holdingId != null && Number(d.date.slice(0, 4)) === year).reduce((s, d) => s + d.amount, 0);
  const shareOfReturn = perfYear && perfYear.start + perfYear.inflow > 0 ? holdingDist / (perfYear.start + perfYear.inflow) : null;

  const yearRows = list.filter(d => Number(d.date.slice(0, 4)) === year);
  const snap = computeLatestHoldingsSnapshot(portfolio);
  const distByHolding = distributionsByHolding(list);
  const holdingRows = snap.activeItems
    .map(item => {
      const dist = distByHolding.get(item.id) || 0;
      return { item, dist, total: item.curInv > 0 ? (item.profit + dist) / item.curInv : null, part: item.curInv > 0 ? dist / item.curInv : null };
    })
    .sort((a, b) => b.dist - a.dist || a.item.name.localeCompare(b.item.name));

  container.innerHTML = `
    <section class="toolbar-box">
      <div class="flex-row gap-3">
        <h2 class="title-md">${t('distributions.title')}</h2>
        ${yearSelectHtml('dist-year', years, year)}
      </div>
      <button type="button" class="btn btn-primary" id="dist-add-btn">${t('distributions.add')}</button>
    </section>

    <section class="grid-4">
      <div data-tile="dist-total" class="card kpi-card">
        <span class="text-xs text-muted">${t('distributions.kpiTotal', { year })}${partialMark(year)}</span>
        <div class="kpi-value tabular-nums">${fmtEUR(cur.total)}</div>
        <div class="text-xs text-muted">${t('distributions.kpiTotalSub', { dividends: fmtEUR(cur.dividend + cur.distribution, 0), interest: fmtEUR(cur.interest, 0) })}</div>
      </div>
      <div data-tile="dist-previous" class="card kpi-card">
        <span class="text-xs text-muted">${t('distributions.kpiPrevious', { year: year - 1 })}</span>
        <div class="kpi-value tabular-nums">${fmtEUR(prev?.total ?? 0)}</div>
        <div class="text-xs">${prev?.total > 0 ? `<span class="pill ${pillClass(cur.total - prev.total)}">${pct1(cur.total / prev.total - 1)}</span> <span class="text-muted">${t('distributions.kpiPreviousSub')}</span>` : `<span class="text-muted">${t('distributions.noPrevious')}</span>`}</div>
      </div>
      <div data-tile="dist-average" class="card kpi-card">
        <span class="text-xs text-muted">${t('distributions.kpiAverage', { year })}</span>
        <div class="kpi-value tabular-nums">${fmtEUR(cur.total / months)}</div>
        <div class="text-xs text-muted">${t('distributions.kpiAverageSub', { net: fmtEUR((cur.total - cur.tax) / months), months })}</div>
      </div>
      <div data-tile="dist-share" class="card kpi-card">
        <span class="text-xs text-muted">${t('distributions.kpiShare', { year })}</span>
        <div class="kpi-value tabular-nums">${shareOfReturn == null ? '—' : points(shareOfReturn)}</div>
        <div class="text-xs text-muted">${perfYear?.ttwror != null ? t('distributions.kpiShareSub', { ttwror: pct1(perfYear.ttwror) }) : t('distributions.kpiShareNone')}</div>
      </div>
    </section>

    <section class="grid-2">
      <div data-tile="dist-years-chart" class="card chart-card">
        <h3 class="title-md">${t('distributions.chartYears')}</h3>
        <div id="chart-dist-years"></div>
        <span class="text-xs text-muted">${t('distributions.partialNote')}</span>
      </div>
      <div data-tile="dist-months-chart" class="card chart-card">
        <h3 class="title-md">${t('distributions.chartMonths', { year })}</h3>
        <div id="chart-dist-months"></div>
      </div>
    </section>

    <section data-tile="dist-bookings" class="card table-card">
      <div class="table-header">
        <h3 class="title-md">${t('distributions.bookings', { year })}</h3>
        <span class="badge">${t('distributions.bookingCount', { count: yearRows.length })}</span>
      </div>
      ${yearRows.length ? `
      <div class="table-wrap"><table class="data-table">
        <thead><tr>
          <th>${t('distributions.date')}</th><th>${t('distributions.target')}</th><th>${t('distributions.kind')}</th>
          <th class="num">${t('distributions.gross')}</th><th class="num">${t('distributions.tax')}</th><th class="num">${t('distributions.net')}</th>
          <th>${t('distributions.note')}</th><th></th>
        </tr></thead>
        <tbody>${yearRows.map(d => `
          <tr>
            <td class="tabular-nums">${fmtDate(d.date)}</td>
            <td>${escapeHtml(targetName(portfolio, d))}</td>
            <td><span class="flex-row gap-2"><span class="dot" style="background:${KIND_COLORS[d.kind]}"></span>${t(`distributions.kinds.${d.kind}`)}</span></td>
            <td class="num tabular-nums">${fmtEUR(d.amount)}</td>
            <td class="num tabular-nums ${d.tax ? '' : 'text-muted'}">${d.tax != null ? fmtEUR(d.tax) : '—'}</td>
            <td class="num tabular-nums">${fmtEUR(d.amount - (d.tax || 0))}</td>
            <td class="text-muted">${escapeHtml(d.note)}</td>
            <td class="nowrap">${d.imported
              ? `<span class="badge" title="${escapeHtml(t('distributions.importedHint'))}">${t('distributions.imported')}</span>`
              : `<button type="button" class="link-btn" data-edit-dist="${d.id}">${t('common.edit')}</button><button type="button" class="link-btn link-danger" data-delete-dist="${d.id}">${t('common.delete')}</button>`}</td>
          </tr>`).join('')}
        </tbody>
        <tfoot><tr><td colspan="3">${t('distributions.sum')}</td><td class="num tabular-nums">${fmtEUR(cur.total)}</td><td class="num tabular-nums">${fmtEUR(cur.tax)}</td><td class="num tabular-nums">${fmtEUR(cur.total - cur.tax)}</td><td colspan="2"></td></tr></tfoot>
      </table></div>` : `<div class="empty-state"><p class="text-xs text-muted" style="max-width:460px">${t('distributions.empty')}</p></div>`}
    </section>

    <section data-tile="dist-holdings" class="card table-card">
      <div class="table-header">
        <h3 class="title-md">${t('distributions.holdingsTitle')}</h3>
        <span class="badge">${t('distributions.holdingsBadge')}</span>
      </div>
      <div class="table-wrap"><table class="data-table">
        <thead><tr>
          <th>${t('distributions.holding')}</th><th class="num">${t('distributions.invested')}</th><th class="num">${t('distributions.value')}</th>
          <th class="num">${t('distributions.priceGain')}</th><th class="num">${t('distributions.received')}</th>
          <th class="num">${t('distributions.totalReturn')}</th><th class="num">${t('distributions.fromDistributions')}</th>
        </tr></thead>
        <tbody>${holdingRows.map(({ item, dist, total, part }) => `
          <tr>
            <td>${escapeHtml(item.name)}</td>
            <td class="num tabular-nums">${fmtEUR(item.curInv, 0)}</td>
            <td class="num tabular-nums">${fmtEUR(item.curVal, 0)}</td>
            <td class="num tabular-nums ${valClass(item.profit)}">${item.profit >= 0 ? '+' : ''}${fmtEUR(item.profit, 0)}</td>
            <td class="num tabular-nums ${dist ? '' : 'text-muted'}">${dist ? fmtEUR(dist, 0) : '—'}</td>
            <td class="num"><span class="pill ${pillClass(total)}">${pct1(total)}</span></td>
            <td class="num tabular-nums ${dist ? '' : 'text-muted'}">${dist && part != null ? points(part) : '—'}</td>
          </tr>`).join('')}
        </tbody>
      </table></div>
      <div class="text-xs text-muted" style="padding:10px 16px">${t('distributions.holdingsNote')}</div>
    </section>
  `;

  const chartYears = Object.keys(byYear).map(Number).sort((a, b) => a - b);
  if (!chartYears.includes(year) && year <= new Date().getFullYear()) chartYears.push(year);
  chartYears.sort((a, b) => a - b);
  const kindBars = (pick) => KINDS.map(kind => ({ name: t(`distributions.kindsPlural.${kind}`), color: KIND_COLORS[kind], data: pick(kind) }));
  renderBarComparisonChart('chart-dist-years', chartYears.map(y => `${y}${partialMark(y)}`),
    kindBars(kind => chartYears.map(y => byYear[y]?.[kind] || 0)), { stacked: true, minMax: 100 });
  const monthly = distributionsByMonth(list, year);
  renderBarComparisonChart('chart-dist-months', t('months.short').map(m => m.slice(0, 3)),
    kindBars(kind => monthly.map(m => m[kind])), { stacked: true, minMax: 50 });

  bindYearSelect(container, 'dist-year', renderDistributionsView);
  container.querySelector('#dist-add-btn').addEventListener('click', () => openDistributionModal(null));
  container.querySelectorAll('[data-edit-dist]').forEach(btn => btn.addEventListener('click', () => openDistributionModal(Number(btn.dataset.editDist))));
  container.querySelectorAll('[data-delete-dist]').forEach(btn => btn.addEventListener('click', async () => {
    if (!window.confirm(t('distributions.confirmDelete'))) return;
    try {
      await ctx.mutate(doc => store.deleteDistribution(doc, Number(btn.dataset.deleteDist)));
      await ctx.refresh();
    } catch (err) {
      window.alert(ctx.errorMessage(err));
    }
  }));
  applyTileLayout('distributions', container);
}

function openDistributionModal(id) {
  const portfolio = ctx.getPortfolio();
  const item = id != null ? (portfolio.distributions || []).find(d => d.id === id) : null;
  const targetValue = item ? (item.holdingId != null ? `h:${item.holdingId}` : `a:${item.accountId}`) : '';
  const holdings = [...portfolio.holdings].sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
  document.getElementById('create-modal-title').textContent = t(item ? 'distributions.editTitle' : 'distributions.addTitle');
  const form = document.getElementById('create-form');
  form.innerHTML = `
    <label class="field">
      <span>${t('distributions.kind')}</span>
      <select id="df-kind">${KINDS.map(k => `<option value="${k}" ${item?.kind === k ? 'selected' : ''}>${t(`distributions.kinds.${k}`)}</option>`).join('')}</select>
    </label>
    <label class="field">
      <span>${t('distributions.target')} *</span>
      <select id="df-target" required>
        <option value="">${t('distributions.chooseTarget')}</option>
        ${holdings.length ? `<optgroup label="${escapeHtml(t('distributions.holdingsGroup'))}">${holdings.map(h => `<option value="h:${h.id}" ${targetValue === `h:${h.id}` ? 'selected' : ''}>${escapeHtml(h.name)}${h.active ? '' : ` (${escapeHtml(t('distributions.archived'))})`}</option>`).join('')}</optgroup>` : ''}
        ${portfolio.accounts.length ? `<optgroup label="${escapeHtml(t('distributions.accountsGroup'))}">${portfolio.accounts.map(a => `<option value="a:${a.id}" ${targetValue === `a:${a.id}` ? 'selected' : ''}>${escapeHtml(a.name)}</option>`).join('')}</optgroup>` : ''}
      </select>
    </label>
    <div class="grid-2">
      <label class="field">
        <span>${t('distributions.date')} *</span>
        <input type="date" id="df-date" required value="${escapeHtml(item?.date ?? today())}" />
      </label>
      <label class="field">
        <span>${t('distributions.gross')} *</span>
        <input type="number" step="0.01" min="0" id="df-amount" required value="${item ? item.amount : ''}" />
      </label>
    </div>
    <label class="field">
      <span>${t('distributions.tax')}</span>
      <input type="number" step="0.01" min="0" id="df-tax" value="${item?.tax ?? ''}" placeholder="0" />
      <small class="text-muted">${t('distributions.taxHint')}</small>
    </label>
    <label class="field">
      <span>${t('distributions.note')}</span>
      <input type="text" id="df-note" maxlength="200" value="${escapeHtml(item?.note ?? '')}" />
    </label>
    <small class="text-muted">${t('distributions.formHint')}</small>
    <div class="form-error text-xs text-error"></div>
    <button type="submit" class="btn btn-primary">${t(item ? 'common.save' : 'common.create')}</button>
  `;
  // Kind follows the chosen target until the user picks one
  const kindSel = form.querySelector('#df-kind');
  let kindTouched = Boolean(item);
  kindSel.addEventListener('change', () => { kindTouched = true; });
  form.querySelector('#df-target').addEventListener('change', (e) => {
    if (kindTouched) return;
    const [type, rawId] = e.target.value.split(':');
    if (type === 'a') kindSel.value = 'interest';
    else if (type === 'h') kindSel.value = portfolio.holdings.find(h => h.id === Number(rawId))?.type === 'Stock' ? 'dividend' : 'distribution';
  });

  form.onsubmit = async (e) => {
    e.preventDefault();
    const errEl = form.querySelector('.form-error');
    errEl.textContent = '';
    const [type, rawId] = form.querySelector('#df-target').value.split(':');
    const input = {
      kind: kindSel.value,
      date: form.querySelector('#df-date').value,
      amount: form.querySelector('#df-amount').value,
      tax: form.querySelector('#df-tax').value,
      note: form.querySelector('#df-note').value,
      holdingId: type === 'h' ? Number(rawId) : null,
      accountId: type === 'a' ? Number(rawId) : null
    };
    try {
      await ctx.mutate(doc => (item ? store.updateDistribution(doc, item.id, input) : store.createDistribution(doc, input)));
      state.year = Number(input.date.slice(0, 4));
      ctx.closeModal('create-modal');
      await ctx.refresh();
    } catch (err) {
      errEl.textContent = ctx.errorMessage(err);
    }
  };
  ctx.openModal('create-modal');
}

// ===========================================================================
// Taxes tab
// ===========================================================================
function taxTypeLabel(type) {
  return t(`taxTypes.${type}`);
}

export function renderTaxView() {
  const container = document.getElementById('view-container');
  const portfolio = ctx.getPortfolio();
  const overview = computeTaxOverview(portfolio);
  const years = availableYears(portfolio, overview.years.map(y => y.year));
  const year = selectedYear(years);
  const y = overview.years.find(x => x.year === year);
  const vorabNow = overview.vorab.filter(v => v.year === year);
  const vorabPrev = overview.vorab.filter(v => v.year === year - 1);
  const vorabNowTotal = vorabNow.reduce((s, v) => s + v.amount, 0);
  const vorabNowTaxable = vorabNow.reduce((s, v) => s + v.taxable, 0);
  const rate = baseRate(year, portfolio.baseRates);
  const ratePrev = baseRate(year - 1, portfolio.baseRates);
  const isRunning = year >= new Date().getFullYear();

  const composition = y ? [
    [t('tax.rowInterest'), null, y.interest],
    [t('tax.rowDividends'), null, y.dividends],
    [t('tax.rowFundDistributions'), y.fundDistributions !== y.fundDistributionsTaxable ? t('tax.afterExemption', { gross: fmtEUR(y.fundDistributions) }) : null, y.fundDistributionsTaxable],
    [t('tax.rowStockSales'), y.stockLosses ? t('tax.gainsLosses', { gains: fmtEUR(y.stockGains), losses: fmtEUR(y.stockLosses) }) : null, y.stockSalesNet],
    [t('tax.rowFundSales'), y.fundSalesGross !== y.fundSalesTaxable ? t('tax.afterExemption', { gross: fmtEUR(y.fundSalesGross) }) : null, y.fundSalesTaxable],
    [t('tax.rowVorabPrev', { year: year - 1 }), y.vorabPrevGross !== y.vorabPrev ? t('tax.afterExemption', { gross: fmtEUR(y.vorabPrevGross) }) : t('tax.vorabPrevSub', { year }), y.vorabPrev]
  ].filter(([, , v]) => Math.abs(v) >= 0.005) : [];
  const carryIn = y ? overview.years.find(x => x.year === year - 1) : null;

  const banksExceeded = y?.banks.filter(b => b.exceeded > 0) || [];
  const banksFree = y?.banks.filter(b => b.free > 0 && b.income < b.amount) || [];

  container.innerHTML = `
    <section class="toolbar-box">
      <div class="flex-row gap-3">
        <h2 class="title-md">${t('tax.title')}</h2>
        ${yearSelectHtml('tax-year', years, year)}
      </div>
      <div class="flex-row gap-2">
        <button type="button" class="btn btn-secondary" id="tax-exemptions-btn">${t('tax.exemptionsButton')}</button>
        <button type="button" class="btn btn-secondary" id="tax-base-rates-btn">${t('tax.baseRatesButton')}</button>
      </div>
    </section>
    <p class="text-xs text-muted" style="margin:0">${t('tax.disclaimer')}</p>

    <section class="grid-4">
      <div data-tile="tax-taxable" class="card kpi-card">
        <span class="text-xs text-muted">${t('tax.kpiTaxable', { year })}${partialMark(year)}</span>
        <div class="kpi-value tabular-nums">${fmtEUR(y?.taxable ?? 0, 0)}</div>
        <div class="text-xs text-muted">${t('tax.kpiTaxableSub')}</div>
      </div>
      <div data-tile="tax-allowance" class="card kpi-card">
        <span class="text-xs text-muted">${t('tax.kpiAllowance')}</span>
        <div class="kpi-value tabular-nums">${fmtEUR(y?.allowanceUsed ?? 0, 0)} <span class="text-muted" style="font-size:15px;font-weight:600">/ ${fmtEUR(y?.allowance ?? 1000, 0)}</span></div>
        <div class="progress-track"><div style="width:${y ? Math.min(100, (y.allowanceUsed / y.allowance) * 100) : 0}%;background:var(--chart-1)"></div></div>
        <div class="text-xs text-muted">${y && y.allowanceUsed < y.allowance ? t('tax.kpiAllowanceFree', { free: fmtEUR(y.allowance - y.allowanceUsed, 0) }) : t('tax.kpiAllowanceFull')}</div>
      </div>
      <div data-tile="tax-estimate" class="card kpi-card">
        <span class="text-xs text-muted">${t('tax.kpiTax', { year })}${partialMark(year)}</span>
        <div class="kpi-value tabular-nums">${fmtEUR(y?.tax ?? 0, 0)}</div>
        <div class="text-xs text-muted">${t('tax.kpiTaxSub', { withheld: fmtEUR(y?.withheld ?? 0, 0) })}</div>
      </div>
      <div data-tile="tax-vorab" class="card kpi-card">
        <span class="text-xs text-muted">${t('tax.kpiVorab', { year })}</span>
        <div class="kpi-value tabular-nums">${fmtEUR(vorabNowTotal, 0)}</div>
        <div class="text-xs text-muted">${t('tax.kpiVorabSub', { date: fmtDate(`${year + 1}-01-02`), taxable: fmtEUR(vorabNowTaxable, 0) })}</div>
      </div>
    </section>

    <section class="grid-3">
      <div data-tile="tax-composition" class="card chart-card">
        <div class="flex-between"><h3 class="title-md">${t('tax.compositionTitle', { year })}</h3><span class="badge">${t('tax.estimate')}</span></div>
        ${composition.length ? `<div class="stack-xs">
          ${composition.map(([label, sub, value]) => `<div class="row-kv"><span>${label}${sub ? ` <span class="text-muted">${sub}</span>` : ''}</span><span class="tabular-nums">${fmtEUR(value)}</span></div>`).join('')}
          ${carryIn && (carryIn.lossCarryStock || carryIn.lossCarryOther) ? `<div class="row-kv"><span class="text-muted">${t('tax.rowCarryIn', { amount: fmtEUR(carryIn.lossCarryStock + carryIn.lossCarryOther) })}</span><span></span></div>` : ''}
          <div class="row-kv total"><span>${t('tax.rowTaxable')}</span><span class="tabular-nums">${fmtEUR(y.taxable)}</span></div>
          <div class="row-kv"><span>${t('tax.rowAllowance')}</span><span class="tabular-nums">−${fmtEUR(y.allowanceUsed)}</span></div>
          <div class="row-kv"><span>${t('tax.rowRate', { rate: new Intl.NumberFormat(locale(), { style: 'percent', maximumFractionDigits: 3 }).format(TAX_RATE) })}</span><span class="tabular-nums font-semibold">${fmtEUR(y.tax)}</span></div>
          ${y.lossCarryStock || y.lossCarryOther ? `<div class="row-kv"><span class="text-muted">${t('tax.rowCarryOut', { stock: fmtEUR(y.lossCarryStock), other: fmtEUR(y.lossCarryOther) })}</span><span></span></div>` : ''}
        </div>` : `<p class="text-xs text-muted">${t('tax.noIncome', { year })}</p>`}
      </div>
      <div data-tile="tax-exemptions" class="card chart-card">
        <h3 class="title-md">${t('tax.exemptionsTitle', { year })}</h3>
        ${y?.banks.length ? `<div class="stack-sm">${y.banks.map((b, i) => `
          <div class="stack-xs">
            <div class="flex-between text-xs"><span><b>${escapeHtml(b.bank)}</b> · ${t('tax.exemptionOrder', { amount: fmtEUR(b.amount, 0) })}</span>
              ${b.exceeded > 0 || (b.amount > 0 && b.free <= 0) ? `<span class="pill pill-warn">${t('tax.exhausted')}</span>` : `<span class="pill pill-neutral">${t('tax.free', { amount: fmtEUR(b.free, 0) })}</span>`}</div>
            <div class="progress-track"><div style="width:${b.amount > 0 ? Math.min(100, (b.used / b.amount) * 100) : 0}%;background:var(--chart-${(i % 8) + 1})"></div></div>
            <div class="text-xs text-muted">${t('tax.bankUsage', { used: fmtEUR(b.used, 0), income: fmtEUR(b.income, 0) })}</div>
          </div>`).join('')}</div>
          ${banksExceeded.length && banksFree.length ? `<div class="hint warn"><span class="ic">!</span><span>${t('tax.rebalanceHint', {
            full: banksExceeded.map(b => escapeHtml(b.bank)).join(', '),
            free: banksFree.map(b => `${escapeHtml(b.bank)} (${fmtEUR(b.free, 0)})`).join(', ')
          })}</span></div>` : ''}
          ${y.unassigned > 0.005 ? `<p class="text-xs text-muted" style="margin:0">${t('tax.unassigned', { amount: fmtEUR(y.unassigned, 0) })}</p>` : ''}
        ` : `<p class="text-xs text-muted" style="margin:0">${t('tax.noExemptions', { year })}</p>`}
      </div>
    </section>

    <section data-tile="tax-vorab-table" class="card table-card">
      <div class="table-header">
        <h3 class="title-md">${t('tax.vorabTitle')}</h3>
        <div class="flex-wrap gap-2">
          <span class="badge">${t('tax.baseRateBadge', { year: year - 1, rate: ratePrev == null ? '—' : `${String(ratePrev).replace('.', locale().startsWith('de') ? ',' : '.')} %` })}</span>
          <span class="badge">${t('tax.baseRateBadge', { year, rate: rate == null ? '—' : `${String(rate).replace('.', locale().startsWith('de') ? ',' : '.')} %` })}</span>
        </div>
      </div>
      ${vorabPrev.length || vorabNow.length ? `<div class="table-wrap"><table class="data-table">
        <thead><tr>
          <th>${t('tax.colYear')}</th><th>${t('tax.colFund')}</th><th>${t('tax.colType')}</th>
          <th class="num">${t('tax.colValueStart')}</th><th class="num">${t('tax.colBase')}</th><th class="num">${t('tax.colIncrease')}</th>
          <th class="num">${t('tax.colDistributions')}</th><th class="num">${t('tax.colVorab')}</th><th class="num">${t('tax.colTaxable')}</th><th>${t('tax.colNote')}</th>
        </tr></thead>
        <tbody>${[...vorabPrev, ...vorabNow].map(v => `
          <tr${v.forecast ? ' class="is-current"' : ''}>
            <td>${v.year}</td><td>${escapeHtml(v.name)}</td><td class="text-muted">${taxTypeLabel(v.taxType)}</td>
            <td class="num tabular-nums">${fmtEUR(v.valueStart, 0)}</td>
            <td class="num tabular-nums">${fmtEUR(v.base)}</td>
            <td class="num tabular-nums ${valClass(v.increase)}">${v.increase >= 0 ? '+' : ''}${fmtEUR(v.increase, 0)}</td>
            <td class="num tabular-nums">${fmtEUR(v.distributions, 0)}</td>
            <td class="num tabular-nums font-semibold">${fmtEUR(v.amount)}</td>
            <td class="num tabular-nums">${fmtEUR(v.taxable)}</td>
            <td>${vorabNote(v)}</td>
          </tr>`).join('')}
        </tbody>
        <tfoot><tr><td colspan="7">${t('tax.vorabSum', { year, date: fmtDate(`${year + 1}-01-02`) })}</td><td class="num tabular-nums">${fmtEUR(vorabNowTotal)}</td><td class="num tabular-nums">${fmtEUR(vorabNowTaxable)}</td><td></td></tr></tfoot>
      </table></div>` : `<div class="empty-state"><p class="text-xs text-muted">${t('tax.vorabEmpty')}</p></div>`}
      <div class="hint info" style="margin:12px 16px"><span class="ic">i</span><span>${t('tax.vorabHint', { year, next: year + 1 })}${isRunning && vorabNowTaxable > 0 ? ` ${t('tax.vorabNextYearHint', { next: year + 1, amount: fmtEUR(vorabNowTaxable, 0) })}` : ''}</span></div>
    </section>

    <section data-tile="tax-years" class="card table-card">
      <div class="table-header">
        <h3 class="title-md">${t('tax.yearsTitle')}</h3>
        <span class="badge">${t('tax.allowanceBadge')}</span>
      </div>
      <div class="table-wrap"><table class="data-table">
        <thead><tr>
          <th>${t('tax.colYear')}</th><th class="num">${t('tax.colGains')}</th><th class="num">${t('tax.colLosses')}</th>
          <th class="num">${t('tax.colIncome')}</th><th class="num">${t('tax.colVorabPrev')}</th><th class="num">${t('tax.colTaxableYear')}</th>
          <th class="num">${t('tax.colAllowance')}</th><th class="num">${t('tax.colTax')}</th>
        </tr></thead>
        <tbody>${[...overview.years].reverse().map(row => `
          <tr${row.year === year ? ' class="is-current"' : ''}>
            <td>${row.year}${partialMark(row.year)}</td>
            <td class="num tabular-nums">${fmtEUR(row.gains, 0)}</td>
            <td class="num tabular-nums ${row.losses ? 'text-neg' : ''}">${fmtEUR(row.losses, 0)}</td>
            <td class="num tabular-nums">${fmtEUR(row.interest + row.dividends + row.fundDistributions, 0)}</td>
            <td class="num tabular-nums">${fmtEUR(row.vorabPrevGross, 0)}</td>
            <td class="num tabular-nums">${fmtEUR(row.taxable, 0)}</td>
            <td class="num tabular-nums">${fmtEUR(row.allowanceUsed, 0)} / ${fmtEUR(row.allowance, 0)}</td>
            <td class="num tabular-nums font-semibold">${fmtEUR(row.tax, 0)}</td>
          </tr>`).join('')}
        </tbody>
      </table></div>
      <div class="text-xs text-muted" style="padding:10px 16px">${t('tax.yearsNote')}</div>
    </section>
  `;

  bindYearSelect(container, 'tax-year', renderTaxView);
  container.querySelector('#tax-base-rates-btn').addEventListener('click', openBaseRatesModal);
  container.querySelector('#tax-exemptions-btn').addEventListener('click', () => ctx.openTaxExemptions());
  applyTileLayout('tax', container);
}

function vorabNote(v) {
  if (v.missingRate) return `<span class="pill pill-warn">${t('tax.noteMissingRate')}</span>`;
  if (v.forecast) return `<span class="pill pill-warn">${t('tax.noteForecast')}</span>`;
  if (v.soldOut) return `<span class="text-muted">${t('tax.noteSold')}</span>`;
  if (v.coveredByDistributions) return `<span class="text-muted">${t('tax.noteCovered')}</span>`;
  if (v.capped) return `<span class="text-muted">${t('tax.noteCapped')}</span>`;
  if (v.rate != null && v.rate <= 0) return `<span class="text-muted">${t('tax.noteNegativeRate')}</span>`;
  return `<span class="text-muted">${t('tax.noteCharged', { date: fmtDate(`${v.year + 1}-01-02`) })}</span>`;
}

function openBaseRatesModal() {
  const portfolio = ctx.getPortfolio();
  const current = new Date().getFullYear();
  const years = [];
  for (let y = current; y >= 2018; y--) years.push(y);
  const fmtRate = (r) => (r == null ? '' : String(r));
  document.getElementById('create-modal-title').textContent = t('tax.baseRatesTitle');
  const form = document.getElementById('create-form');
  form.innerHTML = `
    <p class="text-xs text-muted" style="margin:0">${t('tax.baseRatesIntro')}</p>
    <div class="stack-xs">${years.map(y => `
      <label class="inline-row">
        <span class="text-xs">${y}</span>
        <input type="number" step="0.01" class="input-sm base-rate-input" data-year="${y}" value="${fmtRate(portfolio.baseRates?.[y])}" placeholder="${DEFAULT_BASE_RATES[y] != null ? fmtRate(DEFAULT_BASE_RATES[y]) : t('tax.baseRateUnknown')}" aria-label="${t('tax.baseRateFor', { year: y })}" />
      </label>`).join('')}
    </div>
    <div class="form-error text-xs text-error"></div>
    <button type="submit" class="btn btn-primary">${t('common.save')}</button>
  `;
  form.onsubmit = async (e) => {
    e.preventDefault();
    const errEl = form.querySelector('.form-error');
    errEl.textContent = '';
    const rates = { ...portfolio.baseRates };
    form.querySelectorAll('.base-rate-input').forEach(input => { rates[input.dataset.year] = input.value.trim(); });
    try {
      await ctx.mutate(doc => store.setBaseRates(doc, rates));
      ctx.closeModal('create-modal');
      await ctx.refresh();
    } catch (err) {
      errEl.textContent = ctx.errorMessage(err);
    }
  };
  ctx.openModal('create-modal');
}

// ===========================================================================
// Performance tab
// ===========================================================================
export function renderPerformanceView() {
  const container = document.getElementById('view-container');
  const portfolio = ctx.getPortfolio();
  const list = listDistributions(portfolio);
  const perf = computePerformance(portfolio, { distributions: list });
  if (!perf.total) {
    container.innerHTML = `<div class="card empty-state"><h2 class="title-lg">${t('performance.emptyTitle')}</h2><p class="text-xs text-muted" style="max-width:480px">${t('performance.emptyText')}</p></div>`;
    applyTileLayout('performance', container);
    return;
  }
  const total = perf.total;
  const since = `${t('months.short')[total.first.month]} ${total.first.year}`;
  const holdingsPerf = computeHoldingPerformance(portfolio, { distributions: list })
    .sort((a, b) => Number(b.holding.active) - Number(a.holding.active) || (b.ttwrorPa ?? b.ttwror ?? -9) - (a.ttwrorPa ?? a.ttwror ?? -9));
  const yearLabel = (y) => `${y.year}${y.partial ? '*' : ''}`;
  const firstYear = perf.years[0];
  const lastYear = perf.years[perf.years.length - 1];

  container.innerHTML = `
    <section class="grid-4">
      <div data-tile="perf-ttwror" class="card kpi-card">
        <span class="text-xs text-muted">${t('performance.kpiTtwror', { since })}</span>
        <div class="kpi-value tabular-nums ${valClass(total.ttwror)}">${pct1(total.ttwror)}</div>
        <div class="text-xs text-muted">${t('performance.kpiTtwrorSub')}</div>
      </div>
      <div data-tile="perf-ttwror-pa" class="card kpi-card">
        <span class="text-xs text-muted">${t('performance.kpiTtwrorPa')}</span>
        <div class="kpi-value tabular-nums">${total.ttwrorPa == null ? '—' : t('performance.perYear', { value: pct1(total.ttwrorPa) })}</div>
        <div class="text-xs text-muted">${t('performance.kpiTtwrorPaSub', { years: new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(total.months / 12) })}</div>
      </div>
      <div data-tile="perf-irr" class="card kpi-card">
        <span class="text-xs text-muted">${t('performance.kpiIrr')}</span>
        <div class="kpi-value tabular-nums">${total.irrPa == null ? (total.irr == null ? '—' : pct1(total.irr)) : t('performance.perYear', { value: pct1(total.irrPa) })}</div>
        <div class="text-xs text-muted">${t('performance.kpiIrrSub')}</div>
      </div>
      <div data-tile="perf-simple" class="card kpi-card">
        <span class="text-xs text-muted">${t('performance.kpiSimple')}</span>
        <div class="kpi-value tabular-nums">${pct1(total.simpleReturn)}</div>
        <div class="text-xs text-muted">${t('performance.kpiSimpleSub', { gain: fmtEUR(total.gain, 0), invested: fmtEUR(total.start + total.inflow, 0) })}</div>
      </div>
    </section>

    <section class="grid-2">
      <div data-tile="perf-years-chart" class="card chart-card">
        <h3 class="title-md">${t('performance.chartYears')}</h3>
        <div id="chart-perf-years"></div>
        ${lastYear.partial || firstYear.partial ? `<span class="text-xs text-muted">${t('performance.partialNote')}</span>` : ''}
      </div>
      <div data-tile="perf-cumulative-chart" class="card chart-card">
        <h3 class="title-md">${t('performance.chartCumulative')}</h3>
        <div id="chart-perf-cumulative"></div>
        <span class="text-xs text-muted">${t('performance.cumulativeNote', { since, value: new Intl.NumberFormat(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(1 + total.ttwror) })}</span>
      </div>
    </section>

    <section data-tile="perf-years" class="card table-card">
      <div class="table-header">
        <h3 class="title-md">${t('performance.yearsTitle')}</h3>
        <span class="badge">${t('performance.yearsBadge')}</span>
      </div>
      <div class="table-wrap"><table class="data-table">
        <thead><tr>
          <th>${t('performance.colYear')}</th><th class="num">${t('performance.colStart')}</th><th class="num">${t('performance.colFlows')}</th>
          <th class="num">${t('performance.colDistributions')}</th><th class="num">${t('performance.colEnd')}</th><th class="num">${t('performance.colGain')}</th>
          <th class="num">${t('performance.colSimple')}</th><th class="num">TTWROR</th><th class="num">${t('performance.colIrr')}</th>
        </tr></thead>
        <tbody>${[...perf.years].reverse().map(y => `
          <tr>
            <td>${yearLabel(y)}</td>
            <td class="num tabular-nums">${fmtEUR(y.start, 0)}</td>
            <td class="num tabular-nums">${fmtEUR(y.flow, 0)}</td>
            <td class="num tabular-nums">${fmtEUR(y.dist, 0)}</td>
            <td class="num tabular-nums">${fmtEUR(y.end, 0)}</td>
            <td class="num tabular-nums ${valClass(y.gain)}">${y.gain >= 0 ? '+' : ''}${fmtEUR(y.gain, 0)}</td>
            <td class="num tabular-nums">${pct1(y.simpleReturn)}</td>
            <td class="num"><span class="pill ${pillClass(y.ttwror)}">${pct1(y.ttwror)}</span></td>
            <td class="num tabular-nums">${pct1(y.irr)}</td>
          </tr>`).join('')}
        </tbody>
        <tfoot><tr>
          <td>${t('performance.total')}</td>
          <td class="num tabular-nums">${fmtEUR(total.start, 0)}</td>
          <td class="num tabular-nums">${fmtEUR(total.flow, 0)}</td>
          <td class="num tabular-nums">${fmtEUR(total.dist, 0)}</td>
          <td class="num tabular-nums">${fmtEUR(total.end, 0)}</td>
          <td class="num tabular-nums ${valClass(total.gain)}">${total.gain >= 0 ? '+' : ''}${fmtEUR(total.gain, 0)}</td>
          <td class="num tabular-nums">${pct1(total.simpleReturn)}</td>
          <td class="num tabular-nums">${pct1(total.ttwror)}${total.ttwrorPa != null ? ` · ${t('performance.perYear', { value: pct1(total.ttwrorPa) })}` : ''}</td>
          <td class="num tabular-nums">${total.irrPa != null ? t('performance.perYear', { value: pct1(total.irrPa) }) : pct1(total.irr)}</td>
        </tr></tfoot>
      </table></div>
    </section>

    <section class="grid-3">
      <div data-tile="perf-holdings" class="card table-card">
        <div class="table-header">
          <h3 class="title-md">${t('performance.holdingsTitle')}</h3>
          <span class="badge">${t('performance.holdingsBadge')}</span>
        </div>
        <div class="table-wrap"><table class="data-table">
          <thead><tr>
            <th>${t('performance.colHolding')}</th><th>${t('performance.colSince')}</th>
            <th class="num">TTWROR</th><th class="num">${t('performance.colTtwrorPa')}</th><th class="num">${t('performance.colIrrPa')}</th>
          </tr></thead>
          <tbody>${holdingsPerf.map(p => `
            <tr${p.holding.active ? '' : ' class="text-muted"'}>
              <td>${escapeHtml(p.holding.name)}${p.holding.active ? '' : ` <span class="badge">${t('performance.sold')}</span>`}</td>
              <td class="tabular-nums">${String(p.first.month + 1).padStart(2, '0')}/${p.first.year}</td>
              <td class="num"><span class="pill ${pillClass(p.ttwror)}">${pct1(p.ttwror)}</span></td>
              <td class="num tabular-nums">${p.ttwrorPa == null ? `<span class="text-muted" title="${escapeHtml(t('performance.shortPeriod'))}">—</span>` : pct1(p.ttwrorPa)}</td>
              <td class="num tabular-nums">${p.irrPa == null ? `<span class="text-muted" title="${escapeHtml(t('performance.shortPeriod'))}">—</span>` : pct1(p.irrPa)}</td>
            </tr>`).join('')}
          </tbody>
        </table></div>
      </div>
      <div data-tile="perf-explain" class="card chart-card">
        <h3 class="title-md">${t('performance.explainTitle')}</h3>
        <div class="stack-sm text-xs">
          <div class="return-item"><span class="section-label">${t('performance.explainSimpleLabel')}</span><span>${t('performance.explainSimple')}</span></div>
          <div class="return-item"><span class="section-label">TTWROR</span><span>${t('performance.explainTtwror')}</span></div>
          <div class="return-item"><span class="section-label">${t('performance.explainIrrLabel')}</span><span>${t('performance.explainIrr')}</span></div>
          <p class="text-muted" style="margin:0">${t('performance.explainMethod')}</p>
        </div>
      </div>
    </section>
  `;

  const pctFormat = (v) => pct1(v);
  renderBarComparisonChart('chart-perf-years', perf.years.map(yearLabel), [
    { name: 'TTWROR', color: 'var(--chart-1)', data: perf.years.map(y => y.ttwror) },
    { name: t('performance.colIrr'), color: 'var(--chart-2)', data: perf.years.map(y => y.irr) },
    { name: t('performance.colSimple'), color: 'var(--chart-8)', data: perf.years.map(y => y.simpleReturn) }
  ], { format: pctFormat, minMax: 0.05 });
  renderBarComparisonChart('chart-perf-cumulative', perf.years.map(yearLabel), [
    { name: t('performance.chartCumulative'), color: 'var(--chart-1)', data: perf.years.map(y => y.cumulative) }
  ], { format: pctFormat, minMax: 0.05 });
  applyTileLayout('performance', container);
}
