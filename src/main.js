/**
 * App controller: boot, router, chrome, actions, forms and the plate wheel.
 * No framework — just the DOM, ES modules and the API in api.js.
 */
import { api, ApiError, download } from './api.js';
import {
  state,
  bag,
  me,
  theme,
  access,
  on,
  emit,
  ksh,
  plural,
  normalisePhone,
  normaliseOrderId,
  STATUS
} from './store.js';
import { $, $$, esc, icon, btn, val, toast, openDialog, closeDialog, beep, errorBlock, productImage } from './ui.js';
import { GEO } from './geo.js';
import {
  parseLocation,
  hashToPath,
  go,
  installLinkHandler,
  TITLES
} from './router.js';
import { renderHeader, renderFooter, renderBanner, renderDemoBar, toggleTheme, onScroll, isDemo, setDemoCollapsed } from './views/chrome.js';
import { productView, aboutView, faqView, contactView, notFound } from './views/home.js';
import { landingView, orderView } from './views/marketing.js';
import { LANDING_PAGES } from './seo-copy.js';
import { captureSource, loadPixels, setBoot, sourcePayload, trackEvent } from './track-analytics.js';
import { bagDialog, searchResults, checkoutView, validateOrder, orderPayload } from './views/shop.js';
import {
  trackLookupView,
  trackerView,
  startPolling,
  stopPolling
} from './views/track.js';
import {
  kitchenLoginView,
  kitchenBoardView,
  ownerLoginView,
  ownerShell,
  startKitchenPolling,
  stopKitchenPolling,
  resetKitchenClock,
  soundEnabled,
  setSound,
  rememberBoard
} from './views/staff.js';
import {
  ownerToday,
  ownerOrders,
  ownerMenu,
  ownerDelivery,
  ownerTeam,
  ownerCampaign,
  ownerReviews,
  ownerMarketing,
  ownerSettings
} from './views/admin.js';

/**
 * Re-fetch the public bootstrap payload after an owner change that the
 * storefront should reflect immediately (an approved review, a campaign flip).
 */
async function refreshPublicData() {
  try {
    state.boot = await api.bootstrap();
    state.meats = { ...state.boot.meats };
    setBoot(state.boot);
  } catch {
    /* the next navigation will retry */
  }
}

/**
 * Per-route document title. Landing pages and products use the same headline
 * the edge renderer put in `<head>` so a client-side navigation keeps the title
 * correct, and the two never disagree.
 */
function pageTitle(r) {
  if (r.name === 'landing' && LANDING_PAGES[r.landing]) return LANDING_PAGES[r.landing].title;
  if (r.name === 'home') return 'Handcrafted 800g Gourmet Sausages in Nairobi — Real Meat, No Filler';
  const name = TITLES[r.name] ?? 'Perfect Bite 254';
  return `${name} · Perfect Bite 254`;
}

/* -------------------------------------------------------------------------- */
/* Boot                                                                       */
/* -------------------------------------------------------------------------- */
async function boot() {
  theme.apply();
  state.GEO = GEO;
  window.GEO = GEO; /* checkoutView reads this for the county + constituency lists */
  try {
    state.boot = await api.bootstrap();
  } catch {
    document.getElementById('main').innerHTML = `<div class="wrap page">
      <h1>We can’t reach the kitchen right now</h1>
      <p class="muted">Check your connection and try again in a moment.</p>
      <button type="button" class="btn go" onclick="location.reload()">Try again</button>
    </div>`;
    return;
  }
  state.meats = { ...state.boot.meats };
  state.ready = true;

  /**
   * Marketing runs after the shop is usable, never before: attribution is a
   * localStorage read, and the pixels are injected only if the owner saved IDs.
   */
  captureSource();
  setBoot(state.boot);
  loadPixels(state.boot.marketing);
  renderFooter(route());
  navigate({ first: true });
}

/* -------------------------------------------------------------------------- */
/* Router                                                                     */
/* -------------------------------------------------------------------------- */
let currentRoute = { name: 'home' };
const route = () => currentRoute;

function navigate({ first = false } = {}) {
  const r = parseLocation();
  const changed = r.name + (r.arg ?? '') + (r.path ?? '') !== currentRoute.name + (currentRoute.arg ?? '') + (currentRoute.path ?? '');
  currentRoute = r;

  closeDialog();
  if (changed) state.errors = {};
  if (r.name !== 'track') stopPolling();
  if (r.name !== 'kitchen') stopKitchenPolling();

  renderDemoBar(r);
  renderBanner(r.name === 'home' || r.name === 'product');
  renderHeader(r);
  renderFooter(r);

  const main = $('#main');
  let html = '';
  try {
    switch (r.name) {
      case 'home':
        html = landingView();
        break;
      case 'landing':
        html = landingView(LANDING_PAGES[r.landing]);
        break;
      case 'order':
        html = orderView();
        break;
      case 'product':
        html = productView(r.arg);
        break;
      case 'checkout':
        html = checkoutView();
        break;
      case 'track':
        html = r.arg ? '<div class="wrap page"><p class="muted">Opening your order…</p></div>' : trackLookupView();
        break;
      case 'kitchen':
        html = loadKitchen();
        break;
      case 'admin':
        html = loadAdmin(r.arg ?? 'today');
        break;
      case 'about':
        html = aboutView();
        break;
      case 'faq':
        html = faqView();
        break;
      case 'contact':
        html = contactView();
        break;
      default:
        html = notFound();
    }
  } catch (err) {
    console.error(err);
    html = errorPage(err);
  }

  main.innerHTML = html;
  document.title = pageTitle(r);

  if (r.name === 'home') {
    mountWheel();
    if (r.section) requestAnimationFrame(() => document.getElementById(r.section)?.scrollIntoView({ behavior: first ? 'instant' : 'smooth' }));
  }
  if (r.name === 'product') {
    window.scrollTo({ top: 0, behavior: 'instant' });
    /* Standard pixel event: the visitor is looking at one pack. */
    const p = (state.boot?.products ?? []).find(x => x.id === r.arg);
    if (p) trackEvent('ViewContent', { contentId: p.id, value: p.price });
  }
  /* Standard pixel event: they reached checkout with something to buy. */
  if (r.name === 'checkout' && bag.count()) {
    trackEvent('InitiateCheckout', { value: bag.subtotal() });
  }
  if (r.name === 'track' && r.arg) openTracker(r.arg, r.token);
  if (r.name === 'kitchen') afterKitchenRender();
  if (r.name === 'admin') afterAdminRender(r.arg ?? 'today');

  onScroll();
}

