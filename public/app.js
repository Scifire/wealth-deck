import {
  fmtEUR,
  fmtPct,
  computeAccountStats,
  computeHoldingSeries,
  computeLatestHoldingsSnapshot,
  computeMonthlyAggregate,
  getLastValueOfYear
} from '/shared/calculations.js';
import {
  CHART_COLORS,
  renderLineAreaChart,
  renderBarComparisonChart,
  renderDonutChart,
  renderSparkline,
  setChartUser,
  forgetChartUser
} from '/charts.js';
import { LANGUAGES, t, getLanguage, setLanguage, initLanguage } from '/i18n.js';
import * as store from '/shared/portfolio-store.js';
import { CSV_FORMATS, decodeCsvBytes, parseBrokerCsv } from '/shared/broker-csv.js';
import { initLookThrough, renderLookThroughView } from '/lookthrough.js';
import { initIncomeViews, renderDistributionsView, renderPerformanceView, renderTaxView } from '/income-views.js';
import { TAX_TYPES, defaultTaxType } from '/shared/tax.js';
import { applyTileLayout, initTileGrid, resetTileGrid } from '/tile-grid.js';
import { UNASSIGNED, assetClassColorAt, computeAssetClassBreakdown } from '/shared/asset-classes.js';
import { createSortStore, nextSort, sortRows } from '/shared/table-sort.js';

let currentUser = null;
let authStatus = { hasUsers: true, allowRegistration: true, authMethods: { local: true, oidc: null } };
let authMode = 'login';
let portfolio = null;
// The portfolio document as last saved and its revision on the server (#48). The
// server stores it encrypted; it is kept in memory here and dropped on logout.
let saved = null;
let activeTab = 'overview';
let selectedMonthYear = new Date().getFullYear();
let showExitedHoldings = false;

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const translated = data.code ? t(`errors.${data.code}`) : null;
    const known = translated && translated !== `errors.${data.code}`;
    const error = new Error(known ? translated : (data.error || `HTTP ${res.status}`));
    error.code = data.code;
    error.status = res.status;
    throw error;
  }
  return data;
}

/** Message for an error with a code from the API, the store or the encryption. */
function errorMessage(err) {
  if (err?.code) {
    const key = `errors.${err.code}`;
    const translated = t(key);
    if (translated !== key) return translated;
  }
  return err?.message || String(err);
}

/** Run an action started from a plain button and report a failure to the user. */
async function runAndReport(action) {
  try {
    await action();
  } catch (err) {
    window.alert(errorMessage(err));
  }
}

const escapeHtml = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const valClass = (v) => (v == null || !Number.isFinite(v) || v === 0) ? 'text-muted' : (v > 0 ? 'text-pos' : 'text-neg');
const pillClass = (v) => (v == null || !Number.isFinite(v)) ? 'pill-neutral' : (v >= 0 ? 'pill-pos' : 'pill-neg');

const signed = (v, formatter = fmtEUR) => (v != null ? (v >= 0 ? '+' : '') + formatter(v) : '—');

// =========================================================================
// THEME
// =========================================================================
function updateThemeToggle(theme) {
  const btn = document.getElementById('theme-toggle-btn');
  btn.textContent = theme === 'dark' ? '☀' : '☾';
}
function initTheme() {
  const saved = localStorage.getItem('wealth_deck_theme') || 'dark';
  document.documentElement.setAttribute('data-theme', saved);
  updateThemeToggle(saved);
}
document.getElementById('theme-toggle-btn').addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme');
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('wealth_deck_theme', next);
  updateThemeToggle(next);
});

// =========================================================================
// LANGUAGE
// =========================================================================
function initLanguageSelects() {
  document.querySelectorAll('select.language-select').forEach(sel => {
    sel.innerHTML = Object.entries(LANGUAGES)
      .map(([code, lang]) => `<option value="${code}">${escapeHtml(lang.label)}</option>`)
      .join('');
    sel.value = getLanguage();
    sel.addEventListener('change', () => {
      setLanguage(sel.value);
      rerenderForLanguage();
    });
  });
}

function rerenderForLanguage() {
  if (!currentUser) {
    renderAuthSubtitle();
    renderOidcButton();
    setAuthMode(authMode);
    return;
  }
  renderHeaderSubtitle();
  renderActiveTab();
}

// =========================================================================
// AUTH FLOW
// =========================================================================
function setAuthMode(mode) {
  authMode = mode;
  document.querySelectorAll('[data-auth-mode]').forEach(b => {
    b.classList.toggle('active', b.dataset.authMode === mode);
  });
  document.querySelectorAll('.register-only').forEach(el => {
    el.classList.toggle('hidden', mode !== 'register');
  });
  document.getElementById('auth-user-label').textContent = mode === 'register'
    ? t('auth.usernameRules')
    : t('auth.usernameOrEmail');
  document.getElementById('auth-submit-btn').textContent = mode === 'register'
    ? t('auth.createAccount')
    : t('auth.login');
  document.getElementById('auth-error').classList.add('hidden');
}

function renderAuthSubtitle() {
  document.getElementById('auth-subtitle').textContent = t('auth.subtitle');
}

const authMethods = () => authStatus.authMethods || { local: true, oidc: null };

function renderOidcButton() {
  const oidc = authMethods().oidc;
  if (oidc) {
    document.getElementById('auth-oidc-btn').textContent = t('auth.signInWith', { name: oidc.name });
  }
}

function renderAuthMethods() {
  const { local, oidc } = authMethods();
  document.getElementById('auth-oidc').classList.toggle('hidden', !oidc);
  document.getElementById('auth-oidc-divider').classList.toggle('hidden', !local);
  document.getElementById('auth-tabs').classList.toggle('hidden', !local);
  document.getElementById('auth-form').classList.toggle('hidden', !local);
  renderOidcButton();
}

// Accounts with a password link their OIDC login from here, not by email (#34).
function renderOidcLink() {
  const oidc = authMethods().oidc;
  const show = Boolean(oidc) && !currentUser.oidc_linked;
  document.getElementById('oidc-link-box').classList.toggle('hidden', !show);
  if (!show) return;
  document.getElementById('oidc-link-sub').textContent = t('tools.linkOidcSub', { name: oidc.name });
  document.getElementById('oidc-link-btn').textContent = t('tools.linkOidc', { name: oidc.name });
}

/** Removes a query parameter from the address bar and returns its value. */
function takeQueryParam(name) {
  const params = new URLSearchParams(window.location.search);
  const value = params.get(name);
  if (value == null) return null;
  params.delete(name);
  const query = params.toString();
  window.history.replaceState(null, '', window.location.pathname + (query ? `?${query}` : '') + window.location.hash);
  return value;
}

// The OIDC callback redirects to /?login_error=<CODE> when a login (or linking a
// login while signed in, #34) fails. Returns the translated message, or null.
function takeLoginErrorFromUrl() {
  const code = takeQueryParam('login_error');
  if (!code) return null;
  const key = `errors.${code}`;
  const translated = t(key);
  return translated !== key ? translated : t('errors.OIDC_FAILED');
}

function showLoginErrorFromUrl() {
  const message = takeLoginErrorFromUrl();
  if (!message) return;
  const errEl = document.getElementById('auth-error');
  errEl.textContent = message;
  errEl.classList.remove('hidden');
}

// After linking a login (#34) the callback redirects to /?oidc_linked=1.
function showOidcLinkResultFromUrl() {
  const linked = takeQueryParam('oidc_linked') === '1';
  const error = takeLoginErrorFromUrl();
  if (linked) window.alert(t('tools.oidcLinked', { name: authMethods().oidc?.name || 'OIDC' }));
  else if (error) window.alert(error);
}

document.querySelectorAll('[data-auth-mode]').forEach(btn => {
  btn.addEventListener('click', () => setAuthMode(btn.dataset.authMode));
});

document.getElementById('auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('auth-error');
  errEl.classList.add('hidden');
  const username = document.getElementById('auth-username').value.trim();
  const password = document.getElementById('auth-password').value;

  try {
    if (authMode === 'register') {
      const displayName = document.getElementById('auth-displayname').value.trim();
      const email = document.getElementById('auth-email').value.trim();
      const res = await api('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({ username, displayName, email: email || undefined, password })
      });
      currentUser = res.user;
    } else {
      const res = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ identifier: username, password })
      });
      // Two-factor login (#76): the session starts after the code.
      if (res.mfaRequired) {
        showMfaStep(true);
        return;
      }
      currentUser = res.user;
    }
    await enterApp();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

/** Shows the second login step (#76) in place of the password form, or goes back. */
function showMfaStep(show) {
  document.getElementById('auth-mfa-form').classList.toggle('hidden', !show);
  document.getElementById('auth-mfa-form').reset();
  if (show) {
    document.getElementById('auth-form').classList.add('hidden');
    document.getElementById('auth-tabs').classList.add('hidden');
    document.getElementById('auth-oidc').classList.add('hidden');
    document.getElementById('auth-mfa-code').focus();
  } else {
    document.getElementById('auth-password').value = '';
    renderAuthMethods();
  }
}

