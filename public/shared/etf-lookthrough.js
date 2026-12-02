/**
 * ETF look-through (#54): what the ETFs and funds of a portfolio hold, by country,
 * sector and company, and how much the funds overlap.
 *
 * Holdings data comes from the issuer's holdings file (CSV or XLSX) or a table
 * pasted from Excel or a factsheet. Everything runs in the browser (and in tests);
 * the files never reach the server unencrypted.
 *
 * Stored per fund in the portfolio document, under doc.etfData[etfDataKey(holding)]:
 *   { asOf: 'YYYY-MM-DD'|null, source, importedAt,
 *     positions: [[name, isin, weight, country, sector]],   // full or partial holdings list
 *     countries: [[country, weight]] | null,                // country split only (e.g. factsheet)
 *     sectors:   [[sector, weight]] | null }                // sector split only
 * Weights are percent of the fund (0–100). Countries are ISO 3166 alpha-2 codes where
 * recognised, sectors are GICS keys (see SECTOR_KEYS) where recognised; anything
 * else keeps the label from the file. Positions are arrays to keep the document
 * small: a world ETF has well over 1,000 of them.
 */

import { isValidIsin, splitCsvLine } from './broker-csv.js';

export const FUND_TYPES = ['ETF', 'Fund'];
export const COLUMN_ROLES = ['name', 'isin', 'ticker', 'weight', 'country', 'sector', 'assetClass'];
export const SECTOR_KEYS = [
  'informationTechnology', 'financials', 'healthCare', 'consumerDiscretionary', 'communicationServices',
  'industrials', 'consumerStaples', 'energy', 'materials', 'utilities', 'realEstate'
];
/** Buckets of the country and sector breakdowns that are not a country or sector. */
export const BUCKET_UNKNOWN = '__unknown';
export const BUCKET_REST = '__rest';
export const BUCKET_NO_DATA = '__noData';
/** The 27 EU member states (ISO 3166-1 alpha-2; Greece is GR, not EL). Not UK, CH or NO. */
export const EU_MEMBER_STATES = Object.freeze([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE',
  'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'
]);
const EU_KEYS = new Set([...EU_MEMBER_STATES, 'EU']);

const MAX_POSITIONS = 20_000;
const MAX_NAME = 120;
const MAX_LABEL = 60;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export class LookThroughError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const round4 = (n) => Math.round(n * 1e4) / 1e4;
const clip = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** Lower case, accents removed, everything but letters and digits turned into single spaces. */
export function normalizeKey(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9%]+/g, ' ')
    .trim();
}

/** Key under which a holding's look-through data is stored: its ISIN, else its id. */
export function etfDataKey(holding) {
  const isin = String(holding?.isin || '').trim().toUpperCase();
  return isin || `holding-${holding?.id}`;
}

// ---------------------------------------------------------------------------
// Reading tables (CSV, pasted text)
// ---------------------------------------------------------------------------

const PAIR_RE = /^(.*?\S)[\s:]+([-+]?\d[\d.,]*)\s*%?\s*$/;

/**
 * Split text into rows of cells. The separator is a tab (pasted from Excel), ';'
 * or ',' (CSV). Text without separators, like lines copied from a PDF factsheet
 * ("Vereinigte Staaten 62,4 %"), becomes two cells: label and number.
 */
export function readTextTable(text) {
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/);
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  let separator = null;
  if (lines.some(l => l.includes('\t'))) separator = '\t';
  else if (lines.some(l => l.includes(';'))) separator = ';';
  else if (lines.filter(l => splitCsvLine(l, ',').length >= 3).length >= 2) separator = ',';

  if (separator) return lines.map(l => splitCsvLine(l, separator));
  return lines.map(line => {
    const match = PAIR_RE.exec(line.trim());
    return match ? [match[1].trim(), match[2]] : [line.trim()];
  });
}

/**
 * Number in German or English notation ("1.234,56", "1,234.56", "4,81 %", 0.0481);
 * null for a blank cell, NaN for text.
 */
