/**
 * The sales landing page (`/`) and the fast repeat-buyer menu (`/order`).
 *
 * Mirrors `functions/lib/render.ts` / `functions/lib/seo.ts` section for
 * section from `src/seo-copy.js` so server-rendered HTML and client hydration
 * stay in parity.
 */
import { COMPARISON, DEFAULT_FAQ } from '../seo-copy.js';
import { paymentFromBoot, pricingTokens, resolveFaq, resolveLanding } from '../pricing.js';
import { state, bag, ksh } from '../store.js';
import { esc, icon, btn, field, qtyBox, productImage } from '../ui.js';
import { embedUrl, shareUrl } from '../track-analytics.js';
import { chooser } from './home.js';

/** Live prices from /api/bootstrap, so the copy never advertises stale fees. */
const copyTokens = () =>
  pricingTokens(
    state.boot?.products ?? [],
    state.boot?.areas ?? [],
    paymentFromBoot(state.boot)
  );
const FAQ = () => resolveFaq(DEFAULT_FAQ, copyTokens());
const paymentPromise = () => copyTokens().paymentPromise;

const addButton = (p, label = 'Add to bag', cls = 'go', act = 'add') =>
  p.available
    ? btn(act, label, cls, p.id)
    : btn(act, p.soldOut ? 'Sold out today' : 'Coming soon', cls, p.id, 'disabled');

const priceLine = (p) =>
  `<p class="price">${ksh(p.price)} <span class="muted">for 800&nbsp;g</span></p>`;

export function heroPackCta(p) {
  if (!p) return '';
  return `<div class="row">
    <a class="btn go" href="/order" data-cta="order">Order Your Pack</a>
    ${addButton(p, `Add ${esc(p.short)} (${ksh(p.price)})`, 'line')}
  </div>`;
}

export function comparison() {
  return `<section class="section wrap" id="difference" aria-labelledby="difference-h">
  <div class="head">
    <h2 id="difference-h">Not supermarket sausages</h2>
    <p class="muted">Same price bracket. Nothing in common.</p>
  </div>
  <div class="compare-wrap">
    <table class="compare">
      <caption class="sr">Perfect Bite 254 compared with ordinary supermarket sausage packs</caption>
      <thead><tr><th scope="col">What matters</th><th scope="col">Perfect Bite 254</th><th scope="col">Ordinary supermarket packs</th></tr></thead>
      <tbody>${COMPARISON.map(
        ([theirs, ours]) =>
          `<tr><th scope="row">${esc(ours.label)}</th><td class="ours">${esc(ours.value)}</td><td class="theirs">${esc(theirs)}</td></tr>`,
      ).join('')}</tbody>
    </table>
  </div>
</section>`;
}

export function reviewWall() {
  const reviews = state.boot?.reviews ?? [];
  if (!reviews.length) return '';
  const { average, count } = state.boot?.reviewsSummary ?? { average: 0, count: 0 };
  return `<section class="section waves" id="reviews" aria-labelledby="reviews-h">
  <div class="wrap">
    <div class="head">
      <h2 id="reviews-h">What people said after the first pack</h2>
      <p class="muted">${average} out of 5 from ${count} verified review${count === 1 ? '' : 's'}. Only customers who received an order can leave one.</p>
    </div>
    <ul class="review-wall">${reviews
      .map(
        (r) => `<li class="review">
      <p class="stars" aria-label="${r.rating} out of 5 stars">${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}</p>
      <blockquote><p>${esc(r.body)}</p></blockquote>
      <p class="by">${esc(r.name)} <span class="muted">· verified purchase</span></p>
    </li>`,
      )
      .join('')}</ul>
  </div>
</section>`;
}

const COOKING = [
  ['grill', 'Grill', '6–8 min over medium coals, turning once. Best for choma.'],
  ['pan', 'Pan-fry', '8 min in a dry pan on medium heat, turning every 2 minutes.'],
  ['bake', 'Bake', '18 min at 200°C on a lined tray, turning once halfway.'],
];

