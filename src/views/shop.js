/**
 * Bag drawer, search, and the checkout page (county → constituency → Nairobi
 * delivery area → landmark, plus the optional "Save my details on this phone").
 */
import { state, bag, me, ksh, plural, normalisePhone, computeCouponDiscount } from '../store.js';
import { paymentFromBoot, paymentTokens } from '../pricing.js';
import { esc, icon, field, val, qtyBox, emptyBag, productImage, toast } from '../ui.js';
import { sourcePayload } from '../track-analytics.js';

const paymentCopy = () => paymentTokens(paymentFromBoot(state.boot));

/* -------------------------------------------------------------------------- */
/* Bag                                                                        */
/* -------------------------------------------------------------------------- */
export function bagLines() {
  if (!bag.lines.length) return '';
  return bag.lines
    .map((l, index) => {
      const p = bag.product(l.id);
      const live = Boolean(p?.available);
      const name = p?.name ?? 'Item no longer on the menu';
      return `<div class="item${live ? '' : ' is-unavailable'}">
        ${productImage(p?.img, '')}
        <p>${esc(name)}${l.note ? `<small>${esc(l.note)}</small>` : ''}${
          live ? '' : `<small class="err">${p ? 'Sold out' : 'No longer available'}. Remove it to continue.</small>`
        }</p>
        <b class="num nowrap">${live ? ksh(p.price * l.qty) : '—'}</b>
        <span></span>
        <div class="row">${
          live
            ? qtyBox('line', index, l.qty, true)
            : `<span class="muted small">Not counted</span>`
        }<button type="button" class="link" data-act="remove" data-arg="${index}">Remove</button></div>
      </div>`;
    })
    .join('');
}

export function bagDialog() {
  const count = bag.count();
  const dropped = bag.lines.length - bag.live().length;
  return `<div class="row between">
      <h2 style="font-size:40px">Your bag</h2>
      <button class="icon" data-act="close" aria-label="Close bag">${icon('close')}</button>
    </div>
    ${
      dropped > 0
        ? `<p class="err-block small" role="status">${plural(dropped, 'item')} sold out and ${dropped === 1 ? 'was' : 'were'} left out of this bag.</p>`
        : ''
    }
    ${
      count
        ? `${bagLines()}
           <div class="sum total"><span>Subtotal</span><span class="num nowrap">${ksh(bag.subtotal())}</span></div>
           <p class="muted" style="margin-bottom:18px">Delivery is worked out from your area at checkout.</p>
           <a class="btn go wide" href="/checkout">Go to checkout</a>`
        : emptyBag()
    }`;
}

/* -------------------------------------------------------------------------- */
/* Search                                                                     */
/* -------------------------------------------------------------------------- */
export function searchResults(query) {
  const q = String(query ?? '').trim().toLowerCase();
  const products = state.boot?.products ?? [];
  const meats = state.boot?.meats ?? {};
  const found = q
    ? products.filter((p) => `${p.name} ${p.description} ${p.meat}`.toLowerCase().includes(q))
    : products;
  const upcoming = q
    ? Object.keys(meats).filter((m) => !meats[m] && m.toLowerCase().includes(q))
    : [];

  const rows =
    found
      .map(
        (p) => `<a class="item" href="/product/${esc(p.id)}" style="text-decoration:none">
          ${productImage(p.img, '')}<p>${esc(p.name)}${
            p.available ? '' : `<small>${p.soldOut ? 'Sold out today' : 'Coming soon'}</small>`
          }</p><b class="num nowrap">${ksh(p.price)}</b></a>`,
      )
      .join('') +
    upcoming
      .map((m) => `<div class="line-row"><span>${esc(m)}</span><span class="chip">Coming soon</span></div>`)
      .join('');

  return rows || '<p style="padding-top:16px">No match. Try “cheese”, “chilli” or “pork”.</p>';
}