const errorPage = err => `<div class="wrap page"><h1>Something went wrong</h1>
  <p class="err-block">${esc(err?.message ?? 'Please try again.')}</p>
  <a class="btn go" href="/">Back to the shop</a></div>`;

/* -------------------------------------------------------------------------- */
/* Kitchen                                                                    */
/* -------------------------------------------------------------------------- */
let staffSession = null;
let kitchenRoster = [];

function loadKitchen() {
  if (!staffSession) {
    if (!kitchenRoster.length) {
      api
        .staffRoster()
        .then(r => {
          kitchenRoster = r.staff ?? [];
          if (currentRoute.name === 'kitchen' && !staffSession) {
            $('#main').innerHTML = kitchenLoginView(kitchenRoster);
          }
        })
        .catch(() => {});
    }
    return kitchenLoginView(kitchenRoster);
  }
  return '<div class="dark-room"><div class="wrap page"><p class="muted">Loading the board…</p></div></div>';
}

async function afterKitchenRender() {
  if (!staffSession) return;
  resetKitchenClock();
  startKitchenPolling(
    since => api.staffBoard(since),
    board => {
      if (currentRoute.name !== 'kitchen') return;
      rememberBoard(board);
      const known = new Set((board.orders ?? []).map(o => o.id));
      const fresh = board.changed ?? [];
      const hasNew = fresh.some(id => !state.fresh.has(id));
      if (hasNew && soundEnabled()) beep();
      for (const id of fresh) state.fresh.add(id);
      const main = $('#main');
      if (main) main.innerHTML = kitchenBoardView(board);
      afterKitchenRender._board = board;
    },
    err => {
      if (err?.status === 401) {
        staffSession = null;
        stopKitchenPolling();
        toast('Signed out. Enter your PIN again.', 'err');
        render();
      }
    }
  );
}

const kitchenBoard = () => afterKitchenRender._board ?? null;

/* -------------------------------------------------------------------------- */
/* Owner                                                                      */
/* -------------------------------------------------------------------------- */
let ownerTabData = {};
let ownerTab = 'today';

function loadAdmin(tab) {
  ownerTab = tab;
  if (!state.owner) return ownerLoginView();
  const data = ownerTabData[tab];
  return ownerShell(tab, data ? renderOwnerTab(tab, data) : '<p class="muted">Loading…</p>', ownerTabData.today);
}

function renderOwnerTab(tab, data) {
  switch (tab) {
    case 'today':
      return ownerToday(data);
    case 'orders':
      return ownerOrders(data);
    case 'menu':
      return ownerMenu(data);
    case 'delivery':
      return ownerDelivery(data.areas, data.coupons);
    case 'team':
      return ownerTeam(data.staff, data.settings);
    case 'campaign':
      return ownerCampaign(data);
    case 'reviews':
      return ownerReviews(data);
    case 'marketing':
      return ownerMarketing(data, data.settings ?? ownerTabData.settings);
    case 'settings':
      return ownerSettings(data, ownerTabData.today);
    default:
      return ownerToday(ownerTabData.today ?? data);
  }
}

async function afterAdminRender(tab) {
  if (!state.owner) return;
  try {
    const data = await fetchOwnerTab(tab);
    ownerTabData[tab] = data;
    if (currentRoute.name === 'admin' && (currentRoute.arg ?? 'today') === tab) {
      reRenderOwner();
    }
  } catch (err) {
    if (err?.status === 401) {
      state.owner = false;
      toast('Signed out. Enter the owner PIN again.', 'err');
      render();
    }
  }
}

function reRenderOwner() {
  const main = $('#main');
  const tab = ownerTab;
  if (!main) return;
  main.innerHTML = ownerShell(tab, renderOwnerTab(tab, ownerTabData[tab] ?? {}), ownerTabData.today);
}

async function fetchOwnerTab(tab) {
  switch (tab) {
    case 'today':
      return api.adminOverview();
    case 'orders':
      return api.adminOrders();
    case 'menu': {
      const [products, settings] = await Promise.all([api.adminProducts(), api.adminSettings()]);
      return { ...products, settings };
    }
    case 'delivery': {
      const [areas, coupons] = await Promise.all([api.adminAreas(), api.adminCoupons()]);
      return { areas, coupons };
    }
    case 'team': {
      const [staff, settings] = await Promise.all([api.adminStaff(), api.adminSettings()]);
      return { staff, settings };
    }
    case 'campaign':
      return api.adminSettings();
    case 'reviews':
      return api.adminReviews();
    case 'marketing': {
      const [settings, traction] = await Promise.all([api.adminSettings(), api.adminTraction(30)]);
      return { settings, traction };
    }
    case 'settings': {
      const settings = await api.adminSettings();
      return { ...settings };
    }
    default:
      return api.adminOverview();
  }
}

/* -------------------------------------------------------------------------- */
/* Render shortcut                                                            */
/* -------------------------------------------------------------------------- */
function render() {
  const r = currentRoute;
  renderHeader(r);
  const main = $('#main');
  if (!main) return;
  switch (r.name) {
    case 'home':
      main.innerHTML = homeView();
      mountWheel();
      break;
    case 'product':
      main.innerHTML = productView(r.arg);
      break;
    case 'checkout':
      main.innerHTML = checkoutView();
      break;
    case 'track':
      if (!r.arg) main.innerHTML = trackLookupView(state.lookupError ?? '');
      break;
    case 'kitchen':
      main.innerHTML = loadKitchen();
      afterKitchenRender();
      break;
    case 'admin':
      if (!state.owner) main.innerHTML = loadAdmin(r.arg ?? 'today');
      else reRenderOwner();
      break;
    default:
      break;
  }
  renderFooter(r);
  onScroll();
}

/* -------------------------------------------------------------------------- */
/* Plate wheel — the reference physics, unchanged                             */
/* -------------------------------------------------------------------------- */
const wheel = { pos: 0, target: 0, raf: 0 };
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

function placePlates() {
  const el = $('#wheel');
  if (!el) return;
  const W = el.clientWidth;
  const plates = $$('.plate', el);
  const n = plates.length;
  plates.forEach((plate, i) => {
    let d = ((i - wheel.pos) % n + n) % n;
    if (d > n / 2) d -= n;
    const a = Math.PI - d * 1.2;
    const R = 0.42 * W;
    const near = Math.min(Math.abs(d), 1);
    const x = 0.88 * W + R * Math.cos(a) - 0.36 * W;
    const y = 0.5 * W + R * Math.sin(a) - 0.36 * W;
    plate.style.transform = `translate(${x}px,${y}px) scale(${1 - 0.68 * near})`;
    plate.style.opacity = Math.max(0, Math.min(1, (1.6 - Math.abs(d)) * 2));
    plate.style.filter = `brightness(${1 - 0.3 * near})`;
    plate.style.zIndex = String(10 - Math.round(near * 5));
    if (plate.firstElementChild) plate.firstElementChild.style.rotate = `${d * -70}deg`;
  });
}

