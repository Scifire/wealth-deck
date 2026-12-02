/**
 * Movable and resizable tiles per tab (#78): the pure layout logic.
 *
 * Every tab is a grid of GRID_COLUMNS columns. Tiles are placed in order, row by
 * row; a tile spans `w` columns and is either as high as its content (h = null)
 * or `h` steps of ROW_HEIGHT pixels. A tab's defaults come from its markup; the
 * stored layout only holds what the user changed:
 *
 *   { order: [tileId, ...], tiles: { [tileId]: { w?, h?, hidden? } } }
 *
 * Tiles that are not in the stored layout (e.g. added by an update) keep their
 * default size and place; stored ids that no longer exist are ignored.
 */

export const GRID_COLUMNS = 12;
export const TABLET_COLUMNS = 6;
export const ROW_HEIGHT = 40;
export const MIN_W = 2;
export const MIN_H = 2;
export const MAX_H = 40;
export const LAYOUT_TABS = ['overview', 'holdings', 'lookthrough', 'distributions', 'tax', 'performance', 'monthly'];

const MAX_TILES = 500;
const TILE_ID_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;

export const isTileId = (id) => typeof id === 'string' && TILE_ID_RE.test(id);

const clampInt = (value, min, max) => Math.min(max, Math.max(min, Math.round(value)));

/** Valid stored layout of one tab, or null when nothing usable is left. */
export function sanitizeTabLayout(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const order = Array.isArray(raw.order)
    ? [...new Set(raw.order.filter(isTileId))].slice(0, MAX_TILES)
    : [];
  const tiles = {};
  if (raw.tiles && typeof raw.tiles === 'object' && !Array.isArray(raw.tiles)) {
    for (const [id, tile] of Object.entries(raw.tiles).slice(0, MAX_TILES)) {
      if (!isTileId(id) || !tile || typeof tile !== 'object') continue;
      const clean = {};
      if (Number.isFinite(tile.w)) clean.w = clampInt(tile.w, MIN_W, GRID_COLUMNS);
      if (Number.isFinite(tile.h)) clean.h = clampInt(tile.h, MIN_H, MAX_H);
      if (tile.hidden === true) clean.hidden = true;
      if (Object.keys(clean).length) tiles[id] = clean;
    }
  }
  if (!order.length && !Object.keys(tiles).length) return null;
  return { order, tiles };
}

/** Valid stored layouts of all tabs ({} when none). */
export function sanitizeLayouts(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const tab of LAYOUT_TABS) {
    const clean = sanitizeTabLayout(raw[tab]);
    if (clean) out[tab] = clean;
  }
  return out;
}

/**
 * Order of the current tiles: the stored order for the tiles it knows, and every
 * other tile right after the tile it follows by default (or first).
 */
export function mergeOrder(defaultIds, storedOrder = []) {
  const known = new Set(defaultIds);
  const result = storedOrder.filter(id => known.has(id));
  const placed = new Set(result);
  defaultIds.forEach((id, index) => {
    if (placed.has(id)) return;
    let at = 0;
    for (let i = index - 1; i >= 0; i--) {
      const pos = result.indexOf(defaultIds[i]);
      if (pos >= 0) { at = pos + 1; break; }
    }
    result.splice(at, 0, id);
    placed.add(id);
  });
  return result;
}

/**
 * The tiles to show, in order: [{ id, w, h, hidden }].
 * `defaults` is [{ id, w }] in the order of the markup.
 */
export function resolveTiles(defaults, stored) {
  const byId = new Map(defaults.map(d => [d.id, d]));
  const order = mergeOrder(defaults.map(d => d.id), stored?.order);
  return order.map(id => {
    const own = stored?.tiles?.[id] || {};
    return {
      id,
      w: own.w ?? byId.get(id).w,
      h: own.h ?? null,
      hidden: own.hidden === true
    };
  });
}

/** The layout to store for `tiles`: only what differs from the defaults (null = all default). */
export function toStoredLayout(defaults, tiles) {
  const byId = new Map(defaults.map(d => [d.id, d]));
  const current = tiles.filter(tile => byId.has(tile.id));
  const order = current.map(tile => tile.id);
  const sameOrder = order.length === defaults.length && order.every((id, i) => id === defaults[i].id);
  const stored = { order: sameOrder ? [] : order, tiles: {} };
  for (const tile of current) {
    const own = {};
    if (tile.w !== byId.get(tile.id).w) own.w = tile.w;
    if (tile.h != null) own.h = tile.h;
    if (tile.hidden) own.hidden = true;
    if (Object.keys(own).length) stored.tiles[tile.id] = own;
  }
  return sanitizeTabLayout(stored);
}

/** Moves tile `id` before (or after) tile `targetId`. Returns a new list. */
export function moveTile(tiles, id, targetId, after = false) {
  if (id === targetId) return tiles;
  const moving = tiles.find(tile => tile.id === id);
  if (!moving || !tiles.some(tile => tile.id === targetId)) return tiles;
  const rest = tiles.filter(tile => tile.id !== id);
  const at = rest.findIndex(tile => tile.id === targetId) + (after ? 1 : 0);
  rest.splice(at, 0, moving);
  return rest;
}

/** Moves tile `id` by `delta` places among the visible tiles. Returns a new list. */
export function shiftTile(tiles, id, delta) {
  const visible = tiles.filter(tile => !tile.hidden);
  const index = visible.findIndex(tile => tile.id === id);
  const target = visible[index + delta];
  if (index < 0 || !target) return tiles;
  return moveTile(tiles, id, target.id, delta > 0);
}

/** Copy of the tile with a new size; h = null means "as high as the content". */
export function resizeTile(tile, { w = tile.w, h = tile.h } = {}) {
  return {
    ...tile,
    w: clampInt(w, MIN_W, GRID_COLUMNS),
    h: h == null ? null : clampInt(h, MIN_H, MAX_H)
  };
}

/** Height steps for a height in pixels. */
export const heightSteps = (px) => clampInt(px / ROW_HEIGHT, MIN_H, MAX_H);

/** Width on the tablet grid: narrow tiles take half a row, the others a full row. */
export const tabletSpan = (w) => (w <= GRID_COLUMNS / 4 ? TABLET_COLUMNS / 2 : TABLET_COLUMNS);
