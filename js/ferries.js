import {
  apiUrl,
  fetchJson,
  isStaticHost,
  loadDataJson,
  loadStaticSailings,
  originSlug,
  probeManagerApi,
} from './api.js';
import { openAbout } from './about.js';

const state = {
  view: 'agenda',
  ports: [],
  dests: [],
  sailings: [],
  missing: [],
  vessels: [],
  companies: [],
  fetching: false,
  direction: 'both', // always leave+return; Show control removed
  sortCol: 'depart',
  sortDir: 'asc',
  groupVoyages: true,
  vesselsLayout: 'stack', // stack | week
  monthPane: 'calendar', // calendar | prices
  smartDisplay: true,
  tableFit: 'natural', // natural | fit
  chromeDensity: 'compact', // compact | comfortable
  agendaGroup: 'day', // day | direction
  weekSplit: 'dual', // dual | rows
  monthOtherDays: true,
  palette: {},
  palSel: [],
  palFocus: '',
  confirmClose: true,
  showTripPicker: false,
  nowMode: false,
  boardMode: false,
  /** Desktop only: filters sidebar collapsed via ⚙ (default visible). */
  filtersCollapsed: false,
  dataUpdated: '',
  /** Next Pick forced into this slot after the user clicks Outbound/Return. Null = auto by direction. */
  pickArm: null,
  syncWeekScroll: true,
  outFrom: '00:00',
  outTo: '23:59',
  inFrom: '00:00',
  inTo: '23:59',
  sidebar: 'left',
  exportFormats: ['csv'],
  tripPicks: { out: null, in: null, via: [] },
  /** Per-view board fit + text size (week / month / vessels / agenda). */
  viewChrome: {
    agenda: { fit: 'scroll', font: 14 },
    week: { fit: 'scroll', font: 14 },
    month: { fit: 'scroll', font: 14 },
    vessels: { fit: 'scroll', font: 14 },
  },
  /** Per-view leg field packs (week / month only). */
  legByView: {},
};

const LEG_FIELDS = [
  ['time', 'Time'],
  ['duration', 'Duration'],
  ['vessel', 'Vessel'],
  ['operator', 'Operator'],
  ['route', 'Route'],
  ['price', 'Price'],
];
const LEG_FIELD_KEYS = LEG_FIELDS.map(([k]) => k);

function defaultLegPack() {
  return {
    visible: { time: true, duration: true, vessel: true, operator: true, route: true, price: true },
    bold: { time: true, duration: true, vessel: true, operator: false, route: false, price: false },
    // BR = start a new row before this field (unchecked = continue on same line).
    br: { time: false, duration: false, vessel: true, operator: true, route: true, price: true },
    order: [...LEG_FIELD_KEYS],
  };
}

function cloneLegPack(src) {
  const d = defaultLegPack();
  if (!src || typeof src !== 'object') return d;
  for (const k of LEG_FIELD_KEYS) {
    if (typeof src.visible?.[k] === 'boolean') d.visible[k] = src.visible[k];
    if (typeof src.bold?.[k] === 'boolean') d.bold[k] = src.bold[k];
    if (typeof src.br?.[k] === 'boolean') d.br[k] = src.br[k];
  }
  if (Array.isArray(src.order)) d.order = orderedLegKeysFrom(src.order);
  return d;
}

function legViewKey() {
  const v = normalizeView(state.view);
  return v === 'month' ? 'month' : 'week';
}

function legPack(view = legViewKey()) {
  if (!state.legByView[view]) state.legByView[view] = defaultLegPack();
  return state.legByView[view];
}

function chromeViewKey() {
  const v = normalizeView(state.view);
  if (v === 'agenda' || v === 'week' || v === 'month' || v === 'vessels') return v;
  return 'week';
}

function viewChrome(view = chromeViewKey()) {
  if (!state.viewChrome[view]) state.viewChrome[view] = { fit: 'scroll', font: 14 };
  return state.viewChrome[view];
}

const RHODES_SATELLITES = ['SKALA KAMIROU(RHO)'];
const pickByKey = new Map();
let pickSeq = 0;

const statusEl = document.getElementById('fh-status');
const progressEl = document.getElementById('fh-progress');
const mainEl = document.getElementById('fh-main');
const originsEl = document.getElementById('fh-origins');
const destsEl = document.getElementById('fh-dests');
const vesselsEl = document.getElementById('fh-vessels');
const companiesEl = document.getElementById('fh-companies');
const dateEl = document.getElementById('fh-date');
const dateEndEl = document.getElementById('fh-date-end');
const fetchFromEl = document.getElementById('fh-fetch-from');
const fetchToEl = document.getElementById('fh-fetch-to');
const directionEl = document.getElementById('fh-direction');
const disruptBtn = document.getElementById('fh-disrupt-btn');
const disruptCountEl = document.getElementById('fh-disrupt-count');
const disruptDlg = document.getElementById('fh-disrupt-dlg');
const disruptDlgTitle = document.getElementById('fh-disrupt-dlg-title');
const disruptDlgMeta = document.getElementById('fh-disrupt-dlg-meta');
const disruptDlgBody = document.getElementById('fh-disrupt-dlg-body');
const disruptRefreshBtn = document.getElementById('fh-disrupt-refresh');
const disruptState = { day: '', items: [], error: '' };
const loadBtn = document.getElementById('fh-load');
const fetchBtn = document.getElementById('fh-fetch');
const locListEl = document.getElementById('loc-list');

let fetchAbort = null;
/** Bumped per board load; a load that finishes after a newer one is discarded. */
let loadSeq = 0;
let nowTimer = 0;
let nowReloadAt = 0;

function setStatus(msg, isError = false) {
  const text = String(msg || '');
  statusEl.textContent = text;
  statusEl.title = text;
  statusEl.classList.toggle('error', isError);
}

function setFetchProgress(done, total) {
  if (!progressEl) return;
  const n = Math.max(1, total | 0);
  const v = Math.max(0, Math.min(done | 0, n));
  progressEl.max = n;
  progressEl.value = v;
  progressEl.hidden = false;
}

function clearFetchProgress() {
  if (!progressEl) return;
  progressEl.hidden = true;
  progressEl.value = 0;
}

function localISO(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function todayISO() {
  return localISO(new Date());
}

function addDaysISO(iso, n) {
  const d = new Date(iso + 'T12:00:00');
  d.setDate(d.getDate() + n);
  return localISO(d);
}

function addMonthsISO(iso, n) {
  const d = new Date(iso + 'T12:00:00');
  d.setMonth(d.getMonth() + n);
  return localISO(d);
}

function monthEndISO(iso) {
  const d = new Date(iso + 'T12:00:00');
  const end = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  return localISO(end);
}

function weekStartISO(iso) {
  const d = new Date(iso + 'T12:00:00');
  const day = (d.getDay() + 6) % 7; // Mon=0
  d.setDate(d.getDate() - day);
  return localISO(d);
}

function daysBetween(from, to) {
  const a = new Date(from + 'T12:00:00');
  const b = new Date(to + 'T12:00:00');
  return Math.max(0, Math.round((b - a) / 86400000));
}

function selectedValues(sel) {
  return [...sel.selectedOptions].map((o) => o.value).filter(Boolean);
}

function itemLabel(it, valueKey, labelFn) {
  if (labelFn) return labelFn(it).toString();
  return (typeof it === 'string' ? it : it[valueKey] || '').toString();
}

function fillSelect(sel, items, { valueKey = 'name', labelFn, selected } = {}) {
  const prev = new Set(selected || selectedValues(sel));
  const sorted = items.slice().sort((a, b) => {
    const va = typeof a === 'string' ? a : a[valueKey];
    const vb = typeof b === 'string' ? b : b[valueKey];
    const aSel = prev.has(va) ? 0 : 1;
    const bSel = prev.has(vb) ? 0 : 1;
    if (aSel !== bSel) return aSel - bSel;
    return itemLabel(a, valueKey, labelFn).localeCompare(itemLabel(b, valueKey, labelFn), undefined, {
      sensitivity: 'base',
    });
  });
  sel.innerHTML = sorted
    .map((it) => {
      const v = typeof it === 'string' ? it : it[valueKey];
      const label = itemLabel(it, valueKey, labelFn);
      const selAttr = prev.has(v) ? ' selected' : '';
      return `<option value="${escapeAttr(v)}"${selAttr}>${escapeHtml(label)}</option>`;
    })
    .join('');
  refilterList(sel);
  updateListSelectionUi(sel);
}

function refilterList(sel) {
  const input = document.getElementById(`${sel.id}-q`);
  const q = (input?.value || '').trim().toLowerCase();
  for (const opt of sel.options) {
    opt.hidden = !!q && !opt.text.toLowerCase().includes(q);
  }
}

function pinSelectedOptions(sel) {
  const opts = [...sel.options];
  const selected = opts.filter((o) => o.selected);
  const rest = opts.filter((o) => !o.selected);
  rest.sort((a, b) => a.text.localeCompare(b.text, undefined, { sensitivity: 'base' }));
  selected.sort((a, b) => a.text.localeCompare(b.text, undefined, { sensitivity: 'base' }));
  for (const o of [...selected, ...rest]) sel.appendChild(o);
}

function optionDisplayName(opt) {
  return String(opt?.text || '')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .trim() || String(opt?.value || '');
}

function updateListSelectionUi(sel) {
  if (!sel) return;
  const picked = [...sel.selectedOptions];
  const countEl = document.getElementById(`${sel.id}-count`);
  if (countEl) {
    // Shown on the filter's popup button: "All", or the picked names.
    if (!picked.length) countEl.textContent = 'All';
    else {
      const names = picked.map(optionDisplayName);
      const max = 2;
      const shown = names.slice(0, max);
      const more = names.length - shown.length;
      countEl.textContent = more > 0 ? `${shown.join(', ')} +${more}` : shown.join(', ');
    }
    countEl.closest('.fh-list-open')?.classList.toggle('has-pick', picked.length > 0);
  }
  pinSelectedOptions(sel);
  refilterList(sel);
  const first = sel.selectedOptions[0];
  if (first) {
    try {
      // Multi-select: keep first selected near the top of the visible list.
      const idx = [...sel.options].indexOf(first);
      const optH = first.offsetHeight || 18;
      sel.scrollTop = Math.max(0, idx * optH);
    } catch {
      /* ignore */
    }
  } else {
    sel.scrollTop = 0;
  }
}

function bindListClear(sel) {
  const input = document.getElementById(`${sel.id}-q`);
  const btn = document.getElementById(`${sel.id}-x`);
  input?.addEventListener('input', () => refilterList(sel));
  btn?.addEventListener('click', () => {
    if (input) input.value = '';
    for (const opt of sel.options) {
      opt.selected = false;
      opt.hidden = false;
    }
    updateListSelectionUi(sel);
    sel.dispatchEvent(new Event('change'));
  });
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function escapeAttr(s) {
  return escapeHtml(s).replace(/'/g, '&#39;');
}

function stripHtml(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Keep paragraph / list structure as newlines (mirrors ferryhopper.format_disruption_body). */
function formatDisruptionBody(s) {
  let t = String(s || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"');
  t = t.replace(/<br\s*\/?>/gi, '\n');
  t = t.replace(/<\/p\s*>/gi, '\n');
  t = t.replace(/<\/li\s*>/gi, '\n');
  t = t.replace(/<\/div\s*>/gi, '\n');
  t = t.replace(/<li[^>]*>/gi, '• ');
  t = t.replace(/<p[^>]*>/gi, '');
  t = t.replace(/<[^>]+>/g, '');
  const lines = t.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').map((ln) => ln.trim());
  const out = [];
  for (const ln of lines) {
    if (ln) out.push(ln);
    else if (out.length && out[out.length - 1] !== '') out.push('');
  }
  return out.join('\n').trim();
}

function bodyHtmlFromPlain(body) {
  const lines = String(body || '').split('\n');
  const parts = [];
  let list = [];
  const flushList = () => {
    if (!list.length) return;
    parts.push(`<ul>${list.map((li) => `<li>${escapeHtml(li)}</li>`).join('')}</ul>`);
    list = [];
  };
  for (const ln of lines) {
    if (!ln) {
      flushList();
      continue;
    }
    if (/^[•\-\*]\s+/.test(ln)) {
      list.push(ln.replace(/^[•\-\*]\s+/, ''));
    } else {
      flushList();
      parts.push(`<p>${escapeHtml(ln)}</p>`);
    }
  }
  flushList();
  return parts.join('') || `<p class="muted">—</p>`;
}

function sailingKey(r) {
  return [
    r.date || '',
    r.depart || '',
    String(r.vessel || '').toUpperCase(),
    String(r.origin || '').toUpperCase(),
    String(r.dest || '').toUpperCase(),
  ].join('|');
}

function timeToMins(hhmm) {
  const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function inTimeWindow(r) {
  const isIn = (r.direction || 'out') === 'in';
  // Returns: filter by arrival into hub so multi-origin voyages stay together.
  const mins = timeToMins(isIn ? r.arrive || r.depart : r.depart);
  if (mins == null) return true;
  let lo = timeToMins(isIn ? state.inFrom : state.outFrom) ?? 0;
  // 23:59 (or missing) = include through end of day / midnight.
  let hi = timeToMins(isIn ? state.inTo : state.outTo);
  if (hi == null || hi >= 23 * 60 + 59) hi = 24 * 60;
  if (lo > hi) [lo, hi] = [hi, lo];
  return mins >= lo && mins <= hi;
}

function matchesShowDirection(r, dir, hubs) {
  const d = dir || 'both';
  if (d === 'both') return true;
  if (d === 'out') return isLeaving(r, hubs);
  if (d === 'in') return isReturning(r, hubs);
  return true;
}

function filteredSailings() {
  const dests = selectedValues(destsEl);
  const vessels = selectedValues(vesselsEl);
  const companies = selectedValues(companiesEl);
  // Search: comma = OR between terms ("kos, symi"); words inside one term must all match ("blue star").
  const terms = (document.getElementById('fh-q')?.value || '')
    .toLowerCase()
    .split(',')
    .map((t) => t.trim().split(/\s+/).filter(Boolean))
    .filter((words) => words.length);
  const hubs = hubNames();
  const showDir = 'both';
  let rows = state.sailings.slice();
  // Always leave+return (Show control removed).
  if (showDir === 'out' || showDir === 'in') {
    rows = rows.filter((r) => matchesShowDirection(r, showDir, hubs));
  }
  if (dests.length) {
    const set = new Set(dests.map((d) => portKey(d)));
    rows = rows.filter((r) => set.has(portKey(r.dest)) || set.has(portKey(r.origin)));
  }
  if (vessels.length) {
    const set = new Set(vessels.map((v) => v.toUpperCase()));
    rows = rows.filter((r) => set.has(String(r.vessel || '').toUpperCase()));
  }
  if (companies.length) {
    const set = new Set(companies.map((c) => c.toUpperCase()));
    rows = rows.filter((r) => set.has(String(r.operator || '').toUpperCase()));
  }
  if (terms.length) {
    rows = rows.filter((r) => {
      const blob = [r.vessel, r.operator, r.origin, r.dest, r.via, r.depart, r.arrive, r.price]
        .join(' ')
        .toLowerCase();
      return terms.some((words) => words.every((w) => blob.includes(w)));
    });
  }
  rows = rows.filter((r) => inTimeWindow(r));
  const col = state.sortCol || 'depart';
  const dir = state.sortDir === 'desc' ? -1 : 1;
  rows = rows.slice().sort((a, b) => {
    const av = String(a[col] ?? '');
    const bv = String(b[col] ?? '');
    if (col === 'duration_min') return dir * ((Number(a.duration_min) || 0) - (Number(b.duration_min) || 0));
    return dir * av.localeCompare(bv, undefined, { numeric: true, sensitivity: 'base' });
  });
  return rows;
}

/** Minutes from midnight; if arrive clock is before depart, treat as next day (+24h). */
function clockSortMin(hhmm, departHhmm) {
  const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/);
  if (!m) return 99999;
  let mins = Number(m[1]) * 60 + Number(m[2]);
  const dm = String(departHhmm || '').match(/^(\d{1,2}):(\d{2})/);
  if (dm) {
    const dep = Number(dm[1]) * 60 + Number(dm[2]);
    if (mins < dep) mins += 24 * 60;
  }
  return mins;
}

function legDuration(r) {
  if (r.duration_min != null && r.duration_min !== '' && !Number.isNaN(Number(r.duration_min))) {
    return Number(r.duration_min);
  }
  return clockSortMin(r.arrive, r.depart) - clockSortMin(r.depart, null);
}

function sortLegs(rows) {
  return rows.slice().sort((a, b) => {
    const d = (a.date || '').localeCompare(b.date || '');
    if (d) return d;
    const dep = (a.depart || '').localeCompare(b.depart || '');
    if (dep) return dep;
    const ves = (a.vessel || '').localeCompare(b.vessel || '');
    if (ves) return ves;
    const dur = legDuration(a) - legDuration(b);
    if (dur) return dur;
    return (a.dest || '').localeCompare(b.dest || '');
  });
}

/** Group legs into voyages. Out: date|depart|vessel|origin. In: date|arrive|vessel|dest. */
function groupVoyages(rows) {
  const map = new Map();
  for (const r of rows) {
    const isIn = (r.direction || 'out') === 'in';
    const key = isIn
      ? [r.date || '', r.arrive || '', String(r.vessel || '').toUpperCase(), r.dest || '', 'in'].join('|')
      : [r.date || '', r.depart || '', String(r.vessel || '').toUpperCase(), r.origin || '', 'out'].join('|');
    let v = map.get(key);
    if (!v) {
      v = {
        date: r.date,
        date_display: r.date_display,
        weekday: r.weekday,
        depart: r.depart,
        arrive: r.arrive,
        vessel: r.vessel,
        operator: r.operator,
        origin: r.origin,
        dest: r.dest,
        direction: r.direction || 'out',
        source: r.source || '',
        operator_schedules: r.operator_schedules,
        operator_url: r.operator_url,
        operator_contact: r.operator_contact,
        dests: [],
      };
      map.set(key, v);
    }
    if (isIn && r.arrive) v.arrive = r.arrive;
    // Out: collect dests; return: collect origins (boarding ports).
    const port = isIn ? r.origin || '—' : r.dest || '—';
    const dur = legDuration(r);
    const existing = v.dests.find((d) => d.name === port);
    if (!existing) {
      v.dests.push({
        name: port,
        price: r.price || '',
        arrive: r.arrive || '',
        depart: r.depart || '',
        trip_id: r.trip_id || '',
        book_url: r.book_url || '',
        via: r.via || '',
        duration_min: dur,
      });
    } else {
      if ((dur ?? 99999) < (existing.duration_min ?? 99999)) {
        existing.arrive = r.arrive || existing.arrive;
        existing.depart = r.depart || existing.depart;
        existing.duration_min = dur;
        existing.via = r.via || existing.via;
        existing.trip_id = r.trip_id || existing.trip_id;
        existing.book_url = r.book_url || existing.book_url;
      }
      if (r.price && (!existing.price || existing.price === '—')) existing.price = r.price;
    }
  }
  for (const v of map.values()) {
    const isIn = (v.direction || 'out') === 'in';
    if (isIn) {
      v.dests.sort(
        (a, b) =>
          String(a.depart || '').localeCompare(String(b.depart || '')) || a.name.localeCompare(b.name),
      );
      v.origin = v.dests.map((d) => d.name).join(' - ');
      v.via = '';
      v.slotTime = v.arrive || v.depart || '';
    } else {
      v.dests.sort(
        (a, b) =>
          (a.duration_min ?? 99999) - (b.duration_min ?? 99999) || a.name.localeCompare(b.name),
      );
      v.via = '';
      v.slotTime = v.depart || '';
    }
  }
  // Preserve input order (week out_in vs by_time). Callers time-sort when needed.
  return [...map.values()];
}

function sortLegsByTime(rows) {
  return [...rows].sort(
    (a, b) =>
      String(a.depart || '').localeCompare(String(b.depart || '')) ||
      String(a.arrive || '').localeCompare(String(b.arrive || '')) ||
      String(a.vessel || '').localeCompare(String(b.vessel || '')),
  );
}

/** Fill Via from sibling legs (mirrors Python annotate_itinerary_via). */
function annotateItineraryVia(rows) {
  const groups = new Map();
  for (const r of rows) {
    const isIn = (r.direction || 'out') === 'in';
    const key = isIn
      ? [r.date || '', r.arrive || '', String(r.vessel || '').toUpperCase(), r.dest || '', 'in'].join('|')
      : [r.date || '', r.depart || '', String(r.vessel || '').toUpperCase(), r.origin || '', 'out'].join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  for (const group of groups.values()) {
    const isIn = (group[0].direction || 'out') === 'in';
    const ordered = isIn
      ? group.slice().sort((a, b) => String(a.depart || '').localeCompare(String(b.depart || '')))
      : group
          .slice()
          .sort(
            (a, b) =>
              (legDuration(a) ?? 99999) - (legDuration(b) ?? 99999) ||
              String(a.dest || '').localeCompare(String(b.dest || '')),
          );
    const names = ordered.map((x) => (isIn ? x.origin : x.dest) || '');
    ordered.forEach((r, i) => {
      const existing = String(r.via || '').trim();
      if (existing && existing !== '—') return;
      const mids = names.slice(0, i).filter((n) => n && n !== '—');
      r.via = mids.length ? mids.join(', ') : '—';
    });
  }
  return rows;
}

function priceRange(dests) {
  const prices = dests.map((d) => d.price).filter((p) => p && p !== '—');
  if (!prices.length) return '';
  const uniq = [...new Set(prices)];
  if (uniq.length === 1) return uniq[0];
  return `${uniq[0]}–${uniq[uniq.length - 1]}`;
}

function destLine(dests, maxShow = 12) {
  const names = dests.map((d) => d.name).filter(Boolean);
  if (!names.length) return '—';
  if (names.length <= maxShow) return names.join(' → ');
  return `${names.slice(0, maxShow).join(' → ')} +${names.length - maxShow}`;
}

function dirMark(direction) {
  return direction === 'in' ? 'ARR' : 'DEP';
}

function dirBadge(mark) {
  if (mark !== 'DEP' && mark !== 'ARR') return escapeHtml(mark || '');
  return `<span class="fh-dir fh-dir-${mark.toLowerCase()}">${mark}</span>`;
}

const OFFICE_COLS = [
  ['date', 'Date'],
  ['dir', ''],
  ['depart', 'Dep'],
  ['arrive', 'Arr'],
  ['vessel', 'Vessel'],
  ['route', 'Route'],
  ['price', 'Price'],
  ['duration', 'Dur'],
];

function officeRowFromLeg(r) {
  return {
    date: r.date || '',
    dir: dirMark(r.direction),
    depart: r.depart || '',
    arrive: r.arrive || '',
    vessel: r.vessel || '',
    route: itineraryChainRow(r),
    price: r.price && r.price !== '—' ? r.price : '',
    duration: fmtDuration(r),
  };
}

function officeRowFromVoyage(v) {
  const ends = voyageEnds(v);
  return {
    date: v.date || '',
    dir: dirMark(v.direction),
    depart: ends.depart,
    arrive: ends.arrive,
    vessel: v.vessel || '',
    route: itineraryChainVoyage(v, 99),
    price: priceRange(v.dests || []) || (v.price && v.price !== '—' ? v.price : ''),
    duration: voyageDuration(v),
  };
}

function officeTableHtml(officeRows) {
  const th =
    OFFICE_COLS.map(([k, lab]) => {
      const cls = k === 'dir' ? 'dir col-dir' : `col-${k}`;
      return `<th class="${cls}">${escapeHtml(lab)}</th>`;
    }).join('') +
    '<th class="fh-pick-th"></th>';
  let body = '';
  if (!officeRows.length) {
    body = `<tr><td colspan="${OFFICE_COLS.length + 1}">—</td></tr>`;
  } else {
    for (const r of officeRows) {
      const trAttrs = r._pickAttrs
        ? `${r._pickAttrs} title="Double-click or Pick to add to trip"`
        : '';
      const pickTd = r._pickKey
        ? `<td class="fh-pick-td">${pickBtnHtml(r._pickKey)}</td>`
        : '<td class="fh-pick-td"></td>';
      const stopSel = stopSelectHtml(r._stopKeys);
      const pickCell = r._pickKey
        ? `<td class="fh-pick-td">${pickBtnHtml(r._pickKey)}${stopSel}</td>`
        : pickTd;
      body += `<tr${trAttrs ? ` ${trAttrs}` : ''}>${OFFICE_COLS.map(([k]) => {
        if (k === 'dir') return `<td class="dir col-dir">${dirBadge(String(r[k] ?? ''))}</td>`;
        if (k === 'vessel') {
          return `<td class="col-vessel">${escapeHtml(String(r[k] ?? ''))}${r._alert ? alertBadge(r._alert) : ''}</td>`;
        }
        return `<td class="col-${k}">${escapeHtml(String(r[k] ?? ''))}</td>`;
      }).join('')}${pickCell}</tr>`;
    }
  }
  return `<table class="fh-day-table"><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table>`;
}

function officeRowWithPick(row, pickSource, voyage = null) {
  const { attrs, key } = pickMeta(pickSource);
  const out = { ...row, _pickAttrs: attrs, _pickKey: key, _alert: disruptionFor(pickSource) };
  if (voyage && (voyage.dests || []).length > 1) out._stopKeys = voyageStopKeys(voyage);
  return out;
}

function officeBucketHtml(bucketRows, { showEmpty } = {}) {
  if (!bucketRows.length) {
    return showEmpty ? `<p class="muted">None in cache — Fetch if needed.</p>` : '';
  }
  // Cards only on narrow viewports (desktop CSS already hides them — skip building).
  const wantCards = typeof window !== 'undefined' && window.matchMedia('(max-width: 899px)').matches;
  if (state.groupVoyages) {
    const voyages = groupVoyages(sortLegsByTime(bucketRows));
    if (!voyages.length) {
      return showEmpty ? `<p class="muted">None in cache — Fetch if needed.</p>` : '';
    }
    const table = officeTableHtml(
      voyages.map((v) => officeRowWithPick(officeRowFromVoyage(v), voyageAsPick(v), v)),
    );
    if (!wantCards) return table;
    const cards = voyages.map((v) => voyageCardHtml(v)).join('');
    return `${table}<div class="fh-day-cards">${cards}</div>`;
  }
  const table = officeTableHtml(
    bucketRows.map((r) => officeRowWithPick(officeRowFromLeg(r), r)),
  );
  if (!wantCards) return table;
  const cards = bucketRows
    .map((r) => {
      const { attrs, key } = pickMeta(r, 'fh-leg-card');
      const block = formatLegBlockHtml(legValsFromRow(r), {
        wrapClass: 'fh-card-body',
        localPill: r.source === 'Local',
        pickKey: key,
        links: opLinks(r),
      });
      return `<article ${attrs}>${block}</article>`;
    })
    .join('');
  return `${table}<div class="fh-day-cards">${cards}</div>`;
}

function syncVesselOptions() {
  const names = [...new Set(state.sailings.map((r) => r.vessel).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: 'base' }),
  );
  state.vessels = names;
  fillSelect(vesselsEl, names, { selected: selectedValues(vesselsEl) });
  const companies = [...new Set(state.sailings.map((r) => r.operator).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: 'base' }),
  );
  state.companies = companies;
  if (companiesEl) fillSelect(companiesEl, companies, { selected: selectedValues(companiesEl) });
}

function vesselDayPortRows(legs) {
  const mins = (hhmm) => {
    const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/);
    if (!m) return 99999;
    return Number(m[1]) * 60 + Number(m[2]);
  };
  const arrAfterDep = (dep, arr) => {
    const depM = mins(dep);
    let arrM = mins(arr);
    if (arrM < 99999 && depM < 99999 && arrM < depM) arrM += 24 * 60;
    return arrM;
  };
  const depBeforeArr = (dep, arr) => {
    const depM = mins(dep);
    const arrM = mins(arr);
    if (depM < 99999 && arrM < 99999 && depM > arrM) return depM - 24 * 60;
    return depM;
  };
  const turnaroundOk = (outArr, retDep) => {
    const am = mins(outArr);
    const dm = mins(retDep);
    if (am >= 99999 || dm >= 99999) return true;
    return dm >= am;
  };
  const outGroups = new Map();
  const inGroups = new Map();
  for (const r of legs) {
    const origin = (r.origin || '').trim() || '—';
    const dest = (r.dest || '').trim() || '—';
    const dep = (r.depart || r.dep || '').trim();
    const arr = (r.arrive || r.arr || '').trim();
    const direction = String(r.direction || '').toLowerCase();
    if (direction === 'in') {
      const key = `${dest}\0${arr}`;
      if (!inGroups.has(key)) inGroups.set(key, { dest, arr, origins: [] });
      inGroups.get(key).origins.push({ origin, dep });
    } else {
      const key = `${origin}\0${dep}`;
      if (!outGroups.has(key)) outGroups.set(key, { origin, dep, dests: [] });
      outGroups.get(key).dests.push({ dest, arr });
    }
  }
  const usedIn = new Set();
  const trips = [];
  const outOrdered = [...outGroups.values()].sort(
    (a, b) =>
      mins(a.dep) - mins(b.dep) ||
      Math.min(...a.dests.map((d) => arrAfterDep(a.dep, d.arr))) -
        Math.min(...b.dests.map((d) => arrAfterDep(b.dep, d.arr))),
  );
  for (const g of outOrdered) {
    g.dests.sort((a, b) => arrAfterDep(g.dep, a.arr) - arrAfterDep(g.dep, b.arr));
    const outPorts = g.dests.map((d) => d.dest);
    const arrByPort = Object.fromEntries(g.dests.map((d) => [d.dest, d.arr]));
    let best = null;
    for (const ig of inGroups.values()) {
      const ik = `${ig.dest}\0${ig.arr}`;
      if (ig.dest !== g.origin || usedIn.has(ik)) continue;
      const byPort = Object.fromEntries(ig.origins.map((o) => [o.origin, o.dep]));
      let turnaround = null;
      for (const p of outPorts) {
        if (byPort[p] != null) turnaround = p;
      }
      if (!turnaround) continue;
      const taDep = byPort[turnaround];
      const outArr = arrByPort[turnaround] || '';
      if (!turnaroundOk(outArr, taDep)) continue;
      let layover = mins(taDep) - mins(outArr);
      if (layover < 0) layover += 24 * 60;
      if (!best || layover < best.layover) {
        best = { layover, ik, ig, turnaround, taDep };
      }
    }
    if (best) {
      usedIn.add(best.ik);
      trips.push({
        start: mins(g.dep),
        kind: 'round',
        origin: g.origin,
        dep: g.dep,
        dests: g.dests,
        turnaround: best.turnaround,
        taDep: best.taDep,
        origins: best.ig.origins,
        inDest: best.ig.dest,
        inArr: best.ig.arr,
      });
    } else {
      trips.push({ start: mins(g.dep), kind: 'out', origin: g.origin, dep: g.dep, dests: g.dests });
    }
  }
  for (const ig of inGroups.values()) {
    const ik = `${ig.dest}\0${ig.arr}`;
    if (usedIn.has(ik)) continue;
    const start = Math.min(...ig.origins.map((o) => depBeforeArr(o.dep, ig.arr)));
    trips.push({ start, kind: 'in', dest: ig.dest, arr: ig.arr, origins: ig.origins });
  }
  trips.sort((a, b) => a.start - b.start || (a.kind === 'in' ? 0 : 1) - (b.kind === 'in' ? 0 : 1));

  const stops = [];
  const emitOrigin = (port, dep) => {
    const last = stops[stops.length - 1];
    if (last && last.port === port && !last.departure) {
      if (last.arrival && !turnaroundOk(last.arrival, dep)) {
        stops.push({ port, arrival: '', departure: dep });
      } else last.departure = dep;
    } else if (!(last && last.port === port && last.departure === dep)) {
      stops.push({ port, arrival: '', departure: dep });
    }
  };
  for (const t of trips) {
    if (t.kind === 'out') {
      emitOrigin(t.origin, t.dep);
      for (const d of t.dests) stops.push({ port: d.dest, arrival: d.arr, departure: '' });
    } else if (t.kind === 'in') {
      for (const o of [...t.origins].sort((a, b) => depBeforeArr(a.dep, t.arr) - depBeforeArr(b.dep, t.arr))) {
        emitOrigin(o.origin, o.dep);
      }
      stops.push({ port: t.dest, arrival: t.arr, departure: '' });
    } else {
      emitOrigin(t.origin, t.dep);
      for (const d of t.dests) stops.push({ port: d.dest, arrival: d.arr, departure: '' });
      for (let i = stops.length - 1; i >= 0; i--) {
        if (stops[i].port === t.turnaround && !stops[i].departure) {
          stops[i].departure = t.taDep;
          break;
        }
      }
      const taKey = depBeforeArr(t.taDep, t.inArr);
      const retCalls = t.origins
        .filter((o) => o.origin !== t.turnaround && depBeforeArr(o.dep, t.inArr) >= taKey)
        .map((o) => [o.origin, o.dep])
        .sort((a, b) => depBeforeArr(a[1], t.inArr) - depBeforeArr(b[1], t.inArr));
      for (const [port, rdep] of retCalls) stops.push({ port, arrival: '', departure: rdep });
      stops.push({ port: t.inDest, arrival: t.inArr, departure: '' });
    }
  }
  return stops;
}

function vesselBlockHtml(vessel, legs) {
  const ports = vesselDayPortRows(legs);
  const pickSrc = legs?.[0];
  const meta = pickSrc ? pickMeta(pickSrc, 'fh-vessel-block') : null;
  const wrap = meta ? meta.attrs : 'class="fh-vessel-block"';
  const legKeys = sortLegsByTime(legs || []).map((r) => {
    const isIn = (r.direction || 'out') === 'in';
    const name = `${r.origin || '—'} → ${r.dest || '—'}`;
    const time = [r.depart, r.arrive].filter(Boolean).join('–');
    return { name, time, price: r.price || '', key: registerPick(r) };
  });
  let html = `<div ${wrap}><div class="fh-vessel-head"><h4>${escapeHtml(vessel)}</h4><span class="fh-vessel-acts">${
    meta ? pickBtnHtml(meta.key) : ''
  }${stopSelectHtml(legKeys, 'Pick a sailing')}</span></div>
    <table class="fh-vessel-table"><thead><tr><th>Port</th><th>Arrival</th><th>Departure</th></tr></thead><tbody>`;
  for (const p of ports) {
    html += `<tr><td>${escapeHtml(p.port)}</td><td>${escapeHtml(p.arrival || '—')}</td><td>${escapeHtml(p.departure || '—')}</td></tr>`;
  }
  html += '</tbody></table><p class="muted fh-vessel-hint">— = no call time at this port</p></div>';
  return html;
}

function vesselWeeksFromRows(rows) {
  const byDay = new Map();
  for (const r of rows) {
    const day = r.date || '—';
    if (!byDay.has(day)) byDay.set(day, new Map());
    const byVessel = byDay.get(day);
    const vessel = r.vessel || '—';
    if (!byVessel.has(vessel)) byVessel.set(vessel, []);
    byVessel.get(vessel).push(r);
  }
  const isoDays = [...byDay.keys()].filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  if (!isoDays.length) return [];
  const first = new Date(isoDays[0] + 'T12:00:00');
  const last = new Date(isoDays[isoDays.length - 1] + 'T12:00:00');
  const start = new Date(first);
  start.setDate(first.getDate() - ((first.getDay() + 6) % 7)); // Monday
  const end = new Date(last);
  end.setDate(last.getDate() + (6 - ((last.getDay() + 6) % 7))); // Sunday
  const weeks = [];
  for (let cur = new Date(start); cur <= end; cur.setDate(cur.getDate() + 7)) {
    const weekStart = new Date(cur);
    const days = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(weekStart);
      d.setDate(weekStart.getDate() + i);
      const iso = localISO(d);
      const byVessel = byDay.get(iso) || new Map();
      days.push({
        day: iso,
        label: `${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][i]} ${d.getDate()}`,
        byVessel,
      });
    }
    const weekEnd = new Date(weekStart);
    weekEnd.setDate(weekStart.getDate() + 6);
    weeks.push({
      title: `Week ${localISO(weekStart)} → ${localISO(weekEnd)}`,
      days,
    });
  }
  return weeks;
}

function renderVessels(rows) {
  if (!rows.length) return '<p class="muted">No sailings.</p>';
  const wrapClass = 'fh-vessels-view fh-vessels-autofit';
  if (state.vesselsLayout === 'week') {
    const weeks = vesselWeeksFromRows(rows);
    if (!weeks.length) return '<p class="muted">No sailings.</p>';
    let html = `<div class="${wrapClass} fh-vessels-week-mode">`;
    for (const week of weeks) {
      html += `<section class="fh-vessel-week"><h3 class="fh-day-head">${escapeHtml(week.title)}</h3><div class="fh-vessel-week-grid">`;
      for (const day of week.days) {
        html += `<div class="fh-vessel-week-col"><h4 class="fh-vessel-week-h">${escapeHtml(day.label)}</h4>`;
        const vessels = [...day.byVessel.keys()].sort((a, b) =>
          a.localeCompare(b, undefined, { sensitivity: 'base' }),
        );
        if (!vessels.length) html += '<p class="muted">—</p>';
        for (const vessel of vessels) html += vesselBlockHtml(vessel, day.byVessel.get(vessel));
        html += '</div>';
      }
      html += '</div></section>';
    }
    html += '</div>';
    return html;
  }
  const byDay = new Map();
  for (const r of rows) {
    const day = r.date || '—';
    if (!byDay.has(day)) byDay.set(day, new Map());
    const byVessel = byDay.get(day);
    const vessel = r.vessel || '—';
    if (!byVessel.has(vessel)) byVessel.set(vessel, []);
    byVessel.get(vessel).push(r);
  }
  let html = `<div class="${wrapClass}">`;
  for (const [day, byVessel] of [...byDay.entries()].sort()) {
    html += `<section class="fh-vessel-day"><h3 class="fh-day-head">${escapeHtml(dayTitle(day) || day)}</h3>`;
    html += '<div class="fh-vessel-day-cards">';
    for (const vessel of [...byVessel.keys()].sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: 'base' }),
    )) {
      html += vesselBlockHtml(vessel, byVessel.get(vessel));
    }
    html += '</div></section>';
  }
  html += '</div>';
  return html;
}

