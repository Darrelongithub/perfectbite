/**
 * Product detail page and static storefront pages (`/about`, `/faq`, `/contact`, 404).
 */
import { DEFAULT_FAQ, PACK, SERVING_NOTE, servingAlt } from '../seo-copy.js';
import { pricingTokens, paymentFromBoot, paymentTokens, resolveFaq } from '../pricing.js';
import { state, ksh } from '../store.js';
import { esc, btn, field, qtyBox } from '../ui.js';
import { SOCIAL } from './chrome.js';

export const addButton = (p, label = 'Add to bag', cls = 'go', act = 'add') =>
  p.available ? btn(act, label, cls, p.id) : btn(act, 'Sold out today', cls, p.id, 'disabled');

export function heroInfo(p) {
  return `<div class="info">
    <h1 aria-live="polite"><span class="swap">${esc(p.name)}</span></h1>
    <p class="price">${ksh(p.price)}</p>
    <p>${esc(p.description)} ${PACK.weightLabel} pack, ${PACK.countLong}.</p>
    ${field(`note-${p.id}`, 'Special instructions', { hint: 'Anything the kitchen should know?', attrs: 'maxlength="120"' })}
    <div class="row">
      ${qtyBox('prod-qty', p.id, state.orderQty[p.id] ?? 1)}
      ${addButton(p, 'Add to bag', 'go', 'add-prod')}
      <a class="btn line" href="/product/${esc(p.id)}">View pack</a>
    </div>
  </div>`;
}

export const flavourPills = (list) =>
  list
    .map(
      (p, i) => `<button type="button" data-act="slide" data-arg="${i}" aria-pressed="${i === state.hero}">
        <span class="dot" aria-hidden="true"></span>${esc(p.short)}${p.available ? '' : ' · sold out'}
      </button>`,
    )
    .join('');

export const faqList = () =>
  `<div class="faq">${resolveFaq(
    DEFAULT_FAQ,
    pricingTokens(state.boot?.products ?? [], state.boot?.areas ?? [], paymentFromBoot(state.boot)),
  )
    .map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`)
    .join('')}</div>`;

/* -------------------------------------------------------------------------- */
/* Product detail                                                             */
/* -------------------------------------------------------------------------- */
export function productView(id) {
  const list = state.boot?.products ?? [];
  const index = list.findIndex((p) => p.id === id);
  if (index < 0) return notFound();
  const p = list[index];
  const n = list.length;
  const prev = list[(index - 1 + n) % n];
  const next = list[(index + 1) % n];
  const q = state.orderQty[p.id] ?? 1;
  const pay = paymentTokens(paymentFromBoot(state.boot));

  return `<div class="product" id="product-${esc(p.id)}">
    <div class="art"><span><img src="${esc(p.img)}" alt="${esc(servingAlt(p.name))}"></span><p class="serve">${esc(SERVING_NOTE)}</p></div>
    <div class="story">
      <h1>${esc(p.name)}</h1>
      <p class="price" style="color:var(--accent)">${ksh(p.price)}</p>
      <p>${esc(p.description)}</p>
      <ul class="facts">
        <li><span>What it is</span><b>Raw sausages, for you to cook</b></li>
        <li><span>Pack size</span><b>${PACK.weightLabel}</b></li>
        <li><span>How many</span><b>${PACK.countLong}</b></li>
        <li><span>Meat</span><b>${esc(p.meat)}</b></li>
        <li><span>Ways to cook</span><b>Grill, pan fry or bake</b></li>
        <li><span>Payment</span><b>${esc(pay.paymentShort)}</b></li>
        <li><span>Availability</span><b>${p.available ? 'In stock, ready for dispatch' : 'Sold out today'}</b></li>
      </ul>
      ${field(`note-${p.id}`, 'Special instructions', { hint: 'Anything the kitchen should know?', area: true, attrs: 'maxlength="120"' })}
      <div class="row">
        ${p.available ? qtyBox('prod-qty', p.id, q) : ''}
        ${addButton(p, 'Add to bag', 'go', 'add-prod')}
        <a class="btn line" href="/order">See all packs</a>
      </div>
      <p class="muted">${esc(pay.paymentPromise)}</p>
    </div>
  </div>
  <div class="wrap"><nav class="pn" aria-label="More flavours">
    <a href="/product/${esc(prev.id)}"><small>Previous</small>${esc(prev.name)}</a>
    <a href="/product/${esc(next.id)}"><small>Next</small>${esc(next.name)}</a>
  </nav></div>`;
}

/* -------------------------------------------------------------------------- */
/* Static pages                                                               */
/* -------------------------------------------------------------------------- */
export const aboutView = () => `<div class="wrap page">
  <header><h1>About Perfect Bite 254</h1></header>
  <div class="cols2">
    <div class="stack" style="font-size:22px">
      <p>Perfect Bite 254 packs raw pork sausages in Nairobi. You cook them at home, the way you like them.</p>
      <p>Every pack is ${PACK.weightLabel}, ${PACK.countLong}. The number in a pack depends on how each sausage is stuffed, so we describe packs by weight rather than promising an exact count.</p>
      <p>You order online without an account. Your order number and tracking link show each step, from the pack being packed to the rider leaving with it, and you pay by M-Pesa when your pack is ready.</p>
      <p>Cook them all the way through. The middle should be steaming hot, the juices should run clear and there should be no pink meat. If you have a probe thermometer, 75 °C in the thickest part is the target.</p>
      <a class="btn go" href="/order">See the packs</a>
    </div>
    <div class="art"><a href="/order" aria-label="See the packs"><img src="/img/classic.jpg" alt="Serving suggestion, the sausages cooked and served with a roll and onion salad."></a><p class="serve">${esc(SERVING_NOTE)}</p></div>
  </div>
</div>`;

export const faqView = () =>
  `<div class="wrap page"><header><h1>Questions, answered</h1></header>${faqList()}</div>`;

export function contactView() {
  const { whatsapp, phone, helpPhone } = state.boot?.settings ?? {};
  return `<div class="wrap page">
    <header><h1>Talk to us</h1><p class="muted">Asking about an order? Have your order number ready, or follow it live.</p></header>
    <div class="stack">
      <div class="row">
        ${whatsapp ? `<a class="btn go" target="_blank" rel="noopener" href="https://wa.me/254${esc(String(whatsapp).slice(1))}">WhatsApp ${esc(whatsapp)}</a>` : ''}
        ${phone ? `<a class="btn line" href="tel:${esc(phone)}">Call ${esc(phone)}</a>` : ''}
        ${helpPhone && helpPhone !== phone ? `<a class="btn line" href="tel:${esc(helpPhone)}">Help line ${esc(helpPhone)}</a>` : ''}
        ${SOCIAL.map(([n, h, u]) => `<a class="btn line" target="_blank" rel="noopener" href="${u}">${n} ${h}</a>`).join('')}
      </div>
      ${!whatsapp && !phone ? '<p class="muted">Direct phone contact will appear here once configured. Use the social links above or follow your order live.</p>' : ''}
      <a class="link" href="/track">Track an order</a>
      <a class="link" href="/faq">Read the questions we get most</a>
    </div>
  </div>`;
}

export const notFound = () => `<div class="wrap page">
  <header><h1>We couldn’t find that page</h1><p class="muted">The link may be old, or the pack may have been renamed.</p></header>
  <div class="row"><a class="btn go" href="/order">See all packs</a><a class="btn line" href="/track">Track an order</a></div>
</div>`;
