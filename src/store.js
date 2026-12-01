/**
 * Client state. The server owns every price, order and status; this file only
 * holds what a browser legitimately keeps: the bag, saved delivery details,
 * the theme choice, and the tracking tokens for orders this browser created.
 */

const KEY = {
  bag: 'pb254-bag',
  me: 'pb254-me',
  theme: 'pb254-theme',
  access: 'pb254-access',
};

function read(key, fallback, area = 'localStorage') {
  try {
    const raw = window[area].getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function write(key, value, area = 'localStorage') {
  try {
    window[area].setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** Everything the app renders from. */
export const state = {
  ready: false,
  boot: null,
  hero: 0,
  qty: 1,
  orderQty: {},
  drafts: {},
  errors: {},
  /** tracking tokens this browser earned: { 'PB-1001': { token, phone, at } } */
  access: read(KEY.access, {}),
  staff: null,
  owner: false,
  ownerName: null,
  sound: false,
  fresh: new Set(),
  /** the order this browser just placed, so /track can open without a lookup */
  lastOrder: null,
  /** active Paystack OTP reference if M-Pesa returned send_otp */
  payOtpRef: null,
  /** admin view filters */
  adminFilter: {
    ordersStatus: '',
    ordersQ: '',
    ordersSort: 'newest',
    ordersPage: 1,
    auditQ: '',
    auditPage: 1,
  },
  offline: typeof navigator !== 'undefined' ? !navigator.onLine : false,
};

/* -------------------------------------------------------------------------- */
/* Bag                                                                        */
/* -------------------------------------------------------------------------- */
/**
 * A bag read from storage is user input: it may have been edited, written by
 * an older build, or half-saved when storage filled up. Normalise it so totals
 * can never become NaN or negative.
 */
function sanitiseLines(raw) {
  if (!Array.isArray(raw)) return [];
  const merged = new Map();
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue;
    const id = typeof row.id === 'string' ? row.id.trim().slice(0, 64) : '';
    const qty = Math.trunc(Number(row.qty));
    if (!id || !Number.isFinite(qty) || qty < 1) continue;
    const note = typeof row.note === 'string' ? row.note.trim().slice(0, 120) : '';
    const key = `${id}\u0000${note}`;
    const prev = merged.get(key);
    merged.set(key, { id, note, qty: Math.min(20, (prev?.qty ?? 0) + qty) });
  }
  return [...merged.values()];
}

export const bag = {
  lines: sanitiseLines(read(KEY.bag, [])),

  save() {
    write(KEY.bag, this.lines);
    emit('bag');
  },

  /** drops lines whose product vanished or went out of stock */
  live() {
    const products = new Map((state.boot?.products ?? []).map((p) => [p.id, p]));
    return this.lines.filter((l) => {
      const p = products.get(l.id);
      return p && p.available && Number.isFinite(l.qty) && l.qty > 0;
    });
  },

  /** Lines that exist in storage but cannot be ordered right now. */
  dropped() {
    // Before the catalogue arrives every line would look unavailable.
    if (!Array.isArray(state.boot?.products) || !state.boot.products.length) return 0;
    return this.lines.length - this.live().length;
  },

  product(id) {
    return (state.boot?.products ?? []).find((p) => p.id === id) ?? null;
  },

  count() {
    return this.live().reduce((a, l) => a + l.qty, 0);
  },

  subtotal() {
    return this.live().reduce((a, l) => {
      const p = this.product(l.id);
      return p ? a + p.price * l.qty : a;
    }, 0);
  },

  /** the payload the server re-prices from scratch */
  payload() {
    return this.live().map((l) => ({ id: l.id, qty: l.qty, note: l.note }));
  },

  add(id, qty = 1, note = '') {
    const p = this.product(id);
    if (!p || !p.available) return false;
    const n = Math.trunc(Number(qty));
    if (!Number.isFinite(n) || n < 1) return false;
    const line = this.lines.find((l) => l.id === id && l.note === note);
    if (line) line.qty = Math.min(20, line.qty + n);
    else this.lines.push({ id, qty: Math.min(20, n), note });
    this.save();
    return true;
  },

  setQty(index, qty) {
    const line = this.lines[index];
    if (!line) return;
    const n = Math.trunc(Number(qty));
    if (!Number.isFinite(n)) return;
    line.qty = Math.max(1, Math.min(20, n));
    this.save();
  },

  remove(index) {
    this.lines.splice(index, 1);
    this.save();
  },

  clear() {
    this.lines = [];
    this.save();
  },

  replace(lines) {
    this.lines = lines;
    this.save();
  },
};

/* -------------------------------------------------------------------------- */
/* Saved delivery details ("Save my details on this phone")                    */
/* -------------------------------------------------------------------------- */
export const me = {
  defaults() {
    const raw = read(KEY.me, {}) || {};
    return {
      name: raw.name ?? '',
      phone: raw.phone ?? '',
      area: raw.area ?? '',
      street: raw.street ?? '',
      landmark: raw.landmark ?? '',
      rider: raw.rider ?? '',
      save: raw.save !== false,
    };
  },
  save(details) {
    write(KEY.me, details);
  },
  has() {
    return Boolean(read(KEY.me, null));
  },
  forget() {
    try {
      localStorage.removeItem(KEY.me);
    } catch {
      /* storage unavailable */
    }
  },
};

/* -------------------------------------------------------------------------- */
/* Theme                                                                      */
/* -------------------------------------------------------------------------- */
export const theme = {
  get() {
    const t = read(KEY.theme, null);
    if (t === 'light' || t === 'dark') return t;
    return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  },
  set(value) {
    write(KEY.theme, value);
    document.documentElement.dataset.theme = value;
  },
  toggle() {
    const next = this.get() === 'dark' ? 'light' : 'dark';
    this.set(next);
    return next;
  },
  apply() {
    const stored = read(KEY.theme, null);
    if (stored) document.documentElement.dataset.theme = stored;
  },
};

/* -------------------------------------------------------------------------- */
/* Tracking capability                                                        */
/* -------------------------------------------------------------------------- */
export const access = {
  grant(id, token, phone) {
    state.access[id] = { token, phone, at: Date.now() };
    const ids = Object.keys(state.access);
    if (ids.length > 30) {
      ids.sort((a, b) => (state.access[a].at ?? 0) - (state.access[b].at ?? 0));
      for (const old of ids.slice(0, ids.length - 30)) delete state.access[old];
    }
    write(KEY.access, state.access);
  },
  get(id) {
    return state.access[id] ?? null;
  },
  all() {
    return Object.entries(state.access)
      .map(([id, v]) => ({ id, ...v }))
      .sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  },
  clear() {
    state.access = {};
    write(KEY.access, {});
  },
};

/* -------------------------------------------------------------------------- */
/* Tiny event bus so chrome + views can react without a framework             */
/* -------------------------------------------------------------------------- */
const listeners = new Map();

export function on(event, fn) {
  const set = listeners.get(event) ?? new Set();
  set.add(fn);
  listeners.set(event, set);
  return () => set.delete(fn);
}

export function emit(event, detail) {
  for (const fn of listeners.get(event) ?? []) {
    try {
      fn(detail);
    } catch (err) {
      console.error(err);
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Currency + formatting                                                      */
/* -------------------------------------------------------------------------- */
const NBSP = '\u00A0';
export const ksh = (n) => `KSh${NBSP}${Number(n ?? 0).toLocaleString('en-KE')}`;
export const kshText = (n) => `KSh ${Number(n ?? 0).toLocaleString('en-KE')}`;

export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export const clock = (t) =>
  t
    ? new Date(t).toLocaleTimeString('en-KE', { hour: '2-digit', minute: '2-digit', hour12: false })
    : '';

export const since = (t) => {
  if (!t) return '';
  const mins = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  return `${h} h ago`;
};

export const normalisePhone = (value) => {
  const s = String(value ?? '').replace(/[\s\-().]/g, '');
  const m = s.match(/^(?:\+?254|0)?([17]\d{8})$/);
  return m && m[1] ? '0' + m[1] : null;
};

export const normaliseOrderId = (value) => {
  const s = String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/^#/, '');
  return /^\d+$/.test(s) ? 'PB-' + s : s;
};

export const STATUS = [
  ['Order received', 'We have your order.', 'We’ve got your order'],
  ['Packing your order', 'Your sausages are being packed now.', 'Packing now'],
  ['Pack ready, pay now', 'Pay by M-Pesa to release your pack.', 'Your pack is ready'],
  ['Payment confirmed', 'Your receipt is locked to this order.', 'Paid. Thank you.'],
  ['Out for delivery', 'Your rider is on the way.', 'On its way to you'],
  ['Delivered', 'Your order is delivered.', 'Delivered'],
];

export { KEY };
