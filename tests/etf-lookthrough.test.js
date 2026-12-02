import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import * as lt from '../public/shared/etf-lookthrough.js';
import { readXlsxRows, XlsxError } from '../public/shared/xlsx-reader.js';
import * as store from '../public/shared/portfolio-store.js';

// Synthetic fixtures only: real holdings files of a portfolio are never committed (#11, #54).

const ISHARES_LIKE_CSV = [
  '"Fondsbestände","iShares Example World UCITS ETF"',
  '"Stand","21.11.2026"',
  '" "',
  '"Emittententicker","Name","Sektor","Anlageklasse","Marktwert","Gewichtung (%)","Standort","Börse"',
  '"AAPL","APPLE INC","Informationstechnologie","Aktien","1.234.567,89","4,81","Vereinigte Staaten","NASDAQ"',
  '"MSFT","MICROSOFT CORP","Informationstechnologie","Aktien","1.000.000,00","4,20","Vereinigte Staaten","NASDAQ"',
  '"NESN","NESTLE SA","Basiskonsumgüter","Aktien","200.000,00","0,60","Schweiz","SIX"',
  '"AMZN","AMAZON COM INC","Nicht-Basiskonsumgüter","Aktien","300.000,00","2,50","Vereinigte Staaten","NASDAQ"',
  '"EUR","EUR CASH","Cash und/oder Derivate","Cash","50.000,00","0,30","Europäische Union","-"',
  '"ESZ6","S&P500 EMINI DEC 26","Cash und/oder Derivate","Futures","0,00","0,00","Vereinigte Staaten","CME"',
  '"Insgesamt","","","","","","",""'
].join('\n');

/** Minimal xlsx (zip) with the given files, deflated like Excel does. */
function buildZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = Buffer.from(name);
    const raw = Buffer.from(text);
    const data = zlib.deflateRawSync(raw);
    const crc = typeof zlib.crc32 === 'function' ? zlib.crc32(raw) : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralSize = centrals.reduce((s, b) => s + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, ...centrals, end]));
}

const XLSX_FILES = {
  '[Content_Types].xml': '<?xml version="1.0"?><Types/>',
  'xl/workbook.xml': '<workbook xmlns:r="r"><sheets><sheet name="Holdings" sheetId="1" r:id="rId3"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId3" Type="ws" Target="worksheets/holdings.xml"/></Relationships>',
  'xl/sharedStrings.xml': '<sst><si><t>Name</t></si><si><t>ISIN</t></si><si><t>Weight</t></si><si><r><t>Apple </t></r><r><t>Inc.</t></r></si><si><t>US0378331005</t></si><si><t>AT&amp;T Inc</t></si></sst>',
  'xl/worksheets/holdings.xml': `<worksheet><sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>Index composition as of 21/11/2026</t></is></c></row>
    <row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3" t="s"><v>1</v></c><c r="D3" t="s"><v>2</v></c></row>
    <row r="4"><c r="A4" t="s"><v>3</v></c><c r="B4" t="s"><v>4</v></c><c r="D4"><v>0.0481</v></c></row>
    <row r="5"><c r="A5" t="s"><v>5</v></c><c r="B5" t="str"><v>US00206R1023</v></c><c r="D5"><v>0.95</v></c></row>
  </sheetData></worksheet>`
};

