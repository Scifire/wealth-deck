/**
 * Client-side portfolio model (#3).
 *
 * The portfolio lives encrypted on the server, so all domain logic that used
 * to run as SQL in src/routes/portfolio.js runs here, on a plain document that
 * is encrypted as a whole. Operations mutate the document they are given and
 * throw a StoreError (with the same error codes the API used) on invalid input;
 * callers work on a copy so a failed operation leaves nothing half-changed.
 *
 * Stored document:
 *   { format, version, nextId,
 *     accounts:      [{ id, name, category, assetClassId, monthlyValues: { year: [12 × number|null] } }],
 *     taxExemptions: [{ id, year, bank, amount }],
 *     brokers:       [{ id, name, accountId }],
 *     holdings:      [{ id, name, wkn, isin, type, taxType, assetClassId, broker, defaultSavingsPlan, active, note }],
 *
 *     assetClasses:  [{ id, name }]
 *
 * Asset classes (#74) are a list the user manages. An account or holding refers to
 * one by id (null = not assigned; a holding without one counts with its account's
 * class). A document without the list gets default classes from ensureAssetClasses().
 *     monthly:       { year: { holdingId: { startInv, values: [12], contributions: [12] } } },
 *     transactions:  [{ id, holdingId, date, type, shares, price, currency, amount, fees, taxes,
 *                       orderNo, source }],
 *     etfData:       { [isin or 'holding-<id>']: look-through snapshot (see etf-lookthrough.js) },
 *     layouts:       { [tab]: tile layout of the tab (see tile-layout.js) },
 *     distributions: [{ id, date, kind, holdingId, accountId, amount, tax, note }],
 *     baseRates:     { [year]: Basiszins in percent, overriding the built-in table } }
 *
 * Distributions (#91) are dividends, fund distributions and interest, booked on a
 * holding or on an account (exactly one of holdingId / accountId). `amount` is the
 * gross amount, `tax` the tax withheld (optional). `taxType` of a holding (null =
 * derived from its type) decides the partial exemption (see tax.js).
 *
 * Transactions (#11) are buys, sells and dividends, usually imported from broker
 * CSV exports. The share count of a holding is the sum of its transactions.
 *
 * toView() turns it into the shape the UI and calculations.js use (unchanged
 * from the former GET /api/portfolio response), which is also the export format.
 */

import { isValidIsin, wknFromIsin } from './broker-csv.js';
import { etfDataKey, mergeSnapshot, sanitizeEtfSnapshot } from './etf-lookthrough.js';
import { LAYOUT_TABS, sanitizeLayouts, sanitizeTabLayout } from './tile-layout.js';
import { getHoldingValueAt, investedCapitalAtYearEnd } from './calculations.js';
import { TAX_TYPES } from './tax.js';

export const DOC_FORMAT = 'wealth-deck-portfolio';
export const DOC_VERSION = 1;
export const ACCOUNT_CATEGORIES = ['available', 'unavailable'];
export const HOLDING_TYPES = ['ETF', 'Stock', 'Fund', 'Other'];
export const TRANSACTION_TYPES = ['buy', 'sell', 'dividend'];
export const DISTRIBUTION_KINDS = ['dividend', 'distribution', 'interest'];

const MIN_YEAR = 1990;
const MAX_YEAR = 2100;

export class StoreError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const isBlank = (v) => v === null || v === undefined || v === '';
const isValidYear = (y) => Number.isInteger(y) && y >= MIN_YEAR && y <= MAX_YEAR;
const isValidMonth = (month) => month !== null && month !== '' && Number.isInteger(Number(month))
  && Number(month) >= 0 && Number(month) <= 11;
const round2 = (n) => Math.round(n * 100) / 100;
const sameName = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

/** Parse an optional number; undefined for blank input, throws on garbage. */
function parseOptionalNumber(value, code, message) {
  if (isBlank(value)) return undefined;
  const num = Number(value);
  if (!Number.isFinite(num)) throw new StoreError(code, message);
  return num;
}

const newId = (doc) => doc.nextId++;
const emptySlot = (startInv = 0) => ({ startInv, values: Array(12).fill(null), contributions: Array(12).fill(0) });

export function emptyDoc() {
  return {
    format: DOC_FORMAT,
    version: DOC_VERSION,
    nextId: 1,
    accounts: [],
    taxExemptions: [],
    brokers: [],
    holdings: [],
    monthly: {},
    transactions: [],
    etfData: {},
    layouts: {},
    distributions: [],
    baseRates: {},
  };
}

function findHolding(doc, id) {
  const holding = doc.holdings.find(h => h.id === Number(id));
  if (!holding) throw new StoreError('HOLDING_NOT_FOUND', 'Holding not found.');
  return holding;
}

function findAccount(doc, id) {
  const account = doc.accounts.find(a => a.id === Number(id));
  if (!account) throw new StoreError('ACCOUNT_NOT_FOUND', 'Account not found.');
  return account;
}

function findBroker(doc, id) {
  const broker = doc.brokers.find(b => b.id === Number(id));
  if (!broker) throw new StoreError('BROKER_NOT_FOUND', 'Broker not found.');
  return broker;
}

// ---------------------------------------------------------------------------
// View (UI / export shape)
// ---------------------------------------------------------------------------
export function toView(doc, now = new Date()) {
  const yearsSet = new Set([now.getFullYear()]);

  const accounts = doc.accounts.map(a => {
    const values = {};
    const valueMonths = {};
    const monthlyValues = {};
    for (const [year, months] of Object.entries(a.monthlyValues || {})) {
      if (!months.some(v => v != null)) continue;
      yearsSet.add(Number(year));
      monthlyValues[year] = [...months];
      for (let m = 11; m >= 0; m--) {
        if (months[m] != null) {
          values[year] = months[m];
          valueMonths[year] = m;
          break;
        }
      }
    }
    return { id: a.id, name: a.name, category: a.category, assetClassId: a.assetClassId ?? null, values, valueMonths, monthlyValues };
  });

  const brokers = [...doc.brokers]
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
    .map(b => ({ id: b.id, name: b.name, accountId: b.accountId ?? null }));

  const monthly = {};
  for (const [year, slots] of Object.entries(doc.monthly)) {
    monthly[year] = {};
    for (const [hid, slot] of Object.entries(slots)) {
      monthly[year][hid] = { startInv: slot.startInv, values: [...slot.values], contributions: [...slot.contributions] };
    }
  }

  return {
    years: [...yearsSet].sort((a, b) => a - b),
    accounts,
    taxExemptions: doc.taxExemptions.map(f => ({ ...f })),
    brokers,
    assetClasses: (doc.assetClasses || []).map(c => ({ id: c.id, name: c.name })),
    holdings: doc.holdings.map(h => ({
      ...h,
      isin: h.isin || '',
      taxType: h.taxType ?? null,
      shares: shareCount(doc, h.id),
      transactionCount: doc.transactions.filter(tx => tx.holdingId === h.id).length
    })),
    monthly,
    transactions: [...doc.transactions]
      .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id)
      .map(tx => ({ ...tx })),
    etfData: structuredClone(doc.etfData || {}),
    layouts: structuredClone(doc.layouts || {}),
    distributions: [...(doc.distributions || [])]
      .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id)
      .map(d => ({ ...d })),
    baseRates: { ...(doc.baseRates || {}) }
  };
}

