/**
 * /track — manual lookup by order number + phone, and /track/:id — the live
 * tracker. Polls every 4s while status < 5 and not cancelled, pauses when the
 * tab is hidden, and resumes on focus.
 */
import { state, ksh, clock, STATUS, access } from '../store.js';
import { esc, btn, field } from '../ui.js';

let pollTimer = null;
let pollOrderId = null;
let failures = 0;
const POLL_MS = 4000;
const POLL_MAX_MS = 60000;
let resumeHandlers = null;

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
  const recent = access.all().slice(0, 4);
  return `<div class="wrap page">
    <header>
      <h1>Track your order</h1>
      <p class="muted">Your phone number and order number are all you need. No account, no password.</p>
    </header>
    ${hint ? `<p class="err-block" role="alert">${esc(hint)}</p>` : ''}
    <form class="form-grid" data-form="lookup" novalidate style="max-width:760px;align-items:end">
      ${field('t-phone', 'Phone number', { type: 'tel', hint: '07XX XXX XXX', attrs: 'autocomplete="tel" inputmode="tel"' })}
      ${field('t-id', 'Order number', { value: state.lookupId ?? '', hint: 'PB-1001' })}
      <div class="full row">
        <button class="btn go">Track order</button>
        <a class="link" href="/order">See all packs</a>
      </div>
    </form>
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

function fmtKePhone(p) {
  const s = String(p ?? '').trim();
  const m = s.match(/^(\d{4})(\d{3})(\d{3})$/);
  return m ? `${m[1]} ${m[2]} ${m[3]}` : s;
}

/** tel: and wa.me ready forms of a normalised 07XXXXXXXX Kenyan number. */
function keLinks(p) {
  const digits = String(p ?? '').replace(/\D/g, '').replace(/^254/, '0').replace(/^\+?/, '');
  const local = digits.startsWith('0') ? digits : `0${digits}`;
  return { dial: `+254${local.slice(1)}`, wa: `254${local.slice(1)}`, pretty: fmtKePhone(local) };
}

/** The M-Pesa config the server sends with the order poll, with a boot-payload fallback. */
function resolveMpesa(mpesa) {
  const s = state.boot?.settings ?? {};
  return {
    till: mpesa?.till ?? s.mpesaTill ?? '',
    paybill: mpesa?.paybill ?? s.mpesaPaybill ?? '',
    account: mpesa?.account ?? s.mpesaAccount ?? '',
    instructions: mpesa?.instructions ?? s.mpesaInstructions ?? '',
    pochi: mpesa?.pochi ?? s.mpesaPochi ?? '',
    helpPhone: mpesa?.helpPhone ?? s.helpPhone ?? s.phone ?? '',
  };
}

/**
 * What this deployment can really do about payment (`payment` on the order
 * payload). Older payloads fall back to the same rules the server applies, so
 * the tracker never promises an M-Pesa prompt that cannot be sent and never
 * hides the customer's only way to prove they paid.
 */
function resolvePayment(opts, mpesa) {
  const p = opts?.payment ?? null;
  const hasManual = Boolean(mpesa.pochi || mpesa.till || mpesa.paybill);
  if (p && typeof p === 'object') {
    const stkLive = p.stkLive === true || state.boot?.paystackLive === true;
    const manualDetails = p.manualDetailsConfigured === true || hasManual;
    return {
      stkLive,
      manualDetails,
      customerCanPay: p.customerCanPay === true || stkLive || manualDetails,
      customerCanClaim: p.customerCanClaim === true || manualDetails || !stkLive,
      message: String(p.message ?? ''),
      state: String(p.state ?? ''),
    };
  }
  const stkLive = state.boot?.paystackLive === true;
  return {
    stkLive,
    manualDetails: hasManual,
    customerCanPay: stkLive || hasManual,
    customerCanClaim: hasManual || !stkLive,
    message: String(state.boot?.settings?.paymentMessage ?? ''),
    state: String(state.boot?.settings?.paymentState ?? ''),
  };
}

/**
 * Contact actions that actually work: server-generated links first, then the
 * boot payload, and nothing at all when no number normalises — so a customer is
 * never pointed at an unconfigured WhatsApp line.
 */
function resolveContact(opts) {
  const c = opts?.contact ?? {};
  const s = state.boot?.settings ?? {};
  const whatsapp = String(c.whatsapp ?? s.whatsapp ?? '').trim();
  const phone = String(c.phone ?? s.phone ?? '').trim();
  const helpPhone = String(c.helpPhone ?? s.helpPhone ?? '').trim();
  const pick = (link, fallback) => {
    if (typeof link === 'string') return link;
    if (!fallback) return '';
    const digits = String(fallback).replace(/\D/g, '');
    return /^0[17]\d{8}$/.test(digits) ? `https://wa.me/254${digits.slice(1)}` : '';
  };
  return {
    whatsapp,
    phone,
    helpPhone,
    whatsappLink: pick(c.whatsappLink, whatsapp),
    phoneLink: typeof c.phoneLink === 'string' ? c.phoneLink : phone ? keLinks(phone).dial : '',
    helpLink: typeof c.helpLink === 'string' ? c.helpLink : helpPhone ? keLinks(helpPhone).dial : '',
    configured: c.configured === true || Boolean(whatsapp || phone),
  };
}

