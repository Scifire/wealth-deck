/**
 * "Look-through" tab (#54): countries, sectors, companies and overlap of the
 * ETFs and funds, plus the dialog to import a fund's holdings data.
 */
import { t, getLanguage, LANGUAGES } from '/i18n.js';
import { fmtEUR, fmtNumber, fmtPct, computeLatestHoldingsSnapshot } from '/shared/calculations.js';
import { decodeCsvBytes } from '/shared/broker-csv.js';
import { looksLikeLegacyXls, looksLikeXlsx, readXlsxRows } from '/shared/xlsx-reader.js';
import * as lt from '/shared/etf-lookthrough.js';
import * as store from '/shared/portfolio-store.js';
import { showTooltip, hideTooltip } from '/charts.js';
import { applyTileLayout } from '/tile-grid.js';

const TOP_BUCKETS = 12;
const TOP_COMPANIES = 25;
const PREVIEW_ROWS = 8;
const ROLE_ORDER = ['name', 'isin', 'weight', 'country', 'sector', 'assetClass', 'ticker'];

let ctx = null;
const view = { showAllCompanies: false, companyFilter: '', onlyShared: false, pair: null };
let importState = null;

const escapeHtml = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const locale = () => LANGUAGES[getLanguage()].locale;
const fmtWeight = (pct) => fmtPct(pct / 100, false);
const fmtDate = (iso) => (iso ? new Intl.DateTimeFormat(locale(), { timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`)) : '—');
const today = () => new Date().toISOString().slice(0, 10);
const columnLetter = (index) => {
  let s = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

let regionNames = null;
let regionLocale = null;

/** Display name of a country code, a special bucket or a label from a file. */
export function countryLabel(key) {
  if (key === lt.BUCKET_UNKNOWN) return t('lookthrough.bucketUnknown');
  if (key === lt.BUCKET_REST) return t('lookthrough.bucketRest');
  if (key === lt.BUCKET_NO_DATA) return t('lookthrough.bucketNoData');
  if (!/^[A-Z]{2}$/.test(key)) return key;
  if (regionLocale !== locale()) {
    regionLocale = locale();
    try {
      regionNames = new Intl.DisplayNames([regionLocale], { type: 'region' });
    } catch {
      regionNames = null;
    }
  }
  try {
    return regionNames?.of(key) || key;
  } catch {
    return key;
  }
}

/** Display name of a GICS sector key, a special bucket or a label from a file. */
export function sectorLabel(key) {
  if (key === lt.BUCKET_UNKNOWN) return t('lookthrough.bucketUnknown');
  if (key === lt.BUCKET_REST) return t('lookthrough.bucketRest');
  if (key === lt.BUCKET_NO_DATA) return t('lookthrough.bucketNoData');
  return lt.SECTOR_KEYS.includes(key) ? t(`lookthrough.sectors.${key}`) : key;
}

/**
 * @param context { getPortfolio, mutate, refresh, openModal, closeModal, errorMessage }
 */
export function initLookThrough(context) {
  ctx = context;
  document.getElementById('lookthrough-import-btn').addEventListener('click', saveImport);
}

// ---------------------------------------------------------------------------
// Tab
// ---------------------------------------------------------------------------

export function renderLookThroughView() {
  const container = document.getElementById('view-container');
  const portfolio = ctx.getPortfolio();
  const snap = computeLatestHoldingsSnapshot(portfolio);
  const result = lt.computeLookThrough(snap.activeItems, portfolio.etfData || {});

  if (!result.funds.length) {
    container.innerHTML = `
      <div class="card empty-state">
        <h2 class="title-lg">${t('lookthrough.emptyTitle')}</h2>
        <p class="text-muted text-xs" style="max-width:520px">${t('lookthrough.emptyText')}</p>
      </div>`;
    applyTileLayout('lookthrough', container);
    return;
  }

  const { coverage } = result;
  container.innerHTML = `
    <section class="grid-4">
      <div data-tile="lookthrough-value" class="card kpi-card">
        <span class="text-xs text-muted">${t('lookthrough.kpiValue')}</span>
        <div class="kpi-value tabular-nums">${fmtEUR(result.fundValue)}</div>
        <div class="text-xs text-muted">${t('lookthrough.kpiValueSub', { count: result.funds.length })}${result.stocks.length
          ? ` ${t('lookthrough.kpiStocksSub', { value: fmtEUR(result.totalValue - result.fundValue, 0) })}` : ''}</div>
      </div>
      <div data-tile="lookthrough-coverage" class="card kpi-card">
        <span class="text-xs text-muted">${t('lookthrough.kpiCoverage')}</span>
        <div class="kpi-value tabular-nums">${fmtPct(coverage.share, false)}</div>
        <div class="text-xs text-muted">${t('lookthrough.kpiCoverageSub', { withData: coverage.fundsWithData, count: result.funds.length })}</div>
      </div>
      <div data-tile="lookthrough-isin" class="card kpi-card">
        <span class="text-xs text-muted">${t('lookthrough.kpiIsin')}</span>
        <div class="kpi-value tabular-nums">${coverage.fundsFull ? fmtPct(coverage.isinShare, false) : '—'}</div>
        <div class="text-xs text-muted">${t('lookthrough.kpiIsinSub')}</div>
      </div>
      <div data-tile="lookthrough-as-of" class="card kpi-card">
        <span class="text-xs text-muted">${t('lookthrough.kpiAsOf')}</span>
        <div class="kpi-value tabular-nums">${fmtDate(coverage.oldestAsOf)}</div>
        <div class="text-xs text-muted">${t('lookthrough.kpiAsOfSub')}</div>
      </div>
    </section>

    ${fundsTableHtml(result)}

    ${coverage.fundsWithData || result.stocks.length ? `
      <section class="grid-2">
        ${bucketCardHtml('lt-countries', t('lookthrough.countriesTitle'), t('lookthrough.countriesSub'), result.countries, countryLabel, 'otherCountries', unknownHintHtml(result, result.countries, 'country'), euTotalRowHtml(result.countries))}
        ${bucketCardHtml('lt-sectors', t('lookthrough.sectorsTitle'), t('lookthrough.sectorsSub'), result.sectors, sectorLabel, 'otherSectors', unknownHintHtml(result, result.sectors, 'sector'))}
      </section>
      ${companiesCardHtml(result)}
      ${overlapSummaryCardHtml(result)}
      ${overlapCardHtml(result)}
    ` : ''}
  `;
  bindView(container, result);
  applyTileLayout('lookthrough', container);
}

function statusHtml(fund) {
  if (fund.status === 'full') return `<span class="pill pill-pos">${t('lookthrough.statusFull', { count: fmtNumber(fund.snapshot.positions.length, 0) })}</span>`;
  if (fund.status === 'partial') return `<span class="pill pill-neutral">${t('lookthrough.statusPartial')}</span>`;
  return `<span class="pill pill-neg">${t('lookthrough.statusNone')}</span>`;
}

function fundsTableHtml(result) {
  return `
    <section data-tile="lookthrough-funds" class="card table-card">
      <div class="table-header">
        <div>
          <h2 class="title-md">${t('lookthrough.dataTitle')}</h2>
          <p class="text-xs text-muted">${t('lookthrough.dataSub')}</p>
        </div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>${t('lookthrough.colFund')}</th>
              <th class="num">${t('lookthrough.colValue')}</th>
              <th>${t('lookthrough.colData')}</th>
              <th>${t('lookthrough.colAsOf')}</th>
              <th>${t('lookthrough.colSource')}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${result.funds.map(fund => `
              <tr>
                <td>
                  <div class="font-semibold">${escapeHtml(fund.name)}</div>
                  <div class="text-xs font-mono text-muted">${escapeHtml(fund.isin)}</div>
                </td>
                <td class="num tabular-nums">${fmtEUR(fund.value)}</td>
                <td>${statusHtml(fund)}${fund.snapshot?.positions.length && (fund.snapshot.countries || fund.snapshot.sectors)
                  ? ` <span class="text-xs text-muted">${t('lookthrough.statusPlusSplit')}</span>` : ''}${missingColumnsHtml(fund)}</td>
                <td class="tabular-nums">${fmtDate(fund.snapshot?.asOf)}</td>
                <td class="text-xs text-muted lt-source" title="${escapeHtml(fund.snapshot?.source || '')}">${escapeHtml(fund.snapshot?.source || '')}</td>
                <td class="num nowrap">
                  <button type="button" class="btn btn-secondary input-sm lt-import-btn" data-id="${fund.id}">${t(fund.snapshot ? 'lookthrough.update' : 'lookthrough.import')}</button>
                  ${fund.snapshot ? `<button type="button" class="link-btn link-danger lt-remove-btn" data-id="${fund.id}">${t('lookthrough.remove')}</button>` : ''}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </section>`;
}

/** Note for a holdings list without a country or sector column (#60). */
function missingColumnsHtml(fund) {
  if (!fund.missing) return '';
  const country = fund.missing.country >= 0.5 && !fund.snapshot.countries;
  const sector = fund.missing.sector >= 0.5 && !fund.snapshot.sectors;
  if (!country && !sector) return '';
  const key = country && sector ? 'missingBoth' : (country ? 'missingCountry' : 'missingSector');
  return `<div class="text-xs text-muted">${t(`lookthrough.${key}`)}</div>`;
}

/** Hint below a chart when part of the value has no country or sector: which funds cause it (#60). */
function unknownHintHtml(result, buckets, field) {
  const unknown = buckets.find(b => b.key === lt.BUCKET_UNKNOWN);
  if (!unknown || unknown.share < 0.005) return '';
  const key = field === 'country' ? 'unknownCountry' : 'unknownSector';
  const funds = result.funds
    .filter(f => f.missing?.[key] > 0.01)
    .sort((a, b) => b.value * b.missing[key] - a.value * a.missing[key])
    .slice(0, 3)
    .map(f => escapeHtml(f.name));
  if (!funds.length) return '';
  return `<p class="text-xs text-muted">${t(field === 'country' ? 'lookthrough.unknownCountryHint' : 'lookthrough.unknownSectorHint', { funds: funds.join(', ') })}</p>`;
}

/** Top buckets, the rest folded into "other"; special buckets stay last. */
function foldBuckets(buckets) {
  const regular = buckets.filter(b => !b.key.startsWith('__'));
  const special = buckets.filter(b => b.key.startsWith('__'));
  if (regular.length <= TOP_BUCKETS + 1) return { rows: [...regular, ...special], other: null };
  const rest = regular.slice(TOP_BUCKETS);
  const other = {
    key: '__other',
    count: rest.length,
    value: rest.reduce((s, b) => s + b.value, 0),
    share: rest.reduce((s, b) => s + b.share, 0)
  };
  return { rows: [...regular.slice(0, TOP_BUCKETS), other, ...special], other };
}

/**
 * Highlighted EU total below the country bars (#65). It aggregates rows already shown,
 * so it is not an extra share. Returns a renderer that gets the bar scale of the card.
 */
function euTotalRowHtml(countries) {
  const eu = lt.euTotal(countries);
  if (!eu) return '';
  const label = t('lookthrough.euTotal');
  return (max) => `
    <div class="lt-bar-row lt-bar-total" role="row" data-label="${escapeHtml(label)}" data-value="${eu.value}" data-share="${eu.share}"
      title="${escapeHtml(t('lookthrough.euTotalTitle'))}">
      <span class="lt-bar-label font-semibold" role="cell">${escapeHtml(label)}
        <span class="text-xs text-muted">${t('lookthrough.euTotalSub', { count: eu.countries })}</span></span>
      <span class="lt-bar-track" role="presentation"><span class="lt-bar-fill is-total" style="width:${Math.min(100, Math.max(1, (eu.share / max) * 100)).toFixed(1)}%"></span></span>
      <span class="lt-bar-value tabular-nums font-semibold" role="cell">${fmtPct(eu.share, false)}</span>
    </div>`;
}

function bucketCardHtml(id, title, subtitle, buckets, labelOf, otherKey, hint = '', footer = '') {
  const { rows } = foldBuckets(buckets);
  const max = Math.max(...rows.map(b => b.share), 0.0001);
  return `
    <section data-tile="${id}" class="card chart-card">
      <div>
        <h2 class="title-md">${title}</h2>
        <p class="text-xs text-muted">${subtitle}</p>
      </div>
      <div class="lt-bars" id="${id}" role="table" aria-label="${escapeHtml(title)}">
        ${rows.map(b => {
          const label = b.key === '__other' ? t(`lookthrough.${otherKey}`, { count: b.count }) : labelOf(b.key);
          const muted = b.key.startsWith('__');
          return `
            <div class="lt-bar-row" role="row" data-label="${escapeHtml(label)}" data-value="${b.value}" data-share="${b.share}">
              <span class="lt-bar-label${muted ? ' text-muted' : ''}" role="cell" title="${escapeHtml(label)}">${escapeHtml(label)}</span>
              <span class="lt-bar-track" role="presentation"><span class="lt-bar-fill${muted ? ' is-muted' : ''}" style="width:${Math.max(1, (b.share / max) * 100).toFixed(1)}%"></span></span>
              <span class="lt-bar-value tabular-nums" role="cell">${fmtPct(b.share, false)}</span>
            </div>`;
        }).join('')}
      </div>
      ${typeof footer === 'function' ? footer(max) : footer}
      ${hint}
    </section>`;
}

function filteredCompanies(result) {
  const filter = lt.normalizeKey(view.companyFilter);
  return result.companies.filter(c => (!filter || lt.normalizeKey(`${c.name} ${c.isin}`).includes(filter))
    && (!view.onlyShared || c.fundCount > 1));
}

function companyRowsHtml(result) {
  const list = filteredCompanies(result);
  const shown = view.showAllCompanies ? list : list.slice(0, TOP_COMPANIES);
  if (!shown.length) return `<tr><td colspan="7" class="text-muted">${t('lookthrough.companiesNone')}</td></tr>`;
  return shown.map(c => `
    <tr>
      <td class="tabular-nums text-muted">${result.companies.indexOf(c) + 1}</td>
      <td>
        <div class="font-semibold">${escapeHtml(c.name)}</div>
        <div class="text-xs font-mono text-muted">${escapeHtml(c.isin)}</div>
      </td>
      <td>${escapeHtml(c.country ? countryLabel(c.country) : '')}${c.countryFromIsin
        ? ` <span class="text-xs text-muted" title="${escapeHtml(t('lookthrough.countryFromIsinTitle'))}">${t('lookthrough.countryFromIsin')}</span>` : ''}</td>
      <td>${escapeHtml(c.sector ? sectorLabel(c.sector) : '')}</td>
      <td class="num tabular-nums">${fmtEUR(c.value)}</td>
      <td class="num tabular-nums">${fmtPct(c.share, false)}</td>
      <td class="text-xs">${c.sources.map(s => `<span class="lt-source-chip" title="${escapeHtml(s.direct
        ? t('lookthrough.direct') : `${fmtWeight(s.weight)} · ${fmtEUR(s.value)}`)}">${escapeHtml(s.name)}${s.direct
        ? ` <span class="text-muted">(${t('lookthrough.direct')})</span>` : ''}</span>`).join(' ')}</td>
    </tr>`).join('');
}

function companiesFooterHtml(result) {
  const count = filteredCompanies(result).length;
  if (count <= TOP_COMPANIES) return '';
  return `<button type="button" class="link-btn" id="lt-toggle-companies">${view.showAllCompanies
    ? t('lookthrough.showTop', { count: TOP_COMPANIES })
    : t('lookthrough.showAll', { count: fmtNumber(count, 0) })}</button>`;
}

function companiesCardHtml(result) {
  return `
    <section data-tile="lookthrough-companies" class="card table-card">
      <div class="table-header">
        <div>
          <h2 class="title-md">${t('lookthrough.companiesTitle')}</h2>
          <p class="text-xs text-muted">${t('lookthrough.companiesSub')}</p>
        </div>
        <div class="flex-wrap gap-3">
          <label class="check-row text-muted">
            <input type="checkbox" id="lt-only-shared" ${view.onlyShared ? 'checked' : ''} />
            <span>${t('lookthrough.onlyShared')}</span>
          </label>
          <input type="search" id="lt-company-filter" class="input-sm" value="${escapeHtml(view.companyFilter)}"
            placeholder="${escapeHtml(t('lookthrough.search'))}" aria-label="${escapeHtml(t('lookthrough.search'))}" />
        </div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>#</th>
              <th>${t('lookthrough.colCompany')}</th>
              <th>${t('lookthrough.colCountry')}</th>
              <th>${t('lookthrough.colSector')}</th>
              <th class="num">${t('lookthrough.colExposure')}</th>
              <th class="num">${t('lookthrough.colShare')}</th>
              <th>${t('lookthrough.colVia')}</th>
            </tr>
          </thead>
          <tbody id="lt-company-rows">${companyRowsHtml(result)}</tbody>
        </table>
      </div>
      <div class="lt-table-footer" id="lt-company-footer">${companiesFooterHtml(result)}</div>
    </section>`;
}

const HOLDER_COLORS = ['30%', '55%', '78%', '100%'].map(p => `color-mix(in srgb, var(--primary) ${p}, var(--surface))`);

function holdersLabel(n) {
  if (n === 1) return t('lookthrough.holdersOne');
  return n === lt.HOLDER_BUCKETS[lt.HOLDER_BUCKETS.length - 1]
    ? t('lookthrough.holdersMore', { count: n })
    : t('lookthrough.holdersMany', { count: n });
}

/** Overlap across all funds with a holdings list (#61). */
function overlapSummaryCardHtml(result) {
  const summary = result.overlap.summary;
  if (!summary || summary.funds.length < 2) return '';
  const buckets = summary.byHolders;
  return `
    <section data-tile="lookthrough-overlap-summary" class="card chart-card">
      <div>
        <h2 class="title-md">${t('lookthrough.summaryTitle')}</h2>
        <p class="text-xs text-muted">${t('lookthrough.summarySub')}</p>
      </div>
      <div class="lt-summary-head">
        <div>
          <div class="kpi-value tabular-nums">${fmtPct(summary.multiShare, false)}</div>
          <div class="text-xs text-muted">${t('lookthrough.summaryMulti', { value: fmtEUR(summary.multiValue, 0), total: fmtEUR(summary.listedValue, 0) })}</div>
        </div>
        <div>
          <div class="kpi-value tabular-nums">${fmtNumber(summary.multiCompanies, 0)}</div>
          <div class="text-xs text-muted">${t('lookthrough.summaryCompanies', { total: fmtNumber(summary.companies, 0) })}</div>
        </div>
      </div>
      <div class="lt-stack" role="img" aria-label="${escapeHtml(buckets.map(b => `${holdersLabel(b.holders)}: ${fmtPct(b.share, false)}`).join(', '))}">
        ${buckets.filter(b => b.share > 0).map(b => `<span class="lt-stack-seg" style="flex-grow:${b.share};background:${HOLDER_COLORS[b.holders - 1]}"
          title="${escapeHtml(`${holdersLabel(b.holders)}: ${fmtPct(b.share, false)} · ${fmtEUR(b.value, 0)}`)}"></span>`).join('')}
      </div>
      <div class="lt-stack-legend">
        ${buckets.map(b => `
          <div class="lt-stack-legend-item">
            <span class="dot" style="background:${HOLDER_COLORS[b.holders - 1]}"></span>
            <span>${holdersLabel(b.holders)}</span>
            <span class="font-semibold tabular-nums">${fmtPct(b.share, false)}</span>
            <span class="text-muted">${t('lookthrough.holdersCompanies', { count: fmtNumber(b.companies, 0) })}</span>
          </div>`).join('')}
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>${t('lookthrough.colFund')}</th>
              <th class="lt-split-col">
                <span class="lt-split-legend"><span class="dot" style="background:var(--primary)"></span>${t('lookthrough.legendShared')}</span>
                <span class="lt-split-legend"><span class="dot lt-unique-dot"></span>${t('lookthrough.legendUnique')}</span>
              </th>
              <th class="num">${t('lookthrough.colShared')}</th>
              <th class="num">${t('lookthrough.colSharedCompanies')}</th>
              <th>${t('lookthrough.colPartner')}</th>
            </tr>
          </thead>
          <tbody>
            ${summary.funds.map(f => `
              <tr>
                <td class="font-semibold">${escapeHtml(f.name)}</td>
                <td class="lt-split-col">
                  <span class="lt-split" title="${escapeHtml(`${t('lookthrough.legendShared')}: ${fmtWeight(f.shared)} · ${t('lookthrough.legendUnique')}: ${fmtWeight(f.unique)}`)}">
                    <span class="lt-split-shared" style="flex-grow:${f.shared}"></span><span class="lt-split-unique" style="flex-grow:${f.unique}"></span>
                  </span>
                </td>
                <td class="num tabular-nums">${fmtPct(f.sharedShare, false)}</td>
                <td class="num tabular-nums">${fmtNumber(f.sharedCompanies, 0)} / ${fmtNumber(f.count, 0)}</td>
                <td>${f.partner ? `${escapeHtml(f.partner.name)} <span class="text-muted tabular-nums">(${fmtWeight(f.partner.overlap)})</span>` : '—'}</td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>
      <p class="text-xs text-muted">${t('lookthrough.summaryNote')}</p>
    </section>`;
}

function overlapCardHtml(result) {
  const { funds, matrix } = result.overlap;
  const body = funds.length < 2
    ? `<p class="text-xs text-muted">${t('lookthrough.overlapNeedTwo')}</p>`
    : `
      <div class="table-wrap">
        <table class="data-table lt-matrix">
          <thead>
            <tr><th></th>${funds.map(f => `<th class="num" title="${escapeHtml(f.name)}">${escapeHtml(shortName(f.name))}</th>`).join('')}</tr>
          </thead>
          <tbody>
            ${funds.map((row, i) => `
              <tr>
                <th title="${escapeHtml(row.name)}">${escapeHtml(shortName(row.name))}</th>
                ${funds.map((col, j) => {
                  const cell = matrix[i][j];
                  if (i === j) return '<td class="num text-muted">—</td>';
                  const selected = view.pair && view.pair[0] === row.id && view.pair[1] === col.id;
                  const alpha = Math.round(Math.min(100, cell.overlap) * 0.7);
                  return `<td class="num lt-matrix-cell${selected ? ' is-selected' : ''}" tabindex="0" role="button"
                    data-a="${row.id}" data-b="${col.id}"
                    style="background:color-mix(in srgb, var(--primary) ${alpha}%, transparent)"
                    title="${escapeHtml(t('lookthrough.overlapCell', { shared: cell.shared }))}">
                    <span class="font-semibold tabular-nums">${fmtWeight(cell.overlap)}</span>
                    <span class="text-xs text-muted tabular-nums">${cell.shared}</span>
                  </td>`;
                }).join('')}
              </tr>`).join('')}
          </tbody>
        </table>
      </div>
      <p class="text-xs text-muted">${t('lookthrough.overlapRead')}</p>
      <div id="lt-pair-details">${pairDetailsHtml(result)}</div>`;
  return `
    <section data-tile="lookthrough-overlap" class="card chart-card">
      <div>
        <h2 class="title-md">${t('lookthrough.overlapTitle')}</h2>
        <p class="text-xs text-muted">${t('lookthrough.overlapSub')}</p>
      </div>
      ${body}
    </section>`;
}

const shortName = (name) => (name.length > 22 ? `${name.slice(0, 21)}…` : name);

function pairDetailsHtml(result) {
  if (!view.pair) return '';
  const [idA, idB] = view.pair;
  const fundA = result.funds.find(f => f.id === idA);
  const fundB = result.funds.find(f => f.id === idB);
  if (!fundA?.snapshot?.positions.length || !fundB?.snapshot?.positions.length) return '';
  const shared = lt.sharedCompanies(fundA.snapshot, fundB.snapshot);
  return `
    <div class="panel-box stack-sm">
      <h3 class="title-sm">${t('lookthrough.sharedTitle', { a: escapeHtml(fundA.name), b: escapeHtml(fundB.name), count: shared.length })}</h3>
      ${shared.length ? `
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>${t('lookthrough.colCompany')}</th>
                <th class="num">${escapeHtml(shortName(fundA.name))}</th>
                <th class="num">${escapeHtml(shortName(fundB.name))}</th>
              </tr>
            </thead>
            <tbody>
              ${shared.slice(0, 20).map(c => `
                <tr>
                  <td><span class="font-semibold">${escapeHtml(c.name)}</span> <span class="text-xs font-mono text-muted">${escapeHtml(c.isin)}</span></td>
                  <td class="num tabular-nums">${fmtWeight(c.weightA)}</td>
                  <td class="num tabular-nums">${fmtWeight(c.weightB)}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
        ${shared.length > 20 ? `<p class="text-xs text-muted">${t('lookthrough.sharedMore', { count: shared.length - 20 })}</p>` : ''}
      ` : `<p class="text-xs text-muted">${t('lookthrough.sharedNone')}</p>`}
    </div>`;
}

function bindView(container, result) {
  container.querySelectorAll('.lt-import-btn').forEach(btn => {
    btn.addEventListener('click', () => openImport(Number(btn.dataset.id)));
  });
  container.querySelectorAll('.lt-remove-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const fund = result.funds.find(f => f.id === Number(btn.dataset.id));
      if (!window.confirm(t('lookthrough.removeConfirm', { name: fund?.name ?? '' }))) return;
      try {
        await ctx.mutate(doc => store.deleteEtfData(doc, Number(btn.dataset.id)));
        await ctx.refresh();
      } catch (err) {
        window.alert(ctx.errorMessage(err));
      }
    });
  });

  container.querySelectorAll('.lt-bar-row').forEach(row => {
    row.addEventListener('mousemove', (e) => showTooltip(e, `
      <div class="font-semibold" style="margin-bottom:4px">${escapeHtml(row.dataset.label)}</div>
      <div class="flex-between gap-3"><span class="text-muted">${t('lookthrough.colShare')}</span><span class="font-semibold tabular-nums">${fmtPct(Number(row.dataset.share), false)}</span></div>
      <div class="flex-between gap-3"><span class="text-muted">${t('lookthrough.colExposure')}</span><span class="font-semibold tabular-nums">${fmtEUR(Number(row.dataset.value))}</span></div>`));
    row.addEventListener('mouseleave', hideTooltip);
  });

  const refreshCompanies = () => {
    container.querySelector('#lt-company-rows').innerHTML = companyRowsHtml(result);
    container.querySelector('#lt-company-footer').innerHTML = companiesFooterHtml(result);
    bindCompanyToggle(container, result);
  };
  container.querySelector('#lt-company-filter')?.addEventListener('input', (e) => {
    view.companyFilter = e.target.value;
    refreshCompanies();
  });
  container.querySelector('#lt-only-shared')?.addEventListener('change', (e) => {
    view.onlyShared = e.target.checked;
    refreshCompanies();
  });
  bindCompanyToggle(container, result);

  container.querySelectorAll('.lt-matrix-cell').forEach(cell => {
    const select = () => {
      view.pair = [Number(cell.dataset.a), Number(cell.dataset.b)];
      container.querySelectorAll('.lt-matrix-cell').forEach(c => c.classList.toggle('is-selected', c === cell));
      container.querySelector('#lt-pair-details').innerHTML = pairDetailsHtml(result);
    };
    cell.addEventListener('click', select);
    cell.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        select();
      }
    });
  });
}