// ---------------------------------------------------------------------------
// Account balances
// ---------------------------------------------------------------------------

/** Month for a balance given only a year: current month this year, else December. */
export function defaultAccountMonth(year, now = new Date()) {
  return Number(year) === now.getFullYear() ? now.getMonth() : 11;
}

/**
 * Month a balance given only a year is stored in. In the running year it is the
 * current month, so earlier months keep their balance (#72); in other years it
 * is the latest month already stored (the one shown), else December.
 */
function resolveAccountMonth(account, year, now = new Date()) {
  if (Number(year) === now.getFullYear()) return now.getMonth();
  const months = account.monthlyValues[year];
  if (months) {
    for (let m = 11; m >= 0; m--) if (months[m] != null) return m;
  }
  return defaultAccountMonth(year, now);
}

function setAccountValue(account, year, month, value) {
  if (!account.monthlyValues[year]) account.monthlyValues[year] = Array(12).fill(null);
  account.monthlyValues[year][month] = value;
}

function clearAccountValue(account, year, month) {
  const months = account.monthlyValues[year];
  if (!months) return;
  if (month === undefined) {
    delete account.monthlyValues[year];
    return;
  }
  months[month] = null;
  if (!months.some(v => v != null)) delete account.monthlyValues[year];
}

// ---------------------------------------------------------------------------
// Monthly entries
// ---------------------------------------------------------------------------


/** Years that have a slot for this holding, ascending. */
function holdingYears(doc, key) {
  return Object.keys(doc.monthly)
    .map(Number)
    .filter(y => doc.monthly[y]?.[key])
    .sort((a, b) => a - b);
}

/**
 * Start investment of a new slot in `year`: start investment plus contributions
 * of the latest earlier year that has a slot (years without entries are skipped).
 */
function derivedStartInv(doc, key, year) {
  const earlier = holdingYears(doc, key).filter(y => y < year);
  if (!earlier.length) return 0;
  const prev = doc.monthly[earlier[earlier.length - 1]][key];
  return round2(investedCapitalAtYearEnd(prev));
}

/** Recompute the cumulative start investment of all later years, also across gaps. */
function propagateStartInv(doc, holdingId, fromYear) {
  const key = String(holdingId);
  const years = holdingYears(doc, key).filter(y => y >= fromYear);
  for (let i = 0; i < years.length - 1; i++) {
    const slot = doc.monthly[years[i]][key];
    doc.monthly[years[i + 1]][key].startInv = round2(investedCapitalAtYearEnd(slot));
  }
}

/**
 * Repair documents saved before gaps were handled: a slot that follows a year
 * without a slot got a start investment of 0, losing the earlier contributions.
 * Only such slots are fixed (and the years after them); other values stay as stored.
 */
export function repairStartInvGaps(doc) {
  let repaired = 0;
  for (const holding of doc.holdings) {
    const key = String(holding.id);
    const years = holdingYears(doc, key);
    for (let i = 1; i < years.length; i++) {
      const slot = doc.monthly[years[i]][key];
      if (years[i] === years[i - 1] + 1 || Number(slot.startInv || 0) !== 0) continue;
      const expected = derivedStartInv(doc, key, years[i]);
      if (expected === 0) continue;
      slot.startInv = expected;
      propagateStartInv(doc, holding.id, years[i]);
      repaired++;
    }
  }
  return repaired;
}

/**
 * Save one month: holding values/contributions, account balances, and
 * optionally the broker totals into the accounts linked to each broker.
 */
/**
 * Save the values of one month. Only the holdings listed in `entries` are written,
 * so a month can be filled in several steps (#63). `archiveSold` archives holdings
 * saved with value 0 (sold).
 */
export function saveMonth(doc, { year, month, entries = [], accounts = [], syncBrokerageAccounts = false, archiveSold = false } = {}) {
  const y = Number(year);
  const m = Number(month);
  if (!Number.isInteger(y) || y < MIN_YEAR || y > MAX_YEAR) throw new StoreError('INVALID_YEAR', 'Invalid year.');
  if (!Number.isInteger(m) || m < 0 || m > 11) throw new StoreError('INVALID_MONTH', 'Invalid month (0–11).');

  for (const item of entries) {
    const holding = doc.holdings.find(h => h.id === Number(item.holdingId));
    if (!holding) continue;
    const val = isBlank(item.value) ? null : Number(item.value);
    const contribution = Number(item.contribution || 0);
    if ((val !== null && !Number.isFinite(val)) || !Number.isFinite(contribution)) {
      throw new StoreError('INVALID_HOLDING_VALUE', 'Invalid number in holding entry.');
    }

    const key = String(holding.id);
    if (!doc.monthly[y]) doc.monthly[y] = {};
    if (!doc.monthly[y][key]) {
      // Derive the start investment from the latest earlier year
      doc.monthly[y][key] = emptySlot(derivedStartInv(doc, key, y));
    }
    doc.monthly[y][key].values[m] = val;
    doc.monthly[y][key].contributions[m] = contribution;
    propagateStartInv(doc, holding.id, y);
    if (archiveSold && val === 0) holding.active = false;
  }

  for (const item of Array.isArray(accounts) ? accounts : []) {
    const account = doc.accounts.find(a => a.id === Number(item.accountId));
    if (!account || isBlank(item.value)) continue;
    const num = Number(item.value);
    if (!Number.isFinite(num)) throw new StoreError('INVALID_ACCOUNT_VALUE', 'Invalid account balance.');
    setAccountValue(account, y, m, num);
  }

  if (syncBrokerageAccounts) {
    const totals = new Map();
    for (const holding of doc.holdings) {
      if (!holding.active) continue;
      const broker = doc.brokers.find(b => sameName(b.name, holding.broker));
      if (broker?.accountId == null) continue;
      // A holding left blank this month counts with its latest earlier value
      const value = getHoldingValueAt(doc, String(holding.id), y, m)?.value;
      if (value == null) continue;
      totals.set(broker.accountId, (totals.get(broker.accountId) || 0) + value);
    }
    for (const [accountId, total] of totals) {
      const account = doc.accounts.find(a => a.id === accountId);
      if (account) setAccountValue(account, y, m, round2(total));
    }
  }
}