document.getElementById('auth-mfa-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('auth-error');
  errEl.classList.add('hidden');
  try {
    const res = await api('/api/auth/login/mfa', {
      method: 'POST',
      body: JSON.stringify({ code: document.getElementById('auth-mfa-code').value.trim() })
    });
    currentUser = res.user;
    showMfaStep(false);
    await enterApp();
  } catch (err) {
    if (err.code === 'MFA_LOGIN_EXPIRED') showMfaStep(false);
    else document.getElementById('auth-mfa-code').select();
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

document.getElementById('auth-mfa-cancel').addEventListener('click', () => {
  document.getElementById('auth-error').classList.add('hidden');
  showMfaStep(false);
});

async function logout() {
  await api('/api/auth/logout', { method: 'POST' });
  currentUser = null;
  portfolio = null;
  forgetPortfolio();
  await bootstrap();
}
document.getElementById('logout-btn').addEventListener('click', logout);

async function bootstrap() {
  authStatus = await api('/api/auth/status');
  currentUser = authStatus.user;
  if (currentUser) showOidcLinkResultFromUrl();

  if (!currentUser) {
    document.getElementById('main-view').classList.add('hidden');
    document.getElementById('auth-view').classList.remove('hidden');
    const regTab = document.getElementById('auth-tab-register');
    regTab.classList.toggle('hidden', !authStatus.allowRegistration);
    renderAuthSubtitle();
    document.getElementById('auth-mfa-form').classList.add('hidden');
    renderAuthMethods();
    setAuthMode('login');
    showLoginErrorFromUrl();
    return;
  }
  await enterApp();
}

async function enterApp() {
  document.getElementById('auth-view').classList.add('hidden');
  if (!saved) await loadPortfolio();
  document.getElementById('main-view').classList.remove('hidden');
  document.getElementById('user-badge').textContent = `${currentUser.display_name} (${currentUser.role})`;
  setChartUser(currentUser.id);
  document.getElementById('nav-admin-btn').classList.toggle('hidden', currentUser.role !== 'admin');
  // Password change only makes sense for accounts that can log in with a password.
  document.getElementById('pw-form').classList.toggle(
    'hidden', !authMethods().local || currentUser.has_password === false
  );
  renderOidcLink();
  resetMfaBox();
  await refreshPortfolio();
}

function renderHeaderSubtitle() {
  const snap = computeLatestHoldingsSnapshot(portfolio);
  document.getElementById('header-subtitle').textContent = snap.latestMonth >= 0
    ? t('header.asOf', {
        month: t('months.long')[snap.latestMonth],
        year: snap.latestYear,
        count: portfolio.holdings.length
      })
    : t('header.emptyPortfolio');
}

async function refreshPortfolio() {
  portfolio = store.toView(saved.doc);
  const snap = computeLatestHoldingsSnapshot(portfolio);
  if (snap.monthlyYears.length) {
    selectedMonthYear = snap.latestYear;
  }
  renderHeaderSubtitle();
  renderActiveTab();
}

// =========================================================================
// PORTFOLIO STORAGE (#48): the server encrypts the document at rest with a
// per-user key; the browser loads and saves it as a whole.
// =========================================================================
function forgetPortfolio() {
  saved = null;
}

function codedError(code) {
  const error = new Error(t(`errors.${code}`));
  error.code = code;
  return error;
}

async function loadPortfolio() {
  const res = await api('/api/portfolio');
  const doc = res.doc ? store.loadDoc(res.doc) : store.emptyDoc();
  // A portfolio without an asset class list starts with the defaults (#74); they are
  // stored with the next change.
  store.ensureAssetClasses(doc, t('assetClasses.defaults'));
  saved = { doc, revision: res.revision };
  resetTileGrid();
}

// Saving: every change is applied to a copy of the document and stored with the
// revision it was based on. Saves run one after another.
let saveQueue = Promise.resolve();

function commit(buildNext) {
  const run = async () => {
    try {
      const next = buildNext(structuredClone(saved.doc));
      try {
        const res = await api('/api/portfolio', {
          method: 'PUT',
          body: JSON.stringify({ doc: next.doc, baseRevision: saved.revision })
        });
        saved = { doc: next.doc, revision: res.revision };
      } catch (err) {
        if (err.code === 'PORTFOLIO_CONFLICT') {
          // Changed in another tab or device: show the latest version instead
          await loadPortfolio();
          await refreshPortfolio();
        }
        throw err;
      }
      portfolio = store.toView(saved.doc);
      return next.result;
    } catch (err) {
      const error = new Error(errorMessage(err));
      error.code = err.code;
      throw error;
    }
  };
  const result = saveQueue.then(run, run);
  saveQueue = result.catch(() => {});
  return result;
}

/** Apply a portfolio-store operation and save. Returns the operation's result. */
const mutate = (operation) => commit(doc => ({ doc, result: operation(doc) }));
const replacePortfolio = (doc) => commit(() => ({ doc }));

// =========================================================================
// TABS & VIEWS
// =========================================================================
function switchTab(tab) {
  activeTab = tab;
  document.querySelectorAll('[data-tab]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
  scrollActiveTabIntoView();
  renderActiveTab();
}
document.querySelectorAll('[data-tab]').forEach(btn => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

// On phones the main tab bar scrolls sideways (styles.css). Keep the active
// tab visible and fade the edges where more tabs are hidden.
const mainTabBar = document.querySelector('.topbar .tab-group');

function updateTabScrollHints() {
  if (!mainTabBar) return;
  const maxScroll = mainTabBar.scrollWidth - mainTabBar.clientWidth;
  mainTabBar.classList.toggle('fade-start', mainTabBar.scrollLeft > 2);
  mainTabBar.classList.toggle('fade-end', maxScroll - mainTabBar.scrollLeft > 2);
}

function scrollActiveTabIntoView() {
  if (!mainTabBar || mainTabBar.scrollWidth <= mainTabBar.clientWidth) return updateTabScrollHints();
  const active = mainTabBar.querySelector('.tab-btn.active');
  if (!active) return;
  const margin = 32;
  const left = active.offsetLeft - mainTabBar.offsetLeft;
  const right = left + active.offsetWidth;
  let target = mainTabBar.scrollLeft;
  if (left - margin < target) target = left - margin;
  else if (right + margin > target + mainTabBar.clientWidth) target = right + margin - mainTabBar.clientWidth;
  mainTabBar.scrollTo({ left: Math.max(0, target), behavior: 'smooth' });
  updateTabScrollHints();
}

if (mainTabBar) {
  mainTabBar.addEventListener('scroll', updateTabScrollHints, { passive: true });
  window.addEventListener('resize', updateTabScrollHints);
  new ResizeObserver(updateTabScrollHints).observe(mainTabBar);
}

function renderActiveTab() {
  if (activeTab === 'admin') {
    applyTileLayout('admin');
    return renderAdminView();
  }
  if (!portfolio.accounts.length && !portfolio.holdings.length) {
    renderEmptyState();
    applyTileLayout(activeTab);
    return;
  }
  if (activeTab === 'overview') renderOverviewView();
  else if (activeTab === 'holdings') renderHoldingsView();
  else if (activeTab === 'lookthrough') renderLookThroughView();
  else if (activeTab === 'distributions') renderDistributionsView();
  else if (activeTab === 'tax') renderTaxView();
  else if (activeTab === 'performance') renderPerformanceView();
  else renderMonthlyView();
}

function renderEmptyState() {
  const el = document.getElementById('view-container');
  el.innerHTML = `
    <div class="card empty-state">
      <h2 class="title-lg">${t('empty.welcome', { name: escapeHtml(currentUser.display_name) })}</h2>
      <p class="text-muted text-xs" style="max-width:480px">${t('empty.intro')}</p>
      <div class="flex-wrap gap-2">
        <button type="button" id="empty-load-seed" class="btn btn-primary">${t('empty.loadSample')}</button>
        <button type="button" id="empty-add-holding" class="btn btn-secondary">${t('empty.addFirstHolding')}</button>
        <button type="button" id="empty-add-account" class="btn btn-secondary">${t('empty.addFirstAccount')}</button>
      </div>
    </div>
  `;
  document.getElementById('empty-load-seed').addEventListener('click', loadSamplePortfolio);
  document.getElementById('empty-add-holding').addEventListener('click', openCreateHoldingModal);
  document.getElementById('empty-add-account').addEventListener('click', openCreateAccountModal);
}

const ACCOUNTS_TABLE_ID = 'overview-accounts';
const HOLDINGS_TABLE_ID = 'holdings';
const tableSortStore = createSortStore((() => {
  try { return window.localStorage; } catch { return null; }
})());

/** Header cell with a sort button; clicking cycles asc -> desc -> original order (#82). */
function sortHeaderHtml(tableId, sort, key, label, cls = '') {
  const dir = sort?.key === key ? sort.dir : null;
  const ariaSort = dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : 'none';
  const arrow = dir === 'asc' ? '▲' : dir === 'desc' ? '▼' : '↕';
  return `<th class="${cls}" aria-sort="${ariaSort}"><button type="button" class="sort-btn${dir ? ' is-sorted' : ''}" data-sort-table="${tableId}" data-sort-key="${key}" title="${escapeHtml(t('common.sortBy', { column: label }))}">${label} <span class="sort-arrow" aria-hidden="true">${arrow}</span></button></th>`;
}

function bindSortButtons(container, tableId, sort, rerender) {
  container.querySelectorAll(`.sort-btn[data-sort-table="${tableId}"]`).forEach(btn => {
    btn.addEventListener('click', () => {
      tableSortStore.set(tableId, nextSort(sort, btn.dataset.sortKey));
      rerender();
    });
  });
}

const accountStatusLabel = (acc) => (acc.category === 'available' ? t('common.available') : t('common.locked'));

function renderOverviewView() {
  const container = document.getElementById('view-container');
  const { accounts, summary } = computeAccountStats(portfolio);
  const populated = summary.filter(s => s.hasData);
  const latest = populated[populated.length - 1] || {
    year: new Date().getFullYear(), total: 0, available: 0, unavailable: 0,
    growthTotal: null, growthAvailable: null, growthPct: null
  };
  const prev = populated[populated.length - 2];

  const holdingsSnap = computeLatestHoldingsSnapshot(portfolio);
  const linkedAccountIds = new Set((portfolio.brokers || []).map(b => b.accountId).filter(id => id != null));
  // Exemption orders are per calendar year; only the current one counts against the limit
  const taxExemptions = currentTaxExemptions();
  const totalExempt = taxExemptions.reduce((s, f) => s + Number(f.amount || 0), 0);
  const exemptMax = TAX_EXEMPTION_LIMIT;

  const allSlices = accounts
    .map((a, idx) => ({ key: a.id, label: a.name, value: Number(a.effectiveValues?.[latest.year] || 0), color: CHART_COLORS[idx % CHART_COLORS.length] }));
  const slices = allSlices.filter(x => x.value > 0).sort((a, b) => b.value - a.value);
  // A donut cannot show negative balances (e.g. loans): it shows the assets, and
  // the negative balances are listed below it.
  const negativeSlices = allSlices.filter(x => x.value < 0);
  const negativeTotal = negativeSlices.reduce((s, x) => s + x.value, 0);
  const assetsTotal = slices.reduce((s, x) => s + x.value, 0);

  // A year that is still running is labelled with its latest month, e.g. "Nov 2026"
  const periodLabel = (s) => (s.month != null && s.month < 11
    ? `${t('months.short')[s.month]} ${s.year}`
    : String(s.year));
  const latestLabel = periodLabel(latest);

  // Net worth by asset class (#74)
  const classBreakdown = computeAssetClassBreakdown(portfolio, { accounts, summary });
  const classColor = (cls) => assetClassColor(cls);
  const classLabel = (cls) => escapeHtml(assetClassName(cls));
  const latestClasses = classBreakdown[classBreakdown.length - 1];
  const prevClasses = classBreakdown[classBreakdown.length - 2];
  const usedClasses = [...portfolio.assetClasses.map(c => c.id), UNASSIGNED]
    .filter(cls => classBreakdown.some(b => Math.abs(b.values[cls] || 0) >= 0.005));
  const classSlices = usedClasses
    .map(cls => ({ key: `class-${cls}`, label: assetClassName(cls), value: latestClasses?.values[cls] || 0, color: classColor(cls) }))
    .filter(x => x.value > 0)
    .sort((a, b) => b.value - a.value);

  // Year columns run from the newest (left) to the oldest year (#82); the
  // growth values still compare each year with the previous one.
  const classColumns = [...classBreakdown].reverse();
  const yearColumns = [...summary].reverse();

  // Accounts table: click on Name / Status / Asset class to sort (#82)
  const sortGetters = {
    name: acc => acc.name,
    status: acc => accountStatusLabel(acc),
    assetClass: acc => assetClassName(acc.assetClassId ?? UNASSIGNED)
  };
  const accountsSort = tableSortStore.get(ACCOUNTS_TABLE_ID, Object.keys(sortGetters));
  const sortedAccounts = sortRows(accounts, accountsSort, sortGetters, { locale: numberLocale(), tieBreakers: ['name'] });
  const sortHeader = (key, label, cls = '') => sortHeaderHtml(ACCOUNTS_TABLE_ID, accountsSort, key, label, cls);

  const availableShare = latest.total > 0 ? latest.available / latest.total : 0;
  const unavailableShare = latest.total > 0 ? latest.unavailable / latest.total : 0;
  const monthsShort = t('months.short');

  container.innerHTML = `
    <section class="grid-4">
      <div data-tile="overview-net-worth" class="card kpi-card">
        <div class="flex-between">
          <span class="text-xs text-muted">${t('overview.netWorthYear', { year: latestLabel })}</span>
          <span class="pill ${pillClass(latest.growthPct)}">${fmtPct(latest.growthPct)} ${t('overview.yoy')}</span>
        </div>
        <div class="kpi-value tabular-nums">${fmtEUR(latest.total)}</div>
        <div class="text-xs text-muted tabular-nums">
          ${t('overview.growth')}: <span class="${valClass(latest.growthTotal)}">${signed(latest.growthTotal)}</span> ${prev ? t('overview.vsYear', { year: prev.year }) : ''}
        </div>
      </div>

      <div data-tile="overview-available" class="card kpi-card">
        <div class="flex-between">
          <span class="text-xs text-muted">${t('overview.availableLiquid')}</span>
          <span class="badge tabular-nums">${fmtPct(availableShare, false)}</span>
        </div>
        <div class="kpi-value tabular-nums">${fmtEUR(latest.available)}</div>
        <div class="text-xs text-muted tabular-nums">${t('overview.delta')}: <span class="${valClass(latest.growthAvailable)}">${signed(latest.growthAvailable)}</span></div>
      </div>

      <div data-tile="overview-unavailable" class="card kpi-card">
        <div class="flex-between">
          <span class="text-xs text-muted">${t('common.unavailable')}</span>
          <span class="badge tabular-nums">${fmtPct(unavailableShare, false)}</span>
        </div>
        <div class="kpi-value tabular-nums">${fmtEUR(latest.unavailable)}</div>
        <div class="text-xs text-muted tabular-nums">${t('overview.holdingsAt', { date: holdingsSnap.latestMonth >= 0 ? monthsShort[holdingsSnap.latestMonth] + ' ' + holdingsSnap.latestYear : '—' })}: <strong>${fmtEUR(holdingsSnap.totalVal)}</strong></div>
      </div>

      <div data-tile="overview-tax-exemption" class="card kpi-card">
        <div class="flex-between">
          <span class="text-xs text-muted">${t('overview.taxExemption')}</span>
          <span class="text-xs font-semibold tabular-nums">${fmtEUR(totalExempt, 0)} / ${fmtEUR(exemptMax, 0)}</span>
        </div>
        <div class="progress-track">
          ${taxExemptions.map((f, i) => `<div style="width:${Math.min(100, (f.amount / exemptMax) * 100)}%;background:${CHART_COLORS[i % CHART_COLORS.length]}" title="${escapeHtml(f.bank)}"></div>`).join('')}
        </div>
        <div class="flex-between text-xs text-muted">
          <span>${taxExemptions.map(f => `${escapeHtml(f.bank)}: ${fmtEUR(f.amount, 0)}`).join(' · ') || t('overview.notSet')}</span>
          <button type="button" id="edit-exemption-btn" class="link-btn">${t('common.edit')}</button>
        </div>
      </div>
    </section>

    <section class="grid-3">
      <div data-tile="overview-net-worth-chart" class="card chart-card">
        <div class="flex-between">
          <div>
            <h2 class="title-md">${t('overview.netWorthChart')}</h2>
            <p class="text-xs text-muted">${t('overview.netWorthChartSub')}</p>
          </div>
        </div>
        <div id="chart-net-worth-line"></div>
      </div>

      <div data-tile="overview-allocation" class="card chart-card">
        <div>
          <h2 class="title-md">${t('overview.allocationYear', { year: latestLabel })}</h2>
          <p class="text-xs text-muted">${t('overview.allocationSub')}</p>
        </div>
        <div id="chart-net-worth-donut"></div>
        ${negativeSlices.length ? `<p class="text-xs text-muted tabular-nums">${t('overview.negativeNotShown', { names: negativeSlices.map(x => escapeHtml(x.label)).join(', '), amount: fmtEUR(negativeTotal, 0) })}</p>` : ''}
      </div>
    </section>

    <section class="grid-3">
      <div data-tile="overview-asset-class-chart" class="card chart-card">
        <div>
          <h2 class="title-md">${t('assetClassOverview.chart')}</h2>
          <p class="text-xs text-muted">${t('assetClassOverview.sub')}</p>
        </div>
        <div id="chart-asset-class-line"></div>
      </div>

      <div data-tile="overview-asset-class-donut" class="card chart-card">
        <div>
          <h2 class="title-md">${t('assetClassOverview.title', { year: latestLabel })}</h2>
          <p class="text-xs text-muted">${t('assetClassOverview.donutSub')}</p>
        </div>
        <div id="chart-asset-class-donut"></div>
      </div>
    </section>

    <section data-tile="overview-asset-class-table" class="card table-card">
      <div class="table-header">
        <div>
          <h2 class="title-md">${t('assetClassOverview.table')}</h2>
          <p class="text-xs text-muted">${t('assetClassOverview.tableSub')}</p>
        </div>
        <div class="flex-wrap gap-3">
          <button type="button" id="manage-asset-classes-btn" class="btn btn-secondary">${t('assetClassManager.manage')}</button>
        </div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th class="sticky-col">${t('assetClassOverview.classColumn')}</th>
              <th class="num">${t('assetClassOverview.shareColumn')}</th>
              <th class="num">${prevClasses ? t('overview.vsYear', { year: prevClasses.year }) : t('overview.delta')}</th>
              ${classColumns.map(b => `<th class="num">${periodLabel(b)}</th>`).join('')}
            </tr>
          </thead>
          <tbody>
            ${usedClasses.map(cls => {
              const v = latestClasses?.values[cls] || 0;
              const delta = prevClasses ? v - (prevClasses.values[cls] || 0) : null;
              return `
              <tr>
                <td class="sticky-col font-semibold nowrap"><span class="dot" style="background:${classColor(cls)}"></span> ${classLabel(cls)}</td>
                <td class="num tabular-nums">${latest.total > 0 ? fmtPct(v / latest.total, false) : '—'}</td>
                <td class="num tabular-nums ${valClass(delta)}">${delta == null ? '—' : signed(delta)}</td>
                ${classColumns.map(b => `<td class="num tabular-nums">${Math.abs(b.values[cls] || 0) >= 0.005 ? fmtEUR(b.values[cls]) : '—'}</td>`).join('')}
              </tr>`;
            }).join('') || `<tr><td colspan="${classBreakdown.length + 3}" class="text-muted">${t('charts.noValues')}</td></tr>`}
          </tbody>
          <tfoot>
            <tr>
              <td class="sticky-col">${t('common.total')}</td><td></td><td></td>
              <td class="num tabular-nums">${latest.total > 0 ? fmtPct(1, false) : '—'}</td>
              <td class="num tabular-nums ${valClass(latest.growthTotal)}">${prevClasses ? signed(latest.growthTotal) : '—'}</td>
              ${classColumns.map(b => `<td class="num tabular-nums">${fmtEUR(b.total)}</td>`).join('')}
            </tr>
          </tfoot>
        </table>
      </div>
    </section>

    <section data-tile="overview-growth-chart" class="card chart-card">
      <div class="flex-between">
        <div>
          <h2 class="title-md">${t('overview.growthChart')}</h2>
          <p class="text-xs text-muted">${t('overview.growthChartSub')}</p>
        </div>
      </div>
      <div id="chart-growth-bars"></div>
    </section>

    <section data-tile="overview-accounts-table" class="card table-card">
      <div class="table-header">
        <div>
          <h2 class="title-md">${t('overview.accountsTable')}</h2>
          <p class="text-xs text-muted">${t('overview.accountsTableSub')}</p>
        </div>
        <div class="flex-wrap gap-3">
          <button type="button" id="add-account-btn" class="btn btn-secondary">${t('overview.addAccount')}</button>
        </div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              ${sortHeader('name', t('overview.accountColumn'), 'sticky-col')}
              ${sortHeader('status', t('overview.statusColumn'))}
              ${sortHeader('assetClass', t('overview.assetClassColumn'))}
              ${yearColumns.map(s => `<th class="num">${s.hasData ? periodLabel(s) : s.year}</th>`).join('')}
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${sortedAccounts.map(acc => `
              <tr>
                <td class="sticky-col font-semibold">${escapeHtml(acc.name)}</td>
                <td><span class="badge">${accountStatusLabel(acc)}</span></td>
                <td class="nowrap ${acc.assetClassId == null ? 'text-muted' : ''}">${escapeHtml(assetClassName(acc.assetClassId ?? UNASSIGNED))}${linkedAccountIds.has(acc.id) ? ` <span class="text-muted" title="${escapeHtml(t('assetClassOverview.splitByHoldings'))}">*</span>` : ''}</td>
                ${yearColumns.map(({ year: y }) => {
                  const carried = acc.carriedFrom?.[y];
                  const v = acc.effectiveValues?.[y];
                  const m = acc.valueMonths?.[carried ?? y];
                  const asOf = v != null && m != null ? `${t('months.long')[m]} ${carried ?? y} · ` : '';
                  const hint = carried != null ? `${t('overview.carriedOver', { year: carried })} · ` : '';
                  return `<td class="num tabular-nums editable-cell ${v != null && carried == null ? '' : 'text-muted'}" data-acc-id="${acc.id}" data-year="${y}" title="${escapeHtml(hint + asOf + t('accountForm.clickToEdit'))}">${v != null ? fmtEUR(v) + (carried != null ? '*' : '') : '—'}</td>`;
                }).join('')}
                <td class="num nowrap">
                  <button type="button" class="link-btn edit-acc-btn" data-id="${acc.id}">${t('common.edit')}</button>
                  <button type="button" class="link-btn link-danger del-acc-btn" data-id="${acc.id}">${t('common.delete')}</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
          <tfoot>
            <tr>
              <td class="sticky-col">${t('common.available')}</td><td></td><td></td>
              ${yearColumns.map(s => `<td class="num tabular-nums">${s.hasData ? fmtEUR(s.available) : '—'}</td>`).join('')}
              <td></td>
            </tr>
            <tr>
              <td class="sticky-col">${t('common.unavailable')}</td><td></td><td></td>
              ${yearColumns.map(s => `<td class="num tabular-nums">${s.hasData ? fmtEUR(s.unavailable) : '—'}</td>`).join('')}
              <td></td>
            </tr>
            <tr>
              <td class="sticky-col">${t('common.total')}</td><td></td><td></td>
              ${yearColumns.map(s => `<td class="num tabular-nums">${s.hasData ? fmtEUR(s.total) : '—'}</td>`).join('')}
              <td></td>
            </tr>
            <tr>
              <td class="sticky-col">${t('overview.growthPctRow')}</td><td></td><td></td>
              ${yearColumns.map(s => `<td class="num tabular-nums ${valClass(s.growthPct)}">${fmtPct(s.growthPct)}</td>`).join('')}
              <td></td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  `;

  document.getElementById('add-account-btn').addEventListener('click', openCreateAccountModal);
  bindSortButtons(container, ACCOUNTS_TABLE_ID, accountsSort, renderActiveTab);
  document.getElementById('manage-asset-classes-btn').addEventListener('click', openAssetClassesModal);
  document.getElementById('edit-exemption-btn').addEventListener('click', openEditTaxExemptionModal);
  container.querySelectorAll('.edit-acc-btn').forEach(btn => {
    btn.addEventListener('click', () => openEditAccountModal(Number(btn.dataset.id)));
  });
  container.querySelectorAll('.editable-cell').forEach(cell => {
    cell.addEventListener('click', () => openEditAccountModal(Number(cell.dataset.accId), Number(cell.dataset.year)));
  });
  container.querySelectorAll('.del-acc-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const acc = portfolio.accounts.find(a => a.id === Number(btn.dataset.id));
      if (!window.confirm(t('accountForm.confirmDelete', { name: acc?.name ?? '' }))) return;
      await runAndReport(() => mutate(doc => store.deleteAccount(doc, btn.dataset.id)));
      renderActiveTab();
    });
  });

  renderLineAreaChart('chart-net-worth-line', populated.map(s => s.year), [
    { key: 'total', name: t('common.total'), data: populated.map(s => s.total), color: 'var(--chart-1)', area: true },
    { key: 'unavailable', name: t('common.unavailable'), data: populated.map(s => s.unavailable), color: 'var(--chart-2)' },
    { key: 'available', name: t('common.available'), data: populated.map(s => s.available), color: 'var(--chart-3)' }
  ], { minZero: true });

  renderDonutChart('chart-net-worth-donut', slices,
    negativeSlices.length ? t('overview.donutAssets', { year: latestLabel }) : t('overview.donutTotal', { year: latestLabel }),
    fmtEUR(negativeSlices.length ? assetsTotal : latest.total, 0));

  renderDonutChart('chart-asset-class-donut', classSlices, t('overview.donutTotal', { year: latestLabel }),
    fmtEUR(classSlices.reduce((s, x) => s + x.value, 0), 0));
  renderLineAreaChart('chart-asset-class-line', classBreakdown.map(b => b.year), usedClasses.map(cls => ({
    key: `class-${cls}`, name: assetClassName(cls), data: classBreakdown.map(b => b.values[cls] || 0), color: classColor(cls)
  })), { minZero: true });

  const growthYears = populated.slice(1);
  renderBarComparisonChart('chart-growth-bars', growthYears.map(s => s.year), [
    { key: 'total', name: t('overview.growthTotal'), data: growthYears.map(s => s.growthTotal), color: 'var(--chart-1)' },
    { key: 'available', name: t('common.available'), data: growthYears.map(s => s.growthAvailable), color: 'var(--chart-3)' },
    { key: 'unavailable', name: t('common.unavailable'), data: growthYears.map(s => s.growthUnavailable), color: 'var(--chart-2)' }
  ]);
  applyTileLayout('overview', container);
}

function renderHoldingsView() {
  const container = document.getElementById('view-container');
  const snap = computeLatestHoldingsSnapshot(portfolio);
  const monthLabel = snap.latestMonth >= 0 ? `${t('months.long')[snap.latestMonth]} ${snap.latestYear}` : '—';
  // Active holdings are always listed (also new ones without a value yet);
  // archived ones only when the toggle is on.
  const listed = showExitedHoldings ? snap.items : snap.items.filter(h => !h.isExited);
  // Every column is sortable (#82). Values only count where the table shows
  // them; empty cells ("—") sort last. A row keeps its colour when sorted.
  const isCounted = (h) => !h.isExited && h.hasCurrentValue;
  const holdingGetters = {
    name: h => h.name,
    wkn: h => h.wkn || h.isin,
    broker: h => h.broker,
    weight: h => (isCounted(h) && snap.totalVal > 0 ? h.curVal / snap.totalVal : null),
    invested: h => (h.isExited ? null : h.curInv),
    current: h => (isCounted(h) ? h.curVal : null),
    profit: h => (isCounted(h) ? h.profit : null),
    returnPct: h => (isCounted(h) ? h.totalReturn : null),
    trend: h => sparkChange(h.spark)
  };
  const holdingsSort = tableSortStore.get(HOLDINGS_TABLE_ID, Object.keys(holdingGetters));
  const rowColor = new Map(listed.map((h, i) => [h.id, CHART_COLORS[i % CHART_COLORS.length]]));
  const displayed = sortRows(listed, holdingsSort, holdingGetters, { locale: numberLocale(), tieBreakers: ['name'] });
  const holdingHeader = (key, label, cls = '') => sortHeaderHtml(HOLDINGS_TABLE_ID, holdingsSort, key, label, cls);

  const histYears = snap.monthlyYears.length ? snap.monthlyYears : [new Date().getFullYear()];
  const lineSeries = snap.activeItems
    .map((h, i) => ({
      key: h.id,
      name: h.name,
      color: CHART_COLORS[i % CHART_COLORS.length],
      data: histYears.map(y => h.yearlyValues[y])
    }));

  const allocSlices = snap.activeItems
    .map((h, i) => ({ key: h.id, label: h.name, value: h.curVal, color: CHART_COLORS[i % CHART_COLORS.length] }))
    .filter(s => s.value > 0)
    .sort((a, b) => b.value - a.value);

  container.innerHTML = `
    <section class="grid-4">
      <div data-tile="holdings-value" class="card kpi-card">
        <div class="flex-between">
          <span class="text-xs text-muted">${t('holdings.value', { date: monthLabel })}</span>
          <span class="badge">${t('holdings.activeCount', { count: snap.activeItems.length })}</span>
        </div>
        <div class="kpi-value tabular-nums">${fmtEUR(snap.totalVal)}</div>
        <div class="text-xs text-muted">${t('holdings.liveFromMonthly')}</div>
      </div>

      <div data-tile="holdings-invested" class="card kpi-card">
        <span class="text-xs text-muted">${t('holdings.investedCapital')}</span>
        <div class="kpi-value tabular-nums">${fmtEUR(snap.totalInv)}</div>
        <div class="text-xs text-muted tabular-nums">${t('holdings.contributionsYear', { year: snap.latestYear })}: <strong>+${fmtEUR(snap.totalYtdContributions)}</strong></div>
      </div>

      <div data-tile="holdings-return" class="card kpi-card">
        <div class="flex-between">
          <span class="text-xs text-muted">${t('holdings.totalReturn')}</span>
          <span class="pill ${pillClass(snap.totalReturn)}">${fmtPct(snap.totalReturn)}</span>
        </div>
        <div class="kpi-value tabular-nums ${valClass(snap.totalProfit)}">${signed(snap.totalProfit)}</div>
        <div class="text-xs text-muted">${t('holdings.cumulativeReturn')}</div>
      </div>

      <div data-tile="holdings-savings-plan" class="card kpi-card">
        <span class="text-xs text-muted">${t('holdings.savingsPlanPerMonth')}</span>
        <div class="kpi-value tabular-nums">${fmtEUR(portfolio.holdings.filter(h => h.active).reduce((s, h) => s + Number(h.defaultSavingsPlan || 0), 0), 0)}</div>
        <div class="text-xs text-muted">${t('holdings.prefilledInEntry')}</div>
      </div>
    </section>

    <section class="grid-3">
      <div data-tile="holdings-history-chart" class="card chart-card">
        <div class="flex-between">
          <div>
            <h2 class="title-md">${t('holdings.historyChart')}</h2>
            <p class="text-xs text-muted">${t('holdings.historyChartSub')}</p>
          </div>
        </div>
        <div id="chart-holdings-history"></div>
      </div>

      <div data-tile="holdings-allocation" class="card chart-card">
        <div>
          <h2 class="title-md">${t('holdings.weightChart')}</h2>
          <p class="text-xs text-muted">${t('holdings.weightChartSub')}</p>
        </div>
        <div id="chart-holdings-donut"></div>
      </div>
    </section>

    <section data-tile="holdings-return-chart" class="card chart-card">
      <div>
        <h2 class="title-md">${t('holdings.returnComparison')}</h2>
        <p class="text-xs text-muted">${t('holdings.returnComparisonSub')}</p>
      </div>
      <div class="grid-2">
        ${snap.activeItems.slice().sort((a, b) => (b.totalReturn || 0) - (a.totalReturn || 0)).map((h, i) => {
          const widthPct = Math.min(100, Math.abs((h.totalReturn || 0) * 100) / 1.45);
          return `
            <div class="return-item">
              <div class="flex-between text-xs">
                <span class="flex-row gap-2"><span class="dot" style="background:${CHART_COLORS[i % CHART_COLORS.length]}"></span><strong>${escapeHtml(h.name)}</strong> <span class="text-muted font-mono">${escapeHtml(h.wkn || h.isin)}</span></span>
                <span class="tabular-nums font-semibold ${valClass(h.totalReturn)}">${fmtPct(h.totalReturn)} <span class="text-muted">(${signed(h.profit, v => fmtEUR(v, 0))})</span></span>
              </div>
              <div class="return-bar-bg">
                <div class="return-bar-fill" style="width:${widthPct}%;background:${(h.totalReturn || 0) >= 0 ? 'var(--success)' : 'var(--error)'}"></div>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    </section>

    <section data-tile="holdings-table" class="card table-card">
      <div class="table-header">
        <div>
          <h2 class="title-md">${t('holdings.allHoldings')}</h2>
          <p class="text-xs text-muted">${t('holdings.allHoldingsSub')}</p>
        </div>
        <div class="flex-wrap gap-3">
          <label class="check-row text-muted">
            <input type="checkbox" id="toggle-exited-btn" ${showExitedHoldings ? 'checked' : ''} />
            <span>${t('holdings.showInactive')}</span>
          </label>
          <button type="button" id="manage-brokers-btn" class="btn btn-secondary">${t('brokers.manage')}</button>
          <button type="button" id="add-holding-btn" class="btn btn-secondary">${t('holdings.addHolding')}</button>
        </div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              ${holdingHeader('name', t('holdings.colHolding'))}
              ${holdingHeader('wkn', t('holdings.colWkn'))}
              ${holdingHeader('broker', t('holdings.colBroker'))}
              ${holdingHeader('weight', t('holdings.colWeight'), 'num')}
              ${holdingHeader('invested', t('holdings.colInvested'), 'num')}
              ${holdingHeader('current', t('holdings.colCurrent'), 'num')}
              ${holdingHeader('profit', t('holdings.colProfitLoss'), 'num')}
              ${holdingHeader('returnPct', t('holdings.colReturnPct'), 'num')}
              ${holdingHeader('trend', t('holdings.colTrend'), 'num')}
              <th class="num">${t('holdings.colAction')}</th>
            </tr>
          </thead>
          <tbody>
            ${displayed.map(h => {
              const counted = isCounted(h);
              const weight = (counted && snap.totalVal > 0) ? h.curVal / snap.totalVal : 0;
              const badge = h.isExited
                ? `<span class="badge">${h.note ? escapeHtml(h.note) : t('holdings.inactive')}</span>`
                : (!h.hasCurrentValue
                  ? `<span class="badge badge-info" title="${escapeHtml(t('holdings.noValueYetHint'))}">${t('holdings.noValueYet')}</span>`
                  : (h.isStale ? `<span class="badge badge-info" title="${escapeHtml(t('holdings.staleHint'))}">${t('holdings.staleAsOf', { date: `${t('months.short')[h.valueMonth]} ${h.valueYear}` })}</span>` : ''));
              return `
                <tr>
                  <td class="font-semibold">
                    <span class="dot" style="background:${rowColor.get(h.id)};margin-right:6px"></span>
                    ${escapeHtml(h.name)}
                    ${badge}
                  </td>
                  <td class="font-mono text-muted">${escapeHtml(h.wkn || h.isin)}</td>
                  <td>${h.broker ? `<span class="badge">${escapeHtml(h.broker)}</span>` : '<span class="text-muted">—</span>'}</td>
                  <td class="num tabular-nums">${counted ? fmtPct(weight, false) : '—'}</td>
                  <td class="num tabular-nums">${h.isExited ? '—' : fmtEUR(h.curInv)}</td>
                  <td class="num tabular-nums font-semibold">${counted ? fmtEUR(h.curVal) : '—'}</td>
                  <td class="num tabular-nums ${valClass(h.profit)}">${counted ? signed(h.profit) : '—'}</td>
                  <td class="num tabular-nums">${counted ? `<span class="pill ${pillClass(h.totalReturn)}">${fmtPct(h.totalReturn)}</span>` : '—'}</td>
                  <td class="num">${renderSparkline(h.spark, rowColor.get(h.id))}</td>
                  <td class="num nowrap">
                    ${transactionsLinkHtml(h)}
                    <button type="button" class="link-btn edit-holding-btn" data-id="${h.id}">${t('common.edit')}</button>
                    <button type="button" class="link-btn toggle-active-btn" data-id="${h.id}" data-active="${h.active}">${h.active ? t('holdings.archive') : t('holdings.activate')}</button>
                    <button type="button" class="link-btn link-danger del-holding-btn" data-id="${h.id}">${t('common.delete')}</button>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
          <tfoot>
            <tr>
              <td colspan="3">${t('holdings.activeTotal')}</td>
              <td class="num tabular-nums">${fmtPct(1, false)}</td>
              <td class="num tabular-nums">${fmtEUR(snap.totalInv)}</td>
              <td class="num tabular-nums">${fmtEUR(snap.totalVal)}</td>
              <td class="num tabular-nums ${valClass(snap.totalProfit)}">${signed(snap.totalProfit)}</td>
              <td class="num tabular-nums ${valClass(snap.totalReturn)}">${fmtPct(snap.totalReturn)}</td>
              <td colspan="2"></td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  `;

  bindSortButtons(container, HOLDINGS_TABLE_ID, holdingsSort, renderHoldingsView);
  document.getElementById('toggle-exited-btn')?.addEventListener('change', (e) => {
    showExitedHoldings = e.target.checked;
    renderHoldingsView();
  });
  document.getElementById('add-holding-btn').addEventListener('click', openCreateHoldingModal);
  document.getElementById('manage-brokers-btn').addEventListener('click', openBrokersModal);
  container.querySelectorAll('.edit-holding-btn').forEach(btn => {
    btn.addEventListener('click', () => openHoldingModal(Number(btn.dataset.id)));
  });
  container.querySelectorAll('.show-transactions-btn').forEach(btn => {
    btn.addEventListener('click', () => openTransactionsModal(Number(btn.dataset.id)));
  });
  container.querySelectorAll('.del-holding-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const holding = portfolio.holdings.find(h => h.id === Number(btn.dataset.id));
      if (!window.confirm(t('holdingForm.confirmDelete', { name: holding?.name ?? '' }))) return;
      await runAndReport(() => mutate(doc => store.deleteHolding(doc, btn.dataset.id)));
      renderActiveTab();
    });
  });
  container.querySelectorAll('.toggle-active-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const nextActive = btn.dataset.active !== 'true';
      await runAndReport(() => mutate(doc => store.updateHolding(doc, btn.dataset.id, { active: nextActive })));
      renderActiveTab();
    });
  });

  renderLineAreaChart('chart-holdings-history', histYears, lineSeries, { minZero: true });
  renderDonutChart('chart-holdings-donut', allocSlices, t('holdings.donutCurrent'), fmtEUR(snap.totalVal, 0));
  applyTileLayout('holdings', container);
}

function renderMonthlyView() {
  const container = document.getElementById('view-container');
  const yearsSet = new Set([
    ...Object.keys(portfolio.monthly || {}).map(Number),
    new Date().getFullYear()
  ]);
  const availYears = [...yearsSet].filter(y => !Number.isNaN(y)).sort((a, b) => b - a);
  if (!availYears.includes(selectedMonthYear)) selectedMonthYear = availYears[0];

  const monthlyAgg = computeMonthlyAggregate(portfolio, selectedMonthYear);
  const yData = portfolio.monthly?.[selectedMonthYear] || {};
  const monthsShort = t('months.short');

  const holdingSeries = portfolio.holdings
    .filter(h => yData[String(h.id)] && yData[String(h.id)].values.some(v => v != null && v > 0))
    .map((h, i) => ({
      key: h.id,
      name: h.name,
      color: CHART_COLORS[i % CHART_COLORS.length],
      data: yData[String(h.id)].values
    }));

  const totalContributions = monthlyAgg.reduce((s, x) => s + x.contributions, 0);
  const populated = monthlyAgg.filter(x => x.sum != null);
  const endVal = populated.length ? populated[populated.length - 1].sum : 0;

  container.innerHTML = `
    <section data-tile="monthly-toolbar" class="card toolbar-box">
      <div class="flex-wrap gap-2">
        <span class="text-xs text-muted">${t('monthly.year')}:</span>
        ${availYears.map(y => `<button type="button" data-year="${y}" class="tab-btn year-btn ${y === selectedMonthYear ? 'active' : ''}">${y}</button>`).join('')}
      </div>
      <div class="flex-wrap gap-3 text-xs tabular-nums">
        <span>${t('monthly.contributionsYear', { year: selectedMonthYear })}: <strong>${fmtEUR(totalContributions)}</strong></span>
        <span>${t('monthly.latestValue')}: <strong>${fmtEUR(endVal)}</strong></span>
      </div>
    </section>

    <section class="grid-2">
      <div data-tile="monthly-total-chart" class="card chart-card">
        <div>
          <h2 class="title-md">${t('monthly.totalChart', { year: selectedMonthYear })}</h2>
          <p class="text-xs text-muted">${t('monthly.totalChartSub')}</p>
        </div>
        <div id="chart-month-total"></div>
      </div>

      <div data-tile="monthly-holdings-chart" class="card chart-card">
        <div class="flex-between">
          <div>
            <h2 class="title-md">${t('monthly.holdingsChart', { year: selectedMonthYear })}</h2>
            <p class="text-xs text-muted">${t('monthly.holdingsChartSub')}</p>
          </div>
        </div>
        <div id="chart-month-holdings"></div>
      </div>
    </section>

    <section class="stack-md">
      ${portfolio.holdings.filter(h => yData[String(h.id)]).map((h, idx) => {
        const rows = computeHoldingSeries(portfolio, selectedMonthYear, String(h.id));
        const ytdContributions = rows.reduce((s, r) => s + r.contribution, 0);
        // A sale month (#79) counts as populated: its return is the realised one
        const lastPopulated = [...rows].reverse().find(r => r.value != null && (r.value > 0 || r.isSale));
        const realizedGain = rows.reduce((s, r) => (r.realizedGain != null ? (s ?? 0) + r.realizedGain : s), null);
        const lastAny = [...rows].reverse().find(r => r.value != null);
        return `
          <div data-tile="monthly-holding-${h.id}" class="card table-card">
            <div class="table-header">
              <span class="flex-row gap-2"><span class="dot" style="background:${CHART_COLORS[idx % CHART_COLORS.length]}"></span><strong>${escapeHtml(h.name)}</strong> <span class="text-muted font-mono text-xs">${escapeHtml(h.wkn || h.isin)}</span></span>
              <div class="flex-wrap gap-3 text-xs tabular-nums">
                <span>${t('monthly.contribution')}: <strong>${fmtEUR(ytdContributions)}</strong></span>
                <span>${t('monthly.current')}: <strong>${lastAny ? fmtEUR(lastAny.value) : '—'}</strong></span>
                ${realizedGain != null ? `<span>${t('monthly.realizedGain')}: <strong class="${valClass(realizedGain)}">${fmtEUR(realizedGain)}</strong></span>` : ''}
                <span class="pill ${pillClass(lastPopulated?.totalReturn)}">${t('monthly.return')}: ${fmtPct(lastPopulated?.totalReturn)}</span>
              </div>
            </div>
            <div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr>
                    <th class="sticky-col">${t('monthly.metric')}</th>
                    ${monthsShort.map(m => `<th class="num">${m}</th>`).join('')}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td class="sticky-col font-semibold">${t('monthly.rowValue')}</td>
                    ${rows.map(r => `<td class="num tabular-nums">${r.value != null ? fmtEUR(r.value) : '<span class="text-muted">—</span>'}</td>`).join('')}
                  </tr>
                  <tr>
                    <td class="sticky-col text-muted">${t('monthly.rowContribution')}</td>
                    ${rows.map(r => `<td class="num tabular-nums">${r.contribution !== 0 ? (r.contribution > 0 ? '+' : '') + fmtEUR(r.contribution, 0) : '<span class="text-muted">—</span>'}</td>`).join('')}
                  </tr>
                  <tr>
                    <td class="sticky-col text-muted">${t('monthly.rowInvested')}</td>
                    ${rows.map(r => `<td class="num tabular-nums text-muted">${r.value != null ? fmtEUR(r.investedCapital) : '—'}</td>`).join('')}
                  </tr>
                  <tr>
                    <td class="sticky-col text-muted">${t('monthly.rowTotalReturn')}</td>
                    ${rows.map(r => `<td class="num tabular-nums ${valClass(r.totalReturn)}">${fmtPct(r.totalReturn)}</td>`).join('')}
                  </tr>
                  <tr>
                    <td class="sticky-col text-muted">${t('monthly.rowMonthlyChange')}</td>
                    ${rows.map(r => `<td class="num tabular-nums ${valClass(r.monthlyChange)}">${fmtPct(r.monthlyChange)}</td>`).join('')}
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        `;
      }).join('')}
    </section>
  `;

  container.querySelectorAll('.year-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      selectedMonthYear = Number(btn.dataset.year);
      renderMonthlyView();
    });
  });

  renderLineAreaChart('chart-month-total', monthsShort, [
    { name: t('monthly.holdingsSeries', { year: selectedMonthYear }), data: monthlyAgg.map(x => x.sum), color: 'var(--chart-1)', area: true }
  ], { minZero: true });
  renderLineAreaChart('chart-month-holdings', monthsShort, holdingSeries, { minZero: true });
  applyTileLayout('monthly', container);
}

// =========================================================================
// ADMIN PANEL
// =========================================================================
async function renderAdminView() {
  const container = document.getElementById('view-container');
  const data = await api('/api/admin/users');
  container.innerHTML = `
    <section class="card table-card">
      <div class="table-header">
        <div>
          <h2 class="title-md">${t('admin.title')}</h2>
          <p class="text-xs text-muted">${t('admin.subtitle')}</p>
          <p class="text-xs text-muted">${t('admin.encryptionNote')}</p>
        </div>
        <label class="check-row">
          <input type="checkbox" id="admin-reg-toggle" ${data.allowRegistration ? 'checked' : ''} />
          <span>${t('admin.allowRegistration')}</span>
        </label>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>${t('admin.colId')}</th><th>${t('admin.colUsername')}</th><th>${t('admin.colName')}</th><th>${t('admin.colEmail')}</th><th>${t('admin.colRole')}</th><th>${t('admin.colLogin')}</th><th>${t('admin.colCreated')}</th><th class="num">${t('admin.colAction')}</th></tr>
          </thead>
          <tbody>
            ${data.users.map(u => `
              <tr>
                <td>${u.id}</td>
                <td class="font-semibold">${escapeHtml(u.username)}</td>
                <td>${escapeHtml(u.display_name)}</td>
                <td class="text-muted">${escapeHtml(u.email || '—')}</td>
                <td><span class="badge">${u.role}</span></td>
                <td>${[
                  u.has_password ? t('admin.loginPassword') : null,
                  u.oidc_linked ? escapeHtml(authMethods().oidc?.name || 'OIDC') : null
                ].filter(Boolean).join(' · ') || '—'}${u.mfa_enabled ? ` <span class="badge" title="${escapeHtml(t('mfa.adminBadgeTitle'))}">2FA</span>` : ''}</td>
                <td class="text-muted">${escapeHtml(u.created_at)}</td>
                <td class="num">
                  ${u.id === currentUser.id ? `<span class="text-muted">${t('admin.you')}</span>` : `${u.mfa_enabled ? `<button type="button" class="btn btn-secondary admin-reset-mfa" data-id="${u.id}" data-username="${escapeHtml(u.username)}">${t('mfa.adminReset')}</button> ` : ''}<button type="button" class="btn btn-danger admin-del-user" data-id="${u.id}">${t('common.delete')}</button>`}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </section>

    <section class="card chart-card" style="max-width:480px">
      <h3 class="title-md">${t('admin.createUser')}</h3>
      <form id="admin-create-user" class="form-stack">
        <div id="admin-user-msg" class="text-xs"></div>
        <input type="text" id="adm-u" placeholder="${t('admin.username')}" required />
        <input type="text" id="adm-d" placeholder="${t('admin.displayName')}" />
        ${authMethods().local ? `
        <input type="email" id="adm-e" placeholder="${t('admin.emailOptional')}" />
        <input type="password" id="adm-p" placeholder="${t('admin.passwordMin')}" required />` : `
        <input type="email" id="adm-e" placeholder="${t('admin.emailForProvider')}" required />`}
        <select id="adm-r"><option value="user">${t('admin.roleUser')}</option><option value="admin">${t('admin.roleAdmin')}</option></select>
        <button type="submit" class="btn btn-primary">${t('admin.createUserBtn')}</button>
      </form>
    </section>
  `;

  document.getElementById('admin-reg-toggle').addEventListener('change', async (e) => {
    await api('/api/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify({ allowRegistration: e.target.checked })
    });
  });

  container.querySelectorAll('.admin-reset-mfa').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!window.confirm(t('mfa.adminResetConfirm', { username: btn.dataset.username }))) return;
      await runAndReport(() => api(`/api/admin/users/${btn.dataset.id}/mfa`, { method: 'DELETE' }));
      renderAdminView();
    });
  });

  container.querySelectorAll('.admin-del-user').forEach(btn => {
    btn.addEventListener('click', async () => {
      await api(`/api/admin/users/${btn.dataset.id}`, { method: 'DELETE' });
      renderAdminView();
    });
  });

  document.getElementById('admin-create-user').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = document.getElementById('admin-user-msg');
    try {
      await api('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          username: document.getElementById('adm-u').value.trim(),
          displayName: document.getElementById('adm-d').value.trim(),
          email: document.getElementById('adm-e').value.trim() || undefined,
          password: document.getElementById('adm-p')?.value || undefined,
          role: document.getElementById('adm-r').value
        })
      });
      renderAdminView();
    } catch (err) {
      msg.textContent = err.message;
      msg.className = 'text-xs text-error';
    }
  });
}