function bindCompanyToggle(container, result) {
  container.querySelector('#lt-toggle-companies')?.addEventListener('click', () => {
    view.showAllCompanies = !view.showAllCompanies;
    container.querySelector('#lt-company-rows').innerHTML = companyRowsHtml(result);
    container.querySelector('#lt-company-footer').innerHTML = companiesFooterHtml(result);
    bindCompanyToggle(container, result);
  });
}

// ---------------------------------------------------------------------------
// Import dialog
// ---------------------------------------------------------------------------

function openImport(holdingId) {
  const holding = ctx.getPortfolio().holdings.find(h => h.id === holdingId);
  if (!holding) return;
  importState = { holdingId, holdingName: holding.name, rows: null, source: '', mapping: null, asOf: today(), extract: null, error: '' };
  document.getElementById('lookthrough-subtitle').textContent = holding.name;
  document.getElementById('lookthrough-error').textContent = '';
  renderImport();
  ctx.openModal('lookthrough-modal');
}

function setRows(rows, source) {
  const mapping = lt.suggestMapping(rows);
  importState.rows = rows;
  importState.source = source;
  importState.mapping = mapping;
  importState.asOf = lt.detectAsOfDate(rows, mapping.headerRow) || today();
  importState.swap = lt.detectSwapEtf(rows, mapping.headerRow, source);
  computeExtract();
  renderImport();
}

