import { fmtEUR, fmtCompactEUR, fmtNumber } from '/shared/calculations.js';
import { t } from '/i18n.js';
import { createVisibilityStore, seriesKey, valueRange } from '/shared/chart-visibility.js';

export const CHART_COLORS = Array.from({ length: 16 }, (_, i) => `var(--chart-${i + 1})`);

const tooltipEl = document.getElementById('global-tooltip');

export function showTooltip(evt, html) {
  tooltipEl.innerHTML = html;
  tooltipEl.classList.remove('hidden');
  const pad = 12;
  let x = evt.clientX + pad;
  let y = evt.clientY - 12;
  const rect = tooltipEl.getBoundingClientRect();
  if (x + rect.width > window.innerWidth - 10) x = evt.clientX - rect.width - pad;
  if (y + rect.height > window.innerHeight - 10) y = window.innerHeight - rect.height - 10;
  if (y < 10) y = 10;
  tooltipEl.style.left = `${x}px`;
  tooltipEl.style.top = `${y}px`;
}

export function hideTooltip() {
  tooltipEl.classList.add('hidden');
}

// ---- Legend with clickable entries to hide/show series (issue #9) ----

const visibility = createVisibilityStore(safeLocalStorage());

function safeLocalStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Loads the hidden series of the logged-in user; call after login. */
export function setChartUser(userId) {
  visibility.setUser(userId);
}

/** Forgets the hidden series of a user (after deleting their data or account). */
export function forgetChartUser(userId) {
  visibility.forgetUser(userId);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function legendButtonAttrs(chartId, item) {
  const key = seriesKey(item);
  const hidden = visibility.isHidden(chartId, key);
  return {
    hidden,
    attrs: `type="button" data-key="${escapeHtml(key)}" aria-pressed="${hidden ? 'false' : 'true'}" title="${escapeHtml(t(hidden ? 'charts.showSeries' : 'charts.hideSeries'))}"`
  };
}

function legendHtml(chartId, items) {
  const buttons = items.map(item => {
    const { hidden, attrs } = legendButtonAttrs(chartId, item);
    return `<button class="legend-item${hidden ? ' is-hidden' : ''}" ${attrs}><span class="dot" style="background:${item.color}"></span><span class="legend-label">${escapeHtml(item.name ?? item.label)}</span></button>`;
  }).join('');
  return `<div class="chart-legend" role="group" aria-label="${escapeHtml(t('charts.legend'))}">${buttons}</div>`;
}

function bindLegend(el, chartId, redraw) {
  el.querySelectorAll('[data-key]').forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.key;
      visibility.toggle(chartId, key);
      hideTooltip();
      redraw();
      // Keep keyboard focus on the entry that was just toggled.
      [...el.querySelectorAll('[data-key]')].find(b => b.dataset.key === key)?.focus();
    });
  });
}

function messageHtml(text, padding = 40) {
  return `<div class="text-xs text-muted" style="padding:${padding}px 0;text-align:center">${text}</div>`;
}

// ---- Line / area chart ----