function setFetchUi(running) {
  state.fetching = running;
  if (loadBtn) loadBtn.disabled = running;
  if (fetchBtn) fetchBtn.textContent = running ? 'Stop' : 'Fetch';
  const busy = document.getElementById('fh-data-busy');
  if (busy) busy.hidden = !running;
  document.getElementById('fh-tab-data')?.classList.toggle('is-busy', running);
  if (!running) {
    fetchAbort = null;
    clearFetchProgress();
  }
}

function normalizeView(view) {
  const v = String(view || 'agenda').toLowerCase();
  if (v === 'day') return 'agenda';
  if (v === 'week' || v === 'month' || v === 'vessels' || v === 'agenda') return v;
  return 'agenda';
}

function setView(view) {
  state.view = normalizeView(view);
  document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === state.view));
  applySmartDisplay();
  applyBoardFit();
  applyBoardFont();
  renderLegFieldsUi();
  syncEndVisibility();
  syncWeekScrollUi();
}

/** User-owned focus day (#fh-date). Views derive ranges; never rewrite this to Mon/1st. */
function focusDate() {
  let a = (dateEl.value || todayISO()).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a)) a = todayISO();
  return a;
}

function endDateRaw() {
  let e = (dateEndEl.value || '').trim();
  if (e && !/^\d{4}-\d{2}-\d{2}$/.test(e)) e = '';
  return e;
}

/**
 * Board load/render range from stable focus + view.
 * Week/Month ignore End. Agenda/Vessels use focus→End (empty End ⇒ single day).
 */
function effectiveBoardRange(view = state.view) {
  const v = normalizeView(view);
  const focus = focusDate();
  const endRaw = endDateRaw();

  if (v === 'week') {
    const from = weekStartISO(focus);
    return { from, to: addDaysISO(from, 6), focus };
  }
  if (v === 'month') {
    const from = `${focus.slice(0, 8)}01`;
    const to = monthEndISO(from);
    if (state.monthOtherDays !== false) {
      return { from: weekStartISO(from), to: addDaysISO(weekStartISO(to), 6), focus };
    }
    return { from, to, focus };
  }
  let from = focus;
  let to = endRaw || from;
  if (to < from) to = from;
  return { from, to, focus };
}

function fmtShortDay(iso) {
  const d = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

function clampEndToStart() {
  const from = focusDate();
  const end = endDateRaw();
  if (end && end < from) dateEndEl.value = from;
}

function syncNavTitles() {
  const prev = document.getElementById('fh-prev');
  const next = document.getElementById('fh-next');
  if (!prev || !next) return;
  const v = normalizeView(state.view);
  let unit = 'day';
  if (v === 'week') unit = 'week';
  else if (v === 'month') unit = 'month';
  else {
    const end = endDateRaw();
    const from = focusDate();
    if (end && end !== from && end >= from) unit = `${daysBetween(from, end) + 1} days`;
  }
  prev.title = `Previous ${unit}`;
  next.title = `Next ${unit}`;
}

function syncEndVisibility() {
  const wrap = document.getElementById('fh-date-end-wrap');
  const x = document.getElementById('fh-date-end-x');
  const cap = document.getElementById('fh-span-caption');
  const v = normalizeView(state.view);
  const show = v === 'agenda' || v === 'vessels';
  const fields = document.getElementById('fh-date-end-fields');
  if (wrap) wrap.hidden = false;
  if (fields) fields.hidden = !show;
  if (x) {
    const on = show && !!endDateRaw();
    x.hidden = !on;
    x.classList.toggle('always', on);
  }
  if (cap) {
    if (v === 'week') {
      const from = weekStartISO(focusDate());
      const to = addDaysISO(from, 6);
      cap.hidden = false;
      cap.textContent = `${fmtShortDay(from)} – ${fmtShortDay(to)}`;
    } else if (v === 'month') {
      cap.hidden = false;
      cap.textContent = new Date(`${focusDate().slice(0, 7)}-01T12:00:00`).toLocaleDateString(undefined, {
        month: 'long',
        year: 'numeric',
      });
    } else {
      cap.hidden = true;
      cap.textContent = '';
    }
  }
  syncNavTitles();
}

/** Fetch/Clear range — independent of board When. */
function fetchRangeParams() {
  let from = (fetchFromEl?.value || dateEl.value || todayISO()).trim();
  let to = (fetchToEl?.value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) from = todayISO();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(to)) to = from;
  if (to < from) to = from;
  return { from, to };
}

function ensureFetchDatesDefaulted() {
  if (!fetchFromEl) return;
  if (!fetchFromEl.value) fetchFromEl.value = dateEl.value || todayISO();
  if (fetchToEl && !fetchToEl.value) fetchToEl.value = dateEndEl.value || fetchFromEl.value;
}

function useWhenFetchDates() {
  if (!fetchFromEl) return;
  const r = effectiveBoardRange();
  fetchFromEl.value = r.from || dateEl.value || todayISO();
  if (fetchToEl) fetchToEl.value = r.to || fetchFromEl.value;
  savePrefs();
}

function syncDataSideHint() {
  const el = document.getElementById('fh-data-side-hint');
  if (!el) return;
  const hubs = selectedValues(originsEl);
  const hub = (hubs.length ? hubs : ['Rhodes']).join(', ');
  el.textContent = `Fetch uses Hub from Filters (${hub}) · these dates · independent of When.`;
}

function bindDialogBackdrop(dlg) {
  if (!dlg || dlg.dataset.backdropBound === '1') return;
  dlg.dataset.backdropBound = '1';
  dlg.addEventListener('click', (ev) => {
    if (ev.target === dlg) dlg.close();
  });
}

function daysFromToday(iso) {
  return Math.abs(daysBetween(todayISO(), iso));
}

/** If saved board anchor is stale, snap to today (keeps Fetch prefs). */
function guardStaleAnchor() {
  const a = (dateEl.value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a)) {
    dateEl.value = todayISO();
    return;
  }
  if (daysFromToday(a) > 45) {
    dateEl.value = todayISO();
    if (state.view === 'agenda' || state.view === 'vessels') dateEndEl.value = '';
  }
}

function syncSegGroup(attr, value) {
  document.querySelectorAll(`[${attr}]`).forEach((b) => {
    b.classList.toggle('active', b.getAttribute(attr) === value);
  });
}

function applyBoardFit() {
  // Agenda uses Table columns Natural/Fit instead; Shrink + anywhere-wrap crushed route text.
  const v = normalizeView(state.view);
  const pref = viewChrome(v).fit === 'shrink' ? 'shrink' : 'scroll';
  const fit = isMobileFilters() || v === 'agenda' ? 'scroll' : pref;
  document.body.classList.remove('fh-board-fit-scroll', 'fh-board-fit-shrink');
  document.body.classList.add(`fh-board-fit-${fit}`);
  syncSegGroup('data-board-fit', pref);
  syncWeekScrollUi();
}

function applyTableFit() {
  const fit = state.tableFit === 'fit' ? 'fit' : 'natural';
  document.body.classList.toggle('fh-table-fit', fit === 'fit');
  syncSegGroup('data-table-fit', fit);
}

function applyChromeDensity() {
  const compact = state.chromeDensity !== 'comfortable';
  state.chromeDensity = compact ? 'compact' : 'comfortable';
  document.body.classList.toggle('fh-chrome-compact', compact);
  document.body.classList.toggle('fh-chrome-comfortable', !compact);
  syncSegGroup('data-chrome-density', state.chromeDensity);
  syncStickyTop();
}

/** Sync week scroll only works with Board fit: Shrink + Week (nested column scroll). */
function syncWeekScrollUi() {
  const wrap = document.getElementById('fh-sync-week-scroll-wrap');
  const el = document.getElementById('fh-sync-week-scroll');
  if (!wrap || !el) return;
  const usable =
    viewChrome('week').fit === 'shrink' && normalizeView(state.view) === 'week' && !isMobileFilters();
  wrap.hidden = !usable;
  el.disabled = !usable;
  if (usable) el.checked = !!state.syncWeekScroll;
  wrap.title = usable
    ? 'Keep week day columns scrolled together'
    : 'Needs Board fit: Shrink and Week view (desktop)';
}

function applyPickArm() {
  document.querySelectorAll('.fh-trip-bar-slot').forEach((el) => {
    el.classList.toggle('is-armed', el.dataset.slot === state.pickArm);
  });
}

const PAL_TOKENS = [
  { id: '--sea-deep', label: 'Sea deep', tip: 'Header and chrome fill' },
  { id: '--sea-mid', label: 'Sea mid', tip: 'Active tabs, links, mid teal' },
  { id: '--foam', label: 'Foam', tip: 'Light text on teal chrome' },
  { id: '--sand', label: 'Sand', tip: 'Atmosphere glow' },
  { id: '--ink', label: 'Ink', tip: 'Body text' },
  { id: '--accent', label: 'Accent', tip: 'Highlights and TV/now accents' },
  { id: '--err', label: 'Error', tip: 'Errors and warnings' },
  { id: '--fh-canvas', label: 'Canvas', tip: 'Page behind the board and sidebar' },
  { id: '--fh-surface', label: 'Board', tip: 'Board and table surface' },
  { id: '--fh-panel', label: 'Panel', tip: 'Sidebar and drawer fill' },
  { id: '--fh-line', label: 'Line', tip: 'Borders and table grid' },
];

function palHex(raw) {
  const s = String(raw || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) return `#${[...s.slice(1)].map((c) => c + c).join('')}`.toLowerCase();
  const m = s.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!m) return '';
  return `#${[m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`;
}

function palRoot() {
  return document.body?.classList.contains('fh-page') ? document.body : document.documentElement;
}

function palComputed(token) {
  return palHex(getComputedStyle(palRoot()).getPropertyValue(token)) || '#000000';
}

function palValue(token) {
  const over = palHex(state.palette?.[token]);
  return over || palComputed(token);
}

function applyPalette() {
  const pal = state.palette && typeof state.palette === 'object' ? state.palette : {};
  const decls = PAL_TOKENS.map((t) => {
    const hex = palHex(pal[t.id]);
    return hex ? `${t.id}:${hex}` : '';
  }).filter(Boolean);
  let el = document.getElementById('fh-palette');
  if (!el) {
    el = document.createElement('style');
    el.id = 'fh-palette';
    document.head.appendChild(el);
  }
  const body = decls.map((d) => `${d} !important`).join(';');
  el.textContent = decls.length ? `:root, html body.fh-page{${body}}` : '';
}

function applyConfirmClose() {
  const wrap = document.getElementById('fh-confirm-close-wrap');
  if (wrap) wrap.hidden = !window.pywebview;
}

let palHitTimer = 0;

function clearPalHighlight() {
  document.querySelectorAll('.fh-pal-hit').forEach((el) => el.classList.remove('fh-pal-hit'));
}

function dismissPaletteSel() {
  clearTimeout(palHitTimer);
  palHitTimer = 0;
  state.palFocus = '';
  state.palSel = [];
  clearPalHighlight();
  renderPaletteUi();
}

function armPalHitTimer() {
  clearTimeout(palHitTimer);
  palHitTimer = setTimeout(dismissPaletteSel, 5000);
}

function palCopyStatus(msg) {
  const el = document.getElementById('fh-pal-status');
  if (!el) return;
  el.hidden = !msg;
  el.textContent = msg || '';
}

