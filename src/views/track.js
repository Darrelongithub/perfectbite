/**
 * /track — manual lookup by order number + phone, and /track/:id — the live
 * tracker. Polls every 4s while status < 5 and not cancelled, pauses when the
 * tab is hidden, and resumes (with an immediate refresh) on focus.
 */
import { state, ksh, clock, STATUS, access } from '../store.js';
import { esc, icon, btn, field } from '../ui.js';
import { paymentFromBoot, paymentTokens } from '../pricing.js';
import { shareUrl } from '../track-analytics.js';

let pollTimer = null;
let pollOrderId = null;
let pollGeneration = 0;
let failures = 0;
const POLL_MS = 4000;
const POLL_MAX_MS = 60000;
let resumeHandlers = null;

export function stopPolling() {
  pollGeneration += 1;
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
  const recent = access.all().slice(0, 4);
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
        <a class="link" href="/order">See all packs</a>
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
               (r) =>
                 `<a class="line-row" href="/track/${esc(r.id)}" style="text-decoration:none;width:100%;max-width:520px"><b>${esc(
                   r.id,
                 )}</b><span class="muted small">${r.at ? new Date(r.at).toLocaleDateString() : ''}</span></a>`,
             )
             .join('')}</div></section>`
        : ''
    }
  </div>`;
}

function manualMpesaBlock(order, capability) {
  const mpesa = state.boot?.settings?.mpesa ?? {};
  const hasManual = Boolean(mpesa.till || mpesa.paybill);
  if (!hasManual && !order.claimedReceipt && state.boot?.paystackLive) return '';

  const instructions = mpesa.till
    ? `<p class="small">Pay <b>${ksh(order.total)}</b> to M-Pesa Buy Goods Till <b>${esc(mpesa.till)}</b>, then paste your M-Pesa confirmation code below.</p>`
    : mpesa.paybill
      ? `<p class="small">Pay <b>${ksh(order.total)}</b> to Paybill <b>${esc(mpesa.paybill)}</b>, Account <b>${esc(mpesa.account || order.id)}</b>, then paste your M-Pesa confirmation code below.</p>`
      : `<p class="small">The kitchen will contact you on the number you ordered with to arrange M-Pesa payment. If you have already paid, paste your M-Pesa confirmation code below so it can be verified.</p>`;

  if (order.claimedReceipt) {
    return `<div class="pay-state">
      <b>M-Pesa code submitted: ${esc(order.claimedReceipt)}</b>
      <p class="small">The kitchen has your code and is verifying it before handing your pack to a rider.</p>
    </div>`;
  }
  if (!capability) return '';

  return `<div class="pay-state">
    <b>${hasManual ? 'Pay manually via M-Pesa' : 'Payment is arranged with the kitchen'}</b>
    ${instructions}
    ${mpesa.instructions ? `<p class="small muted">${esc(mpesa.instructions)}</p>` : ''}
    <form class="stack" data-form="claimreceipt" data-id="${esc(order.id)}" novalidate style="align-items:stretch;width:100%">
      ${field('claim-receipt', 'M-Pesa confirmation code', {
        hint: 'e.g. SFK4X9QW12',
        attrs: 'autocapitalize="characters" maxlength="40" autocomplete="off"',
      })}
      <button class="btn line sm">Submit M-Pesa code for verification</button>
    </form>
  </div>`;
}