function spin() {
  cancelAnimationFrame(wheel.raf);
  const step = () => {
    const gap = wheel.target - wheel.pos;
    if (reducedMotion.matches || Math.abs(gap) < 0.002) {
      wheel.pos = wheel.target;
      placePlates();
      return;
    }
    wheel.pos += gap * 0.11;
    placePlates();
    wheel.raf = requestAnimationFrame(step);
  };
  step();
}

function showSlide(target) {
  const list = state.boot?.products ?? [];
  const n = list.length;
  if (!n) return;
  wheel.target = target;
  state.hero = ((Math.round(target) % n) + n) % n;
  state.qty = 1;
  const p = list[state.hero];
  const hero = $('.hero');
  if (hero) hero.style.setProperty('--tone', p.tone);
  const ghost = $('.ghost');
  if (ghost) ghost.textContent = p.short;

  // Re-render just the hero info + pills so focus stays where it was.
  const info = $('#heroInfo');
  if (info) info.innerHTML = heroInfoMarkup(p);
  $$('.dots button').forEach((b, i) => b.setAttribute('aria-current', String(i === state.hero)));
  $$('.flavour-pills button').forEach((b, i) => b.setAttribute('aria-pressed', String(i === state.hero)));
  rimPlates();
  spin();
}

function rimPlates() {
  const el = $('#wheel');
  if (!el) placePlates();
  else placePlates();
}

function heroInfoMarkup(p) {
  const available = p.available
    ? btn('add', 'Add to bag', 'go', p.id)
    : btn('add', p.soldOut ? 'Sold out today' : 'Coming soon', 'go', p.id, 'disabled');
  return `<div class="info">
    <h1 aria-live="polite"><span class="swap">${esc(p.name)}</span></h1>
    <p class="price">${ksh(p.price)}</p>
    <p>${esc(p.description)} 800&nbsp;g pack.</p>
    <div class="f"><label for="i-note-${esc(p.id)}">Special instructions</label>
      <input id="i-note-${esc(p.id)}" data-bind="note-${esc(p.id)}" value="${esc(state.drafts[`note-${p.id}`] ?? '')}" placeholder="Anything the kitchen should know?" maxlength="120"></div>
    <div class="row">
      <div class="qty" role="group" aria-label="Quantity">
        <button type="button" data-act="qty" data-arg="${esc(p.id)}|-1" aria-label="One fewer">−</button>
        <output aria-live="polite">${state.qty}</output>
        <button type="button" data-act="qty" data-arg="${esc(p.id)}|1" aria-label="One more">+</button>
      </div>
      ${available}
      <a class="btn line" href="/product/${esc(p.id)}">View pack</a>
    </div>
  </div>`;
}

function mountWheel() {
  const el = $('#wheel');
  if (!el) return;
  const n = state.boot?.products?.length ?? 0;
  wheel.pos = wheel.target = state.hero;
  placePlates();
  let start = null;

  el.onpointerdown = e => {
    cancelAnimationFrame(wheel.raf);
    start = { x: e.clientX, pos: wheel.pos };
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
  };
  el.onpointermove = e => {
    if (!start) return;
    wheel.pos = start.pos - (e.clientX - start.x) / (el.clientWidth * 0.5);
    placePlates();
  };
  el.onpointerup = el.onpointercancel = e => {
    if (!start) return;
    const dx = e.clientX - start.x;
    el.classList.remove('dragging');
    let to =
      Math.abs(dx) > 40
        ? Math.round(start.pos) - Math.sign(dx) * Math.max(1, Math.round(Math.abs(dx) / (el.clientWidth * 0.5)))
        : Math.round(start.pos);
    if (Math.abs(dx) < 6 && n > 1) {
      const box = el.getBoundingClientRect();
      if (e.clientX - box.left > box.width * 0.74) to += e.clientY - box.top > box.height / 2 ? 1 : -1;
    }
    start = null;
    showSlide(to);
  };
  el.onkeydown = e => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      showSlide(wheel.target + (e.key === 'ArrowRight' ? 1 : -1));
    }
  };
}

/* -------------------------------------------------------------------------- */
/* Tracker                                                                    */
/* -------------------------------------------------------------------------- */
let trackedOrder = null;

async function openTracker(id, token) {
  const capability = access.get(id) ?? (token ? { token } : null);
  if (capability?.token && !access.get(id)) access.grant(id, capability.token, capability.phone);
  const main = $('#main');

  const draw = data => {
    trackedOrder = data.order;
    if (currentRoute.name !== 'track') return;
    main.innerHTML = trackerView(data.order, { token: capability?.token });
  };

  try {
    const data = await api.getOrder(id, capability ?? {});
    draw(data);
    startPolling(
      id,
      async () => {
        const next = await api.getOrder(id, access.get(id) ?? capability ?? {});
        if (next.order.status !== trackedOrder?.status) {
          draw(next);
          if (next.order.status === 3) toast('Payment confirmed. Thank you!');
          if (next.order.status === 4) toast('Your rider is on the way.');
        }
        return next;
      },
      () => {}
    );
  } catch (err) {
    stopPolling();
    if (err.status === 403 || err.status === 404) {
      state.lookupError = 'We need to check it is your order. Enter the phone number you ordered with.';
      state.lookupId = id;
      currentRoute = { name: 'track', arg: '', path: '/track' };
      history.replaceState({}, '', '/track');
      main.innerHTML = trackLookupView(state.lookupError);
      if (state.drafts['t-id'] === undefined) state.drafts['t-id'] = id;
      return;
    }
    main.innerHTML = errorPage(err);
  }
}