// =========================================================================
// MODALS (MONTHLY ENTRY, CREATE ACCOUNT/HOLDING, TOOLS)
// =========================================================================
function openModal(id) { document.getElementById(id).classList.remove('hidden'); }
function closeModal(id) { document.getElementById(id).classList.add('hidden'); }

// ETF look-through tab and its import dialog (#54)
initLookThrough({
  getPortfolio: () => portfolio,
  mutate,
  refresh: refreshPortfolio,
  openModal,
  closeModal,
  errorMessage
});

// Distributions, taxes and performance tabs (#91)
initIncomeViews({
  getPortfolio: () => portfolio,
  mutate,
  refresh: refreshPortfolio,
  openModal,
  closeModal,
  errorMessage,
  openTaxExemptions: () => openEditTaxExemptionModal()
});

// Movable and resizable tiles per tab (#78)
initTileGrid({
  button: document.getElementById('edit-layout-btn'),
  getLayouts: () => portfolio?.layouts,
  saveLayout: (tab, layout) => mutate(doc => store.setTileLayout(doc, tab, layout)),
  onError: (err) => {
    window.alert(errorMessage(err));
    renderActiveTab();
  }
});

document.querySelectorAll('[data-close-modal]').forEach(btn => {
  btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
});

const entryYearSel = document.getElementById('entry-year');
const entryMonthSel = document.getElementById('entry-month');

