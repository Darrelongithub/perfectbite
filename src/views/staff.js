/**
 * /staff — kitchen tickets. PIN sign-in, live board, chime + fresh drop
 * animation on new orders, and the two locked transitions explained in place.
 *
 * The board never shows revenue, products, coupons or other staff.
 */
import { state, ksh, clock, plural, since } from '../store.js';
import { esc, icon, btn, field, val, toast } from '../ui.js';

let pollTimer = null;
/** The visibilitychange handler startKitchenPolling installs, if any. */
let resumeHandler = null;
let boardSince = 0;

/**
 * Stops the board poll and detaches its listener. The previous version added a
 * fresh anonymous `visibilitychange` handler on every call and never removed
 * one, so signing in and out of the kitchen a few times left a stack of
 * handlers all re-arming polls for a board nobody was watching.
 */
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
        ${
          error
            ? `<p class="err-block" role="alert">${esc(error)}</p>`
            : ''
        }
        ${field('s-who', 'Your name', {
          options: roster.length ? roster.map(s => [s.id, `${s.name}, ${s.role}`]) : [['', 'Ask the owner for a login']]
        })}
        ${field('s-pin', '4-digit PIN', {
          type: 'password',
          attrs: 'inputmode="numeric" maxlength="4" autocomplete="off" pattern="[0-9]{4}"'
        })}
        <button class="btn go wide">Open the kitchen</button>
        ${
          state.boot?.demoMode
            ? `<p class="muted small">Demo PINs: ${roster
                .map(s => `${esc(s.name)} <b>${esc(s.demoPin ?? '')}</b>`)
                .join(', ') || 'Cook A 1111, Packer B 2222, Dispatch C 3333'}</p>`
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
  ['Out for delivery', [4]]
];

export function kitchenBoardView(board) {
  const who = board.staff;
  const orders = board.orders ?? [];
  const delivered = board.delivered ?? [];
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
          const list = orders.filter(o => statuses.includes(o.status));
          return `<section class="col" data-empty="${list.length === 0}">
            <h2>${title}<span class="num">${list.length}</span></h2>
            ${list.map(ticketCard).join('') || '<p class="muted">No tickets here.</p>'}
          </section>`;
        }).join('')}
      </div>

      <details style="margin-top:26px">
        <summary class="muted" style="cursor:pointer;padding-block:10px">Last ${plural(delivered.length, 'delivered order')} today</summary>
        <div class="grid2" style="margin-top:14px">
          ${delivered.map(o => `<div class="panel"><b>${esc(o.id)}</b> · ${ksh(o.total)}<br>
            <span class="muted small">${esc(o.customer.name)} · ${esc(o.customer.area)} · ${clock(o.createdAt)}</span></div>`).join('') || '<p class="muted">Nothing delivered yet today.</p>'}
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

function ticketCard(o) {
  const paid = o.paid;
  const s = o.status;
  const fresh = state.fresh?.has(o.id);

  let act = '';
  if (s === 0) act = btn('kitchen-advance', 'Start preparing', 'go sm', `${o.id}|1`);
  if (s === 1) act = btn('kitchen-advance', 'Mark ready and request M-Pesa', 'go sm', `${o.id}|2`);

  if (s === 2) {
    act = `${btn('kitchen-advance', 'Hand to rider', 'go sm', `${o.id}|4`, 'disabled')}
      <small>Locked until M-Pesa confirms the payment.</small>
      ${
        boardOfflineAllowed()
          ? `<form class="stack" data-form="offline" data-id="${esc(o.id)}" novalidate>
               ${field(`r-${o.id}`, 'Offline M-Pesa receipt code', { hint: 'e.g. SFK4X9QW12', attrs: 'autocapitalize="characters" maxlength="40"' })}
               <button class="btn line sm">Record offline payment</button>
             </form>`
          : ''
      }`;
  }

  if (s === 3) {
    act = `<form class="stack" data-form="rider" data-id="${esc(o.id)}" novalidate>
        ${field(`rn-${o.id}`, 'Rider name')}
        ${field(`rp-${o.id}`, 'Rider phone', { type: 'tel', hint: '07XX XXX XXX', attrs: 'inputmode="tel"' })}
        <button class="btn go sm wide">Hand to rider</button>
      </form>`;
  }

  if (s === 4) {
    act = `<p>Rider ${esc(o.rider?.name ?? '')}, ${esc(o.rider?.phone ?? '')}</p>
      ${btn('kitchen-advance', 'Mark delivered', 'go sm', `${o.id}|5`)}`;
  }

  return `<article class="ticket ${fresh ? 'fresh' : ''}" data-order="${esc(o.id)}">
    <div class="row between">
      <h3>${esc(o.id)}</h3>
      <span class="chip ${paid ? 'ok' : ''}">${paid ? 'PAID ✓' : s === 2 ? 'WAITING FOR M-PESA' : 'UNPAID'}</span>
    </div>
    <ul>${o.items
      .map(
        i =>
          `<li>${i.qty} × ${esc(i.name)}, 800 g${i.note ? `<span class="note">${esc(i.note)}</span>` : ''}</li>`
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
/** Consecutive failed polls, used to back off instead of hammering. */
let boardFailures = 0;
const boardPollMs = () => POLL_MS;

let latestBoard = null;
export const rememberBoard = board => {
  latestBoard = board;
};
const boardOfflineAllowed = () => latestBoard?.offlinePayments === true;

/* -------------------------------------------------------------------------- */
/* Polling — 4s, pausing while the tab is hidden                              */
/* -------------------------------------------------------------------------- */
export function startKitchenPolling(fetchBoard, onBoard, onError) {
  stopKitchenPolling();
  boardFailures = 0;

  const tick = async () => {
    if (document.hidden) {
      pollTimer = setTimeout(tick, 4000);
      return;
    }
    let delay = boardPollMs();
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
      /*
       * A kitchen display sits on all day, so a flaky connection must not turn
       * into a request every four seconds for hours. Back off on consecutive
       * failures, reset on the first success.
       */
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
/* Owner control centre                                                      */
/* -------------------------------------------------------------------------- */
export const OWNER_TABS = [
  ['today', 'Today'],
  ['orders', 'Orders'],
  ['menu', 'Menu and stock'],
  ['delivery', 'Delivery and coupons'],
  ['team', 'Staff'],
  ['campaign', 'Campaign'],
  ['reviews', 'Reviews'],
  ['marketing', 'Marketing'],
  ['settings', 'Settings']
];

export function ownerLoginView(error = '') {
  return `<div class="wrap page">
    <form class="panel stack signin" data-form="owner" novalidate>
      <h1 style="font-size:44px">Owner sign in</h1>
      <p class="muted">The control centre is locked to the owner’s PIN.</p>
      ${error ? `<p class="err-block" role="alert">${esc(error)}</p>` : ''}
      ${field('o-pin', 'Owner PIN', { type: 'password', attrs: 'inputmode="numeric" maxlength="12" autocomplete="off"' })}
      <button class="btn go wide">Open the control centre</button>
      ${state.boot?.demoMode ? '<p class="muted small">Demo PIN: <b>2540</b> (only works while DEMO_MODE is on).</p>' : ''}
      <a class="link" href="/">Back to the shop</a>
    </form>
  </div>`;
}

export function ownerShell(tab, body, data = {}) {
  return `<div class="wrap page">
    <header>
      <div class="row between">
        <div>
          <h1 style="font-size:48px">Control centre</h1>
          <p class="muted">${state.boot?.demoMode ? 'Pitch preview — changes are live but use example data.' : 'Live shop settings.'}</p>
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
