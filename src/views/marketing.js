/**
 * Storefront landing page (`/`) and fast repeat-buyer menu (`/order`).
 *
 * Mirrors `functions/lib/seo.ts` from `src/seo-copy.js` so edge-rendered HTML
 * and client hydration stay in parity. Flavour names, prices, stock and
 * descriptions come from `/api/bootstrap`, which reads D1, so nothing here
 * hardcodes what the kitchen sells.
 */
import {
  DEFAULT_FAQ,
  PACK,
  PACK_POINTS,
  SERVING_NOTE,
  flavourList,
  RAW_SAUSAGES,
  servingAlt,
} from '../seo-copy.js';
import { pricingTokens, paymentFromBoot, resolveFaq } from '../pricing.js';
import { state, bag, ksh } from '../store.js';
import { esc, icon, btn, qtyBox, productImage } from '../ui.js';

const copyTokens = () =>
  pricingTokens(state.boot?.products ?? [], state.boot?.areas ?? [], paymentFromBoot(state.boot));
const FAQ = () => resolveFaq(DEFAULT_FAQ, copyTokens());

const addButton = (p, label = 'Add to bag', cls = 'go', act = 'add') =>
  p.available ? btn(act, label, cls, p.id) : btn(act, 'Sold out today', cls, p.id, 'disabled');

const priceLine = (p) =>
  `<p class="price">${ksh(p.price)} <span class="muted">per ${PACK.weight} pack</span></p>`;

export function heroPackCta(p) {
  if (!p) return '';
  return `<div class="row">
    <a class="btn go" href="/order" data-cta="order">Order your packs</a>
    ${addButton(p, `Add ${esc(p.short)} (${ksh(p.price)})`, 'line')}
  </div>`;
}

/** Same pack facts list the edge renders: reassurance without comparisons. */
export function packFacts() {
  return `<section class="section wrap" id="in-the-pack" aria-labelledby="in-the-pack-h">
  <div class="head">
    <h2 id="in-the-pack-h">What is in a pack</h2>
    <p class="muted">Raw sausages, weighed and packed before they reach you.</p>
  </div>
  <dl class="pack-facts">${PACK_POINTS.map(
    ([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`,
  ).join('')}</dl>
</section>`;
}

export const cookingGuide = () => {
  const methods = [
    ['Grill', 'Over medium coals, turning them so they colour evenly.'],
    ['Pan fry', 'In a pan on medium heat, turning them as they brown.'],
    ['Bake', 'At 200 °C on a lined tray, turning them once.'],
  ];
  return `<section class="section wrap" id="cooking" aria-labelledby="cooking-h">
  <div class="head">
    <h2 id="cooking-h">How to cook them: grill, pan fry or bake</h2>
    <p class="muted">Cook them all the way through, not just until they look brown. They are already seasoned, so there is no need to boil them or prick the skins.</p>
  </div>
  <ol class="cook-steps">
  ${methods
    .map(
      ([name, text]) => `<li>
      <h3>${esc(name)}</h3>
      <p>${esc(text)}</p>
    </li>`,
    )
    .join('')}
  </ol>
  <p class="muted">Cook them all the way through. The middle should be steaming hot, the juices should run clear and there should be no pink meat. If you have a probe thermometer, 75 °C in the thickest part is the target. A charred outside does not mean the middle is cooked.</p>
  <p class="muted">Keep them in the fridge from the moment they arrive and cook them by the date on the pack.</p>