// ---------------------------------------------------------------------------
// Holdings
// ---------------------------------------------------------------------------

/** Resolve a broker name (case-insensitive) to its stored spelling; blank = none. */
function resolveBrokerName(doc, broker) {
  const clean = String(broker ?? '').trim();
  if (!clean) return '';
  const found = doc.brokers.find(b => sameName(b.name, clean));
  if (!found) throw new StoreError('UNKNOWN_BROKER', 'Unknown broker. Create it first.');
  return found.name;
}

// isValidIsin lives next to the other identifier helpers; re-exported for callers of the store.
export { isValidIsin };

/**
 * Normalize the identifiers of a holding: an ISIN typed into the WKN field moves to
 * the ISIN field (#31), a German ISIN yields its WKN, and the ISIN must be valid.
 */
function normalizeIdentifiers(wkn, isin, { validateIsin = true } = {}) {
  let cleanWkn = String(wkn ?? '').trim();
  let cleanIsin = String(isin ?? '').trim().toUpperCase();
  if (isValidIsin(cleanWkn)) {
    const moved = cleanWkn.toUpperCase();
    if (!cleanIsin) cleanIsin = moved;
    cleanWkn = cleanIsin === moved ? wknFromIsin(moved) : '';
  }
  if (validateIsin && cleanIsin && !isValidIsin(cleanIsin)) throw new StoreError('INVALID_ISIN', 'Invalid ISIN.');
  if (!cleanWkn && cleanIsin) cleanWkn = wknFromIsin(cleanIsin);
  return { wkn: cleanWkn, isin: cleanIsin };
}

/**
 * Create a holding; returns its id. `validateIsin: false` keeps identifiers from a bank
 * export as they are, so an import never fails on an ISIN the bank delivered.
 */
export function createHolding(doc, { name, wkn = '', isin = '', type = 'ETF', taxType = null, assetClassId = null, broker = '', defaultSavingsPlan, startInv, year } = {}, { validateIsin = true } = {}) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new StoreError('NAME_REQUIRED', 'Name is required.');
  const targetYear = isBlank(year) ? new Date().getFullYear() : Number(year);
  if (!isValidYear(targetYear)) throw new StoreError('INVALID_YEAR', 'Invalid year.');
  const brokerName = resolveBrokerName(doc, broker);
  const savingsPlan = parseOptionalNumber(defaultSavingsPlan, 'INVALID_NUMBER', 'Invalid number.') ?? 0;
  const startAmount = parseOptionalNumber(startInv, 'INVALID_NUMBER', 'Invalid number.') ?? 0;
  const ids = normalizeIdentifiers(wkn, isin, { validateIsin });

  const id = newId(doc);
  doc.holdings.push({
    id,
    name: cleanName,
    wkn: ids.wkn,
    isin: ids.isin,
    type: HOLDING_TYPES.includes(type) ? type : 'ETF',
    taxType: cleanTaxType(taxType),
    assetClassId: resolveAssetClassId(doc, assetClassId),
    broker: brokerName,
    defaultSavingsPlan: savingsPlan,
    active: true,
    note: ''
  });
  if (!doc.monthly[targetYear]) doc.monthly[targetYear] = {};
  doc.monthly[targetYear][String(id)] = emptySlot(startAmount);
  return id;
}

/** A known tax type, else null (= derived from the holding type). */
function cleanTaxType(taxType) {
  return Object.hasOwn(TAX_TYPES, taxType ?? '') ? taxType : null;
}

export function updateHolding(doc, id, { name, wkn, isin, type, taxType, assetClassId, broker, defaultSavingsPlan, active, note } = {}) {
  const holding = findHolding(doc, id);
  if (name !== undefined && !String(name).trim()) throw new StoreError('NAME_REQUIRED', 'Name is required.');
  const brokerName = broker !== undefined ? resolveBrokerName(doc, broker) : holding.broker;
  const savingsPlan = defaultSavingsPlan !== undefined
    ? parseOptionalNumber(defaultSavingsPlan, 'INVALID_NUMBER', 'Invalid number.') ?? 0
    : holding.defaultSavingsPlan;
  const ids = (wkn !== undefined || isin !== undefined)
    // Only a changed ISIN is validated, so an unchanged one from a bank import never blocks an edit
    ? normalizeIdentifiers(wkn ?? holding.wkn, isin ?? holding.isin, {
      validateIsin: String(isin ?? holding.isin).trim().toUpperCase() !== holding.isin
    })
    : null;

  if (name !== undefined) holding.name = String(name).trim();
  if (ids) {
    const oldKey = etfDataKey(holding);
    holding.wkn = ids.wkn;
    holding.isin = ids.isin;
    moveEtfData(doc, oldKey, etfDataKey(holding));
  }
  if (type && HOLDING_TYPES.includes(type)) holding.type = type;
  if (taxType !== undefined) holding.taxType = cleanTaxType(taxType);
  if (assetClassId !== undefined) holding.assetClassId = resolveAssetClassId(doc, assetClassId);
  holding.broker = brokerName;
  holding.defaultSavingsPlan = savingsPlan;
  if (active !== undefined) holding.active = Boolean(active);
  if (note !== undefined) holding.note = String(note);
}

