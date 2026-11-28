/**
 * /track — manual lookup by order number + phone, and /track/:id — the live
 * tracker. Polls every 4s while status < 5, pauses when the tab is hidden, and
 * resumes (with an immediate refresh) on focus.
 *
 * Payment: real Paystack STK when keys are set; in DEMO_MODE without keys the
 * simulated "Approve M-Pesa (Demo)" / "Prompt times out" pair appears instead.
 */
import { state, bag, ksh, clock, STATUS, normalisePhone, access } from '../store.js';
import { esc, icon, btn, field, val, price, toast } from '../ui.js';
import { shareUrl } from '../track-analytics.js';

let pollTimer = null;
let pollOrderId = null;
/** Consecutive failed polls, used to back off instead of hammering. */
let failures = 0;
const POLL_MS = 4000;
const POLL_MAX_MS = 60000;
/** The visibilitychange/focus pair installed by startPolling, if any. */
let resumeHandlers = null;

/**
 * Stops the poll *and* detaches the listeners that would restart it. Clearing
 * the timer alone leaked two listeners (visibilitychange + focus) per visit to
 * a tracker: after browsing a few orders the page had a pile of handlers all
 * firing on every tab focus, each re-arming a timer for an order nobody was
 * looking at any more.
 */
export function stopPolling() {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  pollOrderId = null;
  if (resumeHandlers) {
    document.removeEventListener('visibilitychange', resumeHandlers);
    window.removeEventListener('focus', resumeHandlers);
    resumeHandlers = null;
  }
}

/** The lookup form. */
export function trackLookupView(hint = '') {
  const recent = access.all().slice(0, 3);
  return `<div class="wrap page">
    <header>
      <h1>Track your order</h1>
      <p class="muted">Your phone number and order number are all you need. No account, no password.</p>
    </header>
    ${hint ? `<p class="err-block" role="alert">${esc(hint)}</p>` : ''}
    <form class="form-grid" data-form="lookup" novalidate style="max-width:760px;align-items:end">
      ${field('t-phone', 'Phone number', { type: 'tel', hint: '07XX XXX XXX', attrs: 'autocomplete="tel" inputmode="tel"' })}
      ${field('t-id', 'Order number', { value: state.lookupId ?? '', hint: 'PB-1042' })}
      <div class="full row">
        <button class="btn go">Track order</button>
        <a class="link" href="/shop">Back to the shop</a>
      </div>
    </form>
    ${
      state.boot?.demoMode
        ? `<p class="muted small" style="margin-top:18px">Pitch preview: try order <b>PB-1042</b> with phone <b>0700000042</b>.</p>`
        : ''
    }
    ${
      recent.length
        ? `<section style="margin-top:44px"><h2 style="font-size:26px;margin-bottom:12px">Orders from this phone</h2>
           <div class="stack">${recent
             .map(
               r =>
                 `<a class="line-row" href="/track/${esc(r.id)}" style="text-decoration:none;width:100%;max-width:520px"><b>${esc(
                   r.id
                 )}</b><span class="muted small">${r.at ? new Date(r.at).toLocaleDateString() : ''}</span></a>`
             )
             .join('')}</div></section>`
        : ''
    }
  </div>`;
}

