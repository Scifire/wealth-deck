/**
 * Movable and resizable tiles per tab (#78): the grid in the page.
 *
 * The views keep rendering their cards in rows (.grid-4 / .grid-3 / .grid-2 /
 * .stack-md / single cards). applyTileLayout() turns those rows into one grid of
 * 12 columns, takes the default width of each card from the row it was in, and
 * applies the user's stored layout. In edit mode the tiles can be dragged,
 * resized, hidden and shown again; every change is stored at once.
 */
import { t } from '/i18n.js';
import {
  GRID_COLUMNS, LAYOUT_TABS, MIN_H, ROW_HEIGHT,
  heightSteps, moveTile, resizeTile, resolveTiles, shiftTile, tabletSpan, toStoredLayout
} from '/shared/tile-layout.js';

// Widths of the cards in the row classes the views use
const ROW_WIDTHS = {
  'grid-4': () => 3,
  'grid-3': (index) => (index === 0 ? 8 : 4),
  'grid-2': () => 6,
  'stack-md': () => GRID_COLUMNS
};
const EDIT_MEDIA = '(min-width: 961px)';

let ctx = null;
const pending = new Map(); // tab -> layout saved in this session, until the save is through
let view = null; // the tab on screen: { tab, grid, defaults, tiles }
let editing = null; // === view while the layout is being edited

/**
 * ctx: { getLayouts(): { [tab]: layout }, saveLayout(tab, layout): Promise,
 *        onError(err), button: the "edit layout" button }
 */
export function initTileGrid(context) {
  ctx = context;
  ctx.button.addEventListener('click', () => {
    if (editing) stopEditing();
    else startEditing();
  });
  window.matchMedia(EDIT_MEDIA).addEventListener('change', (e) => {
    if (!e.matches && editing) stopEditing();
  });
  updateButton(null);
}

/** Forget layouts of the previous user (login, logout, import). */
export function resetTileGrid() {
  pending.clear();
  view = null;
  editing = null;
  updateButton(null);
}

const storedLayout = (tab) => (pending.has(tab) ? pending.get(tab) : ctx.getLayouts()?.[tab] ?? null);

function readDefaults(container, tab) {
  const defaults = [];
  const used = new Set();
  const add = (el, w) => {
    if (!(el instanceof HTMLElement)) return;
    let id = el.dataset.tile || `${tab}-tile-${defaults.length + 1}`;
    while (used.has(id)) id = `${id}-x`;
    used.add(id);
    el.dataset.tile = id;
    defaults.push({ id, w, el });
  };
  for (const child of [...container.children]) {
    const rowClass = Object.keys(ROW_WIDTHS).find(cls => child.classList.contains(cls));
    if (rowClass) [...child.children].forEach((el, i) => add(el, ROW_WIDTHS[rowClass](i)));
    else add(child, GRID_COLUMNS);
  }
  return defaults;
}

/**
 * Turns the freshly rendered view of `tab` into the tile grid.
 * Call it after the view has set container.innerHTML.
 */
export function applyTileLayout(tab, container = document.getElementById('view-container')) {
  if (!ctx) return;
  if (!LAYOUT_TABS.includes(tab) || container.querySelector(':scope > .empty-state')) {
    view = null;
    editing = null;
    updateButton(null);
    return;
  }
  const defaults = readDefaults(container, tab);
  const tiles = resolveTiles(defaults, storedLayout(tab));
  const grid = document.createElement('div');
  grid.className = 'tile-grid';
  const byId = new Map(defaults.map(d => [d.id, d.el]));
  for (const tile of tiles) {
    const el = byId.get(tile.id);
    el.classList.add('tile');
    grid.append(el);
  }
  container.replaceChildren(grid);

  const wasEditing = editing?.tab === tab;
  view = { tab, grid, defaults: defaults.map(({ id, w }) => ({ id, w })), tiles };
  editing = wasEditing ? view : null;
  paint(grid, tiles);
  if (editing) decorate();
  updateButton(tab);
}

function paint(grid, tiles) {
  for (const tile of tiles) {
    const el = grid.querySelector(`:scope > [data-tile="${tile.id}"]`);
    if (!el) continue;
    el.style.setProperty('--tile-w', tile.w);
    el.style.setProperty('--tile-w-md', tabletSpan(tile.w));
    el.style.setProperty('--tile-h', tile.h == null ? 'auto' : `${tile.h * ROW_HEIGHT}px`);
    el.classList.toggle('is-sized', tile.h != null);
    el.classList.toggle('is-hidden-tile', tile.hidden);
    const size = el.querySelector(':scope > .tile-edit .tile-size');
    if (size) size.textContent = `${tile.w} × ${tile.h ?? t('layout.auto')}`;
  }
}

function updateButton(tab) {
  const button = ctx?.button;
  if (!button) return;
  button.classList.toggle('hidden', !tab);
  button.classList.toggle('active', !!editing);
  button.setAttribute('aria-pressed', editing ? 'true' : 'false');
  button.title = t(editing ? 'layout.done' : 'layout.edit');
}

