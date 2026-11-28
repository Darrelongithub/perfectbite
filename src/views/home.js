/**
 * Home: the plate wheel hero, the flavour stories, the order journey, the
 * "help me choose" chooser, cooking clips, upcoming meats and the FAQ.
 *
 * Upgrade A lives here: on <=600px a row of flavour pills sits directly under
 * the wheel and above the <h1>, so the three flavours are visible and tappable
 * without scrolling.
 */
import { state, bag, ksh, plural } from '../store.js';
import { esc, icon, btn, field, price, qtyBox, productImage } from '../ui.js';
import { SOCIAL } from './chrome.js';

const FAQ = [
  ['When do I pay?', 'When your order is ready, by M-Pesa. We send the prompt to your phone. Nothing is charged when you order.'],
  ['How do I cook them?', 'Grill, pan-fry or bake. They are fully cooked through the spiced mix, so 6–8 minutes on a medium heat is all they need.'],
  ['How long does an order take?', 'Most orders are cooked and packed within the hour. You can follow every step on the tracking page.'],
  ['What if my payment fails?', 'Nothing is lost. Your order stays ready and you can send the prompt again from the tracking page.'],
  ['Where do you deliver?', 'Across Nairobi, to the estates listed at checkout. We also have a Pickup Mtaani point.'],
  ['Do you deliver outside Nairobi?', 'Not yet. Nairobi only for now. Leave your number and we will tell you when that changes.']
];

export const METHODS = [
  ['grill', 'Grill', 'classic'],
  ['pan', 'Pan-fry', 'chilli'],
  ['bake', 'Bake', 'cheese']
];

const addButton = (p, label = 'Add to bag', cls = 'go') =>
  p.available
    ? btn('add', label, cls, p.id)
    : btn('add', p.soldOut ? 'Sold out today' : 'Coming soon', cls, p.id, 'disabled');

function heroInfo(p) {
  return `<div class="info">
    <h1 aria-live="polite"><span class="swap">${esc(p.name)}</span></h1>
    <p class="price">${ksh(p.price)}</p>
    <p>${esc(p.description)} 800&nbsp;g pack.</p>
    ${field(`note-${p.id}`, 'Special instructions', { hint: 'Anything the kitchen should know?', attrs: 'maxlength="120"' })}
    <div class="row">
      ${qtyBox('qty', p.id, state.qty)}
      ${addButton(p)}
      <a class="btn line" href="/product/${esc(p.id)}">View pack</a>
    </div>
  </div>`;
}

/** The flavour pills are the mobile-only Upgrade A control. */
const flavourPills = list =>
  list
    .map(
      (p, i) => `<button type="button" data-act="slide" data-arg="${i}" aria-pressed="${i === state.hero}">
        <span class="dot" aria-hidden="true"></span>${esc(p.short)}${p.available ? '' : ' · soon'}
      </button>`
    )
    .join('');