function cookClip(url, name) {
  if (!url) return '<span class="muted">Video coming soon</span>';
  const src = embedUrl(url);
  if (!src) {
    return `<a class="link" href="${esc(url)}" target="_blank" rel="noopener">${icon('play')} Watch the ${esc(name.toLowerCase())} clip</a>`;
  }
  return `<details class="clip">
      <summary>${icon('play')} Watch the ${esc(name.toLowerCase())} clip</summary>
      <div class="clip-frame">
        <iframe src="${esc(src)}" title="${esc(name)} clip" loading="lazy" allowfullscreen
          allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
          referrerpolicy="strict-origin-when-cross-origin"></iframe>
      </div>
    </details>`;
}

export function cookingGuide() {
  const videos = state.boot?.settings?.videos ?? {};
  return `<section class="section wrap" id="cooking" aria-labelledby="cooking-h">
  <div class="head">
    <h2 id="cooking-h">How to cook them: grill, pan-fry or bake</h2>
    <p class="muted">Fully seasoned and ready to cook. No boiling, no piercing, no guessing.</p>
  </div>
  <ol class="cook-steps">
  ${COOKING.map(
    ([key, name, text]) => `<li>
      <h3>${esc(name)}</h3>
      <p>${esc(text)}</p>
      ${cookClip(videos[key], name)}
    </li>`,
  ).join('')}
  </ol>
  <p class="muted">Keep refrigerated and cook within 3 days, or freeze on the day it arrives and cook within 2 months.</p>
</section>`;
}

export const faqList = () =>
  `<div class="faq">${FAQ().map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('')}</div>`;

export function closingCta() {
  const riderAreas = (state.boot?.areas ?? []).filter((a) => a.kind === 'rider');
  const minFee = riderAreas.length ? Math.min(...riderAreas.map((a) => a.fee)) : 0;
  return `<section class="section wrap center" id="order-cta">
  <h2>Order your fresh pack</h2>
  <p class="muted">We cook it today. ${esc(paymentPromise())}</p>
  <p><a class="btn go big" href="/order" data-cta="order">Order Fresh Pack</a></p>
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
      <h2 id="how-h">Nothing to pay until it’s ready</h2>
      <p class="muted">Small-batch sausages, made in Nairobi. Most orders are packed within the hour.</p>
    </div>
    <div class="track-line" id="line" aria-hidden="true"><i></i></div>
    <ol>
      <li><h3>Our own spice mix</h3><p class="muted">Made by hand in Nairobi, no fillers.</p></li>
      <li><h3>Made fresh daily</h3><p class="muted">Order online. We cook and pack it fresh.</p></li>
      <li><h3>Pay when ready</h3><p class="muted">No payment until your pack is packed.</p></li>
      <li><h3>Delivered to your door</h3><p class="muted">Across Nairobi, straight from our kitchen. Follow it live.</p></li>
    </ol>
  </div>
</section>`;
}

function hero(list, p, headline) {
  return `<section class="hero hero-top on-dark" style="--tone:${esc(p.tone)}" aria-roledescription="carousel" aria-label="Flavours">
  <div class="ghost" aria-hidden="true">${esc(p.short)}</div>
  <div class="wrap">
    <div class="hero-copy">
      <p class="promise">Order now, we cook it fresh, and ${esc(paymentPromise())}</p>
      <h1><span class="swap">${esc(headline.title)}</span>${headline.sub ? ` <em>${esc(headline.sub)}</em>` : ''}</h1>
      <p class="hero-sub">${esc(headline.sub2 ?? 'Small-batch pork sausages made by hand in Nairobi. Classic, Chilli Honey and Cheese. Pay only when your pack is packed.')}</p>
      <div id="heroPack">${heroPackCta(p)}</div>
      <ul class="hero-facts">
        <li>800&nbsp;g heavy packs</li>
        <li>Pay only when packed</li>
        <li>Same-day delivery in Nairobi</li>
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
        <button type="button" class="link" data-act="choose">Help me choose</button>
      </div>
    </div>
    <div class="wheel" id="wheel" tabindex="0" aria-label="Plate wheel. Swipe or use the arrow keys to change flavour.">
      <div class="orbit" aria-hidden="true"></div>
      ${list.map((x) => `<div class="plate"><span>${productImage(x.img, x.name)}</span></div>`).join('')}
    </div>
    <div class="flavour-pills" role="group" aria-label="Pick a flavour">${list
      .map(
        (x, i) => `<button type="button" data-act="slide" data-arg="${i}" aria-pressed="${i === state.hero}">
        <span class="dot" aria-hidden="true"></span>${esc(x.short)}${x.available ? '' : ' · soon'}
      </button>`,
      )
      .join('')}</div>
  </div>
</section>`;
}

