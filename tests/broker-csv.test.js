import { describe, expect, it } from 'vitest';
import {
  decodeCsvBytes,
  detectCsvFormat,
  parseBrokerCsv,
  parseGermanDate,
  parseGermanNumber,
  splitCsvLine,
  wknFromIsin
} from '../public/shared/broker-csv.js';
import * as store from '../public/shared/portfolio-store.js';

// Synthetic exports shaped like the real files (#11). Names and numbers are made up.
const ING_CSV = [
  'Ausgeführte Orders vom 01.03.2026 10:00;Kunde;[Erika Mustermann]',
  '',
  'Depotnummer;1234567890',
  '',
  'Orderart;Ausführungsdatum;Ordernummer;ISIN;Wertpapiername;Stück/Nominale;Einheitskennzeichen;Limit;Start Buy/Stop Loss;Abstand;Limittyp;Ausführungskurs;Währung;Status',
  'Kauf;02.02.2026;900000003;IE00TEST0001;TEST WORLD UCITS ETF ACC;1,5;Stück;;;;Billigst;66,67;EUR;Ausgeführt',
  'Kauf;02.01.2026;900000002;IE00TEST0001;TEST WORLD UCITS ETF ACC;2,0;Stück;;;;Billigst;50,00;EUR;Ausgeführt',
  'Verkauf;15.01.2026;900000001;DE000ABC1234;MUSTER AKTIE;10;Stück;12,00;;;Limit;12,50;EUR;Ausgeführt',
  'Kauf;16.01.2026;900000004;DE000ABC1234;MUSTER AKTIE;3;Stück;;;;Billigst;1.234,50;EUR;Gestrichen',
  ''
].join('\r\n');

const UMWELTBANK_CSV = '﻿' + [
  'Bankname;Beispielbank AG',
  '',
  'Depotumsatzanzeige',
  '',
  'BIC;TESTDEFFXXX;;;Datum/Uhrzeit;01.03.2026/10:00',
  'Konto;DE00000000000000000000;;;Depot;99999999',
  'Auftraggeber;Max Mustermann;;;Depotinhaber;Max Mustermann',
  '',
  'Wertpapierart; Name; WKN; Geschäftsart; Datum; Auftrags-Nr.; Stück/Nominal; Ausführungskurs; Währung; Stückzinsen in EUR; Kurswert inkl. Stückzinsen in EUR; Spesen in EUR; Steuern in EUR; Abrechnungsbetrag; ',
  'Aktienfonds; GREEN TEST UCITS-ETF EUR ACC; TST001; TRANSAKTIONSART_KAEUFE; 02.02.2026; 1000000002; 4,00; 12,5000; EUR; 0,00; 50,00; 0,00; 0,00; 50,00; ',
  'Aktienfonds; GREEN TEST UCITS-ETF EUR ACC; TST001; TRANSAKTIONSART_KAEUFE; 02.01.2026; 1000000001; 5,00; 10,0000; EUR; 0,00; 50,00; 0,00; 0,00; 50,00; ',
  'Aktienfonds; GREEN TEST UCITS-ETF EUR ACC; TST001; TRANSAKTIONSART_UNBEKANNT; 03.01.2026; 1000000003; 1,00; 10,0000; EUR; 0,00; 10,00; 0,00; 0,00; 10,00; '
].join('\n');

const latin1 = (text) => new Uint8Array(Buffer.from(text, 'latin1'));
const utf8 = (text) => new Uint8Array(Buffer.from(text, 'utf8'));