describe('ETF look-through: reading tables', () => {
  it('parses numbers in German and English notation', () => {
    expect(lt.parseNumber('4,81')).toBe(4.81);
    expect(lt.parseNumber('1.234.567,89')).toBe(1234567.89);
    expect(lt.parseNumber('1,234,567.89')).toBe(1234567.89);
    expect(lt.parseNumber('4.81 %')).toBe(4.81);
    expect(lt.parseNumber(0.0481)).toBe(0.0481);
    expect(lt.parseNumber('')).toBeNull();
    expect(lt.parseNumber('-')).toBeNull();
    expect(lt.parseNumber('abc')).toBeNaN();
  });

  it('detects tab, semicolon and comma separated tables', () => {
    expect(lt.readTextTable('Name\tWeight\nApple\t4,8')).toEqual([['Name', 'Weight'], ['Apple', '4,8']]);
    expect(lt.readTextTable('Name;ISIN;Weight\nApple;US0378331005;4,8')[1]).toEqual(['Apple', 'US0378331005', '4,8']);
    expect(lt.readTextTable(ISHARES_LIKE_CSV)[4].slice(0, 2)).toEqual(['AAPL', 'APPLE INC']);
  });

  it('reads lines copied from a factsheet as label and number', () => {
    expect(lt.readTextTable('Vereinigte Staaten 62,4 %\nJapan  5,1%\nSonstige: 32,5')).toEqual([
      ['Vereinigte Staaten', '62,4'], ['Japan', '5,1'], ['Sonstige', '32,5']
    ]);
  });

  it('finds the header row, the columns and the as-of date of an issuer file', () => {
    const rows = lt.readTextTable(ISHARES_LIKE_CSV);
    const mapping = lt.suggestMapping(rows);
    expect(mapping.headerRow).toBe(3);
    expect(mapping.columns).toMatchObject({ ticker: 0, name: 1, sector: 2, assetClass: 3, weight: 5, country: 6, isin: null });
    expect(lt.detectAsOfDate(rows, mapping.headerRow)).toBe('2026-11-21');
  });

  it('recognises the holdings file of a swap-based ETF', () => {
    const rows = [
      [null, 'FONDSZUSAMMENSETZUNG'],
      [null, 'ETF-Name', 'Example Index Swap UCITS ETF Acc'],
      [null, 'Replikationsmethode', 'Synthetic'],
      [null, 'Name der Swap-Gegenpartei(en)', 'Bank A, Bank B'],
      ['', 'ISIN', 'Name', 'Anlageklasse', 'Gewichtung', 'Land'],
      ['', 'US0378331005', 'APPLE INC', 'Aktie', 0.05, 'Vereinigte Staaten']
    ];
    expect(lt.detectSwapEtf(rows, 4)).toBe(true);
    expect(lt.detectSwapEtf([rows[2], ...rows.slice(4)], 1)).toBe(true);
    expect(lt.detectSwapEtf([rows[1], ...rows.slice(4)], 1)).toBe(true);
    // A swap counterparty line alone, or a physical fund, is no swap ETF
    expect(lt.detectSwapEtf([rows[3], [null, 'Replikationsmethode', 'Physisch'], ...rows.slice(4)], 2)).toBe(false);
    expect(lt.detectSwapEtf(lt.readTextTable(ISHARES_LIKE_CSV), 3)).toBe(false);
    expect(lt.detectSwapEtf(rows.slice(4), 0, 'Fondszusammensetzung_Example Swap UCITS ETF.xlsx')).toBe(true);
  });

  it('parses dates in common issuer formats', () => {
    expect(lt.parseDateText('Stand: 21.11.2026')).toBe('2026-11-21');
    expect(lt.parseDateText('As of Nov 21, 2026')).toBe('2026-11-21');
    expect(lt.parseDateText('21-Nov-2026')).toBe('2026-11-21');
    expect(lt.parseDateText('2026-11-21')).toBe('2026-11-21');
    expect(lt.parseDateText('no date')).toBeNull();
  });
});