export function deleteHolding(doc, id) {
  const holding = findHolding(doc, id);
  doc.holdings = doc.holdings.filter(h => h !== holding);
  doc.transactions = doc.transactions.filter(tx => tx.holdingId !== holding.id);
  doc.distributions = (doc.distributions || []).filter(d => d.holdingId !== holding.id);
  for (const slots of Object.values(doc.monthly)) delete slots[String(holding.id)];
  for (const year of Object.keys(doc.monthly)) {
    if (!Object.keys(doc.monthly[year]).length) delete doc.monthly[year];
  }
  pruneEtfData(doc);
}

// ---------------------------------------------------------------------------
// ETF look-through data (#54)
// ---------------------------------------------------------------------------

/** Store look-through data of a fund: a holdings list replaces what was there, a country or sector split only its part. */
export function setEtfData(doc, holdingId, snapshot) {
  const holding = findHolding(doc, holdingId);
  const clean = sanitizeEtfSnapshot(snapshot);
  if (!clean) throw new StoreError('LOOKTHROUGH_EMPTY', 'No rows with a weight were found.');
  const key = etfDataKey(holding);
  doc.etfData[key] = mergeSnapshot(doc.etfData[key], clean);
}

/** Remove the look-through data of a fund. */
export function deleteEtfData(doc, holdingId) {
  delete doc.etfData[etfDataKey(findHolding(doc, holdingId))];
}

/** Data stored under a holding's old key follows a changed ISIN, unless the new key already has data. */
function moveEtfData(doc, oldKey, newKey) {
  if (oldKey === newKey || !doc.etfData[oldKey]) return;
  if (!doc.etfData[newKey]) doc.etfData[newKey] = doc.etfData[oldKey];
  pruneEtfData(doc);
}

/** Drop data no holding refers to any more. */
function pruneEtfData(doc) {
  const used = new Set(doc.holdings.map(etfDataKey));
  for (const key of Object.keys(doc.etfData)) if (!used.has(key)) delete doc.etfData[key];
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------
export function createAccount(doc, { name, category = 'available', assetClassId = null, year, month, value } = {}) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new StoreError('ACCOUNT_NAME_REQUIRED', 'Account name is required.');
  if (month !== undefined && !isValidMonth(month)) throw new StoreError('INVALID_MONTH', 'Invalid month (0–11).');
  const initial = parseOptionalNumber(value, 'INVALID_ACCOUNT_VALUE', 'Invalid account balance.');
  const initialYear = isBlank(year) ? new Date().getFullYear() : Number(year);
  if (initial !== undefined && !isValidYear(initialYear)) throw new StoreError('INVALID_YEAR', 'Invalid year.');

  const account = {
    id: newId(doc),
    name: cleanName,
    category: category === 'unavailable' ? 'unavailable' : 'available',
    assetClassId: resolveAssetClassId(doc, assetClassId),
    monthlyValues: {}
  };
  doc.accounts.push(account);
  if (initial !== undefined) {
    const m = month !== undefined ? Number(month) : resolveAccountMonth(account, initialYear);
    setAccountValue(account, initialYear, m, initial);
  }
  return account.id;
}

/**
 * Update name, category and balances. Balances come as a map
 * `values: { "2025": 1234.5, "2024": null }` (null or '' removes the year) and/or
 * a single `year` + `value` (+ optional `month`) pair. Without a month, the
 * running year stores the current month, other years edit their latest month.
 */
export function updateAccount(doc, id, { name, category, assetClassId, year, month, value, values } = {}) {
  const account = findAccount(doc, id);
  const cleanName = name !== undefined ? String(name).trim() : account.name;
  if (!cleanName) throw new StoreError('ACCOUNT_NAME_REQUIRED', 'Account name is required.');
  if (month !== undefined && !isValidMonth(month)) throw new StoreError('INVALID_MONTH', 'Invalid month (0–11).');

  const classId = assetClassId !== undefined ? resolveAssetClassId(doc, assetClassId) : account.assetClassId ?? null;
  const changes = [];
  if (values && typeof values === 'object' && !Array.isArray(values)) {
    for (const [y, v] of Object.entries(values)) changes.push([y, v, undefined]);
  }
  if (year !== undefined && value !== undefined) changes.push([year, value, month]);

  const parsed = changes.map(([rawYear, rawValue, rawMonth]) => {
    const y = Number(rawYear);
    if (!isValidYear(y)) throw new StoreError('INVALID_YEAR', 'Invalid year.');
    return [y, parseOptionalNumber(rawValue, 'INVALID_ACCOUNT_VALUE', 'Invalid account balance.'),
      rawMonth !== undefined ? Number(rawMonth) : undefined];
  });

  account.name = cleanName;
  if (ACCOUNT_CATEGORIES.includes(category)) account.category = category;
  account.assetClassId = classId;
  for (const [y, v, m] of parsed) {
    if (v === undefined) clearAccountValue(account, y, m);
    else setAccountValue(account, y, m !== undefined ? m : resolveAccountMonth(account, y), v);
  }
}

export function deleteAccount(doc, id) {
  const account = findAccount(doc, id);
  doc.accounts = doc.accounts.filter(a => a !== account);
  doc.distributions = (doc.distributions || []).filter(d => d.accountId !== account.id);
  for (const broker of doc.brokers) {
    if (broker.accountId === account.id) broker.accountId = null;
  }
}

// ---------------------------------------------------------------------------
// Tax exemption orders ("Freistellungsauftrag"): the list is replaced as a whole
// ---------------------------------------------------------------------------
export function setTaxExemptions(doc, items) {
  const rows = [];
  for (const f of Array.isArray(items) ? items : []) {
    const bank = String(f?.bank || '').trim();
    if (!bank) continue;
    const amount = Number(isBlank(f.amount) ? 0 : f.amount);
    if (!Number.isFinite(amount) || amount < 0) {
      throw new StoreError('INVALID_EXEMPTION_AMOUNT', 'Invalid tax exemption amount.');
    }
    const y = isBlank(f.year) ? new Date().getFullYear() : Number(f.year);
    if (!isValidYear(y)) throw new StoreError('INVALID_YEAR', 'Invalid year.');
    rows.push({ year: y, bank, amount });
  }
  doc.taxExemptions = rows.map(r => ({ id: newId(doc), ...r }));
}