function openEntryModal() {
  const snap = computeLatestHoldingsSnapshot(portfolio);
  const curY = new Date().getFullYear();
  const years = [...new Set([...(snap.monthlyYears || []), curY, curY + 1])].sort((a, b) => b - a);
  entryYearSel.innerHTML = years.map(y => `<option value="${y}">${y}</option>`).join('');
  entryMonthSel.innerHTML = t('months.long').map((m, idx) => `<option value="${idx}">${m}</option>`).join('');

  entryYearSel.value = String(snap.latestYear || curY);
  // A month that is only partly entered (#63) opens again; otherwise the next one
  const latestIncomplete = snap.latestMonth >= 0 && snap.items.some(h => !h.isExited && h.isStale);
  const nextMonth = snap.latestMonth < 0
    ? new Date().getMonth()
    : (latestIncomplete ? snap.latestMonth : Math.min(11, snap.latestMonth + 1));
  entryMonthSel.value = String(nextMonth);
  document.getElementById('entry-archive-sold-cb').checked = true;
  populateEntryFields(false);
  openModal('entry-modal');
}

function populateEntryFields(forcePrefill) {
  const y = Number(entryYearSel.value);
  const m = Number(entryMonthSel.value);
  const rowsEl = document.getElementById('entry-holding-rows');

  rowsEl.innerHTML = portfolio.holdings.filter(h => h.active).map(h => {
    const key = String(h.id);
    const valuesArr = portfolio.monthly?.[y]?.[key]?.values || [];
    const contributionsArr = portfolio.monthly?.[y]?.[key]?.contributions || [];
    const prevVal = m > 0 ? valuesArr[m - 1] : getLastValueOfYear(portfolio, y - 1, key);
    let val = valuesArr[m];
    let contribution = contributionsArr[m];
    if (forcePrefill || val == null) {
      val = prevVal != null ? prevVal : '';
      contribution = h.defaultSavingsPlan || 0;
    }
    const plan = Number(h.defaultSavingsPlan || 0);
    // Mark the savings plan of the holding and whether the contribution comes from it (#87)
    const planBadge = plan
      ? `<span class="badge badge-info entry-plan-badge">${escapeHtml(t('entry.savingsPlanBadge', { amount: fmtEUR(plan) }))}</span>`
      : '';
    return `
      <tr data-hid="${h.id}" data-prev="${prevVal ?? ''}" data-plan="${plan || ''}">
        <td class="col-check"><input type="checkbox" class="entry-include" checked aria-label="${escapeHtml(t('entry.includeRow', { name: h.name }))}" /></td>
        <td><div class="font-semibold">${escapeHtml(h.name)}</div><div class="text-xs font-mono text-muted">${escapeHtml(h.wkn || h.isin)}</div>${planBadge}</td>
        <td class="num tabular-nums text-muted">${prevVal != null ? fmtEUR(prevVal) : '—'}</td>
        <td class="num"><input type="number" step="0.01" class="input-num entry-val" value="${val ?? ''}" /></td>
        <td class="num"><input type="number" step="0.01" class="input-num entry-contribution" value="${contribution ?? 0}" /></td>
        <td class="num tabular-nums entry-change-preview">—</td>
      </tr>
    `;
  }).join('');

  rowsEl.querySelectorAll('input[type="number"]').forEach(inp => inp.addEventListener('input', updateEntryPreview));
  rowsEl.querySelectorAll('.entry-contribution').forEach(inp => {
    markPlanContribution(inp);
    inp.addEventListener('input', () => markPlanContribution(inp));
  });
  rowsEl.querySelectorAll('.entry-include').forEach(cb => cb.addEventListener('change', () => {
    syncEntryRowState(cb.closest('tr'));
    syncIncludeAllState();
    updateEntryPreview();
  }));
  rowsEl.querySelectorAll('tr').forEach(syncEntryRowState);
  syncIncludeAllState();
  updateEntryPreview();
}