/* -------------------------------------------------------------------------- */
/* Checkout                                                                   */
/* -------------------------------------------------------------------------- */
export function checkoutView() {
  if (!bag.count()) {
    const stale = bag.lines.length;
    return `<div class="wrap page"><header><h1>Checkout</h1>
      <p>${stale ? 'Everything in your bag is sold out right now.' : 'Your bag is empty.'}</p></header>
      <div class="row">
        <a class="btn go" href="/order">Pick a pack</a>
        ${stale ? '<button type="button" class="btn line" data-act="clear-bag">Clear the sold-out items</button>' : ''}
      </div></div>`;
  }

  const saved = me.defaults();
  const c = Object.fromEntries(
    Object.keys(saved).map((k) => [k, state.drafts[`c-${k}`] ?? saved[k]]),
  );
  const inNairobi = c.county === 'Nairobi';
  const areas = state.boot?.areas ?? [];
  const area = inNairobi ? areas.find((a) => a.name === c.area) : undefined;
  const subtotal = bag.subtotal();
  const discount = computeCouponDiscount(state.coupon, subtotal);
  const minSpend = Number(state.coupon.minSpend ?? state.coupon.minSubtotal ?? 0);
  const belowMin = Boolean(state.coupon.code && minSpend > 0 && subtotal < minSpend);
  const total = Math.max(0, subtotal - discount) + (area ? area.fee : 0);
  const dropped = bag.dropped();
  const pay = paymentFromBoot(state.boot);
  const payCopy = paymentTokens(pay);
  const GEO = state.GEO ?? {};
  const counties = Object.keys(GEO);
  const f = (k, label, opts = {}) => field(`c-${k}`, label, { value: saved[k], ...opts });

  const couponLabel =
    state.coupon.kind === 'fixed' || state.coupon.type === 'fixed'
      ? `${ksh(state.coupon.amount || state.coupon.value)} off`
      : `${state.coupon.pct || state.coupon.value}% off`;

  const paymentPanel = pay.live
    ? `<div class="pay-state" role="status">
         <b>Pay by M-Pesa when your pack is ready</b>
         <p class="small">Nothing is charged now. When the kitchen packs your order we send an M-Pesa prompt to ${esc(c.phone || 'your phone')}. Enter your M-Pesa PIN on your phone to pay.</p>
       </div>`
    : pay.till || pay.paybill
      ? `<div class="pay-state" role="status">
           <b>Pay by M-Pesa when your pack is ready</b>
           <p class="small">Nothing is charged now. When your order is packed your tracking page shows the exact amount and these details:</p>
           ${
             pay.till
               ? `<p class="small">Buy Goods Till <b>${esc(pay.till)}</b></p>`
               : `<p class="small">Paybill <b>${esc(pay.paybill)}</b>${
                   state.boot?.settings?.mpesa?.account
                     ? ` · Account <b>${esc(state.boot.settings.mpesa.account)}</b>`
                     : ''
                 }</p>`
           }
           ${state.boot?.settings?.mpesa?.instructions ? `<p class="small">${esc(state.boot.settings.mpesa.instructions)}</p>` : ''}
           <p class="small">Keep your M-Pesa confirmation code — you paste it on the tracking page so the kitchen can verify it.</p>
         </div>`
      : `<div class="pay-state" role="status">
           <b>Payment is arranged after the kitchen confirms your order</b>
           <p class="small">Nothing is charged now and no payment prompt is sent automatically. The kitchen contacts ${esc(c.phone || 'you')} to confirm the order and arrange M-Pesa payment. Payment is only confirmed once they verify it.</p>
         </div>`;

  return `<div class="wrap page">
  <header>
    <h1>Checkout</h1>
    <p class="muted">Your details stay on this phone, so next time takes two taps.
      ${me.has() ? '<button type="button" class="link" data-act="forget">Not you? Clear saved details</button>' : ''}
    </p>
  </header>

  ${
    dropped
      ? `<p class="err-block" role="alert">${plural(dropped, 'item')} in your bag ${dropped === 1 ? 'is' : 'are'} sold out and ${dropped === 1 ? 'is' : 'are'} not counted. Remove ${dropped === 1 ? 'it' : 'them'} below to continue.</p>`
      : ''
  }

  <div class="cols2">
    <form class="panel fieldsets" id="orderForm" data-form="order" novalidate>
      <h2>Where is it going?</h2>
      <div class="form-grid">
        ${f('name', 'Full name', { required: true, attrs: 'autocomplete="name"' })}
        ${f('phone', 'M-Pesa phone number', { type: 'tel', required: true, hint: '07XX XXX XXX', attrs: 'autocomplete="tel" inputmode="tel"' })}
        ${f('county', 'County', { options: counties.length ? counties : ['Nairobi'], attrs: 'data-rerender' })}
        ${f('constituency', 'Constituency (optional)', {
          options: [['', 'Choose one'], ...(GEO[c.county] ?? []).map((x) => [x, x])],
        })}
        ${f('area', 'Area, estate or pickup point', {
          cls: 'full',
          required: true,
          options: [
            ['', 'Choose to see the delivery fee'],
            ...areas.map((a) => [
              a.name,
              `${a.name}, ${ksh(a.fee)}${a.kind === 'pickup' ? ' (pickup)' : ''}`,
            ]),
          ],
          attrs: `data-rerender ${inNairobi ? '' : 'disabled'}`,
        })}
        ${
          inNairobi
            ? ''
            : '<p class="full err-block" role="alert">We deliver across Nairobi only for now. Choose Nairobi County to place this order.</p>'
        }
        ${f('street', 'Street or building', { cls: 'full', required: true, hint: 'Road, building, house number', attrs: 'autocomplete="street-address"' })}
        ${f('landmark', 'Landmark', { cls: 'full', required: true, hint: 'What should the rider look for?' })}
        ${f('rider', 'Note for the rider (optional)', { cls: 'full', area: true, hint: 'Gate colour, floor, who to ask for', attrs: 'maxlength="200"' })}
      </div>
      <label class="row small" style="gap:10px;cursor:pointer;font-weight:600">
        <input type="checkbox" data-bind="c-save" ${c.save === false ? '' : 'checked'} style="width:20px;height:20px;min-height:0">
        Save my details on this phone
      </label>
      <button type="submit" class="sr" tabindex="-1">Place order</button>
    </form>

    <aside class="receipt" aria-label="Order summary">
      <h2 style="font-size:30px">Your bag</h2>
      ${bagLines()}
      <form class="row" data-form="coupon" style="flex-wrap:nowrap;align-items:flex-end;margin-block:18px">
        ${field('coupon', 'Coupon or promo code', { value: state.coupon.code, attrs: 'autocapitalize="characters"' })}
        <button class="btn line" style="min-height:52px">Apply</button>
      </form>
      <div class="sum"><span>Subtotal</span><span class="num nowrap">${ksh(subtotal)}</span></div>
      ${
        state.coupon.code
          ? belowMin
            ? `<div class="sum small" style="color:var(--accent)"><span>${esc(state.coupon.code)} needs ${ksh(minSpend)} subtotal</span><button type="button" class="link" data-act="clear-coupon">Remove</button></div>`
            : `<div class="sum" style="color:var(--ok)"><span>${esc(state.coupon.code)}, ${esc(couponLabel)} <button type="button" class="link small" data-act="clear-coupon">Remove</button></span><span class="num nowrap">−${ksh(discount)}</span></div>`
          : ''
      }
      <div class="sum"><span>Delivery</span><span class="num nowrap">${area && inNairobi ? ksh(area.fee) : 'Choose an area'}</span></div>
      <div class="sum total"><span>Total</span><span class="num nowrap">${ksh(total)}</span></div>
      ${paymentPanel}
      <button class="btn go wide" form="orderForm" id="placeOrder" ${inNairobi && !dropped ? '' : 'disabled'}>
        ${dropped ? 'Remove sold-out items first' : `Place order · ${pay.live ? 'pay when ready' : 'no payment now'}`}
      </button>
      <p class="muted" style="margin-top:14px;text-align:center">Nothing is charged now. ${esc(payCopy.paymentPromise)}</p>
      <p class="muted small" style="text-align:center">Only Nairobi delivery for now. Fees and prices are set by the kitchen, then re-checked by the server — never by your browser.</p>
    </aside>
  </div>
</div>`;
}