// ---------------------------------------------------------------------------
// Brokers: holdings pick from this list; a broker can be linked to an account
// that receives the broker's holdings total when a month is saved.
// ---------------------------------------------------------------------------
function resolveAccountLink(doc, accountId) {
  if (isBlank(accountId)) return null;
  return findAccount(doc, accountId).id;
}

export function createBroker(doc, { name, accountId } = {}) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new StoreError('BROKER_NAME_REQUIRED', 'Broker name is required.');
  const linked = resolveAccountLink(doc, accountId);
  if (doc.brokers.some(b => sameName(b.name, cleanName))) {
    throw new StoreError('BROKER_EXISTS', 'A broker with this name already exists.');
  }
  const id = newId(doc);
  doc.brokers.push({ id, name: cleanName, accountId: linked });
  return id;
}

export function updateBroker(doc, id, { name, accountId } = {}) {
  const broker = findBroker(doc, id);
  const cleanName = name !== undefined ? String(name).trim() : broker.name;
  if (!cleanName) throw new StoreError('BROKER_NAME_REQUIRED', 'Broker name is required.');
  const linked = accountId !== undefined ? resolveAccountLink(doc, accountId) : broker.accountId;
  if (doc.brokers.some(b => b !== broker && sameName(b.name, cleanName))) {
    throw new StoreError('BROKER_EXISTS', 'A broker with this name already exists.');
  }
  // Holdings reference brokers by name, so carry renames over.
  for (const holding of doc.holdings) {
    if (holding.broker === broker.name) holding.broker = cleanName;
  }
  broker.name = cleanName;
  broker.accountId = linked;
}

export function deleteBroker(doc, id) {
  const broker = findBroker(doc, id);
  if (doc.holdings.some(h => h.broker === broker.name)) {
    throw new StoreError('BROKER_IN_USE', 'This broker is still used by holdings.');
  }
  doc.brokers = doc.brokers.filter(b => b !== broker);
}

// ---------------------------------------------------------------------------
// Asset classes (#74): a list the user manages
// ---------------------------------------------------------------------------

/** Resolve an asset class id; blank = none, unknown = error. */
function resolveAssetClassId(doc, id) {
  if (isBlank(id)) return null;
  const found = (doc.assetClasses || []).find(c => c.id === Number(id));
  if (!found) throw new StoreError('ASSET_CLASS_NOT_FOUND', 'Asset class not found.');
  return found.id;
}

function cleanAssetClassName(doc, name, except = null) {
  const clean = String(name || '').trim();
  if (!clean) throw new StoreError('ASSET_CLASS_NAME_REQUIRED', 'Asset class name is required.');
  if ((doc.assetClasses || []).some(c => c !== except && sameName(c.name, clean))) {
    throw new StoreError('ASSET_CLASS_EXISTS', 'An asset class with this name already exists.');
  }
  return clean;
}

/**
 * Give a document without an asset class list the given default classes. A list
 * the user emptied stays empty. Returns true when classes were added.
 */
export function ensureAssetClasses(doc, defaultNames = []) {
  if (Array.isArray(doc.assetClasses)) return false;
  doc.assetClasses = [];
  for (const name of defaultNames) {
    const clean = String(name || '').trim();
    if (clean && !doc.assetClasses.some(c => sameName(c.name, clean))) doc.assetClasses.push({ id: newId(doc), name: clean });
  }
  return true;
}

export function createAssetClass(doc, { name } = {}) {
  if (!Array.isArray(doc.assetClasses)) doc.assetClasses = [];
  const clean = cleanAssetClassName(doc, name);
  const id = newId(doc);
  doc.assetClasses.push({ id, name: clean });
  return id;
}

export function updateAssetClass(doc, id, { name } = {}) {
  const assetClass = (doc.assetClasses || []).find(c => c.id === Number(id));
  if (!assetClass) throw new StoreError('ASSET_CLASS_NOT_FOUND', 'Asset class not found.');
  assetClass.name = cleanAssetClassName(doc, name, assetClass);
}

/** Delete an asset class; accounts and holdings using it become unassigned. */
export function deleteAssetClass(doc, id) {
  const classId = resolveAssetClassId(doc, id);
  if (classId == null) throw new StoreError('ASSET_CLASS_NOT_FOUND', 'Asset class not found.');
  doc.assetClasses = doc.assetClasses.filter(c => c.id !== classId);
  for (const item of [...doc.accounts, ...doc.holdings]) {
    if (item.assetClassId === classId) item.assetClassId = null;
  }
}