function tileTitle(el) {
  const heading = el.querySelector('h2, .title-md, strong, .text-xs');
  return (heading?.textContent || el.dataset.tile).trim().replace(/\s+/g, ' ').slice(0, 60);
}

// ---------------------------------------------------------------------------
// Edit mode
// ---------------------------------------------------------------------------
function startEditing() {
  if (!view?.grid.isConnected || !window.matchMedia(EDIT_MEDIA).matches) return;
  editing = view;
  decorate();
  updateButton(view.tab);
}

function stopEditing() {
  if (!editing) return;
  const { grid, tab } = editing;
  editing = null;
  grid.classList.remove('is-editing');
  grid.parentElement?.querySelector(':scope > .tile-edit-bar')?.remove();
  for (const el of grid.children) {
    el.querySelector(':scope > .tile-edit')?.remove();
    el.removeAttribute('tabindex');
    el.removeAttribute('aria-label');
  }
  updateButton(tab);
}

function decorate() {
  const { grid } = editing;
  grid.classList.add('is-editing');
  for (const el of grid.children) {
    if (el.querySelector(':scope > .tile-edit')) continue;
    const overlay = document.createElement('div');
    overlay.className = 'tile-edit';
    overlay.innerHTML = `
      <span class="tile-tools">
        <button type="button" class="tile-hide btn btn-icon" title="${t('layout.hide')}" aria-label="${t('layout.hide')}">✕</button>
        <span class="tile-size badge tabular-nums"></span>
      </span>
      <span class="tile-resize" title="${t('layout.resizeHint')}" aria-hidden="true"></span>`;
    el.append(overlay);
    el.tabIndex = 0;
    el.setAttribute('aria-label', t('layout.tileLabel', { name: tileTitle(el) }));
    overlay.addEventListener('pointerdown', (e) => startDrag(e, el));
    overlay.querySelector('.tile-resize').addEventListener('pointerdown', (e) => startResize(e, el));
    overlay.querySelector('.tile-resize').addEventListener('dblclick', () => update(el.dataset.tile, tile => resizeTile(tile, { h: null })));
    overlay.querySelector('.tile-hide').addEventListener('click', () => update(el.dataset.tile, tile => ({ ...tile, hidden: true })));
    el.addEventListener('keydown', onTileKey);
  }
  renderBar();
  paint(grid, editing.tiles);
}

