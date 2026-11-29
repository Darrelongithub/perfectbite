/**
 * Shared view helpers. Deliberately tiny: templates are strings, state lives in
 * store.js, and the router re-renders the whole view on navigation.
 */
import { state, ksh, plural } from './store.js';

export const $ = (sel, el = document) => el.querySelector(sel);
export const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

export const esc = v =>
  String(v ?? '').replace(
    /[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );

/** A price that can never be split across two lines (Upgrade D). */
export const price = n => `<span class="num nowrap">${ksh(n)}</span>`;

export const ICON = {
  bag: '<path d="M5 8h14l-1 12H6L5 8z"/><path d="M9 9V7a3 3 0 0 1 6 0v2"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3L7 7M17 17l1.7 1.7M18.7 5.3L17 7M7 17l-1.7 1.7"/>',
  moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>',
  menu: '<path d="M4 8h16M4 16h11"/>',
  left: '<path d="M14.5 5.5L8 12l6.5 6.5"/>',
  right: '<path d="M9.5 5.5L16 12l-6.5 6.5"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  chevron: '<path d="M6 9.5l6 6 6-6"/>',
  whatsapp: '<path d="M4 20l1.2-4A8 8 0 1 1 9 19.2L4 20z"/>',
  wa: '<path d="M4 20l1.2-4A8 8 0 1 1 9 19.2L4 20z"/>',
  download: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19h14"/>',
  refresh: '<path d="M4 10a8 8 0 0 1 13.6-4.6L20 8"/><path d="M20 4v4h-4"/><path d="M20 14a8 8 0 0 1-13.6 4.6L4 16"/><path d="M4 20v-4h4"/>'
};

export const icon = name => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICON[name] ?? ''}</svg>`;

export const btn = (act, label, cls = 'go', arg = '', extra = '') =>
  `<button type="button" class="btn ${cls}" data-act="${act}" data-arg="${esc(arg)}" ${extra}>${label}</button>`;

export const link = (href, label, cls = 'go', extra = '') =>
  `<a class="btn ${cls}" href="${esc(href)}" ${extra}>${label}</a>`;

export const qtyBox = (act, arg, n, small = false) =>
  `<div class="qty ${small ? 'sm' : ''}" role="group" aria-label="Quantity">
     <button type="button" data-act="${act}" data-arg="${esc(arg)}|-1" aria-label="One fewer">−</button>
     <output data-qty-for="${esc(arg)}" aria-live="polite">${n}</output>
     <button type="button" data-act="${act}" data-arg="${esc(arg)}|1" aria-label="One more">+</button>
   </div>`;

/* -------------------------------------------------------------------------- */
/* Form fields bound to state.drafts so they survive a re-render              */
/* -------------------------------------------------------------------------- */
export function field(key, label, opts = {}) {
  const { type = 'text', value = '', hint = '', options, area, cls = '', attrs = '', required = false } = opts;
  const v = state.drafts[key] ?? value;
  const bad = state.errors[key];
  const id = `i-${esc(key)}`;
  const common = `id="${id}" data-bind="${esc(key)}" ${
    bad ? `aria-invalid="true" aria-describedby="e-${esc(key)}"` : ''
  } ${required ? 'required' : ''} ${attrs}`;

  const control = options
    ? `<select ${common}>${options
        .map(o => {
          const [val, text] = Array.isArray(o) ? o : [o, o];
          return `<option value="${esc(val)}" ${String(val) === String(v) ? 'selected' : ''}>${esc(text)}</option>`;
        })
        .join('')}</select>`
    : area
      ? `<textarea ${common} placeholder="${esc(hint)}">${esc(v)}</textarea>`
      : `<input type="${type}" ${common} value="${esc(v)}" placeholder="${esc(hint)}">`;

  return `<div class="f ${cls}"><label for="${id}">${label}</label>${control}${
    bad ? `<span class="err" id="e-${esc(key)}">${esc(bad)}</span>` : ''
  }</div>`;
}

/**
 * Current value of a field. A draft exists only after the user has typed into
 * the field; an untouched prefilled input (staff name, status select, contact
 * number) must still submit what is on screen, never an empty string.
 */
export const val = (key, fallback = '') => {
  if (state.drafts[key] !== undefined && state.drafts[key] !== null) {
    return String(state.drafts[key]).trim();
  }
  if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
    const el = document.getElementById(`i-${key}`);
    if (el) return String(el.type === 'checkbox' ? el.checked : el.value).trim();
  }
  return String(fallback).trim();
};

/* -------------------------------------------------------------------------- */
/* Toast                                                                      */
/* -------------------------------------------------------------------------- */
let toastTimer;
export function toast(message, kind = 'ok') {
  const el = $('#toast');
  if (!el) return;
  el.textContent = message;
  el.className = `toast ${kind === 'err' ? 'err' : ''}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, kind === 'err' ? 5000 : 3400);
}

/* -------------------------------------------------------------------------- */
/* Dialog                                                                     */
/* -------------------------------------------------------------------------- */
export function openDialog(kind, html, label) {
  const d = $('#dialog');
  d.className = kind;
  d.setAttribute('aria-label', label);
  d.innerHTML = html;
  if (!d.open) d.showModal();
}

export function closeDialog() {
  const d = $('#dialog');
  if (d?.open) d.close();
}

/* -------------------------------------------------------------------------- */
/* Kitchen chime — a short WebAudio tone, no audio file to download           */
/* -------------------------------------------------------------------------- */
export function beep() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.type = 'sine';
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.55);
    osc.start();
    osc.stop(ctx.currentTime + 0.6);
    osc.onended = () => ctx.close();
  } catch {
    /* sound is a nicety, never a requirement */
  }
}

/* -------------------------------------------------------------------------- */
/* Small shared blocks                                                        */
/* -------------------------------------------------------------------------- */
export const emptyBag = () =>
  `<div class="stack" style="margin-top:20px"><p>Your bag is empty.</p>${link('/order', 'Pick a pack')}</div>`;

export const chip = (text, ok = false) => `<span class="chip ${ok ? 'ok' : ''}">${esc(text)}</span>`;

export const bagsLabel = () => plural(Math.max(1, state.qty), 'pack');

export const errorBlock = message => `<p class="err-block" role="alert">${esc(message)}</p>`;

export const loading = label => `<div class="wrap page"><p class="muted center" role="status">${esc(label)}…</p></div>`;

/** Image with a graceful fallback so a missing photo never breaks a layout. */
export const productImage = (src, alt, extra = '') =>
  `<img src="${esc(src || '/img/logo.png')}" alt="${esc(alt)}" loading="lazy" decoding="async" ${extra}>`;
