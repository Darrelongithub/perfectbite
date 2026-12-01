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
import { parseLocation, hashToPath, go, installLinkHandler, TITLES } from './router.js';
import { renderHeader, renderFooter, toggleTheme, onScroll } from './views/chrome.js';
import {
  heroInfo,
  productView,
  aboutView,
  faqView,
  contactView,
  notFound,
} from './views/home.js';
import { heroPackCta, landingView, orderView } from './views/marketing.js';
import {
  bagDialog,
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
  ownerAudit,
  ownerSettings,
  ownerMpesa,
  ownerPricing,
  ownerStaffDialog,
} from './views/admin.js';

async function refreshPublicData() {
  try {
    state.boot = await api.bootstrap();
  } catch {
    /* next navigation will retry */
  }
}

function pageTitle(r) {
  if (r.name === 'home') {
    return 'Handcrafted 800g Gourmet Sausages in Nairobi — Real Meat, No Filler';
  }
  const name = TITLES[r.name] ?? 'Perfect Bite 254';
  return `${name} · Perfect Bite 254`;
}

/* -------------------------------------------------------------------------- */
/* Boot                                                                       */
/* -------------------------------------------------------------------------- */
let staffSession = null;
let adminSessionChecked = false;
let staffBoardSignature = '';
let ownerConfigured = true;

const loginHint = () =>
  ownerConfigured
    ? ''
    : 'Administrator credentials have not been provisioned for this environment yet.';

async function boot() {
  theme.apply();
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

  state.ready = true;
  renderFooter(route());
  navigate({ first: true });
}

/**
 * Mirrors the server's answer into local state. The cookie is HttpOnly, so this
 * is display state only — every API call re-checks the role on the server.
 */
function applySession(session) {
  if (typeof session?.ownerConfigured === 'boolean') {
    ownerConfigured = session.ownerConfigured;
  }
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
  if (r.name !== 'kitchen') {
    stopStaffPolling();
    staffBoardSignature = '';
  }

  renderHeader(r);
  renderFooter(r);

  const main = $('#main');
  let html = '';
  try {
    switch (r.name) {
      case 'home':
        html = landingView();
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

  if (r.name === 'home') {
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
            go('/admin', { replace: true });
          } else if (currentRoute.name === 'kitchen') {
            $('#main').innerHTML = loginView('', loginHint());
          }
        })
        .catch(() => {});
    } else if (state.owner) {
      queueMicrotask(() => go('/admin', { replace: true }));
    }
    return loginView('', loginHint());
  }
  return '<div class="dash-loading"><p class="muted">Loading your orders…</p></div>';
}

/**
 * Redraw the staff board only when its data changed. Rendering every four
 * seconds used to wipe the search box and steal focus while a staff member
 * was typing. Focus and caret are restored when a redraw is needed.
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
    go('/admin', { replace: true });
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

function loadAdmin(tab) {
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
            go('/staff', { replace: true });
          } else if (currentRoute.name === 'admin') {
            $('#main').innerHTML = loginView('', loginHint());
          }
        })
        .catch(() => {});
    }
    return loginView('', loginHint());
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
    case 'pricing':
      return ownerPricing(data);
    case 'team':
      return ownerTeam(data.staff ?? data);
    case 'mpesa':
      return ownerMpesa(data);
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
      toast('Signed out. Sign in again.', 'err');
      render();
    } else {
      toast(err?.message ?? 'Could not load that section.', 'err');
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
    case 'menu':
      return api.adminProducts();
    case 'pricing':
      return api.adminPricing();
    case 'team': {
      const staff = await api.adminStaff();
      return { staff };
    }
    case 'mpesa':
      return api.adminMpesa();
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
  resetBoardClock();
  render();
  toast('Signed out.');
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
      main.innerHTML = landingView();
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
      else if (trackedOrder)
        main.innerHTML = trackerView(trackedOrder, {
          mpesa: trackedMpesa,
          payment: trackedPayment,
          contact: trackedContact,
        });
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
  if (heroEl) heroEl.style.setProperty('--tone', p.tone || '#5C1F1A');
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
      if (e.clientX - box.left > box.width * 0.74) {
        to += e.clientY - box.top > box.height / 2 ? 1 : -1;
      }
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
let trackedMpesa = null;
let trackedPayment = null;
let trackedContact = null;
/**
 * One request id per unchanged checkout. If the network drops after the server
 * created the order, pressing Place order again reuses this id and the server
 * returns the same order instead of creating a second one.
 */
let pendingOrderRequest = null;

