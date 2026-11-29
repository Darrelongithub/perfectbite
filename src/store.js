/**
 * Client state. The server owns every price, order and status; this file only
 * holds what a browser may legitimately keep: the bag, saved delivery details,
 * the theme choice, and the tracking tokens for orders this browser created.
 */

const KEY = {
  bag: 'pb254-bag',
  me: 'pb254-me',
  theme: 'pb254-theme',
  access: 'pb254-access',
  campaign: 'pb254-campaign',
  staffName: 'pb254-staff-name'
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
  who: 2,
  heat: 'classic',
  coupon: { code: '', kind: 'pct', pct: 0, amount: 0, minSpend: 0, discount: 0 },
  drafts: {},
  errors: {},
  /** tracking tokens this browser earned: { 'PB-1001': { token, phone, at } } */
  access: read(KEY.access, {}),
  staff: null,
  owner: false,
  ownerName: null,
  ownerConfigured: true,
  sound: false,
  fresh: new Set(),
  /** the order this browser just placed, so /track can open without a lookup */
  lastOrder: null,
  /** active Paystack OTP reference if M-Pesa returned send_otp */
  payOtpRef: null,
  /** star rating currently chosen on the tracker's review form */
  rating: 0,
  /** order ids this browser has already reviewed */
  reviewed: {},
  /** admin view filters */
  adminFilter: {
    ordersStatus: '',
    ordersQ: '',
    ordersSort: 'newest',
    ordersPage: 1,
    leadsMeat: '',
    leadsQ: '',
    auditQ: '',
    auditPage: 1,
    tractionDays: 30,
    areaQ: ''
  },
  offline: typeof navigator !== 'undefined' ? !navigator.onLine : false
};

export function computeCouponDiscount(coupon, subtotal) {
  if (!coupon?.code || subtotal <= 0) return 0;
  if ((coupon.minSpend ?? 0) > 0 && subtotal < coupon.minSpend) return 0;
  const maxDiscount = Math.floor(subtotal * 0.9);
  const raw =
    coupon.kind === 'fixed'
      ? Math.max(0, Number(coupon.amount ?? 0))
      : Math.floor((subtotal * Number(coupon.pct ?? 0)) / 100);
  return Math.min(raw, maxDiscount);
}

/* -------------------------------------------------------------------------- */
/* Bag                                                                        */
/* -------------------------------------------------------------------------- */
/**
 * A bag read from localStorage is user input: it may have been edited, written
 * by an older build, or half-saved when storage filled up. Keep only lines that
 * could still become an order, and coerce quantities into the same 1–20 range
 * the server accepts, so totals can never become NaN or negative.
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
    const products = new Map((state.boot?.products ?? []).map(p => [p.id, p]));
    return this.lines.filter(l => {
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
    return (state.boot?.products ?? []).find(p => p.id === id) ?? null;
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
    return this.live().map(l => ({ id: l.id, qty: l.qty, note: l.note }));
  },

  add(id, qty = 1, note = '') {
    const p = this.product(id);
    if (!p || !p.available) return false;
    const n = Math.trunc(Number(qty));
    if (!Number.isFinite(n) || n < 1) return false;
    const line = this.lines.find(l => l.id === id && l.note === note);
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
  }
};

/* -------------------------------------------------------------------------- */
/* Saved delivery details ("Save my details on this phone")                    */
/* -------------------------------------------------------------------------- */
export const me = {
  defaults() {
    return {
      name: '',
      phone: '',
      county: 'Nairobi',
      constituency: '',
      area: '',
      street: '',
      landmark: '',
      rider: '',
      save: true,
      ...read(KEY.me, {})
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
  }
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
  }
};

/* -------------------------------------------------------------------------- */
/* Tracking capability                                                        */
/* -------------------------------------------------------------------------- */
export const access = {
  grant(id, token, phone) {
    state.access[id] = { token, phone, at: Date.now() };
    // keep the map small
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
  }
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
/* Currency + formatting (Upgrade D: KSh can never wrap)                      */
/* -------------------------------------------------------------------------- */
const NBSP = '\u00A0';
export const ksh = n => `KSh${NBSP}${Number(n ?? 0).toLocaleString('en-KE')}`;
export const kshText = n => `KSh ${Number(n ?? 0).toLocaleString('en-KE')}`;

export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export const clock = t =>
  t
    ? new Date(t).toLocaleTimeString('en-KE', { hour: '2-digit', minute: '2-digit', hour12: false })
    : '';

export const since = t => {
  if (!t) return '';
  const mins = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  return `${h} h ago`;
};

export const normalisePhone = value => {
  const s = String(value ?? '').replace(/[\s\-().]/g, '');
  const m = s.match(/^(?:\+?254|0)?([17]\d{8})$/);
  return m && m[1] ? '0' + m[1] : null;
};

export const normaliseOrderId = value => {
  const s = String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/^#/, '');
  return /^\d+$/.test(s) ? 'PB-' + s : s;
};

export const STATUS = [
  ['Order received', 'The kitchen has your ticket.', 'We’ve got your order'],
  ['Cooking and packing', 'In the pan right now.', 'Cooking fresh now'],
  ['Pack ready, pay now', 'Pay by M-Pesa to release your pack.', 'Your pack is ready'],
  ['Payment confirmed', 'Your receipt is locked to this order.', 'Paid. Thank you.'],
  ['Out for delivery', 'Your rider is on the way.', 'On its way to you'],
  ['Delivered', 'Enjoy your food.', 'Delivered']
];

export { KEY };