// Highlight a contribution that equals the holding's savings plan (#87)
function markPlanContribution(input) {
  const plan = Number(input.closest('tr').dataset.plan || 0);
  const fromPlan = plan !== 0 && input.value !== '' && Number(input.value) === plan;
  input.classList.toggle('is-from-plan', fromPlan);
  input.title = fromPlan ? t('entry.fromSavingsPlan') : '';
}

// Only ticked rows are saved, so a month can be filled in several steps (#63)
function syncEntryRowState(tr) {
  const included = tr.querySelector('.entry-include').checked;
  tr.classList.toggle('is-excluded', !included);
  tr.querySelectorAll('input[type="number"]').forEach(inp => { inp.disabled = !included; });
}

function syncIncludeAllState() {
  const boxes = [...document.querySelectorAll('#entry-holding-rows .entry-include')];
  const ticked = boxes.filter(cb => cb.checked).length;
  const all = document.getElementById('entry-include-all-cb');
  all.checked = boxes.length > 0 && ticked === boxes.length;
  all.indeterminate = ticked > 0 && ticked < boxes.length;
}

document.getElementById('entry-include-all-cb').addEventListener('change', (e) => {
  document.querySelectorAll('#entry-holding-rows tr').forEach(tr => {
    tr.querySelector('.entry-include').checked = e.target.checked;
    syncEntryRowState(tr);
  });
  updateEntryPreview();
});

function updateEntryPreview() {
  let total = 0;
  document.querySelectorAll('#entry-holding-rows tr').forEach(tr => {
    const prev = parseFloat(tr.dataset.prev);
    const val = parseFloat(tr.querySelector('.entry-val').value);
    const contribution = parseFloat(tr.querySelector('.entry-contribution').value) || 0;
    const cell = tr.querySelector('.entry-change-preview');
    const included = tr.querySelector('.entry-include').checked;
    const isSale = val === 0 && contribution < 0;
    if (included && !Number.isNaN(val)) {
      total += val;
      if (!Number.isNaN(prev) && prev > 0 && (val > 0 || isSale)) {
        const change = ((val - contribution) / prev) - 1;
        cell.textContent = fmtPct(change);
        cell.className = `num tabular-nums entry-change-preview ${valClass(change)}`;
      } else {
        cell.textContent = '—';
        cell.className = 'num tabular-nums entry-change-preview';
      }
    } else {
      cell.textContent = '—';
      cell.className = 'num tabular-nums entry-change-preview';
    }
  });
  document.getElementById('modal-holdings-preview').textContent = t('entry.holdingsTotal', { value: fmtEUR(total) });
}

document.getElementById('open-entry-btn').addEventListener('click', openEntryModal);
document.getElementById('prefill-prev-btn').addEventListener('click', () => populateEntryFields(true));
entryYearSel.addEventListener('change', () => populateEntryFields(false));
entryMonthSel.addEventListener('change', () => populateEntryFields(false));

document.getElementById('save-entry-btn').addEventListener('click', async () => {
  const errEl = document.getElementById('entry-error');
  errEl.textContent = '';
  const y = Number(entryYearSel.value);
  const m = Number(entryMonthSel.value);
  const includedRows = [...document.querySelectorAll('#entry-holding-rows tr')]
    .filter(tr => tr.querySelector('.entry-include').checked);
  const entries = includedRows.map(tr => ({
    holdingId: Number(tr.dataset.hid),
    value: tr.querySelector('.entry-val').value === '' ? null : Number(tr.querySelector('.entry-val').value),
    contribution: Number(tr.querySelector('.entry-contribution').value || 0)
  }));

  try {
    await mutate(doc => store.saveMonth(doc, {
      year: y,
      month: m,
      entries,
      // Broker-linked accounts always follow their holdings (#69)
      syncBrokerageAccounts: true,
      archiveSold: document.getElementById('entry-archive-sold-cb').checked
    }));
    closeModal('entry-modal');
    await refreshPortfolio();
  } catch (err) {
    errEl.textContent = err.message;
  }
});

// Create/edit holding, create/edit account, tax exemption orders, brokers
const numberOrNull = (raw) => (String(raw ?? '').trim() === '' ? null : Number(raw));

/** Wire a modal form: runs `handler`, shows API errors inside the form. */
function bindForm(form, handler) {
  form.onsubmit = async (e) => {
    e.preventDefault();
    const errEl = form.querySelector('.form-error');
    if (errEl) errEl.textContent = '';
    try {
      await handler();
    } catch (err) {
      if (errEl) errEl.textContent = err.message;
    }
  };
}

function brokerOptionsHtml(selected) {
  const brokers = portfolio.brokers || [];
  const selectedKnown = !selected || brokers.some(b => b.name === selected);
  return [
    `<option value="">${t('holdingForm.noBroker')}</option>`,
    ...brokers.map(b => `<option value="${escapeHtml(b.name)}" ${b.name === selected ? 'selected' : ''}>${escapeHtml(b.name)}</option>`),
    // Keep a legacy value visible so editing other fields doesn't silently drop it.
    ...(selectedKnown ? [] : [`<option value="${escapeHtml(selected)}" selected>${escapeHtml(selected)}</option>`])
  ].join('');
}