/** The live tracker. `order` is the last payload fetched from the server. */
export function trackerView(order, opts = {}) {
  const s = order.status;
  const cancelled = Boolean(order.cancelled);
  const capability = access.get(order.id) ?? (opts.token ? { token: opts.token } : null);
  const promptSent = order.promptsSent > 0;

  let action = '';

  if (cancelled) {
    action = `<div class="pay-state">
      <b>This order was cancelled</b>
      ${order.cancelReason ? `<p class="small">Reason: ${esc(order.cancelReason)}</p>` : ''}
      ${
        order.refundAmount > 0
          ? `<p class="small">Refund recorded: <b>${ksh(order.refundAmount)}</b>${order.refundRef ? ` (ref ${esc(order.refundRef)})` : ''}.</p>`
          : '<p class="small">Nothing was charged, or our team will follow up directly on WhatsApp.</p>'
      }
      <a class="btn line sm" href="/order">Place a new order</a>
    </div>`;
  } else if (s === 0 || s === 1) {
    const payCopy = paymentTokens(paymentFromBoot(state.boot));
    action = `<div class="pay-state" role="status">
      <b>You will receive a message if your order is confirmed.</b>
      <p class="small">Your order is with the kitchen. ${esc(payCopy.paymentPromise)}</p>
    </div>`;
  } else if (s === 2) {
    const label = `${promptSent ? 'Resend' : 'Send'} M-Pesa prompt (${ksh(order.total)})`;
    if (state.boot?.paystackLive) {
      action = `
        <button class="btn go wide" data-act="pay" data-arg="${esc(order.id)}" ${capability ? '' : 'disabled'}>${label}</button>
        ${
          state.payOtpRef
            ? `<form class="pay-state pending" data-form="payotp" data-id="${esc(order.id)}" novalidate>
                 <b>Enter the OTP sent to your phone</b>
                 ${field('pay-otp', 'One-time code', {
                   attrs: 'inputmode="numeric" maxlength="8" autocomplete="one-time-code"',
                 })}
                 <div class="row">
                   <button class="btn go sm">Confirm payment</button>
                   ${btn('pay', 'Resend prompt', 'line sm', order.id)}
                 </div>
               </form>`
            : promptSent
              ? `<div class="pay-state pending"><div class="row"><span class="spinner" aria-hidden="true"></span>
                   <b>Waiting for M-Pesa</b></div>
                 <p class="small">A prompt for <b>${ksh(order.total)}</b> was sent to ${esc(order.customer.phone)}. Enter your M-Pesa PIN to pay. If the popup timed out or you cancelled it, nothing was charged — send it again.</p>
                 <div class="row">
                   ${btn('pay-verify', 'I have paid — check now', 'go sm', order.id)}
                   ${btn('pay', 'Resend prompt', 'line sm', order.id)}
                 </div></div>`
              : ''
        }
        ${manualMpesaBlock(order, capability)}`;
    } else if (state.boot?.demoMode) {
      action = `
        <button class="btn go wide" data-act="pay" data-arg="${esc(order.id)}" ${capability ? '' : 'disabled'}>${label}</button>
        ${
          promptSent
            ? `<p role="status">Prompt sent to ${esc(order.customer.phone)}. Check your phone.
                 Didn’t get the popup? Send it again above.</p>
               <div class="demo-box">
                 <b>Demo only: play the phone’s part</b>
                 <p class="small">Paystack keys are not set, so this M-Pesa prompt is simulated. In production this is a real STK push.</p>
                 <div class="row">
                   ${btn('approve', 'Approve M-Pesa (Demo)', 'line sm', order.id)}
                   ${btn('timeout', 'Prompt times out', 'line sm', order.id)}
                 </div>
               </div>`
            : ''
        }`;
    } else {
      action = manualMpesaBlock(order, capability) ||
        `<p class="small">Your pack is weighed and ready (${ksh(order.total)}). Contact us below to complete M-Pesa payment and dispatch your rider.</p>`;
    }
  } else if (s === 3) {
    action = `<p>M-Pesa receipt <b>${esc(order.receipt)}</b><br>Waiting for the kitchen to hand your pack to a rider.</p>`;
  } else if (s === 4) {
    action = `<p>Rider <b>${esc(order.rider?.name ?? '')}</b><br>Heading to ${esc(order.customer.landmark)}, ${esc(
      order.customer.area,
    )}</p>
    ${order.rider?.phone ? `<a class="btn go" href="tel:${esc(order.rider.phone)}">Call rider ${esc(order.rider.phone)}</a>` : ''}`;
  } else if (s === 5) {
    action = `<div class="row">${btn('reorder', 'Reorder same pack', 'go', order.id)}
      <a class="btn line" href="/order">See all packs</a></div>${reviewBlock(order, capability)}`;
  }

  const shareBtn = `<a class="btn line" target="_blank" rel="noopener" href="${shareUrl(
    '/order',
    state.boot?.marketing?.shareText,
  )}">${icon('wa')} Share Perfect Bite on WhatsApp</a>`;

  const supportPhone = state.boot?.settings?.supportPhone;
  const supportWhatsApp = state.boot?.settings?.whatsapp;
  const supportBtn = supportPhone
    ? `<a class="btn line" href="tel:${esc(supportPhone)}">Get help: ${esc(supportPhone)}</a>`
    : supportWhatsApp
      ? `<a class="btn line" target="_blank" rel="noopener" href="https://wa.me/254${esc(String(supportWhatsApp).slice(1))}?text=${encodeURIComponent(
          `Hi Perfect Bite 254, about order ${order.id}`,
        )}">WhatsApp support</a>`
      : btn('support', 'Get help', 'line');

  const live = !cancelled && s < 5;
  const orderedAt = order.times?.[0];
  const headline = cancelled ? 'Order cancelled' : STATUS[s][2];
  const subline = cancelled ? 'This ticket is closed.' : STATUS[s][1];

  return `<div class="wrap page">
    <div class="cols2">
      <div class="status waves" data-status="${cancelled ? 'cancelled' : s}">
        <p>Order <b>${esc(order.id)}</b> · ${clock(orderedAt)}</p>
        <h1 aria-live="polite">${esc(headline)}</h1>
        <p>${esc(subline)}</p>
        ${action}
        <hr>
        <p>${order.items.map((i) => `${i.qty} × ${esc(i.name)}${i.note ? ` <small>(${esc(i.note)})</small>` : ''}`).join('<br>')}</p>
        <p>${order.discount ? `Discount −${ksh(order.discount)}<br>` : ''}Delivery ${ksh(order.fee)}<br>
          <b>Total ${ksh(order.total)}</b>${s >= 3 && order.receipt ? `<br>Receipt ${esc(order.receipt)}` : ''}${
            order.refundAmount > 0 ? `<br>Refunded ${ksh(order.refundAmount)}` : ''
          }</p>
        ${supportBtn}
        ${live && capability ? `<div class="share-box"><p class="muted small">Ordering for a group? Send this page to the group chat.</p>${shareBtn}</div>` : ''}
      </div>

      <div class="stack" style="align-items:stretch">
        <ol class="steps" aria-label="Order progress">
          ${STATUS.map(
            (x, k) =>
              `<li class="${!cancelled && (k < s || s === 5) ? 'done' : !cancelled && k === s ? 'now' : ''}" ${!cancelled && k === s ? 'aria-current="step"' : ''}>
                 <b>${x[0]}</b>${x[1]}${order.times?.[k] ? `<br><time>${clock(order.times[k])}</time>` : ''}
               </li>`,
          ).join('')}
        </ol>
        <p class="muted">
          ${live ? '<span data-live>This page updates by itself.</span>' : 'This order is complete.'}
          <a class="link" href="/track">Track another order</a>
        </p>
        <p class="muted small">Details: ${esc(order.customer.street)}, ${esc(order.customer.area)}, ${esc(
          order.customer.landmark,
        )}</p>
      </div>
    </div>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Review form (delivered orders only)                                        */
/* -------------------------------------------------------------------------- */
function reviewBlock(order, capability) {
  if (!capability) return '';
  if (order.reviewed || state.reviewed?.[order.id]) {
    return `<div class="review-done waves"><b>Thank you.</b>
      <p class="small">Your review is with the owner for approval. Once approved it appears on the home page.</p></div>`;
  }

  const mapsUrl = state.boot?.marketing?.googleReviewUrl;
  const ratingErr = state.errors?.['r-rating'];
  return `<div class="review-form waves" id="reviewBox">
    <h2 style="font-size:24px">How was your pack?</h2>
    <p class="muted small">One review per order. The owner reads every one.</p>
    <form data-form="review" data-id="${esc(order.id)}" novalidate>
      <fieldset class="choices stars-picker">
        <legend>Your rating</legend>
        <div class="seg">
          ${[5, 4, 3, 2, 1]
            .map(
              (n) =>
                `<button type="button" data-act="rate" data-arg="${n}" aria-pressed="${
                  String(state.rating) === String(n)
                }" aria-label="${n} star${n === 1 ? '' : 's'}">${'★'.repeat(n)}</button>`,
            )
            .join('')}
        </div>
        ${ratingErr ? `<span class="err" role="alert">${esc(ratingErr)}</span>` : ''}
      </fieldset>
      ${field('r-body', 'One line about it', {
        area: true,
        hint: 'What did you cook it with, and would you order again?',
        attrs: 'maxlength="400"',
      })}
      <div class="row" style="margin-top:12px">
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
export function startPolling(id, fetchOrder, onUpdate, onError) {
  stopPolling();
  const generation = pollGeneration;
  pollOrderId = id;
  failures = 0;

  const tick = async () => {
    if (generation !== pollGeneration || pollOrderId !== id) return;
    if (document.hidden) {
      pollTimer = setTimeout(tick, 4000);
      return;
    }
    let delay = POLL_MS;
    try {
      const data = await fetchOrder();
      if (generation !== pollGeneration || pollOrderId !== id) return;
      failures = 0;
      setLiveIndicator('This page updates by itself.');
      onUpdate(data);
      if (data?.order?.status >= 5 || data?.order?.cancelled) {
        stopPolling();
        return;
      }
    } catch (err) {
      if (generation !== pollGeneration || pollOrderId !== id) return;
      if (err?.status === 403 || err?.status === 404) {
        stopPolling();
        return;
      }
      failures += 1;
      if (failures >= 2) {
        setLiveIndicator('Reconnecting to the kitchen…');
      }
      onError?.(err, failures);
      delay = Math.min(POLL_MS * 2 ** failures, POLL_MAX_MS);
    }
    if (generation !== pollGeneration || pollOrderId !== id) return;
    pollTimer = setTimeout(tick, delay);
  };

  pollTimer = setTimeout(tick, 4000);

  const onVisible = () => {
    if (generation === pollGeneration && !document.hidden && pollOrderId === id) {
      clearTimeout(pollTimer);
      pollTimer = setTimeout(tick, 200);
    }
  };
  resumeHandlers = onVisible;
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('focus', onVisible);
}

function setLiveIndicator(text) {
  if (typeof document.querySelector !== 'function') return;
  const el = document.querySelector('[data-live]');
  if (el && el.textContent !== text) el.textContent = text;
}

export const trackerCapability = (id) => access.get(id);
