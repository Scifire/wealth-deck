/**
 * Parsers for broker CSV exports (#11). Runs in the browser (and in tests):
 * the files contain personal data and are never sent to the server.
 *
 * Supported formats:
 *  - 'ing':        ING "Ausgeführte Orders" (order manager export). ';'-separated,
 *                  Windows-1252, identifies securities by ISIN.
 *  - 'umweltbank': UmweltBank "Depotumsatzanzeige". '; '-separated with a trailing ';',
 *                  UTF-8 with BOM, identifies securities by WKN.
 *
 * parseBrokerCsv() returns broker-neutral transactions:
 *   { date: 'YYYY-MM-DD', type: 'buy'|'sell'|'dividend', isin, wkn, name, securityType,
 *     shares, price, currency, amount, fees, taxes, orderNo }
 * `amount` is the cash amount of the order in its currency (for UmweltBank the
 * settlement amount incl. fees, for ING the market value shares × price, since the
 * export has no amounts). Unknown values are null.
 */

export const CSV_FORMATS = {
  ing: { label: 'ING', defaultBroker: 'ING' },
  umweltbank: { label: 'UmweltBank', defaultBroker: 'UmweltBank' }
};

export class CsvImportError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Decode file bytes: UTF-8 when valid (BOM stripped), otherwise Windows-1252. */
export function decodeCsvBytes(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    text = new TextDecoder('windows-1252').decode(data);
  }
  return text.replace(/^\uFEFF/, '');
}

/** Split one CSV line on ';', honouring double quotes, trimming each cell. */
export function splitCsvLine(line, separator = ';') {
  const cells = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell.trim() === '') {
      quoted = true;
      cell = '';
    } else if (ch === separator) {
      cells.push(cell.trim());
      cell = '';
    } else {
      cell += ch;
    }
  }
  cells.push(cell.trim());
  return cells;
}

/** German number ("1.234,56") → number; blank → null; garbage → NaN. */
export function parseGermanNumber(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const normalized = s.replace(/\s/g, '').replace(/\./g, '').replace(',', '.');
  return /^[-+]?\d*\.?\d+$/.test(normalized) ? Number(normalized) : NaN;
}

