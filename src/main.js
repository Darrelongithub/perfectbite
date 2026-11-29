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
  computeCouponDiscount,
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
  loginView,
  staffDashboardView,
  staffOrderDialog,
  ownerShell,
  startStaffPolling,
  stopStaffPolling,
  resetBoardClock,
  soundEnabled,
  setSound,
  rememberBoard,
  currentBoard,
  setStaffFilter,
  setStaffQuery,
} from './views/staff.js';
import {
  ownerToday,
  ownerOrders,
  ownerOrderDetailDialog,
  ownerMenu,
  ownerTeam,
  ownerReviews,
  ownerLeads,
  ownerAudit,
  ownerSettings,
  ownerMpesa,
  ownerPricing,
  ownerStaffDialog,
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
let adminSessionChecked = false;
let staffBoardSignature = '';

async function boot() {
  theme.apply();
  state.GEO = GEO;
  window.GEO = GEO;
  const initialRoute = parseLocation();

  try {
    const tasks = [api.bootstrap()];
    if (initialRoute.name === 'kitchen' || initialRoute.name === 'admin') {
      tasks.push(api.authSession().catch(() => ({ signedIn: false })));
    }

    const results = await Promise.all(tasks);
    state.boot = results[0];
    if (initialRoute.name === 'kitchen' || initialRoute.name === 'admin') {
      const session = results[1] ?? { signedIn: false };
      adminSessionChecked = true;
      applySession(session);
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

/**
 * Mirrors the server's answer into local state. The cookie is HttpOnly, so this
 * is display state only — every API call re-checks the role on the server.
 */
function applySession(session) {
  if (session?.signedIn && session.role === 'admin') {
    state.owner = true;
    state.ownerName = session.user?.name ?? 'Administrator';
    staffSession = null;
  } else if (session?.signedIn && session.role === 'staff') {
    state.owner = false;
    staffSession = {
      id: session.user?.id,
      name: session.user?.name,
      username: session.user?.username,
      role: session.user?.role,
    };
  } else {
    state.owner = false;
    staffSession = null;
  }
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
  if (r.name !== 'kitchen') stopStaffPolling();
  if (r.name !== 'kitchen') staffBoardSignature = '';
  if (r.name !== 'admin') stopAdminPolling();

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
/* Staff order desk                                                           */
/* -------------------------------------------------------------------------- */
function loadKitchen() {
  if (!staffSession) {
    if (!adminSessionChecked) {
      adminSessionChecked = true;
      api
        .authSession()
        .then((session) => {
          applySession(session);
          if (staffSession && currentRoute.name === 'kitchen') {
            resetBoardClock();
            afterKitchenRender();
          } else if (session?.role === 'admin' && currentRoute.name === 'kitchen') {
            go('/admin');
          }
        })
        .catch(() => {});
    }
    return loginView();
  }
  return '<div class="dash-loading"><p class="muted">Loading your orders…</p></div>';
}

/**
 * Redraw the staff board only when its data (or the chosen view) changed.
 * Rendering every four seconds used to wipe the search box and steal focus
 * while a staff member was typing. Focus and caret are restored when a redraw
 * is genuinely needed.
 */
function renderStaffBoard(board, { force = false } = {}) {
  if (currentRoute.name !== 'kitchen' || !board) return;
  const signature = JSON.stringify({
    staff: board.staff,
    orders: board.orders,
    completed: board.completed,
    cancelled: board.cancelled,
    counts: board.counts,
    offline: board.offlinePayments,
  });
  if (!force && signature === staffBoardSignature) return;
  staffBoardSignature = signature;

  const active = document.activeElement;
  const bind = active?.dataset?.bind;
  const caret = active?.selectionStart ?? null;
  const main = $('#main');
  if (!main) return;
  main.innerHTML = staffDashboardView(board);
  if (bind === 'staffQuery') {
    const input = main.querySelector('[data-bind=staffQuery]');
    if (input) {
      input.focus();
      const at = caret ?? input.value.length;
      try {
        input.setSelectionRange(at, at);
      } catch {
        /* not a text input */
      }
    }
  }
}

async function afterKitchenRender() {
  if (!staffSession) return;
  if (staffSession.accountRole === 'admin') {
    go('/admin');
    return;
  }
  resetBoardClock();
  startStaffPolling(
    (since) => api.staffBoard(since),
    (board) => {
      if (currentRoute.name !== 'kitchen') return;
      rememberBoard(board);
      const fresh = board.changed ?? [];
      const hasNew = fresh.some((id) => !state.fresh.has(id));
      if (hasNew && soundEnabled()) beep();
      for (const id of fresh) state.fresh.add(id);
      renderStaffBoard(board);
    },
    (err) => {
      if (err?.status === 401) {
        staffSession = null;
        stopStaffPolling();
        toast('Signed out. Sign in again.', 'err');
        render();
      }
    },
  );
}

const kitchenBoard = () => currentBoard();

/* -------------------------------------------------------------------------- */
/* Owner                                                                      */
/* -------------------------------------------------------------------------- */
let ownerTabData = {};
let ownerTab = 'today';
const ownerTabSignatures = new Map();
let adminPollTimer = null;

function stopAdminPolling() {
  if (adminPollTimer) clearTimeout(adminPollTimer);
  adminPollTimer = null;
}

/**
 * Orders and the overview are read-only views, so they can refresh themselves.
 * Other admin tabs hold unsaved form fields and are never redrawn by a timer.
 * Auto-refresh also pauses while a dialog is open, the tab is hidden, or the
 * user is typing in a filter box.
 */
function scheduleAdminPolling(tab) {
  stopAdminPolling();
  if (tab !== 'orders' && tab !== 'today') return;
  adminPollTimer = setTimeout(async () => {
    adminPollTimer = null;
    if (currentRoute.name !== 'admin' || !state.owner) return;
    const active = document.activeElement;
    const typing = active && /^(INPUT|SELECT|TEXTAREA)$/.test(active.tagName);
    if (document.hidden || $('#dialog')?.open || typing) {
      scheduleAdminPolling(tab);
      return;
    }
    try {
      await afterAdminRender(tab, { quiet: true });
    } catch {
      scheduleAdminPolling(tab);
    }
  }, 10000);
}

function loadAdmin(tab) {
  const moved = { delivery: 'pricing', campaign: 'settings', marketing: 'settings' }[tab];
  if (moved) {
    go(`/admin/${moved}`, { replace: true });
    return '<p class="muted">Moved to the consolidated admin section…</p>';
  }
  ownerTab = tab;
  if (!state.owner) {
    if (!adminSessionChecked) {
      adminSessionChecked = true;
      api
        .authSession()
        .then((session) => {
          applySession(session);
          if (state.owner && currentRoute.name === 'admin') {
            reRenderOwner();
            afterAdminRender(currentRoute.arg ?? 'today');
          } else if (staffSession && currentRoute.name === 'admin') {
            go('/staff');
          } else if (currentRoute.name === 'admin') {
            $('#main').innerHTML = loginView();
          }
        })
        .catch(() => {});
    }
    return loginView();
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
    case 'team':
      return ownerTeam(data.staff ?? data, data.settings);
    case 'pricing':
      return ownerPricing(data);
    case 'mpesa':
      return ownerMpesa(data);
    case 'reviews':
      return ownerReviews(data);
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

async function afterAdminRender(tab, { quiet = false } = {}) {
  if (!state.owner) return;
  const onScreen = () => (currentRoute.name === 'admin' ? (currentRoute.arg ?? 'today') : null);
  /* Only touch the timer for the tab the user is looking at. Saving an order
     from Today used to fetch Orders, silently killing Today's auto-refresh. */
  if (onScreen() === tab) stopAdminPolling();
  try {
    const data = await fetchOwnerTab(tab);
    ownerTabData[tab] = data;
    const signature = JSON.stringify(data);
    const changed = signature !== ownerTabSignatures.get(tab);
    ownerTabSignatures.set(tab, signature);
    if (changed && currentRoute.name === 'admin' && (currentRoute.arg ?? 'today') === tab) {
      reRenderOwner();
    }
  } catch (err) {
    if (err?.status === 401) {
      state.owner = false;
      state.ownerName = null;
      ownerTabData = {};
      ownerTabSignatures.clear();
      stopAdminPolling();
      toast('Signed out. Sign in again.', 'err');
      render();
      return;
    }
    if (!quiet) toast(err?.message ?? 'Could not load that section.', 'err');
    /*
     * An initial load that fails must not leave "Loading…" on screen forever.
     * Show the real reason and a retry instead; background refreshes keep the
     * last good data and retry on their own.
     */
    if (
      !ownerTabData[tab] &&
      currentRoute.name === 'admin' &&
      (currentRoute.arg ?? 'today') === tab &&
      $('#main')
    ) {
      $('#main').innerHTML = ownerShell(
        tab,
        `<section class="panel"><h2>Could not load this section</h2>
           <p class="err-block" role="alert">${esc(err?.message ?? 'Check your connection and try again.')}</p>
           <p>${btn('owner-refresh', 'Try again', 'go')}</p></section>`,
        ownerTabData.today,
      );
    }
  }
  const current = onScreen();
  if (current && state.owner) scheduleAdminPolling(current);
}

/** Dialog forms are transient: never reopen one with another visit's values. */
function clearDrafts(...keys) {
  for (const key of keys) delete state.drafts[key];
}

function clearPrefixedDrafts(...prefixes) {
  for (const key of Object.keys(state.drafts)) {
    if (prefixes.some((prefix) => key === prefix || key.startsWith(prefix))) delete state.drafts[key];
  }
}

function clearOwnerOrderDrafts() {
  clearDrafts('ost-status', 'ost-rider', 'ost-rider-phone', 'ost-reason', 'on-note', 'oc-reason');
  clearPrefixedDrafts('rf-');
}

/** Refresh the order list and, when it is on screen, Today's live totals. */
async function refreshOrderViews() {
  await afterAdminRender('orders');
  if (currentRoute.name === 'admin' && (currentRoute.arg ?? 'today') === 'today') {
    await afterAdminRender('today');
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
    case 'team': {
      const [staff, settings] = await Promise.all([api.adminStaff(), api.adminSettings()]);
      return { staff, settings };
    }
    case 'pricing':
      return api.adminPricing();
    case 'mpesa':
      return api.adminMpesa();
    case 'reviews':
      return api.adminReviews();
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
/* Auth                                                                       */
/* -------------------------------------------------------------------------- */
async function signOut() {
  await api.authLogout().catch(() => {});
  staffSession = null;
  state.owner = false;
  state.ownerName = null;
  ownerTabData = {};
  adminSessionChecked = true;
  stopStaffPolling();
  stopAdminPolling();
  resetBoardClock();
  ownerTabSignatures.clear();
  render();
  toast('Signed out.');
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
      else if (trackedOrder?.id === r.arg) {
        main.innerHTML = trackerView(trackedOrder, { token: access.get(r.arg)?.token });
      }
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
/**
 * One request id per unchanged checkout. If the network drops after the server
 * created the order, pressing Place order again reuses this id and the server
 * returns the same order instead of creating a second one.
 */
let pendingOrderRequest = null;

async function openTracker(id, token) {
  state.payOtpRef = null;
  /* Review, OTP and receipt drafts belong to one order, never to the next. */
  if (trackedOrder?.id !== id) {
    clearDrafts('r-body', 'claim-receipt', 'pay-otp');
    state.rating = 0;
    state.errors = {};
  }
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
      (err, count) => {
        if (count === 2) toast('Connection lost. Retrying your order updates…', 'err');
      },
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
  'clear-bag': () => {
    bag.clear();
    state.coupon = { code: '', kind: 'pct', pct: 0, amount: 0, minSpend: 0, discount: 0 };
    delete state.drafts.coupon;
    state.errors = {};
    render();
    toast('Bag cleared.');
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
    const supportPhone = s.supportPhone || s.phone;
    openDialog(
      'mid',
      `<div class="row between"><h2 style="font-size:32px">Get help</h2>
         <button class="icon" data-act="close" aria-label="Close">${icon('close')}</button></div>
       <p style="margin-block:12px 20px">Have your order number ready and we’ll check on it right away.</p>
       ${
         supportPhone || s.whatsapp
           ? `<div class="row">
                ${supportPhone ? `<a class="btn go" href="tel:${esc(supportPhone)}">Call ${esc(supportPhone)}</a>` : ''}
                ${s.whatsapp ? `<a class="btn ${supportPhone ? 'line' : 'go'}" target="_blank" rel="noopener" href="https://wa.me/254${esc(String(s.whatsapp).slice(1))}">WhatsApp ${esc(s.whatsapp)}</a>` : ''}
              </div>`
           : `<div class="pay-state" role="status">
                <b>No support number is published yet</b>
                <p class="small">The owner has not added a Get Help number. You can still track this order below, or use the contact page for social links.</p>
              </div>`
       }
       <div class="row" style="margin-top:12px">
         <a class="btn line" href="/contact">Contact options</a>
         <a class="btn line" href="/track">Track an order</a>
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

  /* auth + staff order desk */
  'auth-signout': () => signOut(),
  'staff-sound': () => {
    setSound(!soundEnabled());
    if (soundEnabled()) beep();
    const board = kitchenBoard();
    if (board) renderStaffBoard(board, { force: true });
  },
  'staff-refresh': async () => {
    try {
      const board = await api.staffBoard(0);
      rememberBoard(board);
      renderStaffBoard(board, { force: true });
      toast('Orders refreshed.');
    } catch (err) {
      toast(err.message, 'err');
    }
  },
  'staff-filter': (key) => {
    setStaffFilter(key);
    const board = kitchenBoard();
    if (board) renderStaffBoard(board, { force: true });
  },
  'staff-open': async (id) => {
    clearDrafts(`st-${id}`, `rn-${id}`, `rp-${id}`, `cr-${id}`);
    try {
      const detail = await api.staffOrder(id);
      openDialog('mid', staffOrderDialog(detail), `Order ${id}`);
    } catch (err) {
      toast(err.message, 'err');
    }
  },
  'staff-status': async (arg) => {
    const [id, status] = String(arg ?? '').split('|');
    try {
      await api.staffSetStatus(id, status);
      toast(`Order ${id} updated.`);
      closeDialog();
      const board = await api.staffBoard(0);
      rememberBoard(board);
      renderStaffBoard(board, { force: true });
    } catch (err) {
      toast(err.message, 'err');
    }
  },
  'dash-menu': () => document.querySelector('.dash-side')?.classList.toggle('is-open'),

  /* owner */
  'owner-refresh': () => afterAdminRender(currentRoute.arg ?? 'today'),
  'owner-status': async (arg) => {
    const [id, status] = String(arg ?? '').split('|');
    try {
      await api.adminSetOrderStatus(id, status);
      toast(`Order ${id} updated.`);
      await afterAdminRender('orders');
    } catch (err) {
      toast(err.message, 'err');
    }
  },
  'owner-orders-filter': async (status) => {
    state.adminFilter.ordersStatus = status || '';
    state.adminFilter.ordersPage = 1;
    await afterAdminRender('orders');
  },
  'owner-staff-edit': (id) => {
    const account = (ownerTabData.team?.staff?.staff ?? []).find((s) => s.id === id);
    if (!account) return;
    clearDrafts('se-name', 'se-username', 'se-role');
    openDialog('mid', ownerStaffDialog(account), `Edit ${account.name}`);
  },
  'owner-mpesa-test': async () => {
    try {
      const res = await api.adminMpesaTest();
      toast(res.message);
    } catch (err) {
      toast(err.message, 'err');
    }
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
    await afterAdminRender('pricing');
    toast('Zone removed.');
  },
  'owner-coupon': async (id) => {
    const coupon = (ownerTabData.pricing?.coupons ?? []).find((c) => c.id === Number(id));
    await api.adminUpdateCoupon(Number(id), { active: coupon?.active !== 1 });
    await afterAdminRender('pricing');
    toast(coupon?.active === 1 ? 'Coupon paused.' : 'Coupon activated.');
  },
  'owner-delete-coupon': async (id) => {
    await api.adminDeleteCoupon(Number(id));
    await afterAdminRender('pricing');
    toast('Coupon deleted.');
  },
  'owner-staff-pause': async (id) => {
    const person = (ownerTabData.team?.staff?.staff ?? []).find((s) => s.id === id);
    await api.adminUpdateStaff(id, { active: person?.active !== 1 });
    await afterAdminRender('team');
  },
  'owner-staff-pin': (id) => {
    const person = (ownerTabData.team?.staff?.staff ?? []).find((s) => s.id === id);
    clearDrafts('newpin');
    openDialog(
      'mid',
      `<h2 style="font-size:30px">Reset ${esc(person?.name ?? 'account')}’s password</h2>
       <p class="muted small" style="margin-block:8px 14px">Any open session for this account ends immediately. Passwords are stored only as salted hashes.</p>
       <form class="stack" data-form="staffpin" data-id="${esc(id)}" novalidate style="align-items:stretch">
         <div class="f"><label for="i-newpin">New password or PIN (4–32 characters)</label>
           <input id="i-newpin" data-bind="newpin" type="password" maxlength="32" autocomplete="new-password"></div>
         <div class="row">${btn('owner-pin-save', 'Save password', 'go', id)}${btn('close', 'Cancel', 'line')}</div>
       </form>`,
      'Reset password',
    );
  },
  'owner-pin-save': () => {
    document.querySelector('[data-form=staffpin]')?.requestSubmit();
  },
  'owner-staff-revoke': (id) => {
    const person = (ownerTabData.team?.staff?.staff ?? []).find((s) => s.id === id);
    openDialog(
      'mid',
      `<h2 style="font-size:30px">Delete ${esc(person?.name ?? 'this account')}?</h2>
       <p style="margin-block:14px 22px">Their password and any open session stop working immediately. Past actions stay in the audit log.</p>
       <div class="row">${btn('owner-staff-revoke-yes', 'Delete account', 'go', id)}${btn('close', 'Keep account', 'line')}</div>`,
      'Delete account',
    );
  },
  'owner-staff-revoke-yes': async (id) => {
    await api.adminRevokeStaff(id);
    closeDialog();
    await afterAdminRender('team');
    toast('Account deleted.');
  },
  'owner-offline': async () => {
    const offline = !(ownerTabData.team?.settings?.offline === true);
    await api.adminSaveSettings({ offline });
    await refreshPublicData();
    await afterAdminRender('team');
    toast(`Offline receipts ${offline ? 'allowed' : 'switched off'}.`);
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
    clearOwnerOrderDrafts();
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

  'owner-receipt': (id) => {
    const existing = (ownerTabData.orders?.orders ?? []).find((o) => o.id === id);
    const prefill = existing?.claimed_receipt ?? '';
    clearDrafts('or-receipt');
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
    clearDrafts('or-rider-name', 'or-rider-phone');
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
  const capability = access.get(id) ?? {};
  try {
    const data = await api.getOrder(id, capability);
    trackedOrder = data.order;
    trackVerifiedPurchaseOnce(data.order);
    if (currentRoute.name === 'track' && $('#main')) {
      $('#main').innerHTML = trackerView(data.order, { token: capability.token });
    }
  } catch (err) {
    /* Polling retries, but never fail an explicit action silently. */
    if (currentRoute.name === 'track') toast(err?.message ?? 'Could not refresh this order.');
  }
}

async function refreshKitchen() {
  const board = await api.staffBoard(0);
  rememberBoard(board);
  renderStaffBoard(board);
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
      await afterAdminRender('settings');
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
    if (bag.dropped()) {
      toast('Remove the sold-out items from your bag first.', 'err');
      render();
      return;
    }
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
    const signature = JSON.stringify([
      bag.payload(),
      state.coupon.code,
      phone,
      customer['c-area'],
    ]);
    if (!pendingOrderRequest || pendingOrderRequest.signature !== signature) {
      pendingOrderRequest = {
        signature,
        id: `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
      };
    }
    const requestId = pendingOrderRequest.id;
    const expectedSubtotal = bag.subtotal();
    const expectedDiscount = computeCouponDiscount(state.coupon, expectedSubtotal);
    const expectedArea = (state.boot?.areas ?? []).find((a) => a.name === customer['c-area']);
    const expectedTotal = Math.max(0, expectedSubtotal - expectedDiscount) + (expectedArea?.fee ?? 0);
    const analyticsItems = bag.live().map((l) => {
      const p = bag.product(l.id);
      return { id: l.id, name: p?.name ?? l.id, price: p?.price ?? 0, qty: l.qty };
    });

    try {
      const res = await api.createOrder(orderPayload(customer, phone), requestId);
      const order = res.order;
      pendingOrderRequest = null;
      const priceChanged = Number(order.total) !== expectedTotal;
      const couponDropped =
        res.couponDropped === true ||
        Boolean(state.coupon.code && expectedDiscount > 0 && Number(order.discount) === 0);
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
      if (priceChanged) {
        toast(
          `Prices changed while you were ordering. Order ${order.id} total is now ${ksh(order.total)}.`,
          'err',
        );
      } else if (couponDropped) {
        toast(
          `That code is no longer available, so ${order.id} was placed without it. Total ${ksh(order.total)}.`,
          'err',
        );
      } else {
        toast('Order placed. You will receive a message if your order is confirmed.');
      }
    } catch (err) {
      if (placeBtn) placeBtn.disabled = false;
      form.querySelectorAll('button').forEach((b) => (b.disabled = false));
      if (err?.status === 409) pendingOrderRequest = null;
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

  async login() {
    const username = val('auth-username');
    const password = val('auth-password');
    state.errors = {};
    if (!username) {
      state.errors['auth-username'] = 'Enter your username.';
      $('#main').innerHTML = loginView();
      focusFirstError();
      return;
    }
    if (!password) {
      state.errors['auth-password'] = 'Enter your password or PIN.';
      $('#main').innerHTML = loginView();
      focusFirstError();
      return;
    }
    try {
      const res = await api.authLogin(username, password);
      delete state.drafts['auth-username'];
      delete state.drafts['auth-password'];
      state.errors = {};
      adminSessionChecked = true;
      if (res.role === 'admin') {
        state.owner = true;
        state.ownerName = res.user?.name ?? 'Administrator';
        ownerTabData = {};
        ownerTabSignatures.clear();
        staffSession = null;
        go('/admin/today');
        afterAdminRender('today');
        toast(`Signed in as ${res.user?.name ?? 'Administrator'}.`);
      } else {
        state.owner = false;
        state.ownerName = null;
        ownerTabData = {};
        ownerTabSignatures.clear();
        staffSession = res.user;
        go('/staff');
        resetBoardClock();
        render();
        toast(`Signed in as ${res.user?.name ?? 'staff'}.`);
      }
    } catch (err) {
      state.errors = err.fields ?? { 'auth-password': err.message };
      $('#main').innerHTML = loginView(err.message);
      focusFirstError();
    }
  },

  async staffsearch(form) {
    const q = form.querySelector('[data-bind=staffQuery]')?.value ?? '';
    setStaffQuery(q);
    const board = kitchenBoard();
    if (board) {
      renderStaffBoard(board, { force: true });
      const input = $('#main [data-bind=staffQuery]');
      if (input) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    }
  },

  async staffstatus(form) {
    const id = form.dataset.id;
    const status = val(`st-${id}`);
    const extra = {
      riderName: val(`rn-${id}`),
      riderPhone: val(`rp-${id}`),
      reason: val(`cr-${id}`),
    };
    try {
      const res = await api.staffSetStatus(id, status, extra);
      state.errors = {};
      closeDialog();
      toast(res.message ?? `Order ${id} updated.`);
      const board = await api.staffBoard(0);
      rememberBoard(board);
      renderStaffBoard(board, { force: true });
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      focusFirstError();
    }
  },

  async ownerstatus(form) {
    const id = form.dataset.id;
    const extra = {
      riderName: val('ost-rider'),
      riderPhone: val('ost-rider-phone'),
      reason: val('ost-reason'),
    };
    try {
      const res = await api.adminSetOrderStatus(id, val('ost-status'), extra);
      state.errors = {};
      closeDialog();
      toast(res.message ?? `Order ${id} updated.`);
      await refreshOrderViews();
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      focusFirstError();
    }
  },

  async staffedit(form) {
    const id = form.dataset.id;
    try {
      await api.adminUpdateStaff(id, {
        name: val('se-name'),
        username: val('se-username'),
        accountRole: val('se-role', 'staff'),
      });
      state.errors = {};
      closeDialog();
      toast('Account saved.');
      await afterAdminRender('team');
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      focusFirstError();
    }
  },

  async pricing(form) {
    const data = ownerTabData.pricing ?? {};
    const readText = (key, fallback) => {
      const el = form.querySelector(`[data-bind="${key}"]`);
      return el ? String(el.value).trim() : String(fallback ?? '');
    };
    const readNum = (key, fallback) => {
      const n = Number(readText(key, fallback));
      return Number.isFinite(n) ? n : fallback;
    };
    try {
      const res = await api.adminSavePricing({
        prices: (data.products ?? []).map((p) => ({
          id: p.id,
          price: readNum(`price-${p.id}`, p.price),
        })),
        zones: (data.areas ?? []).map((a) => ({
          id: a.id,
          name: readText(`zone-name-${a.id}`, a.name),
          kind: readText(`zone-kind-${a.id}`, a.kind),
          fee: readNum(`zone-fee-${a.id}`, a.fee),
        })),
        coupons: (data.coupons ?? []).map((c) => {
          const kind = readText(`ck-${c.id}`, c.kind);
          const value = readNum(`cv-${c.id}`, c.kind === 'pct' ? c.pct : c.amount);
          return {
            id: c.id,
            kind,
            pct: kind === 'pct' ? value : 0,
            amount: kind === 'fixed' ? value : 0,
            minSpend: readNum(`cm-${c.id}`, c.minSpend ?? 0),
          };
        }),
      });
      state.errors = {};
      await refreshPublicData();
      toast(res.message ?? 'Pricing saved.');
      await afterAdminRender('pricing');
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      reRenderOwner();
      const first = Object.keys(state.errors)[0] ?? '';
      const match = first.match(/^(an|af|pp|nc)-(.+)$/);
      const prefix = { an: 'zone-name', af: 'zone-fee', pp: 'price', nc: 'coupon-value' }[match?.[1]];
      if (match && prefix) document.getElementById(`i-${prefix}-${match[2]}`)?.focus();
      else focusFirstError();
    }
  },

  async mpesa() {
    try {
      const offline = $('#main [data-bind=k-offline]')?.checked === true;
      await api.adminSaveSettings({
        mpesaTill: val('k-till'),
        mpesaPaybill: val('k-paybill'),
        mpesaAccount: val('k-account'),
        paystackPublicKey: val('k-pk'),
        mpesaInstructions: val('k-instructions'),
        offline,
      });
      state.errors = {};
      await refreshPublicData();
      toast('M-Pesa settings saved.');
      await afterAdminRender('mpesa');
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      reRenderOwner();
      focusFirstError();
    }
  },

  async deliverytimes() {
    try {
      await api.adminSaveSettings({
        expectedMinutes: Number(val('k-expected')),
        overdueMinutes: Number(val('k-overdue')),
      });
      state.errors = {};
      toast('Order timing saved.');
      await afterAdminRender('settings');
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      reRenderOwner();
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
      ['pn', 'ps', 'pp', 'pd', 'pm', 'pt', 'po'].forEach((prefix) =>
        delete state.drafts[`${prefix}-${id}`],
      );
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

  async newarea() {
    try {
      await api.adminCreateArea(val('na-name'), Number(val('na-fee')), val('na-kind', 'rider'));
      delete state.drafts['na-name'];
      delete state.drafts['na-fee'];
      await refreshPublicData();
      toast('Zone added.');
      await afterAdminRender('pricing');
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
      await afterAdminRender('pricing');
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      reRenderOwner();
      focusFirstError();
    }
  },

  async newstaff() {
    try {
      await api.adminCreateStaff({
        name: val('ns-name'),
        username: val('ns-username'),
        password: val('ns-password'),
        accountRole: val('ns-role', 'staff'),
      });
      ['ns-name', 'ns-username', 'ns-password'].forEach((k) => delete state.drafts[k]);
      state.errors = {};
      toast('Account created.');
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
      await api.adminUpdateStaff(id, { password: val('newpin') });
      delete state.drafts.newpin;
      closeDialog();
      toast('Password reset. Their open sessions have ended.');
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
        supportPhone: val('k-support-phone'),
        deliveryNote: val('k-delivery-note'),
      });
      state.errors = {};
      await refreshPublicData();
      toast('Contact details saved.');
      renderFooter(currentRoute);
      await afterAdminRender('settings');
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      reRenderOwner();
      focusFirstError();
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
    clearOwnerOrderDrafts();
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
      await refreshOrderViews();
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
      await refreshOrderViews();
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