/* -------------------------------------------------------------------------- */
/* Actions                                                                    */
/* -------------------------------------------------------------------------- */
const ACT = {
  menu: (_, el) => {
    const nav = $('#nav');
    if (!nav) return;
    const open = nav.classList.toggle('open');
    el.setAttribute('aria-expanded', String(open));
  },
  theme: () => toggleTheme(currentRoute),
  search: showSearch,
  bag: showBag,
  close: closeDialog,

  /* demo bar */
  'demo-toggle': () => {
    setDemoCollapsed(!$('#demoBar')?.classList.contains('collapsed'));
    renderDemoBar(currentRoute);
  },
  'demo-reset': () => {
    openDialog(
      'mid',
      `<h2 style="font-size:30px">Reset demo data?</h2>
       <p style="margin-block:14px 22px">Orders, staff edits, delivery fees, coupons and the campaign go back to the starting examples. Nothing real is touched.</p>
       <div class="row">${btn('demo-reset-yes', 'Reset demo data')}${btn('close', 'Keep my changes', 'line')}</div>`,
      'Reset demo data'
    );
  },
  'demo-reset-yes': async () => {
    try {
      const res = await api.demoReset();
      state.boot = await api.bootstrap();
      bag.replace([{ id: 'cheese', qty: 1, note: '' }]);
      access.clear();
      closeDialog();
      toast(res.message ?? 'Demo data reset.');
      go('/');
    } catch (err) {
      toast(err.message, 'err');
    }
  },

  /* hero */
  turn: arg => showSlide(wheel.target + Number(arg)),
  slide: arg => {
    const n = state.boot?.products?.length ?? 1;
    let delta = Number(arg) - state.hero;
    if (delta > n / 2) delta -= n;
    if (delta < -n / 2) delta += n;
    showSlide(wheel.target + delta);
  },
  qty: arg => {
    const [, delta] = arg.split('|');
    state.qty = Math.max(1, Math.min(20, state.qty + Number(delta)));
    $$('.hero .qty output').forEach(o => (o.textContent = String(state.qty)));
  },
  add: id => {
    if (bag.add(id, state.qty, val(`note-${id}`))) {
      state.qty = 1;
      delete state.drafts[`note-${id}`];
      bumpBag();
      showBag();
      trackEvent('AddToCart', { contentId: id, value: bag.subtotal() });
    }
  },
  pick: id => {
    if (bag.add(id, state.who ?? 1)) {
      bumpBag();
      showBag();
      trackEvent('AddToCart', { contentId: id, value: bag.subtotal() });
    }
  },
  choose: () => {
    document.getElementById('choose')?.scrollIntoView();
    $('[data-act=who]')?.focus({ preventScroll: true });
  },
  who: arg => {
    state.who = Number(arg);
    render();
  },
  heat: arg => {
    state.heat = arg;
    render();
  },

  /* bag */
  line: arg => {
    const [index, delta] = arg.split('|');
    const line = bag.lines[Number(index)];
    if (!line) return;
    bag.setQty(Number(index), line.qty + Number(delta));
    bagChanged();
  },
  remove: index => {
    bag.remove(Number(index));
    bagChanged();
  },

  /* checkout */
  forget: () => {
    me.forget();
    Object.keys(state.drafts)
      .filter(k => k.startsWith('c-'))
      .forEach(k => delete state.drafts[k]);
    state.errors = {};
    render();
    toast('Saved details cleared.');
  },

  /* tracking */
  prompt: async id => {
    try {
      await api.sendPrompt(id, access.get(id));
      state.boot.paystackLive ? toast('Prompt sent. Check your phone.') : toast('Prompt sent to your phone.');
      await refreshTracker(id);
    } catch (err) {
      toast(err.message, 'err');
    }
  },
  pay: async id => {
    const button = $('[data-act=pay]');
    if (button) button.disabled = true;
    try {
      const res = await api.pay(id, access.get(id));
      toast(res.message ?? 'Prompt sent. Check your phone.');
      await refreshTracker(id);
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      if (button) button.disabled = false;
    }
  },
  'pay-verify': async id => {
    try {
      const res = await api.payVerify(id, access.get(id));
      if (res.verified) {
        toast('Payment confirmed. Thank you!');
      } else {
        toast(res.message ?? 'M-Pesa has not confirmed yet. Give it a few seconds.', 'err');
      }
      await refreshTracker(id);
    } catch (err) {
      toast(err.message, 'err');
    }
  },
  approve: async id => {
    try {
      await api.demoApprove(id, access.get(id));
      toast('Payment confirmed (demo).');
      await refreshTracker(id);
    } catch (err) {
      toast(err.message, 'err');
    }
  },
  timeout: () => toast('The prompt timed out. Nothing was charged. Send it again when ready.'),
  support: () => {
    const s = state.boot.settings;
    openDialog(
      'mid',
      `<div class="row between"><h2 style="font-size:32px">Get help</h2>
         <button class="icon" data-act="close" aria-label="Close">${icon('close')}</button></div>
       <p style="margin-block:12px 20px">Send us your order number and we’ll check on it.</p>
       <div class="row">
         ${s.whatsapp ? `<a class="btn go" target="_blank" rel="noopener" href="https://wa.me/254${esc(String(s.whatsapp).slice(1))}">WhatsApp ${esc(s.whatsapp)}</a>` : ''}
         ${s.phone ? `<a class="btn line" href="tel:${esc(s.phone)}">Call ${esc(s.phone)}</a>` : ''}
       </div>`,
      'Support'
    );
  },
  reorder: async id => {
    const order = trackedOrder;
    if (!order) return;
    bag.clear();
    let missed = 0;
    for (const item of order.items) {
      if (!bag.add(item.id, item.qty, item.note)) missed++;
    }
    go('/checkout');
    if (missed) toast('Some items are sold out and were left off.', 'err');
  },

  /* kitchen */
  'kitchen-sound': () => {
    setSound(!soundEnabled());
    if (soundEnabled()) beep();
    const board = kitchenBoard();
    if (board) $('#main').innerHTML = kitchenBoardView(board);
  },
  'kitchen-print': () => window.print(),
  'kitchen-signout': async () => {
    await api.staffLogout().catch(() => {});
    staffSession = null;
    stopKitchenPolling();
    resetKitchenClock();
    render();
    toast('Signed out.');
  },
  'kitchen-advance': async arg => {
    const [id, to, ...rest] = arg.split('|');
    const extra = {};
    if (Number(to) === 4) {
      extra.riderName = val(`rn-${id}`);
      extra.riderPhone = val(`rp-${id}`);
    }
    try {
      const res = await api.staffAdvance(id, Number(to), extra);
      toast(res.message ?? 'Ticket moved.');
      state.fresh.delete(id);
      delete state.drafts[`rn-${id}`];
      delete state.drafts[`rp-${id}`];
      state.errors = {};
      await refreshKitchen();
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      const board = kitchenBoard();
      if (board) $('#main').innerHTML = kitchenBoardView(board);
      focusFirstError();
    }
  },

  /* owner */
  'owner-refresh': () => afterAdminRender(currentRoute.arg ?? 'today'),
  'owner-signout': async () => {
    await api.adminLogout().catch(() => {});
    state.owner = false;
    ownerTabData = {};
    render();
    toast('Signed out.');
  },
  'owner-stock': async id => {
    const product = (ownerTabData.menu?.products ?? []).find(p => p.id === id);
    if (!product) return;
    await api.adminStock(id, product.stock !== 1);
    await afterAdminRender('menu');
    toast('Stock updated.');
  },
  'owner-meat': async meat => {
    const live = !(state.meats?.[meat] ?? state.boot.meats[meat]);
    await api.adminMeat(meat, live);
    state.boot = await api.bootstrap();
    state.meats = { ...state.boot.meats };
    await afterAdminRender('menu');
    toast(`${meat} is now ${live ? 'live' : 'coming soon'}.`);
  },
  'owner-delete-product': async id => {
    openDialog(
      'mid',
      `<h2 style="font-size:30px">Delete this product?</h2>
       <p style="margin-block:14px 22px">It disappears from the shop immediately. Past orders keep their copy of the name and price.</p>
       <div class="row">${btn('owner-delete-product-yes', 'Delete product', 'go', id)}${btn('close', 'Keep it', 'line')}</div>`,
      'Delete product'
    );
  },
  'owner-delete-product-yes': async id => {
    await api.adminDeleteProduct(id);
    closeDialog();
    state.boot = await api.bootstrap();
    await afterAdminRender('menu');
    toast('Product deleted.');
  },
  'owner-delete-area': async id => {
    await api.adminDeleteArea(id);
    await afterAdminRender('delivery');
    toast('Area removed.');
  },
  'owner-coupon': async id => {
    const coupon = (ownerTabData.delivery?.coupons?.coupons ?? []).find(c => c.id === Number(id));
    await api.adminUpdateCoupon(Number(id), { active: coupon?.active !== 1 });
    await afterAdminRender('delivery');
  },
  'owner-delete-coupon': async id => {
    await api.adminDeleteCoupon(Number(id));
    await afterAdminRender('delivery');
    toast('Coupon deleted.');
  },
  'owner-staff-pause': async id => {
    const person = (ownerTabData.team?.staff?.staff ?? []).find(s => s.id === id);
    await api.adminUpdateStaff(id, { active: person?.active !== 1 });
    await afterAdminRender('team');
  },
  'owner-staff-pin': id => {
    openDialog(
      'mid',
      `<h2 style="font-size:30px">Set a new PIN</h2>
       <form class="stack" data-form="staffpin" data-id="${esc(id)}" novalidate style="align-items:stretch;margin-top:14px">
         <div class="f"><label for="i-newpin">New 4-digit PIN</label>
           <input id="i-newpin" data-bind="newpin" inputmode="numeric" maxlength="4" autocomplete="off"></div>
         <div class="row">${btn('owner-pin-save', 'Save PIN', 'go', id)}${btn('close', 'Cancel', 'line')}</div>
       </form>`,
      'Set a new PIN'
    );
  },
  'owner-pin-save': id => {
    // the form handler does the work; this exists for keyboard users
    document.querySelector('[data-form=staffpin]')?.requestSubmit();
  },
  'owner-staff-revoke': id => {
    const person = (ownerTabData.team?.staff?.staff ?? []).find(s => s.id === id);
    openDialog(
      'mid',
      `<h2 style="font-size:30px">Revoke ${esc(person?.name ?? 'this login')}?</h2>
       <p style="margin-block:14px 22px">Their PIN stops working straight away. Past actions stay in the audit log.</p>
       <div class="row">${btn('owner-staff-revoke-yes', 'Revoke login', 'go', id)}${btn('close', 'Keep login', 'line')}</div>`,
      'Revoke login'
    );
  },
  'owner-staff-revoke-yes': async id => {
    await api.adminRevokeStaff(id);
    closeDialog();
    await afterAdminRender('team');
    toast('Login revoked.');
  },
  'owner-offline': async () => {
    const offline = !(ownerTabData.team?.settings?.offline === true);
    await api.adminSaveSettings({ offline });
    state.boot = await api.bootstrap();
    await afterAdminRender('team');
    toast(`Offline receipts ${offline ? 'allowed' : 'switched off'}.`);
  },
  'owner-campaign': async key => {
    await api.adminSaveSettings({ campaign: key });
    state.boot = await api.bootstrap();
    renderBanner(currentRoute.name === 'home');
    renderHeader(currentRoute);
    await afterAdminRender('campaign');
    renderBanner(currentRoute.name === 'home');
    toast('Storefront theme updated for every visitor.');
  },
  'owner-csv': async () => {
    const csv = await api.adminOrdersCSV();
    download('perfectbite-leads.csv', csv);
  },
  'owner-reset-demo': () => ACT['demo-reset'](),

  /* ---- reviews moderation ---- */
  'review-approve': async id => {
    await api.adminReviewModerate(id, 'approve');
    await refreshPublicData();
    await afterAdminRender('reviews');
    toast('Published. It is on the home page now.');
  },
  'review-hide': async id => {
    await api.adminReviewModerate(id, 'hide');
    await refreshPublicData();
    await afterAdminRender('reviews');
    toast('Hidden from the site. The record is kept.');
  },
  'review-delete': id => {
    openDialog(
      'mid',
      `<h2 style="font-size:28px">Delete this review?</h2>
       <p class="muted">It disappears for good. Hiding keeps the record instead.</p>
       <form class="stack" data-form="reviewdelete" data-id="${esc(id)}" novalidate>
         <div class="row"><button class="btn go">Delete it</button>
         <button type="button" class="btn line" data-act="close">Cancel</button></div>
       </form>`
    );
  },

  'traction-refresh': async () => {
    await afterAdminRender('marketing');
    toast('Refreshed.');
  },
  'owner-receipt': id => {
    openDialog(
      'mid',
      `<h2 style="font-size:30px">Record an M-Pesa payment</h2>
       <form class="stack" data-form="ownerreceipt" data-id="${esc(id)}" novalidate style="align-items:stretch;margin-top:14px">
         <div class="f"><label for="i-or">M-Pesa receipt code for ${esc(id)}</label>
           <input id="i-or" data-bind="or-receipt" placeholder="e.g. SFK4X9QW12" autocapitalize="characters" autocomplete="off"></div>
         <p class="muted small">The code is checked for uniqueness: one receipt can only ever pay for one order.</p>
         <div class="row"><button class="btn go">Record payment</button>${btn('close', 'Cancel', 'line')}</div>
       </form>`,
      'Record M-Pesa payment'
    );
  },
  'owner-dispatch': id => {
    openDialog(
      'mid',
      `<h2 style="font-size:30px">Hand ${esc(id)} to a rider</h2>
       <form class="stack" data-form="ownerrider" data-id="${esc(id)}" novalidate style="align-items:stretch;margin-top:14px">
         <div class="f"><label for="i-rd">Rider name</label><input id="i-rd" data-bind="or-rider-name" autocomplete="off"></div>
         <div class="f"><label for="i-rp">Rider phone</label><input id="i-rp" data-bind="or-rider-phone" inputmode="tel" placeholder="07XX XXX XXX" autocomplete="off"></div>
         <div class="row"><button class="btn go">Hand to rider</button>${btn('close', 'Cancel', 'line')}</div>
       </form>`,
      'Hand to rider'
    );
  },
  'owner-advance': async arg => {
    const [id, to] = arg.split('|');
    await api.adminOrders(); // keep the tab warm
    await fetch(`/api/admin/orders/${encodeURIComponent(id)}/advance`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ to: Number(to) })
    });
    await afterAdminRender('orders');
    toast('Order moved.');
  }
};