describe('broker CSV parsing (#11)', () => {
  it('decodes Windows-1252 and UTF-8 with BOM', () => {
    expect(decodeCsvBytes(latin1('Stück;Währung'))).toBe('Stück;Währung');
    expect(decodeCsvBytes(utf8('﻿Geschäftsart'))).toBe('Geschäftsart');
  });

  it('parses German numbers, dates and CSV cells', () => {
    expect(parseGermanNumber('1.234,56')).toBe(1234.56);
    expect(parseGermanNumber('0,34101')).toBe(0.34101);
    expect(parseGermanNumber('')).toBeNull();
    expect(parseGermanNumber('abc')).toBeNaN();
    expect(parseGermanDate('01.07.2026')).toBe('2026-07-01');
    expect(parseGermanDate('31.02.2026')).toBeNull();
    expect(splitCsvLine('a; "b;c" ;d; ')).toEqual(['a', 'b;c', 'd', '']);
    expect(wknFromIsin('DE000ETFL474')).toBe('ETFL47');
    expect(wknFromIsin('LU1681038243')).toBe('');
  });

  it('detects both formats and rejects other files', () => {
    expect(detectCsvFormat(ING_CSV)).toBe('ing');
    expect(detectCsvFormat(UMWELTBANK_CSV)).toBe('umweltbank');
    expect(detectCsvFormat('a;b;c\n1;2;3')).toBeNull();
    expect(() => parseBrokerCsv('a;b;c')).toThrow(expect.objectContaining({ code: 'CSV_UNKNOWN_FORMAT' }));
  });

  it('reads ING executed orders (ISIN, Windows-1252)', () => {
    const result = parseBrokerCsv(decodeCsvBytes(latin1(ING_CSV)));
    expect(result.format).toBe('ing');
    expect(result.transactions).toHaveLength(3);
    expect(result.skipped).toEqual([{ line: 9, reason: 'NOT_EXECUTED' }]);
    expect(result.transactions[0]).toEqual({
      date: '2026-02-02', type: 'buy', isin: 'IE00TEST0001', wkn: '', name: 'TEST WORLD UCITS ETF ACC',
      securityType: 'ETF', shares: 1.5, price: 66.67, currency: 'EUR', amount: 100.01,
      fees: null, taxes: null, orderNo: '900000003'
    });
    expect(result.transactions[2]).toMatchObject({ type: 'sell', shares: 10, price: 12.5, amount: 125 });
  });

  it('reads UmweltBank Depotumsätze (WKN, settlement amounts)', () => {
    const result = parseBrokerCsv(decodeCsvBytes(utf8(UMWELTBANK_CSV)));
    expect(result.format).toBe('umweltbank');
    expect(result.transactions).toHaveLength(2);
    expect(result.skipped).toEqual([{ line: 12, reason: 'UNKNOWN_TYPE' }]);
    expect(result.transactions[1]).toEqual({
      date: '2026-01-02', type: 'buy', isin: '', wkn: 'TST001', name: 'GREEN TEST UCITS-ETF EUR ACC',
      securityType: 'ETF', shares: 5, price: 10, currency: 'EUR', amount: 50,
      fees: 0, taxes: 0, orderNo: '1000000001'
    });
  });
});