async function palCopyHex(hex) {
  try {
    await navigator.clipboard.writeText(hex);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = hex;
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

function palVarSelectors(token) {
  const needle = `var(${token}`;
  const sels = [];
  for (const sheet of document.styleSheets) {
    let rules;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    for (const rule of rules || []) {
      if (!rule.selectorText || !rule.cssText || !rule.cssText.includes(needle)) continue;
      sels.push(rule.selectorText);
    }
  }
  return sels;
}

function highlightPalette(token) {
  clearPalHighlight();
  clearTimeout(palHitTimer);
  palHitTimer = 0;
  if (!token) return;
  const hex = palValue(token);
  const rgb = (() => {
    const h = hex.replace('#', '');
    return `rgb(${parseInt(h.slice(0, 2), 16)}, ${parseInt(h.slice(2, 4), 16)}, ${parseInt(h.slice(4, 6), 16)})`;
  })();
  document.querySelectorAll('[data-pal]').forEach((el) => {
    if ((el.dataset.pal || '').split(/\s+/).includes(token)) el.classList.add('fh-pal-hit');
  });
  for (const sel of palVarSelectors(token)) {
    try {
      document.querySelectorAll(sel).forEach((el) => {
        if (el === document.documentElement) return;
        el.classList.add('fh-pal-hit');
      });
    } catch {
      /* invalid selector */
    }
  }
  const scan = document.querySelectorAll(
    '.atmosphere, .app-shell, .fh-top, .fh-top *, .fh-filters, .fh-filters *, .fh-board-span-title, .fh-day-head, .fh-month-head, .fh-month-cell, .fh-week-vdual-h, .fh-week-rows-h, .seg-btn, .ghost, .ghost-dark, a',
  );
  scan.forEach((el) => {
    if (el.classList.contains('fh-pal-hit')) return;
    const cs = getComputedStyle(el);
    if (cs.color === rgb || cs.backgroundColor === rgb || cs.borderTopColor === rgb || cs.outlineColor === rgb) {
      el.classList.add('fh-pal-hit');
    }
  });
  armPalHitTimer();
}

function palWrite(tokens, hex, { ui = true } = {}) {
  const next = palHex(hex);
  if (!next) return;
  if (!state.palette) state.palette = {};
  for (const id of tokens) state.palette[id] = next;
  applyPalette();
  savePrefs();
  if (ui) renderPaletteUi();
  highlightPalette(state.palFocus);
}

function palReset(token) {
  if (!state.palette) state.palette = {};
  if (token) delete state.palette[token];
  else state.palette = {};
  applyPalette();
  savePrefs();
  renderPaletteUi();
  highlightPalette(state.palFocus);
}

function renderPaletteUi() {
  const host = document.getElementById('fh-pal-list');
  if (!host) return;
  const sel = new Set(state.palSel || []);
  const focusHex = state.palFocus ? palValue(state.palFocus) : '';
  host.innerHTML = PAL_TOKENS.map((t) => {
    const hex = palValue(t.id);
    const on = sel.has(t.id) || state.palFocus === t.id;
    const same = !on && focusHex && hex === focusHex;
    return (
      `<div class="fh-pal-row${on ? ' is-on' : ''}${same ? ' is-same' : ''}" data-pal-id="${t.id}" title="${t.label} — ${t.tip || ''}">` +
      `<input type="color" data-pal-color="${t.id}" value="${hex}" aria-label="${t.label} color" title="${t.label} — ${t.tip || ''}" />` +
      `<input type="text" data-pal-hex="${t.id}" value="${hex}" maxlength="7" spellcheck="false" aria-label="${t.label} hex" title="${t.label} hex" />` +
      `<button type="button" class="ghost-dark" data-pal-reset="${t.id}" title="Reset ${t.label}">↺</button>` +
      `</div>`
    );
  }).join('');
}

function bindPaletteUi() {
  const host = document.getElementById('fh-pal-list');
  if (!host || host.dataset.bound === '1') return;
  host.dataset.bound = '1';
  host.addEventListener('click', (ev) => {
    const reset = ev.target.closest('[data-pal-reset]');
    if (reset) {
      palReset(reset.getAttribute('data-pal-reset'));
      return;
    }
    const row = ev.target.closest('.fh-pal-row');
    if (!row) return;
    const id = row.getAttribute('data-pal-id');
    const ids = PAL_TOKENS.map((t) => t.id);
    const editing = !!ev.target.closest('[data-pal-color], [data-pal-hex]');
    if (!editing && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey && state.palFocus === id && (state.palSel || []).length <= 1) {
      dismissPaletteSel();
      return;
    }
    if (ev.shiftKey && state.palFocus) {
      const a = ids.indexOf(state.palFocus);
      const b = ids.indexOf(id);
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      state.palSel = ids.slice(lo, hi + 1);
    } else if (ev.ctrlKey || ev.metaKey) {
      const set = new Set(state.palSel || []);
      if (set.has(id)) set.delete(id);
      else set.add(id);
      state.palSel = [...set];
      if (!state.palFocus) state.palFocus = id;
      if (!state.palSel.length) {
        dismissPaletteSel();
        return;
      }
    } else {
      state.palSel = [id];
      state.palFocus = id;
    }
    if (!editing) renderPaletteUi();
    else {
      const focusHex = state.palFocus ? palValue(state.palFocus) : '';
      host.querySelectorAll('.fh-pal-row').forEach((r) => {
        const id2 = r.getAttribute('data-pal-id');
        const on = (state.palSel || []).includes(id2) || state.palFocus === id2;
        r.classList.toggle('is-on', on);
        r.classList.toggle('is-same', !on && !!focusHex && palValue(id2) === focusHex);
      });
    }
    highlightPalette(state.palFocus);
  });
  const writeFrom = (ev) => {
    const color = ev.target.closest('[data-pal-color]');
    const hexEl = ev.target.closest('[data-pal-hex]');
    const id = (color || hexEl)?.getAttribute(color ? 'data-pal-color' : 'data-pal-hex');
    if (!id) return;
    state.palFocus = id;
    if (!(state.palSel || []).includes(id)) state.palSel = [id];
    const hex = palHex(ev.target.value);
    if (!hex) return;
    const targets = (state.palSel || []).includes(id) && (state.palSel || []).length > 1 ? state.palSel : [id];
    palWrite(targets, hex, { ui: ev.type === 'change' });
  };
  host.addEventListener('input', writeFrom);
  host.addEventListener('change', writeFrom);
  document.getElementById('fh-pal-copy')?.addEventListener('click', async () => {
    if (!state.palFocus) {
      palCopyStatus('Click a color first.');
      return;
    }
    const hex = palValue(state.palFocus);
    const ok = await palCopyHex(hex);
    palCopyStatus(ok ? `Copied ${hex}` : `Could not copy ${hex}`);
    setStatus(ok ? `Copied ${hex}` : `Could not copy ${hex}`, !ok);
  });
  document.getElementById('fh-pal-apply')?.addEventListener('click', () => {
    const hex = palValue(state.palFocus || PAL_TOKENS[0].id);
    const targets = (state.palSel || []).filter((id) => id !== state.palFocus);
    if (!targets.length) return;
    palWrite(targets, hex);
  });
  document.getElementById('fh-pal-reset-all')?.addEventListener('click', () => palReset());
  new MutationObserver(() => {
    applyPalette();
    renderPaletteUi();
    highlightPalette(state.palFocus);
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-rk-theme'] });
}

function tripVia() {
  if (!Array.isArray(state.tripPicks.via)) state.tripPicks.via = [];
  return state.tripPicks.via;
}

function tripLegSort(a, b) {
  return `${a.date || ''} ${a.depart || ''}`.localeCompare(`${b.date || ''} ${b.depart || ''}`);
}

function tripEndPick() {
  const chain = [state.tripPicks.out, ...[...tripVia()].sort(tripLegSort)].filter(Boolean);
  return chain[chain.length - 1] || null;
}

function tripPickCount() {
  return (state.tripPicks.out ? 1 : 0) + (state.tripPicks.in ? 1 : 0) + tripVia().length;
}

function rowIsPicked(r) {
  return (
    rowMatchesPick(state.tripPicks.out, r) ||
    rowMatchesPick(state.tripPicks.in, r) ||
    tripVia().some((p) => rowMatchesPick(p, r))
  );
}

function resolvePickSlot(r) {
  if (state.pickArm === 'out' || state.pickArm === 'in') return state.pickArm;
  const hubs = hubNames();
  const leave = isLeaving(r, hubs);
  const ret = isReturning(r, hubs);
  if (leave && !ret) return 'out';
  if (ret && !leave) return 'in';
  if (leave && ret) {
    if (!state.tripPicks.out) return 'out';
    if (!state.tripPicks.in) return 'in';
    return 'via';
  }
  if (!r.origin || !r.dest) {
    if ((r.direction || '') === 'in') return 'in';
    if ((r.direction || '') === 'out') return 'out';
  }
  return 'via';
}

function tripBarSummary(r) {
  if (!r) return '<p class="muted fh-pick-empty">— empty —</p>';
  return `<p class="fh-pick-body">${dirBadge(dirMark(r.direction))} ${escapeHtml(r.date || '')}
${escapeHtml(r.depart || '—')} → ${escapeHtml(r.arrive || '—')} · ${escapeHtml(r.vessel || '—')}
${escapeHtml(r.origin || '—')} → ${escapeHtml(r.dest || '—')}</p>`;
}

function applySmartDisplay() {
  const v = normalizeView(state.view);
  const monthCal = v === 'month' && state.monthPane !== 'prices';
  const smart = true; // the 'Only options for this view' switch was removed: always on
  const show = {
    smart: true,
    group: !smart || ['agenda', 'week'].includes(v) || monthCal,
    font: !smart || ['agenda', 'week', 'vessels'].includes(v) || monthCal,
    fields: !smart || v === 'week' || monthCal,
    agenda: !smart || v === 'agenda',
    'week-split': !smart || v === 'week',
    vessels: !smart || v === 'vessels',
    'board-fit': !isMobileFilters() && (['week', 'vessels'].includes(v) || monthCal),
    'table-fit': !smart || v === 'agenda',
    'month-other': !smart || monthCal,
  };
  // Class + hidden: `.fh-check`/`.fh-filter-field { display:flex }` beats bare [hidden].
  document.querySelectorAll('[data-display]').forEach((el) => {
    const key = el.getAttribute('data-display');
    const on = !!(show[key] ?? true);
    el.hidden = !on;
    el.classList.toggle('fh-display-off', !on);
  });
}

/**
 * Switch view. Week/Month only change what's displayed; Agenda From/to stay sticky.
 */
function applyViewOnly(view) {
  const prev = effectiveBoardRange();
  const next = normalizeView(view);

  clampEndToStart();
  setView(next);
  const cur = effectiveBoardRange();
  if (cur.from !== prev.from || cur.to !== prev.to) {
    loadSailings({ quiet: true });
  } else if (window.RK) {
    window.RK.transition(render);
  } else {
    render();
  }
}

// The "When" buttons only move the dates; the view (Agenda/Week/Month/Vessels) stays as picked.
function goToday() {
  const t = todayISO();
  const v = normalizeView(state.view);
  dateEl.value = t;
  if (v === 'agenda' || v === 'vessels') dateEndEl.value = '';
  clampEndToStart();
  loadSailings();
}

function goThisWeek() {
  const v = normalizeView(state.view);
  const mon = weekStartISO(todayISO());
  if (v === 'agenda' || v === 'vessels') {
    dateEl.value = mon; // Monday → Sunday as a range
    dateEndEl.value = addDaysISO(mon, 6);
  } else {
    dateEl.value = todayISO(); // Week shows this week; Month shows the month containing it
  }
  clampEndToStart();
  loadSailings();
}

function goThisMonth() {
  const v = normalizeView(state.view);
  const t = todayISO();
  if (v === 'agenda' || v === 'vessels') {
    dateEl.value = `${t.slice(0, 8)}01`;
    dateEndEl.value = monthEndISO(t);
  } else {
    dateEl.value = t;
  }
  clampEndToStart();
  loadSailings();
}

const PORT_ALIAS = {
  RHODES: 'RODOS',
  RHODOS: 'RODOS',
  RODOS: 'RODOS',
  'SKALA KAMIROU(RHO)': 'SKALA KAMIROU(RHO)',
  'SKALA KAMIROU': 'SKALA KAMIROU(RHO)',
  'KAMIROS SKALA': 'SKALA KAMIROU(RHO)',
  'KAMEIROS SKALA': 'SKALA KAMIROU(RHO)',
};

function portKey(name) {
  const u = String(name || '').toUpperCase().trim();
  return PORT_ALIAS[u] || u;
}

/** One hub label for Rhodes/RODOS/RHODOS — keep value "Rhodes" so cache slugs stay `rhodes`. */
function canonicalHubName(name) {
  return portKey(name) === 'RODOS' ? 'Rhodes' : String(name || '').trim();
}

function normalizePortsList(ports) {
  const out = [];
  let sawRhodes = false;
  for (const p of ports || []) {
    if (portKey(p.name) === 'RODOS') {
      if (sawRhodes) continue;
      sawRhodes = true;
      out.push({ ...p, name: 'Rhodes', code: p.code || 'RHO' });
      continue;
    }
    out.push(p);
  }
  if (!sawRhodes) out.unshift({ name: 'Rhodes', code: 'RHO', country: 'Greece' });
  return out;
}

function hubNames() {
  return selectedValues(originsEl).length ? selectedValues(originsEl) : ['Rhodes'];
}

function hubKeySet(hubs) {
  const set = new Set();
  for (const h of hubs) {
    const k = portKey(h);
    set.add(k);
    if (k === 'RODOS') {
      for (const s of RHODES_SATELLITES) set.add(portKey(s));
    }
  }
  return set;
}

function isLeaving(r, hubs) {
  return hubKeySet(hubs).has(portKey(r.origin));
}

function isReturning(r, hubs) {
  return hubKeySet(hubs).has(portKey(r.dest));
}

function applySidebar(pos) {
  const p = pos === 'right' ? 'right' : 'left';
  state.sidebar = p;
  document.body.classList.remove('fh-sidebar-top', 'fh-sidebar-left', 'fh-sidebar-right');
  document.body.classList.add(`fh-sidebar-${p}`);
  document.querySelectorAll('[data-sidebar]').forEach((b) => {
    b.classList.toggle('active', b.dataset.sidebar === p);
  });
}

async function loadPorts() {
  let data;
  if (isStaticHost()) {
    data = await loadDataJson('ferryhopper_ports.json');
  } else {
    try {
      data = await fetchJson(apiUrl('api/ferryhopper/ports'));
    } catch {
      data = await loadDataJson('ferryhopper_ports.json');
    }
  }
  state.ports = data.ports || [];
  state.ports.sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' }));
  let prefs = {};
  try {
    if (!isStaticHost()) {
      prefs = await fetchJson(apiUrl('api/ferryhopper/prefs'));
    }
  } catch {
    /* ignore */
  }
  try {
    const local = JSON.parse(localStorage.getItem('fh_prefs') || '{}');
    prefs = { ...prefs, ...local };
  } catch {
    /* ignore */
  }
  const selectedRaw = prefs.origins?.length ? prefs.origins : ['Rhodes'];
  const selected = [...new Set(selectedRaw.map(canonicalHubName).filter(Boolean))];
  if (!selected.length) selected.push('Rhodes');
  prefs.origins = selected;
  state.direction = 'both';
  if (directionEl) directionEl.value = 'both';
  state.groupVoyages = prefs.group_voyages !== false;
  const groupEl = document.getElementById('fh-group');
  if (groupEl) groupEl.checked = state.groupVoyages;
  state.vesselsLayout = prefs.vessels_layout === 'week' ? 'week' : 'stack';
  state.monthPane = prefs.month_pane === 'prices' ? 'prices' : 'calendar';
  state.monthOtherDays = prefs.month_other_days !== false;
  const monthOtherEl = document.getElementById('fh-month-other');
  if (monthOtherEl) monthOtherEl.checked = state.monthOtherDays;
  state.palette = prefs.palette && typeof prefs.palette === 'object' ? { ...prefs.palette } : {};
  applyPalette();
  renderPaletteUi();
  state.filtersCollapsed = !!prefs.filters_collapsed;
  state.smartDisplay = prefs.smart_display !== false;
  state.tableFit = prefs.table_fit === 'fit' ? 'fit' : 'natural';
  state.chromeDensity = prefs.chrome_density === 'comfortable' ? 'comfortable' : 'compact';
  loadViewChromePrefs(prefs);
  loadLegFieldPrefs();
  state.syncWeekScroll = prefs.sync_week_scroll !== false;
  const syncWeekEl = document.getElementById('fh-sync-week-scroll');
  if (syncWeekEl) syncWeekEl.checked = state.syncWeekScroll;
  state.agendaGroup = prefs.agenda_group === 'direction' ? 'direction' : 'day';
  state.weekSplit = prefs.week_split === 'rows' ? 'rows' : 'dual';
  state.showTripPicker = !!prefs.show_trip_picker;
  state.tripTools = prefs.trip_tools !== false;
  document.body.classList.toggle('fh-trip-off', !state.tripTools);
  const ttEl = document.getElementById('fh-trip-tools');
  if (ttEl) ttEl.checked = state.tripTools;
  state.confirmClose = prefs.confirm_close !== false;
  const ccEl = document.getElementById('fh-confirm-close');
  if (ccEl) ccEl.checked = state.confirmClose;
  applyConfirmClose();
  const fromPref = String(prefs.board_from || '').trim();
  const toPref = String(prefs.board_to || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(fromPref)) dateEl.value = fromPref;
  else if (!dateEl.value) dateEl.value = todayISO();
  if (/^\d{4}-\d{2}-\d{2}$/.test(toPref)) dateEndEl.value = toPref;
  else if (toPref === '') {
    /* keep empty To = single-day / view-derived */
  }
  setView(prefs.view || state.view || 'agenda');
  guardStaleAnchor();
  // Date = focus only; do not rewrite to week Mon / month 1st
  const fetchFromPref = String(prefs.fetch_from || '').trim();
  const fetchToPref = String(prefs.fetch_to || '').trim();
  if (fetchFromEl) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(fetchFromPref)) fetchFromEl.value = fetchFromPref;
    else if (!fetchFromEl.value) fetchFromEl.value = dateEl.value || todayISO();
  }
  if (fetchToEl) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(fetchToPref)) fetchToEl.value = fetchToPref;
    else if (!fetchToEl.value) fetchToEl.value = dateEndEl.value || fetchFromEl?.value || todayISO();
  }
  const sdEl = document.getElementById('fh-smart-display');
  if (sdEl) sdEl.checked = state.smartDisplay;
  syncSegGroup('data-vessels-layout', state.vesselsLayout === 'week' ? 'week' : 'stack');
  syncSegGroup('data-agenda-group', state.agendaGroup === 'direction' ? 'direction' : 'day');
  syncSegGroup('data-week-split', state.weekSplit === 'rows' ? 'rows' : 'dual');
  applyBoardFit();
  applyTableFit();
  applyBoardFont();
  applyChromeDensity();
  applyPickArm();
  applySmartDisplay();
  renderLegFieldsUi();
  applySidebar(prefs.sidebar === 'right' ? 'right' : 'left');
  if (Array.isArray(prefs.export_formats) && prefs.export_formats.length) {
    state.exportFormats = prefs.export_formats.filter((x) => ['csv', 'tsv', 'md', 'html'].includes(x));
    try {
      localStorage.setItem('fh_export_formats', JSON.stringify(state.exportFormats));
    } catch {
      /* ignore */
    }
  } else {
    state.exportFormats = savedExportFormats();
  }
  state.ports = normalizePortsList(state.ports);
  const names = new Set(state.ports.map((p) => p.name));
  for (const o of selected) {
    if (o && !names.has(o)) {
      state.ports.unshift({ name: o, code: '', country: 'Greece' });
      names.add(o);
    }
  }
  if (!state.ports.length) {
    state.ports = [
      { name: 'Rhodes', code: 'RHO', country: 'Greece' },
      { name: 'Piraeus', code: 'PIR', country: 'Greece' },
    ];
  }
  fillSelect(originsEl, state.ports, {
    labelFn: (p) => (p.code ? `${p.name} (${p.code})` : p.name),
    selected,
  });
  localStorage.setItem('fh_prefs', JSON.stringify(prefs));
}

async function loadConnections() {
  const origins = selectedValues(originsEl);
  if (!origins.length) {
    fillSelect(destsEl, []);
    return;
  }
  const all = [];
  const seen = new Set();
  for (const origin of origins) {
    try {
      let data;
      if (isStaticHost()) {
        data = await loadDataJson(`ferryhopper_conn_${originSlug(origin)}.json`);
      } else {
        try {
          data = await fetchJson(
            apiUrl(`api/ferryhopper/connections?origin=${encodeURIComponent(origin)}`),
          );
        } catch {
          data = await loadDataJson(`ferryhopper_conn_${originSlug(origin)}.json`);
        }
      }
      for (const d of data.destinations || []) {
        if (seen.has(d.name)) continue;
        seen.add(d.name);
        all.push(d);
      }
    } catch {
      /* skip */
    }
  }
  state.dests = all;
  const prefs = JSON.parse(localStorage.getItem('fh_prefs') || '{}');
  fillSelect(destsEl, all, {
    labelFn: (d) => (d.code ? `${d.name} (${d.code})` : d.name),
    selected: prefs.dests || [],
  });
}

function extractDisruptionItems(payload) {
  let root = payload;
  if (root && typeof root === 'object' && root.data != null) root = root.data;
  if (typeof root === 'string') {
    try {
      root = JSON.parse(root);
    } catch {
      const body = formatDisruptionBody(root) || stripHtml(root);
      return body ? [{ title: 'Disruption', body }] : [];
    }
  }
  if (!root || typeof root !== 'object') return [];
  let list = root.disruptions || root.items || root.alerts;
  if (!list && Array.isArray(root)) list = root;
  if (!Array.isArray(list)) return [];
  return list
    .map((it) => {
      if (typeof it === 'string') {
        const body = formatDisruptionBody(it) || stripHtml(it);
        return { title: 'Disruption', body };
      }
      const raw = it.content || it.description || it.message || '';
      return {
        title: stripHtml(it.title || it.type || 'Disruption'),
        body: formatDisruptionBody(raw) || stripHtml(raw),
      };
    })
    .filter((it) => it.title || it.body);
}

function renderDisruptDialog() {
  const day = disruptState.day || '';
  if (disruptDlgTitle) disruptDlgTitle.textContent = `Disruptions — ${day}`;
  if (disruptDlgMeta) {
    disruptDlgMeta.textContent = day
      ? `Ferryhopper alerts for ${day} (From / range start · country GR)`
      : '';
  }
  if (!disruptDlgBody) return;
  if (disruptState.error) {
    disruptDlgBody.innerHTML = `<p class="muted">Unavailable: ${escapeHtml(disruptState.error)}</p>`;
    return;
  }
  const items = disruptState.items || [];
  if (!items.length) {
    disruptDlgBody.innerHTML = '<p class="muted">None reported for this date.</p>';
    return;
  }
  disruptDlgBody.innerHTML = items
    .map(
      (it) =>
        `<article class="fh-disrupt-card"><h3>${escapeHtml(it.title || 'Disruption')}</h3>${bodyHtmlFromPlain(
          it.body || '',
        )}</article>`,
    )
    .join('');
}

function applyDisruptBadge() {
  const n = (disruptState.items || []).length;
  if (disruptCountEl) disruptCountEl.textContent = disruptState.error ? '!' : String(n);
  if (disruptBtn) {
    disruptBtn.classList.toggle('has-alerts', n > 0);
    disruptBtn.classList.toggle('is-error', !!disruptState.error);
    disruptBtn.title = disruptState.day
      ? `Alerts for ${disruptState.day}${n ? ` · ${n}` : ''}`
      : 'Disruptions';
  }
}

async function loadDisruptions(day, { refresh = false } = {}) {
  disruptState.day = day;
  const q = new URLSearchParams({ date: day });
  if (refresh) q.set('refresh', '1');
  if (refresh && disruptCountEl) disruptCountEl.textContent = '…';
  if (refresh && disruptRefreshBtn) disruptRefreshBtn.disabled = true;
  try {
    let data;
    if (isStaticHost()) {
      data = await loadDataJson(`ferryhopper_disruptions_GR_${day}.json`);
    } else {
      try {
        data = await fetchJson(apiUrl(`api/ferryhopper/disruptions?${q}`));
      } catch {
        data = await loadDataJson(`ferryhopper_disruptions_GR_${day}.json`);
      }
    }
    disruptState.items = extractDisruptionItems(data);
    disruptState.error = '';
  } catch (e) {
    disruptState.items = [];
    disruptState.error = isStaticHost() ? '' : String(e.message || e);
  } finally {
    if (disruptRefreshBtn) disruptRefreshBtn.disabled = false;
    applyDisruptBadge();
    if (disruptDlg?.open) renderDisruptDialog();
  }
}

