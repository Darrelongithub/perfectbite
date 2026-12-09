/**
 * Bag drawer and Nairobi checkout page.
 */
import { state, bag, me, ksh, plural, normalisePhone } from '../store.js';
import { paymentFromBoot, paymentTokens } from '../pricing.js';
import { esc, icon, field, val, qtyBox, emptyBag, productImage, toast } from '../ui.js';

/* -------------------------------------------------------------------------- */
/* Bag                                                                        */
/* -------------------------------------------------------------------------- */
export function bagLines() {
  const lines = bag.live();
  if (!lines.length) return '';
  return lines
    .map((l) => {
      const p = bag.product(l.id);
      const index = bag.lines.indexOf(l);
      return `<div class="item">
        ${productImage(p.img, '')}
        <p>${esc(p.name)}${l.note ? `<small>${esc(l.note)}</small>` : ''}${
          p.available ? '' : '<small class="err">Sold out. Remove it to order.</small>'
        }</p>
        <b class="num nowrap">${ksh(p.price * l.qty)}</b>
        <span></span>
        <div class="row">${qtyBox('line', index, l.qty, true)}<button type="button" class="link" data-act="remove" data-arg="${index}">Remove</button></div>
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
           <p class="muted" style="margin-bottom:18px">Delivery is calculated from your Nairobi area at checkout.</p>
           <a class="btn go wide" href="/checkout">Go to checkout</a>`
        : emptyBag()
    }`;
}

/* -------------------------------------------------------------------------- */
/* Checkout                                                                   */
/* -------------------------------------------------------------------------- */
export function checkoutView() {
  if (!bag.count()) {
    return `<div class="wrap page"><header><h1>Checkout</h1><p>Your bag is empty.</p></header>
      <a class="btn go" href="/order">Pick a pack</a></div>`;
  }

  const saved = me.defaults();
  const c = Object.fromEntries(
    Object.keys(saved).map((k) => [k, state.drafts[`c-${k}`] ?? saved[k]]),
  );
  const areas = state.boot?.areas ?? [];
  const area = areas.find((a) => a.name === c.area);
  const subtotal = bag.subtotal();
  const total = subtotal + (area ? area.fee : 0);
  const payment = paymentTokens(paymentFromBoot(state.boot));
  const dropped = bag.dropped();
  const f = (k, label, opts = {}) => field(`c-${k}`, label, { value: saved[k], ...opts });

  return `<div class="wrap page">
  <header>
    <h1>Checkout</h1>
    <p class="muted">Delivery across Nairobi, or Pickup Mtaani. The fee for your area is shown below.
      ${me.has() ? '<button type="button" class="link" data-act="forget">Not you? Clear saved details</button>' : ''}
    </p>
  </header>

  <div class="cols2">
    <form class="panel fieldsets" id="orderForm" data-form="order" novalidate>
      <h2>Where is it going?</h2>
      <div class="form-grid">
        ${f('name', 'Full name', { attrs: 'autocomplete="name"' })}
        ${f('phone', 'M-Pesa phone number', { type: 'tel', hint: '07XX XXX XXX', attrs: 'autocomplete="tel" inputmode="tel"' })}
        ${f('area', 'Nairobi area, estate or Pickup Mtaani point', {
          cls: 'full',
          options: [
            ['', 'Choose to see the delivery fee'],
            ...areas.map((a) => [
              a.name,
              `${a.name} · ${ksh(a.fee)}${a.kind === 'pickup' ? ' (Pickup Mtaani)' : ''}`,
            ]),
          ],
          attrs: 'data-rerender',
        })}
        ${f('street', 'Street, building or Pickup agent name', {
          cls: 'full',
          hint: 'Road, apartment name or Pickup Mtaani agent',
          attrs: 'autocomplete="street-address"',
        })}
        ${f('landmark', 'Landmark', { cls: 'full', hint: 'What should the rider look for?' })}
        ${f('rider', 'Note for kitchen or rider (optional)', {
          cls: 'full',
          area: true,
          hint: 'Gate colour, floor, or packing instructions',
          attrs: 'maxlength="200"',
        })}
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
      <div class="sum" style="margin-top:16px"><span>Subtotal</span><span class="num nowrap">${ksh(subtotal)}</span></div>
      <div class="sum"><span>Delivery</span><span class="num nowrap">${area ? ksh(area.fee) : 'Choose an area'}</span></div>
      <div class="sum total"><span>Total</span><span class="num nowrap">${ksh(total)}</span></div>
      ${dropped > 0 ? `<p class="err-block small" role="status">${plural(dropped, 'item')} in your bag ${dropped === 1 ? 'is' : 'are'} sold out. Remove ${dropped === 1 ? 'it' : 'them'} to place this order.</p>` : ''}
      <button class="btn go wide" form="orderForm" id="placeOrder" ${dropped > 0 ? 'disabled' : ''}>
        Place order
      </button>
      <p class="muted" style="margin-top:14px;text-align:center">${esc(payment.paymentPromise)}</p>
    </aside>
  </div>
</div>`;
}

/** Client-side validation mirrors the server; the server re-checks every field. */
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
  if (!c['c-area']) errors['c-area'] = 'Choose your area to set the delivery fee.';
  else if (!(state.boot?.areas ?? []).some((a) => a.name === c['c-area'])) {
    errors['c-area'] = 'That area changed. Choose again.';
  }
  if (!c['c-street']) errors['c-street'] = 'Enter your street or building.';
  if (!c['c-landmark']) errors['c-landmark'] = 'Add a landmark so the rider can find you.';
  return { errors, customer: c, phone };
}

export function orderPayload(customer, phone) {
  return {
    items: bag.payload(),
    customer: {
      name: customer['c-name'],
      phone,
      county: 'Nairobi',
      area: customer['c-area'],
      street: customer['c-street'],
      landmark: customer['c-landmark'],
      riderNote: customer['c-rider'] || '',
    },
  };
}

export { toast };
