// Which chart series the user has hidden by clicking the legend (issue #9).
// Pure logic without DOM access, so it can be tested in Node.
//
// State shape: { [chartId]: [seriesKey, ...] }. It is persisted per user in
// one storage entry: { [userId]: state }.

export const STORAGE_KEY = 'wealth_deck_hidden_series';

/** Parses persisted state; anything malformed yields an empty object. */
export function parseStoredState(raw) {
  if (typeof raw !== 'string' || !raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Returns the hidden-series state of one user, dropping invalid entries. */
export function stateForUser(allUsers, userId) {
  const raw = allUsers?.[String(userId ?? 'anonymous')];
  if (!raw || typeof raw !== 'object') return {};
  const state = {};
  for (const [chartId, keys] of Object.entries(raw)) {
    if (Array.isArray(keys)) state[chartId] = keys.map(String);
  }
  return state;
}

/** Returns a new state with `key` toggled for `chartId`. */
export function toggleHidden(state, chartId, key) {
  const current = new Set(state[chartId] || []);
  const k = String(key);
  if (current.has(k)) current.delete(k);
  else current.add(k);
  const next = { ...state };
  if (current.size) next[chartId] = [...current];
  else delete next[chartId];
  return next;
}

export function isHidden(state, chartId, key) {
  return (state[chartId] || []).includes(String(key));
}

/** The stable key of a series or slice; falls back to its name/label. */
export function seriesKey(item) {
  return String(item.key ?? item.name ?? item.label);
}

/** Splits items into visible ones, keeping their original index for colours/hover. */
export function visibleItems(state, chartId, items) {
  return items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => !isHidden(state, chartId, seriesKey(item)));
}

/** Min/max of all non-null values of the given series (for axis scaling). */
export function valueRange(seriesList) {
  let min = Infinity;
  let max = -Infinity;
  for (const s of seriesList) {
    for (const v of s.data) {
      if (v == null || Number.isNaN(v)) continue;
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  return min === Infinity ? null : { min, max };
}

/**
 * Small store around the pure helpers, bound to a Storage-like object
 * (localStorage in the browser). Storage errors are ignored: hiding series
 * still works, it is just not remembered.
 */
export function createVisibilityStore(storage) {
  let userId = 'anonymous';
  let state = {};

  const readAll = () => {
    try {
      return parseStoredState(storage?.getItem(STORAGE_KEY));
    } catch {
      return {};
    }
  };

  return {
    setUser(id) {
      userId = String(id ?? 'anonymous');
      state = stateForUser(readAll(), userId);
    },
    isHidden(chartId, key) {
      return isHidden(state, chartId, key);
    },
    toggle(chartId, key) {
      state = toggleHidden(state, chartId, key);
      try {
        const all = readAll();
        all[userId] = state;
        storage?.setItem(STORAGE_KEY, JSON.stringify(all));
      } catch {
        // storage unavailable (private mode, quota); keep in-memory state
      }
    },
    visibleItems(chartId, items) {
      return visibleItems(state, chartId, items);
    },
    // Drop the remembered state of a user, e.g. after their data or account was deleted (#41).
    forgetUser(id) {
      const key = String(id ?? 'anonymous');
      if (key === userId) state = {};
      try {
        const all = readAll();
        delete all[key];
        storage?.setItem(STORAGE_KEY, JSON.stringify(all));
      } catch {
        // storage unavailable; nothing remembered
      }
    }
  };
}
