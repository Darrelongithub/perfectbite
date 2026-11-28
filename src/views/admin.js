/**
 * Owner panels. Pure functions of the payloads returned by `/api/admin/*`.
 */
import { state, ksh, clock, since } from '../store.js';
import { esc, icon, btn, field, chip, productImage } from '../ui.js';

const toggle = (act, arg, on, yes, no, label) =>
  `<button type="button" class="switch" data-act="${act}" data-arg="${esc(arg)}" aria-pressed="${on}" aria-label="${esc(
    label,
  )}: ${on ? yes : no}">${on ? yes : no}</button>`;

const fmtDate = (t) =>
  t ? new Date(t).toLocaleDateString('en-KE', { day: 'numeric', month: 'short', year: 'numeric' }) : '';

/* -------------------------------------------------------------------------- */
/* Today                                                                      */
/* -------------------------------------------------------------------------- */
export function ownerToday(data = {}) {
  const s = data.stats ?? {
    ordersToday: 0,
    revenueToday: 0,
    revenueWeek: 0,
    avgToReadyMin: 0,
    openOrders: 0,
    leads: 0,
  };
  const stuck = data.stuckOrders ?? [];
  const max = Math.max(1, ...(data.estates ?? []).map((e) => e.count));
  const flavourMax = Math.max(1, ...(data.flavours ?? []).map((f) => f.packs));

  return `
  ${
    stuck.length
      ? `<div class="err-block" role="alert" style="margin-bottom:20px">
           <b>Attention: ${stuck.length} open order${stuck.length === 1 ? ' has' : 's have'} been waiting over 60 minutes</b>
           <div class="row" style="margin-top:8px">
             ${stuck
               .slice(0, 5)
               .map(
                 (o) =>
                   `<button type="button" class="btn line sm" data-act="owner-order-detail" data-arg="${esc(o.id)}">${esc(o.id)} · ${esc(o.area)} (${since(o.createdAt)})</button>`,
               )
               .join('')}
           </div>
         </div>`
      : ''
  }

  <div class="stats num">
    ${[
      [s.ordersToday, 'Orders today'],
      [ksh(s.revenueToday), 'Net verified paid today'],
      [ksh(s.revenueWeek), 'Net paid, last 7 days'],
      [`${s.avgToReadyMin} min`, 'Average order to ready'],
      [s.openOrders, 'Open orders'],
      [s.leads, 'Launch alert sign-ups'],
    ]
      .map(([a, b]) => `<div><b>${a}</b><span>${b}</span></div>`)
      .join('')}
  </div>

  <div class="grid2">
    <section class="panel">
      <h2>Top estates</h2>
      ${
        (data.estates ?? [])
          .map(
            (e) =>
              `<div class="bar"><span>${esc(e.name)}</span><span><i style="display:block;width:${(e.count / max) * 100}%"></i></span><b class="num">${e.count}</b></div>`,
          )
          .join('') || '<p class="muted">No orders yet.</p>'
      }
    </section>

    <section class="panel">
      <h2>Popular flavours</h2>
      ${
        (data.flavours ?? [])
          .map(
            (f) =>
              `<div class="bar"><span>${esc(f.name.replace(' Pork Sausage', ''))}</span><span><i style="display:block;width:${(f.packs / flavourMax) * 100}%"></i></span><b class="num">${f.packs}</b></div>`,
          )
          .join('') || '<p class="muted">No packs sold yet.</p>'
      }
    </section>

    <section class="panel">
      <h2>Open orders</h2>
      ${
        (data.openOrders ?? [])
          .map(
            (o) =>
              `<div class="line-row">
                 <span><b>${esc(o.id)}</b> · ${esc(o.customerName ?? '')} (${esc(o.area ?? '')})<br>
                 <span class="muted small">${
                   ['Received', 'Cooking', 'Ready, unpaid', 'Paid', 'Out', 'Delivered'][o.status]
                 }${o.claimedReceipt ? ` · <b style="color:var(--accent)">Claimed: ${esc(o.claimedReceipt)}</b>` : ''}</span></span>
                 <span class="row">
                   <span class="num nowrap">${ksh(o.total)}</span>
                   ${btn('owner-order-detail', 'Manage', 'line sm', o.id)}
                 </span>
               </div>`,
          )
          .join('') || '<p class="muted">No open orders. Quiet kitchen.</p>'
      }
      <div class="row" style="margin-top:14px">
        <a class="btn line sm" href="/admin/orders">All orders</a>
        ${btn('owner-orders-csv', 'Export orders CSV', 'line sm')}
      </div>
    </section>

    <section class="panel">
      <h2>Recent activity</h2>
      <div style="max-height:340px;overflow:auto">
        ${
          (data.log ?? [])
            .map(
              (l) =>
                `<div class="line-row"><span><b>${esc(l.actor)}</b> ${esc(l.action)}${
                  l.subject ? ` · ${esc(l.subject)}` : ''
                }<br><span class="muted small">${esc(l.detail)}</span></span><time class="muted num">${clock(l.at)}</time></div>`,
            )
            .join('') || '<p class="muted">Nothing logged yet.</p>'
        }
      </div>
      <div style="margin-top:14px"><a class="btn line sm" href="/admin/audit">Full audit log</a></div>
    </section>

    <section class="panel" style="grid-column:1/-1">
      <div class="row between">
        <h2 style="margin:0">Recent launch alert leads</h2>
        <div class="row">
          <a class="btn line sm" href="/admin/leads">Manage leads</a>
          ${btn('owner-leads-csv', 'Download leads CSV', 'line sm')}
        </div>
      </div>
      ${
        (data.leads ?? [])
          .slice(0, 8)
          .map(
            (l) =>
              `<div class="line-row"><span class="num">${esc(l.phone)}</span><span class="muted small">${esc(l.meat || '—')}</span><time class="muted small">${clock(l.created_at)}</time></div>`,
          )
          .join('') || '<p class="muted" style="margin-top:12px">No numbers yet. Sign-ups from the shop appear here.</p>'
      }
    </section>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Orders                                                                     */
/* -------------------------------------------------------------------------- */
export function ownerOrders(data = {}) {
  const rows = data.orders ?? [];
  const labels = data.statusLabels ?? [
    'Order received',
    'Cooking and packing',
    'Pack ready, pay now',
    'Payment confirmed',
    'Out for delivery',
    'Delivered',
  ];
  const flt = state.adminFilter;

  return `<section class="panel">
    <div class="row between" style="margin-bottom:14px">
      <div>
        <h2 style="margin:0">Orders (${data.total ?? rows.length})</h2>
        <p class="muted small">Search by order #, customer, phone, estate, or M-Pesa receipt. Every action writes to the audit log.</p>
      </div>
      ${btn('owner-orders-csv', 'Export orders CSV', 'line sm')}
    </div>

    <form class="form-inline" data-form="orderfilter" novalidate style="margin-bottom:18px">
      ${field('of-q', 'Search', {
        value: flt.ordersQ ?? '',
        hint: 'PB-1042, name, phone, area, receipt…',
      })}
      ${field('of-status', 'Status', {
        value: flt.ordersStatus ?? '',
        options: [
          ['', 'All statuses'],
          ['open', 'Open (0–4)'],
          ['0', '0 · Received'],
          ['1', '1 · Cooking'],
          ['2', '2 · Ready, unpaid'],
          ['3', '3 · Paid'],
          ['4', '4 · Out for delivery'],
          ['5', '5 · Delivered'],
          ['cancelled', 'Cancelled'],
          ['refunded', 'Refunded'],
        ],
      })}
      ${field('of-sort', 'Sort', {
        value: flt.ordersSort ?? 'newest',
        options: [
          ['newest', 'Newest first'],
          ['oldest', 'Oldest first'],
          ['total_desc', 'Highest total'],
          ['total_asc', 'Lowest total'],
        ],
      })}
      <button class="btn go sm">Filter</button>
    </form>

    <div style="overflow-x:auto">
      <table class="tbl">
        <thead><tr><th>Order</th><th>Customer</th><th>Area &amp; items</th><th>Status</th><th class="num">Total</th><th>Receipt</th><th>Actions</th></tr></thead>
        <tbody>
          ${
            rows
              .map((o) => {
                const cancelled = Boolean(o.cancelled_at);
                const statusChip = cancelled
                  ? `<span class="chip">Cancelled</span>`
                  : chip(labels[o.status] ?? String(o.status), o.status >= 3);
                const receiptCell = o.receipt
                  ? `<b>${esc(o.receipt)}</b>${o.refund_amount > 0 ? `<br><span class="err small">Refunded ${ksh(o.refund_amount)}</span>` : ''}`
                  : o.claimed_receipt
                    ? `<span class="small" style="color:var(--accent);font-weight:700">Claimed: ${esc(o.claimed_receipt)}</span>`
                    : '<span class="muted">—</span>';

                const quick = cancelled
                  ? ''
                  : o.status === 0
                    ? btn('owner-advance', 'Start cooking', 'line sm', `${o.id}|1`)
                    : o.status === 1
                      ? btn('owner-advance', 'Mark ready', 'line sm', `${o.id}|2`)
                      : o.status === 2
                        ? btn('owner-receipt', 'Record M-Pesa', 'go sm', o.id)
                        : o.status === 3
                          ? btn('owner-dispatch', 'Hand to rider', 'go sm', o.id)
                          : o.status === 4
                            ? btn('owner-advance', 'Mark delivered', 'line sm', `${o.id}|5`)
                            : '';

                return `<tr>
                  <td><b>${esc(o.id)}</b><br><span class="muted small">${fmtDate(o.created_at)} ${clock(o.created_at)}</span></td>
                  <td>${esc(o.customer_name)}<br><span class="muted small num">${esc(o.customer_phone)}</span></td>
                  <td>${esc(o.area)}<br><span class="muted small">${esc(o.itemsSummary ?? o.landmark ?? '')}</span></td>
                  <td>${statusChip}</td>
                  <td class="num nowrap">${ksh(o.total)}</td>
                  <td>${receiptCell}</td>
                  <td><div class="row">${quick}${btn('owner-order-detail', 'Details', 'line sm', o.id)}</div></td>
                </tr>`;
              })
              .join('') || '<tr><td colspan="7" class="muted">No matching orders.</td></tr>'
          }
        </tbody>
      </table>
    </div>
    ${
      (data.pages ?? 1) > 1
        ? `<div class="row between" style="margin-top:16px">
             <span class="muted small">Page ${data.page} of ${data.pages}</span>
             <div class="row">
               ${btn('owner-orders-page', 'Previous', 'line sm', String(Math.max(1, (data.page ?? 1) - 1)), (data.page ?? 1) <= 1 ? 'disabled' : '')}
               ${btn('owner-orders-page', 'Next', 'line sm', String((data.page ?? 1) + 1), (data.page ?? 1) >= (data.pages ?? 1) ? 'disabled' : '')}
             </div>
           </div>`
        : ''
    }
  </section>`;
}

export function ownerOrderDetailDialog(detail) {
  const raw = detail.raw;
  const items = detail.items ?? [];
  const events = detail.events ?? [];
  const cancelled = Boolean(raw.cancelled_at);
  const canCancel = !cancelled && raw.status <= 2 && !raw.receipt;
  const canRefund = raw.status >= 3 && Boolean(raw.receipt);

  return `<div class="stack" style="align-items:stretch;max-height:80vh;overflow:auto;padding-right:4px">
    <div class="row between">
      <h2 style="font-size:28px">Order ${esc(raw.id)}</h2>
      <button class="icon" data-act="close" aria-label="Close">${icon('close')}</button>
    </div>
    <p class="small muted">
      Placed ${fmtDate(raw.created_at)} ${clock(raw.created_at)} ·
      Customer: <b>${esc(raw.customer_name)}</b> (${esc(raw.customer_phone)}) ·
      Area: <b>${esc(raw.area)}</b>, ${esc(raw.street)}, ${esc(raw.landmark)}
      ${raw.utm_source ? ` · Source: <b>${esc(raw.utm_source)}</b>` : ''}
    </p>

    <div class="panel">
      <h3 style="font-size:19px;margin-bottom:8px">Items &amp; totals</h3>
      <ul style="padding-left:18px" class="small">
        ${items.map((i) => `<li>${i.qty} × ${esc(i.name)} (${ksh(i.price)})${i.note ? ` — <em>${esc(i.note)}</em>` : ''}</li>`).join('')}
      </ul>
      <p class="small" style="margin-top:8px">
        Subtotal ${ksh(raw.subtotal)}${raw.discount ? ` · Discount −${ksh(raw.discount)} (${esc(raw.coupon_code ?? '')})` : ''} · Delivery ${ksh(raw.fee)} ·
        <b>Total ${ksh(raw.total)}</b>
      </p>
      ${raw.receipt ? `<p class="small">Locked receipt: <b>${esc(raw.receipt)}</b> (${esc(raw.payment_method ?? '')})</p>` : ''}
      ${!raw.receipt && raw.claimed_receipt ? `<p class="small" style="color:var(--accent)"><b>Customer submitted receipt claim: ${esc(raw.claimed_receipt)}</b></p>` : ''}
      ${raw.refund_amount > 0 ? `<p class="small err">Refunded ${ksh(raw.refund_amount)}${raw.refund_ref ? ` (ref ${esc(raw.refund_ref)})` : ''}: ${esc(raw.refund_reason ?? '')}</p>` : ''}
      ${cancelled ? `<p class="small err">Cancelled: ${esc(raw.cancel_reason || 'No reason recorded')}</p>` : ''}
    </div>

    <form class="panel stack" data-form="ordernote" data-id="${esc(raw.id)}" novalidate style="align-items:stretch">
      <h3 style="font-size:19px">Support / kitchen note</h3>
      ${field('on-note', 'Internal support note', {
        value: raw.support_note ?? '',
        area: true,
        hint: 'Customer call log, delivery follow-up, special handling…',
        attrs: 'maxlength="500"',
      })}
      <button class="btn line sm">Save note</button>
    </form>

    ${
      canCancel
        ? `<form class="panel stack" data-form="ordercancel" data-id="${esc(raw.id)}" novalidate style="align-items:stretch">
             <h3 style="font-size:19px">Cancel unpaid order</h3>
             ${field('oc-reason', 'Cancellation reason', {
               hint: 'e.g. Customer requested cancellation by phone',
               attrs: 'maxlength="240"',
             })}
             <button class="btn line sm">Cancel order</button>
           </form>`
        : ''
    }

    ${
      canRefund
        ? `<form class="panel stack" data-form="orderrefund" data-id="${esc(raw.id)}" novalidate style="align-items:stretch">
             <h3 style="font-size:19px">Record / issue refund</h3>
             <div class="form-grid">
               ${field('rf-amount', 'Amount in KSh', {
                 type: 'number',
                 value: raw.refund_amount || raw.total,
                 attrs: `min="1" max="${raw.total}"`,
               })}
               ${field('rf-ref', 'M-Pesa / Paystack refund ref (optional)', {
                 value: raw.refund_ref ?? '',
                 hint: 'Blank = attempt Paystack refund if applicable',
               })}
               ${field('rf-reason', 'Reason', {
                 cls: 'full',
                 value: raw.refund_reason ?? '',
                 hint: 'Why this refund was issued',
               })}
             </div>
             <button class="btn line sm">Save refund</button>
           </form>`
        : ''
    }

    ${
      events.length
        ? `<div class="panel">
             <h3 style="font-size:19px;margin-bottom:8px">Audit trail</h3>
             ${events
               .map(
                 (e) =>
                   `<div class="line-row small"><span><b>${esc(e.actor)}</b> ${esc(e.action)} — ${esc(e.detail)}</span><time class="muted num">${clock(e.at)}</time></div>`,
               )
               .join('')}
           </div>`
        : ''
    }
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Menu and stock                                                             */
/* -------------------------------------------------------------------------- */
export function ownerMenu(data = {}) {
  const products = data.products ?? [];
  const meats = data.meats ?? {};
  const meatOrder = data.meatOrder ?? Object.keys(meats);
  const videos = data.settings?.videos ?? state.boot?.settings?.videos ?? {};

  return `<div class="grid2">
    <section class="panel">
      <h2>Products</h2>
      <p class="muted small" style="margin-bottom:12px">Edit any field — short label, meat, tone, sort position and stock are all preserved.</p>
      ${products
        .map(
          (p) => `<form class="edit" data-form="product" data-id="${esc(p.id)}" novalidate>
            ${productImage(p.img, '', 'width="84" height="84"')}
            <div class="stack" style="align-items:stretch">
              <div class="form-grid">
                ${field(`pn-${p.id}`, 'Full name', { value: p.name })}
                ${field(`ps-${p.id}`, 'Short label', { value: p.short })}
                ${field(`pp-${p.id}`, 'Price in KSh', { type: 'number', value: p.price, attrs: 'min="1" step="1"' })}
                ${field(`pm-${p.id}`, 'Meat category', { value: p.meat, options: meatOrder })}
                ${field(`pt-${p.id}`, 'Hero tone hex', { value: p.tone || '#5C1F1A', attrs: 'maxlength="7"' })}
                ${field(`po-${p.id}`, 'Sort position', { type: 'number', value: p.position ?? 0, attrs: 'min="0" step="1"' })}
              </div>
              ${field(`pd-${p.id}`, 'Description', { value: p.description, area: true })}
              ${field(`ph-${p.id}`, 'Replace photo', { type: 'file', attrs: `accept="image/*" data-photo="${esc(p.id)}"` })}
              <div class="row">
                <button class="btn go sm">Save changes</button>
                ${toggle('owner-stock', p.id, p.stock === 1, 'In stock', 'Sold out today', p.name)}
                ${btn('owner-delete-product', 'Delete', 'line sm', p.id)}
              </div>
            </div>
          </form>`,
        )
        .join('')}
    </section>

    <div class="stack" style="align-items:stretch">
      <section class="panel">
        <h2>Meat categories</h2>
        <p class="muted small" style="margin-bottom:10px">A flavour only sells when its meat category is live.</p>
        ${meatOrder
          .map(
            (m) =>
              `<div class="line-row"><span>${esc(m)}</span>${toggle('owner-meat', m, meats[m], 'Live', 'Coming soon', m)}</div>`,
          )
          .join('')}
      </section>

      <form class="panel stack" data-form="newproduct" novalidate style="align-items:stretch">
        <h2>Add a product</h2>
        <div class="form-grid">
          ${field('np-name', 'Full name')}
          ${field('np-short', 'Short label', { hint: 'e.g. Garlic Herb' })}
          ${field('np-meat', 'Meat', { options: meatOrder })}
          ${field('np-price', 'Price in KSh', { type: 'number', attrs: 'min="1"' })}
          ${field('np-tone', 'Hero tone hex', { value: '#5C1F1A', attrs: 'maxlength="7"' })}
        </div>
        ${field('np-desc', 'Description', { area: true })}
        <button class="btn go sm">Add product</button>
        <p class="muted small">Upload its photo right after saving. Uses a default pack photo until replaced.</p>
      </form>

      <form class="panel stack" data-form="videos" novalidate style="align-items:stretch">
        <h2>Cooking videos</h2>
        <p class="muted small">Supports YouTube, Vimeo, or TikTok clip links (embedded within strict CSP).</p>
        ${[
          ['grill', 'Grill'],
          ['pan', 'Pan-fry'],
          ['bake', 'Bake'],
        ]
          .map(([k, t]) =>
            field(`v-${k}`, `${t} clip link`, {
              type: 'url',
              value: videos[k] ?? '',
              hint: 'https://www.tiktok.com/@perfectbite00/video/…',
            }),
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
  const cKind = state.drafts['nc-kind'] ?? 'pct';

  return `<div class="grid2">
    <section class="panel">
      <h2>Delivery zones &amp; fees</h2>
      <p class="muted small" style="margin-bottom:12px">${areas.length} active zones. Fees are re-checked server-side at checkout.</p>
      <div style="max-height:560px;overflow:auto">
      ${areas
        .map(
          (a) => `<form class="line-row" data-form="area" data-id="${esc(a.id)}" novalidate>
            <div class="form-grid" style="flex:1;min-width:220px">
              ${field(`an-${a.id}`, 'Zone name', { value: a.name })}
              ${field(`af-${a.id}`, 'Fee (KSh)', { type: 'number', value: a.fee, attrs: 'min="0"' })}
              ${field(`ak-${a.id}`, 'Type', {
                value: a.kind,
                options: [
                  ['rider', 'Rider delivery'],
                  ['pickup', 'Pickup point'],
                ],
              })}
            </div>
            <div class="row">
              <button class="btn line sm">Save</button>
              ${btn('owner-delete-area', 'Remove', 'line sm', a.id, areas.length < 2 ? 'disabled' : '')}
            </div>
          </form>`,
        )
        .join('')}
      </div>
      <form class="stack" data-form="newarea" novalidate style="margin-top:20px;align-items:stretch">
        <h3>Add zone</h3>
        ${field('na-name', 'New estate or Pickup Mtaani point')}
        <div class="form-grid">
          ${field('na-fee', 'Fee in KSh', { type: 'number', attrs: 'min="0"' })}
          ${field('na-kind', 'Type', {
            options: [
              ['rider', 'Rider delivery'],
              ['pickup', 'Pickup point'],
            ],
          })}
        </div>
        <button class="btn go sm">Add area</button>
      </form>
    </section>

    <section class="panel">
      <h2>Coupons</h2>
      <p class="muted small" style="margin-bottom:12px">Supports percentage or fixed-KSh discounts, minimum spend, usage limits, and expiry dates.</p>
      ${
        coupons
          .map((c) => {
            const desc = c.kind === 'fixed' ? `${ksh(c.amount)} off` : `${c.pct}% off`;
            const rules = [
              c.maxUses ? `${c.uses}/${c.maxUses} used` : `${c.uses} used`,
              c.minSpend > 0 ? `min ${ksh(c.minSpend)}` : '',
              c.expiresAt ? `expires ${fmtDate(c.expiresAt)}` : '',
            ]
              .filter(Boolean)
              .join(' · ');
            return `<div class="line-row">
              <span><b>${esc(c.code)}</b> · ${esc(desc)}<br><span class="muted small">${esc(rules)}</span></span>
              <span class="row">
                ${toggle('owner-coupon', c.id, c.active === 1, 'Active', 'Paused', c.code)}
                ${btn('owner-delete-coupon', 'Delete', 'line sm', c.id)}
              </span>
            </div>`;
          })
          .join('') || '<p class="muted">No coupons yet.</p>'
      }
      <form class="stack" data-form="newcoupon" novalidate style="margin-top:20px;align-items:stretch">
        <h3>Create coupon</h3>
        <div class="form-grid">
          ${field('nc-code', 'Code', { attrs: 'maxlength="20" autocapitalize="characters"' })}
          ${field('nc-kind', 'Discount type', {
            value: cKind,
            options: [
              ['pct', 'Percentage (%)'],
              ['fixed', 'Fixed amount (KSh)'],
            ],
            attrs: 'data-rerender',
          })}
          ${field(
            'nc-pct',
            cKind === 'fixed' ? 'Fixed discount (KSh)' : 'Percent off (1–90%)',
            { type: 'number', attrs: cKind === 'fixed' ? 'min="10" max="100000"' : 'min="1" max="90"' },
          )}
          ${field('nc-min', 'Minimum subtotal (KSh, optional)', { type: 'number', attrs: 'min="0"' })}
          ${field('nc-max', 'Maximum uses (optional)', { type: 'number', attrs: 'min="1"' })}
          ${field('nc-exp', 'Expiry date (optional)', { type: 'date' })}
        </div>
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
      <p class="muted small" style="margin-bottom:12px">Kitchen handles full board; Packing prepares &amp; packs (0→2); Dispatch hands to rider &amp; marks delivered (3→5).</p>
      ${
        staff
          .filter((s) => !s.revoked)
          .map(
            (s) => `<div class="line-row">
              <span><b>${esc(s.name)}</b><br><span class="muted small">${esc(s.role)}${
                s.lastLogin ? ` · last in ${since(s.lastLogin)}` : ''
              }</span></span>
              <span class="row">
                <select aria-label="Role for ${esc(s.name)}" data-staff-role="${esc(s.id)}" style="min-height:38px;border-radius:99px;padding:0 12px;border:1.5px solid var(--line);background:var(--surface)">
                  ${['Kitchen', 'Packing', 'Dispatch']
                    .map((r) => `<option value="${r}" ${s.role === r ? 'selected' : ''}>${r}</option>`)
                    .join('')}
                </select>
                ${toggle('owner-staff-pause', s.id, s.active === 1, 'Active', 'Paused', s.name)}
                ${btn('owner-staff-pin', 'New PIN', 'line sm', s.id)}
                ${btn('owner-staff-revoke', 'Revoke', 'line sm', s.id)}
              </span>
            </div>`,
          )
          .join('') || '<p class="muted">No workers yet. Add one.</p>'
      }

      <div class="line-row" style="margin-top:18px">
        <span><b>Offline M-Pesa receipts</b><br><span class="muted small">Lets kitchen/packing verify an M-Pesa code when Paystack is unreachable.</span></span>
        ${toggle('owner-offline', '', offline, 'Allowed', 'Off', 'Offline receipts')}
      </div>
      ${offline ? '<p class="err small">Offline receipts are ON. Every code is checked for uniqueness and logged in the audit trail.</p>' : ''}
    </section>

    <form class="panel stack" data-form="newstaff" novalidate style="align-items:stretch">
      <h2>Add a worker</h2>
      ${field('ns-name', 'Name')}
      ${field('ns-role', 'Role', { options: ['Kitchen', 'Packing', 'Dispatch'] })}
      ${field('ns-pin', '4-digit PIN', { type: 'password', attrs: 'inputmode="numeric" maxlength="4" autocomplete="off"' })}
      <button class="btn go sm">Create login</button>
      <p class="muted small">Stored only as a salted SHA-256 hash. Rotating or revoking a login invalidates active sessions immediately.</p>
    </form>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Campaign                                                                   */
/* -------------------------------------------------------------------------- */
const SWATCHES = {
  standard: ['#5C1F1A', '#FAF3EA', '#F75716'],
  christmas: ['#123A2B', '#D4AF37', '#7B1E24'],
  easter: ['#8C3F1F', '#F3C07A', '#C9822B'],
};

export function ownerCampaign(settings = {}) {
  const current = settings.campaign ?? 'standard';
  const campaigns = settings.campaigns ?? {};
  const order = ['standard', 'christmas', 'easter'];

  return `<div class="grid2">
    <section class="panel">
      <h2>Seasonal campaign</h2>
      <p class="muted small" style="margin-bottom:16px">
        One click repaints the storefront palette and banner for every visitor.
      </p>
      <div class="campaigns">
        ${order
          .map((key) => {
            const meta = campaigns[key] ?? { label: key };
            const swatch = SWATCHES[key] ?? [];
            return `<button type="button" class="campaign-card" data-act="owner-campaign" data-arg="${key}" aria-pressed="${
              key === current
            }">
              <span class="swatch" aria-hidden="true">${swatch.map((c) => `<i style="background:${c}"></i>`).join('')}</span>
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
      <h2>Campaign headline &amp; cutoff ribbon</h2>
      <p class="muted small">Leave blank to use the active campaign’s built-in copy.</p>
      ${field('campaign-headline', 'Promo headline', {
        value: settings.campaignHeadline ?? '',
        hint: 'CHRISTMAS NYAMA DROP · PRE-ORDER FAMILY PACKS',
        attrs: 'maxlength="160"',
      })}
      ${field('campaign-ribbon', 'Delivery cutoff / ribbon line', {
        value: settings.campaignRibbon ?? '',
        hint: 'Order by 20 December for delivery before the 24th',
        attrs: 'maxlength="160"',
      })}
      <button class="btn go sm">Save campaign copy</button>
    </form>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Reviews                                                                    */
/* -------------------------------------------------------------------------- */
export function ownerReviews(data = {}) {
  const reviews = data?.reviews ?? [];
  const pending = reviews.filter((r) => !r.approved);
  const live = reviews.filter((r) => r.approved);

  const row = (r) => `<article class="panel review-row ${r.approved ? 'is-live' : 'is-pending'}">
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

  return `<div class="stack" style="gap:20px;align-items:stretch">
    <section class="panel stack">
      <div class="row between" style="width:100%">
        <h2 style="margin:0">Reviews</h2>
        <span class="chip ${pending.length ? '' : 'ok'}">${pending.length} waiting · ${live.length} live</span>
      </div>
      <p class="muted small">
        Only a customer holding a delivered order can leave a review, and only one per order.
        Approved reviews feed the home page and structured JSON-LD rating.
      </p>
    </section>

    ${pending.length ? `<section class="stack" style="align-items:stretch"><h3>Waiting for approval</h3>${pending.map(row).join('')}</section>` : ''}
    ${live.length ? `<section class="stack" style="align-items:stretch"><h3>Live on the site</h3>${live.map(row).join('')}</section>` : ''}
    ${!reviews.length ? '<p class="muted">No reviews yet. Customers are invited to review once their order is delivered.</p>' : ''}
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Marketing and traction                                                     */
/* -------------------------------------------------------------------------- */
export function ownerMarketing(data = {}, settings = {}) {
  const m = settings ?? {};
  const traction = data?.traction ?? null;
  const channels = traction?.channels ?? [];
  const top = channels.length ? channels[0] : null;
  const days = state.adminFilter.tractionDays ?? traction?.days ?? 30;

  const bar = (c) => `<li class="channel-row">
    <span class="channel-name">${esc(channelLabel(c.source))}</span>
    <span class="channel-bar"><i style="width:${Math.max(2, c.share)}%"></i></span>
    <b>${c.orders}</b>
    <span class="muted small">${c.share}% · ${ksh(c.revenue)} booked · ${ksh(c.paidRevenue ?? 0)} paid</span>
  </li>`;

  return `<div class="grid2">
    <form class="panel stack" data-form="marketing" novalidate style="align-items:stretch">
      <h2>Tracking, pixels &amp; referral copy</h2>
      <p class="muted small">
        Unpaid checkout submissions fire <code>order_placed</code>; <code>purchase</code> / <code>Purchase</code> / <code>CompletePayment</code> fires only once payment is verified.
      </p>
      ${field('m-ga4_id', 'Google Analytics 4', { value: m.ga4Id ?? '', hint: 'G-XXXXXXXXXX' })}
      ${field('m-meta_pixel_id', 'Meta (Facebook & Instagram) pixel', { value: m.metaPixelId ?? '', hint: '15–16 digits from Events Manager' })}
      ${field('m-tiktok_pixel_id', 'TikTok pixel', { value: m.tiktokPixelId ?? '', hint: 'From TikTok Events Manager' })}
      ${field('m-google_maps_review_url', 'Google review link', {
        value: m.googleReviewUrl ?? '',
        hint: 'Shown to customers after a delivered order',
        attrs: 'inputmode="url" placeholder="https://g.page/r/…"',
      })}
      ${field('m-share_text', 'WhatsApp referral pitch', {
        value: m.shareText ?? '',
        area: true,
        hint: 'Pre-filled message when customers tap Share on WhatsApp',
        attrs: 'maxlength="280"',
      })}
      <button class="btn go sm">Save marketing settings</button>
    </form>

    <section class="panel stack" style="align-items:stretch">
      <div class="row between">
        <h2 style="margin:0">Where orders come from</h2>
        <div class="row">
          ${[7, 30, 90]
            .map((d) =>
              btn('traction-days', `${d}d`, days === d ? 'go sm' : 'line sm', String(d)),
            )
            .join('')}
        </div>
      </div>
      ${
        !traction
          ? '<p class="muted">Loading…</p>'
          : `<p class="muted small">Last ${traction.days} days · ${traction.totalOrders} placed · ${traction.paidOrders ?? 0} paid (${ksh(traction.paidRevenue ?? 0)} net revenue)</p>
      ${
        channels.length
          ? `<ul class="channels">${channels.map(bar).join('')}</ul>`
          : '<p class="muted">No orders in this period yet.</p>'
      }
      ${
        top
          ? `<p class="muted small"><b>${esc(channelLabel(top.source))}</b> leads at ${top.share}% of orders.</p>`
          : ''
      }
      ${
        traction?.campaigns?.length
          ? `<h3 style="font-size:20px">Campaigns</h3><ul class="small" style="padding-left:18px;display:flex;flex-direction:column;gap:4px">${traction.campaigns
              .map(
                (c) =>
                  `<li>${esc(c.campaign)} — ${c.orders} placed, ${ksh(c.revenue)} verified paid</li>`,
              )
              .join('')}</ul>`
          : ''
      }`
      }
      <div class="row">${btn('traction-refresh', 'Refresh', 'line sm')}</div>
    </section>

    <section class="panel stack" style="grid-column:1/-1;align-items:flex-start">
      <h2>Free listings and search</h2>
      <div class="row">
        <a class="btn line sm" href="/merchant-feed.xml" target="_blank" rel="noopener">Merchant feed</a>
        <a class="btn line sm" href="/sitemap.xml" target="_blank" rel="noopener">Sitemap</a>
        <a class="btn line sm" href="/robots.txt" target="_blank" rel="noopener">robots.txt</a>
      </div>
    </section>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Leads                                                                      */
/* -------------------------------------------------------------------------- */
export function ownerLeads(data = {}) {
  const leads = data.leads ?? [];
  const flt = state.adminFilter;
  const meatOpts = [
    ['', 'All meats'],
    ...['Beef', 'Chicken', 'Goat', 'Lamb', 'Any'].map((m) => [m, m]),
  ];

  return `<section class="panel">
    <div class="row between" style="margin-bottom:14px">
      <div>
        <h2 style="margin:0">Launch alert leads (${leads.length})</h2>
        <p class="muted small">Customers waiting for new meat launches.</p>
      </div>
      ${btn('owner-leads-csv', 'Export leads CSV', 'line sm')}
    </div>

    <form class="form-inline" data-form="leadfilter" novalidate style="margin-bottom:16px">
      ${field('lf-q', 'Search phone', { value: flt.leadsQ ?? '', hint: '07…' })}
      ${field('lf-meat', 'Meat', { value: flt.leadsMeat ?? '', options: meatOpts })}
      <button class="btn go sm">Filter</button>
    </form>

    <div>
      ${
        leads
          .map(
            (l) => `<div class="line-row">
              <span><b class="num">${esc(l.phone)}</b> · <span class="chip">${esc(l.meat || 'Any')}</span></span>
              <span class="row">
                <time class="muted small">${fmtDate(l.created_at)} ${clock(l.created_at)}</time>
                ${btn('owner-delete-lead', 'Remove', 'line sm', String(l.id))}
              </span>
            </div>`,
          )
          .join('') || '<p class="muted">No matching leads.</p>'
      }
    </div>
  </section>`;
}

/* -------------------------------------------------------------------------- */
/* Audit log                                                                  */
/* -------------------------------------------------------------------------- */
export function ownerAudit(data = {}) {
  const rows = data.log ?? [];
  const flt = state.adminFilter;

  return `<section class="panel">
    <h2 style="margin-bottom:6px">Audit log (${data.total ?? rows.length})</h2>
    <p class="muted small" style="margin-bottom:14px">Append-only trail of staff, owner, webhook, and customer state transitions.</p>

    <form class="form-inline" data-form="auditfilter" novalidate style="margin-bottom:16px">
      ${field('af-q', 'Search actor, action, order # or detail', {
        value: flt.auditQ ?? '',
        hint: 'PB-1042, order.paid, staff:Cook A…',
      })}
      <button class="btn go sm">Search</button>
    </form>

    <div>
      ${
        rows
          .map(
            (l) => `<div class="line-row">
              <span><b>${esc(l.actor)}</b> · <code>${esc(l.action)}</code>${l.subject ? ` · <b>${esc(l.subject)}</b>` : ''}<br>
              <span class="muted small">${esc(l.detail)}${l.ip ? ` · IP ${esc(l.ip)}` : ''}</span></span>
              <time class="muted small num">${fmtDate(l.at)} ${clock(l.at)}</time>
            </div>`,
          )
          .join('') || '<p class="muted">No matching log entries.</p>'
      }
    </div>
    ${
      (data.pages ?? 1) > 1
        ? `<div class="row between" style="margin-top:16px">
             <span class="muted small">Page ${data.page} of ${data.pages}</span>
             <div class="row">
               ${btn('owner-audit-page', 'Previous', 'line sm', String(Math.max(1, (data.page ?? 1) - 1)), (data.page ?? 1) <= 1 ? 'disabled' : '')}
               ${btn('owner-audit-page', 'Next', 'line sm', String((data.page ?? 1) + 1), (data.page ?? 1) >= (data.pages ?? 1) ? 'disabled' : '')}
             </div>
           </div>`
        : ''
    }
  </section>`;
}

/* -------------------------------------------------------------------------- */
/* Settings                                                                   */
/* -------------------------------------------------------------------------- */
export function ownerSettings(settings = {}, data = {}) {
  const live = settings.paystackLive === true;
  const setup = settings.setup ?? {};

  return `<div class="grid2">
    <form class="panel stack" data-form="contact" novalidate style="align-items:stretch">
      <h2>Storefront contact &amp; M-Pesa fallback</h2>
      <div class="form-grid">
        ${field('k-whatsapp', 'WhatsApp number', {
          type: 'tel',
          value: settings.whatsapp ?? state.boot?.settings?.whatsapp ?? '',
          hint: '07XX XXX XXX',
          attrs: 'inputmode="tel"',
        })}
        ${field('k-phone', 'Phone number', {
          type: 'tel',
          value: settings.phone ?? state.boot?.settings?.phone ?? '',
          hint: '07XX XXX XXX',
          attrs: 'inputmode="tel"',
        })}
        ${field('k-till', 'Manual M-Pesa Buy Goods Till (optional)', {
          value: settings.mpesaTill ?? '',
          hint: 'Shown as fallback if STK push is unavailable',
        })}
        ${field('k-paybill', 'Manual M-Pesa Paybill (optional)', {
          value: settings.mpesaPaybill ?? '',
          hint: 'e.g. 247247',
        })}
        ${field('k-account', 'Paybill Account format (optional)', {
          cls: 'full',
          value: settings.mpesaAccount ?? '',
          hint: 'Leave blank to use the Order # (e.g. PB-1042)',
        })}
      </div>
      ${field('k-delivery-note', 'Footer delivery note', {
        value: settings.deliveryNote ?? state.boot?.settings?.deliveryNote ?? '',
        attrs: 'maxlength="180"',
      })}
      <button class="btn go sm">Save contact &amp; payment details</button>
    </form>

    <div class="stack" style="align-items:stretch">
      <form class="panel stack" data-form="ownerpin" novalidate style="align-items:stretch">
        <h2>Owner PIN security</h2>
        <p class="muted small">Credential source: <b>${esc(setup.ownerPinSource ?? 'configured')}</b>. Rotating the PIN invalidates all active owner sessions immediately.</p>
        ${field('op-current', 'Current PIN', { type: 'password', attrs: 'maxlength="32" autocomplete="current-password"' })}
        <div class="form-grid">
          ${field('op-new', 'New PIN (4–32 chars)', { type: 'password', attrs: 'maxlength="32" autocomplete="new-password"' })}
          ${field('op-new2', 'Confirm new PIN', { type: 'password', attrs: 'maxlength="32" autocomplete="new-password"' })}
        </div>
        <button class="btn line sm">Rotate owner PIN</button>
      </form>

      <section class="panel stack" style="align-items:stretch">
        <h2>Operational readiness &amp; backups</h2>
        <div class="row">
          <span class="chip ${live ? 'ok' : ''}">${live ? `Paystack M-Pesa (${esc(setup.paystackMode ?? 'live')})` : 'Paystack STK not configured'}</span>
          <span class="chip ${setup.sessionSecretConfigured ? 'ok' : ''}">Session secret ${setup.sessionSecretConfigured ? 'set' : 'missing'}</span>
          <span class="chip ok">Env: ${esc(setup.environment ?? 'production')}</span>
        </div>
        ${
          setup.webhookUrl
            ? `<p class="small">Paystack Webhook URL:<br><code>${esc(setup.webhookUrl)}</code></p>`
            : ''
        }
        <p class="muted small">Download a sanitized JSON snapshot of products, areas, coupons, settings, orders, reviews, leads, and audit history (secrets and PIN hashes are never exported).</p>
        <div class="row">
          ${btn('owner-backup-json', 'Download D1 backup (JSON)', 'line sm')}
          ${btn('owner-orders-csv', 'Export orders CSV', 'line sm')}
          ${btn('owner-leads-csv', 'Export leads CSV', 'line sm')}
        </div>
        ${data?.stats ? `<p class="muted small">Open orders right now: <b>${data.stats.openOrders}</b></p>` : ''}
      </section>
    </div>

    ${
      state.boot?.demoMode
        ? `<section class="panel stack" style="grid-column:1/-1;align-items:flex-start">
            <h2>Pitch preview controls</h2>
            <p class="muted small">Visible only because <code>DEMO_MODE=true</code> in this pitch environment. Production deployments disable this completely.</p>
            ${btn('owner-reset-demo', 'Reset demo data', 'line')}
          </section>`
        : ''
    }
  </div>`;
}

export function channelLabel(source) {
  const map = {
    direct: 'Direct / unknown',
    tiktok: 'TikTok',
    ig_bio: 'Instagram bio',
    instagram: 'Instagram',
    google: 'Google search',
    whatsapp_share: 'WhatsApp referral',
    facebook: 'Facebook',
    referral: 'Other referral',
  };
  return map[source] ?? source;
}

export { icon };