describe('ETF look-through: extracting holdings', () => {
  it('normalises countries and sectors in several languages', () => {
    expect(lt.normalizeCountry('Vereinigte Staaten')).toBe('US');
    expect(lt.normalizeCountry('United States')).toBe('US');
    expect(lt.normalizeCountry('USA')).toBe('US');
    expect(lt.normalizeCountry('Royaume-Uni')).toBe('GB');
    expect(lt.normalizeCountry('Korea (South)')).toBe('KR');
    expect(lt.normalizeCountry('jp')).toBe('JP');
    expect(lt.normalizeCountry('Sonstige')).toBe('Sonstige');
    expect(lt.normalizeSector('Informationstechnologie')).toBe('informationTechnology');
    expect(lt.normalizeSector('Nicht-Basiskonsumgüter')).toBe('consumerDiscretionary');
    expect(lt.normalizeSector('Basiskonsumgüter')).toBe('consumerStaples');
    expect(lt.normalizeSector('Consumer Staples')).toBe('consumerStaples');
    expect(lt.normalizeSector('Gesundheitswesen')).toBe('healthCare');
    expect(lt.normalizeSector('Cash und/oder Derivate')).toBe('cash');
  });

  it('reads positions, leaves out cash and derivatives and skips totals', () => {
    const rows = lt.readTextTable(ISHARES_LIKE_CSV);
    const result = lt.extractLookThrough(rows, lt.suggestMapping(rows));
    expect(result.kind).toBe('positions');
    expect(result.positions.map(p => p.name)).toEqual(['APPLE INC', 'MICROSOFT CORP', 'NESTLE SA', 'AMAZON COM INC']);
    expect(result.positions[0]).toEqual({ name: 'APPLE INC', isin: '', weight: 4.81, country: 'US', sector: 'informationTechnology' });
    expect(result.positions[2]).toMatchObject({ country: 'CH', sector: 'consumerStaples' });
    expect(result.positions[3].sector).toBe('consumerDiscretionary');
    expect(result.totalWeight).toBe(12.11);
    expect(result.cashWeight).toBe(0.3);
  });

  it('turns weights given as fractions into percent', () => {
    const rows = [['Name', 'Weight'], ['A', 0.6], ['B', 0.4]];
    const result = lt.extractLookThrough(rows, lt.suggestMapping(rows));
    expect(result.positions.map(p => p.weight)).toEqual([60, 40]);
  });

  it('uses a table without name or ISIN as a country split', () => {
    const rows = lt.readTextTable('Vereinigte Staaten 62,4 %\nJapan 5,1 %\nUSA 2,5 %\nSonstige 30,0 %');
    const mapping = lt.suggestMapping(rows);
    expect(mapping).toMatchObject({ headerRow: -1, columns: { country: 0, weight: 1, name: null } });
    const result = lt.extractLookThrough(rows, mapping);
    expect(result.kind).toBe('breakdown');
    expect(result.positions).toEqual([]);
    expect(result.countries).toEqual([['US', 64.9], ['Sonstige', 30], ['JP', 5.1]]);
    expect(result.sectors).toBeNull();
  });

  it('reports a missing weight column and files without usable rows', () => {
    expect(() => lt.extractLookThrough([['Name'], ['A']], { headerRow: 0, columns: { name: 0 } }))
      .toThrow(expect.objectContaining({ code: 'LOOKTHROUGH_NO_WEIGHT' }));
    expect(() => lt.extractLookThrough([['Name', 'Weight'], ['A', 'x']], { headerRow: 0, columns: { name: 0, weight: 1 } }))
      .toThrow(expect.objectContaining({ code: 'LOOKTHROUGH_EMPTY' }));
  });
});

describe('ETF look-through: xlsx files', () => {
  it('reads the first worksheet with shared, inline and plain strings and numbers', async () => {
    const rows = await readXlsxRows(buildZip(XLSX_FILES));
    expect(rows[0]).toEqual(['Index composition as of 21/11/2026']);
    expect(rows[1]).toEqual([]);
    expect(rows[2]).toEqual(['Name', 'ISIN', null, 'Weight']);
    expect(rows[3]).toEqual(['Apple Inc.', 'US0378331005', null, 0.0481]);
    expect(rows[4]).toEqual(['AT&T Inc', 'US00206R1023', null, 0.95]);

    const mapping = lt.suggestMapping(rows);
    expect(mapping.headerRow).toBe(2);
    expect(lt.detectAsOfDate(rows, mapping.headerRow)).toBe('2026-11-21');
    const result = lt.extractLookThrough(rows, mapping);
    expect(result.positions.map(p => [p.isin, p.weight])).toEqual([['US0378331005', 4.81], ['US00206R1023', 95]]);
  });

  it('rejects files that are not xlsx, including the old .xls format', async () => {
    await expect(readXlsxRows(new TextEncoder().encode('Name;Weight'))).rejects.toBeInstanceOf(XlsxError);
    const xls = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
    await expect(readXlsxRows(xls)).rejects.toMatchObject({ code: 'XLS_UNSUPPORTED' });
  });
});