export function renderLineAreaChart(containerId, labels, seriesList, options = {}) {
  const el = document.getElementById(containerId);
  if (!el) return;
  if (!valueRange(seriesList)) {
    el.innerHTML = messageHtml(t('charts.noData'));
    return;
  }

  const showLegend = options.legend ?? seriesList.length > 1;
  const legend = showLegend ? legendHtml(containerId, seriesList) : '';
  const redraw = () => renderLineAreaChart(containerId, labels, seriesList, options);
  const visible = visibility.visibleItems(containerId, seriesList);
  const range = valueRange(visible.map(v => v.item));

  if (!range) {
    el.innerHTML = legend + messageHtml(t(visible.length ? 'charts.noData' : 'charts.allHidden'));
    if (showLegend) bindLegend(el, containerId, redraw);
    return;
  }

  const W = 680;
  const H = 250;
  const padL = 56;
  const padR = 16;
  const padT = 18;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  // The axis is scaled to the visible series only.
  const minV = options.minZero ? 0 : Math.min(0, range.min);
  const maxV = range.max * 1.08 || 100;
  const xPos = (i) => padL + (labels.length <= 1 ? plotW / 2 : (i / (labels.length - 1)) * plotW);
  const yPos = (v) => padT + plotH - ((v - minV) / (maxV - minV)) * plotH;

  let gridSvg = '';
  for (let t = 0; t <= 4; t++) {
    const val = minV + ((maxV - minV) * t) / 4;
    const y = yPos(val);
    gridSvg += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border)" stroke-dasharray="3 3" stroke-width="1" />`;
    gridSvg += `<text x="${padL - 8}" y="${y + 4}" text-anchor="end" font-size="11" fill="var(--muted)">${fmtCompactEUR(val)}</text>`;
  }

  let xLabelsSvg = '';
  labels.forEach((lbl, i) => {
    if (labels.length > 10 && i % 2 !== 0 && i !== labels.length - 1) return;
    xLabelsSvg += `<text x="${xPos(i)}" y="${H - 8}" text-anchor="middle" font-size="11" fill="var(--muted)">${lbl}</text>`;
  });

  let defsSvg = '';
  let pathsSvg = '';
  visible.forEach(({ item: s, index: idx }) => {
    const pts = s.data.map((v, i) => (v != null ? { i, v, x: xPos(i), y: yPos(v) } : null)).filter(Boolean);
    if (!pts.length) return;
    const d = pts.map((p, k) => `${k === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
    if (s.area && pts.length > 1) {
      const gradId = `grad-${containerId}-${idx}`;
      defsSvg += `<linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${s.color}" stop-opacity="0.28"/>
        <stop offset="100%" stop-color="${s.color}" stop-opacity="0.0"/>
      </linearGradient>`;
      const areaD = `${d} L ${pts[pts.length - 1].x.toFixed(1)} ${yPos(minV).toFixed(1)} L ${pts[0].x.toFixed(1)} ${yPos(minV).toFixed(1)} Z`;
      pathsSvg += `<path d="${areaD}" fill="url(#${gradId})" />`;
    }
    pathsSvg += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width || 2.4}" stroke-linecap="round" stroke-linejoin="round" />`;
    pts.forEach(p => {
      pathsSvg += `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.1" fill="var(--surface)" stroke="${s.color}" stroke-width="2" />`;
    });
  });

  let hoverSvg = `<line id="${containerId}-crosshair" x1="0" y1="${padT}" x2="0" y2="${H - padB}" stroke="var(--muted)" stroke-width="1" stroke-dasharray="3 3" opacity="0" />`;
  const sliceW = labels.length > 1 ? plotW / (labels.length - 1) : plotW;
  labels.forEach((_lbl, i) => {
    const cx = xPos(i);
    hoverSvg += `<rect class="hover-col" data-idx="${i}" x="${Math.max(padL, cx - sliceW / 2)}" y="${padT}" width="${sliceW}" height="${plotH}" fill="transparent" style="cursor:crosshair" />`;
  });

  el.innerHTML = `${legend}<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;overflow:visible">
    <defs>${defsSvg}</defs>${gridSvg}${xLabelsSvg}${pathsSvg}${hoverSvg}
  </svg>`;
  if (showLegend) bindLegend(el, containerId, redraw);

  const crosshair = document.getElementById(`${containerId}-crosshair`);
  el.querySelectorAll('.hover-col').forEach(rect => {
    rect.addEventListener('mousemove', (e) => {
      const i = Number(rect.dataset.idx);
      crosshair.setAttribute('x1', xPos(i));
      crosshair.setAttribute('x2', xPos(i));
      crosshair.setAttribute('opacity', '0.65');
      let html = `<div class="font-semibold" style="margin-bottom:4px">${labels[i]}</div>`;
      visible.forEach(({ item: s }) => {
        const val = s.data[i];
        if (val != null) {
          html += `<div class="flex-between gap-3"><span class="text-muted"><span class="dot" style="background:${s.color};margin-right:6px"></span>${escapeHtml(s.name)}</span><span class="font-semibold tabular-nums">${fmtEUR(val)}</span></div>`;
        }
      });
      showTooltip(e, html);
    });
    rect.addEventListener('mouseleave', () => {
      crosshair.setAttribute('opacity', '0');
      hideTooltip();
    });
  });
}

// ---- Grouped bar chart ----

/**
 * Bars per label (grouped, or stacked with `options.stacked`). `options.format`
 * formats axis and tooltip values (default: euros), `options.minMax` is the
 * smallest top of the axis (default 1,000).
 */
