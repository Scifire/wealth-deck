/**
 * Minimal reader for the first worksheet of an .xlsx file (#54).
 *
 * ETF issuers publish their holdings mostly as Excel files. This reads them in
 * the browser without a library: the zip container is unpacked with the
 * built-in DecompressionStream, the sheet XML is read with regular expressions.
 * Only cell values are read (strings, numbers, booleans); formulas yield their
 * cached value, formatting is ignored.
 *
 * readXlsxRows(bytes) → Promise<Array<Array<string|number|null>>>
 */

export class XlsxError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const MAX_ROWS = 50_000;

/** True when the bytes start like a zip file (xlsx is a zip container). */
export function looksLikeXlsx(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return data.length > 4 && data[0] === 0x50 && data[1] === 0x4b && data[2] === 0x03 && data[3] === 0x04;
}

/** Central directory of a zip file: Map name → { method, compressedSize, offset }. */
function readZipEntries(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let eocd = -1;
  // The end record is at most 22 + 65535 (comment) bytes from the end.
  for (let i = data.length - 22; i >= Math.max(0, data.length - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === EOCD_SIGNATURE) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new XlsxError('XLSX_INVALID', 'Not a valid xlsx file.');
  const count = view.getUint16(eocd + 10, true);
  let pos = view.getUint32(eocd + 16, true);
  const entries = new Map();
  const decoder = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (pos + 46 > data.length || view.getUint32(pos, true) !== CENTRAL_SIGNATURE) {
      throw new XlsxError('XLSX_INVALID', 'Not a valid xlsx file.');
    }
    const method = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const nameLength = view.getUint16(pos + 28, true);
    const extraLength = view.getUint16(pos + 30, true);
    const commentLength = view.getUint16(pos + 32, true);
    const offset = view.getUint32(pos + 42, true);
    const name = decoder.decode(data.subarray(pos + 46, pos + 46 + nameLength));
    entries.set(name, { method, compressedSize, offset });
    pos += 46 + nameLength + extraLength + commentLength;
  }
  return { entries, view };
}

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function readEntry(data, zip, name) {
  const entry = zip.entries.get(name);
  if (!entry) return null;
  const { view } = zip;
  if (view.getUint32(entry.offset, true) !== LOCAL_SIGNATURE) {
    throw new XlsxError('XLSX_INVALID', 'Not a valid xlsx file.');
  }
  const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true);
  const raw = data.subarray(start, start + entry.compressedSize);
  let bytes;
  if (entry.method === 0) bytes = raw;
  else if (entry.method === 8) bytes = await inflateRaw(raw);
  else throw new XlsxError('XLSX_INVALID', 'Unsupported compression in xlsx file.');
  return new TextDecoder().decode(bytes);
}

const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeXml(text) {
  return String(text).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, ent) => {
    if (ent[0] === '#') {
      const code = ent[1] === 'x' || ent[1] === 'X' ? parseInt(ent.slice(2), 16) : Number(ent.slice(1));
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return XML_ENTITIES[ent.toLowerCase()] ?? match;
  });
}

/** Text of all <t> runs inside a fragment (shared strings and inline strings). */
function textRuns(xml) {
  let text = '';
  for (const m of xml.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)) text += m[1];
  return decodeXml(text);
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  return [...xml.matchAll(/<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>/g)].map(m => textRuns(m[1]));
}

/** Path of the first worksheet, following workbook.xml and its relationships. */
function firstSheetPath(workbookXml, relsXml) {
  const sheet = workbookXml?.match(/<(?:\w+:)?sheet\b[^>]*\br:id="([^"]+)"/);
  if (sheet && relsXml) {
    for (const rel of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
      const id = rel[0].match(/\bId="([^"]+)"/)?.[1];
      const target = rel[0].match(/\bTarget="([^"]+)"/)?.[1];
      if (id === sheet[1] && target) {
        return target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
      }
    }
  }
  return 'xl/worksheets/sheet1.xml';
}

/** "AB12" → 27 (zero-based column index). */
function columnIndex(ref) {
  const letters = String(ref).match(/^[A-Z]+/i)?.[0].toUpperCase() || '';
  let index = 0;
  for (const ch of letters) index = index * 26 + (ch.charCodeAt(0) - 64);
  return index - 1;
}

function parseSheet(xml, sharedStrings) {
  const rows = [];
  for (const rowMatch of xml.matchAll(/<(?:\w+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
    if (rows.length >= MAX_ROWS) break;
    const rowNumber = Number(rowMatch[1].match(/\br="(\d+)"/)?.[1]);
    const cells = [];
    const body = rowMatch[2] || '';
    for (const cellMatch of body.matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const attrs = cellMatch[1];
      const inner = cellMatch[2] || '';
      const ref = attrs.match(/\br="([A-Z]+)\d*"/i)?.[1];
      const col = ref ? columnIndex(ref) : cells.length;
      const type = attrs.match(/\bt="(\w+)"/)?.[1] || 'n';
      const raw = inner.match(/<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/)?.[1];
      let value = null;
      if (type === 's') value = raw == null ? null : (sharedStrings[Number(raw)] ?? null);
      else if (type === 'inlineStr') value = textRuns(inner);
      else if (type === 'str' || type === 'e') value = raw == null ? null : decodeXml(raw);
      else if (type === 'b') value = raw == null ? null : (raw === '1' ? 'TRUE' : 'FALSE');
      else if (raw != null && raw !== '') value = Number.isFinite(Number(raw)) ? Number(raw) : decodeXml(raw);
      while (cells.length < col) cells.push(null);
      cells[col] = value;
    }
    // Keep empty rows in place so row numbers in the preview match Excel.
    const index = Number.isInteger(rowNumber) && rowNumber > 0 ? rowNumber - 1 : rows.length;
    while (rows.length < index) rows.push([]);
    rows[index] = cells;
  }
  return rows;
}

/** True for the old binary Excel format (.xls), which is not supported. */
export function looksLikeLegacyXls(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return data.length > 8 && data[0] === 0xd0 && data[1] === 0xcf && data[2] === 0x11 && data[3] === 0xe0;
}

/** Read the cell values of the first worksheet. */
export async function readXlsxRows(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (looksLikeLegacyXls(data)) throw new XlsxError('XLS_UNSUPPORTED', 'Old Excel format (.xls) is not supported.');
  if (!looksLikeXlsx(data)) throw new XlsxError('XLSX_INVALID', 'Not a valid xlsx file.');
  const zip = readZipEntries(data);
  const workbook = await readEntry(data, zip, 'xl/workbook.xml');
  const rels = await readEntry(data, zip, 'xl/_rels/workbook.xml.rels');
  const sheet = await readEntry(data, zip, firstSheetPath(workbook, rels));
  if (!sheet) throw new XlsxError('XLSX_INVALID', 'The xlsx file has no worksheet.');
  const sharedStrings = parseSharedStrings(await readEntry(data, zip, 'xl/sharedStrings.xml'));
  return parseSheet(sheet, sharedStrings);
}