describe('ETF look-through: portfolio calculation', () => {
  const world = {
    asOf: '2026-10-31',
    positions: [
      ['APPLE INC', 'US0378331005', 5, 'US', 'informationTechnology'],
      ['MICROSOFT CORP', 'US5949181045', 4, 'US', 'informationTechnology'],
      ['NESTLE SA', 'CH0038863350', 1, 'CH', 'consumerStaples'],
      ['TOYOTA MOTOR CORP', 'JP3633400001', 1, 'JP', 'consumerDiscretionary']
    ]
  };
  // Another issuer, names only: matched to the ISINs of the first file by name
  const tech = {
    asOf: '2026-11-21',
    positions: [
      ['Apple Inc.', '', 10, 'US', 'informationTechnology'],
      ['Microsoft Corporation', '', 2, 'US', 'informationTechnology'],
      ['NVIDIA Corp', '', 8, 'US', 'informationTechnology']
    ]
  };
  const items = [
    { id: 1, name: 'World ETF', isin: 'IE00B4L5Y983', type: 'ETF', curVal: 10000 },
    { id: 2, name: 'Tech ETF', isin: 'LU1681038243', type: 'ETF', curVal: 5000 },
    { id: 3, name: 'Sustainable ETF', isin: 'LU2679277744', type: 'ETF', curVal: 2000 },
    { id: 4, name: 'Bond fund', isin: 'DE000ETFL474', type: 'Fund', curVal: 1000 },
    { id: 5, name: 'Apple', isin: 'US0378331005', type: 'Stock', curVal: 500 },
    { id: 6, name: 'Gold', isin: '', type: 'Other', curVal: 9999 },
    { id: 7, name: 'Sold ETF', isin: 'IE00BK5BQT80', type: 'ETF', curVal: 0 }
  ];
  const etfData = {
    IE00B4L5Y983: world,
    LU1681038243: tech,
    LU2679277744: { asOf: '2026-09-30', positions: [], countries: [['US', 50], ['DE', 30], ['', 10]], sectors: null }
  };

  it('values funds and shares and reports coverage', () => {
    const result = lt.computeLookThrough(items, etfData);
    expect(result.funds.map(f => [f.id, f.status])).toEqual([[1, 'full'], [2, 'full'], [3, 'partial'], [4, 'none']]);
    expect(result.stocks.map(s => s.id)).toEqual([5]);
    expect(result.fundValue).toBe(18000);
    expect(result.totalValue).toBe(18500);
    expect(result.coverage).toMatchObject({ fundsWithData: 3, fundsFull: 2, valueWithData: 17000, oldestAsOf: '2026-09-30' });
    expect(result.coverage.share).toBeCloseTo(17000 / 18000);
  });

  it('sums the exposure to a company across funds and direct shares', () => {
    const result = lt.computeLookThrough(items, etfData);
    const apple = result.companies.find(c => c.isin === 'US0378331005');
    // 5 % of 10,000 + 10 % of 5,000 + 500 directly
    expect(apple.value).toBeCloseTo(1500);
    expect(apple.sources.map(s => s.name).sort()).toEqual(['Apple', 'Tech ETF', 'World ETF']);
    expect(apple.sources.find(s => s.direct)).toBeTruthy();
    expect(result.companies[0].key).toBe('US0378331005');
    const nvidia = result.companies.find(c => c.name === 'NVIDIA Corp');
    expect(nvidia).toMatchObject({ isin: '', value: 400 });
  });

  it('splits by country with buckets for missing data, rest and unknown', () => {
    const result = lt.computeLookThrough(items, etfData);
    const byKey = Object.fromEntries(result.countries.map(c => [c.key, c.value]));
    // World: US 9 % of 10,000; Tech: 20 % of 5,000; Sustainable: 50 % of 2,000; Apple shares 500
    expect(byKey.US).toBeCloseTo(900 + 1000 + 1000 + 500);
    expect(byKey.DE).toBeCloseTo(600);
    expect(byKey[lt.BUCKET_UNKNOWN]).toBeCloseTo(200);
    expect(byKey[lt.BUCKET_NO_DATA]).toBe(1000);
    expect(byKey[lt.BUCKET_REST]).toBeCloseTo(8900 + 4000 + 200);
    const total = result.countries.reduce((s, c) => s + c.value, 0);
    expect(total).toBeCloseTo(result.totalValue);
    // Special buckets come last
    expect(result.countries.at(-1).key.startsWith('__')).toBe(true);
  });

  it('computes the pairwise overlap of funds with a holdings list', () => {
    const { overlap } = lt.computeLookThrough(items, etfData);
    expect(overlap.funds.map(f => f.id)).toEqual([1, 2]);
    // Shared: Apple min(5, 10) + Microsoft min(4, 2)
    expect(overlap.matrix[0][1]).toEqual({ overlap: 7, shared: 2 });
    expect(overlap.matrix[1][0]).toEqual({ overlap: 7, shared: 2 });
    const shared = lt.sharedCompanies(world, tech);
    expect(shared.map(c => [c.name, c.weightA, c.weightB])).toEqual([['APPLE INC', 5, 10], ['MICROSOFT CORP', 4, 2]]);
  });

  it('summarises the overlap across all funds (#61)', () => {
    const result = lt.computeLookThrough(items, etfData);
    const { summary } = result.overlap;
    // Held by both: Apple, Microsoft. World 9 % of 10,000 + Tech 12 % of 5,000 = 1,500;
    // only in one fund: World 2 % (200) + Tech 8 % (400) = 600
    expect(summary.listedValue).toBeCloseTo(2100);
    expect(summary.multiValue).toBeCloseTo(1500);
    expect(summary.multiShare).toBeCloseTo(1500 / 2100);
    expect(summary).toMatchObject({ companies: 5, multiCompanies: 2 });
    expect(summary.byHolders.map(b => [b.holders, b.companies])).toEqual([[1, 3], [2, 2], [3, 0], [4, 0]]);
    const world = summary.funds.find(f => f.id === 1);
    expect(world).toMatchObject({ unique: 2, shared: 9, sharedCompanies: 2, count: 4, partner: { id: 2, name: 'Tech ETF', overlap: 7 } });
    expect(world.sharedShare).toBeCloseTo(9 / 11);
    const apple = result.companies.find(c => c.isin === 'US0378331005');
    expect(apple.fundCount).toBe(2);
  });

  it('matches company names across issuers', () => {
    expect(lt.companyNameKey('ALPHABET INC-CL A')).toBe(lt.companyNameKey('Alphabet Inc. Class A'));
    expect(lt.companyNameKey('ALPHABET INC-CL A')).not.toBe(lt.companyNameKey('ALPHABET INC-CL C'));
    expect(lt.companyNameKey('Microsoft Corporation')).toBe(lt.companyNameKey('MICROSOFT CORP'));
    expect(lt.companyNameKey('ASML Holding N.V.')).toBe(lt.companyNameKey('ASML HOLDING NV'));
  });
});