const SHARE_PITCH =
  'Handmade 800g pork sausages, real meat and no filler, delivered across Nairobi the same day. You pay by M-Pesa only once your pack is packed — have a look:';

const BEST_FOR = {
  chilli: 'Weekend choma, and anyone who likes heat',
  cheese: 'Hosting, and getting children to eat well',
  classic: 'Breakfast fry-up, and the family staple',
};

function flavourShowcase(list) {
  return `<section class="wrap" id="packs" aria-labelledby="packs-h">
  <div class="head"><h2 id="packs-h">Three flavours, one obsession</h2>
  <p class="muted">Every pack is 800&nbsp;g of coarse-cut pork, made by hand in Nairobi.</p></div>
  ${list
    .map(
      (p) => `<article class="flavour-card ${p.available ? '' : 'soldout'}" id="flavour-${esc(p.id)}">
    <img src="${esc(p.img)}" alt="${esc(p.name)}" loading="lazy" width="640" height="480">
    <div>
      <h3><a href="/product/${esc(p.id)}">${esc(p.name)}</a></h3>
      <p>${esc(p.description)}</p>
      ${priceLine(p)}
      <p class="muted"><strong>Best for:</strong> ${esc(BEST_FOR[p.id] ?? 'Any time')}</p>
      <div class="row">${addButton(p)}<a class="btn line" href="/product/${esc(p.id)}">View pack</a></div>
    </div>
  </article>`,
    )
    .join('')}
  <p class="center"><a class="link" href="#choose">Not sure? Let us choose for you in two taps</a></p>
</section>`;
}

function deepSections(source) {
  if (!source) return '';
  const landing = resolveLanding(source, copyTokens());
  return `<section class="section wrap" aria-labelledby="deep-h">
  <p class="lede">${esc(landing.intro)}</p>
  ${landing.sections
    .map(
      (sec, i) => `<article class="deep">
    <h2 id="${i === 0 ? 'deep-h' : `deep-h-${i}`}">${esc(sec.h2)}</h2>
    <p>${esc(sec.body)}</p>
  </article>`,
    )
    .join('')}
</section>`;
}

const campaignRibbon = () => {
  const boot = state.boot;
  if (!boot) return '';
  const headline = boot.campaignHeadline || '';
  const ribbon = boot.campaignRibbon || boot.campaignMeta?.ribbon || '';
  if (boot.campaign === 'standard' && !ribbon) return '';
  if (!headline && !ribbon) return '';
  return `<div class="ribbon campaign" role="note">
    ${headline ? `<strong>${esc(headline)}</strong>` : ''}
    ${ribbon ? `<span>${esc(ribbon)}</span>` : ''}
  </div>`;
};

const HOME_HEADLINE = {
  title: 'Handcrafted 800g Gourmet Sausages in Nairobi',
  sub: '— Real Meat, Zero Filler',
  sub2: 'Small-batch pork sausages made by hand in Nairobi. Classic, Chilli Honey and Cheese. Pay only when your pack is packed.',
};