/* Bottom line always shows both: "App … · Data …" (— when unknown). */
function renderInfoBar() {
  const el = document.getElementById('fh-info');
  if (!el) return;
  const fmt = window.RK && window.RK.formatStamp ? window.RK.formatStamp : null;
  const appRaw =
    state.appUpdated ||
    (document.lastModified ? new Date(document.lastModified) : null);
  const dataRaw = state.dataUpdated || null;
  const appS = appRaw && fmt ? fmt(appRaw) : appRaw ? String(appRaw) : '';
  const dataS = dataRaw && fmt ? fmt(dataRaw) : dataRaw ? String(dataRaw) : '';
  el.textContent = `App ${appS || '—'} · Data ${dataS || '—'}`;
  el.hidden = false;
  el.classList.add('rk-info');
}
if (window.RK && window.RK.lastModified) {
  window.RK.lastModified(['ferries.html', 'js/ferries.js', 'css/ferries.css']).then((d) => {
    state.appUpdated = d || (document.lastModified ? new Date(document.lastModified) : null);
    renderInfoBar();
  });
} else {
  state.appUpdated = document.lastModified ? new Date(document.lastModified) : null;
  renderInfoBar();
}

/* Popups lock the page underneath (wheel / swipe over them must not scroll the board). */
function lockPageScroll(on) {
  document.documentElement.classList.toggle('fh-popup-open', !!on);
}

disruptBtn?.addEventListener('click', () => {
  renderDisruptDialog();
  disruptDlg?.showModal();
  lockPageScroll(true);
});
disruptDlg?.addEventListener('close', () => lockPageScroll(false));
// Tap / click outside the dialog box closes it.
disruptDlg?.addEventListener('click', (ev) => {
  if (ev.target === disruptDlg) disruptDlg.close();
});
// Phones: swipe the sheet down to close it (when its list is scrolled to the top).
if (disruptDlg) {
  let y0 = null;
  disruptDlg.addEventListener('touchstart', (ev) => {
    const body = document.getElementById('fh-disrupt-dlg-body');
    y0 = !body || body.scrollTop <= 0 || !body.contains(ev.target) ? ev.touches[0].clientY : null;
  }, { passive: true });
  disruptDlg.addEventListener('touchmove', (ev) => {
    if (y0 == null) return;
    const dy = ev.touches[0].clientY - y0;
    disruptDlg.style.transform = dy > 0 ? `translateY(${dy}px)` : '';
  }, { passive: true });
  disruptDlg.addEventListener('touchend', (ev) => {
    if (y0 == null) return;
    const dy = (ev.changedTouches[0]?.clientY ?? y0) - y0;
    disruptDlg.style.transform = '';
    y0 = null;
    if (dy > 80) disruptDlg.close();
  });
}

/* ---------- Filter popups (Hub / Other ports / Vessels / Company), like the Events site ---------- */
let listPop = null;
function closeListPop() {
  if (!listPop || listPop.hidden) return;
  listPop.hidden = true;
  listPop._backdrop?.remove();
  listPop._btn?.setAttribute('aria-expanded', 'false');
  lockPageScroll(false);
  listPop._btn?.focus({ preventScroll: true });
}
function openListPop(btn) {
  const sel = document.getElementById(btn.dataset.list);
  if (!sel) return;
  if (!listPop) {
    listPop = document.createElement('div');
    listPop.className = 'fh-lpop';
    listPop.setAttribute('role', 'dialog');
    listPop.setAttribute('aria-modal', 'true');
    listPop.hidden = true;
    listPop.innerHTML = `<div class="fh-lpop-h"><strong></strong><button type="button" class="fh-lpop-x" aria-label="Close">×</button></div>
      <input type="search" class="fh-lpop-q" placeholder="Search…" autocomplete="off" />
      <div class="fh-lpop-list" role="group"></div>
      <div class="fh-lpop-acts"><button type="button" class="ghost-dark" data-act="clear">Clear</button><button type="button" class="ghost-dark fh-lpop-done" data-act="done">Done</button></div>`;
    document.body.appendChild(listPop);
    listPop.querySelector('.fh-lpop-x').addEventListener('click', closeListPop);
    listPop.querySelector('[data-act=done]').addEventListener('click', closeListPop);
    listPop.querySelector('[data-act=clear]').addEventListener('click', () => {
      document.getElementById(`${listPop._sel.id}-x`)?.click();
      fillListPop();
    });
    listPop.querySelector('.fh-lpop-q').addEventListener('input', fillListPop);
    listPop.addEventListener('change', (ev) => {
      const cb = ev.target.closest('input[type=checkbox]');
      if (!cb) return;
      const opt = [...listPop._sel.options].find((o) => o.value === cb.value);
      if (opt) opt.selected = cb.checked;
      updateListSelectionUi(listPop._sel);
      listPop._sel.dispatchEvent(new Event('change'));
    });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && !listPop.hidden) closeListPop();
    });
  }
  listPop._sel = sel;
  listPop._btn = btn;
  listPop.querySelector('.fh-lpop-h strong').textContent = btn.dataset.title || '';
  listPop.querySelector('.fh-lpop-q').value = '';
  fillListPop();
  const bd = document.createElement('div');
  bd.className = 'fh-lpop-backdrop';
  bd.addEventListener('click', closeListPop);
  document.body.appendChild(bd);
  listPop._backdrop = bd;
  listPop.hidden = false;
  btn.setAttribute('aria-expanded', 'true');
  lockPageScroll(true);
  listPop.querySelector('.fh-lpop-q').focus({ preventScroll: true });
}
function fillListPop() {
  const sel = listPop._sel;
  const q = listPop.querySelector('.fh-lpop-q').value.trim().toLowerCase();
  const opts = [...sel.options].filter((o) => !q || o.text.toLowerCase().includes(q));
  opts.sort((a, b) => (b.selected - a.selected) || a.text.localeCompare(b.text, undefined, { sensitivity: 'base' }));
  listPop.querySelector('.fh-lpop-list').innerHTML = opts.length
    ? opts
        .map((o) => `<label><input type="checkbox" value="${escapeAttr(o.value)}"${o.selected ? ' checked' : ''} /> ${escapeHtml(o.text)}</label>`)
        .join('')
    : '<p class="muted">No matches.</p>';
}
document.querySelectorAll('.fh-list-open').forEach((btn) => btn.addEventListener('click', () => openListPop(btn)));

disruptRefreshBtn?.addEventListener('click', () => {
  const day = disruptState.day || dateEl.value || todayISO();
  loadDisruptions(day, { refresh: true });
});

function rangeParams() {
  const originList = selectedValues(originsEl);
  const origins = originList.join(',') || 'Rhodes';
  const dests = selectedValues(destsEl).join(',');
  const { from, to } = effectiveBoardRange();
  const direction = 'both';
  state.direction = direction;
  const q = new URLSearchParams({ origins, from, direction });
  if (to) q.set('to', to);
  if (dests) q.set('dests', dests);
  return { q, from, to, origins, originList: originList.length ? originList : ['Rhodes'], dests, direction };
}

function originDayUnits() {
  const { originList, direction } = rangeParams();
  const { from, to } = fetchRangeParams();
  const n = daysBetween(from, to) + 1;
  // One unit per origin-day; direction "both" stays both (leave+return in one server call).
  const dir = direction === 'in' ? 'in' : direction === 'out' ? 'out' : 'both';
  const units = [];
  for (const origin of originList) {
    for (let i = 0; i < n; i++) {
      units.push({ origin, day: addDaysISO(from, i), direction: dir });
    }
  }
  return units;
}

async function loadSailings({ signal, quiet = false } = {}) {
  const seq = ++loadSeq;
  clampEndToStart();
  syncEndVisibility();
  const { q, from, to, originList, direction } = rangeParams();
  if (window.RK && (quiet || !state.sailings.length)) window.RK.skeleton(mainEl, 6);
  if (!quiet) {
    // Persist From/To (and other prefs) whenever the user loads a range.
    try {
      await savePrefs();
    } catch {
      /* ignore */
    }
    setStatus('Loading cache…');
  }
  try {
    let data;
    if (isStaticHost()) {
      data = await loadStaticSailings({
        origins: originList,
        from,
        to: to || from,
        direction,
      });
    } else {
      try {
        data = await fetchJson(apiUrl(`api/ferryhopper/sailings?${q}`), { signal });
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        data = await loadStaticSailings({
          origins: originList,
          from,
          to: to || from,
          direction,
        });
      }
    }
    // A newer load started while this one was in flight: drop this result.
    if (seq !== loadSeq) return;
    state.sailings = annotateItineraryVia((data.sailings || []).map((r) => ({ ...r })));
    state.dataUpdated = data.updated || data.retrieved_at || '';
    renderInfoBar();
    state.missing = data.missing || [];
    syncVesselOptions();
    const miss = state.missing.length
      ? isStaticHost()
        ? ` · ${state.missing.length} day files not in published cache`
        : ` · missing ${state.missing.length} day-direction cache files (Fetch fills them)`
      : '';
    const nIn = state.sailings.filter((r) => r.direction === 'in').length;
    const nOut = state.sailings.filter((r) => (r.direction || 'out') !== 'in').length;
    const dirHint =
      !isStaticHost() &&
      state.direction !== 'out' &&
      nIn === 0 &&
      state.missing.some((m) => String(m).endsWith('|in'))
        ? ' · no returns yet — Fetch with Leaving+returning'
        : '';
    const mode = data.static || isStaticHost() ? ' · cached (static)' : '';
    if (data.static) applyStaticUi(true);
    setStatus(`${state.sailings.length} legs (${nOut} leave / ${nIn} return)${miss}${dirHint}${mode}`);
    if (seq !== loadSeq) return;
    render();
    if (!quiet) {
      loadDisruptions(from);
      await savePrefs();
      if (!isStaticHost()) {
        await refreshLocalList();
        syncLocalDatalists();
      }
    }
  } catch (e) {
    if (e.name === 'AbortError') return;
    setStatus(String(e.message || e), true);
  }
}

async function fetchOneUnit(unit, dests, signal) {
  const skip = document.getElementById('fh-skip')?.checked;
  const q = new URLSearchParams({
    origins: unit.origin,
    from: unit.day,
    to: unit.day,
    refresh: '1',
    direction: unit.direction,
  });
  if (skip) q.set('skip_cached', '1');
  if (dests) q.set('dests', dests);
  const res = await fetch(apiUrl(`api/ferryhopper/sailings?${q}`), { cache: 'no-store', signal });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

async function runSequentialFetch() {
  if (state.fetching) {
    fetchAbort?.abort();
    setFetchUi(false);
    setStatus('Fetch stopped — Skip cached + Fetch resumes');
    return;
  }
  const skip = document.getElementById('fh-skip')?.checked;
  if (
    !confirm(
      skip
        ? 'Fetch missing hub days from Ferryhopper MCP? (Skip cached is on.)'
        : 'Fetch from Ferryhopper MCP and overwrite this date range?',
    )
  ) {
    return;
  }

  const units = originDayUnits();
  const dests = selectedValues(destsEl).join(',');
  fetchAbort = new AbortController();
  const { signal } = fetchAbort;
  setFetchUi(true);
  setFetchProgress(0, units.length);

  let done = 0;
  const t0 = Date.now();
  const pool = 8;

  async function runUnit(unit) {
    const arrow = unit.direction === 'in' ? '←' : unit.direction === 'out' ? '→' : '↔';
    setStatus(`Fetching ${unit.origin} ${arrow} · ${unit.day} · ${done + 1}/${units.length}…`);
    await fetchOneUnit(unit, dests, signal);
    done += 1;
    setFetchProgress(done, units.length);
    const sec = Math.round((Date.now() - t0) / 1000);
    setStatus(
      `Fetched ${unit.origin} ${arrow} · ${unit.day} · ${done}/${units.length}` +
        (done < units.length ? ` · ${sec}s — continuing…` : ` · ${sec}s`),
    );
  }

  try {
    for (let i = 0; i < units.length; i += pool) {
      if (signal.aborted) break;
      const batch = units.slice(i, i + pool);
      await Promise.all(batch.map((u) => runUnit(u)));
      await loadSailings({ signal, quiet: true });
    }
    if (!signal.aborted) {
      await loadSailings();
      const sec = Math.round((Date.now() - t0) / 1000);
      const nVoy = state.groupVoyages
        ? groupVoyages(filteredSailings()).length
        : filteredSailings().length;
      setStatus(
        `Fetch complete · ${done}/${units.length} days · ${sec}s · ${state.sailings.length} legs · ${nVoy} ${state.groupVoyages ? 'voyages' : 'legs shown'}`,
      );
    }
  } catch (e) {
    if (e.name === 'AbortError') {
      setStatus(`Fetch stopped · ${done}/${units.length} days done · Skip cached + Fetch resumes`);
    } else {
      setStatus(String(e.message || e), true);
      try {
        await loadSailings();
      } catch {
        /* ignore */
      }
    }
  } finally {
    setFetchUi(false);
  }
}

async function clearCacheSlice() {
  const { originList, direction } = rangeParams();
  const { from, to } = fetchRangeParams();
  if (
    !confirm(
      `Clear Ferryhopper day cache for ${originList.join(', ')} (+Kamiros if Rhodes)\n${from} → ${to}\nShow=${direction}?`,
    )
  ) {
    return;
  }
  try {
    const res = await fetch(apiUrl('api/ferryhopper/cache'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        origins: originList,
        from,
        to,
        direction,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);
    setStatus(`Cleared ${data.deleted || 0} files · Load or Fetch`);
    await loadSailings();
  } catch (e) {
    setStatus(String(e.message || e), true);
  }
}

async function savePrefs() {
  const body = {
    origins: selectedValues(originsEl),
    dests: selectedValues(destsEl),
    vessels: selectedValues(vesselsEl),
    direction: 'both',
    group_voyages: state.groupVoyages,
    vessels_layout: state.vesselsLayout || 'stack',
    month_pane: state.monthPane === 'prices' ? 'prices' : 'calendar',
    month_other_days: !!state.monthOtherDays,
    palette: state.palette && typeof state.palette === 'object' ? state.palette : {},
    filters_collapsed: !!state.filtersCollapsed,
    smart_display: state.smartDisplay !== false,
    board_fit: viewChrome(chromeViewKey()).fit === 'shrink' ? 'shrink' : 'scroll',
    table_fit: state.tableFit === 'fit' ? 'fit' : 'natural',
    board_font: viewChrome(chromeViewKey()).font || 14,
    view_chrome: state.viewChrome,
    chrome_density: state.chromeDensity === 'comfortable' ? 'comfortable' : 'compact',
    sync_week_scroll: !!state.syncWeekScroll,
    agenda_group: state.agendaGroup === 'direction' ? 'direction' : 'day',
    week_split: state.weekSplit === 'rows' ? 'rows' : 'dual',
    show_trip_picker: state.showTripPicker !== false,
    trip_tools: state.tripTools !== false,
    confirm_close: state.confirmClose !== false,
    sidebar: state.sidebar || 'left',
    export_formats: state.exportFormats || savedExportFormats(),
    board_from: focusDate(),
    board_to: endDateRaw(),
    fetch_from: fetchFromEl?.value || '',
    fetch_to: fetchToEl?.value || '',
    view: normalizeView(state.view),
  };
  localStorage.setItem('fh_prefs', JSON.stringify(body));
  if (isStaticHost()) return;
  try {
    await fetch(apiUrl('api/ferryhopper/prefs'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    /* ignore */
  }
}

/** Hide Fetch/Clear/local when not talking to the manager API. */
function applyStaticUi(asStatic = false) {
  if (!asStatic) return;
  document.body.classList.add('fh-static');
  for (const id of [
    'fh-fetch',
    'fh-skip',
    'fh-clear-cache',
    'fh-clear-all-cache',
    'fh-local-open',
    'loc-new',
    'loc-add',
  ]) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.disabled = true;
    el.hidden = true;
  }
  document.getElementById('fh-skip')?.closest('label')?.setAttribute('hidden', '');
  document.querySelector('.fh-fetch-range')?.setAttribute('hidden', '');
  document.querySelector('.fh-cache-acts')?.setAttribute('hidden', '');
  document.getElementById('loc-list')?.closest('details')?.setAttribute('hidden', '');
  document.getElementById('loc-list')?.parentElement?.setAttribute('hidden', '');
}

async function clearAllSailingCache() {
  if (
    !confirm(
      'Delete ALL Ferryhopper sailing day caches (every hub / date)?\nDisruptions / connections caches are left alone.',
    )
  ) {
    return;
  }
  try {
    const res = await fetch(apiUrl('api/ferryhopper/cache'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ all: true }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);
    setStatus(`Cleared ${data.deleted || 0} sailing cache files · Load or Fetch`);
    await loadSailings();
  } catch (e) {
    setStatus(String(e.message || e), true);
  }
}

function locFormBody() {
  const weekdays = [...document.querySelectorAll('input[name="loc-wd"]:checked')].map((el) => el.value);
  const oneDate = document.getElementById('loc-date').value || '';
  const dur = document.getElementById('loc-duration')?.value || '';
  return {
    id: document.getElementById('loc-id')?.value || '',
    vessel: document.getElementById('loc-vessel').value,
    operator: document.getElementById('loc-operator').value,
    origin: document.getElementById('loc-origin').value,
    dest: document.getElementById('loc-dest').value,
    depart: document.getElementById('loc-depart').value,
    arrive: document.getElementById('loc-arrive').value,
    duration_min: dur ? Number(dur) : null,
    via: document.getElementById('loc-via').value,
    price: document.getElementById('loc-price').value,
    contact: document.getElementById('loc-contact')?.value || '',
    book_url: document.getElementById('loc-book')?.value || '',
    notes: document.getElementById('loc-notes')?.value || '',
    date: oneDate || null,
    weekdays: weekdays.length ? weekdays : null,
    direction: document.getElementById('loc-direction').value,
    active: document.getElementById('loc-active')?.checked !== false,
  };
}

function clearLocForm() {
  const idEl = document.getElementById('loc-id');
  if (idEl) idEl.value = '';
  for (const id of [
    'loc-vessel',
    'loc-operator',
    'loc-dest',
    'loc-via',
    'loc-price',
    'loc-arrive',
    'loc-duration',
    'loc-contact',
    'loc-book',
    'loc-notes',
  ]) {
    const el = document.getElementById(id);
    if (el) el.value = '';
  }
  const origin = document.getElementById('loc-origin');
  if (origin) origin.value = selectedValues(originsEl)[0] || 'Rhodes';
  const date = document.getElementById('loc-date');
  if (date) date.value = dateEl.value || '';
  const dep = document.getElementById('loc-depart');
  if (dep) dep.value = '09:00';
  const dir = document.getElementById('loc-direction');
  if (dir) dir.value = 'out';
  const act = document.getElementById('loc-active');
  if (act) act.checked = true;
  document.querySelectorAll('input[name="loc-wd"]').forEach((el) => {
    el.checked = false;
  });
  const title = document.querySelector('#fh-local-dlg h2');
  if (title) title.textContent = 'Local / tour sailing';
}

function fillLocForm(r) {
  clearLocForm();
  const idEl = document.getElementById('loc-id');
  if (idEl) idEl.value = r.id || '';
  const set = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.value = val == null ? '' : String(val);
  };
  set('loc-vessel', r.vessel);
  set('loc-operator', r.operator);
  set('loc-origin', r.origin);
  set('loc-dest', r.dest);
  set('loc-via', Array.isArray(r.via) ? r.via.join(', ') : r.via);
  set('loc-price', r.price);
  set('loc-date', r.date || '');
  set('loc-depart', r.depart);
  set('loc-arrive', r.arrive === '—' ? '' : r.arrive);
  set('loc-duration', r.duration_min ?? '');
  set('loc-contact', r.contact || '');
  set('loc-book', r.book_url || '');
  set('loc-notes', r.notes || '');
  const dir = document.getElementById('loc-direction');
  if (dir) dir.value = r.direction || 'out';
  const act = document.getElementById('loc-active');
  if (act) act.checked = r.active !== false;
  const wds = new Set((r.weekdays || []).map((w) => String(w).toLowerCase().slice(0, 3)));
  document.querySelectorAll('input[name="loc-wd"]').forEach((el) => {
    el.checked = wds.has(String(el.value).toLowerCase().slice(0, 3));
  });
  const title = document.querySelector('#fh-local-dlg h2');
  if (title) title.textContent = r.id ? `Edit local · ${r.id}` : 'Local / tour sailing';
}

async function refreshLocalList() {
  try {
    const res = await fetch(apiUrl('api/ferryhopper/local'), { cache: 'no-store' });
    const data = await res.json();
    const rows = data.sailings || [];
    locListEl.innerHTML = rows.length
      ? rows
          .map(
            (r) =>
              `<li><button type="button" class="ghost-dark loc-edit" data-id="${escapeAttr(r.id)}">Edit</button> ` +
              `<strong>${escapeHtml(r.vessel)}</strong> ${escapeHtml(r.origin)}→${escapeHtml(r.dest)} ` +
              `${escapeHtml(r.depart)} ` +
              (r.date ? escapeHtml(r.date) : `wd:${escapeHtml((r.weekdays || []).join(','))}`) +
              (r.active === false ? ' <em>[off]</em>' : '') +
              ` <button type="button" class="ghost-dark loc-del" data-id="${escapeAttr(r.id)}">Delete</button></li>`,
          )
          .join('')
      : '<li>No local entries yet.</li>';
    locListEl.querySelectorAll('.loc-del').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await fetch(apiUrl(`api/ferryhopper/local?id=${encodeURIComponent(btn.dataset.id)}`), { method: 'DELETE' });
        await refreshLocalList();
        await loadSailings();
      });
    });
    locListEl.querySelectorAll('.loc-edit').forEach((btn) => {
      btn.addEventListener('click', () => {
        const row = rows.find((x) => x.id === btn.dataset.id);
        if (!row) return;
        fillLocForm(row);
        syncLocalDatalists();
        const dlg = document.getElementById('fh-local-dlg');
        bindDialogBackdrop(dlg);
        dlg?.showModal();
      });
    });
  } catch {
    locListEl.innerHTML = ''; // no manager API (static server / GitHub Pages): nothing to list
  }
}