describe('ETF look-through: filling missing countries and sectors (#60)', () => {
  it('maps GICS industry groups and other sector labels to their sector', () => {
    const cases = {
      'Investitionsgüter': 'industrials',
      'Capital Goods': 'industrials',
      Transportwesen: 'industrials',
      'Software & Dienste': 'informationTechnology',
      'Technology Hardware & Equipment': 'informationTechnology',
      'Automobile & Komponenten': 'consumerDiscretionary',
      'Gebrauchsgüter & Bekleidung': 'consumerDiscretionary',
      'Lebensmittel, Getränke & Tabak': 'consumerStaples',
      'Lebensmittel- und Basisartikeleinzelhandel': 'consumerStaples',
      'Household & Personal Products': 'consumerStaples',
      Banken: 'financials',
      'Commercial Banks': 'financials',
      Pharmazeutika: 'healthCare',
      'Media & Entertainment': 'communicationServices',
      'Öl & Gas': 'energy',
      'Gas Utilities': 'utilities',
      Energieversorger: 'utilities',
      'Metalle & Bergbau': 'materials',
      'Roh-, Hilfs- & Betriebsstoffe': 'materials',
      Informationstechnologie: 'informationTechnology',
      Finanzwesen: 'financials',
      Industrie: 'industrials'
    };
    for (const [label, sector] of Object.entries(cases)) expect([label, lt.normalizeSector(label)]).toEqual([label, sector]);
  });

  it('derives the country of issue from an ISIN', () => {
    expect(lt.countryFromIsin('US5949181045')).toBe('US');
    expect(lt.countryFromIsin('NL0010273215')).toBe('NL');
    expect(lt.countryFromIsin('XS0000000009')).toBe('');
    expect(lt.countryFromIsin('US5949181046')).toBe('');
  });

  // A file without country and sector columns (like UBS) next to one with them
  const noColumns = {
    asOf: '2026-11-21',
    positions: [
      ['MICROSOFT CORP', 'US5949181045', 6, '', ''],
      ['ASML HOLDING NV', 'NL0010273215', 2, '', ''],
      ['UNKNOWN CO', '', 2, '', '']
    ]
  };
  const withColumns = {
    asOf: '2026-11-21',
    positions: [
      ['Microsoft Corp', 'US5949181045', 8, 'US', 'informationTechnology'],
      ['Apple Inc', 'US0378331005', 10, 'US', 'informationTechnology']
    ]
  };
  const items = [
    { id: 1, name: 'UBS World', isin: 'LU0629459743', type: 'ETF', curVal: 10000 },
    { id: 2, name: 'Nasdaq', isin: 'LU1681038243', type: 'ETF', curVal: 5000 }
  ];

  it('takes country and sector of a company from another fund, else the country from the ISIN', () => {
    const result = lt.computeLookThrough(items, { LU0629459743: noColumns, LU1681038243: withColumns });
    const byIsin = Object.fromEntries(result.companies.map(c => [c.isin || c.name, c]));
    expect(byIsin.US5949181045).toMatchObject({ country: 'US', sector: 'informationTechnology', countryFromIsin: false });
    expect(byIsin.NL0010273215).toMatchObject({ country: 'NL', sector: '', countryFromIsin: true });
    expect(byIsin['UNKNOWN CO']).toMatchObject({ country: '', sector: '' });

    const countries = Object.fromEntries(result.countries.map(c => [c.key, c.value]));
    // UBS: Microsoft 600 → US (from the other fund), ASML 200 → NL (ISIN), unknown 200; Nasdaq: 900 US
    expect(countries.US).toBeCloseTo(1500);
    expect(countries.NL).toBeCloseTo(200);
    expect(countries[lt.BUCKET_UNKNOWN]).toBeCloseTo(200);
    const sectors = Object.fromEntries(result.sectors.map(c => [c.key, c.value]));
    expect(sectors.informationTechnology).toBeCloseTo(1500);
    expect(sectors[lt.BUCKET_UNKNOWN]).toBeCloseTo(400);

    const ubs = result.funds.find(f => f.id === 1);
    expect(ubs.missing.country).toBe(1);
    expect(ubs.missing.sector).toBe(1);
    expect(ubs.missing.unknownCountry).toBeCloseTo(0.2);
    expect(ubs.missing.unknownSector).toBeCloseTo(0.4);
    expect(result.funds.find(f => f.id === 2).missing).toMatchObject({ country: 0, sector: 0 });
  });

  it('prefers a pasted split over the filled positions', () => {
    const withSplit = { ...noColumns, countries: [['US', 70], ['NL', 30]] };
    const result = lt.computeLookThrough(items, { LU0629459743: withSplit, LU1681038243: withColumns });
    const countries = Object.fromEntries(result.countries.map(c => [c.key, c.value]));
    expect(countries.US).toBeCloseTo(7000 + 900);
    expect(countries[lt.BUCKET_UNKNOWN]).toBeUndefined();
    expect(result.funds.find(f => f.id === 1).missing.unknownCountry).toBe(0);
  });
});