function openCreateHoldingModal() {
  openHoldingModal(null);
}

function openHoldingModal(holdingId) {
  const holding = holdingId != null ? portfolio.holdings.find(h => h.id === holdingId) : null;
  const isEdit = Boolean(holding);
  const startYear = new Date().getFullYear();
  document.getElementById('create-modal-title').textContent = isEdit ? t('holdingForm.editTitle') : t('holdingForm.title');
  const form = document.getElementById('create-form');
  form.innerHTML = `
    <label class="field">
      <span>${t('holdingForm.name')} *</span>
      <input type="text" id="hf-name" required placeholder="${t('holdingForm.namePlaceholder')}" value="${escapeHtml(holding?.name ?? '')}" />
    </label>
    <div class="grid-2">
      <label class="field">
        <span>${t('holdingForm.wkn')}</span>
        <input type="text" id="hf-wkn" placeholder="${t('holdingForm.wknPlaceholder')}" value="${escapeHtml(holding?.wkn ?? '')}" />
      </label>
      <label class="field">
        <span>${t('holdingForm.isin')}</span>
        <input type="text" id="hf-isin" placeholder="${t('holdingForm.isinPlaceholder')}" value="${escapeHtml(holding?.isin ?? '')}" />
      </label>
    </div>
    <label class="field">
      <span>${t('holdingForm.type')}</span>
      <select id="hf-type">
        ${['ETF', 'Stock', 'Fund', 'Other'].map(type => `<option value="${type}" ${holding?.type === type ? 'selected' : ''}>${t(`holdingTypes.${type}`)}</option>`).join('')}
      </select>
    </label>
    <label class="field">
      <span>${t('holdingForm.taxType')}</span>
      <select id="hf-tax-type">
        <option value="" data-auto-label="1">${t('holdingForm.taxTypeAuto', { type: t(`taxTypes.${defaultTaxType(holding?.type ?? 'ETF')}`) })}</option>
        ${Object.keys(TAX_TYPES).map(type => `<option value="${type}" ${holding?.taxType === type ? 'selected' : ''}>${t(`taxTypes.${type}`)}</option>`).join('')}
      </select>
      <small class="text-muted">${t('holdingForm.taxTypeHint')}</small>
    </label>
    <label class="field">
      <span class="flex-between">
        <span>${t('assetClassOverview.field')}</span>
        <button type="button" class="link-btn manage-asset-classes-link">${t('assetClassManager.manage')}</button>
      </span>
      <select id="hf-asset-class" data-empty-label="holdingForm.assetClassAuto">${assetClassOptionsHtml(holding?.assetClassId, 'holdingForm.assetClassAuto')}</select>
      <small class="text-muted">${t('holdingForm.assetClassHint')}</small>
    </label>
    <label class="field">
      <span class="flex-between">
        <span>${t('holdingForm.broker')}</span>
        <button type="button" id="hf-manage-brokers" class="link-btn">${t('brokers.manage')}</button>
      </span>
      <select id="hf-broker">${brokerOptionsHtml(holding?.broker ?? '')}</select>
      <small class="text-muted" id="hf-broker-hint">${(portfolio.brokers || []).length ? '' : t('holdingForm.noBrokersHint')}</small>
    </label>
    <label class="field">
      <span>${t('holdingForm.savingsPlan')}</span>
      <input type="number" step="0.01" min="0" id="hf-savings-plan" placeholder="0" value="${holding?.defaultSavingsPlan ? holding.defaultSavingsPlan : ''}" />
      <small class="text-muted">${t('holdingForm.savingsPlanHint')}</small>
    </label>
    ${isEdit ? `
      <label class="field">
        <span>${t('holdingForm.note')}</span>
        <input type="text" id="hf-note" placeholder="${t('holdingForm.notePlaceholder')}" value="${escapeHtml(holding.note ?? '')}" />
      </label>
      <label class="check-row">
        <input type="checkbox" id="hf-active" ${holding.active ? 'checked' : ''} />
        <span>${t('holdingForm.active')}</span>
      </label>
    ` : `
      <div class="grid-2">
        <label class="field">
          <span>${t('holdingForm.startInvestment')}</span>
          <input type="number" step="0.01" min="0" id="hf-start-inv" placeholder="0" />
        </label>
        <label class="field">
          <span>${t('holdingForm.startYear')}</span>
          <input type="number" step="1" id="hf-start-year" value="${startYear}" />
        </label>
      </div>
      <small class="text-muted">${t('holdingForm.startInvestmentHint')}</small>
    `}
    <div class="form-error text-xs text-error"></div>
    <button type="submit" class="btn btn-primary">${isEdit ? t('common.save') : t('common.create')}</button>
  `;
  form.querySelector('#hf-manage-brokers').addEventListener('click', openBrokersModal);
  // The automatic tax type follows the holding type (#91)
  form.querySelector('#hf-type').addEventListener('change', (e) => {
    form.querySelector('#hf-tax-type option[data-auto-label]').textContent =
      t('holdingForm.taxTypeAuto', { type: t(`taxTypes.${defaultTaxType(e.target.value)}`) });
  });
  form.querySelector('.manage-asset-classes-link').addEventListener('click', openAssetClassesModal);

  bindForm(form, async () => {
    const body = {
      name: document.getElementById('hf-name').value.trim(),
      wkn: document.getElementById('hf-wkn').value.trim(),
      isin: document.getElementById('hf-isin').value.trim(),
      type: document.getElementById('hf-type').value,
      taxType: document.getElementById('hf-tax-type').value || null,
      assetClassId: numberOrNull(document.getElementById('hf-asset-class').value),
      broker: document.getElementById('hf-broker').value,
      defaultSavingsPlan: numberOrNull(document.getElementById('hf-savings-plan').value) ?? 0
    };
    if (isEdit) {
      body.note = document.getElementById('hf-note').value;
      body.active = document.getElementById('hf-active').checked;
      await mutate(doc => store.updateHolding(doc, holding.id, body));
    } else {
      body.startInv = numberOrNull(document.getElementById('hf-start-inv').value) ?? 0;
      body.year = Number(document.getElementById('hf-start-year').value);
      await mutate(doc => store.createHolding(doc, body));
    }
    closeModal('create-modal');
    await refreshPortfolio();
  });
  openModal('create-modal');
}

// ---- Asset classes (#74) ----
function assetClassName(id) {
  if (id === UNASSIGNED || id == null) return t('assetClassOverview.unassigned');
  return portfolio.assetClasses.find(c => c.id === id)?.name ?? t('assetClassOverview.unassigned');
}

function assetClassColor(id) {
  return assetClassColorAt(portfolio.assetClasses.findIndex(c => c.id === id));
}

function assetClassOptionsHtml(selectedId, emptyLabelKey = 'accountForm.noAssetClass') {
  return [
    `<option value="">${t(emptyLabelKey)}</option>`,
    ...portfolio.assetClasses.map(c => `<option value="${c.id}" ${c.id === selectedId ? 'selected' : ''}>${escapeHtml(c.name)}</option>`)
  ].join('');
}

/** Keep the asset class dropdown of an open form in sync after changes to the list. */
function refreshAssetClassSelects() {
  document.querySelectorAll('#ca-asset-class, #ea-asset-class, #hf-asset-class').forEach(select => {
    const current = numberOrNull(select.value);
    const keep = portfolio.assetClasses.some(c => c.id === current) ? current : null;
    select.innerHTML = assetClassOptionsHtml(keep, select.dataset.emptyLabel || undefined);
  });
}

function openAssetClassesModal() {
  renderAssetClassesModal();
  openModal('asset-classes-modal');
}

function renderAssetClassesModal(errorText = '') {
  const body = document.getElementById('asset-classes-body');
  const classes = portfolio.assetClasses;
  const usage = (id) => portfolio.accounts.filter(a => a.assetClassId === id).length
    + portfolio.holdings.filter(h => h.assetClassId === id).length;
  body.innerHTML = `
    <small class="text-muted">${t('assetClassManager.hint')}</small>
    ${classes.length ? '' : `<p class="text-xs text-muted">${t('assetClassManager.empty')}</p>`}
    ${classes.map(c => `
      <div class="inline-row-3 asset-class-row" data-id="${c.id}">
        <input type="text" class="asset-class-name" value="${escapeHtml(c.name)}" aria-label="${escapeHtml(t('assetClassManager.name'))}" />
        <button type="button" class="link-btn asset-class-save-btn">${t('common.save')}</button>
        <button type="button" class="link-btn link-danger asset-class-del-btn" title="${escapeHtml(usage(c.id) ? t('assetClassManager.inUse', { count: usage(c.id) }) : '')}">${t('common.delete')}</button>
      </div>
    `).join('')}
    <form id="asset-class-add-form" class="inline-row-3">
      <input type="text" id="asset-class-new-name" placeholder="${escapeHtml(t('assetClassManager.namePlaceholder'))}" required />
      <button type="submit" class="link-btn">${t('assetClassManager.add')}</button>
      <span></span>
    </form>
    <div class="form-error text-xs text-error">${escapeHtml(errorText)}</div>
  `;

  const run = async (request) => {
    try {
      await mutate(request);
      renderAssetClassesModal();
      refreshAssetClassSelects();
      renderActiveTab();
    } catch (err) {
      renderAssetClassesModal(err.message);
    }
  };

  body.querySelectorAll('.asset-class-row').forEach(row => {
    const id = Number(row.dataset.id);
    row.querySelector('.asset-class-save-btn').addEventListener('click', () => {
      const name = row.querySelector('.asset-class-name').value.trim();
      run(doc => store.updateAssetClass(doc, id, { name }));
    });
    row.querySelector('.asset-class-del-btn').addEventListener('click', () => {
      const count = usage(id);
      const name = classes.find(c => c.id === id)?.name ?? '';
      if (count && !window.confirm(t('assetClassManager.confirmDelete', { name, count }))) return;
      run(doc => store.deleteAssetClass(doc, id));
    });
  });
  body.querySelector('#asset-class-add-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = document.getElementById('asset-class-new-name').value.trim();
    run(doc => store.createAssetClass(doc, { name }));
  });
}

function openCreateAccountModal() {
  document.getElementById('create-modal-title').textContent = t('createAccount.title');
  const form = document.getElementById('create-form');
  form.innerHTML = `
    <label class="field">
      <span>${t('accountForm.name')} *</span>
      <input type="text" id="ca-name" placeholder="${t('createAccount.name')}" required />
    </label>
    <label class="field">
      <span>${t('accountForm.category')}</span>
      <select id="ca-cat"><option value="available">${t('createAccount.available')}</option><option value="unavailable">${t('createAccount.unavailable')}</option></select>
    </label>
    <label class="field">
      <span class="flex-between">
        <span>${t('assetClassOverview.field')}</span>
        <button type="button" class="link-btn manage-asset-classes-link">${t('assetClassManager.manage')}</button>
      </span>
      <select id="ca-asset-class">${assetClassOptionsHtml(null)}</select>
      <small class="text-muted">${t('accountForm.assetClassHint')}</small>
    </label>
    <div class="grid-2">
      <label class="field">
        <span>${t('accountForm.year')}</span>
        <input type="number" step="1" id="ca-year" value="${new Date().getFullYear()}" />
      </label>
      <label class="field">
        <span>${t('createAccount.balance')}</span>
        <input type="number" step="0.01" id="ca-val" placeholder="0" />
      </label>
    </div>
    <div class="form-error text-xs text-error"></div>
    <button type="submit" class="btn btn-primary">${t('common.save')}</button>
  `;
  form.querySelector('.manage-asset-classes-link').addEventListener('click', openAssetClassesModal);
  bindForm(form, async () => {
    const account = {
      name: document.getElementById('ca-name').value.trim(),
      category: document.getElementById('ca-cat').value,
      assetClassId: numberOrNull(document.getElementById('ca-asset-class').value),
      year: Number(document.getElementById('ca-year').value),
      value: document.getElementById('ca-val').value
    };
    await mutate(doc => store.createAccount(doc, account));
    closeModal('create-modal');
    await refreshPortfolio();
  });
  openModal('create-modal');
}

function openEditAccountModal(accountId, focusYear) {
  const acc = portfolio.accounts.find(a => a.id === accountId);
  if (!acc) return;
  const years = [...new Set([...portfolio.years, ...Object.keys(acc.values || {}).map(Number)])].sort((a, b) => b - a);

  document.getElementById('create-modal-title').textContent = t('accountForm.editTitle', { name: acc.name });
  const form = document.getElementById('create-form');
  form.innerHTML = `
    <div class="grid-2">
      <label class="field">
        <span>${t('accountForm.name')} *</span>
        <input type="text" id="ea-name" required value="${escapeHtml(acc.name)}" />
      </label>
      <label class="field">
        <span>${t('accountForm.category')}</span>
        <select id="ea-cat">
          <option value="available" ${acc.category === 'available' ? 'selected' : ''}>${t('createAccount.available')}</option>
          <option value="unavailable" ${acc.category === 'unavailable' ? 'selected' : ''}>${t('createAccount.unavailable')}</option>
        </select>
      </label>
    </div>
    <label class="field">
      <span class="flex-between">
        <span>${t('assetClassOverview.field')}</span>
        <button type="button" class="link-btn manage-asset-classes-link">${t('assetClassManager.manage')}</button>
      </span>
      <select id="ea-asset-class">${assetClassOptionsHtml(acc.assetClassId)}</select>
      <small class="text-muted">${t('accountForm.assetClassHint')}</small>
    </label>
    <div class="stack-xs">
      <div class="flex-between">
        <span class="section-label">${t('accountForm.valuesByYear')}</span>
        <button type="button" id="ea-add-year" class="link-btn">${t('accountForm.addYear')}</button>
      </div>
      <small class="text-muted">${t('accountForm.valuesHint')}</small>
      <div id="ea-rows" class="stack-xs">
        ${years.map(y => `
          <div class="inline-row account-value-row" data-year="${y}">
            <span class="font-semibold tabular-nums">${y}${acc.valueMonths?.[y] != null ? ` <small class="text-muted">${t('months.short')[acc.valueMonths[y]]}</small>` : ''}</span>
            <input type="number" step="0.01" class="ea-value" placeholder="—" value="${acc.values?.[y] ?? ''}" />
          </div>
        `).join('')}
      </div>
    </div>
    <div class="form-error text-xs text-error"></div>
    <button type="submit" class="btn btn-primary">${t('common.save')}</button>
  `;

  form.querySelector('.manage-asset-classes-link').addEventListener('click', openAssetClassesModal);
  form.querySelector('#ea-add-year').addEventListener('click', () => {
    const row = document.createElement('div');
    row.className = 'inline-row account-value-row new-year-row';
    row.innerHTML = `
      <input type="number" step="1" class="ea-year" placeholder="${t('accountForm.year')}" />
      <input type="number" step="0.01" class="ea-value" placeholder="0" />
    `;
    form.querySelector('#ea-rows').prepend(row);
    row.querySelector('.ea-year').focus();
  });

  bindForm(form, async () => {
    const values = {};
    for (const row of form.querySelectorAll('.account-value-row')) {
      const year = row.dataset.year ?? row.querySelector('.ea-year').value.trim();
      const raw = row.querySelector('.ea-value').value;
      if (!year) {
        if (raw.trim() !== '') throw new Error(t('accountForm.yearMissing'));
        continue;
      }
      const original = acc.values?.[year];
      const next = numberOrNull(raw);
      if (next !== (original ?? null)) values[year] = next;
    }
    const changes = {
      name: document.getElementById('ea-name').value.trim(),
      category: document.getElementById('ea-cat').value,
      assetClassId: numberOrNull(document.getElementById('ea-asset-class').value),
      values
    };
    await mutate(doc => store.updateAccount(doc, acc.id, changes));
    closeModal('create-modal');
    await refreshPortfolio();
  });
  openModal('create-modal');
  const focusInput = form.querySelector(`.account-value-row[data-year="${focusYear}"] .ea-value`);
  (focusInput || document.getElementById('ea-name')).focus();
}