async function addLocalSailing() {
  const body = locFormBody();
  const updating = !!body.id;
  if (updating) body.action = 'update';
  try {
    const res = await fetch(apiUrl('api/ferryhopper/local'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);
    setStatus(`${updating ? 'Updated' : 'Saved'} local sailing ${data.entry?.id || ''}`);
    clearLocForm();
    document.getElementById('fh-local-dlg')?.close();
    await refreshLocalList();
    await loadSailings();
  } catch (e) {
    setStatus(String(e.message || e), true);
  }
}

function phoneHref(contact) {
  const m = String(contact || '').match(/\+?\d[\d\s().-]{6,}\d/);
  return m ? `tel:${m[0].replace(/[^\d+]/g, '')}` : '';
}

/** Card links (right end of the + / stops row): Call and the operator's Website. */
function actionsHtml(r, { site = '', contact = '' } = {}) {
  const a = [];
  const tel = phoneHref(contact);
  if (tel) a.push(`<a class="fh-act" href="${escapeAttr(tel)}" title="${escapeAttr(contact)}">Call</a>`);
  if (site) a.push(`<a class="fh-act" href="${escapeAttr(site)}" target="_blank" rel="noopener">Website</a>`);
  return a.length ? `<span class="fh-card-links">${a.join('')}</span>` : '';
}

function voyageLinks(v) {
  const end = voyageEndDest(v);
  const pick = voyageAsPick(v);
  const one = pick.book_url ? ensureClientBookUrl({ book_url: pick.book_url, date: v.date || '' }) : {};
  return actionsHtml(pick, {
    book: one.book_url || '',
    tripId: end.trip_id || (v.dests || []).find((d) => d.trip_id)?.trip_id || '',
    schedules: v.operator_schedules,
    site: v.operator_url,
    contact: v.operator_contact,
  });
}

function opLinks(r) {
  const one = ensureClientBookUrl({ ...r });
  return actionsHtml(r, {
    book: one.book_url || '',
    tripId: r.trip_id || '',
    schedules: r.operator_schedules,
    site: r.operator_url,
    contact: r.operator_contact,
  });
}

/* ---------- Calendar (.ics) + share ---------- */
function icsEscape(s) {
  return String(s || '')
    .replace(/\\/g, '\\\\')
    .replace(/[,;]/g, (c) => `\\${c}`)
    .replace(/\n/g, '\\n');
}

function icsForSailing(r) {
  const day = String(r.date || '');
  const dep = String(r.depart || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{2}:\d{2}$/.test(dep)) return '';
  let arr = String(r.arrive || '');
  if (!/^\d{2}:\d{2}$/.test(arr)) arr = dep;
  const endDay = arr < dep ? addDaysISO(day, 1) : day;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const d8 = (iso) => iso.replace(/-/g, '');
  const t6 = (hm) => `${hm.replace(':', '')}00`;
  const one = ensureClientBookUrl({ ...r });
  const desc = [r.operator, r.price && r.price !== '—' ? r.price : '', one.book_url].filter(Boolean).join('\n');
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Rhodes Ferries//EN',
    'BEGIN:VEVENT',
    `UID:${d8(day)}-${t6(dep)}-${String(r.vessel || 'ferry').replace(/\W+/g, '')}@rhodes-ferries`,
    `DTSTAMP:${stamp}`,
    `DTSTART;TZID=Europe/Athens:${d8(day)}T${t6(dep)}`,
    `DTEND;TZID=Europe/Athens:${d8(endDay)}T${t6(arr)}`,
    `SUMMARY:${icsEscape(`Ferry ${r.origin || ''} → ${r.dest || ''} · ${r.vessel || ''}`)}`,
    `LOCATION:${icsEscape(r.origin || '')}`,
    `DESCRIPTION:${icsEscape(desc)}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

function downloadIcs(r) {
  const text = icsForSailing(r);
  if (!text) {
    setStatus('No departure time for a calendar entry', true);
    return;
  }
  const blob = new Blob([text], { type: 'text/calendar;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `ferry-${r.date}-${String(r.depart || '').replace(':', '')}.ics`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 500);
}

function shareSailing(r) {
  const u = new URL(location.href);
  u.search = '';
  u.hash = '';
  u.searchParams.set('date', r.date || todayISO());
  u.searchParams.set('view', 'agenda');
  if (r.vessel) u.searchParams.set('q', r.vessel);
  const title = `${r.depart || ''} ${r.vessel || ''} · ${r.origin || ''} → ${r.dest || ''} · ${r.date || ''}`.trim();
  if (window.RK) window.RK.share({ title, url: u.href });
  else navigator.clipboard?.writeText(u.href);
}

/* ---------- Disruptions on the affected rows ---------- */
function disruptionFor(r) {
  if (!r || !disruptState.items?.length || (r.date && r.date !== disruptState.day)) return '';
  const vessel = String(r.vessel || '').toUpperCase().trim();
  if (vessel.length < 4) return '';
  for (const it of disruptState.items) {
    const text = `${it.title || ''} ${it.body || ''}`.toUpperCase();
    if (text.includes(vessel)) return it.title || 'Disruption';
  }
  return '';
}

function alertBadge(title) {
  return ` <span class="fh-alert" title="${escapeAttr(title)}">⚠ Disruption</span>`;
}

function ymdCompact(day) {
  return String(day || '')
    .replace(/-/g, '')
    .slice(0, 8);
}

function codesFromRow(r) {
  if (!r) return ['', ''];
  if (r.dep_code && r.arr_code) return [r.dep_code, r.arr_code];
  try {
    const u = new URL(r.book_url || '', 'https://www.ferryhopper.com');
    const it = u.searchParams.get('itinerary');
    if (it) {
      const parts = it.split(',').map((p) => p.trim()).filter(Boolean);
      if (parts.length >= 2) return [parts[0], parts[1]];
    }
    return [u.searchParams.get('from') || '', u.searchParams.get('to') || ''];
  } catch {
    return ['', ''];
  }
}

/** Ferryhopper booking/results — one-way or out+return (A,B,A). */
function bookingResultsUrl(legs) {
  const clean = legs.filter((L) => L && L[0] && L[1] && ymdCompact(L[2]).length === 8);
  if (!clean.length) return '';
  if (clean.length === 1) {
    const [a, b, d] = clean[0];
    return `https://www.ferryhopper.com/booking/results?itinerary=${a},${b}&dates=${ymdCompact(d)}`;
  }
  if (clean.length === 2) {
    const [a1, b1, d1] = clean[0];
    const [a2, b2, d2] = clean[1];
    if (a1 === b2 && b1 === a2) {
      return `https://www.ferryhopper.com/booking/results?itinerary=${a1},${b1},${a1}&dates=${ymdCompact(d1)},${ymdCompact(d2)}`;
    }
  }
  const ports = [clean[0][0], clean[0][1]];
  const dates = [ymdCompact(clean[0][2])];
  for (let i = 1; i < clean.length; i++) {
    const [dep, arr, day] = clean[i];
    if (ports[ports.length - 1] === dep) ports.push(arr);
    else ports.push(dep, arr);
    dates.push(ymdCompact(day));
  }
  return `https://www.ferryhopper.com/booking/results?itinerary=${ports.join(',')}&dates=${dates.join(',')}`;
}

function bookingUrlForPicks(out, ret, via = []) {
  const legs = [];
  const rows = [out, ...[...(via || [])].sort(tripLegSort), ret].filter(Boolean);
  for (const r of rows) {
    const [dep, arr] = codesFromRow(r);
    if (dep && arr && r.date) legs.push([dep, arr, r.date]);
  }
  return bookingResultsUrl(legs);
}

function ensureClientBookUrl(r) {
  if (!r || typeof r !== 'object') return r;
  const [dep, arr] = codesFromRow(r);
  if (dep && arr && r.date) {
    r.dep_code = dep;
    r.arr_code = arr;
    r.book_url = bookingResultsUrl([[dep, arr, r.date]]);
  }
  return r;
}

function registerPick(r) {
  const key = `p${++pickSeq}`;
  pickByKey.set(key, r);
  return key;
}

function rowMatchesPick(p, r) {
  return (
    !!p &&
    p.depart === r.depart &&
    p.vessel === r.vessel &&
    p.origin === r.origin &&
    p.dest === r.dest &&
    p.date === r.date
  );
}

function pickMeta(r, extraClass = '') {
  const key = registerPick(r);
  const picked = rowIsPicked(r);
  const cls = [
    extraClass,
    'fh-pickable',
    picked ? 'is-picked' : '',
    r.source === 'Local' ? 'fh-local-row' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return { key, attrs: `class="${cls}" data-pick="${escapeAttr(key)}"` };
}

const ICON_ADD = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>';
const ICON_STOPS = '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><circle cx="6" cy="5" r="2.4" fill="currentColor"/><circle cx="6" cy="19" r="2.4" fill="currentColor"/><circle cx="6" cy="12" r="1.6" fill="currentColor"/><path d="M6 7.5v9M11 5h9M11 12h6M11 19h9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

/** Past calendar days cannot be added to the trip bar. */
function isPastBoardDate(iso) {
  const d = String(iso || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && d < todayISO();
}

function pickBtnHtml(key) {
  const r = pickByKey.get(key);
  if (r && isPastBoardDate(r.date)) return '';
  return `<button type="button" class="fh-icon-btn fh-pick-btn" data-pick-btn="${escapeAttr(key)}" aria-label="Add to trip" title="Add to trip">${ICON_ADD}</button>`;
}

function pickAttr(r, extraClass = '') {
  return pickMeta(r, extraClass).attrs;
}

function updateFiltersBadge() {
  const badge = document.getElementById('fh-filters-badge');
  if (!badge) return;
  badge.hidden = true;
  badge.textContent = '';
}

function renderTripSide() {
  const dock = document.getElementById('fh-trip-dock');
  const bar = document.getElementById('fh-trip-bar');
  const toggle = document.getElementById('fh-trip-toggle');
  const dockOn = state.tripTools !== false;
  const open = dockOn && !!state.showTripPicker;
  if (dock) dock.hidden = !dockOn;
  if (bar) bar.hidden = !open;
  document.body.classList.toggle('fh-trip-bar-on', open);
  if (toggle) {
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    toggle.textContent = open ? 'Trip ▾' : 'Trip ▸';
    const n = tripPickCount();
    if (n) toggle.title = `Picked trip · ${n} leg${n === 1 ? '' : 's'}`;
    else toggle.title = 'Show or hide picked trip';
  }
  applyPickArm();
  updateFiltersBadge();
  for (const slot of ['out', 'in']) {
    const el = document.getElementById(slot === 'out' ? 'fh-pick-out' : 'fh-pick-in');
    if (!el) continue;
    const r = state.tripPicks[slot];
    const title = slot === 'out' ? 'Outbound' : 'Return';
    el.innerHTML = `<div class="fh-trip-bar-slot-head"><h3>${title}</h3>
      ${
        r
          ? `<button type="button" class="ghost-dark fh-pick-clear" data-clear="${slot}">Clear</button>`
          : ''
      }</div>${tripBarSummary(r)}`;
  }
  const viaEl = document.getElementById('fh-trip-via');
  if (viaEl) {
    const via = [...tripVia()].sort(tripLegSort);
    viaEl.hidden = !via.length;
    viaEl.innerHTML = via
      .map(
        (r, i) => `<div class="fh-trip-via-leg"><div class="fh-trip-bar-slot-head"><h3>Leg ${i + 1}</h3>
          <button type="button" class="ghost-dark fh-pick-clear" data-clear-via="${i}">Clear</button></div>${tripBarSummary(r)}</div>`,
      )
      .join('');
  }
  const retSlot = document.getElementById('fh-pick-in');
  const endPick = tripEndPick();
  if (retSlot && endPick && !state.tripPicks.in) retSlot.insertAdjacentHTML('beforeend', returnSuggestionsHtml(endPick));
  const both = document.getElementById('fh-book-selected');
  if (both) {
    const url = bookingUrlForPicks(state.tripPicks.out, state.tripPicks.in, tripVia());
    if (url) {
      both.href = url;
      both.textContent = 'Book';
      both.removeAttribute('aria-disabled');
      both.classList.remove('is-disabled');
    } else {
      both.removeAttribute('href');
      both.textContent = 'Book';
      both.setAttribute('aria-disabled', 'true');
      both.classList.add('is-disabled');
    }
  }
  elBindTripBar();
}

/** Return legs that close an outbound (from out.dest back toward out.origin / hub). */
function returnCandidatesForOut(out) {
  const hubs = hubNames();
  const outOrigin = portKey(out.origin);
  const outDest = portKey(out.dest);
  const day = out.date || '';
  const after = out.arrive || out.depart || '';
  if (!outDest || !day) return [];
  return state.sailings
    .filter((r) => {
      if (!r.date || r.date < day) return false;
      if (portKey(r.origin) !== outDest) return false;
      const backOk = portKey(r.dest) === outOrigin || isReturning(r, hubs);
      if (!backOk) return false;
      if (r.date === day && (r.depart || '') <= after) return false;
      return true;
    })
    .sort((a, b) => `${a.date} ${a.depart || ''}`.localeCompare(`${b.date} ${b.depart || ''}`));
}

function fmtReturnWhen(iso) {
  if (!iso) return '';
  const d = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

/**
 * Same-day / next-day return chips when available.
 * Else: Next return jump (no auto-pick) or Fetch-through if outside cache.
 */
function returnSuggestionsHtml(out) {
  const day = out.date || '';
  const tomorrow = day ? addDaysISO(day, 1) : '';
  const all = returnCandidatesForOut(out);
  const near = all.filter((r) => r.date === day || r.date === tomorrow).slice(0, 4);
  const later = all.find((r) => tomorrow && r.date > tomorrow) || (!near.length ? all[0] : null);
  const loadedTo = effectiveBoardRange().to || day;
  const fetchThrough = tomorrow ? addDaysISO(day, 7) : '';

  let html = `<div class="fh-ret-sugg"><p class="muted">Returns from ${escapeHtml(out.dest || '—')}:</p>`;
  if (near.length) {
    html += near
      .map((r) => {
        const key = registerPick(r);
        const when = r.date === day ? 'Same day' : 'Next day';
        return `<button type="button" class="fh-stop-chip" data-pick-btn="${escapeAttr(key)}">${escapeHtml(
          `${when} ${r.depart || ''} · ${r.vessel || ''}`,
        )}</button>`;
      })
      .join('');
  } else if (later) {
    html += `<p class="muted">No return today/tomorrow · next ${escapeHtml(fmtReturnWhen(later.date))} · ${escapeHtml(
      later.depart || '—',
    )} · ${escapeHtml(later.vessel || '')}</p>`;
    html += `<button type="button" class="fh-act fh-act-primary" data-jump-return="${escapeAttr(
      later.date,
    )}" title="Open that day in Agenda and arm Return (does not auto-pick)">Next return</button>`;
  } else {
    html += '<p class="muted">None in loaded cache.</p>';
    if (fetchThrough && loadedTo < fetchThrough) {
      html += `<button type="button" class="fh-act" data-load-next="${escapeAttr(
        fetchThrough,
      )}" title="Extend When range and load sailings">Fetch through ${escapeHtml(fmtReturnWhen(fetchThrough))}</button>`;
    } else if (tomorrow && loadedTo < tomorrow) {
      html += `<button type="button" class="fh-act" data-load-next="${escapeAttr(tomorrow)}">Load next day</button>`;
    }
  }
  return `${html}</div>`;
}

function jumpToReturnDay(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || '')) return;
  state.pickArm = 'in';
  state.showTripPicker = true;
  savePrefs();
  if (normalizeView(state.view) !== 'agenda') setView('agenda');
  dateEl.value = iso;
  dateEndEl.value = '';
  setStatus(`Return day ${fmtReturnWhen(iso)} — Pick a return sailing`);
  loadSailings();
}

function elBindTripBar() {
  document.querySelectorAll('#fh-trip-bar [data-pick-btn]').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      applyTripPickFromKey(btn.dataset.pickBtn);
    });
  });
  document.querySelectorAll('#fh-trip-bar [data-jump-return]').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      jumpToReturnDay(btn.dataset.jumpReturn);
    });
  });
  document.querySelectorAll('#fh-trip-bar [data-load-next]').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const to = btn.dataset.loadNext;
      if (!to) return;
      if (normalizeView(state.view) !== 'agenda') setView('agenda');
      const outDay = tripEndPick()?.date || state.tripPicks.out?.date || focusDate();
      dateEl.value = outDay;
      dateEndEl.value = to;
      state.pickArm = 'in';
      applyPickArm();
      setStatus(`Loading through ${fmtReturnWhen(to)}…`);
      loadSailings();
    });
  });
  document.querySelectorAll('.fh-pick-clear').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (btn.dataset.clearVia != null && btn.dataset.clearVia !== '') {
        const i = Number(btn.dataset.clearVia);
        const via = [...tripVia()].sort(tripLegSort);
        via.splice(i, 1);
        state.tripPicks.via = via;
        setStatus('Cleared connecting leg');
        render();
        return;
      }
      const slot = btn.dataset.clear;
      state.tripPicks[slot] = null;
      setStatus(`Cleared ${slot === 'in' ? 'return' : 'outbound'}`);
      render();
    });
  });
  document.querySelectorAll('.fh-trip-bar-slot').forEach((el) => {
    if (el.dataset.armBound === '1') return;
    el.dataset.armBound = '1';
    el.addEventListener('click', (ev) => {
      if (ev.target.closest('.fh-pick-clear, a, button')) return;
      const slot = el.dataset.slot === 'in' ? 'in' : 'out';
      state.pickArm = state.pickArm === slot ? null : slot;
      applyPickArm();
      setStatus(state.pickArm ? `Next Pick → ${state.pickArm === 'in' ? 'return' : 'outbound'}` : 'Next Pick → auto by direction');
    });
  });
  const both = document.getElementById('fh-book-selected');
  if (both && !both.dataset.bound) {
    both.dataset.bound = '1';
    both.target = '_blank';
    both.rel = 'noopener';
    both.addEventListener('click', (ev) => {
      if (!both.href || both.classList.contains('is-disabled')) {
        ev.preventDefault();
        return;
      }
      const hint = bookMatchHint(state.tripPicks.out, state.tripPicks.in, tripVia());
      if (hint) setStatus(`On Ferryhopper select:\n${hint}`);
    });
  }
}

function setTripPick(r) {
  if (!r || isPastBoardDate(r.date)) {
    setStatus('Trip pick is only for today or future dates');
    return;
  }
  const slot = resolvePickSlot(r);
  const picked = ensureClientBookUrl({
    ...r,
    direction: slot === 'in' ? 'in' : slot === 'out' ? 'out' : r.direction || 'out',
  });
  if (slot === 'via') {
    const via = tripVia();
    if (!via.some((p) => rowMatchesPick(p, picked)) && !rowMatchesPick(state.tripPicks.out, picked) && !rowMatchesPick(state.tripPicks.in, picked)) {
      via.push(picked);
    }
  } else {
    state.tripPicks[slot] = picked;
  }
  state.pickArm = null;
  state.showTripPicker = true;
  savePrefs();
  const label = slot === 'in' ? 'return' : slot === 'out' ? 'outbound' : 'leg';
  setStatus(`Picked ${label}: ${r.depart || ''} ${r.vessel || ''} ${r.origin || ''}→${r.dest || ''}`);
  render();
}

/**
 * The stop that represents the whole voyage: outbound stops are sorted shortest trip first,
 * so the final port is the last one; returns are sorted by boarding time, so the journey
 * starts at the first one.
 */
function voyageEndDest(v) {
  const ds = (v && v.dests) || [];
  if (!ds.length) return {};
  return (v.direction || 'out') === 'in' ? ds[0] : ds[ds.length - 1];
}

/** Pick for one specific stop of a grouped voyage. */
function voyageStopPick(v, d) {
  const isIn = (v.direction || 'out') === 'in';
  return {
    direction: v.direction,
    date: v.date || '',
    depart: isIn ? d.depart || v.depart || '' : v.depart,
    arrive: isIn ? v.arrive || '' : d.arrive || '',
    vessel: v.vessel,
    operator: v.operator,
    origin: isIn ? d.name : v.origin,
    dest: isIn ? v.dest : d.name,
    via: '',
    price: d.price || '—',
    duration: d.duration_min != null && d.duration_min !== '' ? fmtDuration({ duration_min: d.duration_min }) : '—',
    book_url: d.book_url || '',
    trip_id: d.trip_id || '',
    source: v.source,
    operator_schedules: v.operator_schedules,
    operator_url: v.operator_url,
    operator_contact: v.operator_contact,
  };
}

function voyageAsPick(v) {
  const end = voyageEndDest(v);
  const pick = voyageStopPick(v, end);
  if (!pick.book_url) pick.book_url = (v.dests || []).find((d) => d.book_url)?.book_url || '';
  if (!pick.trip_id) pick.trip_id = (v.dests || []).find((d) => d.trip_id)?.trip_id || '';
  if ((v.direction || 'out') !== 'in' && !pick.arrive) pick.arrive = v.arrive || '';
  return pick;
}

function voyageSlotTime(v) {
  return (v.direction || 'out') === 'in' ? v.arrive || v.depart || v.slotTime || '' : v.depart || v.slotTime || '';
}

function voyagePortsLine(v, maxShow = 12) {
  return itineraryChainVoyage(v, maxShow);
}

/** RODOS - KOS - KALYMNOS … (grouped or flat; no Via). */
function itineraryChainVoyage(v, maxShow = 99) {
  const isIn = (v.direction || 'out') === 'in';
  const stops = (v.dests || []).map((d) => d.name).filter(Boolean);
  let parts;
  if (isIn) {
    parts = [...stops, v.dest].filter(Boolean);
  } else {
    parts = [v.origin, ...stops].filter(Boolean);
  }
  const out = [];
  for (const p of parts) {
    if (!out.length || out[out.length - 1].toLowerCase() !== String(p).toLowerCase()) out.push(p);
  }
  if (!out.length) return '—';
  if (out.length <= maxShow) return out.join(' - ');
  return `${out.slice(0, maxShow).join(' - ')} +${out.length - maxShow}`;
}

function itineraryChainRow(r) {
  const parts = [];
  const push = (s) => {
    String(s || '')
      .replace(/→/g, ',')
      .replace(/ - /g, ',')
      .split(',')
      .map((x) => x.trim())
      .filter((x) => x && x !== '—')
      .forEach((p) => {
        if (!parts.length || parts[parts.length - 1].toLowerCase() !== p.toLowerCase()) parts.push(p);
      });
  };
  push(r.origin);
  push(r.dest);
  return parts.length ? parts.join(' - ') : '—';
}

function fmtDuration(r) {
  if (r.duration && r.duration !== '—') return r.duration;
  const m = Number(r.duration_min);
  if (!Number.isFinite(m)) return '';
  const h = Math.floor(m / 60);
  const mi = Math.round(m % 60);
  return h ? `${h}h ${String(mi).padStart(2, '0')}m` : `${mi} min`;
}

function tripWhen(r) {
  const isIn = (r.direction || 'out') === 'in';
  const dep = r.depart || '';
  const arr = r.arrive || '';
  if (dep && arr && dep !== arr && arr !== '—') return `${dep}–${arr}`;
  return isIn ? arr || dep || '' : dep || '';
}

/** Whole journey: outbound runs to the last stop, a return starts at the first boarding port. */
function voyageEnds(v) {
  const isIn = (v.direction || 'out') === 'in';
  const end = voyageEndDest(v);
  return {
    depart: (isIn ? end.depart : '') || v.depart || '',
    arrive: (isIn ? v.arrive : end.arrive) || v.arrive || '',
  };
}

/** One pick per stop of a grouped voyage (out: get off there; return: board there). */
function voyageStopKeys(v) {
  const isIn = (v.direction || 'out') === 'in';
  return (v.dests || []).map((d) => {
    const t = isIn ? d.depart : d.arrive;
    return { name: isIn ? `board at ${d.name}` : `get off at ${d.name}`, time: t || '', price: d.price || '', key: registerPick(voyageStopPick(v, d)) };
  });
}

function stopSelectHtml(stopKeys, title = 'Pick a stop') {
  if (!stopKeys || stopKeys.length < 2) return '';
  const sample = pickByKey.get(stopKeys[0]?.key);
  if (sample && isPastBoardDate(sample.date)) return '';
  const data = JSON.stringify(stopKeys.map((s) => [s.name, s.time || '', s.key, s.price && s.price !== '—' ? s.price : '']));
  return `<button type="button" class="fh-icon-btn fh-stops-btn" data-stops="${escapeAttr(data)}" data-stops-title="${escapeAttr(title)}" aria-haspopup="menu" aria-label="${escapeAttr(`${title} (${stopKeys.length})`)}" title="${escapeAttr(`${title} (${stopKeys.length})`)}">${ICON_STOPS}<span class="fh-stops-n">${stopKeys.length}</span></button>`;
}

/* One shared popover for every stops button (kept out of the board so cells stay narrow). */
let stopPop = null;
function closeStopPop() {
  if (!stopPop || stopPop.hidden) return;
  stopPop.hidden = true;
  stopPop._btn?.setAttribute('aria-expanded', 'false');
  stopPop._btn?.focus({ preventScroll: true });
}
function openStopPop(btn) {
  if (!stopPop) {
    stopPop = document.createElement('div');
    stopPop.className = 'fh-stop-pop';
    stopPop.setAttribute('role', 'menu');
    stopPop.hidden = true;
    document.body.appendChild(stopPop);
    stopPop.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-pop-key]');
      if (!b) return;
      closeStopPop();
      applyTripPickFromKey(b.dataset.popKey);
    });
    document.addEventListener('click', (ev) => {
      if (!stopPop.hidden && !stopPop.contains(ev.target) && !ev.target.closest('.fh-stops-btn')) closeStopPop();
    });
    document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeStopPop(); });
    window.addEventListener('resize', closeStopPop);
    document.addEventListener('scroll', (ev) => { if (!stopPop.contains(ev.target)) closeStopPop(); }, true);
  }
  if (!stopPop.hidden && stopPop._btn === btn) { closeStopPop(); return; }
  let items = [];
  try { items = JSON.parse(btn.dataset.stops || '[]'); } catch { items = []; }
  stopPop.innerHTML = `<div class="fh-stop-pop-h">${escapeHtml(btn.dataset.stopsTitle || 'Pick a stop')}</div>${items
    .map(([name, time, key, price]) => `<button type="button" role="menuitem" data-pop-key="${escapeAttr(key)}"><span class="fh-stop-pop-n">${escapeHtml(name)}</span>${time ? `<span class="fh-stop-pop-t">${escapeHtml(time)}</span>` : ''}<span class="fh-stop-pop-p">${escapeHtml(price || '')}</span></button>`)
    .join('')}`;
  stopPop._btn = btn;
  btn.setAttribute('aria-expanded', 'true');
  stopPop.hidden = false;
  // Document coordinates (absolute) so it also sits right when the page is inverted for dark mode.
  const r = btn.getBoundingClientRect();
  const pw = stopPop.offsetWidth, ph = stopPop.offsetHeight;
  const vw = document.documentElement.clientWidth, vh = window.innerHeight, pad = 8;
  let left = Math.min(Math.max(pad, r.left), vw - pw - pad);
  let top = r.bottom + 4;
  if (top + ph > vh - pad && r.top - ph - 4 > pad) top = r.top - ph - 4;
  top = Math.max(pad, Math.min(top, vh - ph - pad));
  stopPop.style.left = `${left + window.scrollX}px`;
  stopPop.style.top = `${top + window.scrollY}px`;
  stopPop.querySelector('button')?.focus({ preventScroll: true });
}