/**
 * "Please wait for your M-Pesa message to be confirmed…" — shown while the
 * prompt is pending and after a manual code is submitted. Points the customer
 * at the help line the owner set in /admin/mpesa (falling back to WhatsApp/
 * call support) when the confirmation takes too long.
 */
function waitingNote(mpesa) {
  const help = mpesa.helpPhone ? keLinks(mpesa.helpPhone) : null;
  const action = help
    ? `please call the help line on <a class="link" href="tel:${esc(help.dial)}">${esc(help.pretty)}</a> or message us on <a class="link" target="_blank" rel="noopener" href="https://wa.me/${esc(help.wa)}">WhatsApp</a>.`
    : 'please use the “Get help” option below to reach us.';
  return `<p class="small pay-wait">Please wait for your M-Pesa message to be confirmed. If the delay has been too much, ${action}</p>`;
}

/** The Lipa na M-Pesa fallback options the admin configured (Pochi la Biashara, Till, Paybill). */
function lipaOptionsList(mpesa, order) {
  const rows = [];
  if (mpesa.pochi) {
    rows.push(
      `<li><b>Lipa na M-Pesa → Pochi la Biashara</b><br>Go to M-Pesa → Lipa na M-Pesa → Pochi la Biashara, enter <b>${esc(
        fmtKePhone(mpesa.pochi),
      )}</b> and amount <b>${ksh(order.total)}</b>.</li>`,
    );
  }
  if (mpesa.till) {
    rows.push(
      `<li><b>Lipa na M-Pesa → Buy Goods and Services</b><br>Till number <b>${esc(mpesa.till)}</b>, amount <b>${ksh(
        order.total,
      )}</b>.</li>`,
    );
  }
  if (mpesa.paybill) {
    rows.push(
      `<li><b>Lipa na M-Pesa → Pay Bill</b><br>Business number <b>${esc(mpesa.paybill)}</b>, account <b>${esc(
        mpesa.account || order.id,
      )}</b>, amount <b>${ksh(order.total)}</b>.</li>`,
    );
  }
  if (!rows.length) return '';
  return `<ul class="lipa-list" style="margin:8px 0 4px;padding-left:20px;display:grid;gap:8px">${rows.join('')}</ul>`;
}

