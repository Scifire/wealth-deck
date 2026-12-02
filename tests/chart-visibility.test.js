import { describe, expect, it } from 'vitest';
import {
  STORAGE_KEY,
  createVisibilityStore,
  parseStoredState,
  seriesKey,
  stateForUser,
  toggleHidden,
  valueRange,
  visibleItems
} from '../public/shared/chart-visibility.js';

const memoryStorage = (initial = {}) => {
  const data = { ...initial };
  return {
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => { data[k] = String(v); },
    data
  };
};

describe('chart visibility helpers', () => {
  it('toggles a key on and off and drops empty charts', () => {
    let state = toggleHidden({}, 'chart-a', 'total');
    expect(state).toEqual({ 'chart-a': ['total'] });
    state = toggleHidden(state, 'chart-a', 'available');
    expect(state['chart-a'].sort()).toEqual(['available', 'total']);
    state = toggleHidden(toggleHidden(state, 'chart-a', 'total'), 'chart-a', 'available');
    expect(state).toEqual({});
  });

  it('does not mutate the previous state', () => {
    const before = { 'chart-a': ['total'] };
    toggleHidden(before, 'chart-a', 'available');
    expect(before).toEqual({ 'chart-a': ['total'] });
  });

  it('treats numeric ids and their string form as the same key', () => {
    const state = toggleHidden({}, 'c', 7);
    expect(visibleItems(state, 'c', [{ key: 7 }, { key: 8 }]).map(v => v.index)).toEqual([1]);
  });

  it('keeps the original index of visible items', () => {
    const items = [{ key: 'a' }, { key: 'b' }, { key: 'c' }];
    const state = { c1: ['b'] };
    expect(visibleItems(state, 'c1', items)).toEqual([
      { item: items[0], index: 0 },
      { item: items[2], index: 2 }
    ]);
  });

  it('falls back to name or label as key', () => {
    expect(seriesKey({ name: 'Total' })).toBe('Total');
    expect(seriesKey({ label: 'Account' })).toBe('Account');
    expect(seriesKey({ key: 0, name: 'x' })).toBe('0');
  });

  it('computes the value range of visible series only', () => {
    const big = { data: [100000, 200000] };
    const small = { data: [1000, null, 3000] };
    expect(valueRange([big, small])).toEqual({ min: 1000, max: 200000 });
    expect(valueRange([small])).toEqual({ min: 1000, max: 3000 });
    expect(valueRange([{ data: [null] }])).toBeNull();
    expect(valueRange([])).toBeNull();
  });

  it('ignores malformed stored state', () => {
    expect(parseStoredState('not json')).toEqual({});
    expect(parseStoredState('[1,2]')).toEqual({});
    expect(parseStoredState(null)).toEqual({});
    expect(stateForUser({ 1: { c: 'oops', d: [1, 'x'] } }, 1)).toEqual({ d: ['1', 'x'] });
  });
});

describe('visibility store', () => {
  it('persists hidden series per user', () => {
    const storage = memoryStorage();
    const store = createVisibilityStore(storage);
    store.setUser(1);
    store.toggle('chart-a', 'total');
    expect(store.isHidden('chart-a', 'total')).toBe(true);

    store.setUser(2);
    expect(store.isHidden('chart-a', 'total')).toBe(false);
    store.toggle('chart-a', 'available');

    const reloaded = createVisibilityStore(storage);
    reloaded.setUser(1);
    expect(reloaded.isHidden('chart-a', 'total')).toBe(true);
    expect(reloaded.isHidden('chart-a', 'available')).toBe(false);
    expect(JSON.parse(storage.data[STORAGE_KEY])).toEqual({
      1: { 'chart-a': ['total'] },
      2: { 'chart-a': ['available'] }
    });
  });

  it('keeps working when storage throws', () => {
    const store = createVisibilityStore({
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); }
    });
    store.setUser(1);
    store.toggle('c', 'x');
    expect(store.isHidden('c', 'x')).toBe(true);
  });
});

describe('createVisibilityStore.forgetUser (#41)', () => {
  it('removes only the given user from storage', () => {
    const data = {};
    const storage = { getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } };
    const store = createVisibilityStore(storage);
    store.setUser(1);
    store.toggle('c', 'a');
    store.setUser(2);
    store.toggle('c', 'b');
    store.forgetUser(2);
    expect(store.isHidden('c', 'b')).toBe(false);
    store.setUser(1);
    expect(store.isHidden('c', 'a')).toBe(true);
    store.forgetUser(1);
    store.setUser(1);
    expect(store.isHidden('c', 'a')).toBe(false);
  });
});