function renderBar() {
  const { grid, tiles } = editing;
  const container = grid.parentElement;
  let bar = container.querySelector(':scope > .tile-edit-bar');
  if (!bar) {
    bar = document.createElement('section');
    bar.className = 'card tile-edit-bar';
    container.prepend(bar);
  }
  const hidden = tiles.filter(tile => tile.hidden);
  bar.innerHTML = `
    <div class="stack-xs">
      <strong class="title-sm">${t('layout.editing')}</strong>
      <span class="text-xs text-muted">${t('layout.hint')}</span>
    </div>
    ${hidden.length ? `
      <div class="flex-wrap gap-2">
        <span class="text-xs text-muted">${t('layout.hiddenTiles')}:</span>
        ${hidden.map(tile => `<button type="button" class="btn btn-secondary btn-sm tile-show" data-id="${tile.id}">+ ${escapeHtml(tileTitle(grid.querySelector(`:scope > [data-tile="${tile.id}"]`)))}</button>`).join('')}
      </div>` : ''}
    <div class="flex-wrap gap-2">
      <button type="button" class="btn btn-secondary tile-reset">${t('layout.reset')}</button>
      <button type="button" class="btn btn-primary tile-done">${t('layout.done')}</button>
    </div>`;
  bar.querySelectorAll('.tile-show').forEach(btn => {
    btn.addEventListener('click', () => update(btn.dataset.id, tile => ({ ...tile, hidden: false })));
  });
  bar.querySelector('.tile-reset').addEventListener('click', resetLayout);
  bar.querySelector('.tile-done').addEventListener('click', stopEditing);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

// Puts the tile elements in the order of editing.tiles, moving only what is out of place
// (moving an element loses its focus).
function syncOrder() {
  const { grid, tiles } = editing;
  let ref = grid.firstElementChild;
  for (const tile of tiles) {
    const el = grid.querySelector(`:scope > [data-tile="${tile.id}"]`);
    if (!el) continue;
    if (el === ref) ref = ref.nextElementSibling;
    else grid.insertBefore(el, ref);
  }
}

function setTiles(tiles, { save = true } = {}) {
  const hiddenBefore = editing.tiles.filter(tile => tile.hidden).length;
  editing.tiles = tiles;
  syncOrder();
  paint(editing.grid, editing.tiles);
  if (editing.tiles.filter(tile => tile.hidden).length !== hiddenBefore) renderBar();
  if (save) persist();
}

function update(id, change) {
  setTiles(editing.tiles.map(tile => (tile.id === id ? change(tile) : tile)));
}

function persist() {
  const { tab, defaults, tiles } = editing;
  const layout = toStoredLayout(defaults, tiles);
  pending.set(tab, layout);
  ctx.saveLayout(tab, layout)
    .then(() => { if (pending.get(tab) === layout) pending.delete(tab); })
    .catch(err => ctx.onError(err));
}

function resetLayout() {
  if (!window.confirm(t('layout.resetConfirm'))) return;
  const { defaults } = editing;
  setTiles(defaults.map(d => ({ id: d.id, w: d.w, h: null, hidden: false })));
}

// ---- Keyboard: arrows move, Shift+arrows resize, Delete hides ----
function onTileKey(e) {
  if (!editing || e.target !== e.currentTarget) return;
  const el = e.currentTarget;
  const id = el.dataset.tile;
  const tile = editing.tiles.find(x => x.id === id);
  if (!tile) return;
  const currentH = () => tile.h ?? heightSteps(el.getBoundingClientRect().height);
  let handled = true;
  if (e.shiftKey && e.key === 'ArrowLeft') update(id, x => resizeTile(x, { w: x.w - 1 }));
  else if (e.shiftKey && e.key === 'ArrowRight') update(id, x => resizeTile(x, { w: x.w + 1 }));
  else if (e.shiftKey && e.key === 'ArrowUp') update(id, x => resizeTile(x, { h: currentH() - 1 }));
  else if (e.shiftKey && e.key === 'ArrowDown') update(id, x => resizeTile(x, { h: currentH() + 1 }));
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') setTiles(shiftTile(editing.tiles, id, -1));
  else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') setTiles(shiftTile(editing.tiles, id, 1));
  else if (e.key === 'Delete' || e.key === 'Backspace') update(id, x => ({ ...x, hidden: true }));
  else if (e.key === 'Escape') stopEditing();
  else handled = false;
  if (handled) {
    e.preventDefault();
    if (editing) el.focus();
  }
}

// ---- Dragging ----
function startDrag(e, el) {
  if (e.button !== 0 || e.target.closest('.tile-hide, .tile-resize')) return;
  e.preventDefault();
  const startX = e.clientX;
  const startY = e.clientY;
  const startOrder = editing.tiles.map(x => x.id).join();
  let dragging = false;

  const onMove = (ev) => {
    if (!dragging) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
      dragging = true;
      el.classList.add('is-dragging');
    }
    const target = document.elementsFromPoint(ev.clientX, ev.clientY)
      .map(node => node.closest?.('.tile-grid > .tile'))
      .find(node => node && node !== el && node.parentElement === editing.grid);
    if (!target) return;
    const rect = target.getBoundingClientRect();
    const fullRow = rect.width > editing.grid.getBoundingClientRect().width * 0.75;
    const after = fullRow
      ? ev.clientY > rect.top + rect.height / 2
      : ev.clientX > rect.left + rect.width / 2;
    const next = moveTile(editing.tiles, el.dataset.tile, target.dataset.tile, after);
    if (next.map(x => x.id).join() !== editing.tiles.map(x => x.id).join()) setTiles(next, { save: false });
  };
  const onUp = () => {
    stopListening(onMove, onUp);
    el.classList.remove('is-dragging');
    if (editing && editing.tiles.map(x => x.id).join() !== startOrder) persist();
  };
  listen(onMove, onUp);
}

// ---- Resizing ----
function startResize(e, el) {
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  const id = el.dataset.tile;
  const start = el.getBoundingClientRect();
  const gridWidth = editing.grid.getBoundingClientRect().width;
  const gap = parseFloat(getComputedStyle(editing.grid).columnGap) || 0;
  const colWidth = (gridWidth - gap * (GRID_COLUMNS - 1)) / GRID_COLUMNS;
  const before = JSON.stringify(editing.tiles.find(x => x.id === id));
  el.classList.add('is-resizing');

  const onMove = (ev) => {
    const width = start.width + ev.clientX - e.clientX;
    const height = start.height + ev.clientY - e.clientY;
    const w = Math.round((width + gap) / (colWidth + gap));
    const h = Math.max(MIN_H, heightSteps(height));
    const tile = editing.tiles.find(x => x.id === id);
    const next = resizeTile(tile, { w, h });
    if (next.w !== tile.w || next.h !== tile.h) {
      setTiles(editing.tiles.map(x => (x.id === id ? next : x)), { save: false });
    }
  };
  const onUp = () => {
    stopListening(onMove, onUp);
    el.classList.remove('is-resizing');
    if (editing && JSON.stringify(editing.tiles.find(x => x.id === id)) !== before) persist();
  };
  listen(onMove, onUp);
}

// Pointer moves are followed on the window: the tiles move in the DOM while dragging.
function listen(onMove, onUp) {
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}

function stopListening(onMove, onUp) {
  window.removeEventListener('pointermove', onMove);
  window.removeEventListener('pointerup', onUp);
  window.removeEventListener('pointercancel', onUp);
}