describe('ETF look-through: storage in the portfolio', () => {
  const snapshot = (positions, extra = {}) => ({ asOf: '2026-11-21', source: 'holdings.csv', importedAt: '2026-11-27T10:00:00Z', positions, ...extra });

  it('stores data per ISIN, merges splits and removes it with the holding', () => {
    const doc = store.emptyDoc();
    const id = store.createHolding(doc, { name: 'World ETF', isin: 'IE00B4L5Y983', type: 'ETF' });
    store.setEtfData(doc, id, snapshot([['Apple', 'US0378331005', 5, 'US', 'informationTechnology']]));
    expect(Object.keys(doc.etfData)).toEqual(['IE00B4L5Y983']);

    // A sector split keeps the holdings list
    store.setEtfData(doc, id, snapshot([], { sectors: [['informationTechnology', 25]] }));
    expect(doc.etfData.IE00B4L5Y983.positions).toHaveLength(1);
    expect(doc.etfData.IE00B4L5Y983.sectors).toEqual([['informationTechnology', 25]]);
    // A new holdings list replaces everything
    store.setEtfData(doc, id, snapshot([['Microsoft', 'US5949181045', 4, 'US', '']]));
    expect(doc.etfData.IE00B4L5Y983.sectors).toBeNull();
    expect(doc.etfData.IE00B4L5Y983.positions[0][0]).toBe('Microsoft');

    expect(() => store.setEtfData(doc, id, snapshot([]))).toThrow(expect.objectContaining({ code: 'LOOKTHROUGH_EMPTY' }));
    store.deleteHolding(doc, id);
    expect(doc.etfData).toEqual({});
  });

  it('keeps data of a holding without ISIN and moves it when an ISIN is added', () => {
    const doc = store.emptyDoc();
    const id = store.createHolding(doc, { name: 'Fund without ISIN', type: 'Fund' });
    store.setEtfData(doc, id, snapshot([['Apple', '', 5, 'US', '']]));
    expect(Object.keys(doc.etfData)).toEqual([`holding-${id}`]);
    store.updateHolding(doc, id, { isin: 'LU2679277744' });
    expect(Object.keys(doc.etfData)).toEqual(['LU2679277744']);
    store.deleteEtfData(doc, id);
    expect(doc.etfData).toEqual({});
  });

  it('survives JSON export and import, also for holdings without ISIN', () => {
    const doc = store.emptyDoc();
    const withIsin = store.createHolding(doc, { name: 'World ETF', isin: 'IE00B4L5Y983', type: 'ETF' });
    const without = store.createHolding(doc, { name: 'Fund', type: 'Fund' });
    store.setEtfData(doc, withIsin, snapshot([['Apple', 'US0378331005', 5, 'US', '']]));
    store.setEtfData(doc, without, snapshot([], { countries: [['US', 60]] }));

    const exported = JSON.parse(JSON.stringify(store.toView(doc)));
    exported.etfData['holding-999'] = snapshot([['Orphan', '', 1, '', '']]);
    const imported = store.importPortfolio(exported);
    const fund = imported.holdings.find(h => h.name === 'Fund');
    expect(Object.keys(imported.etfData).sort()).toEqual(['IE00B4L5Y983', `holding-${fund.id}`]);
    expect(imported.etfData.IE00B4L5Y983.positions).toEqual([['Apple', 'US0378331005', 5, 'US', '']]);
  });

  it('drops invalid stored rows', () => {
    const clean = lt.sanitizeEtfSnapshot({
      asOf: 'yesterday',
      positions: [['A', 'NOTANISIN', '5', 'US', ''], ['', '', 1, '', ''], ['B', '', 'x', '', ''], 'garbage'],
      countries: [['US', 'abc']]
    });
    expect(clean).toMatchObject({ asOf: null, positions: [['A', '', 5, 'US', '']], countries: null, sectors: null });
    expect(lt.sanitizeEtfSnapshot({ positions: [] })).toBeNull();
  });
});