async function openTracker(id, token) {
  state.payOtpRef = null;
  /* Receipt and OTP drafts belong to one order, never to the next. */
  if (trackedOrder?.id !== id) {
    delete state.drafts['claim-receipt'];
    delete state.drafts['pay-otp'];
    state.errors = {};
  }
  const capability = access.get(id) ?? (token ? { token } : null);
  if (capability?.token && !access.get(id)) access.grant(id, capability.token, capability.phone);
  const main = $('#main');

  const draw = (data) => {
    trackedOrder = data.order;
    if (data.mpesa) trackedMpesa = data.mpesa;
    if (data.payment) trackedPayment = data.payment;
    if (data.contact) trackedContact = data.contact;
    if (currentRoute.name !== 'track') return;
    main.innerHTML = trackerView(data.order, {
      token: capability?.token,
      mpesa: data.mpesa,
      payment: data.payment,
      contact: data.contact,
    });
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
  bag: showBag,
  close: closeDialog,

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
    }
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
      state.payOtpRef = res.state === 'send_otp' ? (res.reference ?? null) : null;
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
  support: () => {
    const s = state.boot?.settings ?? {};
    const help = String(s.helpPhone ?? '').trim();
    const helpDial = help ? `+254${help.replace(/\D/g, '').replace(/^0/, '')}` : '';
    openDialog(
      'mid',
      `<div class="row between"><h2 style="font-size:32px">Get help</h2>
         <button class="icon" data-act="close" aria-label="Close">${icon('close')}</button></div>
       <p style="margin-block:12px 20px">Send us your order number and we’ll check on it right away.${help ? ' If your M-Pesa confirmation SMS is delayed, call the help line.' : ''}</p>
       <div class="row">
         ${help ? `<a class="btn go" href="tel:${esc(helpDial)}">Call help line ${esc(help)}</a>` : ''}
         ${s.whatsapp ? `<a class="btn ${help ? 'line' : 'go'}" target="_blank" rel="noopener" href="https://wa.me/254${esc(String(s.whatsapp).slice(1))}">WhatsApp ${esc(s.whatsapp)}</a>` : ''}
         ${!help && s.phone ? `<a class="btn line" href="tel:${esc(s.phone)}">Call ${esc(s.phone)}</a>` : ''}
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
  'owner-area-active': async (id) => {
    const area = (ownerTabData.pricing?.areas ?? []).find((a) => String(a.id) === String(id));
    if (!area) return;
    await api.adminUpdateArea(Number(id), { active: area.active === 0 });
    await refreshPublicData();
    await afterAdminRender('pricing');
    toast(`${area.name} ${area.active === 0 ? 'enabled' : 'paused'}.`);
  },
  'owner-delete-area': async (id) => {
    await api.adminDeleteArea(Number(id));
    await refreshPublicData();
    await afterAdminRender('pricing');
    toast('Zone removed.');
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
         <div class="f"><label for="i-newpin">New password or PIN (8–64 chars for admins, 4–64 for staff)</label>
           <input id="i-newpin" data-bind="newpin" type="password" maxlength="64" autocomplete="new-password"></div>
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
  'owner-orders-csv': async () => {
    const csv = await api.adminOrdersCSV({
      status: state.adminFilter.ordersStatus,
      q: state.adminFilter.ordersQ,
    });
    download('perfectbite-orders.csv', csv, 'text/csv;charset=utf-8');
  },
  'owner-backup-json': async () => {
    const data = await api.adminBackupJSON();
    const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
    const stamp = new Date().toISOString().slice(0, 10);
    download(`perfectbite-backup-${stamp}.json`, text, 'application/json;charset=utf-8');
    toast('Backup downloaded.');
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
    clearDrafts('ost-status', 'ost-rider', 'ost-rider-phone', 'ost-reason', 'on-note', 'oc-reason');
    openDialog('mid', ownerOrderDetailDialog(detail), `Order ${id}`);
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

function focusFirstError() {
  const first = Object.keys(state.errors)[0];
  if (first) document.getElementById(`i-${first}`)?.focus();
}

async function refreshTracker(id) {
  try {
    const data = await api.getOrder(id, access.get(id) ?? {});
    trackedOrder = data.order;
    if (data.mpesa) trackedMpesa = data.mpesa;
    if (data.payment) trackedPayment = data.payment;
    if (data.contact) trackedContact = data.contact;
    if (currentRoute.name === 'track' && $('#main')) {
      $('#main').innerHTML = trackerView(data.order, {
        mpesa: data.mpesa,
        payment: data.payment,
        contact: data.contact,
      });
    }
  } catch {
    /* polling will retry */
  }
}

/** Dialog forms are transient: never reopen one with another visit's values. */
function clearDrafts(...keys) {
  for (const key of keys) delete state.drafts[key];
}

async function refreshKitchen() {
  const board = await api.staffBoard(0);
  rememberBoard(board);
  renderStaffBoard(board, { force: true });
}

/* -------------------------------------------------------------------------- */
/* Forms                                                                      */
/* -------------------------------------------------------------------------- */
const FORM = {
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

  async order(form) {
    const { errors, customer, phone } = validateOrder();
    state.errors = Object.fromEntries(Object.entries(errors).map(([k, v]) => [k, v]));
    if (Object.keys(errors).length) {
      render();
      focusFirstError();
      return;
    }
    if (bag.dropped() > 0) {
      toast('Some items are sold out. Remove them from your bag to order.', 'err');
      render();
      return;
    }
    const placeBtn = document.getElementById('placeOrder');
    if (placeBtn) placeBtn.disabled = true;
    form.querySelectorAll('button').forEach((b) => (b.disabled = true));
    const payload = orderPayload(customer, phone);
    const signature = JSON.stringify({ items: payload.items, phone });
    if (!pendingOrderRequest || pendingOrderRequest.signature !== signature) {
      pendingOrderRequest = {
        id: `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
        signature,
      };
    }
    const requestId = pendingOrderRequest.id;

    try {
      const res = await api.createOrder(payload, requestId);
      const order = res.order;
      pendingOrderRequest = null;
      access.grant(order.id, order.trackingToken, phone);
      state.lastOrder = order;
      if (customer['c-save'] !== false && customer['c-save'] !== 'false') {
        me.save({
          name: customer['c-name'],
          phone,
          area: customer['c-area'],
          street: customer['c-street'],
          landmark: customer['c-landmark'],
          rider: customer['c-rider'],
        });
      } else {
        me.forget();
      }
      bag.clear();
      Object.keys(state.drafts)
        .filter((k) => k.startsWith('c-') || k.startsWith('note-'))
        .forEach((k) => (state.drafts[k] = ''));
      state.errors = {};
      go(`/track/${order.id}?t=${encodeURIComponent(order.trackingToken)}`);
      toast('Order placed. We’ll cook it fresh and ask for M-Pesa when it’s ready.');
    } catch (err) {
      if (placeBtn) placeBtn.disabled = false;
      form.querySelectorAll('button').forEach((b) => (b.disabled = false));
      /* A 409 means the key was spent by another phone; never reuse it. */
      if (err instanceof ApiError && err.status === 409) pendingOrderRequest = null;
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
        staffSession = null;
        go('/admin/today');
        afterAdminRender('today');
        toast(`Signed in as ${res.user?.name ?? 'Administrator'}.`);
      } else {
        state.owner = false;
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
      await afterAdminRender('orders');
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
    const read = (key, fallback) => {
      const el = form.querySelector(`[data-bind="${key}"]`);
      const raw = el ? el.value : fallback;
      const n = Number(raw);
      return Number.isFinite(n) ? n : fallback;
    };
    try {
      const res = await api.adminSavePricing({
        prices: (data.products ?? []).map((p) => ({
          id: p.id,
          price: read(`price-${p.id}`, p.price),
        })),
        fees: (data.areas ?? []).map((a) => ({
          id: a.id,
          fee: read(`fee-${a.id}`, a.fee),
        })),
      });
      state.errors = {};
      await refreshPublicData();
      toast(res.message ?? 'Pricing saved.');
      await afterAdminRender('pricing');
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      focusFirstError();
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
        mpesaPochi: val('k-pochi'),
        helpPhone: val('k-help'),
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
      });
      state.errors = {};
      toast('Turnaround target saved.');
      await afterAdminRender('settings');
    } catch (err) {
      state.errors = err.fields ?? {};
      toast(err.message, 'err');
      reRenderOwner();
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
        name: val(`pn-${id}`, existing?.name ?? ''),
        short: val(`ps-${id}`, existing?.short ?? ''),
        price: existing?.price,
        description: val(`pd-${id}`, existing?.description ?? ''),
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
      });
      ['np-name', 'np-short', 'np-price', 'np-desc'].forEach((k) => delete state.drafts[k]);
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

  async newarea() {
    try {
      await api.adminCreateArea(val('na-name'), Number(val('na-fee')), val('na-kind', 'rider'));
      delete state.drafts['na-name'];
      delete state.drafts['na-fee'];
      state.errors = {};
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
  if (fn) {
    Promise.resolve(fn(form)).catch((err) => toast(err.message ?? 'Something went wrong.', 'err'));
  }
});

document.addEventListener('input', (e) => {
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
  if (t.hasAttribute('data-rerender')) render();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $('#nav')?.classList.remove('open');
});

async function readPhoto(input) {
  const file = input.files?.[0];
  if (!file) return;
  if (file.size > 8_000_000) {
    return toast('That photo is too large. Use one under 8 MB.', 'err');
  }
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