/** The live tracker. `order` is the last payload fetched from the server. */
export function trackerView(order, opts = {}) {
  const s = order.status;
  const capability = access.get(order.id) ?? (opts.token ? { token: opts.token } : null);
  const simulatedPrompt = order.promptsSent > 0;

  let action = '';

  if (s === 0 || s === 1) {
    action = `<p class="muted">We’ll send the M-Pesa prompt the moment your pack is ready. Nothing to do for now.</p>`;
  }

  if (s === 2) {
    const label = `${simulatedPrompt ? 'Resend' : 'Send'} M-Pesa prompt (${ksh(order.total)})`;
    if (!state.boot?.paystackLive) {
      // No Paystack keys. In demo mode we play the phone's part.
      action = `
        <button class="btn go wide" data-act="pay" data-arg="${esc(order.id)}" ${capability ? '' : 'disabled'}>${label}</button>
        ${
          simulatedPrompt
            ? `<p role="status">Prompt sent to ${esc(order.customer.phone)}. Check your phone.
                 Didn’t get the popup? Send it again above.</p>
               ${
                 state.boot?.demoMode
                   ? `<div class="demo-box">
                        <b>Demo only: play the phone’s part</b>
                        <p class="small">Paystack keys are not set, so this M-Pesa prompt is simulated. In production this is a real STK push.</p>
                        <div class="row">
                          ${btn('approve', 'Approve M-Pesa (Demo)', 'line sm', order.id)}
                          ${btn('timeout', 'Prompt times out', 'line sm', order.id)}
                        </div>
                      </div>`
                   : ''
               }`
            : ''
        }`;
    } else {
      action = `
        <button class="btn go wide" data-act="pay" data-arg="${esc(order.id)}">${label}</button>
        ${
          simulatedPrompt
            ? `<div class="pay-state pending"><div class="row"><span class="spinner" aria-hidden="true"></span>
                 <b>Waiting for M-Pesa</b></div>
               <p class="small">A prompt was sent to ${esc(order.customer.phone)}. Enter your M-Pesa PIN to pay.</p>
               <div class="row">
                 ${btn('pay-verify', 'I have paid', 'line sm', order.id)}
                 ${btn('pay', 'Send it again', 'line sm', order.id)}
               </div></div>`
            : ''
        }`;
    }
  }

  if (s === 3) {
    action = `<p>M-Pesa receipt <b>${esc(order.receipt)}</b><br>Waiting for the kitchen to hand your pack to a rider.</p>`;
  }

  if (s === 4) {
    action = `<p>Rider <b>${esc(order.rider?.name ?? '')}</b><br>Heading to ${esc(order.customer.landmark)}, ${esc(
      order.customer.area
    )}</p>
    ${order.rider?.phone ? `<a class="btn go" href="tel:${esc(order.rider.phone)}">Call rider ${esc(order.rider.phone)}</a>` : ''}`;
  }

  if (s === 5) {
    action = `<div class="row">${btn('reorder', 'Reorder same pack', 'go', order.id)}
      <a class="btn line" href="/order">See all packs</a></div>${reviewBlock(order, capability)}`;
  }

  /**
   * The referral loop. Shown while the order is still moving (someone waiting
   * for a pack is the most likely person to be planning a group order), and it
   * deliberately carries utm_source=whatsapp_share so a sale that comes back
   * through it is credited to the referral in /admin → Traction.
   */
  const shareBtn = `<a class="btn line" target="_blank" rel="noopener" href="${shareUrl(
    '/order',
    state.boot?.marketing?.shareText
  )}">${icon('wa')} Share Perfect Bite on WhatsApp</a>`;

  const supportWhatsApp = state.boot?.settings?.whatsapp;
  const supportBtn = supportWhatsApp
    ? `<a class="btn line" target="_blank" rel="noopener" href="https://wa.me/254${esc(String(supportWhatsApp).slice(1))}?text=${encodeURIComponent(
        `Hi Perfect Bite 254, about order ${order.id}`
      )}">WhatsApp support</a>`
    : btn('support', 'Get help', 'line');

  const live = s < 5;
  const orderedAt = order.times?.[0];

  return `<div class="wrap page">
    <div class="cols2">
      <div class="status waves" data-status="${s}">
        <p>Order <b>${esc(order.id)}</b> · ${clock(orderedAt)}</p>
        <h1 aria-live="polite">${STATUS[s][2]}</h1>
        <p>${STATUS[s][1]}</p>
        ${action}
        <hr>
        <p>${order.items.map(i => `${i.qty} × ${esc(i.name)}`).join('<br>')}</p>
        <p>${order.discount ? `Discount −${ksh(order.discount)}<br>` : ''}Delivery ${ksh(order.fee)}<br>
          <b>Total ${ksh(order.total)}</b>${s >= 3 && order.receipt ? `<br>Receipt ${esc(order.receipt)}` : ''}</p>
        ${supportBtn}
        ${live && capability ? `<div class="share-box"><p class="muted small">Ordering for a group? Send this page to the group chat.</p>${shareBtn}</div>` : ''}
      </div>

      <div class="stack" style="align-items:stretch">
        <ol class="steps" aria-label="Order progress">
          ${STATUS.map(
            (x, k) =>
              `<li class="${k < s || s === 5 ? 'done' : k === s ? 'now' : ''}" ${k === s ? 'aria-current="step"' : ''}>
                 <b>${x[0]}</b>${x[1]}${order.times?.[k] ? `<br><time>${clock(order.times[k])}</time>` : ''}
               </li>`
          ).join('')}
        </ol>
        <p class="muted">
          ${live ? '<span data-live>This page updates by itself.</span>' : 'This order is complete.'}
          <a class="link" href="/track">Track another order</a>
        </p>
        <p class="muted small">Details: ${esc(order.customer.street)}, ${esc(order.customer.area)}, ${esc(
          order.customer.landmark
        )}</p>
      </div>
    </div>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Review form (delivered orders only)                                        */
/* -------------------------------------------------------------------------- */

/**
 * One review per delivered order, enforced by a UNIQUE index on the server.
 * The form is only rendered for a viewer holding the order's capability, so a
 * stranger with the order id alone never sees a rating control.
 *
 * `state.reviewed[orderId]` is set after a successful submit so the form is
 * replaced immediately rather than waiting for the next poll.
 */
function reviewBlock(order, capability) {
  if (!capability) return '';
  if (state.reviewed?.[order.id]) {
    return `<div class="review-done waves"><b>Thank you.</b>
      <p class="small">Your review is with the owner for approval. Once it is approved it appears on the home page.</p></div>`;
  }

  const mapsUrl = state.boot?.marketing?.googleReviewUrl;
  return `<div class="review-form waves" id="reviewBox">
    <h2 style="font-size:24px">How was your pack?</h2>
    <p class="muted small">One review per order. The owner reads every one.</p>
    <form data-form="review" data-id="${esc(order.id)}" novalidate>
      <fieldset class="choices stars-picker">
        <legend>Your rating</legend>
        <div class="seg">
          ${[5, 4, 3, 2, 1]
            .map(
              n =>
                `<button type="button" data-act="rate" data-arg="${n}" aria-pressed="${
                  String(state.rating) === String(n)
                }" aria-label="${n} star${n === 1 ? '' : 's'}">${'★'.repeat(n)}</button>`
            )
            .join('')}
        </div>
      </fieldset>
      ${field('r-body', 'One line about it', {
        area: true,
        hint: 'What did you cook it with, and would you order again?',
        attrs: 'maxlength="400"'
      })}
      <div class="row">
        <button class="btn go">Send review</button>
        ${
          mapsUrl
            ? `<a class="btn line" target="_blank" rel="noopener" href="${esc(mapsUrl)}">Also post on Google</a>`
            : ''
        }
      </div>
    </form>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Polling                                                                    */
/* -------------------------------------------------------------------------- */
export function startPolling(id, fetchOrder, onUpdate) {
  stopPolling();
  pollOrderId = id;
  failures = 0;

  const tick = async () => {
    if (pollOrderId !== id) return;
    if (document.hidden) {
      pollTimer = setTimeout(tick, 4000);
      return;
    }
    let delay = POLL_MS;
    try {
      const data = await fetchOrder();
      if (pollOrderId !== id) return;
      failures = 0;
      onUpdate(data);
      if (data?.order?.status >= 5) {
        stopPolling();
        return;
      }
    } catch (err) {
      /*
       * A transient failure should keep the page trying, but not at full speed:
       * a customer on a dying connection or a flaky mast would otherwise fire a
       * request every four seconds for as long as they leave the tab open. Each
       * consecutive failure doubles the wait up to a minute, and the next
       * success drops straight back to the normal interval.
       */
      if (err?.status === 403 || err?.status === 404) {
        stopPolling();
        return;
      }
      failures += 1;
      delay = Math.min(POLL_MS * 2 ** failures, POLL_MAX_MS);
    }
    pollTimer = setTimeout(tick, delay);
  };

  pollTimer = setTimeout(tick, 4000);

  // Resume immediately when the customer comes back to the tab.
  const onVisible = () => {
    if (!document.hidden && pollOrderId === id) {
      clearTimeout(pollTimer);
      pollTimer = setTimeout(tick, 200);
    }
  };
  resumeHandlers = onVisible;
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('focus', onVisible);
}

export const trackerCapability = id => access.get(id);