function computeExtract() {
  try {
    importState.extract = lt.extractLookThrough(importState.rows, importState.mapping);
    importState.error = '';
  } catch (err) {
    importState.extract = null;
    importState.error = ctx.errorMessage(err);
  }
}

async function readFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (looksLikeXlsx(bytes) || looksLikeLegacyXls(bytes)) return readXlsxRows(bytes);
  return lt.readTextTable(decodeCsvBytes(bytes));
}

function renderImport() {
  const body = document.getElementById('lookthrough-body');
  const button = document.getElementById('lookthrough-import-btn');
  button.disabled = !importState?.extract;
  if (!importState.rows) {
    body.innerHTML = `
      <p class="text-xs">${t('lookthrough.importIntro')}</p>
      <p class="text-xs text-muted">${t('lookthrough.importSynthetic')}</p>
      <div class="flex-wrap gap-2">
        <label class="btn btn-secondary cursor-pointer">
          <span>${t('lookthrough.chooseFile')}</span>
          <input type="file" id="lt-file" accept=".csv,.txt,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" class="hidden" />
        </label>
      </div>
      <label class="field">
        <span>${t('lookthrough.pasteLabel')}</span>
        <textarea id="lt-paste" rows="6" class="lt-paste" placeholder="${escapeHtml(t('lookthrough.pastePlaceholder'))}"></textarea>
      </label>
      <div><button type="button" class="btn btn-secondary" id="lt-read-paste">${t('lookthrough.readPasted')}</button></div>
      <small class="text-muted">${t('lookthrough.privacy')}</small>
      ${importState.error ? `<div class="alert-error">${escapeHtml(importState.error)}</div>` : ''}`;
    body.querySelector('#lt-file').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        setRows(await readFile(file), file.name);
      } catch (err) {
        importState.error = ctx.errorMessage(err);
        renderImport();
      }
    });
    body.querySelector('#lt-read-paste').addEventListener('click', () => {
      const text = body.querySelector('#lt-paste').value;
      if (!text.trim()) return;
      setRows(lt.readTextTable(text), t('lookthrough.pasted'));
    });
    return;
  }

  const { rows, mapping, extract } = importState;
  const header = mapping.headerRow >= 0 ? rows[mapping.headerRow] || [] : [];
  const width = Math.max(1, ...rows.slice(Math.max(0, mapping.headerRow), mapping.headerRow + 40).map(r => r.length));
  const columnOptions = (selected) => [
    `<option value="" ${selected == null ? 'selected' : ''}>${t('lookthrough.noColumn')}</option>`,
    ...Array.from({ length: width }, (_, i) => {
      const title = header[i] != null && String(header[i]).trim() ? `: ${String(header[i]).trim().slice(0, 40)}` : '';
      return `<option value="${i}" ${selected === i ? 'selected' : ''}>${escapeHtml(`${t('lookthrough.column', { letter: columnLetter(i) })}${title}`)}</option>`;
    })
  ].join('');

  body.innerHTML = `
    <div class="toolbar-box">
      <span class="text-xs">${escapeHtml(t('lookthrough.sourceInfo', { source: importState.source, rows: fmtNumber(rows.length, 0) }))}</span>
      <button type="button" class="link-btn" id="lt-restart">${t('lookthrough.another')}</button>
    </div>
    <div class="lt-mapping">
      <label class="field">
        <span>${t('lookthrough.headerRow')}</span>
        <input type="number" id="lt-header-row" min="0" max="${rows.length}" value="${mapping.headerRow + 1}" class="input-sm" />
        <small class="text-muted">${t('lookthrough.headerRowHint')}</small>
      </label>
      <label class="field">
        <span>${t('lookthrough.asOf')}</span>
        <input type="date" id="lt-as-of" value="${escapeHtml(importState.asOf || '')}" class="input-sm" />
      </label>
    </div>
    <div class="lt-mapping">
      ${ROLE_ORDER.map(role => `
        <label class="field">
          <span>${t(`lookthrough.role.${role}`)}</span>
          <select class="input-sm lt-role" data-role="${role}">${columnOptions(mapping.columns[role])}</select>
        </label>`).join('')}
    </div>
    <small class="text-muted">${t('lookthrough.mappingHint')}</small>
    ${importState.swap && extract?.kind === 'positions' ? `<div class="alert-error">${escapeHtml(t('lookthrough.swapWarning'))}</div>` : ''}
    ${extract ? summaryHtml(extract) : `<div class="alert-error">${escapeHtml(importState.error)}</div>`}
    ${extract ? previewHtml(extract) : ''}
    <small class="text-muted">${t('lookthrough.privacy')}</small>`;

  body.querySelector('#lt-restart').addEventListener('click', () => {
    importState = { ...importState, rows: null, mapping: null, extract: null, error: '' };
    renderImport();
  });
  body.querySelector('#lt-header-row').addEventListener('change', (e) => {
    const index = Math.min(rows.length, Math.max(0, Math.floor(Number(e.target.value) || 0))) - 1;
    importState.mapping = { headerRow: index, columns: index >= 0 ? lt.guessColumns(rows[index]) : mapping.columns };
    computeExtract();
    renderImport();
  });
  body.querySelector('#lt-as-of').addEventListener('change', (e) => {
    importState.asOf = e.target.value || null;
  });
  body.querySelectorAll('.lt-role').forEach(select => {
    select.addEventListener('change', () => {
      const columns = { ...importState.mapping.columns, [select.dataset.role]: select.value === '' ? null : Number(select.value) };
      importState.mapping = { ...importState.mapping, columns };
      computeExtract();
      renderImport();
    });
  });
}