// ---------------------------------------------------------------------------
// Import (JSON export of this app, older exports and the sample portfolio)
// ---------------------------------------------------------------------------
export function importPortfolio(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new StoreError('IMPORT_FAILED', 'Invalid portfolio payload');
  }
  const doc = emptyDoc();

  // Asset classes (#74); exports without them get the defaults when loaded in the app
  const classIdMap = new Map();
  if (Array.isArray(payload.assetClasses)) {
    doc.assetClasses = [];
    for (const c of payload.assetClasses) {
      const name = String(c?.name || '').trim();
      if (!name || doc.assetClasses.some(x => sameName(x.name, name))) continue;
      const id = newId(doc);
      doc.assetClasses.push({ id, name });
      if (c?.id != null) classIdMap.set(String(c.id), id);
    }
  }
  const importedClassId = (id) => (id == null ? null : classIdMap.get(String(id)) ?? null);

  const accountIdMap = new Map();
  const accountIdByName = new Map();
  for (const acc of payload.accounts || []) {
    const name = String(acc?.name || 'Account');
    const account = {
      id: newId(doc),
      name,
      category: acc?.category === 'available' ? 'available' : 'unavailable',
      assetClassId: importedClassId(acc?.assetClassId),
      monthlyValues: {}
    };
    doc.accounts.push(account);
    if (acc?.id != null) accountIdMap.set(String(acc.id), account.id);
    if (!accountIdByName.has(name.toLowerCase())) accountIdByName.set(name.toLowerCase(), account.id);

    if (acc?.monthlyValues && typeof acc.monthlyValues === 'object') {
      // Full monthly history (our own export format)
      for (const [yearStr, months] of Object.entries(acc.monthlyValues)) {
        const y = Number(yearStr);
        if (Number.isNaN(y) || !Array.isArray(months)) continue;
        months.slice(0, 12).forEach((val, m) => {
          if (!isBlank(val)) setAccountValue(account, y, m, Number(val));
        });
      }
    } else {
      // Yearly values only (e.g. the sample portfolio): treat them as year-end balances
      for (const [yearStr, val] of Object.entries(acc?.values || {})) {
        const y = Number(yearStr);
        if (!Number.isNaN(y) && !isBlank(val)) setAccountValue(account, y, 11, Number(val));
      }
    }
  }

  for (const f of payload.taxExemptions || []) {
    doc.taxExemptions.push({
      id: newId(doc),
      year: Number(f?.year || new Date().getFullYear()),
      bank: String(f?.bank || ''),
      amount: Number(f?.amount || 0)
    });
  }

  // Brokers: explicit list (linked account by exported id or by name), plus any
  // broker name referenced by a holding but missing from the list.
  const addBroker = (rawName, accountId) => {
    const name = String(rawName || '').trim();
    if (!name || doc.brokers.some(b => sameName(b.name, name))) return;
    doc.brokers.push({ id: newId(doc), name, accountId });
  };
  for (const b of payload.brokers || []) {
    let accountId = null;
    if (b?.accountId != null) accountId = accountIdMap.get(String(b.accountId)) ?? null;
    if (accountId == null && b?.account) accountId = accountIdByName.get(String(b.account).toLowerCase()) ?? null;
    addBroker(b?.name, accountId);
  }
  for (const h of payload.holdings || []) addBroker(h?.broker, null);

  const holdingIdMap = new Map();
  for (const h of payload.holdings || []) {
    const id = newId(doc);
    doc.holdings.push({
      id,
      name: String(h?.name || 'Holding'),
      wkn: String(h?.wkn || ''),
      isin: String(h?.isin || '').toUpperCase(),
      type: HOLDING_TYPES.includes(h?.type) ? h.type : 'ETF',
      taxType: cleanTaxType(h?.taxType),
      assetClassId: importedClassId(h?.assetClassId),
      broker: String(h?.broker || '').trim(),
      defaultSavingsPlan: Number(h?.defaultSavingsPlan || 0),
      active: h?.active !== false,
      note: String(h?.note || '')
    });
    holdingIdMap.set(String(h?.id), id);
  }

  for (const [yearStr, yearObj] of Object.entries(payload.monthly || {})) {
    const y = Number(yearStr);
    if (Number.isNaN(y) || !yearObj || typeof yearObj !== 'object') continue;
    for (const [oldId, data] of Object.entries(yearObj)) {
      const id = holdingIdMap.get(String(oldId));
      if (!id || !data) continue;
      const slot = emptySlot(Number(data.startInv || 0));
      for (let m = 0; m < 12; m++) {
        const val = data.values?.[m];
        slot.values[m] = isBlank(val) ? null : Number(val);
        slot.contributions[m] = Number(data.contributions?.[m] || 0);
      }
      if (!doc.monthly[y]) doc.monthly[y] = {};
      doc.monthly[y][String(id)] = slot;
    }
  }

  for (const tx of Array.isArray(payload.transactions) ? payload.transactions : []) {
    const holdingId = holdingIdMap.get(String(tx?.holdingId));
    const clean = holdingId ? cleanTransaction(tx) : null;
    if (clean) doc.transactions.push({ id: newId(doc), holdingId, ...clean });
  }

  // Look-through data (#54): keys by ISIN stay, keys by holding id follow the new ids.
  if (payload.etfData && typeof payload.etfData === 'object' && !Array.isArray(payload.etfData)) {
    for (const [key, snapshot] of Object.entries(payload.etfData)) {
      const oldId = /^holding-(.+)$/.exec(key)?.[1];
      const newKey = oldId != null ? (holdingIdMap.has(oldId) ? `holding-${holdingIdMap.get(oldId)}` : null) : key.toUpperCase();
      const clean = newKey ? sanitizeEtfSnapshot(snapshot) : null;
      if (clean) doc.etfData[newKey] = clean;
    }
    pruneEtfData(doc);
  }

  // Tile layouts (#78)
  doc.layouts = sanitizeLayouts(payload.layouts);

  // Distributions and Basiszins overrides (#91)
  for (const d of Array.isArray(payload.distributions) ? payload.distributions : []) {
    const holdingId = d?.holdingId != null ? holdingIdMap.get(String(d.holdingId)) : null;
    const accountId = d?.accountId != null ? accountIdMap.get(String(d.accountId)) : null;
    const clean = cleanDistribution(d);
    if (clean && (holdingId || accountId)) {
      doc.distributions.push({ id: newId(doc), ...clean, holdingId: holdingId ?? null, accountId: holdingId ? null : accountId });
    }
  }
  doc.baseRates = sanitizeBaseRates(payload.baseRates);

  // watchlist and manualPrices of older exports (#18, removed in #57) are ignored.

  repairStartInvGaps(doc);
  return doc;
}

/** Accept a stored portfolio document, or start empty. */
export function loadDoc(value) {
  if (!value) return emptyDoc();
  if (value.format !== DOC_FORMAT || value.version !== DOC_VERSION) {
    throw new StoreError('PORTFOLIO_FORMAT_UNSUPPORTED', 'Unsupported portfolio format.');
  }
  value.layouts = sanitizeLayouts(value.layouts);
  // Distributions and Basiszins overrides (#91)
  if (!Array.isArray(value.distributions)) value.distributions = [];
  value.baseRates = sanitizeBaseRates(value.baseRates);
  // Asset classes (#74): references to a class that no longer exists are dropped
  const classIds = new Set((value.assetClasses || []).map(c => c.id));
  for (const account of value.accounts) {
    if (!classIds.has(account.assetClassId)) account.assetClassId = null;
  }
  for (const holding of value.holdings) {
    if (!classIds.has(holding.assetClassId)) holding.assetClassId = null;
  }
  repairStartInvGaps(value);
  return value;
}

// ---------------------------------------------------------------------------
// Tile layouts (#78)
// ---------------------------------------------------------------------------
/** Stores the tile layout of a tab; null (or an all-default layout) resets it. */
export function setTileLayout(doc, tab, layout) {
  if (!LAYOUT_TABS.includes(tab)) throw new StoreError('INVALID_TAB', 'Unknown tab.');
  if (!doc.layouts || typeof doc.layouts !== 'object') doc.layouts = {};
  const clean = sanitizeTabLayout(layout);
  if (clean) doc.layouts[tab] = clean;
  else delete doc.layouts[tab];
}

