/**
 * Owner / Staff sign-in and dashboards (redesign).
 *
 * One login form for both roles: the backend decides from the account whether
 * the visitor gets the owner console (admin API) or the staff order desk
 * (staff API). Nothing here is decorative — every panel reads real D1 data.
 */
import { state, ksh, clock, plural, since } from '../store.js';
import { esc, btn, field, val, toast, icon } from '../ui.js';

/* -------------------------------------------------------------------------- */
/* Login                                                                      */
/* -------------------------------------------------------------------------- */
export function loginView(error = '', hint = '') {
  return `<div class="auth">
    <div class="auth-card">
      <aside class="auth-brand">
        <p class="auth-logo">Perfect Bite <span>254</span></p>
        <h1>Owner &amp; staff<br>sign in</h1>
        <p>One door for the whole shop. Owners manage the menu, staff and M-Pesa.
           Staff see incoming orders, open every detail and move them along.</p>
        <ul>
          <li>Real orders from the website</li>
          <li>Live status and overdue alerts</li>
          <li>Permissions enforced on the server</li>
        </ul>
      </aside>
      <form class="auth-form" data-form="login" novalidate>
        <h2>Sign in</h2>
        <p class="muted small">Use the username and password the owner gave you.</p>
        ${error ? `<p class="err-block" role="alert">${esc(error)}</p>` : ''}
        ${field('auth-username', 'Username', {
          attrs: 'autocapitalize="none" autocomplete="username" spellcheck="false" maxlength="32"',
        })}
        ${field('auth-password', 'Password or PIN', {
          type: 'password',
          attrs: 'autocomplete="current-password" maxlength="32"',
        })}
        <button class="btn go wide">Sign in</button>
        <p class="muted small">${
          hint || 'Forgot your password? Ask the owner to reset it from Staff accounts.'
        }</p>
        <a class="link" href="/">Back to the shop</a>
      </form>
    </div>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Shared bits                                                                */
/* -------------------------------------------------------------------------- */
const ALERT_LABELS = {
  pending: 'Pending',
  preparing: 'Preparing',
  ready: 'Ready · awaiting payment',
  paid: 'Payment confirmed',
  out: 'Out for delivery',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

export function statusBadge(order) {
  const key = order.statusKey ?? (order.cancelled ? 'cancelled' : 'pending');
  const label = order.cancelled ? 'Cancelled' : (ALERT_LABELS[key] ?? order.statusLabel ?? key);
  const cls = order.cancelled
    ? 'bad'
    : key === 'completed'
      ? 'ok'
      : key === 'paid'
        ? 'ok'
        : key === 'out'
          ? 'info'
          : key === 'ready'
            ? 'warn'
            : 'wait';
  return `<span class="badge ${cls}">${esc(label)}</span>`;
}

const overdueBadge = (o) =>
  o.overdue
    ? `<span class="badge bad" title="Expected by ${clock(o.expectedAt)}">Overdue ${o.minutesOverdue}m</span>`
    : '';

const fmtDateTime = (t) =>
  t
    ? new Date(t).toLocaleString('en-KE', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : '';

const customerBlock = (o) => `<div class="order-who">
    <b>${esc(o.customer.name)}</b>
    <a href="tel:${esc(o.customer.phone)}" class="num">${esc(o.customer.phone)}</a>
  </div>
  <p class="order-where">${esc(o.customer.street)}, ${esc(o.customer.area)}${
    o.customer.landmark ? ` · ${esc(o.customer.landmark)}` : ''
  }</p>`;

export function orderCard(o) {
  const items = o.items
    .slice(0, 3)
    .map((i) => `${i.qty}× ${esc(i.name)}`)
    .join(' · ');
  const more = o.items.length > 3 ? ` +${o.items.length - 3} more` : '';
  return `<article class="order-card ${o.overdue ? 'is-overdue' : ''}" data-order="${esc(o.id)}">
    <header>
      <b class="num">${esc(o.id)}</b>
      <span class="row" style="gap:6px;flex-wrap:wrap">${overdueBadge(o)}${statusBadge(o)}</span>
    </header>
    ${customerBlock(o)}
    <p class="order-items">${items || '<span class="muted">No items</span>'}${more}</p>
    <footer>
      <span class="order-total num">${ksh(o.total)}</span>
      <span class="muted small">${clock(o.createdAt)} · ${since(o.createdAt)}</span>
      ${btn('staff-open', 'Open order', 'line sm', o.id)}
    </footer>
  </article>`;
}

/* -------------------------------------------------------------------------- */
/* Staff dashboard                                                            */
/* -------------------------------------------------------------------------- */
export const STAFF_FILTERS = [
  ['inbox', 'Incoming'],
  ['active', 'Active'],
  ['pending', 'Pending'],
  ['overdue', 'Overdue'],
  ['ready', 'Ready'],
  ['out', 'Out for delivery'],
  ['completed', 'Completed'],
  ['cancelled', 'Cancelled'],
];

let staffFilter = 'inbox';
let staffQuery = '';

export const setStaffFilter = (key) => {
  staffFilter = STAFF_FILTERS.some(([k]) => k === key) ? key : 'inbox';
  state.drafts.staffQuery = '';
  staffQuery = '';
};
export const getStaffFilter = () => staffFilter;
export const setStaffQuery = (q) => {
  staffQuery = String(q ?? '').trim();
  state.drafts.staffQuery = staffQuery;
};

function matchesFilter(o, filter) {
  switch (filter) {
    case 'inbox':
      return o.status === 0 && !o.cancelled;
    case 'active':
      return o.status >= 1 && o.status <= 4 && !o.cancelled;
    case 'pending':
      return (o.status === 0 || o.status === 2) && !o.cancelled;
    case 'overdue':
      return o.overdue;
    case 'ready':
      return o.status === 2 && !o.cancelled;
    case 'out':
      return o.status === 4 && !o.cancelled;
    case 'completed':
      return o.status === 5 && !o.cancelled;
    case 'cancelled':
      return Boolean(o.cancelled);
    default:
      return true;
  }
}

function matchesQuery(o, q) {
  if (!q) return true;
  const needle = q.toLowerCase();
  return [
    o.id,
    o.customer?.name,
    o.customer?.phone,
    o.customer?.area,
    o.customer?.street,
    o.items?.map((i) => i.name).join(' '),
  ]
    .filter(Boolean)
    .some((v) => String(v).toLowerCase().includes(needle));
}

export function staffDashboardView(board) {
  const who = board.staff ?? {};
  const all = [...(board.orders ?? []), ...(board.completed ?? []), ...(board.cancelled ?? [])];
  const counts = board.counts ?? {};
  const list = all
    .filter((o) => matchesFilter(o, staffFilter))
    .filter((o) => matchesQuery(o, staffQuery))
    .sort((a, b) => {
      if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
      return a.createdAt - b.createdAt;
    });

  return `<div class="dash">
    ${staffSide(who, counts)}
    <main class="dash-main">
      <header class="dash-top">
        <div>
          <h1>Order desk</h1>
          <p class="muted small">Live orders · updates every 4 seconds${state.offline ? ' · offline' : ''}</p>
        </div>
        <div class="row dash-actions">
          ${btn('staff-refresh', 'Refresh', 'line sm')}
          ${btn('staff-sound', soundEnabled() ? 'Sound on' : 'Sound off', 'line sm', '', `aria-pressed="${soundEnabled()}"`)}
          ${btn('auth-signout', 'Sign Out', 'line sm')}
        </div>
      </header>

      <div class="dash-stats">
        <button type="button" class="stat ${staffFilter === 'inbox' ? 'is-on' : ''}" data-act="staff-filter" data-arg="inbox">
          <span>Incoming</span><b>${counts.incoming ?? 0}</b>
        </button>
        <button type="button" class="stat ${staffFilter === 'active' ? 'is-on' : ''}" data-act="staff-filter" data-arg="active">
          <span>Active</span><b>${counts.active ?? 0}</b>
        </button>
        <button type="button" class="stat ${staffFilter === 'overdue' ? 'is-on danger' : 'danger'}" data-act="staff-filter" data-arg="overdue">
          <span>Overdue</span><b>${counts.overdue ?? 0}</b>
        </button>
        <button type="button" class="stat ${staffFilter === 'completed' ? 'is-on' : ''}" data-act="staff-filter" data-arg="completed">
          <span>Completed today</span><b>${counts.completedToday ?? 0}</b>
        </button>
      </div>

      <div class="dash-toolbar">
        <div class="filters" role="group" aria-label="Filter orders">
          ${STAFF_FILTERS.map(
            ([key, label]) =>
              `<button type="button" class="pill ${key === staffFilter ? 'is-on' : ''}" data-act="staff-filter" data-arg="${key}">${label}${
                key === 'overdue' && counts.overdue ? ` <em>${counts.overdue}</em>` : ''
              }</button>`,
          ).join('')}
        </div>
        <form class="search-inline" data-form="staffsearch" novalidate>
          <input type="search" data-bind="staffQuery" value="${esc(staffQuery)}" placeholder="Search order #, name, phone, dish…" aria-label="Search orders">
        </form>
      </div>

      <div class="orders-grid">
        ${list.map(orderCard).join('') || `<p class="muted">${staffFilter === 'inbox' ? 'No new orders right now. New orders appear here automatically.' : 'Nothing in this view.'}</p>`}
      </div>

      <p class="muted small" style="margin-top:24px">
        ${plural(counts.all ?? all.length, 'order')} in the last window ·
        Expected turnaround ${board.settings?.expectedMinutes ?? 90} min ·
        ${board.offlinePayments ? 'Offline M-Pesa receipts are ON' : 'Payment is confirmed by M-Pesa only'}
      </p>
    </main>
  </div>`;
}

function staffSide(who, counts) {
  return `<aside class="dash-side">
    <div class="dash-brand"><span>Perfect Bite</span> <b>254</b></div>
    <div class="dash-user">
      <span class="avatar">${esc((who.name ?? 'S').slice(0, 1).toUpperCase())}</span>
      <span><b>${esc(who.name ?? 'Staff')}</b><br><small class="muted">${esc(who.username ?? '')} · staff</small></span>
    </div>
    <nav class="dash-nav" aria-label="Order views">
      ${STAFF_FILTERS.map(
        ([key, label]) =>
          `<button type="button" class="${key === staffFilter ? 'is-on' : ''}" data-act="staff-filter" data-arg="${key}">
            ${label}${
              key === 'overdue' && counts.overdue
                ? `<em class="count danger">${counts.overdue}</em>`
                : key === 'inbox' && counts.incoming
                  ? `<em class="count">${counts.incoming}</em>`
                  : ''
            }
          </button>`,
      ).join('')}
    </nav>
    <div class="dash-side-foot">
      <p class="muted small">Signed in as staff. Menu, staff accounts and M-Pesa settings are owner-only.</p>
      <button type="button" class="btn line sm wide" data-act="auth-signout">Sign Out</button>
    </div>
  </aside>`;
}

/* -------------------------------------------------------------------------- */
/* Full order detail (staff + owner)                                          */
/* -------------------------------------------------------------------------- */
export function staffOrderDialog(detail) {
  const o = detail.order;
  const events = detail.events ?? [];
  const locked = Boolean(o.cancelled) || o.status === 5;
  /*
   * Only offer transitions the server will actually accept. Status 3 is set by
   * a verified M-Pesa payment or the owner recording a receipt, never from this
   * menu; 4 and 5 need that paid receipt first; cancellation is only possible
   * while an order is unpaid.
   */
  const options = [
    ['0', 'Pending'],
    ['1', 'Accepted / Preparing'],
    ['2', 'Ready — awaiting payment'],
    ...(o.paid ? [['4', 'Out for delivery'], ['5', 'Completed']] : []),
    ...(!o.paid ? [['cancelled', 'Cancelled (unpaid only)']] : []),
  ];
  if (!options.some(([value]) => Number(value) === o.status)) {
    options.splice(2, 0, [String(o.status), `Current: ${o.statusLabel ?? o.status}`]);
  }

  return `<div class="order-detail">
    <header class="order-detail-head">
      <div>
        <h2>Order ${esc(o.id)}</h2>
        <p class="muted small">Placed ${fmtDateTime(o.createdAt)} · ${since(o.createdAt)}${
          o.expectedAt ? ` · expected by ${clock(o.expectedAt)}` : ''
        }</p>
      </div>
      <div class="row" style="gap:6px">${o.overdue ? overdueBadge(o) : ''}${statusBadge(o)}
        <button class="icon" data-act="close" aria-label="Close">${icon('close')}</button>
      </div>
    </header>

    ${o.overdue ? `<p class="err-block" role="alert">Overdue by ${o.minutesOverdue} minutes. Call the customer and move this order on.</p>` : ''}

    <div class="detail-grid">
      <section>
        <h3>Customer</h3>
        <p class="detail-name">${esc(o.customer.name)}</p>
        <p><a href="tel:${esc(o.customer.phone)}" class="num">${esc(o.customer.phone)}</a></p>
        <h3>Delivery</h3>
        <p>${esc(o.customer.street)}<br>${esc(o.customer.area)}${
          o.customer.constituency ? `, ${esc(o.customer.constituency)}` : ''
        }<br>${esc(o.customer.county ?? 'Nairobi')}${
          o.customer.landmark ? `<br><span class="muted small">Landmark: ${esc(o.customer.landmark)}</span>` : ''
        }</p>
        <h3>Instructions</h3>
        <p>${o.customer.riderNote ? esc(o.customer.riderNote) : '<span class="muted">None</span>'}</p>
      </section>

      <section>
        <h3>Items</h3>
        <table class="tbl compact">
          <thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Price</th><th class="num">Line</th></tr></thead>
          <tbody>
            ${o.items
              .map(
                (i) => `<tr>
                  <td>${esc(i.name)}${i.note ? `<br><span class="muted small">${esc(i.note)}</span>` : ''}</td>
                  <td class="num">${i.qty}</td>
                  <td class="num">${ksh(i.price)}</td>
                  <td class="num">${ksh(i.lineTotal)}</td>
                </tr>`,
              )
              .join('')}
          </tbody>
        </table>
        <dl class="totals">
          <div><dt>Subtotal</dt><dd>${ksh(o.subtotal)}</dd></div>
          ${o.discount ? `<div><dt>Discount</dt><dd>−${ksh(o.discount)}</dd></div>` : ''}
          <div><dt>Delivery</dt><dd>${ksh(o.fee)}</dd></div>
          <div class="grand"><dt>Total</dt><dd>${ksh(o.total)}</dd></div>
        </dl>
        <p class="small ${o.paid ? '' : 'err'}">
          ${o.paid ? `Paid · receipt ${esc(o.receipt)}${o.paymentMethod ? ` (${esc(o.paymentMethod)})` : ''}` : 'Not paid yet'}
        </p>
        ${o.rider ? `<p class="small">Rider: <b>${esc(o.rider.name)}</b> · <span class="num">${esc(o.rider.phone)}</span></p>` : ''}
      </section>
    </div>

    ${
      locked
        ? `<p class="muted small">${
            o.cancelled ? `Cancelled: ${esc(o.cancelReason || 'no reason recorded')}` : 'Completed — no further status changes.'
          }</p>`
        : `<form class="panel stack status-form" data-form="staffstatus" data-id="${esc(o.id)}" novalidate>
            <h3>Update status</h3>
            <div class="form-grid">
              ${field(`st-${o.id}`, 'Status', {
                value: String(o.status),
                options,
              })}
              ${field(`rn-${o.id}`, 'Rider name (for dispatch)', {
                value: o.rider?.name ?? '',
              })}
              ${field(`rp-${o.id}`, 'Rider phone (for dispatch)', {
                type: 'tel',
                value: o.rider?.phone ?? '',
                hint: '07XX XXX XXX',
              })}
              ${field(`cr-${o.id}`, 'Cancel reason (if cancelling)', {
                value: o.cancelReason ?? '',
                cls: 'full',
              })}
            </div>
            <div class="row">
              <button class="btn go sm">Save status</button>
              <span class="muted small">${
                o.paid
                  ? 'Paid — you can dispatch or complete this order.'
                  : 'Not paid yet. Payment is confirmed by M-Pesa or the owner recording a receipt; until then dispatch and completion stay locked.'
              }</span>
            </div>
          </form>`
    }

    ${
      events.length
        ? `<details class="timeline"><summary class="muted small">Activity (${events.length})</summary>
             <ol>${events
               .map(
                 (e) =>
                   `<li><span class="muted small">${clock(e.at)}</span> <b>${esc(e.actor)}</b> ${esc(e.action)} ${
                     e.detail ? `<span class="muted">${esc(e.detail)}</span>` : ''
                   }</li>`,
               )
               .join('')}</ol>
           </details>`
        : ''
    }
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Owner console shell (sidebar)                                              */
/* -------------------------------------------------------------------------- */
export const OWNER_NAV = [
  {
    label: 'Operations',
    items: [
      ['today', 'Overview', 'grid'],
      ['orders', 'Orders', 'bag'],
      ['reviews', 'Reviews', 'star'],
      ['leads', 'Leads', 'inbox'],
    ],
  },
  {
    label: 'Catalogue',
    items: [
      ['menu', 'Menu & stock', 'menu'],
      ['pricing', 'Pricing & delivery', 'tag'],
    ],
  },
  {
    label: 'Team & payments',
    items: [
      ['team', 'Staff accounts', 'users'],
      ['mpesa', 'M-Pesa', 'wallet'],
    ],
  },
  {
    label: 'System',
    items: [
      ['audit', 'Audit log', 'clock'],
      ['settings', 'Settings', 'cog'],
    ],
  },
];

const NAV_ICONS = {
  grid: '<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/>',
  bag: '<path d="M5 8h14l-1 12H6L5 8z"/><path d="M9 9V7a3 3 0 0 1 6 0v2"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h10"/>',
  tag: '<path d="M4 12.5V5h7.5L20 13.5 13.5 20z"/><circle cx="8" cy="8.5" r="1.4"/>',
  truck: '<path d="M3 7h11v9H3zM14 10h4l3 3v3h-7z"/><circle cx="7" cy="18" r="1.6"/><circle cx="17.5" cy="18" r="1.6"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><path d="M16 6.5a3 3 0 0 1 0 5.6M17 19a5 5 0 0 0-1.6-3.7"/>',
  wallet: '<path d="M3 7h16v11H3z"/><path d="M3 10h18"/><circle cx="16.5" cy="14" r="1.2"/>',
  spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>',
  star: '<path d="M12 3.6l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.5 9.8l5.9-.9z"/>',
  chart: '<path d="M4 20V9M10 20V4M16 20v-7M22 20H2"/>',
  inbox: '<path d="M4 4h16v16H4z"/><path d="M4 13h5l1.5 2h3L15 13h5"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5.5l3.5 2"/>',
  cog: '<circle cx="12" cy="12" r="3.2"/><path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6"/>',
};

const navIcon = (name) =>
  `<svg class="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${NAV_ICONS[name] ?? ''}</svg>`;

export function ownerShell(tab, body, today = {}) {
  const counts = {
    open: today?.stats?.openOrders ?? 0,
    overdue: today?.stuckOrders?.length ?? 0,
  };
  const title = OWNER_NAV.flatMap((g) => g.items).find(([key]) => key === tab)?.[1] ?? 'Overview';

  return `<div class="dash">
    <aside class="dash-side">
      <div class="dash-brand"><span>Perfect Bite</span> <b>254</b></div>
      <div class="dash-user">
        <span class="avatar owner">A</span>
        <span><b>${esc(state.ownerName ?? 'Administrator')}</b><br><small class="muted">owner · full access</small></span>
      </div>
      <nav class="dash-nav" aria-label="Admin sections">
        ${OWNER_NAV.map(
          (group) => `<p class="dash-nav-label">${group.label}</p>
            ${group.items
              .map(
                ([key, label, iconName]) =>
                  `<a href="/admin/${key}" class="${key === tab ? 'is-on' : ''}">
                    ${navIcon(iconName)}<span>${label}</span>
                    ${
                      key === 'orders' && counts.open
                        ? `<em class="count">${counts.open}</em>`
                        : key === 'today' && counts.overdue
                          ? `<em class="count danger">${counts.overdue}</em>`
                          : ''
                    }
                  </a>`,
              )
              .join('')}`,
        ).join('')}
      </nav>
      <div class="dash-side-foot">
        <p class="muted small">Admin console · every change is written to the audit log.</p>
        <button type="button" class="btn line sm wide" data-act="auth-signout">Sign Out</button>
      </div>
    </aside>
    <main class="dash-main">
      <header class="dash-top">
        <div>
          <h1>${esc(title)}</h1>
          <p class="muted small">${state.boot?.demoMode ? 'Pitch preview — live demo database.' : 'Live shop operations.'}</p>
        </div>
        <div class="row dash-actions">
          ${btn('owner-refresh', 'Refresh', 'line sm')}
          <a class="btn line sm" href="/" target="_blank" rel="noopener">View shop</a>
          <button type="button" class="btn line sm mobile-only" data-act="dash-menu" aria-label="Menu">Menu</button>
        </div>
      </header>
      ${body}
    </main>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Sound, polling                                                             */
/* -------------------------------------------------------------------------- */
const CHIME_KEY = 'pb254-staff-sound';

export function soundEnabled() {
  try {
    return localStorage.getItem(CHIME_KEY) === '1';
  } catch {
    return false;
  }
}

export function setSound(on) {
  state.sound = on;
  try {
    localStorage.setItem(CHIME_KEY, on ? '1' : '0');
  } catch {
    /* storage unavailable */
  }
}

const POLL_MS = 4000;
const POLL_MAX_MS = 60000;
let pollTimer = null;
let resumeHandler = null;
let boardSince = 0;
let boardFailures = 0;
let pollGeneration = 0;

let latestBoard = null;
export const rememberBoard = (board) => {
  latestBoard = board;
};
export const currentBoard = () => latestBoard;

export function stopStaffPolling() {
  pollGeneration += 1;
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  if (resumeHandler) {
    document.removeEventListener('visibilitychange', resumeHandler);
    resumeHandler = null;
  }
}

export function startStaffPolling(fetchBoard, onBoard, onError) {
  stopStaffPolling();
  const generation = pollGeneration;
  boardFailures = 0;

  const tick = async () => {
    if (generation !== pollGeneration) return;
    if (document.hidden) {
      pollTimer = setTimeout(tick, POLL_MS);
      return;
    }
    let delay = POLL_MS;
    try {
      const board = await fetchBoard(boardSince);
      if (generation !== pollGeneration) return;
      if (board?.serverTime) boardSince = board.serverTime;
      boardFailures = 0;
      onBoard(board);
    } catch (err) {
      if (generation !== pollGeneration) return;
      onError?.(err);
      if (err?.status === 401) {
        stopStaffPolling();
        return;
      }
      boardFailures += 1;
      delay = Math.min(POLL_MS * 2 ** boardFailures, POLL_MAX_MS);
    }
    if (generation !== pollGeneration) return;
    pollTimer = setTimeout(tick, delay);
  };

  tick();

  resumeHandler = () => {
    if (generation === pollGeneration && !document.hidden && pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = setTimeout(tick, 150);
    }
  };
  document.addEventListener('visibilitychange', resumeHandler);
}

export function resetBoardClock() {
  boardSince = 0;
}

export { toast, val };