function bumpBag() {
  renderHeader(currentRoute);
  $('#bagBtn')?.classList.add('bump');
}

function bagChanged() {
  renderHeader(currentRoute);
  if ($('#dialog')?.open) showBag();
  if (currentRoute.name === 'checkout') render();
}

function showBag() {
  openDialog('side', bagDialog(), 'Your bag');
}

function showSearch() {
  openDialog(
    'mid',
    `<div class="row between"><h2 style="font-size:32px">Search</h2>
       <button class="icon" data-act="close" aria-label="Close search">${icon('close')}</button></div>
     <div class="f" style="margin-top:14px"><label for="q">Flavour or meat</label>
       <input id="q" type="search" autocomplete="off" placeholder="cheese, chilli, pork…"></div>
     <div id="results" aria-live="polite">${searchResults('')}</div>`,
    'Search'
  );
  setTimeout(() => $('#q')?.focus(), 30);
}

function focusFirstError() {
  const first = Object.keys(state.errors)[0];
  if (first) document.getElementById(`i-${first}`)?.focus();
}

async function refreshTracker(id) {
  try {
    const data = await api.getOrder(id, access.get(id) ?? {});
    trackedOrder = data.order;
    if (currentRoute.name === 'track' && $('#main')) {
      $('#main').innerHTML = trackerView(data.order);
    }
  } catch {
    /* polling will retry */
  }
}