const TAX_EXEMPTION_LIMIT = 1000;

/** Exemption orders of the current calendar year. */
function currentTaxExemptions() {
  const year = new Date().getFullYear();
  return (portfolio.taxExemptions || []).filter(f => Number(f.year) === year);
}

function openEditTaxExemptionModal() {
  document.getElementById('create-modal-title').textContent = t('taxExemption.title');
  const form = document.getElementById('create-form');
  const existing = currentTaxExemptions();
  const rowHtml = (f = {}) => `
    <div class="inline-row-3 exemption-row">
      <input type="text" class="exemption-bank" value="${escapeHtml(f.bank ?? '')}" placeholder="${t('taxExemption.bank')}" />
      <input type="number" step="1" min="0" class="exemption-amount" value="${f.amount ?? ''}" placeholder="0" />
      <button type="button" class="btn btn-icon remove-exemption-btn" title="${t('taxExemption.remove')}" aria-label="${t('taxExemption.remove')}">✕</button>
    </div>
  `;
  form.innerHTML = `
    <small class="text-muted">${t('taxExemption.hint', { limit: fmtEUR(TAX_EXEMPTION_LIMIT, 0) })}</small>
    <div class="inline-row-3 text-xs text-muted">
      <span>${t('taxExemption.bank')}</span><span>${t('taxExemption.amount')}</span><span></span>
    </div>
    <div id="exemption-rows" class="stack-xs">
      ${(existing.length ? existing : [{}]).map(rowHtml).join('')}
    </div>
    <div class="flex-between">
      <button type="button" id="add-exemption-btn" class="link-btn">${t('taxExemption.add')}</button>
      <span id="exemption-total" class="text-xs tabular-nums"></span>
    </div>
    <div class="form-error text-xs text-error"></div>
    <button type="submit" class="btn btn-primary">${t('common.save')}</button>
  `;

  const rowsEl = form.querySelector('#exemption-rows');
  const updateTotal = () => {
    const total = [...rowsEl.querySelectorAll('.exemption-amount')].reduce((s, i) => s + (Number(i.value) || 0), 0);
    const el = form.querySelector('#exemption-total');
    el.textContent = t('taxExemption.total', { total: fmtEUR(total, 0), limit: fmtEUR(TAX_EXEMPTION_LIMIT, 0) });
    el.className = `text-xs tabular-nums ${total > TAX_EXEMPTION_LIMIT ? 'text-error' : 'text-muted'}`;
  };
  rowsEl.addEventListener('input', updateTotal);
  rowsEl.addEventListener('click', (e) => {
    const btn = e.target.closest('.remove-exemption-btn');
    if (!btn) return;
    btn.closest('.exemption-row').remove();
    updateTotal();
  });
  form.querySelector('#add-exemption-btn').addEventListener('click', () => {
    rowsEl.insertAdjacentHTML('beforeend', rowHtml());
    rowsEl.lastElementChild.querySelector('.exemption-bank').focus();
  });
  updateTotal();

  bindForm(form, async () => {
    const year = new Date().getFullYear();
    const edited = [...form.querySelectorAll('.exemption-row')].map(r => ({
      bank: r.querySelector('.exemption-bank').value.trim(),
      amount: Number(r.querySelector('.exemption-amount').value || 0),
      year
    })).filter(x => x.bank);
    // Orders of other years are kept as they are
    const others = (portfolio.taxExemptions || []).filter(f => Number(f.year) !== year);
    const items = [...others, ...edited];
    await mutate(doc => store.setTaxExemptions(doc, items));
    closeModal('create-modal');
    renderActiveTab();
  });
  openModal('create-modal');
}

// Brokers live in their own modal so they can be managed from inside the holding form.
function openBrokersModal() {
  renderBrokersModal();
  openModal('brokers-modal');
}

function accountOptionsHtml(selectedId) {
  return [
    `<option value="">${t('brokers.noAccount')}</option>`,
    ...portfolio.accounts.map(a => `<option value="${a.id}" ${a.id === selectedId ? 'selected' : ''}>${escapeHtml(a.name)}</option>`)
  ].join('');
}

function renderBrokersModal(errorMessage = '') {
  const body = document.getElementById('brokers-body');
  const brokers = portfolio.brokers || [];
  const usage = (name) => portfolio.holdings.filter(h => h.broker === name).length;
  body.innerHTML = `
    <small class="text-muted">${t('brokers.hint')}</small>
    <div class="inline-row-4 text-xs text-muted">
      <span>${t('brokers.name')}</span><span>${t('brokers.linkedAccount')}</span><span></span><span></span>
    </div>
    ${brokers.length ? '' : `<p class="text-xs text-muted">${t('brokers.empty')}</p>`}
    ${brokers.map(b => `
      <div class="inline-row-4 broker-row" data-id="${b.id}">
        <input type="text" class="broker-name" value="${escapeHtml(b.name)}" />
        <select class="broker-account">${accountOptionsHtml(b.accountId)}</select>
        <button type="button" class="link-btn broker-save-btn">${t('common.save')}</button>
        <button type="button" class="link-btn link-danger broker-del-btn" ${usage(b.name) ? `disabled title="${escapeHtml(t('brokers.inUse', { count: usage(b.name) }))}"` : ''}>${t('common.delete')}</button>
      </div>
    `).join('')}
    <form id="broker-add-form" class="inline-row-4">
      <input type="text" id="broker-new-name" placeholder="${t('brokers.namePlaceholder')}" required />
      <select id="broker-new-account">${accountOptionsHtml(null)}</select>
      <button type="submit" class="link-btn">${t('brokers.add')}</button>
      <span></span>
    </form>
    <div class="form-error text-xs text-error">${escapeHtml(errorMessage)}</div>
  `;

  const run = async (request) => {
    try {
      await mutate(request);
      renderBrokersModal();
      refreshHoldingFormBrokers();
      renderActiveTab();
    } catch (err) {
      renderBrokersModal(err.message);
    }
  };

  body.querySelectorAll('.broker-row').forEach(row => {
    const id = row.dataset.id;
    row.querySelector('.broker-save-btn').addEventListener('click', () => {
      const changes = {
        name: row.querySelector('.broker-name').value.trim(),
        accountId: numberOrNull(row.querySelector('.broker-account').value)
      };
      run(doc => store.updateBroker(doc, id, changes));
    });
    row.querySelector('.broker-del-btn').addEventListener('click', () => run(doc => store.deleteBroker(doc, id)));
  });
  body.querySelector('#broker-add-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const broker = {
      name: document.getElementById('broker-new-name').value.trim(),
      accountId: numberOrNull(document.getElementById('broker-new-account').value)
    };
    run(doc => store.createBroker(doc, broker));
  });
}

/** Keep the broker dropdown of an open holding form in sync after broker changes. */
function refreshHoldingFormBrokers() {
  const select = document.getElementById('hf-broker');
  if (!select) return;
  const current = select.value;
  const stillExists = (portfolio.brokers || []).some(b => b.name === current);
  select.innerHTML = brokerOptionsHtml(stillExists ? current : '');
  // Pick a freshly created broker automatically if nothing was chosen yet.
  if (!current && portfolio.brokers?.length === 1) select.value = portfolio.brokers[0].name;
  const hint = document.getElementById('hf-broker-hint');
  if (hint) hint.textContent = (portfolio.brokers || []).length ? '' : t('holdingForm.noBrokersHint');
}

