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
  ksh,
  normalisePhone,
  normaliseOrderId,
} from './store.js';
import {
  $,
  $$,
  esc,
  icon,
  btn,
  val,
  toast,
  openDialog,
  closeDialog,
  beep,
} from './ui.js';
import { GEO } from './geo.js';
import { parseLocation, hashToPath, go, installLinkHandler, TITLES } from './router.js';
import {
  renderHeader,
  renderFooter,
  renderBanner,
  renderDemoBar,
  toggleTheme,
  onScroll,
  setDemoCollapsed,
} from './views/chrome.js';
import {
  chooser,
  heroInfo,
  productView,
  aboutView,
  faqView,
  contactView,
  notFound,
} from './views/home.js';
import { heroPackCta, landingView, orderView } from './views/marketing.js';
import { LANDING_PAGES } from './seo-copy.js';
import {
  captureSource,
  loadPixels,
  setBoot,
  trackEvent,
  trackVerifiedPurchaseOnce,
} from './track-analytics.js';
import {
  bagDialog,
  searchResults,
  checkoutView,
  validateOrder,
  orderPayload,
} from './views/shop.js';
import { trackLookupView, trackerView, startPolling, stopPolling } from './views/track.js';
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
  rememberBoard,
} from './views/staff.js';
import {
  ownerToday,
  ownerOrders,
  ownerOrderDetailDialog,
  ownerMenu,
  ownerDelivery,
  ownerTeam,
  ownerCampaign,
  ownerReviews,
  ownerMarketing,
  ownerLeads,
  ownerAudit,
  ownerSettings,
} from './views/admin.js';

async function refreshPublicData() {
  try {
    state.boot = await api.bootstrap();
    state.meats = { ...state.boot.meats };
    setBoot(state.boot);
  } catch {
    /* next navigation will retry */
  }
}

function pageTitle(r) {
  if (r.name === 'landing' && LANDING_PAGES[r.landing]) return LANDING_PAGES[r.landing].title;
  if (r.name === 'home')
    return 'Handcrafted 800g Gourmet Sausages in Nairobi — Real Meat, No Filler';
  const name = TITLES[r.name] ?? 'Perfect Bite 254';
  return `${name} · Perfect Bite 254`;
}

/* -------------------------------------------------------------------------- */
/* Boot                                                                       */
/* -------------------------------------------------------------------------- */
let staffSession = null;
let kitchenRoster = [];
let adminSessionChecked = false;