// ---------------------------------------------------------------------------
// Transactions and broker CSV import (#11)
// ---------------------------------------------------------------------------
const round6 = (n) => Math.round(n * 1e6) / 1e6;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const optionalNumber = (v) => (isBlank(v) || !Number.isFinite(Number(v)) ? null : Number(v));

/** Validated copy of a transaction's data fields, or null when unusable. */
function cleanTransaction(tx) {
  if (!tx || !TRANSACTION_TYPES.includes(tx.type) || !DATE_RE.test(String(tx.date))) return null;
  const shares = optionalNumber(tx.shares);
  if (tx.type !== 'dividend' && !(shares > 0)) return null;
  return {
    date: String(tx.date),
    type: tx.type,
    shares: shares ?? 0,
    price: optionalNumber(tx.price),
    currency: String(tx.currency || 'EUR'),
    amount: optionalNumber(tx.amount),
    fees: optionalNumber(tx.fees),
    taxes: optionalNumber(tx.taxes),
    orderNo: String(tx.orderNo || ''),
    source: String(tx.source || '')
  };
}

/** Net shares held, from buys and sells. */
export function shareCount(doc, holdingId) {
  const id = Number(holdingId);
  const total = doc.transactions.reduce((sum, tx) => {
    if (tx.holdingId !== id) return sum;
    if (tx.type === 'buy') return sum + tx.shares;
    if (tx.type === 'sell') return sum - tx.shares;
    return sum;
  }, 0);
  return round6(total);
}

/** Identity of an order, used to skip rows that were already imported. */
const transactionKey = (source, tx) =>
  [source, tx.orderNo, tx.date, tx.type, round6(Number(tx.shares || 0)), tx.price ?? ''].join('|');

/** Group key of a security in an import: ISIN when known, else WKN. */
export const securityKey = (tx) => (tx.isin || tx.wkn || '').toUpperCase();

/** Holding that most likely is this security: same ISIN/WKN, same broker first. */
function suggestHolding(doc, { isin, wkn }, broker) {
  const ids = new Set([isin, wkn, wknFromIsin(isin)].filter(Boolean).map(s => s.toUpperCase()));
  const matches = doc.holdings.filter(h =>
    (h.isin && ids.has(h.isin.toUpperCase())) || (h.wkn && ids.has(h.wkn.toUpperCase())));
  return matches.find(h => sameName(h.broker, broker)) || matches[0] || null;
}

/**
 * Preview an import without changing anything: one entry per security with the
 * suggested holding (null = create a new one) and how many rows are new.
 */
export function planTransactionImport(doc, { source, broker = '', transactions = [] } = {}) {
  const existing = new Set(doc.transactions.map(tx => transactionKey(tx.source, tx)));
  const securities = new Map();
  let newCount = 0;
  let duplicateCount = 0;
  for (const tx of transactions) {
    const key = securityKey(tx);
    if (!securities.has(key)) {
      const suggestion = suggestHolding(doc, tx, broker);
      securities.set(key, {
        key,
        name: tx.name,
        isin: tx.isin || '',
        wkn: tx.wkn || wknFromIsin(tx.isin),
        securityType: tx.securityType,
        holdingId: suggestion?.id ?? null,
        count: 0,
        newCount: 0,
        netShares: 0
      });
    }
    const entry = securities.get(key);
    entry.count++;
    if (tx.type === 'buy') entry.netShares = round6(entry.netShares + tx.shares);
    if (tx.type === 'sell') entry.netShares = round6(entry.netShares - tx.shares);
    if (existing.has(transactionKey(source, tx))) {
      duplicateCount++;
    } else {
      entry.newCount++;
      newCount++;
    }
  }
  return { securities: [...securities.values()], newCount, duplicateCount };
}

/** Contribution of a month from its orders: buys add money, sells take it out. */
function contributionFromTransactions(doc, holdingId, year, month) {
  const prefix = `${year}-${String(month + 1).padStart(2, '0')}`;
  let total = 0;
  for (const tx of doc.transactions) {
    if (tx.holdingId !== holdingId || !tx.date.startsWith(prefix) || tx.amount == null) continue;
    if (tx.type === 'buy') total += tx.amount;
    if (tx.type === 'sell') total -= tx.amount;
  }
  return round2(total);
}

/**
 * Import parsed broker transactions.
 *  - `broker`: broker name; created when it does not exist yet.
 *  - `assignments`: { [securityKey]: holdingId | 'new' }; securities without an
 *    entry use the suggestion from planTransactionImport().
 *  - `syncContributions`: set the monthly contribution of every month with orders
 *    to the sum of that month's orders (values are left alone).
 * Rows that were imported before are skipped. Returns counts for the UI.
 */