export function renderBarComparisonChart(containerId, labels, bars, options = {}) {
  const { stacked = false, format = null, minMax = 1000 } = options;
  const fmtAxis = format || fmtCompactEUR;
  const fmtValue = format || fmtEUR;
  const el = document.getElementById(containerId);
  if (!el) return;
  if (!labels.length) {
    el.innerHTML = messageHtml(t('charts.needTwoYears'), 36);
    return;
  }

  const showLegend = bars.length > 1;
  const legend = showLegend ? legendHtml(containerId, bars) : '';
  const redraw = () => renderBarComparisonChart(containerId, labels, bars, options);
  const visibleBars = visibility.visibleItems(containerId, bars).map(v => v.item);

  if (!visibleBars.length) {
    el.innerHTML = legend + messageHtml(t('charts.allHidden'), 36);
    bindLegend(el, containerId, redraw);
    return;
  }

  const W = 680;
  const H = 240;
  const padL = 56;
  const padR = 14;
  const padT = 18;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  // The axis is scaled to the visible bars only.
  const vals = [0];
  if (stacked) {
    labels.forEach((_, i) => {
      vals.push(visibleBars.reduce((s, b) => s + Math.max(0, b.data[i] || 0), 0));
      vals.push(visibleBars.reduce((s, b) => s + Math.min(0, b.data[i] || 0), 0));
    });
  } else {
    visibleBars.forEach(b => b.data.forEach(v => { if (v != null) vals.push(v); }));
  }
  const minV = Math.min(0, ...vals) * 1.1;
  const maxV = Math.max(minMax, ...vals) * 1.12;
  const yPos = (v) => padT + plotH - ((v - minV) / (maxV - minV)) * plotH;
  const yZero = yPos(0);

  let gridSvg = '';
  for (let t = 0; t <= 4; t++) {
    const val = minV + ((maxV - minV) * t) / 4;
    const y = yPos(val);
    gridSvg += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border)" stroke-dasharray="3 3" stroke-width="1" />`;
    gridSvg += `<text x="${padL - 8}" y="${y + 4}" text-anchor="end" font-size="11" fill="var(--muted)">${fmtAxis(val)}</text>`;
  }
  gridSvg += `<line x1="${padL}" y1="${yZero}" x2="${W - padR}" y2="${yZero}" stroke="var(--muted)" stroke-opacity="0.6" stroke-width="1" />`;

  const groupW = plotW / labels.length;
  const slots = stacked ? 1 : visibleBars.length;
  const barW = stacked ? Math.min(34, groupW * 0.56) : Math.min(18, (groupW * 0.72) / slots);
  const totalGroupW = slots * barW + (slots - 1) * 2;
  let barsSvg = '';
  let xLabelsSvg = '';
  // Alternating bands and thin dividers make each year group easy to tell apart.
  let separatorsSvg = '';

  labels.forEach((lbl, i) => {
    const gx = padL + i * groupW + groupW / 2;
    const groupX = padL + i * groupW;
    if (i % 2 === 1) {
      separatorsSvg += `<rect x="${groupX.toFixed(1)}" y="${padT}" width="${groupW.toFixed(1)}" height="${plotH}" fill="var(--muted)" fill-opacity="0.06" />`;
    }
    if (i > 0) {
      separatorsSvg += `<line x1="${groupX.toFixed(1)}" y1="${padT}" x2="${groupX.toFixed(1)}" y2="${padT + plotH}" stroke="var(--border)" stroke-width="1" />`;
    }
    xLabelsSvg += `<text x="${gx}" y="${H - 8}" text-anchor="middle" font-size="11" fill="var(--muted)">${lbl}</text>`;
    let stackPos = 0;
    let stackNeg = 0;
    visibleBars.forEach((b, bi) => {
      const val = b.data[i];
      if (val == null || (stacked && !val)) return;
      const bx = gx - totalGroupW / 2 + (stacked ? 0 : bi) * (barW + 2);
      let from = 0;
      if (stacked) {
        from = val >= 0 ? stackPos : stackNeg;
        if (val >= 0) stackPos += val;
        else stackNeg += val;
      }
      const yVal = yPos(from + val);
      const yFrom = yPos(from);
      const bh = Math.max(stacked ? 0.5 : 2, Math.abs(yFrom - yVal));
      const by = val >= 0 ? yVal : yFrom;
      barsSvg += `<rect class="bar-item" data-idx="${i}" x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="${stacked ? 1.5 : 3}" fill="${b.color}" opacity="0.92" style="cursor:pointer" />`;
    });
  });

  el.innerHTML = `${legend}<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto">${separatorsSvg}${gridSvg}${xLabelsSvg}${barsSvg}</svg>`;
  if (showLegend) bindLegend(el, containerId, redraw);

  el.querySelectorAll('.bar-item').forEach(r => {
    r.addEventListener('mousemove', (e) => {
      const i = Number(r.dataset.idx);
      let html = `<div class="font-semibold" style="margin-bottom:4px">${labels[i]}</div>`;
      visibleBars.forEach(b => {
        const val = b.data[i];
        if (val != null) {
          html += `<div class="flex-between gap-3"><span class="text-muted"><span class="dot" style="background:${b.color};margin-right:6px"></span>${escapeHtml(b.name)}</span><span class="font-semibold tabular-nums ${val >= 0 ? 'text-pos' : 'text-neg'}">${val > 0 && !stacked ? '+' : ''}${fmtValue(val)}</span></div>`;
        }
      });
      showTooltip(e, html);
    });
    r.addEventListener('mouseleave', hideTooltip);
  });
}

// ---- Donut chart ----