/** "dd.mm.yyyy" → "yyyy-mm-dd"; null when invalid. */
export function parseGermanDate(raw) {
  const match = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(String(raw ?? '').trim());
  if (!match) return null;
  const [, d, m, y] = match;
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (date.getUTCMonth() !== Number(m) - 1 || date.getUTCDate() !== Number(d)) return null;
  return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

const normalizeHeader = (h) => h.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
const round2 = (n) => Math.round(n * 100) / 100;

const ING_REQUIRED = ['orderart', 'ausfuhrungsdatum', 'isin', 'stucknominale', 'ausfuhrungskurs'];
const UMWELTBANK_REQUIRED = ['wertpapierart', 'wkn', 'geschaftsart', 'datum', 'stucknominal'];

/** Find the table header row and return { headerIndex, columns } or null. */
function findTable(lines, required) {
  for (let i = 0; i < lines.length; i++) {
    const columns = splitCsvLine(lines[i]).map(normalizeHeader);
    if (required.every(name => columns.includes(name))) return { headerIndex: i, columns };
  }
  return null;
}

/** Detect the export format; null when unknown. */
export function detectCsvFormat(text) {
  const lines = String(text).split(/\r?\n/);
  if (findTable(lines, ING_REQUIRED)) return 'ing';
  if (findTable(lines, UMWELTBANK_REQUIRED)) return 'umweltbank';
  return null;
}

/** Rows below the header as objects keyed by normalized header name. */
function tableRows(lines, { headerIndex, columns }) {
  const rows = [];
  for (let i = headerIndex + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const cells = splitCsvLine(lines[i]);
    const row = {};
    columns.forEach((name, idx) => { if (name) row[name] = cells[idx] ?? ''; });
    rows.push({ line: i + 1, row });
  }
  return rows;
}

function guessSecurityType(name, category = '') {
  const text = `${name} ${category}`.toUpperCase();
  if (/\b(ETF|UETF|UCITS|ETC)\b|UCITS-ETF/.test(text)) return 'ETF';
  if (/AKTIENFONDS|RENTENFONDS|MISCHFONDS|FONDS/.test(text)) return 'Fund';
  if (/\bAKTIE/.test(text)) return 'Stock';
  return 'ETF';
}

function mapIngType(orderType) {
  const s = orderType.toLowerCase();
  if (s.startsWith('verkauf')) return 'sell';
  if (s.startsWith('kauf') || s.includes('sparplan')) return 'buy';
  return null;
}

function mapUmweltbankType(kind) {
  const s = kind.toUpperCase();
  if (s.includes('VERKAEUF') || s.includes('VERKAUF')) return 'sell';
  if (s.includes('KAEUF') || s.includes('KAUF') || s.includes('SPARPLAN')) return 'buy';
  if (s.includes('AUSSCHUETT') || s.includes('DIVIDEND') || s.includes('ERTRAG')) return 'dividend';
  return null;
}

/** Validate the shared fields; returns a reason code or null. */
function invalidReason(tx) {
  if (!tx.type) return 'UNKNOWN_TYPE';
  if (!tx.date) return 'INVALID_DATE';
  if (!tx.isin && !tx.wkn) return 'NO_IDENTIFIER';
  if (tx.type !== 'dividend' && !(tx.shares > 0)) return 'INVALID_SHARES';
  for (const key of ['shares', 'price', 'amount', 'fees', 'taxes']) {
    if (Number.isNaN(tx[key])) return 'INVALID_NUMBER';
  }
  return null;
}

function parseIng(lines, table) {
  const transactions = [];
  const skipped = [];
  for (const { line, row } of tableRows(lines, table)) {
    const status = (row.status || '').toLowerCase();
    if (status && !status.startsWith('ausgef')) {
      skipped.push({ line, reason: 'NOT_EXECUTED' });
      continue;
    }
    const shares = parseGermanNumber(row.stucknominale);
    const price = parseGermanNumber(row.ausfuhrungskurs);
    const tx = {
      date: parseGermanDate(row.ausfuhrungsdatum),
      type: mapIngType(row.orderart || ''),
      isin: (row.isin || '').toUpperCase(),
      wkn: '',
      name: row.wertpapiername || '',
      securityType: guessSecurityType(row.wertpapiername || ''),
      shares,
      price,
      currency: row.wahrung || 'EUR',
      amount: shares != null && price != null ? round2(shares * price) : null,
      fees: null,
      taxes: null,
      orderNo: row.ordernummer || ''
    };
    const reason = invalidReason(tx);
    if (reason) skipped.push({ line, reason });
    else transactions.push(tx);
  }
  return { transactions, skipped };
}

function parseUmweltbank(lines, table) {
  const transactions = [];
  const skipped = [];
  for (const { line, row } of tableRows(lines, table)) {
    const amount = parseGermanNumber(row.abrechnungsbetrag);
    const tx = {
      date: parseGermanDate(row.datum),
      type: mapUmweltbankType(row.geschaftsart || ''),
      isin: '',
      wkn: (row.wkn || '').toUpperCase(),
      name: row.name || '',
      securityType: guessSecurityType(row.name || '', row.wertpapierart || ''),
      shares: parseGermanNumber(row.stucknominal),
      price: parseGermanNumber(row.ausfuhrungskurs),
      currency: row.wahrung || 'EUR',
      amount: amount != null ? Math.abs(amount) : null,
      fees: parseGermanNumber(row.spesenineur),
      taxes: parseGermanNumber(row.steuernineur),
      orderNo: row.auftragsnr || ''
    };
    const reason = invalidReason(tx);
    if (reason) skipped.push({ line, reason });
    else transactions.push(tx);
  }
  return { transactions, skipped };
}

/** Parse a decoded export. Throws CsvImportError('CSV_UNKNOWN_FORMAT') for other files. */
export function parseBrokerCsv(text) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);
  const ing = findTable(lines, ING_REQUIRED);
  if (ing) return { format: 'ing', ...parseIng(lines, ing) };
  const umweltbank = findTable(lines, UMWELTBANK_REQUIRED);
  if (umweltbank) return { format: 'umweltbank', ...parseUmweltbank(lines, umweltbank) };
  throw new CsvImportError('CSV_UNKNOWN_FORMAT', 'Unknown CSV format.');
}

/**
 * WKN embedded in a German ISIN (DE000 + WKN + check digit), else ''.
 * Lets ING orders (ISIN) match holdings that were entered with a WKN.
 */
export function wknFromIsin(isin) {
  const match = /^DE000([A-Z0-9]{6})\d$/.exec(String(isin || '').toUpperCase());
  return match ? match[1] : '';
}

const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}\d$/;

/** True for a well-formed ISIN with a valid check digit (ISO 6166, Luhn over letters as numbers). */
export function isValidIsin(value) {
  const isin = String(value || '').trim().toUpperCase();
  if (!ISIN_RE.test(isin)) return false;
  const digits = [...isin].map(c => (/\d/.test(c) ? c : String(c.charCodeAt(0) - 55))).join('');
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}
