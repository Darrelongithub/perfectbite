/**
 * /staff — kitchen, packing, and dispatch tickets, plus owner login/shell.
 */
import { state, ksh, clock, plural, since } from '../store.js';
import { esc, btn, field, val, toast } from '../ui.js';

let pollTimer = null;
let resumeHandler = null;
let boardSince = 0;

export function stopKitchenPolling() {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  if (resumeHandler) {
    document.removeEventListener('visibilitychange', resumeHandler);
    resumeHandler = null;
  }
}

const CHIME_KEY = 'pb254-kitchen-sound';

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

/* -------------------------------------------------------------------------- */
/* Sign in                                                                    */
/* -------------------------------------------------------------------------- */
export function kitchenLoginView(roster = [], error = '') {
  return `<div class="dark-room">
    <div class="wrap page">
      <form class="panel stack signin" data-form="staff" novalidate>
        <h1 style="font-size:44px">Kitchen sign in</h1>
        <p class="muted">Each worker gets a 4-digit PIN from the owner.</p>
        ${error ? `<p class="err-block" role="alert">${esc(error)}</p>` : ''}
        ${field('s-who', 'Your name', {
          options: roster.length
            ? roster.map((s) => [s.id, `${s.name}, ${s.role}`])
            : [['', 'Ask the owner to add a worker login in /admin/team']],
        })}
        ${field('s-pin', '4-digit PIN', {
          type: 'password',
          attrs: 'inputmode="numeric" maxlength="4" autocomplete="off" pattern="[0-9]{4}"',
        })}
        <button class="btn go wide" ${roster.length ? '' : 'disabled'}>Open the kitchen</button>
        ${
          state.boot?.demoMode && roster.some((s) => s.demoPin)
            ? `<p class="muted small">Demo PINs: ${roster
                .filter((s) => s.demoPin)
                .map((s) => `${esc(s.name)} <b>${esc(s.demoPin)}</b>`)
                .join(', ')}</p>`
            : '<p class="muted small">Lost your PIN? Ask the owner to reset it.</p>'
        }
        <a class="link" href="/">Back to the shop</a>
      </form>
    </div>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Board                                                                      */
/* -------------------------------------------------------------------------- */
const COLUMNS = [
  ['New', [0]],
  ['Cooking', [1]],
  ['Ready', [2, 3]],
  ['Out for delivery', [4]],
];

export function kitchenBoardView(board) {
  const who = board.staff;
  const orders = board.orders ?? [];
  const delivered = board.delivered ?? [];
  const deliveredCount = board.deliveredTodayCount ?? delivered.length;
  const sound = soundEnabled();

  return `<div class="dark-room">
    <div class="wrap page">
      <header>
        <div class="row between">
          <div>
            <h1 style="font-size:48px">Kitchen tickets</h1>
            <p class="muted">Signed in as ${esc(who.name)} · ${esc(who.role)}${state.offline ? ' · offline' : ''}</p>
          </div>
          <div class="row">
            ${btn('kitchen-sound', sound ? 'Sound alerts on' : 'Turn on sound alerts', 'line sm', '', `aria-pressed="${sound}"`)}
            ${btn('kitchen-print', 'Print board', 'line sm')}
            ${btn('kitchen-signout', 'Sign out', 'line sm')}
          </div>
        </div>
      </header>

      <div class="board">
        ${COLUMNS.map(([title, statuses]) => {
          const list = orders.filter((o) => statuses.includes(o.status));
          return `<section class="col" data-empty="${list.length === 0}">
            <h2>${title}<span class="num">${list.length}</span></h2>
            ${list.map((o) => ticketCard(o, who)).join('') || '<p class="muted">No tickets here.</p>'}
          </section>`;
        }).join('')}
      </div>

      <details style="margin-top:26px">
        <summary class="muted" style="cursor:pointer;padding-block:10px">${plural(deliveredCount, 'delivered order')} today${
          deliveredCount > delivered.length ? ` (showing latest ${delivered.length})` : ''
        }</summary>
        <div class="grid2" style="margin-top:14px">
          ${
            delivered
              .map(
                (o) => `<div class="panel"><b>${esc(o.id)}</b> · ${ksh(o.total)}<br>
            <span class="muted small">${esc(o.customer.name)} · ${esc(o.customer.area)} · ${clock(o.createdAt)}</span></div>`,
              )
              .join('') || '<p class="muted">Nothing delivered yet today.</p>'
          }
        </div>
      </details>

      <p class="muted small" style="margin-top:26px">
        The board updates every 4 seconds and pauses while the tab is in the background.
        ${board.offlinePayments ? 'Offline M-Pesa receipts are switched ON by the owner.' : 'Offline M-Pesa receipts are switched off.'}
      </p>
      ${state.boot?.demoMode ? '<p class="muted small">Pitch preview — the kitchen board shows example tickets.</p>' : ''}
    </div>
  </div>`;
}

function ticketCard(o, who) {
  const paid = o.paid;
  const s = o.status;
  const fresh = state.fresh?.has(o.id);
  const canMove = o.allowedNext === s + 1;

  let act = '';
  if (s === 0) {
    act = canMove
      ? btn('kitchen-advance', 'Start preparing', 'go sm', `${o.id}|1`)
      : '<small class="muted">Waiting for kitchen/packing to start.</small>';
  }
  if (s === 1) {
    act = canMove
      ? btn('kitchen-advance', 'Mark ready and request M-Pesa', 'go sm', `${o.id}|2`)
      : '<small class="muted">Kitchen/packing is preparing this pack.</small>';
  }

  if (s === 2) {
    act = `${btn('kitchen-advance', 'Hand to rider', 'go sm', `${o.id}|4`, 'disabled')}
      <small>Locked until M-Pesa confirms the payment.</small>
      ${
        o.claimedReceipt
          ? `<small style="color:var(--accent);font-weight:700">Customer submitted code: ${esc(o.claimedReceipt)}</small>`
          : ''
      }
      ${
        boardOfflineAllowed() && who?.role !== 'Dispatch'
          ? `<form class="stack" data-form="offline" data-id="${esc(o.id)}" novalidate style="align-items:stretch">
               ${field(`r-${o.id}`, 'Verify M-Pesa receipt code', {
                 value: o.claimedReceipt ?? '',
                 hint: 'e.g. SFK4X9QW12',
                 attrs: 'autocapitalize="characters" maxlength="40"',
               })}
               <button class="btn line sm">Record verified payment</button>
             </form>`
          : ''
      }`;
  }

  if (s === 3) {
    act = canMove
      ? `<form class="stack" data-form="rider" data-id="${esc(o.id)}" novalidate style="align-items:stretch">
          ${field(`rn-${o.id}`, 'Rider name')}
          ${field(`rp-${o.id}`, 'Rider phone', { type: 'tel', hint: '07XX XXX XXX', attrs: 'inputmode="tel"' })}
          <button class="btn go sm wide">Hand to rider</button>
        </form>`
      : '<small class="muted">Paid — waiting for dispatch to assign a rider.</small>';
  }

  if (s === 4) {
    act = `<p>Rider ${esc(o.rider?.name ?? '')}, ${esc(o.rider?.phone ?? '')}</p>
      ${
        canMove
          ? btn('kitchen-advance', 'Mark delivered', 'go sm', `${o.id}|5`)
          : '<small class="muted">Out with rider — dispatch marks delivered.</small>'
      }`;
  }

  return `<article class="ticket ${fresh ? 'fresh' : ''}" data-order="${esc(o.id)}">
    <div class="row between">
      <h3>${esc(o.id)}</h3>
      <span class="chip ${paid ? 'ok' : ''}">${paid ? 'PAID ✓' : s === 2 ? 'WAITING FOR M-PESA' : 'UNPAID'}</span>
    </div>
    <ul>${o.items
      .map(
        (i) =>
          `<li>${i.qty} × ${esc(i.name)}, 800 g${i.note ? `<span class="note">${esc(i.note)}</span>` : ''}</li>`,
      )
      .join('')}</ul>
    <address>
      <b>${esc(o.customer.name)}</b>, ${esc(o.customer.phone)}<br>
      ${esc(o.customer.street)}, ${esc(o.customer.area)}<br>
      ${esc(o.customer.landmark)}
      ${o.customer.riderNote ? `<br>Rider note: ${esc(o.customer.riderNote)}` : ''}
      ${paid && o.receipt ? `<br>Receipt ${esc(o.receipt)}` : ''}
    </address>
    <small class="muted">Ordered ${clock(o.createdAt)} · ${since(o.createdAt)}</small>
    ${act}
  </article>`;
}

const POLL_MS = 4000;
const POLL_MAX_MS = 60000;
let boardFailures = 0;

let latestBoard = null;
export const rememberBoard = (board) => {
  latestBoard = board;
};
const boardOfflineAllowed = () => latestBoard?.offlinePayments === true;

export function startKitchenPolling(fetchBoard, onBoard, onError) {
  stopKitchenPolling();
  boardFailures = 0;

  const tick = async () => {
    if (document.hidden) {
      pollTimer = setTimeout(tick, 4000);
      return;
    }
    let delay = POLL_MS;
    try {
      const board = await fetchBoard(boardSince);
      if (board?.serverTime) boardSince = board.serverTime;
      boardFailures = 0;
      onBoard(board);
    } catch (err) {
      onError?.(err);
      if (err?.status === 401) {
        stopKitchenPolling();
        return;
      }
      boardFailures += 1;
      delay = Math.min(POLL_MS * 2 ** boardFailures, POLL_MAX_MS);
    }
    pollTimer = setTimeout(tick, delay);
  };

  tick();

  resumeHandler = () => {
    if (!document.hidden && pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = setTimeout(tick, 150);
    }
  };
  document.addEventListener('visibilitychange', resumeHandler);
}

export function resetKitchenClock() {
  boardSince = 0;
}

/* -------------------------------------------------------------------------- */
/* Owner control centre                                                       */
/* -------------------------------------------------------------------------- */
export const OWNER_TABS = [
  ['today', 'Today'],
  ['orders', 'Orders'],
  ['menu', 'Menu & stock'],
  ['delivery', 'Delivery & coupons'],
  ['team', 'Staff'],
  ['campaign', 'Campaign'],
  ['reviews', 'Reviews'],
  ['marketing', 'Marketing'],
  ['leads', 'Leads'],
  ['audit', 'Audit log'],
  ['settings', 'Settings'],
];

export function ownerLoginView(error = '') {
  if (state.ownerConfigured === false) {
    return `<div class="wrap page">
      <form class="panel stack signin" data-form="ownersetup" novalidate style="align-items:stretch">
        <h1 style="font-size:40px">Set owner PIN</h1>
        <p class="muted">First-time setup: create the owner PIN for this shop. It is stored as a salted SHA-256 hash in D1 and can be rotated any time from Settings.</p>
        ${error ? `<p class="err-block" role="alert">${esc(error)}</p>` : ''}
        ${field('os-pin', 'Create owner PIN (4–32 characters)', {
          type: 'password',
          attrs: 'maxlength="32" autocomplete="new-password"',
        })}
        ${field('os-pin2', 'Confirm owner PIN', {
          type: 'password',
          attrs: 'maxlength="32" autocomplete="new-password"',
        })}
        <button class="btn go wide">Save PIN &amp; open control centre</button>
        <a class="link" href="/">Back to the shop</a>
      </form>
    </div>`;
  }

  return `<div class="wrap page">
    <form class="panel stack signin" data-form="owner" novalidate style="align-items:stretch">
      <h1 style="font-size:44px">Owner sign in</h1>
      <p class="muted">The control centre is locked to the owner’s PIN.</p>
      ${error ? `<p class="err-block" role="alert">${esc(error)}</p>` : ''}
      ${field('o-pin', 'Owner PIN', {
        type: 'password',
        attrs: 'maxlength="32" autocomplete="current-password"',
      })}
      <button class="btn go wide">Open the control centre</button>
      ${state.boot?.demoMode ? '<p class="muted small">Demo PIN: <b>2540</b> (only works while DEMO_MODE is on).</p>' : ''}
      <a class="link" href="/">Back to the shop</a>
    </form>
  </div>`;
}

export function ownerShell(tab, body) {
  return `<div class="wrap page">
    <header>
      <div class="row between">
        <div>
          <h1 style="font-size:48px">Control centre</h1>
          <p class="muted">${state.boot?.demoMode ? 'Pitch preview — changes are live on the demo database.' : 'Live shop operations & settings.'}</p>
        </div>
        <div class="row">
          ${btn('owner-refresh', 'Refresh', 'line sm')}
          ${btn('owner-signout', 'Sign out', 'line sm')}
        </div>
      </div>
    </header>
    <nav class="tabs" aria-label="Owner sections">
      ${OWNER_TABS.map(([key, label]) => `<a href="/admin/${key}" ${key === tab ? 'aria-current="page"' : ''}>${label}</a>`).join('')}
    </nav>
    ${body}
  </div>`;
}

export { toast, val };