export function renderDonutChart(containerId, slices, centerTitle, centerValue) {
  const el = document.getElementById(containerId);
  if (!el) return;
  if (slices.reduce((s, x) => s + x.value, 0) <= 0) {
    el.innerHTML = messageHtml(t('charts.noValues'), 36);
    return;
  }

  const redraw = () => renderDonutChart(containerId, slices, centerTitle, centerValue);
  const visible = visibility.visibleItems(containerId, slices);
  // Percentages and the centre value refer to the visible slices only.
  const total = visible.reduce((s, v) => s + v.item.value, 0);
  const anyHidden = visible.length < slices.length;

  const R = 70;
  const r = 46;
  const cx = 90;
  const cy = 90;
  let angle = -Math.PI / 2;
  let paths = '';

  visible.forEach(({ item: s, index: idx }) => {
    if (total <= 0) return;
    const frac = s.value / total;
    const a1 = angle;
    const a2 = angle + frac * Math.PI * 2;
    angle = a2;
    if (frac >= 0.999) {
      paths += `<circle class="donut-slice" data-idx="${idx}" cx="${cx}" cy="${cy}" r="${(R + r) / 2}" fill="none" stroke="${s.color}" stroke-width="${R - r}" />`;
      return;
    }
    const large = frac > 0.5 ? 1 : 0;
    const x1o = cx + R * Math.cos(a1);
    const y1o = cy + R * Math.sin(a1);
    const x2o = cx + R * Math.cos(a2);
    const y2o = cy + R * Math.sin(a2);
    const x1i = cx + r * Math.cos(a2);
    const y1i = cy + r * Math.sin(a2);
    const x2i = cx + r * Math.cos(a1);
    const y2i = cy + r * Math.sin(a1);
    const d = `M ${x1o} ${y1o} A ${R} ${R} 0 ${large} 1 ${x2o} ${y2o} L ${x1i} ${y1i} A ${r} ${r} 0 ${large} 0 ${x2i} ${y2i} Z`;
    paths += `<path class="donut-slice" data-idx="${idx}" d="${d}" fill="${s.color}" stroke="var(--surface)" stroke-width="1.5" style="cursor:pointer" />`;
  });
  if (total <= 0) {
    paths = `<circle cx="${cx}" cy="${cy}" r="${(R + r) / 2}" fill="none" stroke="var(--border)" stroke-width="${R - r}" />`;
  }

  const legendRows = slices.map(s => {
    const { hidden, attrs } = legendButtonAttrs(containerId, s);
    const pct = hidden || total <= 0 ? '—' : `${fmtNumber((s.value / total) * 100, 1)}%`;
    return `
    <button class="donut-row legend-item${hidden ? ' is-hidden' : ''}" ${attrs}>
      <span class="flex-row gap-2"><span class="dot" style="background:${s.color}"></span><span class="legend-label">${escapeHtml(s.label)}</span></span>
      <span class="tabular-nums"><strong>${fmtEUR(s.value, 0)}</strong> <span class="text-muted">${pct}</span></span>
    </button>`;
  }).join('');

  const shownCenterValue = total <= 0 ? t('charts.allHidden') : (anyHidden ? fmtEUR(total, 0) : centerValue);
  const centerFontSize = total <= 0 ? 9 : 13;

  el.innerHTML = `
    <div class="donut-wrap">
      <svg viewBox="0 0 180 180" style="width:170px;height:170px;flex-shrink:0">
        ${paths}
        <text x="${cx}" y="${cy - 4}" text-anchor="middle" font-size="11" fill="var(--muted)">${centerTitle}</text>
        <text x="${cx}" y="${cy + 15}" text-anchor="middle" font-size="${centerFontSize}" font-weight="700" fill="var(--fg)">${escapeHtml(shownCenterValue)}</text>
      </svg>
      <div class="donut-legend" role="group" aria-label="${escapeHtml(t('charts.legend'))}">${legendRows}</div>
    </div>
  `;
  bindLegend(el, containerId, redraw);

  el.querySelectorAll('.donut-slice').forEach(node => {
    node.addEventListener('mousemove', (e) => {
      const s = slices[Number(node.dataset.idx)];
      showTooltip(e, `<div class="font-semibold">${escapeHtml(s.label)}</div><div class="tabular-nums">${fmtEUR(s.value)} (${fmtNumber((s.value / total) * 100, 1)}%)</div>`);
    });
    node.addEventListener('mouseleave', hideTooltip);
  });
}

export function renderSparkline(values, color) {
  if (!values || values.length < 2) return '<span class="text-muted">—</span>';
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const w = 72;
  const h = 22;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - 3 - ((v - min) / span) * (h - 6)).toFixed(1)}`).join(' ');
  return `<svg viewBox="0 0 ${w} ${h}" style="width:72px;height:20px;vertical-align:middle"><polyline fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" points="${pts}" /></svg>`;
}