/** Client-side validation mirrors the server exactly; the server re-checks. */
export function validateOrder() {
  const saved = me.defaults();
  const c = Object.fromEntries(
    [...Object.keys(saved)].map((k) => [
      `c-${k}`,
      val(`c-${k}`, String(state.drafts[`c-${k}`] ?? saved[k] ?? '')),
    ]),
  );
  const errors = {};
  if (!c['c-name']) errors['c-name'] = 'Enter your name.';
  const phone = normalisePhone(c['c-phone']);
  if (!phone) errors['c-phone'] = 'Enter a Kenyan number, like 07XX XXX XXX.';
  if (c['c-county'] !== 'Nairobi') errors['c-county'] = 'We deliver across Nairobi only for now.';
  if (!c['c-area']) errors['c-area'] = 'Choose your area to set the delivery fee.';
  else if (!(state.boot?.areas ?? []).some((a) => a.name === c['c-area']))
    errors['c-area'] = 'That area changed. Choose again.';
  if (!c['c-street']) errors['c-street'] = 'Enter your street or building.';
  if (!c['c-landmark']) errors['c-landmark'] = 'Add a landmark so the rider can find you.';
  return { errors, customer: c, phone };
}

/**
 * The order body. `source` carries the marketing attribution captured on the
 * visitor's first page view; the server normalises it and stores it as
 * orders.utm_*, which is what feeds "Where Orders Come From" in /admin.
 */
export function orderPayload(customer, phone) {
  const subtotal = bag.subtotal();
  const discount = computeCouponDiscount(state.coupon, subtotal);
  return {
    items: bag.payload(),
    coupon: state.coupon.code && discount > 0 ? state.coupon.code : undefined,
    source: sourcePayload(),
    customer: {
      name: customer['c-name'],
      phone,
      county: customer['c-county'] || 'Nairobi',
      constituency: customer['c-constituency'] || '',
      area: customer['c-area'],
      street: customer['c-street'],
      landmark: customer['c-landmark'],
      riderNote: customer['c-rider'] || '',
    },
  };
}

export { toast };