export function importTransactions(doc, {
  source, broker, transactions = [], assignments = {}, syncContributions = false
} = {}) {
  const brokerName = String(broker || '').trim();
  if (!brokerName) throw new StoreError('BROKER_NAME_REQUIRED', 'Broker name is required.');
  if (!String(source || '').trim()) throw new StoreError('IMPORT_FAILED', 'Unknown import source.');
  let createdBroker = false;
  if (!doc.brokers.some(b => sameName(b.name, brokerName))) {
    createBroker(doc, { name: brokerName });
    createdBroker = true;
  }
  const storedBroker = resolveBrokerName(doc, brokerName);

  const plan = planTransactionImport(doc, { source, broker: storedBroker, transactions });
  const holdingBySecurity = new Map();
  let createdHoldings = 0;
  for (const security of plan.securities) {
    if (!security.newCount) continue;
    const choice = assignments[security.key] ?? security.holdingId ?? 'new';
    if (choice === 'new' || choice === null || choice === '') {
      const firstYear = Math.min(...transactions
        .filter(tx => securityKey(tx) === security.key)
        .map(tx => Number(tx.date.slice(0, 4))));
      const id = createHolding(doc, {
        name: security.name || security.key,
        wkn: security.wkn,
        isin: security.isin,
        type: HOLDING_TYPES.includes(security.securityType) ? security.securityType : 'ETF',
        broker: storedBroker,
        year: firstYear
      }, { validateIsin: false });
      holdingBySecurity.set(security.key, id);
      createdHoldings++;
    } else {
      const holding = findHolding(doc, choice);
      // Remember the identifiers so the next import (and price lookups) match.
      if (security.isin && !holding.isin) holding.isin = security.isin;
      if (security.wkn && !holding.wkn) holding.wkn = security.wkn;
      holdingBySecurity.set(security.key, holding.id);
    }
  }

  const seen = new Set(doc.transactions.map(tx => transactionKey(tx.source, tx)));
  const touchedMonths = new Map();
  let added = 0;
  let duplicates = 0;
  for (const tx of transactions) {
    const key = transactionKey(source, tx);
    if (seen.has(key)) {
      duplicates++;
      continue;
    }
    const holdingId = holdingBySecurity.get(securityKey(tx));
    const clean = cleanTransaction({ ...tx, source });
    if (!holdingId || !clean) continue;
    seen.add(key);
    doc.transactions.push({ id: newId(doc), holdingId, ...clean });
    added++;
    const year = Number(clean.date.slice(0, 4));
    const month = Number(clean.date.slice(5, 7)) - 1;
    touchedMonths.set(`${holdingId}|${year}|${month}`, { holdingId, year, month });
  }

  if (syncContributions) {
    for (const { holdingId, year, month } of touchedMonths.values()) {
      const value = doc.monthly[year]?.[String(holdingId)]?.values[month] ?? null;
      saveMonth(doc, {
        year,
        month,
        entries: [{ holdingId, value, contribution: contributionFromTransactions(doc, holdingId, year, month) }]
      });
    }
  }

  return { added, duplicates, createdHoldings, createdBroker };
}

export function deleteTransaction(doc, id) {
  const index = doc.transactions.findIndex(tx => tx.id === Number(id));
  if (index < 0) throw new StoreError('TRANSACTION_NOT_FOUND', 'Transaction not found.');
  doc.transactions.splice(index, 1);
}

// ---------------------------------------------------------------------------
// Distributions: dividends, fund distributions and interest (#91)
// ---------------------------------------------------------------------------

/** Validated data fields of a distribution, or null when unusable. */
function cleanDistribution(d) {
  if (!d || !DISTRIBUTION_KINDS.includes(d.kind) || !DATE_RE.test(String(d.date))) return null;
  const amount = Number(d.amount);
  if (!Number.isFinite(amount) || amount < 0) return null;
  const tax = optionalNumber(d.tax);
  return {
    date: String(d.date),
    kind: d.kind,
    amount: round2(amount),
    tax: tax == null ? null : round2(Math.max(0, tax)),
    note: String(d.note || '').slice(0, 200)
  };
}

/** Checked target of a distribution: exactly one holding or account. */
function distributionTarget(doc, { holdingId, accountId }) {
  if (!isBlank(holdingId)) return { holdingId: findHolding(doc, holdingId).id, accountId: null };
  if (!isBlank(accountId)) return { holdingId: null, accountId: findAccount(doc, accountId).id };
  throw new StoreError('DISTRIBUTION_TARGET_REQUIRED', 'Choose a holding or an account.');
}

function validDistribution(input) {
  if (!DISTRIBUTION_KINDS.includes(input?.kind)) throw new StoreError('INVALID_DISTRIBUTION_KIND', 'Invalid kind.');
  if (!DATE_RE.test(String(input?.date)) || Number.isNaN(Date.parse(`${input.date}T00:00:00Z`))) {
    throw new StoreError('INVALID_DATE', 'Invalid date.');
  }
  if (!isValidYear(Number(String(input.date).slice(0, 4)))) throw new StoreError('INVALID_YEAR', 'Invalid year.');
  const amount = Number(input.amount);
  if (isBlank(input.amount) || !Number.isFinite(amount) || amount < 0) {
    throw new StoreError('INVALID_DISTRIBUTION_AMOUNT', 'Invalid amount.');
  }
  const tax = parseOptionalNumber(input.tax, 'INVALID_DISTRIBUTION_AMOUNT', 'Invalid amount.');
  if (tax !== undefined && tax < 0) throw new StoreError('INVALID_DISTRIBUTION_AMOUNT', 'Invalid amount.');
  return cleanDistribution({ ...input, tax });
}

export function createDistribution(doc, input = {}) {
  const clean = validDistribution(input);
  const target = distributionTarget(doc, input);
  if (!Array.isArray(doc.distributions)) doc.distributions = [];
  const id = newId(doc);
  doc.distributions.push({ id, ...clean, ...target });
  return id;
}

export function updateDistribution(doc, id, input = {}) {
  const item = (doc.distributions || []).find(d => d.id === Number(id));
  if (!item) throw new StoreError('DISTRIBUTION_NOT_FOUND', 'Booking not found.');
  const clean = validDistribution(input);
  Object.assign(item, clean, distributionTarget(doc, input));
}

export function deleteDistribution(doc, id) {
  const index = (doc.distributions || []).findIndex(d => d.id === Number(id));
  if (index < 0) throw new StoreError('DISTRIBUTION_NOT_FOUND', 'Booking not found.');
  doc.distributions.splice(index, 1);
}

// ---------------------------------------------------------------------------
// Basiszins overrides for the Vorabpauschale (#91), in percent per year
// ---------------------------------------------------------------------------
function sanitizeBaseRates(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [year, rate] of Object.entries(raw)) {
    const num = Number(rate);
    if (isValidYear(Number(year)) && !isBlank(rate) && Number.isFinite(num) && Math.abs(num) <= 20) out[Number(year)] = num;
  }
  return out;
}

/** Replace the overrides: `{ year: percent }`; blank or null removes a year. */
export function setBaseRates(doc, rates) {
  const next = {};
  for (const [year, rate] of Object.entries(rates || {})) {
    if (isBlank(rate)) continue;
    const num = Number(rate);
    if (!isValidYear(Number(year))) throw new StoreError('INVALID_YEAR', 'Invalid year.');
    if (!Number.isFinite(num) || Math.abs(num) > 20) throw new StoreError('INVALID_BASE_RATE', 'Invalid base rate.');
    next[Number(year)] = num;
  }
  doc.baseRates = next;
}