// Tools modal
document.getElementById('open-tools-btn').addEventListener('click', () => {
  closeDeleteConfirm();
  openModal('tools-modal');
});
// Export and import run in the browser: the decrypted portfolio never goes to the server.
document.getElementById('export-json-btn').addEventListener('click', () => {
  const json = JSON.stringify(store.toView(saved.doc), null, 2);
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `wealth-deck-${currentUser.username}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

async function importPortfolioText(text) {
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw codedError('IMPORT_FAILED');
  }
  const doc = store.importPortfolio(payload);
  store.ensureAssetClasses(doc, t('assetClasses.defaults'));
  await replacePortfolio(doc);
}

async function loadSamplePortfolio() {
  await runAndReport(async () => {
    const res = await fetch('/samples/sample-portfolio.json');
    if (!res.ok) throw codedError('IMPORT_FAILED');
    await importPortfolioText(await res.text());
    closeModal('tools-modal');
    await refreshPortfolio();
  });
}

document.getElementById('import-seed-btn').addEventListener('click', loadSamplePortfolio);
document.getElementById('import-json-file').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  e.target.value = '';
  await runAndReport(async () => {
    await importPortfolioText(await file.text());
    closeModal('tools-modal');
    await refreshPortfolio();
  });
});

// =========================================================================
// BROKER CSV IMPORT (#11): parsed in the browser, stored as transactions
// =========================================================================
const numberLocale = () => LANGUAGES[getLanguage()].locale;
const fmtShares = (n) => (n == null || Number.isNaN(n)
  ? '—'
  : new Intl.NumberFormat(numberLocale(), { maximumFractionDigits: 6 }).format(n));
const fmtIsoDate = (iso) => new Intl.DateTimeFormat(numberLocale(), { timeZone: 'UTC' })
  .format(new Date(`${iso}T00:00:00Z`));

/** Change from the first to the last value of a sparkline, for sorting the trend column. */
function sparkChange(spark) {
  if (!Array.isArray(spark) || spark.length < 2 || !(spark[0] > 0)) return null;
  return spark[spark.length - 1] / spark[0] - 1;
}

/** Link to a holding's imported transactions (#11), only when it has some. */
function transactionsLinkHtml(holding) {
  if (!holding.transactionCount) return '';
  return `<button type="button" class="link-btn show-transactions-btn" data-id="${holding.id}"
    title="${escapeHtml(t('transactions.showTitle', { count: holding.transactionCount }))}">${t('holdings.transactions')}</button>`;
}

let csvImport = null;

/** Broker matching the export's bank (case-insensitive), else the bank's name. */
function defaultImportBroker(format) {
  const wanted = CSV_FORMATS[format].defaultBroker;
  const existing = (portfolio.brokers || []).find(b => b.name.toLowerCase() === wanted.toLowerCase());
  return existing ? existing.name : wanted;
}

function holdingOptionsHtml(selectedId) {
  const holdings = [...portfolio.holdings].sort((a, b) => a.name.localeCompare(b.name));
  return [
    `<option value="new" ${selectedId == null ? 'selected' : ''}>${t('csvImport.newHolding')}</option>`,
    ...holdings.map(h => {
      const label = [h.name, h.wkn || h.isin, h.broker].filter(Boolean).join(' · ');
      return `<option value="${h.id}" ${h.id === selectedId ? 'selected' : ''}>${escapeHtml(label)}</option>`;
    })
  ].join('');
}

function renderCsvImport() {
  const { parsed, broker, assignments } = csvImport;
  const plan = store.planTransactionImport(saved.doc, {
    source: parsed.format, broker, transactions: parsed.transactions
  });
  csvImport.plan = plan;
  document.getElementById('csv-import-subtitle').textContent = t('csvImport.detected', {
    format: CSV_FORMATS[parsed.format].label, count: parsed.transactions.length
  });
  const body = document.getElementById('csv-import-body');
  body.innerHTML = `
    <small class="text-muted">${t('csvImport.privacy')}</small>
    ${parsed.skipped.length ? `<div class="text-xs text-muted">${t('csvImport.skipped', { count: parsed.skipped.length })}</div>` : ''}
    <label class="field">
      <span>${t('csvImport.broker')}</span>
      <input type="text" id="csv-broker" list="csv-broker-list" value="${escapeHtml(broker)}" required />
      <datalist id="csv-broker-list">${(portfolio.brokers || []).map(b => `<option value="${escapeHtml(b.name)}"></option>`).join('')}</datalist>
      <small class="text-muted">${t('csvImport.brokerHint')}</small>
    </label>
    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th>${t('csvImport.colSecurity')}</th>
            <th class="num">${t('csvImport.colOrders')}</th>
            <th class="num">${t('csvImport.colShares')}</th>
            <th>${t('csvImport.colTarget')}</th>
          </tr>
        </thead>
        <tbody>
          ${plan.securities.map(sec => {
            const chosen = sec.key in assignments ? assignments[sec.key] : sec.holdingId;
            return `
              <tr>
                <td>
                  <div class="font-semibold">${escapeHtml(sec.name)}</div>
                  <div class="text-xs font-mono text-muted">${escapeHtml([sec.isin, sec.wkn].filter(Boolean).join(' · '))}</div>
                </td>
                <td class="num tabular-nums">${sec.newCount}${sec.count !== sec.newCount ? ` <span class="text-muted">/ ${sec.count}</span>` : ''}</td>
                <td class="num tabular-nums">${fmtShares(sec.netShares)}</td>
                <td>${sec.newCount
                  ? `<select class="csv-target input-sm" data-key="${escapeHtml(sec.key)}">${holdingOptionsHtml(chosen)}</select>`
                  : `<span class="text-muted text-xs">${t('csvImport.alreadyImported')}</span>`}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    </div>
    <label class="check-row">
      <input type="checkbox" id="csv-sync-contributions" ${csvImport.syncContributions ? 'checked' : ''} />
      <span>${t('csvImport.syncContributions')}</span>
    </label>
    <small class="text-muted">${t('csvImport.syncContributionsHint')}</small>
    <div class="text-xs font-semibold">${plan.newCount
      ? t('csvImport.summary', { new: plan.newCount, duplicates: plan.duplicateCount })
      : t('csvImport.nothingNew')}</div>
  `;
  document.getElementById('csv-import-btn').disabled = plan.newCount === 0;

  body.querySelector('#csv-broker').addEventListener('change', (e) => {
    csvImport.broker = e.target.value.trim();
    renderCsvImport();
  });
  body.querySelectorAll('.csv-target').forEach(sel => {
    sel.addEventListener('change', () => {
      csvImport.assignments[sel.dataset.key] = sel.value === 'new' ? null : Number(sel.value);
    });
  });
  body.querySelector('#csv-sync-contributions').addEventListener('change', (e) => {
    csvImport.syncContributions = e.target.checked;
  });
}

document.getElementById('import-csv-file').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  e.target.value = '';
  await runAndReport(async () => {
    const parsed = parseBrokerCsv(decodeCsvBytes(await file.arrayBuffer()));
    csvImport = { parsed, broker: defaultImportBroker(parsed.format), assignments: {}, syncContributions: true };
    document.getElementById('csv-import-error').textContent = '';
    renderCsvImport();
    closeModal('tools-modal');
    openModal('csv-import-modal');
  });
});

document.getElementById('csv-import-btn').addEventListener('click', async () => {
  if (!csvImport) return;
  const errEl = document.getElementById('csv-import-error');
  errEl.textContent = '';
  const { parsed, broker, syncContributions } = csvImport;
  // Untouched rows keep the suggestion; null means "new holding".
  const assignments = {};
  for (const [key, value] of Object.entries(csvImport.assignments)) assignments[key] = value ?? 'new';
  try {
    const result = await mutate(doc => store.importTransactions(doc, {
      source: parsed.format, broker, transactions: parsed.transactions, assignments, syncContributions
    }));
    csvImport = null;
    closeModal('csv-import-modal');
    await refreshPortfolio();
    window.alert(t('csvImport.done', {
      added: result.added, duplicates: result.duplicates, holdings: result.createdHoldings
    }));
  } catch (err) {
    errEl.textContent = err.message;
  }
});

function openTransactionsModal(holdingId) {
  renderTransactionsModal(holdingId);
  openModal('transactions-modal');
}

function renderTransactionsModal(holdingId) {
  const holding = portfolio.holdings.find(h => h.id === holdingId);
  if (!holding) {
    closeModal('transactions-modal');
    return;
  }
  const rows = portfolio.transactions.filter(tx => tx.holdingId === holdingId);
  document.getElementById('transactions-title').textContent = t('transactions.title', { name: holding.name });
  const body = document.getElementById('transactions-body');
  body.innerHTML = `
    <div class="text-xs text-muted">${t('transactions.sharesHeld', { shares: fmtShares(holding.shares) })}</div>
    ${rows.length ? `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>${t('transactions.colDate')}</th>
              <th>${t('transactions.colType')}</th>
              <th class="num">${t('transactions.colShares')}</th>
              <th class="num">${t('transactions.colPrice')}</th>
              <th class="num">${t('transactions.colAmount')}</th>
              <th>${t('transactions.colOrderNo')}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${rows.map(tx => `
              <tr>
                <td class="tabular-nums">${fmtIsoDate(tx.date)}</td>
                <td>${t(`transactions.types.${tx.type}`)}</td>
                <td class="num tabular-nums">${tx.type === 'dividend' ? '—' : fmtShares(tx.type === 'sell' ? -tx.shares : tx.shares)}</td>
                <td class="num tabular-nums">${tx.price != null ? escapeHtml(`${fmtShares(tx.price)} ${tx.currency}`) : '—'}</td>
                <td class="num tabular-nums">${tx.amount != null ? (tx.currency === 'EUR' ? fmtEUR(tx.amount) : escapeHtml(`${fmtShares(tx.amount)} ${tx.currency}`)) : '—'}</td>
                <td class="font-mono text-xs text-muted">${escapeHtml(tx.orderNo)}</td>
                <td class="num"><button type="button" class="link-btn link-danger del-transaction-btn" data-id="${tx.id}">${t('common.delete')}</button></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    ` : `<p class="text-xs text-muted">${t('transactions.empty')}</p>`}
  `;
  body.querySelectorAll('.del-transaction-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!window.confirm(t('transactions.confirmDelete'))) return;
      await runAndReport(() => mutate(doc => store.deleteTransaction(doc, btn.dataset.id)));
      renderTransactionsModal(holdingId);
      renderActiveTab();
    });
  });
}

document.getElementById('pw-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = document.getElementById('pw-msg');
  try {
    await api('/api/auth/password', {
      method: 'POST',
      body: JSON.stringify({
        currentPassword: document.getElementById('pw-current').value,
        newPassword: document.getElementById('pw-new').value
      })
    });
    msg.textContent = t('tools.passwordChanged');
    msg.className = 'text-xs text-pos';
    e.target.reset();
  } catch (err) {
    msg.textContent = err.message;
    msg.className = 'text-xs text-error';
  }
});

// =========================================================================
// TWO-FACTOR LOGIN (#76)
// =========================================================================

const mfaAvailable = () => authMethods().local && currentUser?.has_password !== false;

function setMfaMessage(text, kind = 'error') {
  const msg = document.getElementById('mfa-msg');
  msg.textContent = text || '';
  msg.className = `text-xs ${text ? (kind === 'ok' ? 'text-pos' : 'text-error') : ''}`;
}

/** Shows one of the MFA forms and hides the others. */
function showMfaPart(id) {
  for (const part of ['mfa-start-form', 'mfa-setup-form', 'mfa-codes-box', 'mfa-manage-form']) {
    const el = document.getElementById(part);
    el.classList.toggle('hidden', part !== id);
    if (el.tagName === 'FORM') el.reset();
  }
}

async function resetMfaBox() {
  const box = document.getElementById('mfa-box');
  box.classList.toggle('hidden', !mfaAvailable());
  if (!mfaAvailable()) return;
  setMfaMessage('');
  const status = document.getElementById('mfa-status');
  if (!currentUser.mfa_enabled) {
    status.textContent = t('mfa.statusOff');
    showMfaPart('mfa-start-form');
    return;
  }
  showMfaPart('mfa-manage-form');
  status.textContent = t('mfa.statusOn');
  try {
    const info = await api('/api/auth/mfa');
    status.textContent = t('mfa.statusOnCodes', { count: info.recoveryCodesLeft });
  } catch {
    // The status line without the count is fine.
  }
}

function showRecoveryCodes(codes) {
  document.getElementById('mfa-codes').innerHTML = codes.map(c => `<li>${escapeHtml(c)}</li>`).join('');
  showMfaPart('mfa-codes-box');
  document.getElementById('mfa-codes-download').onclick = () => {
    const text = `${t('mfa.fileHeader', { username: currentUser.username })}\n\n${codes.join('\n')}\n`;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `wealth-deck-recovery-codes-${currentUser.username}.txt`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
}

document.getElementById('open-tools-btn').addEventListener('click', () => resetMfaBox());

document.getElementById('mfa-start-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  setMfaMessage('');
  try {
    const setup = await api('/api/auth/mfa/setup', {
      method: 'POST',
      body: JSON.stringify({ password: document.getElementById('mfa-start-password').value })
    });
    showMfaPart('mfa-setup-form');
    document.getElementById('mfa-qr').src = `data:image/svg+xml;base64,${btoa(setup.qrSvg)}`;
    document.getElementById('mfa-qr').alt = t('mfa.qrAlt');
    document.getElementById('mfa-secret').textContent = setup.secret.replace(/(.{4})/g, '$1 ').trim();
    document.getElementById('mfa-setup-code').focus();
  } catch (err) {
    setMfaMessage(errorMessage(err));
  }
});

document.getElementById('mfa-setup-cancel').addEventListener('click', () => resetMfaBox());

document.getElementById('mfa-setup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  setMfaMessage('');
  try {
    const res = await api('/api/auth/mfa/enable', {
      method: 'POST',
      body: JSON.stringify({ code: document.getElementById('mfa-setup-code').value.trim() })
    });
    currentUser.mfa_enabled = true;
    document.getElementById('mfa-status').textContent = t('mfa.statusOn');
    setMfaMessage(t('mfa.enabled'), 'ok');
    showRecoveryCodes(res.recoveryCodes);
  } catch (err) {
    setMfaMessage(errorMessage(err));
  }
});

document.getElementById('mfa-codes-done').addEventListener('click', () => resetMfaBox());

document.getElementById('mfa-manage-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  setMfaMessage('');
  const action = e.submitter?.dataset.mfaAction;
  if (action === 'disable' && !window.confirm(t('mfa.disableConfirm'))) return;
  const body = JSON.stringify({
    password: document.getElementById('mfa-manage-password').value,
    code: document.getElementById('mfa-manage-code').value.trim()
  });
  try {
    if (action === 'renew') {
      const res = await api('/api/auth/mfa/recovery-codes', { method: 'POST', body });
      setMfaMessage(t('mfa.codesRenewed'), 'ok');
      showRecoveryCodes(res.recoveryCodes);
    } else {
      await api('/api/auth/mfa/disable', { method: 'POST', body });
      currentUser.mfa_enabled = false;
      await resetMfaBox();
      setMfaMessage(t('mfa.disabled'), 'ok');
    }
  } catch (err) {
    setMfaMessage(errorMessage(err));
  }
});

// Ends every session of this user, also on other devices (#36).
document.getElementById('logout-all-btn').addEventListener('click', async () => {
  const msg = document.getElementById('sessions-msg');
  msg.textContent = '';
  try {
    await api('/api/auth/logout-all', { method: 'POST' });
    currentUser = null;
    portfolio = null;
    forgetPortfolio();
    await bootstrap();
  } catch (err) {
    msg.textContent = errorMessage(err);
    msg.className = 'text-xs text-error';
  }
});

// =========================================================================
// DELETE DATA / DELETE ACCOUNT (#41)
// =========================================================================

let pendingDeletion = null; // 'data' | 'account'

function needsPasswordForDeletion() {
  return authMethods().local && currentUser?.has_password !== false;
}

function openDeleteConfirm(kind) {
  pendingDeletion = kind;
  const form = document.getElementById('delete-confirm-form');
  form.reset();
  document.getElementById('delete-confirm-msg').textContent = '';
  document.getElementById('delete-confirm-text').textContent =
    t(kind === 'account' ? 'deletion.accountConfirmText' : 'deletion.dataConfirmText');
  document.getElementById('delete-confirm-username-label').textContent =
    t('deletion.typeUsername', { username: currentUser.username });
  document.getElementById('delete-confirm-submit').textContent =
    t(kind === 'account' ? 'deletion.confirmAccount' : 'deletion.confirmData');
  const passwordInput = document.getElementById('delete-confirm-password');
  passwordInput.classList.toggle('hidden', !needsPasswordForDeletion());
  passwordInput.required = needsPasswordForDeletion();
  form.classList.remove('hidden');
  document.getElementById('delete-confirm-username').focus();
}

function closeDeleteConfirm() {
  pendingDeletion = null;
  const form = document.getElementById('delete-confirm-form');
  form.reset();
  form.classList.add('hidden');
}

document.getElementById('delete-data-btn').addEventListener('click', () => openDeleteConfirm('data'));
document.getElementById('delete-account-btn').addEventListener('click', () => openDeleteConfirm('account'));
document.getElementById('delete-confirm-cancel').addEventListener('click', closeDeleteConfirm);

document.getElementById('delete-confirm-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const kind = pendingDeletion;
  if (!kind) return;
  const msg = document.getElementById('delete-confirm-msg');
  const username = document.getElementById('delete-confirm-username').value.trim();
  if (username.toLowerCase() !== currentUser.username.toLowerCase()) {
    msg.textContent = t('errors.CONFIRMATION_REQUIRED');
    msg.className = 'text-xs text-error';
    return;
  }
  const button = document.getElementById('delete-confirm-submit');
  button.disabled = true;
  try {
    await api(kind === 'account' ? '/api/account' : '/api/account/data', {
      method: 'DELETE',
      body: JSON.stringify({
        confirmUsername: username,
        password: needsPasswordForDeletion() ? document.getElementById('delete-confirm-password').value : undefined
      })
    });
    const userId = currentUser.id;
    forgetChartUser(userId);
    closeDeleteConfirm();
    closeModal('tools-modal');
    portfolio = null;
    forgetPortfolio();
    if (kind === 'account') {
      currentUser = null;
      await bootstrap();
    } else {
      await enterApp();
      window.alert(t('deletion.dataDeleted'));
    }
  } catch (err) {
    msg.textContent = errorMessage(err);
    msg.className = 'text-xs text-error';
  } finally {
    button.disabled = false;
  }
});

initLanguage();
initLanguageSelects();
initTheme();
bootstrap();