async function boot() {
  theme.apply();
  state.GEO = GEO;
  window.GEO = GEO;
  const initialRoute = parseLocation();

  try {
    const tasks = [api.bootstrap()];
    if (initialRoute.name === 'kitchen') {
      tasks.push(api.staffSession().catch(() => ({ signedIn: false })));
      tasks.push(api.staffRoster().catch(() => ({ staff: [] })));
    } else if (initialRoute.name === 'admin') {
      tasks.push(api.adminSession().catch(() => ({ signedIn: false, configured: true })));
    }

    const results = await Promise.all(tasks);
    state.boot = results[0];
    if (initialRoute.name === 'kitchen') {
      if (results[1]?.signedIn && results[1]?.staff) staffSession = results[1].staff;
      kitchenRoster = results[2]?.staff ?? [];
    } else if (initialRoute.name === 'admin') {
      adminSessionChecked = true;
      state.owner = Boolean(results[1]?.signedIn);
      state.ownerConfigured = results[1]?.configured !== false;
    }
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
  if (state.boot.demoMode && !localStorage.getItem('pb254-bag') && !bag.count()) {
    const def = state.boot.products?.find((p) => p.id === 'cheese' && p.available) ?? state.boot.products?.find((p) => p.available);
    if (def) bag.replace([{ id: def.id, qty: 1, note: '' }]);
  }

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
  const changed =
    r.name + (r.arg ?? '') + (r.path ?? '') !==
    currentRoute.name + (currentRoute.arg ?? '') + (currentRoute.path ?? '');
  currentRoute = r;

  closeDialog();
  if (changed) state.errors = {};
  if (r.name !== 'track') stopPolling();
  if (r.name !== 'kitchen') stopKitchenPolling();

  renderDemoBar(r);
  renderBanner(r.name === 'home' || r.name === 'landing' || r.name === 'product');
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
        html = r.arg
          ? '<div class="wrap page"><p class="muted">Opening your order…</p></div>'
          : trackLookupView();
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

  if (r.name === 'home' || r.name === 'landing') {
    mountWheel();
    if (r.section) {
      requestAnimationFrame(() =>
        document
          .getElementById(r.section)
          ?.scrollIntoView({ behavior: first ? 'instant' : 'smooth' }),
      );
    }
  }
  if (r.name === 'product') {
    window.scrollTo({ top: 0, behavior: 'instant' });
    const p = (state.boot?.products ?? []).find((x) => x.id === r.arg);
    if (p) trackEvent('ViewContent', { contentId: p.id, contentName: p.name, value: p.price });
  }
  if (r.name === 'checkout' && bag.count()) {
    trackEvent('InitiateCheckout', {
      value: bag.subtotal(),
      items: bag.live().map((l) => {
        const p = bag.product(l.id);
        return { id: l.id, name: p?.name ?? l.id, price: p?.price ?? 0, qty: l.qty };
      }),
    });
  }
  if (r.name === 'track' && r.arg) openTracker(r.arg, r.token);
  if (r.name === 'kitchen') afterKitchenRender();
  if (r.name === 'admin') afterAdminRender(r.arg ?? 'today');

  onScroll();
}

const errorPage = (err) => `<div class="wrap page"><h1>Something went wrong</h1>
  <p class="err-block">${esc(err?.message ?? 'Please try again.')}</p>
  <a class="btn go" href="/">Back to the shop</a></div>`;

/* -------------------------------------------------------------------------- */
/* Kitchen                                                                    */
/* -------------------------------------------------------------------------- */
function loadKitchen() {
  if (!staffSession) {
    Promise.all([
      api.staffSession().catch(() => ({ signedIn: false })),
      kitchenRoster.length ? Promise.resolve({ staff: kitchenRoster }) : api.staffRoster().catch(() => ({ staff: [] })),
    ]).then(([sess, ros]) => {
      kitchenRoster = ros.staff ?? kitchenRoster;
      if (sess?.signedIn && sess?.staff) {
        staffSession = sess.staff;
        if (currentRoute.name === 'kitchen') {
          $('#main').innerHTML =
            '<div class="dark-room"><div class="wrap page"><p class="muted">Loading the board…</p></div></div>';
          afterKitchenRender();
        }
        return;
      }
      if (currentRoute.name === 'kitchen' && !staffSession) {
        $('#main').innerHTML = kitchenLoginView(kitchenRoster);
      }
    });
    return kitchenLoginView(kitchenRoster);
  }
  return '<div class="dark-room"><div class="wrap page"><p class="muted">Loading the board…</p></div></div>';
}

async function afterKitchenRender() {
  if (!staffSession) return;
  resetKitchenClock();
  startKitchenPolling(
    (since) => api.staffBoard(since),
    (board) => {
      if (currentRoute.name !== 'kitchen') return;
      rememberBoard(board);
      const fresh = board.changed ?? [];
      const hasNew = fresh.some((id) => !state.fresh.has(id));
      if (hasNew && soundEnabled()) beep();
      for (const id of fresh) state.fresh.add(id);
      const main = $('#main');
      if (main) main.innerHTML = kitchenBoardView(board);
      afterKitchenRender._board = board;
    },
    (err) => {
      if (err?.status === 401) {
        staffSession = null;
        stopKitchenPolling();
        toast('Signed out. Enter your PIN again.', 'err');
        render();
      }
    },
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
  if (!state.owner) {
    if (!adminSessionChecked) {
      adminSessionChecked = true;
      api
        .adminSession()
        .then((sess) => {
          state.ownerConfigured = sess?.configured !== false;
          if (sess?.signedIn) {
            state.owner = true;
            if (currentRoute.name === 'admin') {
              reRenderOwner();
              afterAdminRender(currentRoute.arg ?? 'today');
            }
          } else if (currentRoute.name === 'admin') {
            $('#main').innerHTML = ownerLoginView();
          }
        })
        .catch(() => {});
    }
    return ownerLoginView();
  }
  const data = ownerTabData[tab];
  return ownerShell(
    tab,
    data ? renderOwnerTab(tab, data) : '<p class="muted">Loading…</p>',
    ownerTabData.today,
  );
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
    case 'leads':
      return ownerLeads(data);
    case 'audit':
      return ownerAudit(data);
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
  main.innerHTML = ownerShell(
    tab,
    renderOwnerTab(tab, ownerTabData[tab] ?? {}),
    ownerTabData.today,
  );
}

async function fetchOwnerTab(tab) {
  const flt = state.adminFilter;
  switch (tab) {
    case 'today':
      return api.adminOverview();
    case 'orders':
      return api.adminOrders({
        status: flt.ordersStatus,
        q: flt.ordersQ,
        sort: flt.ordersSort,
        page: flt.ordersPage || 1,
      });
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
      const days = flt.tractionDays || 30;
      const [settings, traction] = await Promise.all([
        api.adminSettings(),
        api.adminTraction(days),
      ]);
      return { settings, traction };
    }
    case 'leads':
      return api.adminLeads({ meat: flt.leadsMeat, q: flt.leadsQ });
    case 'audit':
      return api.adminAudit({ q: flt.auditQ, page: flt.auditPage || 1 });
    case 'settings':
      return api.adminSettings();
    default:
      return api.adminOverview();
  }
}

/* -------------------------------------------------------------------------- */
/* Render shortcut                                                            */
/* -------------------------------------------------------------------------- */
function render() {
  const r = currentRoute;
  renderDemoBar(r);
  renderBanner(r.name === 'home' || r.name === 'landing' || r.name === 'product');
  renderHeader(r);
  const main = $('#main');
  if (!main) return;
  switch (r.name) {
    case 'home':
      main.innerHTML = landingView();
      mountWheel();
      break;
    case 'landing':
      main.innerHTML = landingView(LANDING_PAGES[r.landing]);
      mountWheel();
      break;
    case 'order':
      main.innerHTML = orderView();
      break;
    case 'product':
      main.innerHTML = productView(r.arg);
      break;
    case 'checkout':
      main.innerHTML = checkoutView();
      break;
    case 'track':
      if (!r.arg) main.innerHTML = trackLookupView(state.lookupError ?? '');
      else if (trackedOrder) main.innerHTML = trackerView(trackedOrder);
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
/* Plate wheel                                                                */
/* -------------------------------------------------------------------------- */
const wheel = { pos: 0, target: 0, raf: 0 };
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

function placePlates() {
  const el = $('#wheel');
  if (!el) return;
  const W = el.clientWidth;
  const plates = $$('.plate', el);
  const n = plates.length;
  if (!n) return;
  plates.forEach((plate, i) => {
    let d = (((i - wheel.pos) % n) + n) % n;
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
  const heroEl = $('.hero');
  if (heroEl) heroEl.style.setProperty('--tone', p.tone);
  const ghost = $('.ghost');
  if (ghost) ghost.textContent = p.short;

  const packBox = $('#heroPack');
  if (packBox) packBox.innerHTML = heroPackCta(p);
  const info = $('#heroInfo');
  if (info) info.innerHTML = heroInfo(p);

  $$('.dots button').forEach((b, i) => b.setAttribute('aria-current', String(i === state.hero)));
  $$('.flavour-pills button').forEach((b, i) =>
    b.setAttribute('aria-pressed', String(i === state.hero)),
  );
  placePlates();
  spin();
}

function mountWheel() {
  const el = $('#wheel');
  if (!el) return;
  const n = state.boot?.products?.length ?? 0;
  wheel.pos = wheel.target = state.hero;
  placePlates();
  let start = null;

  el.onpointerdown = (e) => {
    cancelAnimationFrame(wheel.raf);
    start = { x: e.clientX, pos: wheel.pos };
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
  };
  el.onpointermove = (e) => {
    if (!start) return;
    wheel.pos = start.pos - (e.clientX - start.x) / (el.clientWidth * 0.5);
    placePlates();
  };
  el.onpointerup = el.onpointercancel = (e) => {
    if (!start) return;
    const dx = e.clientX - start.x;
    el.classList.remove('dragging');
    let to =
      Math.abs(dx) > 40
        ? Math.round(start.pos) -
          Math.sign(dx) * Math.max(1, Math.round(Math.abs(dx) / (el.clientWidth * 0.5)))
        : Math.round(start.pos);
    if (Math.abs(dx) < 6 && n > 1) {
      const box = el.getBoundingClientRect();
      if (e.clientX - box.left > box.width * 0.74)
        to += e.clientY - box.top > box.height / 2 ? 1 : -1;
    }
    start = null;
    showSlide(to);
  };
  el.onkeydown = (e) => {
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
  state.payOtpRef = null;
  const capability = access.get(id) ?? (token ? { token } : null);
  if (capability?.token && !access.get(id)) access.grant(id, capability.token, capability.phone);
  const main = $('#main');

  const draw = (data) => {
    trackedOrder = data.order;
    trackVerifiedPurchaseOnce(data.order);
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
        const prev = trackedOrder;
        if (
          next.order.status !== prev?.status ||
          next.order.receipt !== prev?.receipt ||
          next.order.claimedReceipt !== prev?.claimedReceipt ||
          next.order.cancelled !== prev?.cancelled
        ) {
          draw(next);
          if (next.order.status === 3 && prev?.status !== 3) toast('Payment confirmed. Thank you!');
          if (next.order.status === 4 && prev?.status !== 4) toast('Your rider is on the way.');
        }
        return next;
      },
      () => {},
    );
  } catch (err) {
    stopPolling();
    if (err.status === 403 || err.status === 404) {
      state.lookupError =
        'We need to check it is your order. Enter the phone number you ordered with.';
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

function adjustProductQty(arg) {
  const [id, deltaRaw] = String(arg ?? '').split(/[|:]/);
  if (!id) return;
  const cur = state.orderQty[id] ?? 1;
  const next = Math.max(1, Math.min(20, cur + Number(deltaRaw || 0)));
  state.orderQty[id] = next;
  $$(`output[data-qty-for="${id}"]`).forEach((o) => {
    o.textContent = String(next);
  });
}

function addProductWithQty(id, includeNote = false) {
  const qty = state.orderQty[id] ?? 1;
  const note = includeNote ? val(`note-${id}`, '') : '';
  if (bag.add(id, qty, note)) {
    state.orderQty[id] = 1;
    if (includeNote) delete state.drafts[`note-${id}`];
    $$(`output[data-qty-for="${id}"]`).forEach((o) => {
      o.textContent = '1';
    });
    bumpBag();
    showBag();
    const p = bag.product(id);
    trackEvent('AddToCart', {
      contentId: id,
      contentName: p?.name ?? id,
      qty,
      value: (p?.price ?? 0) * qty,
    });
    if (currentRoute.name === 'order') render();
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

  /* demo bar (only rendered when DEMO_MODE=true) */
  'demo-toggle': () => {
    setDemoCollapsed(!$('#demoBar')?.classList.contains('collapsed'));
    renderDemoBar(currentRoute);
  },
  'demo-reset': () => {
    openDialog(
      'mid',
      `<h2 style="font-size:30px">Reset demo data?</h2>
       <p style="margin-block:14px 22px">Orders, staff edits, delivery fees, coupons and the campaign go back to the starting examples.</p>
       <div class="row">${btn('demo-reset-yes', 'Reset demo data')}${btn('close', 'Keep my changes', 'line')}</div>`,
      'Reset demo data',
    );
  },
  'demo-reset-yes': async () => {
    try {
      const res = await api.demoReset();
      state.boot = await api.bootstrap();
      bag.clear();
      access.clear();
      closeDialog();
      toast(res.message ?? 'Demo data reset.');
      go('/');
    } catch (err) {
      toast(err.message, 'err');
    }
  },

  /* hero & pack cards */
  turn: (arg) => showSlide(wheel.target + Number(arg)),
  slide: (arg) => {
    const n = state.boot?.products?.length ?? 1;
    let delta = Number(arg) - state.hero;
    if (delta > n / 2) delta -= n;
    if (delta < -n / 2) delta += n;
    showSlide(wheel.target + delta);
  },
  qty: (arg) => {
    const [id, delta] = String(arg ?? '').split(/[|:]/);
    state.qty = Math.max(1, Math.min(20, state.qty + Number(delta || 0)));
    $$('.hero .qty output').forEach((o) => (o.textContent = String(state.qty)));
    if (id) state.orderQty[id] = state.qty;
  },
  'order-qty': adjustProductQty,
  'prod-qty': adjustProductQty,
  'add-order': (id) => addProductWithQty(id, false),
  'add-prod': (id) => addProductWithQty(id, true),
  add: (id) => {
    const qty = Number(state.orderQty[id] ?? state.qty ?? 1) || 1;
    if (bag.add(id, qty, val(`note-${id}`, ''))) {
      state.qty = 1;
      state.orderQty[id] = 1;
      delete state.drafts[`note-${id}`];
      bumpBag();
      if (currentRoute.name === 'order') render();
      showBag();
      const p = bag.product(id);
      trackEvent('AddToCart', {
        contentId: id,
        contentName: p?.name ?? id,
        qty,
        value: (p?.price ?? 0) * qty,
      });
    }
  },
  pick: (id) => {
    const qty = Number(state.who) || 1;
    if (bag.add(id, qty)) {
      bumpBag();
      showBag();
      const p = bag.product(id);
      trackEvent('AddToCart', {
        contentId: id,
        contentName: p?.name ?? id,
        qty,
        value: (p?.price ?? 0) * qty,
      });
    }
  },
  choose: () => {
    document.getElementById('choose')?.scrollIntoView({ behavior: 'smooth' });
    $('[data-act=who]')?.focus({ preventScroll: true });
  },
  who: (arg) => {
    state.who = Number(arg) || 2;
    const sec = $('#choose');
    if (sec) sec.innerHTML = chooser();
    else render();
  },
  heat: (arg) => {
    state.heat = arg;
    const sec = $('#choose');
    if (sec) sec.innerHTML = chooser();
    else render();
  },

  /* bag & checkout */
  line: (arg) => {
    const [index, delta] = String(arg ?? '').split(/[|:]/);
    const line = bag.lines[Number(index)];
    if (!line) return;
    bag.setQty(Number(index), line.qty + Number(delta));
    bagChanged();
  },
  remove: (index) => {
    bag.remove(Number(index));
    bagChanged();
  },
  'clear-coupon': () => {
    state.coupon = { code: '', kind: 'pct', pct: 0, amount: 0, minSpend: 0, discount: 0 };
    delete state.drafts.coupon;
    state.errors = {};
    render();
  },
  forget: () => {
    me.forget();
    Object.keys(state.drafts)
      .filter((k) => k.startsWith('c-'))
      .forEach((k) => delete state.drafts[k]);
    state.errors = {};
    render();
    toast('Saved details cleared.');
  },

  /* tracking & payment */
  prompt: async (id) => {
    try {
      await api.sendPrompt(id, access.get(id));
      toast('Prompt sent. Check your phone.');
      await refreshTracker(id);
    } catch (err) {
      toast(err.message, 'err');
    }
  },
  pay: async (id) => {
    const button = $('[data-act=pay]');
    if (button) button.disabled = true;
    try {
      const res = await api.pay(id, access.get(id));
      state.payOtpRef = res.state === 'send_otp' ? res.reference ?? null : null;
      toast(res.message ?? 'Prompt sent. Check your phone.');
      await refreshTracker(id);
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      if (button) button.disabled = false;
    }
  },
  'pay-verify': async (id) => {
    try {
      const res = await api.payVerify(id, access.get(id));
      if (res.verified || res.alreadyPaid) {
        state.payOtpRef = null;
        toast('Payment confirmed. Thank you!');
      } else {
        toast(res.message ?? 'M-Pesa has not confirmed yet. Give it a few seconds.', 'err');
      }
      await refreshTracker(id);
    } catch (err) {
      toast(err.message, 'err');
    }
  },
  approve: async (id) => {
    try {
      await api.demoApprove(id, access.get(id));
      toast('Payment confirmed (demo).');
      await refreshTracker(id);
    } catch (err) {
      toast(err.message, 'err');
    }
  },
  timeout: () => toast('The prompt timed out. Nothing was charged. Send it again when ready.'),
  rate: (arg) => {
    state.rating = Number(arg) || 0;
    delete state.errors['r-rating'];
    $$('.stars-picker .seg button').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.arg === String(state.rating)));
    });
    $('.stars-picker .err')?.remove();
  },
  support: () => {
    const s = state.boot?.settings ?? {};
    openDialog(
      'mid',
      `<div class="row between"><h2 style="font-size:32px">Get help</h2>
         <button class="icon" data-act="close" aria-label="Close">${icon('close')}</button></div>
       <p style="margin-block:12px 20px">Send us your order number and we’ll check on it right away.</p>
       <div class="row">
         ${s.whatsapp ? `<a class="btn go" target="_blank" rel="noopener" href="https://wa.me/254${esc(String(s.whatsapp).slice(1))}">WhatsApp ${esc(s.whatsapp)}</a>` : ''}
         ${s.phone ? `<a class="btn line" href="tel:${esc(s.phone)}">Call ${esc(s.phone)}</a>` : ''}
         <a class="btn line" href="/contact">Contact options</a>
       </div>`,
      'Support',
    );
  },
  reorder: async () => {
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
  'kitchen-advance': async (arg) => {
    const [id, to] = String(arg ?? '').split('|');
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
  'owner-stock': async (id) => {
    const product = (ownerTabData.menu?.products ?? []).find((p) => p.id === id);
    if (!product) return;
    await api.adminStock(id, product.stock !== 1);
    await refreshPublicData();
    await afterAdminRender('menu');
    toast('Stock updated.');
  },
  'owner-meat': async (meat) => {
    const live = !(state.meats?.[meat] ?? state.boot.meats[meat]);
    await api.adminMeat(meat, live);
    await refreshPublicData();
    await afterAdminRender('menu');
    toast(`${meat} is now ${live ? 'live' : 'coming soon'}.`);
  },
  'owner-delete-product': async (id) => {
    openDialog(
      'mid',
      `<h2 style="font-size:30px">Delete this product?</h2>
       <p style="margin-block:14px 22px">It disappears from the shop immediately. Past orders keep their copy of the name and price.</p>
       <div class="row">${btn('owner-delete-product-yes', 'Delete product', 'go', id)}${btn('close', 'Keep it', 'line')}</div>`,
      'Delete product',
    );
  },
  'owner-delete-product-yes': async (id) => {
    await api.adminDeleteProduct(id);
    closeDialog();
    await refreshPublicData();
    await afterAdminRender('menu');
    toast('Product deleted.');
  },
  'owner-delete-area': async (id) => {
    await api.adminDeleteArea(id);
    await refreshPublicData();
    await afterAdminRender('delivery');
    toast('Area removed.');
  },
  'owner-coupon': async (id) => {
    const coupon = (ownerTabData.delivery?.coupons?.coupons ?? []).find((c) => c.id === Number(id));
    await api.adminUpdateCoupon(Number(id), { active: coupon?.active !== 1 });
    await afterAdminRender('delivery');
  },
  'owner-delete-coupon': async (id) => {
    await api.adminDeleteCoupon(Number(id));
    await afterAdminRender('delivery');
    toast('Coupon deleted.');
  },
  'owner-staff-pause': async (id) => {
    const person = (ownerTabData.team?.staff?.staff ?? []).find((s) => s.id === id);
    await api.adminUpdateStaff(id, { active: person?.active !== 1 });
    await afterAdminRender('team');
  },
  'owner-staff-pin': (id) => {
    openDialog(
      'mid',
      `<h2 style="font-size:30px">Set a new PIN</h2>
       <form class="stack" data-form="staffpin" data-id="${esc(id)}" novalidate style="align-items:stretch;margin-top:14px">
         <div class="f"><label for="i-newpin">New 4-digit PIN</label>
           <input id="i-newpin" data-bind="newpin" type="password" inputmode="numeric" maxlength="4" autocomplete="off"></div>
         <div class="row">${btn('owner-pin-save', 'Save PIN', 'go', id)}${btn('close', 'Cancel', 'line')}</div>
       </form>`,
      'Set a new PIN',
    );
  },
  'owner-pin-save': () => {
    document.querySelector('[data-form=staffpin]')?.requestSubmit();
  },
  'owner-staff-revoke': (id) => {
    const person = (ownerTabData.team?.staff?.staff ?? []).find((s) => s.id === id);
    openDialog(
      'mid',
      `<h2 style="font-size:30px">Revoke ${esc(person?.name ?? 'this login')}?</h2>
       <p style="margin-block:14px 22px">Their PIN and active sessions stop working immediately. Past actions stay in the audit log.</p>
       <div class="row">${btn('owner-staff-revoke-yes', 'Revoke login', 'go', id)}${btn('close', 'Keep login', 'line')}</div>`,
      'Revoke login',
    );
  },
  'owner-staff-revoke-yes': async (id) => {
    await api.adminRevokeStaff(id);
    closeDialog();
    await afterAdminRender('team');
    toast('Login revoked.');
  },
  'owner-offline': async () => {
    const offline = !(ownerTabData.team?.settings?.offline === true);
    await api.adminSaveSettings({ offline });
    await refreshPublicData();
    await afterAdminRender('team');
    toast(`Offline receipts ${offline ? 'allowed' : 'switched off'}.`);
  },
  'owner-campaign': async (key) => {
    await api.adminSaveSettings({ campaign: key });
    await refreshPublicData();
    renderBanner(currentRoute.name === 'home');
    renderHeader(currentRoute);
    await afterAdminRender('campaign');
    toast('Storefront theme updated for every visitor.');
  },
  'owner-orders-csv': async () => {
    const csv = await api.adminOrdersCSV({
      status: state.adminFilter.ordersStatus,
      q: state.adminFilter.ordersQ,
    });
    download('perfectbite-orders.csv', csv, 'text/csv;charset=utf-8');
  },
  'owner-leads-csv': async () => {
    const csv = await api.adminLeadsCSV();
    download('perfectbite-leads.csv', csv, 'text/csv;charset=utf-8');
  },
  'owner-backup-json': async () => {
    const data = await api.adminBackupJSON();
    const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
    const stamp = new Date().toISOString().slice(0, 10);
    download(`perfectbite-backup-${stamp}.json`, text, 'application/json;charset=utf-8');
    toast('Backup downloaded.');
  },
  'owner-delete-lead': async (id) => {
    await api.adminDeleteLead(Number(id));
    await afterAdminRender('leads');
    toast('Lead removed.');
  },
  'owner-orders-page': async (page) => {
    state.adminFilter.ordersPage = Number(page) || 1;
    await afterAdminRender('orders');
  },
  'owner-audit-page': async (page) => {
    state.adminFilter.auditPage = Number(page) || 1;
    await afterAdminRender('audit');
  },
  'owner-order-detail': async (id) => {
    const detail = await api.adminOrderDetail(id);
    openDialog('mid', ownerOrderDetailDialog(detail), `Order ${id}`);
  },
  'owner-reset-demo': () => ACT['demo-reset'](),

  /* reviews moderation */
  'review-approve': async (id) => {
    await api.adminReviewModerate(id, 'approve');
    await refreshPublicData();
    await afterAdminRender('reviews');
    toast('Published on the storefront.');
  },
  'review-hide': async (id) => {
    await api.adminReviewModerate(id, 'hide');
    await refreshPublicData();
    await afterAdminRender('reviews');
    toast('Hidden from the storefront.');
  },
  'review-delete': (id) => {
    openDialog(
      'mid',
      `<h2 style="font-size:28px">Delete this review?</h2>
       <p class="muted">It disappears for good. Hiding keeps the record instead.</p>
       <form class="stack" data-form="reviewdelete" data-id="${esc(id)}" novalidate>
         <div class="row"><button class="btn go">Delete it</button>
         <button type="button" class="btn line" data-act="close">Cancel</button></div>
       </form>`,
    );
  },

  'traction-days': async (days) => {
    state.adminFilter.tractionDays = Number(days) || 30;
    await afterAdminRender('marketing');
  },
  'traction-refresh': async () => {
    await afterAdminRender('marketing');
    toast('Refreshed.');
  },
  'owner-receipt': (id) => {
    const existing = (ownerTabData.orders?.orders ?? []).find((o) => o.id === id);
    const prefill = existing?.claimed_receipt ?? '';
    if (prefill) state.drafts['or-receipt'] = prefill;
    openDialog(
      'mid',
      `<h2 style="font-size:30px">Record an M-Pesa payment</h2>
       <form class="stack" data-form="ownerreceipt" data-id="${esc(id)}" novalidate style="align-items:stretch;margin-top:14px">
         <div class="f"><label for="i-or-receipt">M-Pesa receipt code for ${esc(id)}</label>
           <input id="i-or-receipt" data-bind="or-receipt" value="${esc(prefill)}" placeholder="e.g. SFK4X9QW12" autocapitalize="characters" autocomplete="off"></div>
         <p class="muted small">Checked for uniqueness: one receipt can only ever pay for one order.</p>
         <div class="row"><button class="btn go">Record payment</button>${btn('close', 'Cancel', 'line')}</div>
       </form>`,
      'Record M-Pesa payment',
    );
  },
  'owner-dispatch': (id) => {
    openDialog(
      'mid',
      `<h2 style="font-size:30px">Hand ${esc(id)} to a rider</h2>
       <form class="stack" data-form="ownerrider" data-id="${esc(id)}" novalidate style="align-items:stretch;margin-top:14px">
         <div class="f"><label for="i-or-rname">Rider name</label><input id="i-or-rname" data-bind="or-rider-name" autocomplete="off"></div>
         <div class="f"><label for="i-or-rphone">Rider phone</label><input id="i-or-rphone" data-bind="or-rider-phone" inputmode="tel" placeholder="07XX XXX XXX" autocomplete="off"></div>
         <div class="row"><button class="btn go">Hand to rider</button>${btn('close', 'Cancel', 'line')}</div>
       </form>`,
      'Hand to rider',
    );
  },
  'owner-advance': async (arg) => {
    const [id, to] = String(arg ?? '').split('|');
    await api.adminOrderAdvance(id, { to: Number(to) });
    await afterAdminRender(currentRoute.arg ?? 'orders');
    toast('Order moved.');
  },
};

function bumpBag() {
  renderHeader(currentRoute);
  $('#bagBtn')?.classList.add('bump');
}

function bagChanged() {
  renderHeader(currentRoute);
  if ($('#dialog')?.open) showBag();
  if (currentRoute.name === 'checkout' || currentRoute.name === 'order') render();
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
    'Search',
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
    trackVerifiedPurchaseOnce(data.order);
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
  afterKitchenRender._board = board;
  if (currentRoute.name === 'kitchen') $('#main').innerHTML = kitchenBoardView(board);
}

async function submitReview(form) {
  const id = form.dataset.id;
  const body = val('r-body', '').trim();
  state.errors = {};
  if (!state.rating) {
    state.errors['r-rating'] = 'Tap a star rating first.';
    render();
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
    await refreshTracker(id);
  } catch (err) {
    state.errors = err.fields ?? { 'r-body': err.message };
    render();
    focusFirstError();
  }
}

/* -------------------------------------------------------------------------- */
/* Forms                                                                      */
/* -------------------------------------------------------------------------- */
const FORM = {
  review: submitReview,

  async payotp(form) {
    const id = form.dataset.id;
    const otp = val('pay-otp', '').trim();
    try {
      const res = await api.payOtp(id, access.get(id), otp, state.payOtpRef);
      delete state.drafts['pay-otp'];
      if (res.verified || res.state === 'success') {
        state.payOtpRef = null;
        toast('Payment confirmed. Thank you!');
      } else {
        toast(res.message ?? 'OTP submitted. Checking M-Pesa…');
      }
      await refreshTracker(id);
    } catch (err) {
      state.errors = err.fields ?? { 'pay-otp': err.message };
      render();
      focusFirstError();
    }
  },

  async claimreceipt(form) {
    const id = form.dataset.id;
    const receipt = val('claim-receipt', '').trim();
    try {
      await api.claimReceipt(id, access.get(id), receipt);
      delete state.drafts['claim-receipt'];
      state.errors = {};
      toast('M-Pesa code submitted for kitchen verification.');
      await refreshTracker(id);
    } catch (err) {
      state.errors = err.fields ?? { 'claim-receipt': err.message };
      render();
      focusFirstError();
    }
  },

  async marketing(form) {
    form.querySelectorAll('button').forEach((b) => (b.disabled = true));
    try {
      await api.adminSaveSettings({
        ga4Id: val('m-ga4_id', ''),
        metaPixelId: val('m-meta_pixel_id', ''),
        tiktokPixelId: val('m-tiktok_pixel_id', ''),
        googleReviewUrl: val('m-google_maps_review_url', ''),
        shareText: val('m-share_text', ''),
      });
      await refreshPublicData();
      await afterAdminRender('marketing');
      toast('Marketing settings saved.');
    } catch (err) {
      form.querySelectorAll('button').forEach((b) => (b.disabled = false));
      state.errors = err.fields ?? {};
      reRenderOwner();
      focusFirstError();
      toast(err.message, 'err');
    }
  },

  async reviewdelete(form) {
    await api.adminReviewModerate(form.dataset.id, 'delete');
    closeDialog();
    await refreshPublicData();
    await afterAdminRender('reviews');
    toast('Deleted.');
  },

  async order(form) {
    const { errors, customer, phone } = validateOrder();
    state.errors = Object.fromEntries(Object.entries(errors).map(([k, v]) => [k, v]));
    if (Object.keys(errors).length) {
      render();
      focusFirstError();
      return;
    }
    const placeBtn = document.getElementById('placeOrder');
    if (placeBtn) placeBtn.disabled = true;
    form.querySelectorAll('button').forEach((b) => (b.disabled = true));
    const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const analyticsItems = bag.live().map((l) => {
      const p = bag.product(l.id);
      return { id: l.id, name: p?.name ?? l.id, price: p?.price ?? 0, qty: l.qty };
    });

    try {
      const res = await api.createOrder(orderPayload(customer, phone), requestId);
      const order = res.order;
      /* Track unpaid order placement ONLY — Purchase fires strictly after verified payment! */
      trackEvent('OrderPlaced', {
        transactionId: order.id,
        value: order.total,
        contentId: analyticsItems[0]?.id,
        items: analyticsItems,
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
          rider: customer['c-rider'],
        });
      } else {
        me.forget();
      }
      bag.clear();
      state.coupon = { code: '', kind: 'pct', pct: 0, amount: 0, minSpend: 0, discount: 0 };
      Object.keys(state.drafts)
        .filter((k) => k.startsWith('c-') || k.startsWith('note-') || k === 'coupon')
        .forEach((k) => (state.drafts[k] = ''));
      state.errors = {};
      go(`/track/${order.id}?t=${encodeURIComponent(order.trackingToken)}`);
      toast('Order placed. We’ll cook it fresh and ask for M-Pesa when it’s ready.');
    } catch (err) {
      if (placeBtn) placeBtn.disabled = false;
      form.querySelectorAll('button').forEach((b) => (b.disabled = false));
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
      $('#main').innerHTML = trackLookupView(state.lookupError);
      focusFirstError();
    }
  },

  async lead() {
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
        state.coupon = { code: '', kind: 'pct', pct: 0, amount: 0, minSpend: 0, discount: 0 };
        state.errors = { coupon: res.error };
        render();
        return;
      }
      state.coupon = {
        code: res.code,
        kind: res.kind ?? 'pct',
        pct: res.pct ?? 0,
        amount: res.amount ?? 0,
        minSpend: res.minSpend ?? 0,
        discount: res.discount ?? 0,
      };
      state.errors = {};
      render();
      const label = res.kind === 'fixed' ? `${ksh(res.amount)} off` : `${res.pct}% off`;
      toast(`${res.code} applied: ${label}.`);
    } catch (err) {
      state.errors = err.fields ?? { coupon: err.message };
      render();
    }
  },

  async staff() {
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

  async ownersetup() {
    const pin = val('os-pin');
    const pin2 = val('os-pin2');
    state.errors = {};
    if (pin !== pin2) {
      state.errors['os-pin2'] = 'Both PIN entries must match.';
      $('#main').innerHTML = ownerLoginView('Both PIN entries must match.');
      focusFirstError();
      return;
    }
    try {
      await api.adminSetup(pin, pin2);
      state.owner = true;
      state.ownerConfigured = true;
      delete state.drafts['os-pin'];
      delete state.drafts['os-pin2'];
      render();
      afterAdminRender(currentRoute.arg ?? 'today');
      toast('Owner PIN set. Welcome to the control centre.');
    } catch (err) {
      state.errors = err.fields ?? { 'os-pin': err.message };
      $('#main').innerHTML = ownerLoginView(err.message);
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

  async ownerpin() {
    const currentPin = val('op-current');
    const newPin = val('op-new');
    const confirmPin = val('op-new2');
    state.errors = {};
    if (newPin !== confirmPin) {
      state.errors['op-new2'] = 'New PIN entries must match.';
      reRenderOwner();
      focusFirstError();
      return;
    }
    try {
      await api.adminChangePin(currentPin, newPin, confirmPin);
      ['op-current', 'op-new', 'op-new2'].forEach((k) => delete state.drafts[k]);
      toast('Owner PIN rotated. Previous sessions were revoked.');
      await afterAdminRender('settings');
    } catch (err) {
      state.errors = err.fields ?? { 'op-current': err.message };
      reRenderOwner();
      focusFirstError();
      toast(err.message, 'err');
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
      await api.staffAdvance(id, 4, {
        riderName: val(`rn-${id}`),
        riderPhone: val(`rp-${id}`),
      });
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
    const existing = (ownerTabData.menu?.products ?? []).find((p) => p.id === id);
    try {
      await api.adminSaveProduct(id, {
        name: val(`pn-${id}`),
        short: val(`ps-${id}`),
        price: Number(val(`pp-${id}`)),
        description: val(`pd-${id}`),
        meat: val(`pm-${id}`, existing?.meat ?? 'Pork'),
        tone: val(`pt-${id}`, existing?.tone ?? '#5C1F1A'),
        position: Number(val(`po-${id}`, String(existing?.position ?? 0))),
        stock: existing?.stock === 1,
      });
      state.errors = {};
      toast('Product saved.');
      await refreshPublicData();
      await afterAdminRender('menu');
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      if (state.owner) reRenderOwner();
      focusFirstError();
    }
  },

  async newproduct() {
    try {
      await api.adminSaveProduct(null, {
        name: val('np-name'),
        short: val('np-short'),
        price: Number(val('np-price')),
        description: val('np-desc'),
        meat: val('np-meat', 'Pork'),
        tone: val('np-tone', '#5C1F1A'),
      });
      ['np-name', 'np-short', 'np-price', 'np-desc', 'np-tone'].forEach(
        (k) => delete state.drafts[k],
      );
      state.errors = {};
      toast('Product added.');
      await refreshPublicData();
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
      await api.adminSaveSettings({
        videos: { grill: val('v-grill'), pan: val('v-pan'), bake: val('v-bake') },
      });
      await refreshPublicData();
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
      await api.adminUpdateArea(id, {
        name: val(`an-${id}`),
        fee: Number(val(`af-${id}`)),
        kind: val(`ak-${id}`, 'rider'),
      });
      await refreshPublicData();
      toast('Zone saved.');
      await afterAdminRender('delivery');
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      reRenderOwner();
      focusFirstError();
    }
  },

  async newarea() {
    try {
      await api.adminCreateArea(val('na-name'), Number(val('na-fee')), val('na-kind', 'rider'));
      delete state.drafts['na-name'];
      delete state.drafts['na-fee'];
      await refreshPublicData();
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
      const kind = val('nc-kind', 'pct');
      const numVal = Number(val('nc-pct'));
      const minRaw = val('nc-min');
      const maxRaw = val('nc-max');
      const expRaw = val('nc-exp');
      await api.adminCreateCoupon({
        code: val('nc-code'),
        kind,
        pct: kind === 'pct' ? numVal : 0,
        amount: kind === 'fixed' ? numVal : 0,
        minSpend: minRaw ? Number(minRaw) : 0,
        maxUses: maxRaw ? Number(maxRaw) : null,
        expiresAt: expRaw || null,
      });
      ['nc-code', 'nc-pct', 'nc-min', 'nc-max', 'nc-exp'].forEach((k) => delete state.drafts[k]);
      state.errors = {};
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
      state.errors = {};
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
      await api.adminSaveSettings({
        whatsapp: val('k-whatsapp'),
        phone: val('k-phone'),
        mpesaTill: val('k-till'),
        mpesaPaybill: val('k-paybill'),
        mpesaAccount: val('k-account'),
        deliveryNote: val('k-delivery-note'),
      });
      state.errors = {};
      await refreshPublicData();
      toast('Contact & payment details saved.');
      renderFooter(currentRoute);
      await afterAdminRender('settings');
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      reRenderOwner();
      focusFirstError();
    }
  },

  async campaign() {
    try {
      await api.adminSaveSettings({
        campaignHeadline: val('campaign-headline'),
        campaignRibbon: val('campaign-ribbon'),
      });
      await refreshPublicData();
      renderBanner(currentRoute.name === 'home');
      toast('Campaign copy saved.');
      await afterAdminRender('campaign');
    } catch (err) {
      toast(err.message, 'err');
    }
  },

  async orderfilter() {
    state.adminFilter.ordersQ = val('of-q', '');
    state.adminFilter.ordersStatus = val('of-status', '');
    state.adminFilter.ordersSort = val('of-sort', 'newest');
    state.adminFilter.ordersPage = 1;
    await afterAdminRender('orders');
  },

  async leadfilter() {
    state.adminFilter.leadsQ = val('lf-q', '');
    state.adminFilter.leadsMeat = val('lf-meat', '');
    await afterAdminRender('leads');
  },

  async auditfilter() {
    state.adminFilter.auditQ = val('af-q', '');
    state.adminFilter.auditPage = 1;
    await afterAdminRender('audit');
  },

  async ordernote(form) {
    const id = form.dataset.id;
    await api.adminOrderNote(id, val('on-note', ''));
    delete state.drafts['on-note'];
    toast('Note saved.');
    const detail = await api.adminOrderDetail(id);
    openDialog('mid', ownerOrderDetailDialog(detail), `Order ${id}`);
  },

  async ordercancel(form) {
    const id = form.dataset.id;
    const reason = val('oc-reason', '').trim();
    await api.adminOrderCancel(id, reason);
    delete state.drafts['oc-reason'];
    closeDialog();
    toast(`Order ${id} cancelled.`);
    await afterAdminRender(currentRoute.arg ?? 'orders');
  },

  async orderrefund(form) {
    const id = form.dataset.id;
    const amount = Number(val('rf-amount'));
    const ref = val('rf-ref', '').trim();
    const reason = val('rf-reason', '').trim();
    await api.adminOrderRefund(id, { amount, ref, reason });
    ['rf-amount', 'rf-ref', 'rf-reason'].forEach((k) => delete state.drafts[k]);
    closeDialog();
    toast(`Refund recorded on ${id}.`);
    await afterAdminRender(currentRoute.arg ?? 'orders');
  },

  async ownerreceipt(form) {
    const id = form.dataset.id;
    try {
      await api.adminOrderReceipt(id, val('or-receipt'));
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
      await api.adminOrderAdvance(id, {
        to: 4,
        riderName: val('or-rider-name'),
        riderPhone: val('or-rider-phone'),
      });
      delete state.drafts['or-rider-name'];
      delete state.drafts['or-rider-phone'];
      closeDialog();
      toast('Handed to rider.');
      await afterAdminRender('orders');
    } catch (err) {
      toast(err.message, 'err');
    }
  },
};

/* -------------------------------------------------------------------------- */
/* Wiring                                                                     */
/* -------------------------------------------------------------------------- */
document.addEventListener('click', (e) => {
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
      Promise.resolve(fn(el.dataset.arg, el)).catch((err) =>
        toast(err.message ?? 'Something went wrong.', 'err'),
      );
    }
  }
});

document.addEventListener('submit', (e) => {
  const form = e.target;
  if (!form?.dataset?.form) return;
  e.preventDefault();
  const fn = FORM[form.dataset.form];
  if (fn)
    Promise.resolve(fn(form)).catch((err) => toast(err.message ?? 'Something went wrong.', 'err'));
});

document.addEventListener('input', (e) => {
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

document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.dataset.photo) return readPhoto(t);
  if (t.dataset.staffRole) {
    api
      .adminUpdateStaff(t.dataset.staffRole, { role: t.value })
      .then(() => {
        toast('Role updated.');
        return afterAdminRender('team');
      })
      .catch((err) => toast(err.message, 'err'));
    return;
  }
  if (t.dataset.bind) state.drafts[t.dataset.bind] = t.type === 'checkbox' ? t.checked : t.value;
  if (t.dataset.bind === 'c-county') {
    state.drafts['c-constituency'] = '';
    state.drafts['c-area'] = '';
  }
  if (t.hasAttribute('data-rerender')) render();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $('#nav')?.classList.remove('open');
});

async function readPhoto(input) {
  const file = input.files?.[0];
  if (!file) return;
  if (file.size > 8_000_000)
    return toast('That photo is too large. Use one under 8 MB.', 'err');
  const url = URL.createObjectURL(file);
  try {
    const dataUrl = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const side = Math.min(img.width, img.height);
        const size = Math.min(900, side);
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        canvas
          .getContext('2d')
          .drawImage(
            img,
            (img.width - side) / 2,
            (img.height - side) / 2,
            side,
            side,
            0,
            0,
            size,
            size,
          );
        resolve(canvas.toDataURL('image/jpeg', 0.84));
      };
      img.onerror = () => reject(new Error('That file isn’t a readable image.'));
      img.src = url;
    });
    await api.adminUploadMedia(dataUrl, input.dataset.photo);
    await refreshPublicData();
    toast('Photo updated.');
    await afterAdminRender('menu');
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    URL.revokeObjectURL(url);
  }
}

installLinkHandler(
  () => {},
  () => {
    closeDialog();
    $('#nav')?.classList.remove('open');
  },
);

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
  { passive: true },
);

window.addEventListener('resize', () => {
  if (currentRoute.name === 'home' || currentRoute.name === 'landing') placePlates();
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

/* Legacy hash links → clean paths */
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