function summaryHtml(extract) {
  const lines = [];
  if (extract.kind === 'positions') {
    lines.push(t('lookthrough.summaryPositions', { count: fmtNumber(extract.positions.length, 0), total: fmtWeight(extract.totalWeight) }));
    lines.push(t('lookthrough.replaceAll'));
  } else {
    const parts = [];
    if (extract.countries) parts.push(t('lookthrough.summaryCountries', { count: extract.countries.length }));
    if (extract.sectors) parts.push(t('lookthrough.summarySectors', { count: extract.sectors.length }));
    lines.push(t('lookthrough.summaryBreakdown', { parts: parts.join(', '), total: fmtWeight(extract.totalWeight) }));
  }
  if (extract.cashWeight) lines.push(t('lookthrough.summaryCash', { weight: fmtWeight(extract.cashWeight) }));
  if (extract.skipped) lines.push(t('lookthrough.summarySkipped', { count: extract.skipped }));
  const total = extract.totalWeight + extract.cashWeight;
  const warn = total > 0 && (total < 90 || total > 110);
  return `
    <div class="panel-box stack-xs">
      ${lines.map(l => `<div class="text-xs">${escapeHtml(l)}</div>`).join('')}
      ${warn ? `<div class="text-xs text-error">${escapeHtml(t('lookthrough.summaryWeightWarning', { total: fmtWeight(total) }))}</div>` : ''}
    </div>`;
}