async function refreshKitchen() {
  const board = await api.staffBoard(0);
  rememberBoard(board);
  if (currentRoute.name === 'kitchen') $('#main').innerHTML = kitchenBoardView(board);
}

/* -------------------------------------------------------------------------- */
/* Forms                                                                      */
/* -------------------------------------------------------------------------- */
const FORM = {
  async marketing(form) {
    form.querySelectorAll('button').forEach(b => (b.disabled = true));
    try {
      await api.adminSaveSettings({
        ga4Id: val('m-ga4_id', ''),
        metaPixelId: val('m-meta_pixel_id', ''),
        tiktokPixelId: val('m-tiktok_pixel_id', ''),
        googleReviewUrl: val('m-google_maps_review_url', '')
      });
      await refreshPublicData();
      await afterAdminRender('marketing');
      toast('Marketing settings saved.');
    } catch (err) {
      form.querySelectorAll('button').forEach(b => (b.disabled = false));
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      throw err;
    }
  },
  async reviewdelete(form) {
    await api.adminReviewModerate(form.dataset.id, 'delete');
    closeDialog();
    await refreshPublicData();
    await afterAdminRender('reviews');
    toast('Deleted.');
  },
  review(form) {
    return ACT.submitReview(form);
  },
  async order(form) {
    const { errors, customer, phone } = validateOrder();
    state.errors = Object.fromEntries(Object.entries(errors).map(([k, v]) => [k, v]));
    if (Object.keys(errors).length) {
      render();
      focusFirstError();
      return;
    }
    const button = form.querySelector('[form=orderForm], button');
    form.querySelectorAll('button').forEach(b => (b.disabled = true));
    const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

    try {
      const res = await api.createOrder(orderPayload(customer, phone), requestId);
      const order = res.order;
      /* Purchase fires with the server's total, never the browser's estimate. */
      trackEvent('Purchase', {
        transactionId: order.id,
        value: order.total,
        contentId: bag.payload()[0]?.id
      });
      access.grant(order.id, order.trackingToken, phone);
      state.lastOrder = order;
      if (customer['c-save'] !== false && customer['c-save'] !== 'false') {
        me.save({
          name: customer['c-name'],
          phone,
          county: customer['c-county'],
          constituency: customer['c-constituency'],
          area: customer['c-area'],
          street: customer['c-street'],
          landmark: customer['c-landmark'],
          rider: customer['c-rider']
        });
      } else {
        me.forget();
      }
      bag.clear();
      state.coupon = { code: '', pct: 0, discount: 0 };
      Object.keys(state.drafts)
        .filter(k => k.startsWith('c-') || k.startsWith('note-') || k === 'coupon')
        .forEach(k => (state.drafts[k] = ''));
      state.errors = {};
      go(`/track/${order.id}?t=${encodeURIComponent(order.trackingToken)}`);
      toast('Order placed. We’ll cook it fresh and ask for M-Pesa when it’s ready.');
    } catch (err) {
      form.querySelectorAll('button').forEach(b => (b.disabled = false));
      if (err instanceof ApiError && Object.keys(err.fields ?? {}).length) {
        state.errors = err.fields;
        render();
        focusFirstError();
      }
      toast(err.message, 'err');
    }
  },

  async lookup() {
    const phone = normalisePhone(val('t-phone'));
    const id = normaliseOrderId(val('t-id', state.lookupId ?? ''));
    state.errors = {};
    state.lookupError = '';
    if (!phone) state.errors['t-phone'] = 'Enter the phone number you ordered with.';
    if (!id) state.errors['t-id'] = 'Enter your order number.';
    if (Object.keys(state.errors).length) {
      $('#main').innerHTML = trackLookupView();
      focusFirstError();
      return;
    }
    try {
      const res = await api.lookupOrder(id, phone);
      access.grant(res.order.id, res.trackingToken, phone);
      delete state.drafts['t-phone'];
      delete state.drafts['t-id'];
      go(`/track/${res.order.id}?t=${encodeURIComponent(res.trackingToken)}`);
    } catch (err) {
      state.errors = err.fields ?? { 't-id': err.message };
      state.lookupError = Object.keys(err.fields ?? {}).length ? '' : err.message;
      $('#main').innerHTML = trackLookupView();
      focusFirstError();
    }
  },

  /**
   * The tracker's star picker. Kept in state so a re-render (the tracker polls
   * every 4s) does not throw away the rating someone just tapped.
   */
  rate: arg => {
    state.rating = Number(arg) || 0;
    $$('.stars-picker .seg button').forEach(b => {
      b.setAttribute('aria-pressed', String(b.dataset.arg === String(state.rating)));
    });
  },

  /**
   * Submit a review for a delivered order. The server enforces all three rules
   * (delivered, capability held, one per order); this only surfaces the result.
   */
  async submitReview(form) {
    const id = form.dataset.id;
    const body = val('r-body', '').trim();
    state.errors = {};
    if (!state.rating) {
      state.errors['r-rating'] = 'Tap a star rating first.';
      render();
      focusFirstError();
      return;
    }
    if (!body) {
      state.errors['r-body'] = 'Add a line about your order.';
      render();
      focusFirstError();
      return;
    }
    try {
      await api.reviewOrder(id, access.get(id), { rating: state.rating, body });
      state.reviewed = { ...(state.reviewed ?? {}), [id]: true };
      state.rating = 0;
      delete state.drafts['r-body'];
      toast('Thank you. Your review is with the owner for approval.');
      render();
    } catch (err) {
      state.errors = err.fields ?? { 'r-body': err.message };
      render();
      focusFirstError();
    }
  },

  async lead() {
    /*
     * The same form is also a plain HTML form (see the server-rendered #meats),
     * so the no-JS path posts exactly what this path posts: the digits as typed.
     * The server is the single place that normalises them, and this check uses
     * the same helper so the two cannot disagree about what a valid number is.
     */
    const phone = val('lead').replace(/[\s\-().]/g, '');
    if (!normalisePhone(phone)) {
      state.errors = { lead: 'Enter a Kenyan number, like 07XX XXX XXX.' };
      render();
      focusFirstError();
      return;
    }
    try {
      const res = await api.lead(phone, val('lead-meat', ''));
      delete state.drafts.lead;
      state.errors = {};
      toast(res.message ?? 'You’re on the list.');
      render();
    } catch (err) {
      state.errors = err.fields ?? { lead: err.message };
      render();
    }
  },

  async coupon() {
    const code = val('coupon');
    if (!code) {
      state.errors = { coupon: 'Enter a code.' };
      render();
      return;
    }
    try {
      const res = await api.verifyCoupon(code, bag.payload());
      if (!res.valid) {
        state.coupon = { code: '', pct: 0, discount: 0 };
        state.errors = { coupon: res.error };
        render();
        return;
      }
      state.coupon = { code: res.code, pct: res.pct, discount: res.discount };
      state.errors = {};
      render();
      toast(`${res.code} applied: ${res.pct}% off.`);
    } catch (err) {
      state.errors = err.fields ?? { coupon: err.message };
      render();
    }
  },

  async staff(form) {
    const staffId = val('s-who', kitchenRoster[0]?.id ?? '');
    const pin = val('s-pin');
    try {
      const res = await api.staffLogin(staffId, pin);
      staffSession = res.staff;
      state.errors = {};
      delete state.drafts['s-pin'];
      render();
      toast(`Signed in as ${res.staff.name}.`);
    } catch (err) {
      state.errors = err.fields ?? { 's-pin': err.message };
      $('#main').innerHTML = kitchenLoginView(kitchenRoster, err.message);
      focusFirstError();
    }
  },

  async owner() {
    try {
      await api.adminLogin(val('o-pin'));
      state.owner = true;
      state.errors = {};
      delete state.drafts['o-pin'];
      render();
      afterAdminRender(currentRoute.arg ?? 'today');
    } catch (err) {
      state.errors = err.fields ?? { 'o-pin': err.message };
      $('#main').innerHTML = ownerLoginView(err.message);
      focusFirstError();
    }
  },

  async offline(form) {
    const id = form.dataset.id;
    try {
      await api.staffReceipt(id, val(`r-${id}`));
      delete state.drafts[`r-${id}`];
      state.errors = {};
      toast('Payment recorded.');
      await refreshKitchen();
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      focusFirstError();
    }
  },

  async rider(form) {
    const id = form.dataset.id;
    try {
      await api.staffAdvance(id, 4, { riderName: val(`rn-${id}`), riderPhone: val(`rp-${id}`) });
      delete state.drafts[`rn-${id}`];
      delete state.drafts[`rp-${id}`];
      state.errors = {};
      toast('Handed to rider.');
      await refreshKitchen();
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      focusFirstError();
    }
  },

  async product(form) {
    const id = form.dataset.id;
    try {
      await api.adminSaveProduct(id, {
        name: val(`pn-${id}`),
        price: Number(val(`pp-${id}`)),
        description: val(`pd-${id}`),
        meat: (ownerTabData.menu?.products ?? []).find(p => p.id === id)?.meat ?? 'Pork',
        stock: (ownerTabData.menu?.products ?? []).find(p => p.id === id)?.stock === 1
      });
      toast('Product saved.');
      await afterAdminRender('menu');
      state.boot = await api.bootstrap();
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      const main = $('#main');
      if (main && state.owner) reRenderOwner();
      focusFirstError();
    }
  },

  async newproduct() {
    try {
      await api.adminSaveProduct(null, {
        name: val('np-name'),
        price: Number(val('np-price')),
        description: val('np-desc'),
        meat: val('np-meat', 'Pork')
      });
      ['np-name', 'np-price', 'np-desc'].forEach(k => delete state.drafts[k]);
      toast('Product added.');
      state.boot = await api.bootstrap();
      await afterAdminRender('menu');
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      reRenderOwner();
      focusFirstError();
    }
  },

  async videos() {
    try {
      await api.adminSaveSettings({ videos: { grill: val('v-grill'), pan: val('v-pan'), bake: val('v-bake') } });
      state.boot = await api.bootstrap();
      toast('Video links saved.');
      await afterAdminRender('menu');
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      reRenderOwner();
      focusFirstError();
    }
  },

  async area(form) {
    const id = Number(form.dataset.id);
    try {
      await api.adminUpdateArea(id, Number(val(`af-${id}`)));
      toast('Fee saved.');
      await afterAdminRender('delivery');
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      focusFirstError();
    }
  },

  async newarea() {
    try {
      await api.adminCreateArea(val('na-name'), Number(val('na-fee')), val('na-kind', 'rider'));
      delete state.drafts['na-name'];
      delete state.drafts['na-fee'];
      toast('Area added.');
      await afterAdminRender('delivery');
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      reRenderOwner();
      focusFirstError();
    }
  },

  async newcoupon() {
    try {
      const max = val('nc-max');
      await api.adminCreateCoupon(val('nc-code'), Number(val('nc-pct')), max ? Number(max) : undefined);
      delete state.drafts['nc-code'];
      delete state.drafts['nc-pct'];
      delete state.drafts['nc-max'];
      toast('Coupon created.');
      await afterAdminRender('delivery');
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      reRenderOwner();
      focusFirstError();
    }
  },

  async newstaff() {
    try {
      await api.adminCreateStaff(val('ns-name'), val('ns-role', 'Kitchen'), val('ns-pin'));
      delete state.drafts['ns-name'];
      delete state.drafts['ns-pin'];
      toast('Login created.');
      await afterAdminRender('team');
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      reRenderOwner();
      focusFirstError();
    }
  },

  async staffpin(form) {
    const id = form.dataset.id;
    try {
      await api.adminUpdateStaff(id, { pin: val('newpin') });
      delete state.drafts.newpin;
      closeDialog();
      toast('PIN updated.');
      await afterAdminRender('team');
    } catch (err) {
      toast(err.message, 'err');
    }
  },

  async contact() {
    try {
      await api.adminSaveSettings({ whatsapp: val('k-whatsapp'), phone: val('k-phone') });
      state.boot = await api.bootstrap();
      toast('Contact details saved.');
      renderFooter(currentRoute);
      await afterAdminRender('settings');
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      focusFirstError();
    }
  },

  async campaign() {
    try {
      await api.adminSaveSettings({ campaignHeadline: val('campaign-headline') });
      state.boot = await api.bootstrap();
      renderBanner(currentRoute.name === 'home');
      toast('Headline saved.');
      await afterAdminRender('campaign');
    } catch (err) {
      toast(err.message, 'err');
    }
  },

  async ownerreceipt(form) {
    const id = form.dataset.id;
    try {
      await api.adminOrders();
      const res = await fetch(`/api/admin/orders/${encodeURIComponent(id)}/receipt`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ receipt: val('or-receipt') })
      });
      const data = await res.json();
      if (!res.ok || data.ok === false) throw new ApiError(data.error ?? 'Could not record it.', res.status, data.code, data.fields);
      delete state.drafts['or-receipt'];
      closeDialog();
      toast('Payment recorded.');
      await afterAdminRender('orders');
      await afterAdminRender('today');
    } catch (err) {
      toast(err.message, 'err');
    }
  },

  async ownerrider(form) {
    const id = form.dataset.id;
    try {
      const res = await fetch(`/api/admin/orders/${encodeURIComponent(id)}/advance`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ to: 4, riderName: val('or-rider-name'), riderPhone: val('or-rider-phone') })
      });
      const data = await res.json();
      if (!res.ok || data.ok === false) throw new ApiError(data.error ?? 'Could not dispatch it.', res.status, data.code, data.fields);
      delete state.drafts['or-rider-name'];
      delete state.drafts['or-rider-phone'];
      closeDialog();
      toast('Handed to rider.');
      await afterAdminRender('orders');
    } catch (err) {
      toast(err.message, 'err');
    }
  }
};