export function parseNumber(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
  let s = String(raw ?? '').replace(/[%\s\u00a0\u202f']/g, '');
  if (!s || /^[-–—]$/.test(s)) return null;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    s = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (lastComma >= 0) {
    // A single comma is a decimal comma (weights are small); several are thousands separators.
    s = (s.match(/,/g).length > 1) ? s.replace(/,/g, '') : s.replace(',', '.');
  } else if ((s.match(/\./g) || []).length > 1) {
    s = s.replace(/\./g, '');
  }
  return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s) ? Number(s) : NaN;
}

// ---------------------------------------------------------------------------
// Column detection
// ---------------------------------------------------------------------------

// Checked in this order; the first matching role wins for a header cell.
const ROLE_PATTERNS = [
  ['isin', /\bisin\b/],
  ['ticker', /ticker|symbol|kurzel/],
  ['weight', /weight|gewicht|anteil|poids|ponderation|allocation|% of|in %|^%$/],
  ['assetClass', /asset ?class|anlageklasse|assetklasse|classe d actifs|asset type|wertpapierart|instrument type/],
  ['country', /country|^land\b|lander|standort|location|pays|domicile|sitzland|herkunft/],
  ['sector', /sector|sektor|branche|industr|secteur|gics/],
  ['name', /name|bezeichnung|wertpapier|security|constituent|holding|company|unternehmen|emittent|issuer|description|titel|libelle|instrument|position/]
];

/** Role of one header cell, or null. */
export function headerRole(cell) {
  const text = normalizeKey(typeof cell === 'number' ? '' : cell);
  if (!text || text.length > 60) return null;
  for (const [role, pattern] of ROLE_PATTERNS) if (pattern.test(text)) return role;
  return null;
}

/** Column index per role from a header row (each role once, first column wins). */
export function guessColumns(headerCells) {
  const columns = Object.fromEntries(COLUMN_ROLES.map(role => [role, null]));
  (headerCells || []).forEach((cell, index) => {
    const role = headerRole(cell);
    if (role && columns[role] == null) columns[role] = index;
  });
  return columns;
}

/**
 * Index of the header row: the row among the first 60 with the most recognised
 * column names (at least two, one of them the weight). -1 when there is none,
 * e.g. for a pasted country split without a header.
 */
export function findHeaderRow(rows) {
  let best = -1;
  let bestScore = 1;
  rows.slice(0, 60).forEach((row, index) => {
    const columns = guessColumns(row);
    if (columns.weight == null) return;
    const score = Object.values(columns).filter(v => v != null).length;
    if (score > bestScore) {
      best = index;
      bestScore = score;
    }
  });
  return best;
}

/** Columns of a table without a header: first text column as label, last number column as weight. */
function guessHeaderlessColumns(rows) {
  const columns = Object.fromEntries(COLUMN_ROLES.map(role => [role, null]));
  const sample = rows.filter(r => r.length >= 2).slice(0, 30);
  if (!sample.length) return columns;
  const width = Math.max(...sample.map(r => r.length));
  const numericShare = (col) => sample.filter(r => Number.isFinite(parseNumber(r[col]))).length / sample.length;
  for (let col = width - 1; col >= 0; col--) {
    if (numericShare(col) >= 0.6) {
      columns.weight = col;
      break;
    }
  }
  for (let col = 0; col < width; col++) {
    if (col !== columns.weight && numericShare(col) < 0.5) {
      // A column of countries is a country split, anything else is treated as names.
      const countries = sample.filter(r => /^[A-Z]{2}$/.test(normalizeCountry(r[col]))).length;
      columns[countries >= sample.length * 0.6 ? 'country' : 'name'] = col;
      break;
    }
  }
  return columns;
}

/** Header row and column mapping suggested for a table. */
export function suggestMapping(rows) {
  const headerRow = findHeaderRow(rows);
  const columns = headerRow >= 0 ? guessColumns(rows[headerRow]) : guessHeaderlessColumns(rows);
  return { headerRow, columns };
}

// ---------------------------------------------------------------------------
// "As of" date
// ---------------------------------------------------------------------------

const MONTHS = {
  jan: 1, feb: 2, mar: 3, mrz: 3, maer: 3, apr: 4, may: 5, mai: 5, jun: 6, jul: 7, aug: 8,
  sep: 9, sept: 9, oct: 10, okt: 10, nov: 11, dec: 12, dez: 12
};

const isoDate = (y, m, d) => {
  const year = Number(y);
  const month = Number(m);
  const day = Number(d);
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};

/** First date found in a text: 21.11.2026, 21/11/2026, 2026-11-21, 21-Nov-2026, Nov 21, 2026, 21. November 2026. */
export function parseDateText(text) {
  const s = String(text ?? '');
  let m = s.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (m) return isoDate(m[1], m[2], m[3]);
  m = s.match(/\b(\d{1,2})[./](\d{1,2})[./](\d{4})\b/);
  if (m) return isoDate(m[3], m[2], m[1]);
  const lower = normalizeKey(s);
  m = lower.match(/\b(\d{1,2}) ([a-z]{3,9}) (\d{4})\b/);
  if (m && MONTHS[m[2].slice(0, 3)]) return isoDate(m[3], MONTHS[m[2].slice(0, 3)], m[1]);
  m = lower.match(/\b([a-z]{3,9}) (\d{1,2}) (\d{4})\b/);
  if (m && MONTHS[m[1].slice(0, 3)]) return isoDate(m[3], MONTHS[m[1].slice(0, 3)], m[2]);
  return null;
}

/** Date in the rows above the header (issuers put "as of" / "Stand" there), or null. */
export function detectAsOfDate(rows, headerRow) {
  const above = headerRow > 0 ? rows.slice(0, Math.min(headerRow, 30)) : [];
  const texts = above.map(r => r.filter(c => typeof c === 'string').join(' '));
  const labelled = texts.find(t => /as of|stand|per |datum|date|valuation|bewertung/i.test(t) && parseDateText(t));
  return parseDateText(labelled ?? texts.find(t => parseDateText(t)) ?? '');
}

/**
 * True when the file describes a swap-based (synthetic) ETF: such a fund holds a substitute
 * basket and gets the index return via a swap, so its holdings list does not show the index.
 * Looks for "Replikationsmethode: Synthetic" (and similar) above the header, or "Swap" in the
 * fund or file name.
 */
export function detectSwapEtf(rows, headerRow, sourceName = '') {
  if (/\bswap\b/i.test(sourceName)) return true;
  const above = headerRow > 0 ? rows.slice(0, Math.min(headerRow, 40)) : [];
  return above.some(row => {
    const texts = row.filter(c => typeof c === 'string').map(normalizeKey);
    const line = texts.join(' ');
    if (/\bswap\b.*\b(etf|fund|fonds)\b|\b(etf|fund|fonds)\b.*\bswap\b/.test(line) && !/gegenpartei|counterpart/.test(line)) return true;
    return /replikation|replication|replica/.test(line) && /synthet|swap|indire[ck]t/.test(line);
  });
}

// ---------------------------------------------------------------------------
// Countries and sectors
// ---------------------------------------------------------------------------

const COUNTRY_ALIASES = {
  US: ['usa', 'u s', 'u s a', 'us', 'united states of america', 'vereinigte staaten von amerika', 'amerika'],
  GB: ['uk', 'u k', 'great britain', 'grossbritannien', 'england', 'vereinigtes konigreich', 'britain'],
  KR: ['korea', 'south korea', 'korea republic of', 'republic of korea', 'korea south', 'korea rep'],
  TW: ['taiwan province of china', 'taiwan republic of china', 'chinese taipei'],
  HK: ['hong kong sar', 'hongkong', 'hong kong sar china'],
  CN: ['china mainland', 'volksrepublik china', 'peoples republic of china', 'prc'],
  NL: ['holland', 'the netherlands'],
  RU: ['russian federation'],
  CZ: ['czech republic', 'tschechische republik'],
  AE: ['uae', 'vae'],
  IE: ['republic of ireland'],
  CH: ['schweiz', 'switzerland']
};

let countryIndex = null;
let countryCodes = null;

/** Map normalised country names (en, de, fr, it, es, nl and aliases) to ISO codes. */
function getCountryIndex() {
  if (countryIndex) return countryIndex;
  countryIndex = new Map();
  countryCodes = new Set();
  const add = (name, code) => {
    const key = normalizeKey(name);
    countryCodes.add(code);
    if (key && !countryIndex.has(key)) countryIndex.set(key, code);
  };
  for (const [code, names] of Object.entries(COUNTRY_ALIASES)) names.forEach(n => add(n, code));
  const A = 65;
  for (const lang of ['en', 'de', 'fr', 'it', 'es', 'nl']) {
    let names;
    try {
      names = new Intl.DisplayNames([lang], { type: 'region', fallback: 'none' });
    } catch {
      continue;
    }
    for (let i = 0; i < 26; i++) {
      for (let j = 0; j < 26; j++) {
        const code = String.fromCharCode(A + i, A + j);
        let name;
        try {
          name = names.of(code);
        } catch {
          name = undefined;
        }
        if (name && name !== code) add(name, code);
      }
    }
  }
  return countryIndex;
}

const isRegionCode = (code) => {
  getCountryIndex();
  return countryCodes.has(code);
};

/** ISO code for a country name or code in any of the supported languages, else the cleaned label. */
export function normalizeCountry(raw) {
  const label = clip(raw, MAX_LABEL);
  if (!label) return '';
  if (/^[A-Za-z]{2}$/.test(label) && isRegionCode(label.toUpperCase())) return label.toUpperCase();
  const key = normalizeKey(label);
  const index = getCountryIndex();
  if (index.has(key)) return index.get(key);
  // "Korea (South)", "Taiwan, Province of China": try the part before brackets or a comma
  const short = normalizeKey(label.split(/[(,]/)[0]);
  if (short && index.has(short)) return index.get(short);
  return label;
}

/**
 * Country of issue from an ISIN prefix ("US0378331005" → US). Usually the company's home
 * country, but not always (Accenture and Linde: IE). '' for XS, EU and other non-country prefixes.
 */
export function countryFromIsin(isin) {
  const value = String(isin || '').toUpperCase();
  if (!isValidIsin(value)) return '';
  const code = value.slice(0, 2);
  return code !== 'EU' && code !== 'XS' && isRegionCode(code) ? code : '';
}

// Checked in order: discretionary before staples ("Nicht-Basiskonsumgüter" is discretionary).
// Besides the 11 GICS sectors, common GICS industry groups and industries are recognised
// ("Investitionsgüter", "Software & Services", "Automobiles"), since some issuers report those.
const SECTOR_PATTERNS = [
  ['cash', /\bcash\b|derivat|liquiditat|liquidite|geldmarkt|money market|futures?\b|devisen|^fx\b|forward|bargeld/],
  ['realEstate', /real estate|immobil|\breit/],
  ['utilities', /utilit|versorg|services aux collectivites/],
  ['communicationServices', /communication|kommunikation|telecom|telekom|\bmedia\b|medien|entertainment|unterhaltung|interactive/],
  ['informationTechnology', /information ?tech|informationstechnolog|^it$|\bit (dienst|services|beratung)|technolog|software|semiconductor|halbleiter|hardware|electronic equipment|elektronische/],
  ['consumerDiscretionary', /discretionary|nicht ?basis|diskretion|consommation discr|non essential/],
  ['consumerStaples', /staples|basiskonsum|basisartikel|nicht ?zyklisch|non ?cyclical|consommation de base|verbrauchsguter|defensive|lebensmittel|nahrung|getrank|tabak|\bfood|beverage|tobacco|household|haushalt|personal (care )?products|korperpflege|drogerie/],
  ['consumerDiscretionary', /zyklisch|cyclical|konsum|consumer|luxury|automobil|einzelhandel|retail|textil|apparel|bekleidung|hotel|restaurant|leisure|freizeit|gebrauchsguter|durables/],
  ['healthCare', /health|gesundheit|sante|pharma|biotech|medizin|medical|life sciences/],
  ['financials', /financ|finanz|bank|versicher|insurance|kapitalmarkt|capital market|asset management|vermogensverwaltung/],
  ['industrials', /investitionsguter|capital goods|transport|aerospace|raumfahrt|gewerbliche|commercial|professional services|maschinenbau|machinery|defen[cs]e\b|electrical equipment|elektrische|industr/],
  ['energy', /energ|\bol\b|\boil\b|\bgas\b/],
  ['materials', /material|rohstoff|grundstoff|betriebsstoff|materiaux|chemi|metall|metal|bergbau|mining|baustoff|papier|paper|verpackung|packaging|stahl|steel/]
];

/** GICS sector key for a sector label in English, German or French, 'cash', or the cleaned label. */
export function normalizeSector(raw) {
  const label = clip(raw, MAX_LABEL);
  if (!label) return '';
  if (SECTOR_KEYS.includes(label)) return label;
  const key = normalizeKey(label);
  for (const [sector, pattern] of SECTOR_PATTERNS) if (pattern.test(key)) return sector;
  return label;
}

const CASH_ASSET_RE = /cash|derivat|futures?|\bfx\b|devisen|geldmarkt|money market|liquid|forward|swap|bargeld|waehrung|wahrung|currency/;
const TOTAL_RE = /^(total|summe|gesamt|insgesamt|sum)\b/;

// ---------------------------------------------------------------------------
// Turning a mapped table into look-through data
// ---------------------------------------------------------------------------

const cellText = (row, col) => (col == null ? '' : clip(row[col], MAX_NAME));

/**
 * Read positions (or a country/sector split) from rows with the given mapping.
 * Cash and derivatives (by asset class or sector) are left out; weights given as
 * fractions (summing to about 1) are turned into percent.
 *
 * Returns { kind: 'positions'|'breakdown', positions, countries, sectors,
 *           totalWeight, cashWeight, skipped }
 */
export function extractLookThrough(rows, { headerRow = -1, columns = {} } = {}) {
  const col = Object.fromEntries(COLUMN_ROLES.map(role => [role, columns[role] ?? null]));
  if (col.weight == null) throw new LookThroughError('LOOKTHROUGH_NO_WEIGHT', 'Choose the column with the weights.');
  const hasIdentity = col.name != null || col.isin != null || col.ticker != null;
  if (!hasIdentity && col.country == null && col.sector == null) {
    throw new LookThroughError('LOOKTHROUGH_NO_LABEL', 'Choose a name, ISIN, country or sector column.');
  }

  const kept = [];
  let cashWeight = 0;
  let skipped = 0;
  for (const row of rows.slice(headerRow + 1)) {
    if (!Array.isArray(row) || row.every(c => c == null || String(c).trim() === '')) continue;
    const weight = parseNumber(row[col.weight]);
    const isinRaw = cellText(row, col.isin).toUpperCase();
    const name = cellText(row, col.name) || cellText(row, col.ticker) || (isValidIsin(isinRaw) ? isinRaw : '');
    const country = cellText(row, col.country);
    const sector = cellText(row, col.sector);
    const assetClass = normalizeKey(cellText(row, col.assetClass));
    const label = hasIdentity ? name : (country || sector);
    if (!label || !Number.isFinite(weight)) {
      skipped++;
      continue;
    }
    if (TOTAL_RE.test(normalizeKey(label))) continue;
    if ((assetClass && CASH_ASSET_RE.test(assetClass)) || normalizeSector(sector) === 'cash'
      || (hasIdentity && normalizeSector(name) === 'cash' && !isValidIsin(isinRaw))) {
      cashWeight += weight;
      continue;
    }
    kept.push({ name, isin: isValidIsin(isinRaw) ? isinRaw : '', weight, country, sector });
  }

  const rawTotal = kept.reduce((s, p) => s + p.weight, 0) + cashWeight;
  const scale = rawTotal > 0 && rawTotal <= 1.5 ? 100 : 1;
  const positions = kept.map(p => ({
    ...p,
    weight: round4(p.weight * scale),
    country: normalizeCountry(p.country),
    sector: normalizeSector(p.sector)
  }));
  const totalWeight = round4(positions.reduce((s, p) => s + p.weight, 0));
  const result = {
    kind: hasIdentity ? 'positions' : 'breakdown',
    positions: hasIdentity ? positions : [],
    countries: null,
    sectors: null,
    totalWeight,
    cashWeight: round4(cashWeight * scale),
    skipped
  };
  if (!hasIdentity) {
    if (col.country != null) result.countries = aggregate(positions, p => p.country);
    if (col.sector != null) result.sectors = aggregate(positions, p => p.sector);
  }
  if (!result.positions.length && !result.countries?.length && !result.sectors?.length) {
    throw new LookThroughError('LOOKTHROUGH_EMPTY', 'No rows with a weight were found.');
  }
  return result;
}

/** Sum weights per label: [[label, weight]], largest first, blank labels last. */
function aggregate(positions, labelOf) {
  const sums = new Map();
  for (const p of positions) {
    const label = labelOf(p) || '';
    sums.set(label, (sums.get(label) || 0) + p.weight);
  }
  return [...sums].map(([label, w]) => [label, round4(w)]).sort((a, b) => b[1] - a[1]);
}

/** Snapshot to store for a fund, from the result of extractLookThrough(). */
export function snapshotFromExtract(extract, { asOf = null, source = '' } = {}, now = new Date()) {
  return sanitizeEtfSnapshot({
    asOf,
    source,
    importedAt: now.toISOString(),
    positions: extract.positions.map(p => [p.name, p.isin, p.weight, p.country, p.sector]),
    countries: extract.countries,
    sectors: extract.sectors
  });
}

/** Validated copy of a stored snapshot, or null when it holds nothing usable. */
export function sanitizeEtfSnapshot(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const positions = (Array.isArray(raw.positions) ? raw.positions : [])
    .slice(0, MAX_POSITIONS)
    .filter(Array.isArray)
    .map(p => {
      const isin = clip(p[1], 12).toUpperCase();
      return [clip(p[0], MAX_NAME), isValidIsin(isin) ? isin : '', Number(p[2]), clip(p[3], MAX_LABEL), clip(p[4], MAX_LABEL)];
    })
    .filter(p => (p[0] || p[1]) && Number.isFinite(p[2]));
  const breakdown = (list) => {
    if (!Array.isArray(list)) return null;
    const rows = list
      .filter(Array.isArray)
      .slice(0, 1000)
      .map(r => [clip(r[0], MAX_LABEL), Number(r[1])])
      .filter(r => Number.isFinite(r[1]));
    return rows.length ? rows : null;
  };
  const countries = breakdown(raw.countries);
  const sectors = breakdown(raw.sectors);
  if (!positions.length && !countries && !sectors) return null;
  return {
    asOf: DATE_RE.test(String(raw.asOf)) ? String(raw.asOf) : null,
    source: clip(raw.source, 200),
    importedAt: clip(raw.importedAt, 40),
    positions,
    countries,
    sectors
  };
}

/** Combine a new import with the stored data: a holdings list replaces everything, a split only its own part. */
export function mergeSnapshot(existing, incoming) {
  if (!existing || incoming.positions.length) return incoming;
  return {
    ...existing,
    asOf: incoming.asOf ?? existing.asOf,
    source: incoming.source || existing.source,
    importedAt: incoming.importedAt,
    countries: incoming.countries ?? existing.countries,
    sectors: incoming.sectors ?? existing.sectors
  };
}

// ---------------------------------------------------------------------------
// Matching companies across funds
// ---------------------------------------------------------------------------

const LEGAL_WORDS = new Set([
  'inc', 'incorporated', 'corp', 'corporation', 'co', 'ltd', 'limited', 'plc', 'ag', 'se', 'sa', 'nv',
  'ab', 'asa', 'spa', 'oyj', 'reg', 'registered', 'shs', 'shares', 'ord', 'the', 'adr', 'npv', 'kgaa', 'and'
]);

/** Name key to match the same company across issuers ("APPLE INC" = "Apple Inc."; "ALPHABET INC-CL A" = "Alphabet Inc Class A"). */
export function companyNameKey(name) {
  // "N.V." and "S.A." lose their dots first, so they match "NV" and "SA"
  return normalizeKey(String(name ?? '').replace(/\./g, ''))
    .replace(/\bcl\b|\bcls\b/g, 'class')
    .replace(/%/g, ' ')
    .split(' ')
    .filter(word => word && !LEGAL_WORDS.has(word))
    .join(' ');
}

/**
 * Resolver from a position to a company key: the ISIN, or the ISIN another
 * file gives for the same name, or the name key.
 */
function companyResolver(snapshots) {
  const isinByName = new Map();
  for (const snap of snapshots) {
    for (const [name, isin] of snap.positions) {
      const key = companyNameKey(name);
      if (isin && key && !isinByName.has(key)) isinByName.set(key, isin);
    }
  }
  return (name, isin) => {
    if (isin) return isin;
    const key = companyNameKey(name);
    return isinByName.get(key) || (key ? `name:${key}` : '');
  };
}

/** Weight per company key of one fund (positions of the same company summed). */
function weightsByCompany(snapshot, resolve) {
  const weights = new Map();
  for (const [name, isin, weight] of snapshot.positions) {
    const key = resolve(name, isin);
    if (key) weights.set(key, (weights.get(key) || 0) + weight);
  }
  return weights;
}

// ---------------------------------------------------------------------------
// Look-through of a portfolio
// ---------------------------------------------------------------------------

/** Status of a fund's data: 'full' (holdings list), 'partial' (country/sector split only) or 'none'. */
export function dataStatus(snapshot) {
  if (!snapshot) return 'none';
  return snapshot.positions?.length ? 'full' : 'partial';
}

function addTo(map, key, value) {
  map.set(key, (map.get(key) || 0) + value);
}

function sortedBuckets(map, total) {
  return [...map]
    .filter(([, value]) => Math.abs(value) > 0.005)
    .map(([key, value]) => ({ key, value, share: total > 0 ? value / total : 0 }))
    .sort((a, b) => {
      const special = (k) => (k.startsWith('__') ? 1 : 0);
      return special(a.key) - special(b.key) || b.value - a.value;
    });
}

/**
 * Look-through of the current holdings.
 *
 * @param items    holdings with their current value, e.g. computeLatestHoldingsSnapshot().activeItems
 *                 ({ id, name, isin, type, curVal })
 * @param etfData  stored data per etfDataKey()
 * @returns {{ funds, stocks, totalValue, fundValue, coverage, countries, sectors, companies, overlap }}
 */
export function computeLookThrough(items, etfData = {}) {
  const funds = [];
  const stocks = [];
  for (const item of items || []) {
    if (!(item.curVal > 0)) continue;
    if (FUND_TYPES.includes(item.type)) {
      const snapshot = etfData[etfDataKey(item)] || null;
      funds.push({ id: item.id, name: item.name, isin: item.isin || '', value: item.curVal, snapshot, status: dataStatus(snapshot) });
    } else if (item.type === 'Stock') {
      stocks.push({ id: item.id, name: item.name, isin: String(item.isin || '').toUpperCase(), value: item.curVal });
    }
  }
  funds.sort((a, b) => b.value - a.value);

  const fundValue = funds.reduce((s, f) => s + f.value, 0);
  const stockValue = stocks.reduce((s, x) => s + x.value, 0);
  const totalValue = fundValue + stockValue;
  const withData = funds.filter(f => f.status !== 'none');
  const full = funds.filter(f => f.status === 'full');
  const resolve = companyResolver(full.map(f => f.snapshot));

  // Country and sector of each company, merged over all files: a field one file leaves
  // empty is taken from another fund holding the same company (#60). A country no file
  // gives comes from the ISIN prefix.
  const companyInfo = new Map();
  for (const fund of full) {
    for (const [name, isin, , country, sector] of fund.snapshot.positions) {
      const key = resolve(name, isin);
      const info = companyInfo.get(key);
      if (!info) {
        companyInfo.set(key, { name, isin, country, sector, countryFromIsin: false });
        continue;
      }
      if (!info.isin && isin) info.isin = isin;
      if (!info.country && country) info.country = country;
      if (!info.sector && sector) info.sector = sector;
    }
  }
  for (const [key, info] of companyInfo) {
    if (info.country) continue;
    info.country = countryFromIsin(info.isin || key);
    info.countryFromIsin = Boolean(info.country);
  }

  // A position's country or sector: from its own file, else from the merged company info
  const FIELD_INDEX = { country: 3, sector: 4 };
  const positionField = (p, field) => p[FIELD_INDEX[field]] || companyInfo.get(resolve(p[0], p[1]))?.[field] || '';
  const stockField = (stock, field) => companyInfo.get(resolve(stock.name, stock.isin))?.[field]
    || (field === 'country' ? countryFromIsin(stock.isin) : '');

  // Per fund: share of its listed weight whose file gives no country/sector, and what is still
  // unknown after filling (only relevant without a stored split, which takes precedence).
  for (const fund of full) {
    const positions = fund.snapshot.positions;
    const total = positions.reduce((s, p) => s + p[2], 0) || 1;
    const share = (test) => positions.filter(test).reduce((s, p) => s + p[2], 0) / total;
    fund.missing = {
      country: share(p => !p[3]),
      sector: share(p => !p[4]),
      unknownCountry: fund.snapshot.countries ? 0 : share(p => !positionField(p, 'country')),
      unknownSector: fund.snapshot.sectors ? 0 : share(p => !positionField(p, 'sector'))
    };
  }

  const breakdown = (field, stored) => {
    const map = new Map();
    for (const fund of funds) {
      const snap = fund.snapshot;
      const list = snap?.[stored] || (snap?.positions.length
        ? aggregate(snap.positions.map(p => ({ weight: p[2], label: positionField(p, field) })), p => p.label)
        : null);
      if (!list) {
        addTo(map, BUCKET_NO_DATA, fund.value);
        continue;
      }
      let covered = 0;
      for (const [label, weight] of list) {
        addTo(map, label || BUCKET_UNKNOWN, fund.value * weight / 100);
        covered += weight;
      }
      addTo(map, BUCKET_REST, fund.value * Math.max(0, 100 - covered) / 100);
    }
    for (const stock of stocks) addTo(map, stockField(stock, field) || BUCKET_UNKNOWN, stock.value);
    return sortedBuckets(map, totalValue);
  };

  // Companies: exposure through the funds plus directly held shares
  const companies = new Map();
  const companyEntry = (key, name, isin) => {
    if (!companies.has(key)) {
      const info = companyInfo.get(key);
      companies.set(key, {
        key,
        name: info?.name || name,
        isin: isin || info?.isin || (/^[A-Z]{2}[A-Z0-9]{10}$/.test(key) ? key : ''),
        country: info?.country || countryFromIsin(isin),
        countryFromIsin: info ? info.countryFromIsin : Boolean(countryFromIsin(isin)),
        sector: info?.sector || '',
        value: 0,
        sources: []
      });
    }
    return companies.get(key);
  };
  for (const fund of full) {
    for (const [key, weight] of weightsByCompany(fund.snapshot, resolve)) {
      const info = companyInfo.get(key);
      const entry = companyEntry(key, info?.name || key, info?.isin);
      const value = fund.value * weight / 100;
      entry.value += value;
      entry.sources.push({ holdingId: fund.id, name: fund.name, value, weight });
    }
  }
  for (const stock of stocks) {
    const key = resolve(stock.name, stock.isin) || `holding:${stock.id}`;
    const entry = companyEntry(key, stock.name, stock.isin);
    entry.value += stock.value;
    entry.sources.push({ holdingId: stock.id, name: stock.name, value: stock.value, weight: 100, direct: true });
  }
  const companyList = [...companies.values()]
    .map(c => ({
      ...c,
      share: totalValue > 0 ? c.value / totalValue : 0,
      fundCount: c.sources.filter(src => !src.direct).length,
      sources: c.sources.sort((a, b) => b.value - a.value)
    }))
    .sort((a, b) => b.value - a.value);
  const identifiedValue = companyList.filter(c => c.isin).reduce((s, c) => s + c.value, 0);
  const companyValue = companyList.reduce((s, c) => s + c.value, 0);

  return {
    funds,
    stocks,
    totalValue,
    fundValue,
    coverage: {
      fundsWithData: withData.length,
      fundsFull: full.length,
      valueWithData: withData.reduce((s, f) => s + f.value, 0),
      valueFull: full.reduce((s, f) => s + f.value, 0),
      share: fundValue > 0 ? withData.reduce((s, f) => s + f.value, 0) / fundValue : 0,
      isinShare: companyValue > 0 ? identifiedValue / companyValue : 0,
      oldestAsOf: withData.map(f => f.snapshot.asOf).filter(Boolean).sort()[0] || null
    },
    countries: breakdown('country', 'countries'),
    sectors: breakdown('sector', 'sectors'),
    companies: companyList,
    overlap: computeOverlap(full, resolve)
  };
}

/**
 * EU total of a country breakdown (#65): the sum of all EU member state buckets plus a
 * bucket labelled "EU" (e.g. cash in a fund file). It aggregates rows already listed,
 * so it must never be added to them again. Returns { value, share, countries } where
 * countries is the number of member states with a share, or null if there is none.
 */
export function euTotal(countryBuckets) {
  const rows = (countryBuckets || []).filter(b => EU_KEYS.has(b.key) && (b.value > 0 || b.share > 0));
  if (!rows.length) return null;
  return {
    value: rows.reduce((s, b) => s + b.value, 0),
    share: rows.reduce((s, b) => s + b.share, 0),
    countries: rows.filter(b => b.key !== 'EU').length
  };
}

/**
 * Pairwise overlap of funds with a holdings list: the sum over shared companies
 * of the smaller weight, in percent. matrix[i][j] = { overlap, shared }.
 */
function computeOverlap(funds, resolve) {
  const weights = funds.map(f => weightsByCompany(f.snapshot, resolve));
  const matrix = funds.map((_, i) => funds.map((__, j) => {
    if (i === j) return { overlap: 100, shared: weights[i].size };
    let overlap = 0;
    let shared = 0;
    for (const [key, wa] of weights[i]) {
      const wb = weights[j].get(key);
      if (wb == null) continue;
      overlap += Math.min(wa, wb);
      shared++;
    }
    return { overlap: round4(overlap), shared };
  }));
  return {
    funds: funds.map((f, i) => ({ id: f.id, name: f.name, count: weights[i].size })),
    matrix,
    summary: overlapSummary(funds, weights, matrix)
  };
}

/** Holder counts of the overview, the last one meaning "this many or more". */
export const HOLDER_BUCKETS = [1, 2, 3, 4];

/**
 * Overlap across all funds with a holdings list (#61): how much of the money in these
 * funds sits in companies that several of the funds hold, and per fund the part no
 * other fund holds (unique) and the part shared with at least one other fund.
 * Values are in EUR of the listed weights (cash and missing rows are not included).
 */
function overlapSummary(funds, weights, matrix) {
  const holders = new Map();
  for (const w of weights) for (const key of w.keys()) holders.set(key, (holders.get(key) || 0) + 1);

  const byHolders = new Map(HOLDER_BUCKETS.map(n => [n, { holders: n, value: 0, companies: 0 }]));
  const bucketOf = (count) => byHolders.get(Math.min(count, HOLDER_BUCKETS[HOLDER_BUCKETS.length - 1]));
  for (const count of holders.values()) bucketOf(count).companies++;

  const perFund = funds.map((fund, i) => {
    let unique = 0;
    let shared = 0;
    let sharedCompanies = 0;
    for (const [key, weight] of weights[i]) {
      const count = holders.get(key);
      bucketOf(count).value += fund.value * weight / 100;
      if (count > 1) {
        shared += weight;
        sharedCompanies++;
      } else {
        unique += weight;
      }
    }
    let partner = null;
    funds.forEach((other, j) => {
      if (i !== j && matrix[i][j].overlap > (partner?.overlap ?? 0)) {
        partner = { id: other.id, name: other.name, overlap: matrix[i][j].overlap };
      }
    });
    const listed = unique + shared;
    return {
      id: fund.id,
      name: fund.name,
      value: fund.value,
      unique: round4(unique),
      shared: round4(shared),
      sharedShare: listed > 0 ? shared / listed : 0,
      sharedCompanies,
      count: weights[i].size,
      partner
    };
  });

  const listedValue = [...byHolders.values()].reduce((s, b) => s + b.value, 0);
  const multiValue = [...byHolders.values()].filter(b => b.holders > 1).reduce((s, b) => s + b.value, 0);
  return {
    funds: perFund,
    byHolders: [...byHolders.values()].map(b => ({ ...b, share: listedValue > 0 ? b.value / listedValue : 0 })),
    listedValue,
    multiValue,
    multiShare: listedValue > 0 ? multiValue / listedValue : 0,
    companies: holders.size,
    multiCompanies: [...holders.values()].filter(n => n > 1).length
  };
}

/** Companies two funds share, largest common weight first: [{ name, isin, weightA, weightB }]. */
export function sharedCompanies(snapshotA, snapshotB) {
  const resolve = companyResolver([snapshotA, snapshotB]);
  const a = weightsByCompany(snapshotA, resolve);
  const b = weightsByCompany(snapshotB, resolve);
  const names = new Map();
  for (const [name, isin] of [...snapshotA.positions, ...snapshotB.positions]) {
    const key = resolve(name, isin);
    if (!names.has(key)) names.set(key, { name, isin: isin || '' });
  }
  return [...a]
    .filter(([key]) => b.has(key))
    .map(([key, weightA]) => ({ ...names.get(key), weightA, weightB: b.get(key) }))
    .sort((x, y) => Math.min(y.weightA, y.weightB) - Math.min(x.weightA, x.weightB));
}