function voyageWhen(v) {
  const isIn = (v.direction || 'out') === 'in';
  const { depart: dep, arrive: arr } = voyageEnds(v);
  if (dep && arr && dep !== arr && arr !== '—') return `${dep}–${arr}`;
  return isIn ? arr || dep || voyageSlotTime(v) : dep || voyageSlotTime(v);
}

function voyageDuration(v) {
  const end = voyageEndDest(v);
  return fmtDuration(end.duration_min != null && end.duration_min !== '' ? end : v);
}

function segHtml(text, bold) {
  const t = escapeHtml(text);
  return bold ? `<strong>${t}</strong>` : t;
}

function orderedLegKeys(pack = legPack()) {
  return orderedLegKeysFrom(Array.isArray(pack.order) ? pack.order : LEG_FIELD_KEYS);
}

function formatLegBlockHtml(vals, { wrapClass = '', localPill = false, outerAttrs = '', pickKey = '', stopKeys = null, links = '' } = {}) {
  const pack = legPack();
  const keys = orderedLegKeys(pack).filter((k) => pack.visible[k] && vals[k]);
  const open = outerAttrs || `class="${wrapClass}"`;
  const pick =
    pickKey || links
      ? `<div class="fh-pick-row">${pickKey ? pickBtnHtml(pickKey) + stopSelectHtml(stopKeys) : ''}${links}</div>`
      : '';
  if (!keys.length && !vals.alert && !localPill) return `<div ${open}>—${pick}</div>`;

  const rows = [];
  let cur = [];
  const flush = () => {
    if (!cur.length) return;
    rows.push(cur);
    cur = [];
  };
  let started = false;
  for (const key of keys) {
    if (pack.br[key] && cur.length) flush();
    if (!started) {
      cur.push(dirBadge(vals.mark || ''));
      started = true;
    }
    const piece =
      key === 'duration'
        ? `(${segHtml(vals.duration, pack.bold.duration)})`
        : segHtml(vals[key], pack.bold[key]);
    cur.push(piece);
  }
  if (!started && (vals.mark || vals.alert || localPill)) {
    cur.push(dirBadge(vals.mark || ''));
  }
  if (localPill) cur.push('<span class="pill">Local</span>');
  if (vals.alert) cur.push(alertBadge(vals.alert));
  flush();

  let html = `<div ${open}>`;
  for (const row of rows) {
    const [first, ...rest] = row;
    const isBadge = typeof first === 'string' && first.includes('fh-dir');
    if (isBadge) {
      html += `<div class="fh-leg-row"><span class="fh-leg-dir">${first}</span>`;
      if (rest.length) html += `<span class="fh-leg-inline">${rest.join(' ')}</span>`;
      html += '</div>';
    } else {
      html += `<div class="fh-leg-row"><span class="fh-leg-inline">${row.join(' · ')}</span></div>`;
    }
  }
  html += pick;
  html += '</div>';
  return html;
}

function legValsFromRow(r) {
  const route = itineraryChainRow(r);
  const via =
    r.via &&
    r.via !== '—' &&
    !route.toLowerCase().includes(String(r.via).split(',')[0].trim().toLowerCase())
      ? `via ${r.via}`
      : '';
  return {
    alert: disruptionFor(r),
    mark: dirMark(r.direction),
    time: tripWhen(r),
    duration: fmtDuration(r),
    vessel: r.vessel || '',
    operator: r.operator || '',
    route: via ? `${route} · ${via}` : route,
    price: r.price && r.price !== '—' ? r.price : '',
  };
}

function legValsFromVoyage(v) {
  let route = itineraryChainVoyage(v, 99);
  if (!state.groupVoyages && v.via && v.via !== '—') {
    if (
      !String(v.via)
        .split(',')
        .every((p) => route.toLowerCase().includes(String(p).trim().toLowerCase()))
    ) {
      route = `${route} · via ${v.via}`;
    }
  }
  const pr = priceRange(v.dests);
  return {
    alert: disruptionFor(v),
    mark: dirMark(v.direction),
    time: voyageWhen(v),
    duration: voyageDuration(v),
    vessel: v.vessel || '',
    operator: v.operator || '',
    route,
    price: pr && pr !== '—' ? pr : '',
  };
}

function voyageCardHtml(v) {
  const pick = voyageAsPick(v);
  const { attrs, key } = pickMeta(pick, 'fh-card');
  const block = formatLegBlockHtml(legValsFromVoyage(v), {
    wrapClass: 'fh-card-body',
    localPill: v.source === 'Local',
    pickKey: key,
    stopKeys: voyageStopKeys(v),
    links: voyageLinks(v),
  });
  return `<article ${attrs}>${block}</article>`;
}

function applyTripPickFromKey(key) {
  const r = pickByKey.get(key);
  if (r) setTripPick(r);
}

function bindPickClicks() {
  mainEl.querySelectorAll('.fh-stops-btn').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      openStopPop(btn);
    });
  });
  mainEl.querySelectorAll('[data-pick-btn]').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      applyTripPickFromKey(btn.dataset.pickBtn);
    });
  });
}

/** Human hint — Ferryhopper results URLs cannot pre-select a vessel/time card. */
function bookMatchHint(out, ret, via = []) {
  const lines = [];
  const rows = [
    ['Outbound', out],
    ...[...(via || [])].sort(tripLegSort).map((r, i) => [`Leg ${i + 1}`, r]),
    ['Return', ret],
  ];
  for (const [label, r] of rows) {
    if (!r) continue;
    lines.push(
      `${label}: ${r.depart || '—'} ${r.vessel || '—'} · ${r.origin || ''}→${r.dest || ''} (${r.date || ''})`,
    );
  }
  return lines.join('\n');
}

function renderDay(rows) {
  if (!rows.length) return '<p class="muted">No sailings for this filter / cache.</p>';
  const hubs = hubNames();
  const dir = 'both';
  const sections = [];
  if (dir === 'both' || dir === 'out') {
    const leaving = rows.filter((r) => isLeaving(r, hubs));
    sections.push({ title: `Leaving ${hubs.join(', ')}`, rows: leaving });
  }
  if (dir === 'both' || dir === 'in') {
    const returning = rows.filter((r) => isReturning(r, hubs));
    sections.push({ title: `Returning to ${hubs.join(', ')}`, rows: returning });
  }
  if (dir === 'both' && sections.every((s) => !s.rows.length)) {
    sections.length = 0;
    sections.push({ title: 'All', rows });
  }

  let html = '';
  for (const sec of sections) {
    if (!sec.rows.length && dir === 'both') {
      html += `<h3 class="fh-day-head">${escapeHtml(sec.title)}</h3><p class="muted">None in cache — Fetch if needed.</p>`;
      continue;
    }
    if (sections.length > 1) {
      html += `<h3 class="fh-day-head">${escapeHtml(sec.title)} · ${sec.rows.length}</h3>`;
    }
    html += officeBucketHtml(sec.rows, { showEmpty: true });
  }
  return `<div class="fh-day-office">${html}</div>`;
}

function nowHHMM() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Departures that already left (arrivals that already arrived) on today's date. */
function isPastToday(item) {
  if ((item.date || '') !== todayISO()) return false;
  const t = (item.direction || 'out') === 'in' ? item.arrive || item.depart : item.depart;
  return !!t && /^\d{2}:\d{2}$/.test(t) && t < nowHHMM();
}

function renderAgendaBucketBody(bucketRows, { showEmpty } = {}) {
  const past = bucketRows.filter(isPastToday);
  if (!past.length) return officeBucketHtml(bucketRows, { showEmpty });
  const upcoming = bucketRows.filter((r) => !isPastToday(r));
  const n = state.groupVoyages ? groupVoyages(past).length : past.length;
  return `<details class="fh-earlier"><summary>Earlier today (${n})</summary>${officeBucketHtml(past)}</details>${
    upcoming.length ? officeBucketHtml(upcoming) : '<p class="muted">Nothing more today.</p>'
  }`;
}

function agendaDaysFromRows(rows) {
  const byDay = new Map();
  for (const r of rows) {
    const d = r.date || '';
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(r);
  }
  return [...byDay.entries()].sort();
}

function renderAgenda(rows) {
  if (!rows.length) return '<p class="muted">No sailings.</p>';
  const hubs = hubNames();
  const byDirection = state.agendaGroup === 'direction';
  let html = '<div class="fh-agenda">';

  if (!byDirection) {
    for (const [day, dayRows] of agendaDaysFromRows(rows)) {
      const leaving = dayRows.filter((r) => isLeaving(r, hubs));
      const returning = dayRows.filter((r) => isReturning(r, hubs));
      const sample = dayRows[0];
      html += `<section class="fh-agenda-day"><h3 class="fh-day-head">${escapeHtml(sample?.date_display || day)} · ${escapeHtml(sample?.weekday || '')}</h3>`;
      if (leaving.length) {
        html += `<h4 class="fh-day-sub fh-day-sub-out">Out · ${leaving.length}</h4>`;
        html += renderAgendaBucketBody(leaving);
      }
      if (returning.length) {
        html += `<h4 class="fh-day-sub fh-day-sub-in">In · ${returning.length}</h4>`;
        html += renderAgendaBucketBody(returning);
      }
      if (!leaving.length && !returning.length) {
        html += renderAgendaBucketBody(dayRows, { showEmpty: true });
      }
      html += '</section>';
    }
    html += '</div>';
    return html;
  }

  const buckets = [
    { title: `Out · Leaving ${hubs.join(', ')}`, rows: rows.filter((r) => isLeaving(r, hubs)), sub: 'fh-day-sub-out' },
    { title: `In · Returning to ${hubs.join(', ')}`, rows: rows.filter((r) => isReturning(r, hubs)), sub: 'fh-day-sub-in' },
  ];
  const use = buckets.every((b) => !b.rows.length) ? [{ title: 'All', rows, sub: '' }] : buckets;

  for (const bucket of use) {
    html += `<section class="fh-agenda-day"><h3 class="fh-day-head">${escapeHtml(bucket.title)}</h3>`;
    if (!bucket.rows.length) {
      html += `<p class="muted">None in cache — Fetch if needed.</p></section>`;
      continue;
    }
    for (const [day, dayRows] of agendaDaysFromRows(bucket.rows)) {
      const sample = dayRows[0];
      html += `<h4 class="fh-day-sub ${bucket.sub}">${escapeHtml(sample?.date_display || day)} · ${escapeHtml(sample?.weekday || '')} · ${dayRows.length}</h4>`;
      html += renderAgendaBucketBody(dayRows);
    }
    html += '</section>';
  }
  html += '</div>';
  return html;
}

function orderWeekDayRows(dayRows, hubs = null, showDir = 'both') {
  // Week cells are already Out-only / Return-only → plain time sort.
  // Month cells mix directions → Out, then other, then Return.
  if (!hubs || showDir !== 'both') return sortLegsByTime(dayRows);
  const leaving = dayRows.filter((r) => isLeaving(r, hubs));
  const returning = dayRows.filter((r) => isReturning(r, hubs));
  const other = dayRows.filter((r) => !isLeaving(r, hubs) && !isReturning(r, hubs));
  return [...sortLegsByTime(leaving), ...sortLegsByTime(other), ...sortLegsByTime(returning)];
}

function weekItemsHtml(ordered) {
  const voyages = state.groupVoyages ? groupVoyages(ordered) : null;
  const items = voyages
    ? voyages.map((v) => {
        const meta = pickMeta(voyageAsPick(v), 'fh-week-item');
        return formatLegBlockHtml(legValsFromVoyage(v), {
          outerAttrs: meta.attrs,
          pickKey: meta.key,
          stopKeys: voyageStopKeys(v),
        });
      })
    : ordered.map((r) => {
        const meta = pickMeta(r, 'fh-week-item');
        return formatLegBlockHtml(legValsFromRow(r), {
          outerAttrs: meta.attrs,
          pickKey: meta.key,
        });
      });
  const n = voyages ? voyages.length : ordered.length;
  return {
    n,
    html: items.join('') || '<div class="muted" style="font-size:0.7rem">—</div>',
  };
}

function boardSpanTitleHtml(text) {
  return `<div class="fh-board-span-title">${escapeHtml(text)}</div>`;
}

function weekTableTitle() {
  const from = weekStartISO(focusDate());
  const to = addDaysISO(from, 6);
  const a = new Date(`${from}T12:00:00`);
  const b = new Date(`${to}T12:00:00`);
  if (a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear()) {
    const mon = a.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
    return `Week of ${a.getDate()}–${b.getDate()} ${mon}`;
  }
  return `Week of ${fmtShortDay(from)} – ${fmtShortDay(to)} ${b.getFullYear()}`;
}

function monthTableTitle() {
  return new Date(`${focusDate().slice(0, 7)}-01T12:00:00`).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
  });
}

function monthDaynumHtml(dayNum, n) {
  const count = n ? `<span class="fh-month-count" title="${n} sailings">${n}</span>` : '';
  return `<div class="fh-month-daynum"><span class="fh-month-d">${dayNum}</span>${count}</div>`;
}

function renderWeek(rows) {
  // Always Mon–Sun of the selected week so columns match the loaded cache.
  const from = effectiveBoardRange('week').from;
  const start = new Date(from + 'T12:00:00');
  const hubs = hubNames();
  const showDir = 'both';
  const split = state.weekSplit === 'rows' ? 'rows' : 'dual';
  const byDate = new Map();
  for (const r of rows) {
    if (!r.date) continue;
    if (!byDate.has(r.date)) byDate.set(r.date, []);
    byDate.get(r.date).push(r);
  }
  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    const iso = localISO(d);
    const dayRows = (byDate.get(iso) || []).filter((r) => matchesShowDirection(r, showDir, hubs));
    const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()];
    const leaving = showDir === 'in' ? [] : dayRows.filter((r) => isLeaving(r, hubs));
    const returning = showDir === 'out' ? [] : dayRows.filter((r) => isReturning(r, hubs));
    const other =
      showDir === 'both'
        ? dayRows.filter((r) => !isLeaving(r, hubs) && !isReturning(r, hubs))
        : [];
    const out = weekItemsHtml(orderWeekDayRows([...leaving, ...other]));
    const inn = weekItemsHtml(orderWeekDayRows(returning));
    days.push({
      title: `${iso.slice(8)} ${dow}`,
      out,
      inn,
    });
  }
  if (split === 'rows') {
    let html = '<div class="fh-week-rows"><div class="fh-week-rows-lab"></div>';
    for (const day of days) html += `<div class="fh-week-rows-h">${escapeHtml(day.title)}</div>`;
    html += '<div class="fh-week-rows-lab">Out</div>';
    for (const day of days) {
      html += `<div class="fh-week-rows-cell"><div class="fh-week-col-body">${day.out.html}</div></div>`;
    }
    html += '<div class="fh-week-rows-lab">Return</div>';
    for (const day of days) {
      html += `<div class="fh-week-rows-cell"><div class="fh-week-col-body">${day.inn.html}</div></div>`;
    }
    html += '</div>';
    return boardSpanTitleHtml(weekTableTitle()) + html;
  }
  let html =
    '<div class="fh-week-vdual"><div class="fh-week-vdual-lab"></div>' +
    '<div class="fh-week-vdual-h">Out</div><div class="fh-week-vdual-h">Return</div>';
  for (const day of days) {
    html += `<div class="fh-week-vdual-lab">${escapeHtml(day.title)}</div>`;
    html += `<div class="fh-week-vdual-cell"><div class="fh-week-col-body">${day.out.html}</div></div>`;
    html += `<div class="fh-week-vdual-cell"><div class="fh-week-col-body">${day.inn.html}</div></div>`;
  }
  html += '</div>';
  return boardSpanTitleHtml(weekTableTitle()) + html;
}

function monthPaneBar() {
  const pane = state.monthPane === 'prices' ? 'prices' : 'calendar';
  return (
    `<div class="fh-month-pane-bar no-print" role="group" aria-label="Month display">` +
    `<div class="seg seg-compact">` +
    `<button type="button" class="seg-btn${pane === 'calendar' ? ' active' : ''}" data-month-pane="calendar">Calendar</button>` +
    `<button type="button" class="seg-btn${pane === 'prices' ? ' active' : ''}" data-month-pane="prices">Prices</button>` +
    `</div></div>`
  );
}

function monthPreviewHtml(list, MONTH_PREVIEW) {
  const shown = list.slice(0, MONTH_PREVIEW);
  const more = list.length - shown.length;
  let preview = shown
    .map((item) =>
      formatLegBlockHtml(state.groupVoyages ? legValsFromVoyage(item) : legValsFromRow(item), {
        wrapClass: 'fh-month-leg',
        pickKey: registerPick(state.groupVoyages ? voyageAsPick(item) : item),
        stopKeys: state.groupVoyages ? voyageStopKeys(item) : null,
      }),
    )
    .join('');
  if (more > 0) preview += `<div class="count">+${more}</div>`;
  return preview;
}

function monthDayCellHtml(iso, list, { other = false, emptyDash = true } = {}) {
  const MONTH_PREVIEW = 3;
  const dayNum = Number(iso.slice(8));
  const today = iso === todayISO() ? ' is-today' : '';
  const otherCls = other ? ' is-other' : '';
  let preview = '';
  if (list.length) preview = monthPreviewHtml(list, MONTH_PREVIEW);
  else if (!other && emptyDash) preview = '<div class="count">—</div>';
  return `<div class="fh-month-cell${otherCls}${today}" data-day="${iso}">${monthDaynumHtml(dayNum, list.length)}${preview}</div>`;
}

function renderMonth(rows) {
  const pane = state.monthPane === 'prices' ? 'prices' : 'calendar';
  const title = boardSpanTitleHtml(monthTableTitle());
  if (pane === 'prices') {
    return title + monthPaneBar() + monthPriceSummary(rows);
  }
  const firstIso = `${focusDate().slice(0, 7)}-01`;
  const lastIso = monthEndISO(firstIso);
  const first = new Date(`${firstIso}T12:00:00`);
  const last = new Date(`${lastIso}T12:00:00`);
  const y = first.getFullYear();
  const m = first.getMonth();
  const startPad = (first.getDay() + 6) % 7;
  const hubs = hubNames();
  const showDir = 'both';
  const byDay = new Map();
  for (const r of rows) {
    if (!r.date) continue;
    if (!matchesShowDirection(r, showDir, hubs)) continue;
    if (!byDay.has(r.date)) byDay.set(r.date, []);
    byDay.get(r.date).push(r);
  }
  for (const [day, list] of byDay.entries()) {
    const ordered = orderWeekDayRows(list, hubs, showDir);
    byDay.set(day, state.groupVoyages ? groupVoyages(ordered) : ordered);
  }
  const heads = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
    .map((h) => `<div class="fh-month-cell muted fh-month-head">${h}</div>`)
    .join('');
  let cells = '';
  const otherOn = state.monthOtherDays !== false;
  if (otherOn) {
    for (let i = startPad; i > 0; i--) {
      const iso = addDaysISO(firstIso, -i);
      cells += monthDayCellHtml(iso, byDay.get(iso) || [], { other: true, emptyDash: false });
    }
  } else {
    for (let i = 0; i < startPad; i++) cells += '<div class="fh-month-cell muted"></div>';
  }
  for (let day = 1; day <= last.getDate(); day++) {
    const iso = `${y}-${String(m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    cells += monthDayCellHtml(iso, byDay.get(iso) || []);
  }
  if (otherOn) {
    const filled = startPad + last.getDate();
    const trail = (7 - (filled % 7)) % 7;
    for (let i = 1; i <= trail; i++) {
      const iso = addDaysISO(lastIso, i);
      cells += monthDayCellHtml(iso, byDay.get(iso) || [], { other: true, emptyDash: false });
    }
  }
  return `${title}${monthPaneBar()}<div class="fh-month fh-month-detail">${heads}${cells}</div>`;
}

function priceNumbers(p) {
  return (String(p || '').match(/\d+(?:[.,]\d+)?/g) || []).map((x) => Number(x.replace(',', '.'))).filter((x) => x > 0);
}

/** Hub-facing corridor label: hub ↔ other when one end is a hub. */
function corridorLabel(origin, dest, hubs) {
  const o = origin || '—';
  const d = dest || '—';
  const set = hubKeySet(hubs);
  if (set.has(portKey(o))) return `${o} ↔ ${d}`;
  if (set.has(portKey(d))) return `${d} ↔ ${o}`;
  const ao = portKey(o);
  const bd = portKey(d);
  return ao <= bd ? `${o} ↔ ${d}` : `${d} ↔ ${o}`;
}

/**
 * Lowest–highest fare per undirected corridor (go+return paired).
 * Out / Return counts relative to selected hub(s); sorted From then To.
 */
function monthPriceSummary(rows) {
  const hubs = hubNames();
  const monthKey = `${focusDate().slice(0, 7)}`;
  const by = new Map();
  for (const r of rows) {
    if (r.date && !String(r.date).startsWith(monthKey)) continue;
    const o = r.origin || '—';
    const d = r.dest || '—';
    const ao = portKey(o);
    const bd = portKey(d);
    if (!ao || !bd || ao === bd) continue;
    const key = ao < bd ? `${ao}|${bd}` : `${bd}|${ao}`;
    const e = by.get(key) || {
      min: Infinity,
      max: -Infinity,
      out: 0,
      ret: 0,
      label: '',
      from: '',
      to: '',
      fromKey: '',
      toKey: '',
    };
    if (!e.label) {
      e.label = corridorLabel(o, d, hubs);
      const parts = e.label.split(/\s*↔\s*/);
      e.from = parts[0] || o;
      e.to = parts[1] || d;
      e.fromKey = portKey(e.from);
      e.toKey = portKey(e.to);
    }
    const nums = priceNumbers(r.price);
    if (nums.length) {
      e.min = Math.min(e.min, ...nums);
      e.max = Math.max(e.max, ...nums);
    }
    if (isLeaving(r, hubs)) e.out += 1;
    else if (isReturning(r, hubs)) e.ret += 1;
    else if (ao <= bd) e.out += 1;
    else e.ret += 1;
    by.set(key, e);
  }
  if (!by.size) {
    return '<p class="muted fh-month-prices-empty">No priced corridors in this month’s cache.</p>';
  }
  const fmt = (x) => `€${Number.isInteger(x) ? x : x.toFixed(2)}`;
  const fareCell = (e) => {
    if (!Number.isFinite(e.min) || e.max < 0) return '—';
    return e.max > e.min ? `${fmt(e.min)}–${fmt(e.max)}` : fmt(e.min);
  };
  const body = [...by.values()]
    .sort((a, b) => {
      const fromCmp = a.fromKey.localeCompare(b.fromKey, undefined, { sensitivity: 'base' });
      if (fromCmp) return fromCmp;
      return a.toKey.localeCompare(b.toKey, undefined, { sensitivity: 'base' });
    })
    .map(
      (e) =>
        `<tr><td>${escapeHtml(e.label)}</td><td>${fareCell(e)}</td>` +
        `<td class="fh-price-counts">${e.out > 0 ? e.out : '—'}</td>` +
        `<td class="fh-price-counts">${e.ret > 0 ? e.ret : '—'}</td></tr>`,
    )
    .join('');
  const month = new Date(`${focusDate().slice(0, 7)}-01T12:00:00`).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
  });
  return (
    `<div class="fh-month-prices">` +
    `<div class="fh-month-prices-head">` +
    `<h3 class="fh-month-prices-title">Prices this month <span class="fh-prices-month">· ${escapeHtml(month)}</span></h3>` +
    `<button type="button" class="ghost-dark fh-prices-print" title="Print only this price table, on its own page">Print prices</button>` +
    `</div>` +
    `<table class="fh-price-table"><thead><tr><th>Route</th><th>Fare range</th><th>Out</th><th>Return</th></tr></thead>` +
    `<tbody>${body}</tbody></table></div>`
  );
}

function dayTitle(iso) {
  if (!iso) return '';
  const d = new Date(iso + 'T12:00:00');
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });
}

function renderDayGrouped(rows) {
  if (!rows.length) return '<p class="muted">No sailings for this filter / cache.</p>';
  const hubs = hubNames();
  const dir = 'both';
  const sections = [];
  if (dir === 'both' || dir === 'out') {
    sections.push({ title: `Leaving ${hubs.join(', ')}`, rows: rows.filter((r) => isLeaving(r, hubs)) });
  }
  if (dir === 'both' || dir === 'in') {
    sections.push({ title: `Returning to ${hubs.join(', ')}`, rows: rows.filter((r) => isReturning(r, hubs)) });
  }
  if (dir === 'both' && sections.every((s) => !s.rows.length)) {
    sections.length = 0;
    sections.push({ title: 'All', rows });
  }
  let html = '';
  for (const sec of sections) {
    html += `<h3 class="fh-day-head">${escapeHtml(sec.title)}</h3>`;
    html += officeBucketHtml(sec.rows, { showEmpty: true });
  }
  return `<div class="fh-day-office">${html}</div>`;
}

function render() {
  pickByKey.clear();
  pickSeq = 0;
  const rows = filteredSailings();
  let html = '';
  if (state.view === 'agenda') html = renderAgenda(rows);
  else if (state.view === 'week') html = renderWeek(rows);
  else if (state.view === 'vessels') html = renderVessels(rows);
  else html = renderMonth(rows);
  mainEl.innerHTML = html;
  mainEl.querySelectorAll('th[data-sort]').forEach((th) => {
    th.addEventListener('click', () => {
      const col = th.dataset.sort;
      if (state.sortCol === col) state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
      else {
        state.sortCol = col;
        state.sortDir = 'asc';
      }
      render();
    });
  });
  mainEl.querySelectorAll('.fh-det').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openDetails(btn.dataset.id);
    });
  });
  mainEl.querySelectorAll('[data-ics]').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const r = pickByKey.get(btn.dataset.ics);
      if (r) downloadIcs(r);
    });
  });
  mainEl.querySelectorAll('[data-share]').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const r = pickByKey.get(btn.dataset.share);
      if (r) shareSailing(r);
    });
  });
  // Tapping a card (not one of its buttons) opens its details.
  mainEl.querySelectorAll('.fh-card, .fh-leg-card').forEach((card) => {
    card.addEventListener('click', (ev) => {
      if (ev.target.closest('a, button, select, input, summary')) return;
      card.querySelector('.fh-det')?.click();
    });
  });
  mainEl.querySelectorAll('.fh-month-cell[data-day]').forEach((cell) => {
    cell.addEventListener('click', () => {
      dateEl.value = cell.dataset.day;
      dateEndEl.value = '';
      applyViewOnly('agenda'); // loads only if range changed
    });
  });
  bindPickClicks();
  renderTripSide();
  bindWeekScrollSync();
  bindTableTools();
  enableBoardDragScroll();
  syncStickyTop();
}

function tableFromEl(table) {
  const cols = [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim());
  const rows = [...table.querySelectorAll('tbody tr')].map((tr) =>
    [...tr.cells].map((td) => td.textContent.trim()),
  );
  return { cols, rows };
}

function formatTableText({ cols, rows }, fmt) {
  const esc = (v, sep) => {
    const s = String(v ?? '');
    if (sep === '\t') return s.replace(/\t/g, ' ').replace(/\n/g, ' ');
    if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  if (fmt === 'tsv') {
    return [cols.join('\t'), ...rows.map((r) => r.map((c) => esc(c, '\t')).join('\t'))].join('\n') + '\n';
  }
  if (fmt === 'csv') {
    return [cols.map((c) => esc(c, ',')).join(','), ...rows.map((r) => r.map((c) => esc(c, ',')).join(','))].join(
      '\n',
    ) + '\n';
  }
  if (fmt === 'md') {
    const head = `| ${cols.join(' | ')} |`;
    const sep = `| ${cols.map(() => '---').join(' | ')} |`;
    const body = rows.map((r) => `| ${r.map((c) => String(c).replace(/\|/g, '\\|')).join(' | ')} |`);
    return [head, sep, ...body].join('\n') + '\n';
  }
  const th = cols.map((c) => `<th>${escapeHtml(c)}</th>`).join('');
  const body = rows
    .map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`)
    .join('');
  return `<table><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table>`;
}