describe('EU total (#65)', () => {
  it('lists the 27 member states, without UK, CH and NO', () => {
    expect(lt.EU_MEMBER_STATES).toHaveLength(27);
    expect(new Set(lt.EU_MEMBER_STATES).size).toBe(27);
    for (const code of ['GB', 'CH', 'NO', 'EL']) expect(lt.EU_MEMBER_STATES).not.toContain(code);
  });

  it('sums EU countries and an "EU" bucket, ignoring other buckets', () => {
    const countries = [
      { key: 'US', value: 6000, share: 0.6 },
      { key: 'DE', value: 1000, share: 0.1 },
      { key: 'FR', value: 800, share: 0.08 },
      { key: 'GB', value: 500, share: 0.05 },
      { key: 'CH', value: 400, share: 0.04 },
      { key: 'NL', value: 300, share: 0.03 },
      { key: 'EU', value: 100, share: 0.01 },
      { key: lt.BUCKET_UNKNOWN, value: 900, share: 0.09 }
    ];
    const eu = lt.euTotal(countries);
    expect(eu.value).toBe(2200);
    expect(eu.share).toBeCloseTo(0.22, 10);
    expect(eu.countries).toBe(3);
  });

  it('returns null without EU exposure', () => {
    expect(lt.euTotal([{ key: 'US', value: 10, share: 1 }])).toBeNull();
    expect(lt.euTotal(null)).toBeNull();
  });

  it('recognises "Europäische Union" from a fund file as the EU bucket', () => {
    expect(lt.normalizeCountry('Europäische Union')).toBe('EU');
  });
});