export function landingView(landing) {
  const list = state.boot?.products ?? [];
  if (!list.length) {
    return `<div class="wrap page"><p>Our menu is being updated. Check back shortly.</p></div>`;
  }
  state.hero = ((state.hero % list.length) + list.length) % list.length;
  const p = list[state.hero];
  const headline = landing?.h1
    ? { title: landing.h1, sub: '', sub2: landing.description }
    : HOME_HEADLINE;
  const pitch = state.boot?.marketing?.shareText || SHARE_PITCH;

  return `
${hero(list, p, headline)}
${campaignRibbon()}
${comparison()}
${flavourShowcase(list)}
<section class="section wrap" id="choose" aria-labelledby="choose-h">${chooser()}</section>
${deepSections(landing)}
${howSection()}
${reviewWall()}
${cookingGuide()}
<section class="wrap" id="meats" aria-labelledby="meat-h" style="padding-bottom:var(--space)">${upcomingMeats()}</section>
<section class="section wrap" id="faq" aria-labelledby="faq-h">
  <div class="head"><h2 id="faq-h">Before you order</h2></div>
  ${faqList()}
</section>
${closingCta()}
<section class="wrap" aria-labelledby="share-h" style="padding-bottom:var(--space)">
  <h2 id="share-h">Know someone who hosts?</h2>
  <p class="muted">Send them a pack. If they order, we will know it came from you.</p>
  <p><a class="btn line" target="_blank" rel="noopener" href="${shareUrl('/', pitch)}">${icon('wa')} Share on WhatsApp</a></p>
</section>`;
}

function upcomingMeats() {
  const meats = state.meats ?? state.boot?.meats ?? {};
  const order = state.boot?.meatOrder ?? Object.keys(meats);
  return `<ul class="meat-list">${order
    .map(
      (m) =>
        `<li class="${meats[m] ? '' : 'soon'}"><b>${esc(m)}</b><span class="chip ${meats[m] ? 'ok' : ''}">${
          meats[m] ? 'Available now' : 'Coming soon'
        }</span></li>`,
    )
    .join('')}</ul>
  <form class="stack sticky" data-form="lead" novalidate>
    <h2 id="meat-h">More meats are on the way</h2>
    <p class="muted">Leave your phone number and we’ll message you when the next meat goes live.</p>
    ${field('lead', 'Phone number for launch alerts', { type: 'tel', hint: '07XX XXX XXX', attrs: 'autocomplete="tel"' })}
    ${field('lead-meat', 'Which meat?', {
      options: order
        .filter((m) => !meats[m])
        .map((m) => [m, m])
        .concat([['Any', 'Any of them']]),
    })}
    <button class="btn go">Notify me</button>
  </form>`;
}

/* -------------------------------------------------------------------------- */
/* `/order` — fast repeat-buyer menu                                          */
/* -------------------------------------------------------------------------- */
export function orderView() {
  const list = state.boot?.products ?? [];
  if (!list.length) {
    return `<div class="wrap page"><p>Our menu is being updated. Check back shortly.</p></div>`;
  }
  const inBag = bag.count();

  return `<div class="wrap page" id="order">
  <header>
    <h1>Order your packs</h1>
    <p class="muted">Pick your flavours and quantities. Same-day delivery across Nairobi, or Pickup Mtaani.</p>
  </header>
  ${campaignRibbon()}
  <div class="order-grid">${list
    .map((p) => {
      const q = state.orderQty[p.id] ?? 1;
      return `<article class="order-card ${p.available ? '' : 'soldout'}">
    <img src="${esc(p.img)}" alt="${esc(p.name)}" loading="lazy" width="480" height="360">
    <h2><a href="/product/${esc(p.id)}">${esc(p.name)}</a></h2>
    ${priceLine(p)}
    <p class="muted">${esc(p.desc || p.description || '')}</p>
    ${
      p.available
        ? `<div class="row">
             ${qtyBox('order-qty', p.id, q)}
             ${addButton(p, 'Add to bag', 'go', 'add')}
           </div>`
        : `<button type="button" class="btn" disabled>${p.soldOut ? 'Sold out today' : 'Coming soon'}</button>`
    }
  </article>`;
    })
    .join('')}</div>
  <div class="order-foot">
    <p class="muted">Nothing is charged now. ${esc(paymentPromise())}</p>
    ${
      inBag
        ? `<a class="btn go big" href="/checkout">Checkout · ${inBag} item${inBag === 1 ? '' : 's'}</a>`
        : '<span class="muted">Add a pack to continue.</span>'
    }
    <a class="link" href="/">Why our packs are different</a>
  </div>
</div>`;
}
