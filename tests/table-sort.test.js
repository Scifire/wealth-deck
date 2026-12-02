import { describe, expect, it } from 'vitest';
import { STORAGE_KEY, createSortStore, nextSort, normalizeSort, sortRows } from '../public/shared/table-sort.js';

const rows = [
  { name: 'Tagesgeld', status: 'Verfügbar', cls: 'Cash' },
  { name: 'depot ING', status: 'Gebunden', cls: 'Aktien' },
  { name: 'Bausparvertrag 2', status: 'Gebunden', cls: 'Cash' },
  { name: 'Bausparvertrag 10', status: 'Verfügbar', cls: 'Cash' }
];
const getters = { name: r => r.name, status: r => r.status, assetClass: r => r.cls };

describe('table sort', () => {
  it('cycles ascending, descending, original order', () => {
    let s = nextSort(null, 'name');
    expect(s).toEqual({ key: 'name', dir: 'asc' });
    s = nextSort(s, 'name');
    expect(s).toEqual({ key: 'name', dir: 'desc' });
    expect(nextSort(s, 'name')).toBeNull();
    expect(nextSort(s, 'status')).toEqual({ key: 'status', dir: 'asc' });
  });

  it('keeps the original order without a sort and does not mutate rows', () => {
    const copy = [...rows];
    expect(sortRows(rows, null, getters)).toEqual(rows);
    sortRows(rows, { key: 'name', dir: 'desc' }, getters);
    expect(rows).toEqual(copy);
  });

  it('sorts case-insensitively and numerically', () => {
    const names = sortRows(rows, { key: 'name', dir: 'asc' }, getters, { locale: 'de' }).map(r => r.name);
    expect(names).toEqual(['Bausparvertrag 2', 'Bausparvertrag 10', 'depot ING', 'Tagesgeld']);
    const desc = sortRows(rows, { key: 'name', dir: 'desc' }, getters, { locale: 'de' }).map(r => r.name);
    expect(desc).toEqual([...names].reverse());
  });

  it('breaks ties by name ascending, also when sorting descending', () => {
    const opts = { locale: 'de', tieBreakers: ['name'] };
    expect(sortRows(rows, { key: 'assetClass', dir: 'asc' }, getters, opts).map(r => r.name))
      .toEqual(['depot ING', 'Bausparvertrag 2', 'Bausparvertrag 10', 'Tagesgeld']);
    expect(sortRows(rows, { key: 'status', dir: 'desc' }, getters, opts).map(r => r.name))
      .toEqual(['Bausparvertrag 10', 'Tagesgeld', 'Bausparvertrag 2', 'depot ING']);
  });

  it('sorts numbers numerically and puts empty values last in both directions', () => {
    const items = [{ n: 'a', v: 10 }, { n: 'b', v: null }, { n: 'c', v: -2 }, { n: 'd', v: 2.5 }, { n: 'e', v: Number.NaN }];
    const g = { name: r => r.n, value: r => r.v };
    expect(sortRows(items, { key: 'value', dir: 'asc' }, g).map(r => r.n)).toEqual(['c', 'd', 'a', 'b', 'e']);
    expect(sortRows(items, { key: 'value', dir: 'desc' }, g).map(r => r.n)).toEqual(['a', 'd', 'c', 'b', 'e']);
    expect(sortRows(items, { key: 'value', dir: 'desc' }, g, { tieBreakers: ['name'] }).map(r => r.n)).toEqual(['a', 'd', 'c', 'b', 'e']);
  });

  it('rejects unknown keys and directions', () => {
    expect(normalizeSort({ key: 'name', dir: 'asc' }, ['name'])).toEqual({ key: 'name', dir: 'asc' });
    expect(normalizeSort({ key: 'value', dir: 'asc' }, ['name'])).toBeNull();
    expect(normalizeSort({ key: 'name', dir: 'up' }, ['name'])).toBeNull();
    expect(normalizeSort('x', ['name'])).toBeNull();
  });

  it('persists per table and survives broken storage', () => {
    const data = {};
    const storage = { getItem: k => data[k] ?? null, setItem: (k, v) => { data[k] = v; } };
    const store = createSortStore(storage);
    store.set('accounts', { key: 'status', dir: 'desc' });
    expect(createSortStore(storage).get('accounts', ['status'])).toEqual({ key: 'status', dir: 'desc' });
    store.set('accounts', null);
    expect(JSON.parse(data[STORAGE_KEY])).toEqual({});

    data[STORAGE_KEY] = '{not json';
    expect(store.get('accounts', ['status'])).toBeNull();
    const throwing = createSortStore({ getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } });
    expect(() => throwing.set('accounts', { key: 'name', dir: 'asc' })).not.toThrow();
    expect(throwing.get('accounts', ['name'])).toBeNull();
  });
});
