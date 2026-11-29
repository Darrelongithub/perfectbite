/**
 * Product detail page, two-tap pack chooser, and static storefront pages
 * (`/about`, `/faq`, `/contact`, 404).
 */
import { DEFAULT_FAQ } from '../seo-copy.js';
import { paymentFromBoot, paymentTokens, pricingTokens, resolveFaq } from '../pricing.js';
import { state, ksh, plural } from '../store.js';
import { esc, btn, field, qtyBox } from '../ui.js';
import { SOCIAL } from './chrome.js';

const paymentPromise = () => paymentTokens(paymentFromBoot(state.boot)).paymentPromise;

export const METHODS = [
  ['grill', 'Grill', 'classic'],
  ['pan', 'Pan-fry', 'chilli'],
  ['bake', 'Bake', 'cheese'],
];

export const addButton = (p, label = 'Add to bag', cls = 'go', act = 'add') =>
  p.available
    ? btn(act, label, cls, p.id)
    : btn(act, p.soldOut ? 'Sold out today' : 'Coming soon', cls, p.id, 'disabled');

export function heroInfo(p) {
  return `<div class="info">
    <h1 aria-live="polite"><span class="swap">${esc(p.name)}</span></h1>
    <p class="price">${ksh(p.price)}</p>
    <p>${esc(p.description)} 800&nbsp;g pack.</p>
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
        <span class="dot" aria-hidden="true"></span>${esc(p.short)}${p.available ? '' : ' · soon'}
      </button>`,
    )
    .join('');

export const faqList = () =>
  `<div class="faq">${resolveFaq(
    DEFAULT_FAQ,
    pricingTokens(
      state.boot?.products ?? [],
      state.boot?.areas ?? [],
      paymentFromBoot(state.boot)
    ),
  )
    .map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`)
    .join('')}</div>`;

/** 2-tap chooser: who is eating, then flavour mood. */
export function chooser() {
  const products = state.boot?.products ?? [];
  const who = [
    ['Just me, or two of us', 1],
    ['A family of four', 2],
    ['A crowd of six or more', 3],
  ];
  const heat = products.length
    ? products.map((x) => [
        x.id === 'chilli'
          ? 'Bring the chilli'
          : x.id === 'cheese'
            ? 'Make it cheesy'
            : `Keep it ${x.short.toLowerCase()}`,
        x.id,
      ])
    : [
        ['Keep it classic', 'classic'],
        ['Bring the chilli', 'chilli'],
        ['Make it cheesy', 'cheese'],
      ];

  const p = state.heat
    ? products.find((x) => x.id === state.heat) ?? products[0]
    : products[0] ?? null;
  const packsCount = Number(state.who) || 2;

  const group = (legend, act, options, current) =>
    `<fieldset class="choices"><legend>${legend}</legend><div class="seg">${options
      .map(
        ([text, value]) =>
          `<button type="button" data-act="${act}" data-arg="${esc(value)}" aria-pressed="${
            String(current) === String(value)
          }">${esc(text)}</button>`,
      )
      .join('')}</div></fieldset>`;

  return `<div class="chooser">
    <div>
      <h2 id="choose-h">Not sure what to get?</h2>
      <p class="muted" style="margin-top:14px">Two taps and we’ll suggest your pack.</p>
      ${group('Who are you feeding?', 'who', who, packsCount)}
      ${group('What flavour mood?', 'heat', heat, p?.id ?? state.heat)}
    </div>
    <div class="verdict waves" aria-live="polite">
      ${
        p
          ? `<img src="${esc(p.img)}" alt="${esc(p.name)}"><h3>${packsCount} × ${esc(p.short)}</h3>
             <p>${plural(packsCount, 'pack')} of 800 g</p>
             <p class="price">${ksh(p.price * packsCount)}</p>
             ${
               p.available
                 ? btn('pick', 'Add to bag', 'go', p.id)
                 : '<p>Sold out today. Try another flavour.</p>'
             }`
          : `<img src="/img/logo.png" alt="" style="object-fit:contain;border:0;width:230px;height:auto;border-radius:0">
             <p class="muted">Pick both above and we’ll do the thinking.</p>`
      }
    </div>
  </div>`;
}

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

  return `<div class="product" id="product-${esc(p.id)}">
    <div class="art"><span><img src="${esc(p.img)}" alt="${esc(p.name)}"></span></div>
    <div class="story">
      <h1>${esc(p.name)}</h1>
      <p class="price" style="color:var(--accent)">${ksh(p.price)}</p>
      <p>${esc(p.description)}</p>
      <ul class="facts">
        <li><span>Pack size</span><b>800 g</b></li>
        <li><span>Meat</span><b>${esc(p.meat)}</b></li>
        <li><span>Ways to cook</span><b>Grill, fry or bake</b></li>
        <li><span>Payment</span><b>M-Pesa, when ready</b></li>
        <li><span>Availability</span><b>${p.available ? 'In stock — same-day delivery' : p.soldOut ? 'Sold out today' : 'Coming soon'}</b></li>
      </ul>
      ${field(`note-${p.id}`, 'Special instructions', { hint: 'Anything the kitchen should know?', area: true, attrs: 'maxlength="120"' })}
      <div class="row">
        ${p.available ? qtyBox('prod-qty', p.id, q) : ''}
        ${addButton(p, 'Add to bag', 'go', 'add-prod')}
        <a class="btn line" href="/order">See all packs</a>
      </div>
      <p class="muted">No payment now. ${esc(paymentPromise())}</p>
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
  <header><h1>Made by hand, fresh every day</h1></header>
  <div class="cols2">
    <div class="stack" style="font-size:22px">
      <p>We make every sausage by hand with our own spice mix, fresh every day in Nairobi.</p>
      <p>You order online. We cook it fresh, and you pay by M-Pesa when your pack is ready.</p>
      <p>No payment up front, no account, and no waiting on hold: your tracking page shows exactly where your pack is.</p>
      <a class="btn go" href="/order">See the flavours</a>
    </div>
    <div class="art"><a href="/product/classic" aria-label="View Classic Pork Sausage"><img src="/img/classic.jpg" alt="Classic pork sausages on a dark plate"></a></div>
  </div>