export function homeView() {
  const list = state.boot?.products ?? [];
  if (!list.length) return `<div class="wrap page"><p>Our menu is being updated. Check back shortly.</p></div>`;
  state.hero = ((state.hero % list.length) + list.length) % list.length;
  const p = list[state.hero];
  const tones = ['', 't-blush', 't-wine'];
  const meats = state.meats ?? state.boot?.meats ?? {};
  const meatOrder = state.boot?.meatOrder ?? Object.keys(meats);
  const videos = state.boot?.settings?.videos ?? {};

  return `
<section class="hero on-dark" style="--tone:${esc(p.tone)}" aria-roledescription="carousel" aria-label="Flavours">
  <div class="ghost" aria-hidden="true">${esc(p.short)}</div>
  <div class="wrap">
    <div>
      <p class="promise">Order now, we cook it fresh, and you pay by M-Pesa when your pack is ready.</p>
      <div id="heroInfo">${heroInfo(p)}</div>
      <div class="pager">
        <button class="icon" data-act="turn" data-arg="-1" aria-label="Previous flavour">${icon('left')}</button>
        <div class="dots">${list
          .map(
            (x, i) =>
              `<button data-act="slide" data-arg="${i}" aria-label="${esc(x.name)}" aria-current="${i === state.hero}"><i></i></button>`
          )
          .join('')}</div>
        <button class="icon" data-act="turn" data-arg="1" aria-label="Next flavour">${icon('right')}</button>
        <button type="button" class="link" data-act="choose">Help me choose</button>
      </div>
    </div>
    <div class="wheel" id="wheel" tabindex="0" aria-label="Plate wheel. Swipe or use the arrow keys to change flavour.">
      <div class="orbit" aria-hidden="true"></div>
      ${list.map(x => `<div class="plate"><span>${productImage(x.img, x.name)}</span></div>`).join('')}
    </div>
    <div class="flavour-pills" role="group" aria-label="Pick a flavour">${flavourPills(list)}</div>
  </div>
</section>

<div class="ribbon"><div id="ribbon">${[0, 1, 2]
    .map(n =>
      list
        .map(
          x =>
            `<a href="/product/${esc(x.id)}" ${n ? 'tabindex="-1" aria-hidden="true"' : ''}>${esc(x.short)}</a><i></i>`
        )
        .join('')
    )
    .join('')}</div></div>

<div id="packs"><h2 class="sr">Pick your pack</h2>${list
    .map(
      (x, i) => `
<article class="flavour ${tones[i % 3]} ${x.available ? '' : 'soldout'}">
  <div class="wrap">
    <div class="art"><a href="/product/${esc(x.id)}" aria-label="View ${esc(x.name)}">${productImage(
      x.img,
      '',
      'data-spin'
    )}</a></div>
    <div class="story">
      <h3><a href="/product/${esc(x.id)}">${esc(x.name)}</a></h3>
      <p>${esc(x.description)}</p>
      <p class="price">${ksh(x.price)} <span class="muted" style="font:400 18px var(--body)">for 800&nbsp;g</span></p>
      <div class="row">${addButton(x)}<a class="btn line" href="/product/${esc(x.id)}">View pack</a></div>
    </div>
  </div>
</article>`
    )
    .join('')}</div>

<section class="journey waves section" id="how" aria-labelledby="how-h">
  <div class="wrap">
    <div class="head">
      <h2 id="how-h">Nothing to pay until it’s ready</h2>
      <p class="muted">Small-batch sausages, made in Nairobi. Most orders are packed within the hour.</p>
    </div>
    <div class="track-line" id="line" aria-hidden="true"><i></i></div>
    <ol>
      <li><h3>Our own spice mix</h3><p class="muted">Made by hand in Nairobi, no fillers.</p></li>
      <li><h3>Made fresh daily</h3><p class="muted">Order online. We cook and pack it fresh.</p></li>
      <li><h3>Pay when ready</h3><p class="muted">No payment until we send the M-Pesa prompt.</p></li>
      <li><h3>Delivered to your door</h3><p class="muted">Across Nairobi, straight from our kitchen. Follow it live.</p></li>
    </ol>
  </div>
</section>

<section class="section wrap" id="choose" aria-labelledby="choose-h">${chooser()}</section>

<section class="wrap" id="cooking" aria-labelledby="cook-h" style="padding-bottom:var(--space)">
  <h2 id="cook-h">How do you cook yours?</h2>
  <div class="cook">${METHODS.map(([key, title, img]) => {
    const url = videos[key] || SOCIAL[0][2];
    return `<a class="method" href="${esc(url)}" target="_blank" rel="noopener">
      <img src="/img/${img}.jpg" alt="" loading="lazy">
      <div><strong>${title}</strong><span>${icon('play')} ${videos[key] ? 'Watch the clip' : 'See clips on TikTok'}</span></div>
    </a>`;
  }).join('')}</div>
</section>

<section class="wrap meats" id="meats" aria-labelledby="meat-h" style="padding-bottom:var(--space)">
  <ul class="meat-list">${meatOrder
    .map(
      m =>
        `<li class="${meats[m] ? '' : 'soon'}"><b>${esc(m)}</b><span class="chip ${meats[m] ? 'ok' : ''}">${
          meats[m] ? 'Available now' : 'Coming soon'
        }</span></li>`
    )
    .join('')}</ul>
  <form class="stack sticky" data-form="lead" novalidate>
    <h2 id="meat-h">More meats are on the way</h2>
    <p class="muted">Leave your phone number and we’ll message you when the next meat goes live.</p>
    ${field('lead', 'Phone number for launch alerts', { type: 'tel', hint: '07XX XXX XXX', attrs: 'autocomplete="tel"' })}
    ${field('lead-meat', 'Which meat?', { options: meatOrder.filter(m => !meats[m]).map(m => [m, m]).concat([['Any', 'Any of them']]) })}
    <button class="btn go">Notify me</button>
  </form>
</section>

<section class="wrap" style="padding-bottom:var(--space)" aria-labelledby="faq-h">
  <h2 id="faq-h" style="margin-bottom:20px">Before you order</h2>
  ${faqList()}
</section>`;
}

export const faqList = () =>
  `<div class="faq">${FAQ.map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join('')}</div>`;