/* -------------------------------------------------------------------------- */
/* Wiring                                                                     */
/* -------------------------------------------------------------------------- */
document.addEventListener('click', e => {
  if (e.target.id === 'dialog') {
    closeDialog();
    return;
  }
  const skip = e.target.closest('.skip');
  if (skip) {
    e.preventDefault();
    document.getElementById('main')?.focus();
    return;
  }
  const el = e.target.closest('[data-act]');
  if (el && !el.disabled) {
    const fn = ACT[el.dataset.act];
    if (fn) {
      e.preventDefault();
      Promise.resolve(fn(el.dataset.arg, el)).catch(err => toast(err.message ?? 'Something went wrong.', 'err'));
    }
  }
});

document.addEventListener('submit', e => {
  e.preventDefault();
  const form = e.target;
  const fn = FORM[form.dataset.form];
  if (fn) Promise.resolve(fn(form)).catch(err => toast(err.message ?? 'Something went wrong.', 'err'));
});

document.addEventListener('input', e => {
  if (e.target.id === 'q') {
    const results = $('#results');
    if (results) results.innerHTML = searchResults(e.target.value);
    return;
  }
  const key = e.target.dataset.bind;
  if (!key) return;
  if (e.target.type === 'checkbox') state.drafts[key] = e.target.checked;
  else if (e.target.type !== 'file') state.drafts[key] = e.target.value;
});