function sailingsAsTable(rows) {
  const cols = OFFICE_COLS.map(([, lab]) => lab || 'Dir');
  const data = rows.map((r) => {
    const o = officeRowFromLeg(r);
    return OFFICE_COLS.map(([k]) => o[k] ?? '');
  });
  return { cols, rows: data };
}

function vesselsAsTable(rows) {
  const cols = ['Day', 'Vessel', 'Port', 'Arrival', 'Departure'];
  const data = [];
  const byDay = new Map();
  for (const r of rows) {
    const day = r.date || '—';
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(r);
  }
  for (const [day, dayRows] of [...byDay.entries()].sort()) {
    const byVessel = new Map();
    for (const r of dayRows) {
      const vessel = r.vessel || '—';
      if (!byVessel.has(vessel)) byVessel.set(vessel, []);
      byVessel.get(vessel).push(r);
    }
    for (const vessel of [...byVessel.keys()].sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: 'base' }),
    )) {
      for (const p of vesselDayPortRows(byVessel.get(vessel))) {
        data.push([day, vessel, p.port || '', p.arrival || '', p.departure || '']);
      }
    }
  }
  return { cols, rows: data };
}

function viewExportTable() {
  const rows = filteredSailings();
  if (state.view === 'vessels') return vesselsAsTable(rows);
  return sailingsAsTable(rows);
}

function savedExportFormats() {
  try {
    const raw = localStorage.getItem('fh_export_formats');
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length) return arr.filter((x) => ['csv', 'tsv', 'md', 'html'].includes(x));
    }
  } catch {
    /* ignore */
  }
  return state.exportFormats || ['csv'];
}

function persistExportFormats(fmts) {
  const clean = (fmts || []).filter((x) => ['csv', 'tsv', 'md', 'html'].includes(x));
  state.exportFormats = clean.length ? clean : ['csv'];
  try {
    localStorage.setItem('fh_export_formats', JSON.stringify(state.exportFormats));
  } catch {
    /* ignore */
  }
  savePrefs();
}

function openFormatDialog(tableData, { prefer, formats } = {}) {
  const existing = document.getElementById('fh-format-dlg');
  if (existing) existing.remove();
  const saved = formats || savedExportFormats();
  const dlg = document.createElement('dialog');
  dlg.id = 'fh-format-dlg';
  dlg.className = 'fh-format-dlg';
  dlg.innerHTML = `<h3>Copy / Export table</h3>
    <label><input type="checkbox" name="fmt" value="csv"${saved.includes('csv') ? ' checked' : ''} /> CSV</label>
    <label><input type="checkbox" name="fmt" value="tsv"${saved.includes('tsv') ? ' checked' : ''} /> TSV</label>
    <label><input type="checkbox" name="fmt" value="md"${saved.includes('md') ? ' checked' : ''} /> Markdown</label>
    <label><input type="checkbox" name="fmt" value="html"${saved.includes('html') ? ' checked' : ''} /> HTML</label>
    <div class="fh-format-actions">
      <button type="button" data-act="copy">Copy</button>
      <button type="button" data-act="save">Save…</button>
      <button type="button" data-act="close">Cancel</button>
    </div>`;
  document.body.appendChild(dlg);
  const picked = () => [...dlg.querySelectorAll('input[name=fmt]:checked')].map((el) => el.value);
  dlg.querySelector('[data-act=close]').addEventListener('click', () => dlg.close());
  dlg.querySelector('[data-act=copy]').addEventListener('click', async () => {
    const fmts = picked();
    if (!fmts.length) return;
    persistExportFormats(fmts);
    const preferFmt = prefer === 'copy' && fmts.includes('tsv') ? 'tsv' : fmts[0];
    let text =
      fmts.length === 1
        ? formatTableText(tableData, preferFmt)
        : fmts.map((f) => `--- ${f.toUpperCase()} ---\n${formatTableText(tableData, f)}`).join('\n');
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    dlg.close();
  });
  dlg.querySelector('[data-act=save]').addEventListener('click', () => {
    const fmts = picked();
    if (!fmts.length) return;
    persistExportFormats(fmts);
    const ext = { csv: 'csv', tsv: 'tsv', md: 'md', html: 'html' };
    for (const f of fmts) {
      const blob = new Blob([formatTableText(tableData, f)], { type: 'text/plain;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `ferries-table.${ext[f]}`;
      a.click();
      URL.revokeObjectURL(a.href);
    }
    dlg.close();
  });
  dlg.addEventListener('close', () => dlg.remove());
  bindDialogBackdrop(dlg);
  dlg.showModal();
}

function doPrintView() {
  const { from, to, direction } = rangeParams();
  const vesselBits =
    state.view === 'vessels' ? ` · vessels=${state.vesselsLayout || 'stack'}` : '';
  document.title = `Ferries ${from}${to && to !== from ? '→' + to : ''} · ${state.view} · ${direction}${state.groupVoyages ? ' · grouped' : ' · flat'}${vesselBits}`;
  document.body.classList.add('fh-printing');
  document.body.classList.toggle(
    'fh-print-landscape',
    state.view === 'week' ||
      state.view === 'month' ||
      (state.view === 'vessels' && state.vesselsLayout === 'week'),
  );
  document.querySelectorAll('.fh-week-col-body').forEach((el) => {
    el.dataset.prevMax = el.style.maxHeight || '';
    el.style.maxHeight = 'none';
    el.style.overflow = 'visible';
  });
  const done = () => {
    document.body.classList.remove('fh-printing', 'fh-print-landscape');
    document.querySelectorAll('.fh-week-col-body').forEach((el) => {
      el.style.maxHeight = el.dataset.prevMax || '';
      el.style.overflow = '';
      delete el.dataset.prevMax;
    });
  };
  window.addEventListener('afterprint', done, { once: true });
  window.print();
}

function alertsAsTable() {
  const day = disruptState.day || focusDate();
  const items = disruptState.items || [];
  return {
    cols: ['Date', 'Title', 'Body'],
    rows: items.map((it) => [day, it.title || '', it.body || '']),
  };
}

function openExportDialog({ source } = {}) {
  const existing = document.getElementById('fh-export-dlg');
  if (existing) existing.remove();
  const saved = savedExportFormats();
  const startSrc = source === 'alerts' ? 'alerts' : 'sailings';
  const dlg = document.createElement('dialog');
  dlg.id = 'fh-export-dlg';
  dlg.className = 'fh-format-dlg';
  dlg.innerHTML = `<h3>Export</h3>
    <p class="muted">Source</p>
    <label><input type="radio" name="src" value="sailings"${startSrc === 'sailings' ? ' checked' : ''} /> Sailings</label>
    <label><input type="radio" name="src" value="alerts"${startSrc === 'alerts' ? ' checked' : ''} /> Alerts</label>
    <p class="muted">Copy formats (remembered)</p>
    <label><input type="checkbox" name="fmt" value="csv"${saved.includes('csv') ? ' checked' : ''} /> CSV</label>
    <label><input type="checkbox" name="fmt" value="tsv"${saved.includes('tsv') ? ' checked' : ''} /> TSV</label>
    <label><input type="checkbox" name="fmt" value="md"${saved.includes('md') ? ' checked' : ''} /> Markdown</label>
    <label><input type="checkbox" name="fmt" value="html"${saved.includes('html') ? ' checked' : ''} /> HTML</label>
    <div class="fh-format-actions">
      <button type="button" data-act="preview">Preview / Print</button>
      <button type="button" data-act="copy">Copy table…</button>
      <button type="button" data-act="close">Close</button>
    </div>`;
  document.body.appendChild(dlg);
  const picked = () => [...dlg.querySelectorAll('input[name=fmt]:checked')].map((el) => el.value);
  const srcOf = () => dlg.querySelector('input[name=src]:checked')?.value || 'sailings';
  dlg.querySelector('[data-act=close]').addEventListener('click', () => dlg.close());
  dlg.querySelector('[data-act=preview]').addEventListener('click', () => {
    persistExportFormats(picked());
    dlg.close();
    if (srcOf() === 'alerts') {
      openFormatDialog(alertsAsTable(), { formats: picked() });
      return;
    }
    doPrintView();
  });
  dlg.querySelector('[data-act=copy]').addEventListener('click', () => {
    const fmts = picked();
    persistExportFormats(fmts);
    const table = srcOf() === 'alerts' ? alertsAsTable() : viewExportTable();
    dlg.close();
    openFormatDialog(table, { formats: fmts });
  });
  dlg.addEventListener('close', () => dlg.remove());
  bindDialogBackdrop(dlg);
  dlg.showModal();
}

function bindTableTools() {
  mainEl.querySelectorAll('[data-table-act]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const block = btn.closest('.fh-vessel-block');
      const table = block?.querySelector('table');
      if (!table) return;
      openFormatDialog(tableFromEl(table), { prefer: btn.dataset.tableAct });
    });
  });
}

function bindWeekScrollSync() {
  const bodies = [...mainEl.querySelectorAll('.fh-week-col-body')];
  if (bodies.length < 2) return;
  let lock = false;
  bodies.forEach((el) => {
    el.addEventListener('scroll', () => {
      if (!state.syncWeekScroll || lock) return;
      lock = true;
      bodies.forEach((o) => {
        if (o !== el) o.scrollTop = el.scrollTop;
      });
      lock = false;
    });
  });
}

async function openDetails(tripId) {
  const dlg = document.getElementById('fh-detail');
  const body = document.getElementById('fh-detail-body');
  bindDialogBackdrop(dlg);
  body.textContent = 'Loading…';
  dlg.showModal();
  try {
    const res = await fetch(apiUrl(`api/ferryhopper/trip?id=${encodeURIComponent(tripId)}`), { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);
    body.textContent = JSON.stringify(data.details || data, null, 2);
  } catch (e) {
    body.textContent = String(e.message || e);
  }
}

function goPrev() {
  const focus = focusDate();
  const end = endDateRaw();
  const v = normalizeView(state.view);
  if (v === 'week') {
    dateEl.value = addDaysISO(focus, -7);
  } else if (v === 'month') {
    dateEl.value = addMonthsISO(focus, -1);
  } else if (end && end !== focus) {
    const span = daysBetween(focus, end);
    dateEl.value = addDaysISO(focus, -(span + 1));
    dateEndEl.value = addDaysISO(dateEl.value, span);
  } else {
    dateEl.value = addDaysISO(focus, -1);
    dateEndEl.value = '';
  }
  clampEndToStart();
  syncEndVisibility();
  loadSailings();
}

function goNext() {
  const focus = focusDate();
  const end = endDateRaw();
  const v = normalizeView(state.view);
  if (v === 'week') {
    dateEl.value = addDaysISO(focus, 7);
  } else if (v === 'month') {
    dateEl.value = addMonthsISO(focus, 1);
  } else if (end && end !== focus) {
    const span = daysBetween(focus, end);
    dateEl.value = addDaysISO(focus, span + 1);
    dateEndEl.value = addDaysISO(dateEl.value, span);
  } else {
    dateEl.value = addDaysISO(focus, 1);
    dateEndEl.value = '';
  }
  clampEndToStart();
  syncEndVisibility();
  loadSailings();
}

document.querySelectorAll('[data-view]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (state.fetching) return;
    // Re-render only — avoids top chrome flash from full reload
    applyViewOnly(btn.dataset.view);
  });
});

loadBtn?.addEventListener('click', () => {
  if (state.fetching) return;
  loadSailings();
});
fetchBtn?.addEventListener('click', () => runSequentialFetch());
document.getElementById('fh-export')?.addEventListener('click', () => openExportDialog());
document.getElementById('fh-disrupt-export')?.addEventListener('click', () => {
  disruptDlg?.close();
  openExportDialog({ source: 'alerts' });
});