/** 2-tap chooser: who is eating, then flavour mood. */
function chooser() {
  const who = [
    ['Just me, or two of us', 1],
    ['A family of four', 2],
    ['A crowd of six or more', 3]
  ];
  const heat = [
    ['Keep it classic', 'classic'],
    ['Bring the chilli', 'chilli'],
    ['Make it cheesy', 'cheese']
  ];
  const p = state.heat ? (state.boot?.products ?? []).find(x => x.id === state.heat) : null;

  const group = (legend, act, options, current) =>
    `<fieldset class="choices"><legend>${legend}</legend><div class="seg">${options
      .map(
        ([text, value]) =>
          `<button type="button" data-act="${act}" data-arg="${esc(value)}" aria-pressed="${
            String(current) === String(value)
          }">${text}</button>`
      )
      .join('')}</div></fieldset>`;

  return `<div class="chooser">
    <div>
      <h2 id="choose-h">Not sure what to get?</h2>
      <p class="muted" style="margin-top:14px">Two taps and we’ll suggest your pack.</p>
      ${group('Who are you feeding?', 'who', who, state.who)}
      ${group('What flavour mood?', 'heat', heat, state.heat)}
    </div>
    <div class="verdict waves" aria-live="polite">
      ${
        p && state.who
          ? `<img src="${esc(p.img)}" alt=""><h3>${state.who} × ${esc(p.short)}</h3>
             <p>${plural(state.who, 'pack')} of 800 g</p>
             <p class="price">${ksh(p.price * state.who)}</p>
             ${p.available ? btn('pick', 'Add to bag', 'go', p.id) : '<p>Sold out today. Try another flavour.</p>'}`
          : `<img src="/img/logo.png" alt="" style="object-fit:contain;border:0;width:230px;height:auto;border-radius:0">
             <h3>Your pack shows up here</h3>
             <p>${
               state.who ? 'Now pick a flavour mood.' : state.heat ? 'Now tell us who is eating.' : 'Answer both questions.'
             }</p>`
      }
    </div>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Product detail                                                             */
/* -------------------------------------------------------------------------- */
export function productView(id) {
  const list = state.boot?.products ?? [];
  const index = list.findIndex(p => p.id === id);
  if (index < 0) return notFound();
  const p = list[index];
  const n = list.length;
  const prev = list[(index - 1 + n) % n];
  const next = list[(index + 1) % n];
  return `<div class="product">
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
      </ul>
      ${field(`note-${p.id}`, 'Special instructions', { hint: 'Anything the kitchen should know?', area: true, attrs: 'maxlength="120"' })}
      <div class="row">${qtyBox('qty', p.id, state.qty)}${addButton(p)}</div>
      <p class="muted">No payment now. We send an M-Pesa prompt when your order is ready.</p>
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
      <a class="btn go" href="/shop">See the flavours</a>
    </div>
    <div class="art"><a href="/product/classic" aria-label="View Classic Pork Sausage"><img src="/img/classic.jpg" alt="Classic pork sausages on a dark plate"></a></div>
  </div>
</div>`;

export const faqView = () => `<div class="wrap page"><header><h1>Questions, answered</h1></header>${faqList()}</div>`;

export function contactView() {
  const { whatsapp, phone } = state.boot?.settings ?? {};
  return `<div class="wrap page">
    <header><h1>Talk to us</h1><p class="muted">Asking about an order? Have your order number ready, or follow it live.</p></header>
    <div class="stack">
      <div class="row">
        ${whatsapp ? `<a class="btn go" target="_blank" rel="noopener" href="https://wa.me/254${esc(String(whatsapp).slice(1))}">WhatsApp ${esc(whatsapp)}</a>` : ''}
        ${phone ? `<a class="btn line" href="tel:${esc(phone)}">Call ${esc(phone)}</a>` : ''}
        ${SOCIAL.map(([n, h, u]) => `<a class="btn line" target="_blank" rel="noopener" href="${u}">${n} ${h}</a>`).join('')}
      </div>
      ${!whatsapp && !phone ? '<p class="muted">The owner has not added a contact number yet. The social links above reach the kitchen.</p>' : ''}
      <a class="link" href="/track">Track an order</a>
      <a class="link" href="/faq">Read the questions we get most</a>
    </div>
  </div>`;
}

export const notFound = () => `<div class="wrap page">
  <header><h1>We couldn’t find that page</h1><p class="muted">The link may be old, or the pack may have been renamed.</p></header>
  <div class="row"><a class="btn go" href="/">Back to the shop</a><a class="btn line" href="/track">Track an order</a></div>
</div>`;

export { addButton, heroInfo, flavourPills };
