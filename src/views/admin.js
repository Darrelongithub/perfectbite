/**
 * Owner panels. Each one is a pure function of the payload the API returned, so
 * nothing on screen can disagree with the database.
 */
import { state, ksh, clock, plural, since } from '../store.js';
import { esc, icon, btn, field, chip, productImage } from '../ui.js';

const toggle = (act, arg, on, yes, no, label) =>
  `<button type="button" class="switch" data-act="${act}" data-arg="${esc(arg)}" aria-pressed="${on}" aria-label="${esc(
    label
  )}: ${on ? yes : no}">${on ? yes : no}</button>`;

/* -------------------------------------------------------------------------- */
/* Today                                                                      */
/* -------------------------------------------------------------------------- */
export function ownerToday(data) {
  const s = data.stats;
  const max = Math.max(1, ...(data.estates ?? []).map(e => e.count));
  const flavourMax = Math.max(1, ...(data.flavours ?? []).map(f => f.packs));

  return `
  <div class="stats num">
    ${[
      [s.ordersToday, 'Orders today'],
      [ksh(s.revenueToday), 'Verified paid revenue today'],
      [ksh(s.revenueWeek), 'Paid revenue, last 7 days'],
      [`${s.avgToReadyMin} min`, 'Average order to ready'],
      [s.openOrders, 'Open orders'],
      [s.leads, 'Launch alert sign-ups']
    ]
      .map(([a, b]) => `<div><b>${a}</b><span>${b}</span></div>`)
      .join('')}
  </div>

  <div class="grid2">
    <section class="panel">
      <h2>Top estates</h2>
      ${(data.estates ?? [])
        .map(
          e => `<div class="bar"><span>${esc(e.name)}</span><span><i style="display:block;width:${(e.count / max) * 100}%"></i></span><b class="num">${e.count}</b></div>`
        )
        .join('') || '<p class="muted">No orders yet.</p>'}
    </section>

    <section class="panel">
      <h2>Popular flavours</h2>
      ${(data.flavours ?? [])
        .map(
          f => `<div class="bar"><span>${esc(f.name.replace(' Pork Sausage', ''))}</span><span><i style="display:block;width:${(f.packs / flavourMax) * 100}%"></i></span><b class="num">${f.packs}</b></div>`
        )
        .join('') || '<p class="muted">No packs sold yet.</p>'}
    </section>

    <section class="panel">
      <h2>Who did what</h2>
      <div style="max-height:340px;overflow:auto">
        ${(data.log ?? [])
          .map(
            l =>
              `<div class="line-row"><span><b>${esc(l.actor)}</b> ${esc(l.action)}${
                l.subject ? ` · ${esc(l.subject)}` : ''
              }<br><span class="muted small">${esc(l.detail)}</span></span><time class="muted num">${clock(l.at)}</time></div>`
          )
          .join('') || '<p class="muted">Nothing logged yet.</p>'}
      </div>
    </section>

    <section class="panel">
      <h2>Open orders</h2>
      ${(data.openOrders ?? [])
        .map(
          o =>
            `<div class="line-row"><span><b>${esc(o.id)}</b><br><span class="muted small">${
              ['Received', 'Cooking', 'Ready, unpaid', 'Paid', 'Out', 'Delivered'][o.status]
            }</span></span><span class="num nowrap">${ksh(o.total)}</span></div>`
        )
        .join('') || '<p class="muted">No open orders. Quiet kitchen.</p>'}
      <div style="margin-top:14px"><a class="btn line sm" href="/admin/orders">All orders</a></div>
    </section>

    <section class="panel">
      <h2>Launch alert list</h2>
      ${(data.leads ?? [])
        .map(
          l =>
            `<div class="line-row"><span class="num">${esc(l.phone)}</span><span class="muted small">${esc(l.meat || '—')}</span><time class="muted small">${clock(l.created_at)}</time></div>`
        )
        .join('') || '<p class="muted" style="margin-bottom:12px">No numbers yet. Sign-ups from the shop appear here.</p>'}
      <div style="margin-top:14px">${btn('owner-csv', 'Download phone list (CSV)', 'line sm')}</div>
    </section>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Orders                                                                     */
/* -------------------------------------------------------------------------- */
export function ownerOrders(data) {
  const rows = data.orders ?? [];
  const labels = data.statusLabels ?? [];
  return `<section class="panel">
    <h2>Orders</h2>
    <p class="muted small" style="margin-bottom:14px">
      Every status change here is written to the audit log. A pack cannot leave the kitchen until its payment is confirmed and locked to a receipt.
    </p>
    <div style="overflow-x:auto">
      <table class="tbl">
        <thead><tr><th>Order</th><th>Customer</th><th>Area</th><th>Status</th><th class="num">Total</th><th>Receipt</th><th></th></tr></thead>
        <tbody>
          ${rows
            .map(
              o => `<tr>
                <td><b>${esc(o.id)}</b><br><span class="muted small">${clock(o.created_at)}</span></td>
                <td>${esc(o.customer_name)}<br><span class="muted small">${esc(o.customer_phone)}</span></td>
                <td>${esc(o.area)}<br><span class="muted small">${esc(o.landmark)}</span></td>
                <td>${chip(labels[o.status] ?? String(o.status), o.status >= 3)}</td>
                <td class="num nowrap">${ksh(o.total)}</td>
                <td>${o.receipt ? esc(o.receipt) : '<span class="muted">—</span>'}</td>
                <td>${
                  o.status === 2
                    ? btn('owner-receipt', 'Record M-Pesa', 'line sm', o.id)
                    : o.status === 3
                      ? btn('owner-dispatch', 'Hand to rider', 'go sm', o.id)
                      : o.status === 4
                        ? btn('owner-advance', 'Mark delivered', 'line sm', `${o.id}|5`)
                        : ''
                }</td>
              </tr>`
            )
            .join('') || '<tr><td colspan="7" class="muted">No orders yet.</td></tr>'}
        </tbody>
      </table>
    </div>
  </section>`;
}

/* -------------------------------------------------------------------------- */
/* Menu and stock                                                             */
/* -------------------------------------------------------------------------- */
export function ownerMenu(data) {
  const products = data.products ?? [];
  const meats = data.meats ?? {};
  const meatOrder = data.meatOrder ?? Object.keys(meats);

  return `<div class="grid2">
    <section class="panel">
      <h2>Products</h2>
      ${products
        .map(
          p => `<form class="edit" data-form="product" data-id="${esc(p.id)}" novalidate>
            ${productImage(p.img, '', 'width="84" height="84"')}
            <div class="stack" style="align-items:stretch">
              ${field(`pn-${p.id}`, 'Name', { value: p.name })}
              ${field(`pp-${p.id}`, 'Price in KSh', { type: 'number', value: p.price, attrs: 'min="1" step="1"' })}
              ${field(`pd-${p.id}`, 'Description', { value: p.description, area: true })}
              ${field(`ph-${p.id}`, 'Replace photo', { type: 'file', attrs: `accept="image/*" data-photo="${esc(p.id)}"` })}
              <div class="row">
                <button class="btn go sm">Save changes</button>
                ${toggle('owner-stock', p.id, p.stock === 1, 'In stock', 'Sold out today', p.name)}
                ${btn('owner-delete-product', 'Delete', 'line sm', p.id)}
              </div>
            </div>
          </form>`
        )
        .join('')}
    </section>

    <div class="stack" style="align-items:stretch">
      <section class="panel">
        <h2>Meat categories</h2>
        <p class="muted small" style="margin-bottom:10px">A flavour only sells when its meat is live.</p>
        ${meatOrder
          .map(
            m => `<div class="line-row"><span>${esc(m)}</span>${toggle('owner-meat', m, meats[m], 'Live', 'Coming soon', m)}</div>`
          )
          .join('')}
      </section>

      <form class="panel stack" data-form="newproduct" novalidate style="align-items:stretch">
        <h2>Add a product</h2>
        ${field('np-name', 'Name')}
        ${field('np-meat', 'Meat', { options: meatOrder })}
        ${field('np-price', 'Price in KSh', { type: 'number', attrs: 'min="1"' })}
        ${field('np-desc', 'Description', { area: true })}
        <button class="btn go sm">Add product</button>
        <p class="muted small">Add its photo after saving. It shows as coming soon until its meat is live.</p>
      </form>

      <form class="panel stack" data-form="videos" novalidate style="align-items:stretch">
        <h2>Cooking videos</h2>
        ${[
          ['grill', 'Grill'],
          ['pan', 'Pan-fry'],
          ['bake', 'Bake']
        ]
          .map(([k, t]) =>
            field(`v-${k}`, `${t} clip link`, {
              type: 'url',
              value: state.boot?.settings?.videos?.[k] ?? '',
              hint: 'https://www.tiktok.com/...'
            })
          )
          .join('')}
        <button class="btn go sm">Save video links</button>
      </form>
    </div>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Delivery and coupons                                                       */
/* -------------------------------------------------------------------------- */
export function ownerDelivery(areasData, couponData) {
  const areas = areasData?.areas ?? [];
  const coupons = couponData?.coupons ?? [];
  return `<div class="grid2">
    <section class="panel">
      <h2>Delivery fees</h2>
      <p class="muted small" style="margin-bottom:12px">${areas.length} zones. Fees are in KSh and are re-checked on the server at checkout.</p>
      <div style="max-height:560px;overflow:auto">
      ${areas
        .map(
          a => `<form class="line-row" data-form="area" data-id="${a.id}" novalidate>
            <div style="flex:1;min-width:150px">
              ${field(`af-${a.id}`, `${esc(a.name)}${a.kind === 'pickup' ? ' (pickup)' : ''}, KSh`, {
                type: 'number',
                value: a.fee,
                attrs: 'min="0"'
              })}
            </div>
            <button class="btn line sm">Save</button>
            ${btn('owner-delete-area', 'Remove', 'line sm', a.id, areas.length < 2 ? 'disabled' : '')}
          </form>`
        )
        .join('')}
      </div>
      <form class="stack" data-form="newarea" novalidate style="margin-top:20px;align-items:stretch">
        ${field('na-name', 'New estate or Pickup Mtaani point')}
        ${field('na-fee', 'Fee in KSh', { type: 'number', attrs: 'min="0"' })}
        ${field('na-kind', 'Type', { options: [['rider', 'Rider delivery'], ['pickup', 'Pickup point']] })}
        <button class="btn go sm">Add area</button>
      </form>
    </section>

    <section class="panel">
      <h2>Coupons</h2>
      <p class="muted small" style="margin-bottom:12px">Codes are never listed publicly. The shop only ever asks about one code at a time.</p>
      ${coupons
        .map(
          c => `<div class="line-row">
            <span><b>${esc(c.code)}</b>, ${c.pct}% off${c.maxUses ? `<br><span class="muted small">${c.uses}/${c.maxUses} used</span>` : `<br><span class="muted small">${c.uses} used</span>`}</span>
            <span class="row">
              ${toggle('owner-coupon', c.id, c.active === 1, 'Active', 'Paused', c.code)}
              ${btn('owner-delete-coupon', 'Delete', 'line sm', c.id)}
            </span>
          </div>`
        )
        .join('') || '<p class="muted">No coupons yet.</p>'}
      <form class="stack" data-form="newcoupon" novalidate style="margin-top:20px;align-items:stretch">
        ${field('nc-code', 'Code', { attrs: 'maxlength="16"' })}
        ${field('nc-pct', 'Percent off', { type: 'number', attrs: 'min="1" max="90"' })}
        ${field('nc-max', 'Maximum uses (optional)', { type: 'number', attrs: 'min="1"' })}
        <button class="btn go sm">Create coupon</button>
      </form>
    </section>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Staff                                                                      */
/* -------------------------------------------------------------------------- */
export function ownerTeam(staffData, settingsData) {
  const staff = staffData?.staff ?? [];
  const offline = settingsData?.offline === true;
  return `<div class="grid2">
    <section class="panel">
      <h2>Worker logins</h2>
      ${staff
        .filter(s => !s.revoked)
        .map(
          s => `<div class="line-row">
            <span><b>${esc(s.name)}</b><br><span class="muted small">${esc(s.role)}${
              s.lastLogin ? ` · last in ${since(s.lastLogin)}` : ''
            }</span></span>
            <span class="row">
              ${toggle('owner-staff-pause', s.id, s.active === 1, 'Active', 'Paused', s.name)}
              ${btn('owner-staff-pin', 'New PIN', 'line sm', s.id)}
              ${btn('owner-staff-revoke', 'Revoke', 'line sm', s.id)}
            </span>
          </div>`
        )
        .join('') || '<p class="muted">No workers yet. Add one.</p>'}

      <div class="line-row" style="margin-top:18px">
        <span><b>Offline M-Pesa receipts</b><br><span class="muted small">Lets staff type an M-Pesa code when the network is down.</span></span>
        ${toggle('owner-offline', '', offline, 'Allowed', 'Off', 'Offline receipts')}
      </div>
      ${offline ? '<p class="err small">Offline receipts are ON. Every code is still checked for uniqueness, but this is a manual fallback: turn it off when the connection is stable.</p>' : ''}
    </section>

    <form class="panel stack" data-form="newstaff" novalidate style="align-items:stretch">
      <h2>Add a worker</h2>
      ${field('ns-name', 'Name')}
      ${field('ns-role', 'Role', { options: ['Kitchen', 'Packing', 'Dispatch'] })}
      ${field('ns-pin', '4-digit PIN', { attrs: 'inputmode="numeric" maxlength="4" autocomplete="off"' })}
      <button class="btn go sm">Create login</button>
      <p class="muted small">The PIN is stored only as a salted SHA-256 hash. Nobody, including you, can read it back.</p>
    </form>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Campaign (Upgrade B)                                                       */
/* -------------------------------------------------------------------------- */
const SWATCHES = {
  standard: ['#5C1F1A', '#FAF3EA', '#F75716'],
  christmas: ['#123A2B', '#D4AF37', '#7B1E24'],
  easter: ['#8C3F1F', '#F3C07A', '#C9822B']
};

export function ownerCampaign(settings) {
  const current = settings.campaign ?? 'standard';
  const campaigns = settings.campaigns ?? {};
  const order = ['standard', 'christmas', 'easter'];

  return `<div class="grid2">
    <section class="panel">
      <h2>Seasonal campaign</h2>
      <p class="muted small" style="margin-bottom:16px">
        One click repaints the whole storefront for every visitor: header, hero, buttons, the ribbon under the header. No snow, no animation cost.
      </p>
      <div class="campaigns">
        ${order
          .map(key => {
            const meta = campaigns[key] ?? { label: key };
            const swatch = SWATCHES[key] ?? [];
            return `<button type="button" class="campaign-card" data-act="owner-campaign" data-arg="${key}" aria-pressed="${
              key === current
            }">
              <span class="swatch" aria-hidden="true">${swatch.map(c => `<i style="background:${c}"></i>`).join('')}</span>
              <b>${esc(meta.label ?? key)}</b>
              <small>${esc(meta.headline || 'Default Ember palette. No seasonal banner.')}</small>
              ${key === current ? '<span class="chip ok">Live now</span>' : '<span class="chip">Switch</span>'}
            </button>`;
          })
          .join('')}
      </div>
      <p class="muted small" style="margin-top:16px">Live now: <b>${esc(campaigns[current]?.label ?? current)}</b></p>
    </section>

    <form class="panel stack" data-form="campaign" novalidate style="align-items:stretch">
      <h2>Seasonal headline</h2>
      <p class="muted small">Leave it empty to use the built-in headline for the active campaign.</p>
      ${field('campaign-headline', 'Promo headline or ribbon text', {
        value: settings.campaignHeadline ?? '',
        hint: 'CHRISTMAS NYAMA DROP · PRE-ORDER FAMILY PACKS',
        attrs: 'maxlength="160"'
      })}
      <button class="btn go sm">Save headline</button>
      <hr style="border:0;border-top:1px solid var(--line);width:100%">
      <h2 style="font-size:22px">Seasonal bundle callout</h2>
      <p class="muted small">The banner under the header shows the campaign’s delivery cutoff line, so customers know the deadline without a second email.</p>
    </form>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Settings                                                                   */
/* -------------------------------------------------------------------------- */
export function ownerSettings(settings, data) {
  const live = settings.paystackLive === true;
  return `<div class="grid2">
    <form class="panel stack" data-form="contact" novalidate style="align-items:stretch">
      <h2>Customer contact</h2>
      ${field('k-whatsapp', 'WhatsApp number', {
        type: 'tel',
        value: settings.whatsapp ?? state.boot?.settings?.whatsapp ?? '',
        hint: '07XX XXX XXX',
        attrs: 'inputmode="tel"'
      })}
      ${field('k-phone', 'Phone number', {
        type: 'tel',
        value: settings.phone ?? state.boot?.settings?.phone ?? '',
        hint: '07XX XXX XXX',
        attrs: 'inputmode="tel"'
      })}
      <button class="btn go sm">Save contact details</button>
      <p class="muted small">These appear on the Contact page, in the footer and on the tracker’s support button.</p>
    </form>

    <section class="panel stack">
      <h2>Payments</h2>
      <p>${live ? '<span class="chip ok">Paystack M-Pesa live</span>' : '<span class="chip">Paystack not configured</span>'}</p>
      <p>Customer money settles straight into your own Paystack account, and you pay the gateway fees. Perfect Bite never holds a shilling.</p>
      <p class="muted small">
        Keys live only in Cloudflare as encrypted secrets. They are never sent to a browser, never stored in D1 and never shown on this page.
      </p>
      <ul class="small" style="padding-left:18px;display:flex;flex-direction:column;gap:6px">
        <li>Order is created unpaid, status 0. Nothing is held on a card.</li>
        <li>The kitchen cooks, then asks for payment at status 2.</li>
        <li>Only a verified Paystack webhook (or your own receipt entry) can move it to paid.</li>
        <li>A pack cannot be dispatched without a receipt locked to that order.</li>
      </ul>
      <p class="muted small">Demo mode: ${state.boot?.demoMode ? '<b>on</b> — the demo bar and simulated approvals are visible.' : '<b>off</b> — production copy only.'}</p>
      ${data?.stats ? `<p class="muted small">Open orders right now: <b>${data.stats.openOrders}</b></p>` : ''}
    </section>

    ${
      state.boot?.demoMode
        ? `<section class="panel stack" style="grid-column:1/-1;align-items:flex-start">
            <h2>Demo controls</h2>
            <p class="muted small">Visible because DEMO_MODE is on. Setting it to false removes every demo control from the site.</p>
            ${btn('owner-reset-demo', 'Reset demo data', 'line')}
          </section>`
        : ''
    }
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Reviews: moderation                                                        */
/* -------------------------------------------------------------------------- */
/**
 * Pending first, because that is the only thing needing a decision. Approving
 * publishes to the home page, the landing pages and the JSON-LD rating; hiding
 * takes it down again without destroying the record.
 */
export function ownerReviews(data) {
  const reviews = data?.reviews ?? [];
  const pending = reviews.filter(r => !r.approved);
  const live = reviews.filter(r => r.approved);

  const row = r => `<article class="panel review-row ${r.approved ? 'is-live' : 'is-pending'}">
    <div class="review-head">
      <p class="stars" aria-label="${r.rating} of 5">${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}</p>
      <span class="chip ${r.approved ? 'ok' : ''}">${r.approved ? 'Live on the site' : 'Waiting for you'}</span>
    </div>
    <blockquote><p>${esc(r.body)}</p></blockquote>
    <p class="muted small">${esc(r.name || r.customer_name || 'A customer')} · order ${esc(r.order_id)}${
      r.area ? ` · ${esc(r.area)}` : ''
    } · ${clock(r.created_at)}</p>
    <div class="row">
      ${
        r.approved
          ? btn('review-hide', 'Hide from the site', 'line sm', String(r.id))
          : btn('review-approve', 'Approve and publish', 'go sm', String(r.id))
      }
      ${btn('review-delete', 'Delete', 'line sm', String(r.id))}
    </div>
  </article>`;

  return `<div class="stack" style="gap:20px">
    <section class="panel stack">
      <div class="row" style="justify-content:space-between;align-items:baseline">
        <h2 style="margin:0">Reviews</h2>
        <span class="chip ${pending.length ? '' : 'ok'}">${pending.length} waiting · ${live.length} live</span>
      </div>
      <p class="muted small">
        Only a customer holding a delivered order can leave a review, and only one per order.
        Nothing appears on the site until you approve it here. Approved reviews also feed the
        star rating Google shows in search results.
      </p>
    </section>

    ${pending.length ? `<section class="stack"><h3>Waiting for approval</h3>${pending.map(row).join('')}</section>` : ''}
    ${live.length ? `<section class="stack"><h3>Live on the site</h3>${live.map(row).join('')}</section>` : ''}
    ${!reviews.length ? '<p class="muted">No reviews yet. Customers are invited to review once their order is delivered.</p>' : ''}
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Marketing and traction                                                     */
/* -------------------------------------------------------------------------- */
export function ownerMarketing(data, settings) {
  const m = settings ?? {};
  const traction = data?.traction ?? null;
  const channels = traction?.channels ?? [];
  const top = channels.length ? channels[0] : null;

  const bar = c => `<li class="channel-row">
    <span class="channel-name">${esc(channelLabel(c.source))}</span>
    <span class="channel-bar"><i style="width:${Math.max(2, c.share)}%"></i></span>
    <b>${c.orders}</b>
    <span class="muted small">${c.share}% · ${ksh(c.revenue)}</span>
  </li>`;

  return `<div class="grid2">
    <form class="panel stack" data-form="marketing" novalidate style="align-items:stretch">
      <h2>Tracking and pixels</h2>
      <p class="muted small">
        Paste an ID and the matching pixel starts firing standard events — View Content, Add to
        Cart, Start Checkout and Purchase with the KES total. Leave a field empty and no
        third-party script is loaded at all.
      </p>
      ${field('m-ga4_id', 'Google Analytics 4', { value: m.ga4Id ?? '', hint: 'G-XXXXXXXXXX' })}
      ${field('m-meta_pixel_id', 'Meta (Facebook & Instagram) pixel', { value: m.metaPixelId ?? '', hint: '15–16 digits from Events Manager' })}
      ${field('m-tiktok_pixel_id', 'TikTok pixel', { value: m.tiktokPixelId ?? '', hint: 'From TikTok Events Manager' })}
      ${field('m-google_maps_review_url', 'Google review link', {
        value: m.googleReviewUrl ?? '',
        hint: 'Shown to customers after a delivered order',
        attrs: 'inputmode="url" placeholder="https://g.page/r/…"'
      })}
      <button class="btn go sm">Save marketing settings</button>
      <p class="muted small">
        Audiences build themselves: anyone who viewed a pack is a View Content audience, anyone
        who checked out is a Start Checkout audience. That is what makes the TikTok and Instagram
        retargeting work without any code.
      </p>
    </form>

    <section class="panel stack">
      <h2>Where orders come from</h2>
      ${
        !traction
          ? '<p class="muted">Loading…</p>'
          : `<p class="muted small">Last ${traction.days} days · ${traction.totalOrders} order${
              traction.totalOrders === 1 ? '' : 's'
            }</p>
      ${
        channels.length
          ? `<ul class="channels">${channels.map(bar).join('')}</ul>`
          : '<p class="muted">No orders in this period yet.</p>'
      }
      ${
        top
          ? `<p class="muted small"><b>${esc(channelLabel(top.source))}</b> is your strongest channel right now at ${top.share}% of orders. ${
              top.source === 'direct'
                ? 'Direct means the visitor was not tagged — often a bookmark, a typed address, or WhatsApp word of mouth without a link. Adding ?utm_source= to the links you share turns those into a channel you can read.'
                : `Keep doing what you are doing there, and put the same effort into the others.`
            }</p>`
          : ''
      }
      ${
        traction?.campaigns?.length
          ? `<h3 style="font-size:20px">Campaigns</h3><ul class="small" style="padding-left:18px;display:flex;flex-direction:column;gap:4px">${traction.campaigns
              .map(c => `<li>${esc(c.campaign)} — ${c.orders} order${c.orders === 1 ? '' : 's'}, ${ksh(c.revenue)}</li>`)
              .join('')}</ul>`
          : ''
      }`
      }
      <p class="muted small">
        Every order records the <code>utm_source</code> the visitor arrived with, plus the referral
        site when there is one. The WhatsApp share button on the tracker uses
        <code>utm_source=whatsapp_share</code>, so referrals show up here as their own channel
        instead of hiding inside direct.
      </p>
      ${btn('traction-refresh', 'Refresh', 'line sm')}
    </section>

    <section class="panel stack" style="grid-column:1/-1;align-items:flex-start">
      <h2>Free listings and search</h2>
      <p class="muted small">
        Your packs are listed for Google Shopping and Google Images through a feed generated from
        your live menu and prices — no ad spend, no Merchant Center software.
      </p>
      <div class="row">
        <a class="btn line sm" href="/merchant-feed.xml" target="_blank" rel="noopener">Merchant feed</a>
        <a class="btn line sm" href="/sitemap.xml" target="_blank" rel="noopener">Sitemap</a>
        <a class="btn line sm" href="/robots.txt" target="_blank" rel="noopener">robots.txt</a>
      </div>
      <p class="muted small">
        In Google Merchant Center, add <code>https://perfectbite.co.ke/merchant-feed.xml</code> as a
        scheduled feed. It updates itself from your menu, so a price change reaches Shopping
        within the hour.
      </p>
    </section>
  </div>`;
}

/** Channel names as the owner would say them. */
export function channelLabel(source) {
  const map = {
    direct: 'Direct / unknown',
    tiktok: 'TikTok',
    ig_bio: 'Instagram bio',
    instagram: 'Instagram',
    google: 'Google search',
    whatsapp_share: 'WhatsApp referral',
    facebook: 'Facebook',
    referral: 'Other referral'
  };
  return map[source] ?? source;
}

export { icon };