/** Outside click / Esc / swipe-down for chrome ▾ menus (Cache). */
function bindDismissableMenu(menu, { panelSel = '.fh-menu-panel', allowWhen } = {}) {
  if (!menu) return;
  const close = () => menu.removeAttribute('open');
  document.addEventListener('click', (ev) => {
    if (!menu.hasAttribute('open')) return;
    if (allowWhen && !allowWhen()) return;
    if (menu.contains(ev.target)) return;
    close();
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || !menu.hasAttribute('open')) return;
    if (allowWhen && !allowWhen()) return;
    close();
  });
  let y0 = null;
  menu.addEventListener(
    'touchstart',
    (ev) => {
      if (!menu.hasAttribute('open')) return;
      const panel = menu.querySelector(panelSel);
      y0 = !panel || panel.scrollTop <= 0 ? ev.touches[0].clientY : null;
    },
    { passive: true },
  );
  menu.addEventListener(
    'touchmove',
    (ev) => {
      if (y0 == null || !menu.hasAttribute('open')) return;
      if (ev.touches[0].clientY - y0 > 48) {
        close();
        y0 = null;
      }
    },
    { passive: true },
  );
  menu.addEventListener('touchend', () => {
    y0 = null;
  });
}
/* Month Calendar|Prices toggle + "Print prices" (own page; installed app can't print the shell). */
mainEl.addEventListener('click', (ev) => {
  const paneBtn = ev.target.closest('[data-month-pane]');
  if (paneBtn) {
    ev.preventDefault();
    const next = paneBtn.getAttribute('data-month-pane') === 'prices' ? 'prices' : 'calendar';
    if (state.monthPane === next) return;
    state.monthPane = next;
    savePrefs();
    applySmartDisplay();
    applyBoardFit();
    applyBoardFont();
    renderLegFieldsUi();
    render();
    return;
  }
  const btn = ev.target.closest('.fh-prices-print');
  if (!btn) return;
  ev.preventDefault();
  ev.stopPropagation();
  const box = btn.closest('.fh-month-prices');
  const month = box?.querySelector('.fh-prices-month')?.textContent.replace(/^·\s*/, '') || '';
  const table = box?.querySelector('table')?.outerHTML || '';
  const title = `Rhodes ferry prices · ${month}`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title><style>
body{font:13px/1.4 system-ui,sans-serif;margin:1rem;color:#14222a}
h1{font:700 1.2rem Georgia,serif;margin:0 0 .2rem}p{margin:0 0 .8rem;color:#5a6d72}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #c9d6d3;padding:4px 6px;text-align:left}
th{background:#eef3f2}td:nth-child(n+2),th:nth-child(n+2){text-align:right;white-space:nowrap}button{font:inherit;padding:.3rem .8rem;margin:0 0 .8rem}@media print{button{display:none}}
</style></head><body><button onclick="print()">Print</button><h1>${escapeHtml(title)}</h1>
<p>Lowest–highest fare per corridor (go+return paired) · Schedules: Ferryhopper</p>${table}
<script>setTimeout(function(){print()},300)<\/script></body></html>`;
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  const w = window.open(url, '_blank');
  if (!w) location.href = url; // pop-up blocked: open it in this tab
  setTimeout(() => URL.revokeObjectURL(url), 60000);
});
document.getElementById('fh-q')?.addEventListener('input', () => render());
document.getElementById('fh-q-x')?.addEventListener('click', () => {
  const q = document.getElementById('fh-q');
  if (q) q.value = '';
  render();
});
document.getElementById('fh-date-end-x')?.addEventListener('click', () => {
  dateEndEl.value = '';
  syncEndVisibility();
  savePrefs();
  loadSailings();
});
bindListClear(originsEl);
bindListClear(destsEl);
bindListClear(vesselsEl);
if (companiesEl) bindListClear(companiesEl);

function bindTimeFilter(id, key) {
  const el = document.getElementById(id);
  if (!el) return;
  el.addEventListener('change', () => {
    state[key] = el.value || state[key];
    render();
  });
}
bindTimeFilter('fh-out-from', 'outFrom');
bindTimeFilter('fh-out-to', 'outTo');
bindTimeFilter('fh-in-from', 'inFrom');
bindTimeFilter('fh-in-to', 'inTo');
document.getElementById('fh-sync-week-scroll')?.addEventListener('change', (e) => {
  state.syncWeekScroll = !!e.target.checked;
  savePrefs();
});

document.getElementById('about-btn')?.addEventListener('click', () => {
  openAbout({
    desc:
      'Ferry planner for Rhodes — browse Agenda, Week, Month, and Vessels from the Ferryhopper cache; Fetch fills missing days when the manager is running.',
    showQr: true,
  });
});
document.getElementById('fh-clear-cache')?.addEventListener('click', () => {
  clearCacheSlice();
});
document.getElementById('fh-clear-all-cache')?.addEventListener('click', () => {
  clearAllSailingCache();
});
document.getElementById('fh-group')?.addEventListener('change', (e) => {
  state.groupVoyages = !!e.target.checked;
  savePrefs();
  render();
});
document.querySelectorAll('[data-vessels-layout]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.vesselsLayout = btn.dataset.vesselsLayout === 'week' ? 'week' : 'stack';
    syncSegGroup('data-vessels-layout', state.vesselsLayout);
    savePrefs();
    applySmartDisplay();
    render();
  });
});
document.getElementById('fh-confirm-close')?.addEventListener('change', (e) => {
  state.confirmClose = !!e.target.checked;
  savePrefs();
  applyConfirmClose();
});
document.getElementById('fh-trip-tools')?.addEventListener('change', (e) => {
  state.tripTools = !!e.target.checked;
  savePrefs();
  document.body.classList.toggle('fh-trip-off', !state.tripTools);
  renderTripSide();
});
document.getElementById('fh-smart-display')?.addEventListener('change', (e) => {
  state.smartDisplay = !!e.target.checked;
  savePrefs();
  applySmartDisplay();
});
document.querySelectorAll('[data-board-fit]').forEach((btn) => {
  btn.addEventListener('click', () => {
    viewChrome().fit = btn.dataset.boardFit === 'shrink' ? 'shrink' : 'scroll';
    saveViewChromePrefs();
    savePrefs();
    applyBoardFit();
  });
});
document.querySelectorAll('[data-table-fit]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.tableFit = btn.dataset.tableFit === 'fit' ? 'fit' : 'natural';
    savePrefs();
    applyTableFit();
  });
});
document.querySelectorAll('[data-chrome-density]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.chromeDensity = btn.dataset.chromeDensity === 'comfortable' ? 'comfortable' : 'compact';
    savePrefs();
    applyChromeDensity();
  });
});
document.querySelectorAll('[data-agenda-group]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.agendaGroup = btn.dataset.agendaGroup === 'direction' ? 'direction' : 'day';
    syncSegGroup('data-agenda-group', state.agendaGroup);
    savePrefs();
    render();
  });
});
document.querySelectorAll('[data-week-split]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.weekSplit = btn.dataset.weekSplit === 'rows' ? 'rows' : 'dual';
    syncSegGroup('data-week-split', state.weekSplit);
    savePrefs();
    render();
  });
});
document.getElementById('fh-trip-toggle')?.addEventListener('click', () => {
  state.showTripPicker = !state.showTripPicker;
  savePrefs();
  renderTripSide();
});
function applyBoardFont(px) {
  const chrome = viewChrome();
  const n = [12, 14, 16].includes(Number(px)) ? Number(px) : [12, 14, 16].includes(chrome.font) ? chrome.font : 14;
  chrome.font = n;
  document.documentElement.style.setProperty('--fh-board-font', `${n}px`);
  syncSegGroup('data-board-font', String(n));
}
document.querySelectorAll('[data-board-font]').forEach((btn) => {
  btn.addEventListener('click', () => {
    applyBoardFont(btn.dataset.boardFont);
    saveViewChromePrefs();
    savePrefs();
  });
});

function orderedLegKeysFrom(ord) {
  const seen = new Set();
  const out = [];
  for (const k of ord || []) {
    if (LEG_FIELD_KEYS.includes(k) && !seen.has(k)) {
      seen.add(k);
      out.push(k);
    }
  }
  for (const k of LEG_FIELD_KEYS) {
    if (!seen.has(k)) out.push(k);
  }
  return out;
}

function loadViewChromePrefs(prefs = {}) {
  const defaults = { agenda: { fit: 'scroll', font: 14 }, week: { fit: 'scroll', font: 14 }, month: { fit: 'scroll', font: 14 }, vessels: { fit: 'scroll', font: 14 } };
  let stored = null;
  try {
    stored = JSON.parse(localStorage.getItem('fh-view-chrome') || 'null');
  } catch {
    stored = null;
  }
  const src = stored && typeof stored === 'object' ? stored : prefs.view_chrome;
  state.viewChrome = { ...defaults };
  if (src && typeof src === 'object') {
    for (const key of Object.keys(defaults)) {
      const row = src[key];
      if (!row || typeof row !== 'object') continue;
      state.viewChrome[key] = {
        fit: row.fit === 'shrink' ? 'shrink' : 'scroll',
        font: [12, 14, 16].includes(Number(row.font)) ? Number(row.font) : 14,
      };
    }
  } else {
    // Migrate legacy single board_fit / board_font into all views.
    const legacyFit = prefs.board_fit === 'shrink' ? 'shrink' : 'scroll';
    let legacyFont = 14;
    try {
      legacyFont = Number(localStorage.getItem('fh-board-font') || prefs.board_font || 14);
    } catch {
      legacyFont = Number(prefs.board_font || 14) || 14;
    }
    if (![12, 14, 16].includes(legacyFont)) legacyFont = 14;
    for (const key of Object.keys(defaults)) {
      state.viewChrome[key] = { fit: legacyFit, font: legacyFont };
    }
  }
}

function saveViewChromePrefs() {
  try {
    localStorage.setItem('fh-view-chrome', JSON.stringify(state.viewChrome));
  } catch {
    /* ignore */
  }
}

function loadLegFieldPrefs() {
  state.legByView = { week: defaultLegPack(), month: defaultLegPack() };
  try {
    const byView = JSON.parse(localStorage.getItem('fh-leg-by-view') || 'null');
    if (byView && typeof byView === 'object') {
      state.legByView.week = cloneLegPack(byView.week);
      state.legByView.month = cloneLegPack(byView.month);
      return;
    }
    // Migrate legacy single pack → both views.
    const vis = JSON.parse(localStorage.getItem('fh-leg-visible') || 'null');
    const bld = JSON.parse(localStorage.getItem('fh-leg-bold') || 'null');
    const ord = JSON.parse(localStorage.getItem('fh-leg-order') || 'null');
    const legacy = cloneLegPack({ visible: vis, bold: bld, order: ord });
    state.legByView.week = cloneLegPack(legacy);
    state.legByView.month = cloneLegPack(legacy);
  } catch (_) {
    /* keep defaults */
  }
}

function saveLegFieldPrefs() {
  try {
    localStorage.setItem(
      'fh-leg-by-view',
      JSON.stringify({
        week: legPack('week'),
        month: legPack('month'),
      }),
    );
  } catch (_) {
    /* ignore */
  }
}

function renderLegFieldsUi() {
  const root = document.getElementById('fh-fields');
  if (!root) return;
  const pack = legPack();
  const labelOf = Object.fromEntries(LEG_FIELDS);
  root.innerHTML =
    `<div class="fh-fields-head"><span></span><span>Field</span><span>Show</span><span>Bold</span><span title="Break: start a new row before this field">BR</span></div>` +
    orderedLegKeys(pack)
      .map(
        (key) => `<div class="fh-fields-row" draggable="true" data-leg-key="${key}">
        <span class="fh-fields-drag" title="Drag to reorder" aria-hidden="true">⋮⋮</span>
        <span class="fh-fields-name">${escapeHtml(labelOf[key] || key)}</span>
        <input type="checkbox" data-leg-vis="${key}" ${pack.visible[key] ? 'checked' : ''} />
        <input type="checkbox" data-leg-bold="${key}" ${pack.bold[key] ? 'checked' : ''} />
        <input type="checkbox" data-leg-br="${key}" ${pack.br[key] ? 'checked' : ''} title="Start a new row before this field" />
      </div>`,
      )
      .join('');
}

function initLegFieldsUi() {
  const root = document.getElementById('fh-fields');
  if (!root) return;
  loadLegFieldPrefs();
  renderLegFieldsUi();
  let dragKey = '';
  root.addEventListener('change', (e) => {
    const t = e.target;
    if (!(t instanceof HTMLInputElement)) return;
    const pack = legPack();
    const visKey = t.dataset.legVis;
    const boldKey = t.dataset.legBold;
    const brKey = t.dataset.legBr;
    if (visKey) pack.visible[visKey] = t.checked;
    if (boldKey) pack.bold[boldKey] = t.checked;
    if (brKey) pack.br[brKey] = t.checked;
    saveLegFieldPrefs();
    render();
  });
  root.addEventListener('dragstart', (e) => {
    const row = e.target.closest('.fh-fields-row[data-leg-key]');
    if (!row) return;
    dragKey = row.dataset.legKey || '';
    row.classList.add('is-dragging');
    e.dataTransfer?.setData('text/plain', dragKey);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  });
  root.addEventListener('dragend', () => {
    root.querySelectorAll('.fh-fields-row.is-dragging, .fh-fields-row.is-drag-over').forEach((el) => {
      el.classList.remove('is-dragging', 'is-drag-over');
    });
    dragKey = '';
  });
  root.addEventListener('dragover', (e) => {
    const row = e.target.closest('.fh-fields-row[data-leg-key]');
    if (!row || !dragKey) return;
    e.preventDefault();
    root.querySelectorAll('.fh-fields-row.is-drag-over').forEach((el) => el.classList.remove('is-drag-over'));
    if (row.dataset.legKey !== dragKey) row.classList.add('is-drag-over');
  });
  root.addEventListener('drop', (e) => {
    const row = e.target.closest('.fh-fields-row[data-leg-key]');
    if (!row || !dragKey) return;
    e.preventDefault();
    const toKey = row.dataset.legKey;
    if (!toKey || toKey === dragKey) return;
    const pack = legPack();
    const order = orderedLegKeys(pack);
    const from = order.indexOf(dragKey);
    const to = order.indexOf(toKey);
    if (from < 0 || to < 0) return;
    order.splice(from, 1);
    order.splice(to, 0, dragKey);
    pack.order = order;
    saveLegFieldPrefs();
    renderLegFieldsUi();
    render();
  });
}
initLegFieldsUi();

document.querySelectorAll('[data-sidebar]').forEach((btn) => {
  btn.addEventListener('click', () => {
    applySidebar(btn.dataset.sidebar);
    savePrefs();
  });
});
document.getElementById('fh-prev').addEventListener('click', goPrev);
document.getElementById('fh-next').addEventListener('click', goNext);
document.getElementById('fh-today')?.addEventListener('click', () => {
  if (state.fetching) return;
  goToday();
});
document.getElementById('fh-this-week')?.addEventListener('click', () => {
  if (state.fetching) return;
  goThisWeek();
});
document.getElementById('fh-this-month')?.addEventListener('click', () => {
  if (state.fetching) return;
  goThisMonth();
});
document.getElementById('fh-month-other')?.addEventListener('change', (e) => {
  state.monthOtherDays = !!e.target.checked;
  savePrefs();
  loadSailings({ quiet: true });
});
document.getElementById('loc-add')?.addEventListener('click', addLocalSailing);
document.getElementById('loc-new')?.addEventListener('click', () => clearLocForm());
document.getElementById('fh-local-open')?.addEventListener('click', () => {
  clearLocForm();
  syncLocalDatalists();
  const dlg = document.getElementById('fh-local-dlg');
  bindDialogBackdrop(dlg);
  dlg?.showModal();
});

originsEl.addEventListener('change', async () => {
  updateListSelectionUi(originsEl);
  syncDataSideHint();
  await loadConnections();
  await loadSailings();
  await savePrefs();
});
destsEl.addEventListener('change', () => {
  updateListSelectionUi(destsEl);
  savePrefs();
  render();
});
vesselsEl.addEventListener('change', () => {
  updateListSelectionUi(vesselsEl);
  savePrefs();
  render();
});
companiesEl?.addEventListener('change', () => {
  updateListSelectionUi(companiesEl);
  render();
});
const filtersEl = document.getElementById('fh-filters');
const filtersScrim = document.getElementById('fh-filters-scrim');
const filtersToggle = document.getElementById('fh-filters-toggle');
const filtersMq = window.matchMedia('(max-width: 899px)');

// Tabs must not reflow the board (no fh-filters-collapsed width crush).
document.body.classList.remove('fh-filters-collapsed');

function isMobileFilters() {
  return filtersMq.matches;
}

function drawerTabOf(tab) {
  return tab === 'display' || tab === 'data' || tab === 'palette' ? tab : 'filters';
}

function setDrawerTab(tab) {
  const next = drawerTabOf(tab);
  document.querySelectorAll('.fh-side-tab').forEach((btn) => {
    const on = btn.dataset.tab === next;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  const displayPanel = document.getElementById('fh-panel-display');
  const filtersPanel = document.getElementById('fh-panel-filters');
  const palettePanel = document.getElementById('fh-panel-palette');
  const dataPanel = document.getElementById('fh-panel-data');
  if (displayPanel) displayPanel.hidden = next !== 'display';
  if (filtersPanel) filtersPanel.hidden = next !== 'filters';
  if (palettePanel) palettePanel.hidden = next !== 'palette';
  if (dataPanel) dataPanel.hidden = next !== 'data';
  try {
    localStorage.setItem('fh_drawer_tab', next);
  } catch {
    /* ignore */
  }
}

/** Mobile: drawer open. Desktop: sidebar visible (!fh-side-hidden). */
function filtersAreOpen() {
  if (isMobileFilters()) return document.body.classList.contains('fh-filters-open');
  return !document.body.classList.contains('fh-side-hidden');
}

function setFiltersOpen(open, { persist = true } = {}) {
  if (isMobileFilters()) {
    document.body.classList.toggle('fh-filters-open', !!open);
    document.body.classList.remove('fh-side-hidden');
    if (filtersScrim) filtersScrim.setAttribute('aria-hidden', open ? 'false' : 'true');
  } else {
    document.body.classList.toggle('fh-side-hidden', !open);
    document.body.classList.remove('fh-filters-open');
    if (filtersScrim) filtersScrim.setAttribute('aria-hidden', 'true');
    state.filtersCollapsed = !open;
    if (persist) savePrefs();
  }
  filtersToggle?.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) {
    let tab = 'filters';
    try {
      tab = drawerTabOf(localStorage.getItem('fh_drawer_tab'));
    } catch {
      /* ignore */
    }
    setDrawerTab(tab);
  }
}

function closeFiltersDrawer() {
  setFiltersOpen(false);
}

function syncFiltersChrome() {
  // Crossing the breakpoint: desktop restores prefs (default open); mobile drawer defaults closed.
  if (isMobileFilters()) {
    document.body.classList.remove('fh-side-hidden');
    if (!document.body.classList.contains('fh-filters-open')) {
      filtersToggle?.setAttribute('aria-expanded', 'false');
      if (filtersScrim) filtersScrim.setAttribute('aria-hidden', 'true');
    }
  } else {
    document.body.classList.remove('fh-filters-open');
    if (filtersScrim) filtersScrim.setAttribute('aria-hidden', 'true');
    setFiltersOpen(!state.filtersCollapsed, { persist: false });
  }
}

/* ⚙: mobile drawer; desktop collapse/expand sidebar. */
filtersToggle?.addEventListener('click', () => {
  setFiltersOpen(!filtersAreOpen());
});
filtersScrim?.addEventListener('click', closeFiltersDrawer);
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && state.palFocus) {
    const tag = (ev.target && ev.target.tagName) || '';
    if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
      dismissPaletteSel();
      return;
    }
  }
  if (ev.key === 'Escape' && isMobileFilters() && document.body.classList.contains('fh-filters-open')) {
    closeFiltersDrawer();
  }
});
filtersMq.addEventListener?.('change', () => {
  syncFiltersChrome();
  syncWeekScrollUi();
});
document.querySelectorAll('.fh-side-tab').forEach((btn) => {
  btn.addEventListener('click', () => setDrawerTab(btn.dataset.tab));
});
try {
  setDrawerTab(drawerTabOf(localStorage.getItem('fh_drawer_tab')));
} catch {
  setDrawerTab('filters');
}
if (!localStorage.getItem('fh_drawer_tab')) setDrawerTab('filters');
syncFiltersChrome();

function enableDragScroll(el, { axes = 'x' } = {}) {
  if (!el || el.dataset.dragScrollBound === '1') return;
  el.dataset.dragScrollBound = '1';
  el.classList.add('fh-drag-scroll');
  const ax = axes === 'xy' || axes === 'both' ? 'xy' : axes === 'y' ? 'y' : 'x';
  let down = false;
  let activeId = null;
  let startX = 0;
  let startY = 0;
  let startLeft = 0;
  let startTop = 0;
  let moved = false;
  const end = (ev) => {
    if (!down) return;
    if (ev && activeId != null && ev.pointerId != null && ev.pointerId !== activeId) return;
    down = false;
    const pid = activeId;
    activeId = null;
    el.classList.remove('is-dragging');
    document.body.classList.remove('fh-is-dragging');
    if (pid != null) {
      try {
        if (el.hasPointerCapture?.(pid)) el.releasePointerCapture(pid);
      } catch {
        /* ignore */
      }
    }
  };
  el.addEventListener('pointerdown', (ev) => {
    if (ev.button != null && ev.button !== 0) return;
    if (ev.target.closest('a, button, input, select, textarea, label, summary, .fh-det, .fh-links')) return;
    // Native scrollbar gutter — don't capture or the thumb can't be dragged.
    const rect = el.getBoundingClientRect();
    const x = ev.clientX - rect.left;
    const y = ev.clientY - rect.top;
    if (x >= el.clientWidth || y >= el.clientHeight) return;
    // Innermost bound target owns the gesture (nested week/day vs board).
    ev.stopPropagation();
    down = true;
    moved = false;
    activeId = ev.pointerId;
    startX = ev.clientX;
    startY = ev.clientY;
    startLeft = el.scrollLeft;
    startTop = el.scrollTop;
    try {
      el.setPointerCapture?.(ev.pointerId);
    } catch {
      /* ignore */
    }
  });
  el.addEventListener('pointermove', (ev) => {
    if (!down || (activeId != null && ev.pointerId !== activeId)) return;
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      moved = true;
      el.classList.add('is-dragging');
      document.body.classList.add('fh-is-dragging');
    }
    if (!moved) return;
    if (ax.includes('x')) el.scrollLeft = startLeft - dx;
    if (ax.includes('y')) el.scrollTop = startTop - dy;
  });
  // Document-level end: nested capture otherwise leaves parent `down` stuck.
  document.addEventListener('pointerup', end);
  document.addEventListener('pointercancel', end);
  el.addEventListener('lostpointercapture', end);
  el.addEventListener(
    'click',
    (ev) => {
      if (moved) {
        ev.preventDefault();
        ev.stopPropagation();
        moved = false;
      }
    },
    true,
  );
}

function enableBoardDragScroll() {
  // Single scroller: nested binds + stopPropagation blocked day/agenda pan.
  enableDragScroll(document.querySelector('.fh-strip-primary'), { axes: 'x' });
  const board = document.querySelector('.fh-board');
  if (board) enableDragScroll(board, { axes: 'xy' });
}

function syncLocalDatalists() {
  const ports = document.getElementById('loc-port-list');
  const vessels = document.getElementById('loc-vessel-list');
  if (ports) {
    ports.innerHTML = state.ports
      .map((p) => `<option value="${escapeAttr(p.name)}"></option>`)
      .concat((state.dests || []).map((d) => `<option value="${escapeAttr(d.name)}"></option>`))
      .join('');
  }
  if (vessels) {
    vessels.innerHTML = state.vessels.map((n) => `<option value="${escapeAttr(n)}"></option>`).join('');
  }
}

/** Measure chrome heights (header is in-flow — do not set style.top or it leaves a gap). */
function syncStickyTop() {
  const nav = document.querySelector('.fh-page .app-nav');
  const top = document.querySelector('.fh-top');
  const navH = nav ? Math.ceil(nav.getBoundingClientRect().height) : 0;
  document.documentElement.style.setProperty('--fh-nav-h', `${navH}px`);
  if (top) top.style.top = '';
  const topH = top ? Math.ceil(top.getBoundingClientRect().height) : 0;
  const h = navH + topH;
  if (h > 0) document.documentElement.style.setProperty('--fh-sticky-top', `${h}px`);
  const dayHead = mainEl?.querySelector('.fh-agenda-day .fh-day-head');
  if (dayHead) {
    document.documentElement.style.setProperty(
      '--fh-day-head-h',
      `${Math.ceil(dayHead.getBoundingClientRect().height)}px`,
    );
  }
  const weekHead = mainEl?.querySelector('.fh-week-rows-h, .fh-week-vdual-h');
  if (weekHead) {
    document.documentElement.style.setProperty(
      '--fh-week-head-h',
      `${Math.ceil(weekHead.getBoundingClientRect().height)}px`,
    );
  }
  const monthPane = mainEl?.querySelector('.fh-month-pane-bar');
  if (monthPane) {
    document.documentElement.style.setProperty(
      '--fh-month-pane-h',
      `${Math.ceil(monthPane.getBoundingClientRect().height)}px`,
    );
  } else {
    document.documentElement.style.removeProperty('--fh-month-pane-h');
  }
  const spanTitle = mainEl?.querySelector('.fh-board-span-title');
  if (spanTitle) {
    document.documentElement.style.setProperty(
      '--fh-board-span-h',
      `${Math.ceil(spanTitle.getBoundingClientRect().height)}px`,
    );
  } else {
    document.documentElement.style.removeProperty('--fh-board-span-h');
  }
}

/* ---------- Live today: whenever today is on screen the board keeps itself current ----------
   (This replaces the separate "Now" button: Today already folds departed sailings into
   "Earlier today"; now it also refreshes every minute and rolls over at midnight.) */
let liveDay = '';
function startLiveToday() {
  clearInterval(nowTimer);
  liveDay = todayISO();
  nowReloadAt = Date.now() + 10 * 60 * 1000;
  nowTimer = setInterval(() => {
    if (state.fetching || document.hidden) return;
    const t = todayISO();
    if (t !== liveDay) {
      // Midnight: if yesterday's date was on screen, follow to the new day.
      const was = liveDay;
      liveDay = t;
      if (dateEl.value === was) {
        dateEl.value = t;
        if (dateEndEl.value && dateEndEl.value < t) dateEndEl.value = '';
        loadSailings({ quiet: true });
      }
      return;
    }
    const r = effectiveBoardRange();
    if (!(r.from <= t && t <= r.to)) return;
    if (Date.now() >= nowReloadAt) {
      nowReloadAt = Date.now() + 10 * 60 * 1000;
      loadSailings({ quiet: true });
    } else if (normalizeView(state.view) === 'agenda' && !document.querySelector('.fh-card[open], dialog[open], details.fh-earlier[open]')) {
      render(); // moves departed sailings into "Earlier today"
    }
  }, 60 * 1000);
}
function setNowMode() {} // kept for old callers; live refresh is always on

/** Today, as Agenda (board mode and ?now=1 links). */
function goNow() {
  dateEl.value = todayISO();
  dateEndEl.value = '';
  setView('agenda');
  loadSailings();
}

/* ---------- Board mode: big text, auto-scroll, for a tablet or TV ---------- */
let boardScrollTimer = 0;
let boardPauseTimer = 0;
let boardPauseLeft = 0;
let boardScrollStep = 1;
const BOARD_PAUSE_SEC = 10;

function clearBoardResumeUi() {
  clearInterval(boardPauseTimer);
  boardPauseTimer = 0;
  boardPauseLeft = 0;
  document.querySelector('.fh-board-resume')?.remove();
}

function showBoardResumeCountdown(sec) {
  let el = document.querySelector('.fh-board-resume');
  if (!el) {
    el = document.createElement('div');
    el.className = 'fh-board-resume';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  el.textContent = `Auto-scroll in ${sec}s`;
}

function startBoardAutoScroll() {
  clearInterval(boardScrollTimer);
  clearBoardResumeUi();
  if (!state.boardMode) return;
  boardScrollTimer = setInterval(() => {
    const el = document.querySelector('.fh-board');
    if (!el) return;
    const max = el.scrollHeight - el.clientHeight;
    if (max <= 0) return;
    el.scrollTop += boardScrollStep;
    if (el.scrollTop >= max - 1) boardScrollStep = -8;
    else if (el.scrollTop <= 0) boardScrollStep = 1;
  }, 60);
}

/** User scrolled/dragged the board → pause auto-scroll, countdown to resume. */
function pauseBoardAutoScroll(sec = BOARD_PAUSE_SEC) {
  if (!state.boardMode) return;
  clearInterval(boardScrollTimer);
  boardScrollTimer = 0;
  clearInterval(boardPauseTimer);
  boardPauseLeft = sec;
  showBoardResumeCountdown(boardPauseLeft);
  boardPauseTimer = setInterval(() => {
    boardPauseLeft -= 1;
    if (boardPauseLeft <= 0) {
      startBoardAutoScroll();
      return;
    }
    showBoardResumeCountdown(boardPauseLeft);
  }, 1000);
}

function bindBoardScrollPause() {
  if (document.documentElement.dataset.boardPauseBound === '1') return;
  document.documentElement.dataset.boardPauseBound = '1';
  const onUser = () => pauseBoardAutoScroll(BOARD_PAUSE_SEC);
  document.addEventListener(
    'wheel',
    (ev) => {
      if (!state.boardMode) return;
      if (ev.target.closest?.('.fh-board')) onUser();
    },
    { passive: true },
  );
  document.addEventListener(
    'touchmove',
    (ev) => {
      if (!state.boardMode) return;
      if (ev.target.closest?.('.fh-board')) onUser();
    },
    { passive: true },
  );
  document.addEventListener('pointerdown', (ev) => {
    if (!state.boardMode) return;
    if (ev.target.closest?.('.fh-board') && !ev.target.closest?.('.fh-board-exit, .fh-board-resume')) {
      onUser();
    }
  });
}

function setBoardMode(on) {
  state.boardMode = !!on;
  document.body.classList.toggle('fh-board-mode', state.boardMode);
  document.getElementById('fh-board-mode')?.setAttribute('aria-pressed', String(state.boardMode));
  clearInterval(boardScrollTimer);
  boardScrollTimer = 0;
  clearBoardResumeUi();
  if (!state.boardMode) {
    document.querySelector('.fh-board-exit')?.remove();
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    applyBoardFit();
    return;
  }
  // Same view and dates as before; Fit so the whole board fits the screen width.
  document.body.classList.remove('fh-board-fit-scroll');
  document.body.classList.add('fh-board-fit-shrink');
  if (!document.querySelector('.fh-board-exit')) {
    const exit = document.createElement('button');
    exit.type = 'button';
    exit.className = 'fh-board-exit';
    exit.textContent = 'Exit board';
    exit.addEventListener('click', () => setBoardMode(false));
    document.body.appendChild(exit);
  }
  boardScrollStep = 1;
  startBoardAutoScroll();
  document.documentElement.requestFullscreen?.().catch(() => {});
}

function initExtras() {
  startLiveToday();
  bindBoardScrollPause();
  document.getElementById('fh-board-mode')?.addEventListener('click', () => setBoardMode(!state.boardMode));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.boardMode) setBoardMode(false);
  });
  if (window.RK) {
    window.RK.themeControl(document.getElementById('fh-theme'));
    window.RK.whatsNew('ferries', '2026.11', 'Now button, calendar export, return suggestions, board mode and dark mode.');
  }
  applyPalette();
  renderPaletteUi();
  bindPaletteUi();
  bindDialogBackdrop(document.getElementById('fh-detail'));
  bindDialogBackdrop(document.getElementById('fh-local-dlg'));
  syncDataSideHint();
  window.addEventListener('pywebviewready', applyConfirmClose);
  applyConfirmClose();
}

/** Deep links: ?date=YYYY-MM-DD&view=agenda&q=vessel&board=1&now=1 */
function applyUrlParams() {
  const p = new URLSearchParams(location.search);
  const d = p.get('date');
  if (d && /^\d{4}-\d{2}-\d{2}$/.test(d)) {
    dateEl.value = d;
    dateEndEl.value = '';
  }
  const v = p.get('view');
  if (v) state.view = normalizeView(v);
  const q = p.get('q');
  const qEl = document.getElementById('fh-q');
  if (q && qEl) qEl.value = q;
  return {
    board: p.get('board') === '1',
    now: p.get('now') === '1',
    date: d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : '',
    view: v ? normalizeView(v) : '',
  };
}

async function init() {
  const urlOpts = applyUrlParams();
  if (!dateEl.value) dateEl.value = todayISO();
  ensureFetchDatesDefaulted();
  initExtras();
  const manager = await probeManagerApi();
  applyStaticUi(!manager);
  applyBoardFit();
  applyChromeDensity();
  enableBoardDragScroll();
  if (!dateEl.value) dateEl.value = todayISO();
  ensureFetchDatesDefaulted();
  setView(state.view);
  setStatus('Loading ports…');
  syncStickyTop();
  window.addEventListener('resize', syncStickyTop);
  dateEl.addEventListener('change', () => {
    clampEndToStart();
    syncEndVisibility();
    savePrefs();
    loadSailings();
  });
  dateEndEl.addEventListener('change', () => {
    clampEndToStart();
    syncEndVisibility();
    savePrefs();
    loadSailings();
  });
  fetchFromEl?.addEventListener('change', () => savePrefs());
  fetchToEl?.addEventListener('change', () => savePrefs());
  document.getElementById('fh-fetch-when')?.addEventListener('click', () => useWhenFetchDates());
  try {
    await loadPorts();
    syncDataSideHint();
    await loadConnections();
    // Saved prefs load with the ports; a deep link wins over them.
    if (urlOpts.date) {
      dateEl.value = urlOpts.date;
      dateEndEl.value = '';
    }
    if (urlOpts.view) setView(urlOpts.view);
    if (urlOpts.board) setBoardMode(true);
    else if (urlOpts.now) goNow();
    else await loadSailings();
  } catch (e) {
    setStatus(String(e.message || e), true);
  } finally {
    try {
      setDrawerTab(drawerTabOf(localStorage.getItem('fh_drawer_tab')));
    } catch {
      setDrawerTab('filters');
    }
    syncFiltersChrome();
    syncStickyTop();
  }
}

init();
