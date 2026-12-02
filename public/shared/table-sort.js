// Column sorting for tables (issue #82). Pure logic without DOM access, so it
// can be tested in Node.
//
// A sort is { key, dir } with dir 'asc' or 'desc'; null means the original
// order. The state of all tables is persisted in one storage entry:
// { [tableId]: { key, dir } }.

export const STORAGE_KEY = 'wealth_deck_table_sort';

const DIRECTIONS = ['asc', 'desc'];

/** Clicking a column cycles: ascending -> descending -> original order. */
export function nextSort(current, key) {
  if (!current || current.key !== key) return { key, dir: 'asc' };
  if (current.dir === 'asc') return { key, dir: 'desc' };
  return null;
}

/** Returns a valid sort for one of `allowedKeys`, or null. */
export function normalizeSort(sort, allowedKeys) {
  if (!sort || typeof sort !== 'object') return null;
  if (!allowedKeys.includes(sort.key) || !DIRECTIONS.includes(sort.dir)) return null;
  return { key: sort.key, dir: sort.dir };
}

const isEmpty = (v) => v == null || v === '' || (typeof v === 'number' && Number.isNaN(v));

/**
 * Sorts rows by the value that `getters[sort.key]` returns for each row:
 * numbers numerically, everything else as text (locale-aware, "2" before
 * "10"). Empty values (null, undefined, '', NaN) always come last, in both
 * directions. `tieBreakers` (getter keys, ascending) decide between equal
 * values; rows keep their original order when everything is equal or no sort
 * is set. Does not mutate `rows`.
 */
export function sortRows(rows, sort, getters, { locale, tieBreakers = [] } = {}) {
  if (!sort || !getters[sort.key]) return [...rows];
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
  const factor = sort.dir === 'desc' ? -1 : 1;
  const keys = [sort.key, ...tieBreakers.filter(k => k !== sort.key && getters[k])];
  const compare = (x, y) => {
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    return collator.compare(String(x), String(y));
  };
  return rows
    .map((row, index) => ({ row, index, values: keys.map(k => getters[k](row)) }))
    .sort((a, b) => {
      for (let i = 0; i < keys.length; i++) {
        const x = a.values[i];
        const y = b.values[i];
        if (isEmpty(x) || isEmpty(y)) {
          if (isEmpty(x) && isEmpty(y)) continue;
          return isEmpty(x) ? 1 : -1;
        }
        const cmp = compare(x, y);
        // Only the clicked column flips direction; tie-breakers stay ascending.
        if (cmp !== 0) return i === 0 ? Math.sign(cmp) * factor : Math.sign(cmp);
      }
      return a.index - b.index;
    })
    .map(x => x.row);
}

/**
 * Small store bound to a Storage-like object (localStorage in the browser).
 * Storage errors are ignored: sorting still works, it is just not remembered.
 */
export function createSortStore(storage) {
  const readAll = () => {
    try {
      const parsed = JSON.parse(storage?.getItem(STORAGE_KEY) || '{}');
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  };

  return {
    get(tableId, allowedKeys) {
      return normalizeSort(readAll()[tableId], allowedKeys);
    },
    set(tableId, sort) {
      try {
        const all = readAll();
        if (sort) all[tableId] = sort;
        else delete all[tableId];
        storage?.setItem(STORAGE_KEY, JSON.stringify(all));
      } catch {
        // storage unavailable (private mode, quota); nothing remembered
      }
    }
  };
}