</div>`;

export const faqView = () => `<div class="wrap page"><header><h1>Questions, answered</h1></header>${faqList()}</div>`;

export function contactView() {
  const { whatsapp, phone, supportPhone } = state.boot?.settings ?? {};
  const helpNumber = supportPhone || phone;
  return `<div class="wrap page">
    <header><h1>Talk to us</h1><p class="muted">Asking about an order? Have your order number ready, or follow it live.</p></header>
    <div class="stack">
      ${
        helpNumber
          ? `<div class="pay-state" role="status">
               <b>Get help: ${esc(helpNumber)}</b>
               <p class="small">Tap the number on your phone to call us about an order. We answer during kitchen hours.</p>
               <a class="btn go" href="tel:${esc(helpNumber)}">Call ${esc(helpNumber)}</a>
             </div>`
          : `<div class="pay-state" role="status">
               <b>No support number is published yet</b>
               <p class="small">The owner has not added a Get Help number. Track your order, or use the social links below.</p>
             </div>`
      }
      <div class="row">
        ${whatsapp ? `<a class="btn ${helpNumber ? 'line' : 'go'}" target="_blank" rel="noopener" href="https://wa.me/254${esc(String(whatsapp).slice(1))}">WhatsApp ${esc(whatsapp)}</a>` : ''}
        ${SOCIAL.map(([n, h, u]) => `<a class="btn line" target="_blank" rel="noopener" href="${u}">${n} ${h}</a>`).join('')}
      </div>
      <a class="link" href="/track">Track an order</a>
      <a class="link" href="/faq">Read the questions we get most</a>
    </div>
  </div>`;
}

export const notFound = () => `<div class="wrap page">
  <header><h1>We couldn’t find that page</h1><p class="muted">The link may be old, or the pack may have been renamed.</p></header>
  <div class="row"><a class="btn go" href="/order">See all packs</a><a class="btn line" href="/track">Track an order</a></div>
</div>`;