</section>`;
};

export const faqList = () =>
  `<div class="faq">${FAQ()
    .map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`)
    .join('')}</div>`;

export function closingCta() {
  const riderAreas = (state.boot?.areas ?? []).filter((a) => a.kind === 'rider');
  const minFee = riderAreas.length ? Math.min(...riderAreas.map((a) => a.fee)) : 0;
  return `<section class="section wrap center" id="order-cta">
  <h2>Order your packs</h2>
  <p class="muted">Raw sausages, packed in Nairobi. You pay by M-Pesa when your pack is packed and ready.</p>
  <p><a class="btn go big" href="/order" data-cta="order">Order your packs</a></p>
  <p class="muted">${
    riderAreas.length
      ? `Delivering to ${riderAreas.length} Nairobi estates from ${ksh(minFee)}`
      : 'Nairobi delivery'
  } · Pickup Mtaani available</p>
</section>`;
}

function howSection() {
  return `<section class="journey waves section" id="how" aria-labelledby="how-h">
  <div class="wrap">
    <div class="head">
      <h2 id="how-h">Nothing to pay until your pack is packed</h2>
      <p class="muted">Four steps from your order to your kitchen.</p>
    </div>
    <div class="track-line" id="line" aria-hidden="true"><i></i></div>
    <ol>
      <li><h3>Pick your packs</h3><p class="muted">Choose your flavours and how many packs you want.</p></li>
      <li><h3>We pack it</h3><p class="muted">Your raw sausages are packed and set aside for dispatch. Your tracking link shows each step.</p></li>
      <li><h3>Pay when it is packed</h3><p class="muted">${esc(copyTokens().paymentPromise)}</p></li>
      <li><h3>Rider or pickup</h3><p class="muted">Delivered across Nairobi, or collected at a Pickup Mtaani point. Follow the order live.</p></li>
    </ol>
  </div>
</section>`;
}

function hero(list, p) {
  return `<section class="hero hero-top on-dark" style="--tone:${esc(p.tone || '#5C1F1A')}" aria-roledescription="carousel" aria-label="Flavours">
  <div class="ghost" aria-hidden="true">${esc(p.short)}</div>
  <div class="wrap">
    <div class="hero-copy">
      <p class="promise">Order now, and pay by M-Pesa when your pack is packed.</p>
      <h1><span class="swap">${esc(RAW_SAUSAGES)}, packed in Nairobi</span></h1>
      <p class="hero-sub">${esc(
        `${flavourList(list) ? `${flavourList(list)}. ` : ''}Each pack is ${PACK.weightLabel}, ${PACK.countLong}. Pay only when your pack is packed.`,
      )}</p>
      <div id="heroPack">${heroPackCta(p)}</div>
      <ul class="hero-facts">
        <li>${PACK.weightLabel} per pack</li>
        <li>Raw, for you to cook</li>
        <li>Pay when it is packed</li>
        <li>Photos show a serving suggestion, cooked</li>
      </ul>
      <div class="pager">
        <button class="icon" data-act="turn" data-arg="-1" aria-label="Previous flavour">${icon('left')}</button>
        <div class="dots">${list
          .map(
            (x, i) =>
              `<button data-act="slide" data-arg="${i}" aria-label="${esc(x.name)}" aria-current="${i === state.hero}"><i></i></button>`,
          )
          .join('')}</div>
        <button class="icon" data-act="turn" data-arg="1" aria-label="Next flavour">${icon('right')}</button>
      </div>
    </div>
    <div class="wheel" id="wheel" tabindex="0" aria-label="Plate wheel. Swipe or use the arrow keys to change flavour.">
      <div class="orbit" aria-hidden="true"></div>
      ${list.map((x) => `<div class="plate"><span>${productImage(x.img, servingAlt(x.name))}</span></div>`).join('')}
    </div>
    <div class="flavour-pills" role="group" aria-label="Pick a flavour">${list
      .map(
        (x, i) => `<button type="button" data-act="slide" data-arg="${i}" aria-pressed="${i === state.hero}">
        <span class="dot" aria-hidden="true"></span>${esc(x.short)}${x.available ? '' : ' · sold out'}
      </button>`,
      )
      .join('')}</div>
  </div>
</section>`;
}

function flavourShowcase(list) {
  return `<section class="wrap" id="packs" aria-labelledby="packs-h">
  <div class="head"><h2 id="packs-h">Our packs</h2>
  <p class="muted">Every pack is ${PACK.weightLabel}, packed in Nairobi.</p></div>
  ${list
    .map(
      (p) => `<article class="flavour-card ${p.available ? '' : 'soldout'}" id="flavour-${esc(p.id)}">
    <div class="shot">
      <img src="${esc(p.img)}" alt="${esc(servingAlt(p.name))}" loading="lazy" width="640" height="480">
      <p class="serve">${esc(SERVING_NOTE)}</p>
    </div>
    <div>
      <h3><a href="/product/${esc(p.id)}">${esc(p.name)}</a></h3>
      <p>${esc(p.description)}</p>
      ${priceLine(p)}
      <p class="muted"><strong>Pack:</strong> ${PACK.weightLabel}, ${PACK.countLong}</p>
      <div class="row">${addButton(p)}<a class="btn line" href="/product/${esc(p.id)}">View pack</a></div>
    </div>
  </article>`,
    )
    .join('')}
</section>`;
}

export function landingView() {
  const list = state.boot?.products ?? [];
  if (!list.length) {
    return `<div class="wrap page"><p>Our packs are being updated. Check back shortly.</p></div>`;
  }
  state.hero = ((state.hero % list.length) + list.length) % list.length;
  const p = list[state.hero];

  return `
${hero(list, p)}
${packFacts()}
${flavourShowcase(list)}
${howSection()}
${cookingGuide()}
<section class="section wrap" id="faq" aria-labelledby="faq-h">
  <div class="head"><h2 id="faq-h">Before you order</h2></div>
  ${faqList()}
</section>
${closingCta()}`;
}

/* -------------------------------------------------------------------------- */
/* `/order` — fast repeat-buyer menu                                          */
/* -------------------------------------------------------------------------- */
export function orderView() {
  const list = state.boot?.products ?? [];
  if (!list.length) {
    return `<div class="wrap page"><p>Our packs are being updated. Check back shortly.</p></div>`;
  }
  const inBag = bag.count();

  return `<div class="wrap page" id="order">
  <header>
    <h1>Order your packs</h1>
    <p class="muted">Choose your packs and quantities. Each pack is ${PACK.weightLabel}, ${PACK.countLong}. Delivery across Nairobi, or Pickup Mtaani.</p>
  </header>
  <div class="order-grid">${list
    .map((p) => {
      const q = state.orderQty[p.id] ?? 1;
      return `<article class="order-card ${p.available ? '' : 'soldout'}">
    <div class="shot">
      <img src="${esc(p.img)}" alt="${esc(servingAlt(p.name))}" loading="lazy" width="480" height="360">
      <p class="serve">${esc(SERVING_NOTE)}</p>
    </div>
    <h2><a href="/product/${esc(p.id)}">${esc(p.name)}</a></h2>
    ${priceLine(p)}
    <p class="muted">${esc(p.description || '')}</p>
    <p class="muted small">${PACK.weightLabel}, ${PACK.countLong}</p>
    ${
      p.available
        ? `<div class="row">
             ${qtyBox('order-qty', p.id, q)}
             ${addButton(p, 'Add to bag', 'go', 'add')}
           </div>`
        : `<button type="button" class="btn" disabled>Sold out today</button>`
    }
  </article>`;
    })
    .join('')}</div>
  <div class="order-foot">
    <p class="muted">${esc(copyTokens().paymentPromise)}</p>
    ${
      inBag
        ? `<a class="btn go big" href="/checkout">Checkout · ${inBag} item${inBag === 1 ? '' : 's'}</a>`
        : '<span class="muted">Add a pack to continue.</span>'
    }
    <a class="link" href="/">What is in a pack</a>
  </div>
</div>`;
}