function manualMpesaBlock(order, capability, mpesa, payment) {
  const pay = payment ?? resolvePayment({}, mpesa);
  const hasManual = pay.manualDetails;
  if (!hasManual && !order.claimedReceipt && pay.stkLive) return '';
  if (!hasManual && !order.claimedReceipt && !pay.customerCanClaim) return '';

  if (order.claimedReceipt) {
    return `<div class="pay-state">
      <b>M-Pesa code submitted: ${esc(order.claimedReceipt)}</b>
      ${waitingNote(mpesa)}
      <p class="small">The kitchen has your code and is verifying it against the M-Pesa message before handing your pack to a rider.</p>
      ${mpesa.instructions ? `<p class="small muted">${esc(mpesa.instructions)}</p>` : ''}
    </div>`;
  }
  if (!capability) return '';

  const options = lipaOptionsList(mpesa, order);
  const custom = mpesa.instructions ? `<p class="small muted">${esc(mpesa.instructions)}</p>` : '';

  return `<div class="pay-state">
    <b>${hasManual ? 'Prompt not working? Pay with Lipa na M-Pesa' : 'Paid via M-Pesa already?'}</b>
    ${options}
    ${custom}
    ${hasManual ? waitingNote(mpesa) : ''}
    ${
      hasManual
        ? `<p class="small">Once you have paid, paste your 10-character M-Pesa confirmation code below so the kitchen can verify and release your pack.</p>`
        : `<p class="small">Already paid by M-Pesa? Paste your 10-character M-Pesa confirmation code below so the kitchen can verify and lock it to your order.</p>`
    }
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
  const mpesa = resolveMpesa(opts.mpesa);
  const pay = resolvePayment(opts, mpesa);
  const contact = resolveContact(opts);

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
    action = pay.stkLive
      ? `<p class="muted">We’ll send the M-Pesa prompt the moment your pack is packed. Nothing to do for now.</p>`
      : pay.manualDetails
        ? `<p class="muted">Your pack is being packed. When it is ready this page shows the exact amount and the Lipa na M-Pesa details. Nothing to pay yet.</p>`
        : `<p class="muted">Your pack is being packed. The kitchen will contact you on ${esc(order.customer.phone)} to arrange M-Pesa payment. Nothing to pay yet.</p>`;
  } else if (s === 2) {
    const label = `${promptSent ? 'Resend' : 'Send'} M-Pesa prompt (${ksh(order.total)})`;
    if (pay.stkLive) {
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
                 <p class="small">A prompt for <b>${ksh(order.total)}</b> was sent to ${esc(order.customer.phone)}. Enter your M-Pesa PIN to pay. If the popup timed out or you cancelled it, nothing was charged, so send it again.</p>
                 ${waitingNote(mpesa)}
                 <div class="row">
                   ${btn('pay-verify', 'I have paid, check now', 'go sm', order.id)}
                   ${btn('pay', 'Resend prompt', 'line sm', order.id)}
                 </div></div>`
              : ''
        }
        ${manualMpesaBlock(order, capability, mpesa, pay)}`;
    } else {
      /* No automated prompt on this deployment. Say plainly what the customer
         can do — and when nothing is published either, keep the code form so
         the order is never stranded without a way to prove payment. */
      const noDetails = pay.customerCanPay
        ? ''
        : `<div class="pay-state">
             <b>Your pack is ready (${ksh(order.total)}) — M-Pesa details are not on this page yet</b>
             <p class="small">The shop has not published its M-Pesa payment details, so we cannot take payment here. The kitchen will call you on ${esc(
               order.customer.phone,
             )} to arrange payment, and your rider is released as soon as it is verified.</p>
           </div>`;
      const manual = manualMpesaBlock(order, capability, mpesa, pay);
      action =
        (noDetails || manual
          ? `${noDetails}${manual}`
          : `<p class="small">Your pack is weighed and ready (${ksh(
              order.total,
            )}). Contact us below to complete M-Pesa payment and dispatch your rider.</p>`);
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
      <a class="btn line" href="/order">See all packs</a></div>`;
  }

  /* Support actions: only ever render a link the shop has actually configured. */
  const helpRaw = contact.helpPhone || mpesa.helpPhone;
  const help = helpRaw ? keLinks(helpRaw) : null;
  const helpDial = contact.helpLink && contact.helpLink.startsWith('tel:') ? contact.helpLink : help?.dial ?? '';
  const whatsappLink = contact.whatsappLink;
  const phoneLink = contact.phoneLink;
  const supportBtn = helpDial
    ? `<a class="btn line" href="${esc(helpDial)}">Call help line ${esc(help ? help.pretty : helpRaw)}</a>`
    : whatsappLink
      ? `<a class="btn line" target="_blank" rel="noopener" href="${esc(whatsappLink)}?text=${encodeURIComponent(
          `Hi Perfect Bite 254, about order ${order.id}`,
        )}">WhatsApp support</a>`
      : phoneLink
        ? `<a class="btn line" href="${esc(phoneLink)}">Call ${esc(contact.phone)}</a>`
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
        <p>Delivery ${ksh(order.fee)}<br>
          <b>Total ${ksh(order.total)}</b>${s >= 3 && order.receipt ? `<br>Receipt ${esc(order.receipt)}` : ''}${
            order.refundAmount > 0 ? `<br>Refunded ${ksh(order.refundAmount)}` : ''
          }</p>
        ${supportBtn}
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
      if (data.order.status >= 5 || data.order.cancelled) {
        stopPolling();
        return;
      }
    } catch {
      failures += 1;
      delay = Math.min(POLL_MS * 2 ** failures, POLL_MAX_MS);
    }
    pollTimer = setTimeout(tick, delay);
  };

  pollTimer = setTimeout(tick, POLL_MS);

  resumeHandlers = () => {
    if (!document.hidden && pollOrderId === id) {
      if (pollTimer) clearTimeout(pollTimer);
      pollTimer = setTimeout(tick, 120);
    }
  };
  document.addEventListener('visibilitychange', resumeHandlers);
  window.addEventListener('focus', resumeHandlers);
}