document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.photo) return readPhoto(t);
  if (t.dataset.bind) state.drafts[t.dataset.bind] = t.type === 'checkbox' ? t.checked : t.value;
  if (t.dataset.bind === 'c-county') {
    state.drafts['c-constituency'] = '';
    state.drafts['c-area'] = '';
  }
  if (t.hasAttribute('data-rerender')) render();
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') $('#nav')?.classList.remove('open');
});

async function readPhoto(input) {
  const file = input.files?.[0];
  if (!file) return;
  if (file.size > 8_000_000) return toast('That photo is too large. Use one under 8 MB.', 'err');
  const url = URL.createObjectURL(file);
  try {
    const dataUrl = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const side = Math.min(img.width, img.height);
        const size = Math.min(900, side);
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        canvas.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
        resolve(canvas.toDataURL('image/jpeg', 0.84));
      };
      img.onerror = () => reject(new Error('That file isn’t a readable image.'));
      img.src = url;
    });
    await api.adminUploadMedia(dataUrl, input.dataset.photo);
    state.boot = await api.bootstrap();
    toast('Photo updated.');
    await afterAdminRender('menu');
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    URL.revokeObjectURL(url);
  }
}

installLinkHandler(() => {}, () => {
  closeDialog();
  $('#nav')?.classList.remove('open');
});

window.addEventListener('popstate', () => navigate());

let scrollFrame = 0;
window.addEventListener(
  'scroll',
  () => {
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      onScroll();
    });
  },
  { passive: true }
);

window.addEventListener('resize', () => {
  if (currentRoute.name === 'home') placePlates();
});

on('bag', () => renderHeader(currentRoute));

window.addEventListener('online', () => {
  state.offline = false;
  toast('Back online.');
});
window.addEventListener('offline', () => {
  state.offline = true;
  toast('You’re offline. Orders need a connection.', 'err');
});

/* Legacy hash links → clean paths (nothing breaks) */
(function migrateHash() {
  if (!location.hash) return;
  const path = hashToPath(location.hash);
  if (!path) {
    history.replaceState({}, '', '/');
    return;
  }
  history.replaceState({}, '', path);
})();

boot();