function previewHtml(extract) {
  if (extract.kind === 'positions') {
    return `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>${t('lookthrough.role.name')}</th>
              <th>${t('lookthrough.role.isin')}</th>
              <th class="num">${t('lookthrough.role.weight')}</th>
              <th>${t('lookthrough.role.country')}</th>
              <th>${t('lookthrough.role.sector')}</th>
            </tr>
          </thead>
          <tbody>
            ${extract.positions.slice(0, PREVIEW_ROWS).map(p => `
              <tr>
                <td>${escapeHtml(p.name)}</td>
                <td class="font-mono text-xs">${escapeHtml(p.isin)}</td>
                <td class="num tabular-nums">${fmtWeight(p.weight)}</td>
                <td>${escapeHtml(p.country ? countryLabel(p.country) : '')}</td>
                <td>${escapeHtml(p.sector ? sectorLabel(p.sector) : '')}</td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>`;
  }
  const list = [
    ...(extract.countries || []).map(([key, w]) => [countryLabel(key || lt.BUCKET_UNKNOWN), w]),
    ...(extract.sectors || []).map(([key, w]) => [sectorLabel(key || lt.BUCKET_UNKNOWN), w])
  ];
  return `
    <div class="table-wrap">
      <table class="data-table">
        <tbody>
          ${list.slice(0, 30).map(([label, w]) => `<tr><td>${escapeHtml(label)}</td><td class="num tabular-nums">${fmtWeight(w)}</td></tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

async function saveImport() {
  if (!importState?.extract) return;
  const errorEl = document.getElementById('lookthrough-error');
  errorEl.textContent = '';
  const snapshot = lt.snapshotFromExtract(importState.extract, { asOf: importState.asOf, source: importState.source });
  try {
    await ctx.mutate(doc => store.setEtfData(doc, importState.holdingId, snapshot));
    importState = null;
    ctx.closeModal('lookthrough-modal');
    await ctx.refresh();
  } catch (err) {
    errorEl.textContent = ctx.errorMessage(err);
  }
}
