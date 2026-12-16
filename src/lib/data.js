/* Pure validation, formatting, and period helpers for Application Tracker. No DOM, no SQL. */

export const STATUSES = ['Applied', 'Screening', 'Interview', 'Offer', 'Rejected', 'Ghosted', 'Withdrawn'];
export const PAGE_SIZE = 10;
export const MAX_DESCRIPTION = 30000;

export const PERIODS = [
  { id: '1w', label: '1 Week', days: 7, bucket: 'day' },
  { id: '1m', label: '1 Month', days: 30, bucket: 'week' },
  { id: '6m', label: '6 Months', days: 183, bucket: 'month' },
];

export const uid = () => {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  }
  return Math.random().toString(36).slice(2, 11) + Date.now().toString(36).slice(-3);
};

export const now = () => Date.now();
export const p2 = n => String(n).padStart(2, '0');

const OK_ID = s => typeof s === 'string' && /^[A-Za-z0-9:_-]{1,64}$/.test(s);
const TX = (s, n) => (typeof s === 'string' ? s.trim().slice(0, n) : '');

export function normalizeUrl(raw) {
  const u = TX(raw, 2000);
  if (!u) return '';
  return /^https?:\/\//i.test(u) ? u : '';
}

export function normalizeCompany(name) {
  return TX(name, 120).replace(/\s+/g, ' ');
}

export function parseTimestamp(val, fallback) {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return val > 1e12 ? Math.round(val) : Math.round(val * 1000);
  }
  if (typeof val === 'string' && val.trim()) {
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

/** Normalize an external JSON import (Application Tracker backup or job-radar export). */
export function parseImportPayload(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const list = Array.isArray(raw) ? raw : Array.isArray(raw.applications) ? raw.applications : null;
  if (!list) return null;

  const tsNow = now();
  const seen = new Set();
  const out = [];

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const company = normalizeCompany(item.company);
    if (!company) continue;

    const rawId = item.id || item.job_id || uid();
    const id = OK_ID(String(rawId)) ? String(rawId) : uid();
    if (seen.has(id)) continue;
    seen.add(id);

    const appliedAt = parseTimestamp(item.appliedAt ?? item.applied_at, tsNow);
    const updatedAt = parseTimestamp(item.updatedAt ?? item.updated_at, appliedAt);
    const title = TX(item.title, 200) || `Role at ${company}`;
    const location = TX(item.location, 160);
    const url = normalizeUrl(item.url);
    const description = typeof item.description === 'string' ? item.description.trim().slice(0, MAX_DESCRIPTION) : '';
    const status = STATUSES.includes(item.status) ? item.status : 'Applied';

    out.push({ id, company, title, location, url, appliedAt, updatedAt, status, description });
  }

  return out;
}

/* ---- date helpers ---- */
export function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
}

export function dateInputToTs(yyyyMmDd) {
  if (!yyyyMmDd) return now();
  const parts = yyyyMmDd.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return now();
  const [y, m, d] = parts;
  const today = new Date();
  if (y === today.getFullYear() && m === today.getMonth() + 1 && d === today.getDate()) {
    return now();
  }
  return new Date(y, m - 1, d, 12, 0, 0, 0).getTime();
}

export function cutoffDateToTs(yyyyMmDd) {
  if (!yyyyMmDd) return 0;
  const parts = yyyyMmDd.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return 0;
  const [y, m, d] = parts;
  return new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
}

export function formatDate(ts) {
  return new Date(ts).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export function weekStart(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

export function periodStartTs(periodId) {
  const spec = PERIODS.find(p => p.id === periodId) || PERIODS[1];
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - (spec.days - 1));
  return d.getTime();
}

/** Build ordered chart buckets for 1w (7 days), 1m (5 weeks), or 6m (6 months) from timestamps. */
export function buildCadenceSeries(timestamps, periodId) {
  const today = new Date();
  const counts = new Map();

  const bucketOf = ts => {
    if (periodId === '1w') return dayKey(ts);
    if (periodId === '1m') return dayKey(weekStart(ts));
    const d = new Date(ts);
    return `${d.getFullYear()}-${p2(d.getMonth() + 1)}`;
  };

  for (const ts of timestamps) {
    const k = bucketOf(ts);
    counts.set(k, (counts.get(k) || 0) + 1);
  }

  const out = [];
  if (periodId === '1w') {
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
      const k = dayKey(d);
      out.push({
        key: k,
        label: d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' }),
        count: counts.get(k) || 0,
      });
    }
  } else if (periodId === '1m') {
    for (let i = 4; i >= 0; i--) {
      const d = weekStart(today);
      d.setDate(d.getDate() - 7 * i);
      const k = dayKey(d);
      out.push({
        key: k,
        label: d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }),
        count: counts.get(k) || 0,
      });
    }
  } else {
    for (let i = 5; i >= 0; i--) {
      const d = new Date(today.getFullYear(), today.getMonth() - i, 1);
      const k = `${d.getFullYear()}-${p2(d.getMonth() + 1)}`;
      out.push({
        key: k,
        label: d.toLocaleDateString(undefined, { month: 'short', year: '2-digit' }),
        count: counts.get(k) || 0,
      });
    }
  }
  return out;
}

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = n / 1024;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i += 1;
  }
  return `${val >= 100 ? Math.round(val) : val.toFixed(val >= 10 ? 1 : 2)} ${units[i]}`;
}
