// Movable and resizable tiles per tab (#78)
import { describe, expect, it } from 'vitest';
import {
  heightSteps, mergeOrder, moveTile, resizeTile, resolveTiles, sanitizeLayouts,
  sanitizeTabLayout, shiftTile, tabletSpan, toStoredLayout
} from '../public/shared/tile-layout.js';
import * as store from '../public/shared/portfolio-store.js';

const DEFAULTS = [
  { id: 'kpi-a', w: 3 }, { id: 'kpi-b', w: 3 }, { id: 'kpi-c', w: 3 }, { id: 'kpi-d', w: 3 },
  { id: 'chart', w: 8 }, { id: 'donut', w: 4 },
  { id: 'table', w: 12 }
];
const ids = (tiles) => tiles.map(tile => tile.id);

describe('resolving a layout', () => {
  it('uses the defaults without a stored layout', () => {
    const tiles = resolveTiles(DEFAULTS, null);
    expect(ids(tiles)).toEqual(ids(DEFAULTS));
    expect(tiles[4]).toEqual({ id: 'chart', w: 8, h: null, hidden: false });
  });

  it('applies the stored order, sizes and hidden tiles', () => {
    const tiles = resolveTiles(DEFAULTS, {
      order: ['table', 'chart', 'donut', 'kpi-a', 'kpi-b', 'kpi-c', 'kpi-d'],
      tiles: { chart: { w: 6, h: 10 }, 'kpi-d': { hidden: true } }
    });
    expect(ids(tiles)).toEqual(['table', 'chart', 'donut', 'kpi-a', 'kpi-b', 'kpi-c', 'kpi-d']);
    expect(tiles[1]).toEqual({ id: 'chart', w: 6, h: 10, hidden: false });
    expect(tiles[6].hidden).toBe(true);
  });

  it('places new tiles after the tile they follow by default and ignores removed ones', () => {
    expect(mergeOrder(['a', 'b', 'new', 'c'], ['c', 'b', 'gone', 'a'])).toEqual(['c', 'b', 'new', 'a']);
    expect(mergeOrder(['first', 'a', 'b'], ['b', 'a'])).toEqual(['first', 'b', 'a']);
  });
});

describe('storing a layout', () => {
  it('stores nothing for the default layout', () => {
    expect(toStoredLayout(DEFAULTS, resolveTiles(DEFAULTS, null))).toBeNull();
  });

  it('stores only what differs from the defaults', () => {
    let tiles = resolveTiles(DEFAULTS, null);
    tiles = moveTile(tiles, 'table', 'kpi-a');
    tiles = tiles.map(tile => (tile.id === 'donut' ? resizeTile(tile, { w: 4, h: 8 }) : tile));
    tiles = tiles.map(tile => (tile.id === 'kpi-b' ? { ...tile, hidden: true } : tile));
    const stored = toStoredLayout(DEFAULTS, tiles);
    expect(stored).toEqual({
      order: ['table', 'kpi-a', 'kpi-b', 'kpi-c', 'kpi-d', 'chart', 'donut'],
      tiles: { donut: { h: 8 }, 'kpi-b': { hidden: true } }
    });
    expect(resolveTiles(DEFAULTS, stored)).toEqual(tiles);
  });

  it('drops invalid stored data', () => {
    expect(sanitizeTabLayout({ order: ['ok', 'Bad Id', 'ok', 3], tiles: { ok: { w: 99, h: 1 }, '<x>': { w: 3 }, z: { w: 'x' } } }))
      .toEqual({ order: ['ok'], tiles: { ok: { w: 12, h: 2 } } });
    expect(sanitizeTabLayout('nope')).toBeNull();
    expect(sanitizeLayouts({ overview: { order: ['a'] }, admin: { order: ['a'] }, monthly: {} }))
      .toEqual({ overview: { order: ['a'], tiles: {} } });
  });
});

describe('editing tiles', () => {
  it('moves a tile before or after another', () => {
    const tiles = resolveTiles(DEFAULTS, null);
    expect(ids(moveTile(tiles, 'kpi-a', 'donut', true)).slice(3)).toEqual(['chart', 'donut', 'kpi-a', 'table']);
    expect(ids(moveTile(tiles, 'table', 'kpi-a'))[0]).toBe('table');
    expect(moveTile(tiles, 'kpi-a', 'missing')).toBe(tiles);
  });

  it('shifts a tile among the visible tiles', () => {
    const tiles = resolveTiles(DEFAULTS, { tiles: { 'kpi-b': { hidden: true } } });
    expect(ids(shiftTile(tiles, 'kpi-a', 1)).slice(0, 3)).toEqual(['kpi-b', 'kpi-c', 'kpi-a']);
    expect(shiftTile(tiles, 'kpi-a', -1)).toBe(tiles);
    expect(ids(shiftTile(tiles, 'table', -1)).slice(-2)).toEqual(['table', 'donut']);
  });

  it('keeps sizes inside the grid', () => {
    const tile = { id: 'x', w: 6, h: null, hidden: false };
    expect(resizeTile(tile, { w: 20 })).toMatchObject({ w: 12, h: null });
    expect(resizeTile(tile, { w: 0, h: 1 })).toMatchObject({ w: 2, h: 2 });
    expect(resizeTile(tile, { h: 500 }).h).toBe(40);
    expect(heightSteps(330)).toBe(8);
  });

  it('shows narrow tiles side by side on tablets, the others on a full row', () => {
    expect([2, 3, 4, 6, 8, 12].map(tabletSpan)).toEqual([3, 3, 6, 6, 6, 6]);
  });
});

describe('layouts in the portfolio document', () => {
  it('stores, resets and exports the layout of a tab', () => {
    const doc = store.emptyDoc();
    store.setTileLayout(doc, 'overview', { order: ['b', 'a'], tiles: { a: { w: 6 } } });
    expect(doc.layouts.overview).toEqual({ order: ['b', 'a'], tiles: { a: { w: 6 } } });
    expect(store.toView(doc).layouts).toEqual(doc.layouts);
    expect(store.importPortfolio(store.toView(doc)).layouts).toEqual(doc.layouts);

    store.setTileLayout(doc, 'overview', null);
    expect(doc.layouts).toEqual({});
    expect(() => store.setTileLayout(doc, 'admin', { order: ['a'] })).toThrow();
  });

  it('cleans stored layouts when loading', () => {
    const doc = store.emptyDoc();
    delete doc.layouts;
    expect(store.loadDoc(doc).layouts).toEqual({});
    const withJunk = { ...store.emptyDoc(), layouts: { overview: { order: ['a'], tiles: { a: { h: 0 } } }, x: 1 } };
    expect(store.loadDoc(withJunk).layouts).toEqual({ overview: { order: ['a'], tiles: { a: { h: 2 } } } });
  });
});