describe('transaction import into the portfolio (#11)', () => {
  const ing = () => parseBrokerCsv(ING_CSV);
  const umweltbank = () => parseBrokerCsv(UMWELTBANK_CSV);

  it('suggests holdings by ISIN or WKN (incl. WKN inside a German ISIN)', () => {
    const doc = store.emptyDoc();
    store.createBroker(doc, { name: 'ING' });
    const sharesId = store.createHolding(doc, { name: 'Muster', wkn: 'ABC123', broker: 'ING', year: 2026 });
    const plan = store.planTransactionImport(doc, { source: 'ing', broker: 'ING', transactions: ing().transactions });
    expect(plan.newCount).toBe(3);
    expect(plan.duplicateCount).toBe(0);
    expect(plan.securities).toEqual([
      expect.objectContaining({ key: 'IE00TEST0001', holdingId: null, count: 2, netShares: 3.5 }),
      expect.objectContaining({ key: 'DE000ABC1234', wkn: 'ABC123', holdingId: sharesId, netShares: -10 })
    ]);
  });

  it('creates broker and holdings, counts shares and skips re-imports', () => {
    const doc = store.emptyDoc();
    const result = store.importTransactions(doc, { source: 'ing', broker: 'ING', transactions: ing().transactions });
    expect(result).toEqual({ added: 3, duplicates: 0, createdHoldings: 2, createdBroker: true });

    const view = store.toView(doc);
    expect(view.brokers.map(b => b.name)).toEqual(['ING']);
    const etf = view.holdings.find(h => h.isin === 'IE00TEST0001');
    expect(etf).toMatchObject({ name: 'TEST WORLD UCITS ETF ACC', broker: 'ING', type: 'ETF', shares: 3.5, transactionCount: 2 });
    expect(view.holdings.find(h => h.isin === 'DE000ABC1234')).toMatchObject({ wkn: 'ABC123', shares: -10 });
    expect(view.transactions.map(tx => tx.date)).toEqual(['2026-02-02', '2026-01-15', '2026-01-02']);

    const again = store.importTransactions(doc, { source: 'ing', broker: 'ING', transactions: ing().transactions });
    expect(again).toEqual({ added: 0, duplicates: 3, createdHoldings: 0, createdBroker: false });
    expect(doc.transactions).toHaveLength(3);
  });

  it('adds orders to a chosen holding and fills in its missing identifiers', () => {
    const doc = store.emptyDoc();
    store.createBroker(doc, { name: 'Umweltbank' });
    const id = store.createHolding(doc, { name: 'Green ETF', broker: 'Umweltbank', year: 2026 });
    const result = store.importTransactions(doc, {
      source: 'umweltbank', broker: 'umweltbank', transactions: umweltbank().transactions, assignments: { TST001: id }
    });
    expect(result).toMatchObject({ added: 2, createdHoldings: 0, createdBroker: false });
    expect(store.toView(doc).holdings).toEqual([expect.objectContaining({ id, wkn: 'TST001', shares: 9 })]);
  });

  it('sets monthly contributions from orders and keeps monthly values', () => {
    const doc = store.emptyDoc();
    store.createBroker(doc, { name: 'Umweltbank' });
    const id = store.createHolding(doc, { name: 'Green ETF', wkn: 'TST001', broker: 'Umweltbank', year: 2026 });
    store.saveMonth(doc, { year: 2026, month: 0, entries: [{ holdingId: id, value: 51, contribution: 99 }] });
    store.importTransactions(doc, {
      source: 'umweltbank', broker: 'Umweltbank', transactions: umweltbank().transactions, syncContributions: true
    });
    const slot = doc.monthly[2026][String(id)];
    expect(slot.values.slice(0, 2)).toEqual([51, null]);
    expect(slot.contributions.slice(0, 3)).toEqual([50, 50, 0]);
  });

  it('nets buys and sells of a month into the contribution', () => {
    const doc = store.emptyDoc();
    const transactions = ing().transactions.filter(tx => tx.isin === 'DE000ABC1234');
    store.importTransactions(doc, { source: 'ing', broker: 'ING', transactions, syncContributions: true });
    const [holding] = doc.holdings;
    expect(doc.monthly[2026][String(holding.id)].contributions[0]).toBe(-125);
  });

  it('keeps transactions through JSON export/import and drops them with their holding', () => {
    const doc = store.emptyDoc();
    store.importTransactions(doc, { source: 'ing', broker: 'ING', transactions: ing().transactions });
    const copy = store.importPortfolio(JSON.parse(JSON.stringify(store.toView(doc))));
    const view = store.toView(copy);
    expect(view.transactions).toHaveLength(3);
    expect(view.holdings.find(h => h.isin === 'IE00TEST0001').shares).toBe(3.5);
    // Re-importing the CSV into the restored copy finds nothing new
    expect(store.planTransactionImport(copy, { source: 'ing', broker: 'ING', transactions: ing().transactions }).newCount).toBe(0);

    const etf = copy.holdings.find(h => h.isin === 'IE00TEST0001');
    store.deleteHolding(copy, etf.id);
    expect(copy.transactions).toHaveLength(1);
    store.deleteTransaction(copy, copy.transactions[0].id);
    expect(copy.transactions).toHaveLength(0);
    expect(() => store.deleteTransaction(copy, 999)).toThrow(expect.objectContaining({ code: 'TRANSACTION_NOT_FOUND' }));
  });

  it('requires a broker name', () => {
    expect(() => store.importTransactions(store.emptyDoc(), { source: 'ing', broker: ' ', transactions: [] }))
      .toThrow(expect.objectContaining({ code: 'BROKER_NAME_REQUIRED' }));
  });
});
