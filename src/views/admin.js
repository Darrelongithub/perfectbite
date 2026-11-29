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
  const flt = state.adminFilter;

  const statusCell = (o) =>
    o.cancelled_at
      ? '<span class="badge bad">Cancelled</span>'
      : `<span class="badge ${
          o.status >= 5 ? 'ok' : o.status >= 3 ? 'info' : o.status === 2 ? 'warn' : 'wait'
        }">${esc(o.statusLabel ?? o.status)}</span>`;

  return `<div class="dash-section">
    <section class="panel">
      <div class="row between" style="margin-bottom:14px;gap:12px;flex-wrap:wrap">
        <div>
          <h2 style="margin:0">Orders (${data.total ?? rows.length})</h2>
          <p class="muted small">Search by order #, customer, phone, estate or M-Pesa receipt. Every status change is audited.</p>
        </div>
        <div class="row">
          ${btn('owner-orders-csv', 'Export CSV', 'line sm')}
        </div>
      </div>

      <div class="filters" role="group" aria-label="Quick filters" style="margin-bottom:14px">
        ${[
          ['', 'All'],
          ['open', 'Active'],
          ['0', 'Pending'],
          ['2', 'Ready · unpaid'],
          ['overdue', 'Overdue'],
          ['5', 'Completed'],
          ['cancelled', 'Cancelled'],
          ['refunded', 'Refunded'],
        ]
          .map(
            ([value, label]) =>
              `<button type="button" class="pill ${String(flt.ordersStatus ?? '') === value ? 'is-on' : ''}" data-act="owner-orders-filter" data-arg="${value}">${label}</button>`,
          )
          .join('')}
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
            ['open', 'Active (0–4)'],
            ['0', 'Pending'],
            ['1', 'Preparing'],
            ['2', 'Ready — awaiting payment'],
            ['3', 'Payment confirmed'],
            ['4', 'Out for delivery'],
            ['5', 'Completed'],
            ['overdue', 'Overdue'],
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
          <thead><tr><th>Order</th><th>Customer</th><th>Area &amp; items</th><th>Status</th><th class="num">Total</th><th>Payment</th><th>Actions</th></tr></thead>
          <tbody>
            ${
              rows
                .map((o) => {
                  const receiptCell = o.receipt
                    ? `<b>${esc(o.receipt)}</b>${o.refund_amount > 0 ? `<br><span class="err small">Refunded ${ksh(o.refund_amount)}</span>` : ''}`
                    : o.claimed_receipt
                      ? `<span class="small" style="color:var(--accent);font-weight:700">Claimed: ${esc(o.claimed_receipt)}</span>`
                      : '<span class="muted">Unpaid</span>';

                  const quick = o.cancelled_at
                    ? ''
                    : o.status === 0
                      ? btn('owner-status', 'Accept', 'line sm', `${o.id}|1`)
                      : o.status === 1
                        ? btn('owner-status', 'Mark ready', 'line sm', `${o.id}|2`)
                        : o.status === 2
                          ? btn('owner-receipt', 'Record M-Pesa', 'go sm', o.id)
                          : o.status === 3
                            ? btn('owner-dispatch', 'Hand to rider', 'go sm', o.id)
                            : o.status === 4
                              ? btn('owner-status', 'Complete', 'line sm', `${o.id}|5`)
                              : '';

                  return `<tr class="${o.overdue ? 'row-overdue' : ''}">
                    <td><b>${esc(o.id)}</b>${
                      o.overdue ? '<br><span class="badge bad">Overdue</span>' : ''
                    }<br><span class="muted small">${fmtDate(o.created_at)} ${clock(o.created_at)}</span></td>
                    <td>${esc(o.customer_name)}<br><span class="muted small num">${esc(o.customer_phone)}</span></td>
                    <td>${esc(o.area)}<br><span class="muted small">${esc(o.itemsSummary ?? o.landmark ?? '')}</span></td>
                    <td>${statusCell(o)}</td>
                    <td class="num nowrap">${ksh(o.total)}</td>
                    <td>${receiptCell}</td>
                    <td><div class="row" style="flex-wrap:wrap;gap:6px">${quick}${btn('owner-order-detail', 'Open', 'line sm', o.id)}</div></td>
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
    </section>
  </div>`;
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

    ${
      cancelled || raw.status >= 5
        ? ''
        : `<form class="panel stack" data-form="ownerstatus" data-id="${esc(raw.id)}" novalidate style="align-items:stretch">
             <h3 style="font-size:19px">Update status</h3>
             <div class="form-grid">
               ${field('ost-status', 'Status', {
                 value: String(raw.status),
                 options: [
                   ['0', 'Pending'],
                   ['1', 'Accepted / Preparing'],
                   ['2', 'Ready — awaiting payment'],
                   ['3', 'Payment confirmed (M-Pesa / receipt only)'],
                   ['4', 'Out for delivery'],
                   ['5', 'Completed'],
                   ['cancelled', 'Cancelled'],
                 ],
               })}
               ${field('ost-rider', 'Rider name (dispatch)', { value: raw.rider_name ?? '' })}
               ${field('ost-rider-phone', 'Rider phone (dispatch)', {
                 type: 'tel',
                 value: raw.rider_phone ?? '',
                 hint: '07XX XXX XXX',
               })}
               ${field('ost-reason', 'Cancel reason', { value: raw.cancel_reason ?? '' })}
             </div>
             <button class="btn go sm">Save status</button>
           </form>`
    }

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
export function ownerTeam(staffData) {
  const accounts = staffData?.staff ?? [];
  const admins = accounts.filter((a) => a.accountRole === 'admin' && !a.revoked);
  const team = accounts.filter((a) => a.accountRole !== 'admin' && !a.revoked);

  const row = (s) => `<div class="line-row account-row">
      <span class="account-id">
        <span class="avatar sm ${s.accountRole === 'admin' ? 'owner' : ''}">${esc(
          (s.name ?? '?').slice(0, 1).toUpperCase(),
        )}</span>
        <span>
          <b>${esc(s.name)}</b>${s.isSelf ? ' <span class="badge info">You</span>' : ''}<br>
          <span class="muted small">@${esc(s.username ?? s.id)} · ${
            s.role ?? (s.accountRole === 'admin' ? 'Admin' : 'Staff')
          }${s.lastLogin ? ` · last in ${since(s.lastLogin)}` : ' · never signed in'}</span>
        </span>
      </span>
      <span class="row" style="flex-wrap:wrap;gap:8px">
        ${s.active === 1 ? '<span class="badge ok">Enabled</span>' : '<span class="badge bad">Disabled</span>'}
        ${btn('owner-staff-edit', 'Edit', 'line sm', s.id)}
        ${btn('owner-staff-pin', 'Reset password', 'line sm', s.id)}
        ${
          s.isSelf
            ? ''
            : `${btn('owner-staff-pause', s.active === 1 ? 'Disable' : 'Enable', 'line sm', s.id)}
               ${btn('owner-staff-revoke', 'Delete', 'line sm', s.id)}`
        }
      </span>
    </div>`;

  return `<div class="dash-section">
    <section class="panel">
      <div class="row between" style="margin-bottom:6px">
        <h2 style="margin:0">Administrators</h2>
        <span class="badge ok">${admins.length} with full access</span>
      </div>
      <p class="muted small">Full access: orders, menu &amp; pricing, staff accounts, M-Pesa and business settings.</p>
      ${admins.map(row).join('') || '<p class="muted">No administrator accounts.</p>'}
    </section>

    <section class="panel">
      <div class="row between" style="margin-bottom:6px">
        <h2 style="margin:0">Staff accounts</h2>
        <span class="badge">${team.length} order desk</span>
      </div>
      <p class="muted small">Order desk access only: view orders, open full details, update statuses. No menu, no staff management, no M-Pesa credentials — enforced by the API.</p>
      ${team.map(row).join('') || '<p class="muted">No staff accounts yet. Create one on the right.</p>'}
    </section>

    <form class="panel stack" data-form="newstaff" novalidate style="align-items:stretch">
      <h2>Create an account</h2>
      ${field('ns-name', 'Full name')}
      ${field('ns-username', 'Username', {
        hint: '3–32 letters, numbers, dots, dashes or underscores',
        attrs: 'autocapitalize="none" spellcheck="false" maxlength="32"',
      })}
      ${field('ns-password', 'Password or PIN', {
        type: 'password',
        hint: 'At least 4 characters',
        attrs: 'autocomplete="new-password" maxlength="32"',
      })}
      ${field('ns-role', 'Account type', {
        options: [
          ['staff', 'Staff — order desk'],
          ['admin', 'Administrator — full access'],
        ],
      })}
      <button class="btn go sm">Create account</button>
      <p class="muted small">Stored only as a salted SHA-256 hash. Disabling, resetting or deleting an account ends its open sessions immediately.</p>
    </form>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Pricing — every monetary value in one place                                */
/* -------------------------------------------------------------------------- */
export function ownerPricing(data = {}) {
  const products = data.products ?? [];
  const areas = data.areas ?? [];
  const coupons = data.coupons ?? [];
  const tokens = data.tokens ?? {};
  const rider = areas.filter((a) => a.kind !== 'pickup');
  const pickup = areas.filter((a) => a.kind === 'pickup');

  const feeRow = (a) => `<div class="price-row">
      <span>
        <b>${esc(a.name)}</b>
        <small class="muted">${a.kind === 'pickup' ? 'Pickup point' : 'Delivery estate'}</small>
      </span>
      <span class="price-input">
        <span class="muted small">KSh</span>
        <input type="number" inputmode="numeric" min="0" step="1" data-bind="fee-${a.id}" value="${Number(a.fee)}" aria-label="${esc(a.name)} delivery fee">
      </span>
    </div>`;

  return `<div class="dash-section">
    <section class="panel">
      <div class="row between" style="flex-wrap:wrap;gap:10px;margin-bottom:6px">
        <div>
          <h2 style="margin:0">Pricing</h2>
          <p class="muted small">One save updates the menu, the delivery fee, checkout and every new order. Orders already placed keep the prices and fee recorded when they were placed.</p>
        </div>
        <span class="badge ok">Live source · ${esc(data.source ?? 'D1')}</span>
      </div>
      <div class="kv-grid">
        <div><span>Menu range</span><b>${tokens.priceFrom ? `${esc(tokens.priceFrom)}${tokens.priceTo && tokens.priceTo !== tokens.priceFrom ? ` – ${esc(tokens.priceTo)}` : ''}` : '—'}</b></div>
        <div><span>Delivery from</span><b>${esc(tokens.deliveryFrom ?? '—')}</b></div>
        <div><span>Delivery up to</span><b>${esc(tokens.deliveryTo || '—')}</b></div>
        <div><span>Pickup</span><b>${esc(tokens.pickupFee || '—')}</b></div>
      </div>
    </section>

    <form data-form="pricing" novalidate class="dash-section">
      <section class="panel">
        <div class="row between" style="margin-bottom:6px">
          <h2 style="margin:0">Menu prices</h2>
          <a class="link small" href="/admin/menu">Descriptions, photos &amp; availability →</a>
        </div>
        <p class="muted small">The same <code>products.price</code> the server charges at checkout. Changing a price here updates the storefront immediately.</p>
        ${products
          .map(
            (p) => `<div class="price-row">
              <span>
                <b>${esc(p.name)}</b>
                <small class="muted">${esc(p.short)} · ${p.stock === 1 ? 'In stock' : 'Sold out'}${p.meat ? ` · ${esc(p.meat)}` : ''}</small>
              </span>
              <span class="price-input">
                <span class="muted small">KSh</span>
                <input type="number" inputmode="numeric" min="1" step="1" data-bind="price-${esc(p.id)}" value="${Number(p.price)}" aria-label="${esc(p.name)} price">
              </span>
            </div>`,
          )
          .join('') || '<p class="muted">No products yet.</p>'}
      </section>

      <section class="panel">
        <div class="row between" style="margin-bottom:6px">
          <h2 style="margin:0">Delivery &amp; pickup fees</h2>
          <a class="link small" href="/admin/delivery">Add or remove zones →</a>
        </div>
        <p class="muted small">Each estate's fee is charged at checkout exactly as entered. Pickup points are marked separately and never charged as delivery.</p>
        ${rider.map(feeRow).join('') || '<p class="muted">No delivery zones.</p>'}
        ${pickup.length ? `<h3 class="price-sub">Pickup</h3>${pickup.map(feeRow).join('')}` : ''}
      </section>

      ${
        coupons.length
          ? `<section class="panel">
              <div class="row between" style="margin-bottom:6px">
                <h2 style="margin:0">Discounts</h2>
                <a class="link small" href="/admin/delivery">Create or delete codes →</a>
              </div>
              <p class="muted small">Percentage or fixed-KSh discounts, with their minimum spend. These are the values the server applies to a cart.</p>
              ${coupons
                .map(
                  (c) => `<div class="price-row">
                    <span>
                      <b>${esc(c.code)}</b>
                      <small class="muted">${c.active === 1 ? 'Active' : 'Paused'} · min spend control below${c.maxUses ? ` · ${c.uses ?? 0}/${c.maxUses} uses` : ''}</small>
                    </span>
                    <span class="coupon-inputs">
                      <select data-bind="ck-${c.id}" aria-label="${esc(c.code)} discount type">
                        <option value="pct" ${c.kind === 'pct' ? 'selected' : ''}>% off</option>
                        <option value="fixed" ${c.kind === 'fixed' ? 'selected' : ''}>KSh off</option>
                      </select>
                      <input type="number" min="1" step="1" data-bind="cv-${c.id}" value="${Number(c.kind === 'pct' ? c.pct : c.amount)}" aria-label="${esc(c.code)} discount value">
                      <span class="muted small">min</span>
                      <input type="number" min="0" step="1" data-bind="cm-${c.id}" value="${Number(c.minSpend ?? 0)}" aria-label="${esc(c.code)} minimum spend">
                    </span>
                  </div>`,
                )
                .join('')}
            </section>`
          : ''
      }

      <div class="pricing-save">
        <div>
          <b>Save all pricing</b>
          <p class="muted small">Validated on the server, written in one transaction and logged in the audit trail.</p>
        </div>
        <button class="btn go">Save pricing</button>
      </div>
    </form>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* M-Pesa                                                                     */
/* -------------------------------------------------------------------------- */
export function ownerMpesa(data = {}) {
  const st = data.status ?? {};
  const paystack = data.paystack ?? {};
  const stateCls = st.state === 'active' ? 'ok' : st.state === 'manual' ? 'warn' : 'bad';
  const stateLabel =
    st.state === 'active' ? 'M-Pesa active' : st.state === 'manual' ? 'Manual M-Pesa' : 'Awaiting setup';

  return `<div class="dash-section">
    <section class="panel">
      <div class="row between">
        <div>
          <h2 style="margin:0">M-Pesa status</h2>
          <p class="muted small">${esc(st.label ?? '')}</p>
        </div>
        <span class="badge ${stateCls}">${stateLabel}</span>
      </div>
      <div class="kv-grid">
        <div><span>Automated STK push</span><b>${st.stkLive ? `On · ${esc(st.mode)} mode` : 'Not configured'}</b></div>
        <div><span>Till</span><b>${data.till ? esc(data.till) : '—'}</b></div>
        <div><span>Paybill</span><b>${data.paybill ? esc(data.paybill) : '—'}</b></div>
        <div><span>Account</span><b>${data.account ? esc(data.account) : '—'}</b></div>
        <div><span>Manual receipts</span><b>${data.offline ? 'Allowed' : 'Off'}</b></div>
        <div><span>Public key</span><b>${paystack.publicKeyConfigured ? 'Saved' : '—'}</b></div>
      </div>
      <p class="note-block">${esc(data.nextStep ?? '')}</p>
      <div class="row">
        <button type="button" class="btn line sm" data-act="owner-mpesa-test">Run connection check</button>
      </div>
    </section>

    <form class="panel stack" data-form="mpesa" novalidate style="align-items:stretch">
      <h2>M-Pesa payment settings</h2>
      <div class="form-grid">
        ${field('k-till', 'Till number (Buy Goods)', {
          value: data.till ?? '',
          hint: 'e.g. 5432100',
          attrs: 'inputmode="numeric" maxlength="20"',
        })}
        ${field('k-paybill', 'Paybill number', {
          value: data.paybill ?? '',
          hint: 'e.g. 247247',
          attrs: 'inputmode="numeric" maxlength="20"',
        })}
        ${field('k-account', 'Paybill account / reference', {
          value: data.account ?? '',
          hint: 'e.g. your shop number',
          attrs: 'maxlength="40"',
        })}
        ${field('k-pk', 'Paystack public key (optional)', {
          value: data.publicKey ?? '',
          hint: 'pk_live_… or pk_test_…',
          attrs: 'autocapitalize="none" spellcheck="false" maxlength="120"',
        })}
        ${field('k-instructions', 'Payment instructions shown to customers', {
          value: data.instructions ?? '',
          area: true,
          cls: 'full',
          hint: 'e.g. Pay to Till 5432100 and send the code on WhatsApp',
          attrs: 'maxlength="400"',
        })}
      </div>
      <label class="check"><input type="checkbox" data-bind="k-offline" ${data.offline ? 'checked' : ''} data-check="offline"> Allow staff to record verified M-Pesa receipts</label>
      <div class="row">
        <button class="btn go sm">Save M-Pesa settings</button>
        <span class="muted small">Till, Paybill and instructions are stored in D1. They are never exposed to staff or customers.</span>
      </div>
    </form>

    <section class="panel">
      <h2>Automated STK push</h2>
      <p class="small">
        Customers can pay straight from the order tracker. That needs the
        <b>Paystack secret key</b>, which is a deployment secret — it is never
        stored in the database and never leaves the server.
      </p>
      <ol class="steps">
        <li>Cloudflare Pages → your project → <b>Settings → Environment variables</b>: add <code>PAYSTACK_SECRET_KEY</code> (production + preview), or add it to <code>.dev.vars</code> locally.</li>
        <li>Paystack dashboard → <b>Settings → API Keys &amp; Webhooks</b>: set the webhook URL to <code>${esc(paystack.webhookUrl ?? '/api/webhooks/paystack')}</code>.</li>
        <li>Redeploy. This page will flip to <b>M-Pesa active</b> automatically.</li>
      </ol>
      <p class="muted small">Secret detected on this deployment: <b>${paystack.secretInEnv ? 'yes' : 'no'}</b>. Webhook URL: <code>${esc(paystack.webhookUrl ?? '')}</code>.</p>
    </section>
  </div>`;
}

export function ownerStaffDialog(account) {
  const isAdmin = account.accountRole === 'admin';
  return `<div class="order-detail">
    <header class="order-detail-head">
      <div><h2>Edit ${esc(account.name)}</h2><p class="muted small">@${esc(account.username ?? account.id)}</p></div>
      <button class="icon" data-act="close" aria-label="Close">${icon('close')}</button>
    </header>
    <form class="stack" data-form="staffedit" data-id="${esc(account.id)}" novalidate style="align-items:stretch">
      ${field('se-name', 'Full name', { value: account.name })}
      ${field('se-username', 'Username', {
        value: account.username ?? account.id,
        attrs: 'autocapitalize="none" spellcheck="false" maxlength="32"',
      })}
      ${field('se-role', 'Account type', {
        value: isAdmin ? 'admin' : 'staff',
        options: [
          ['staff', 'Staff — order desk'],
          ['admin', 'Administrator — full access'],
        ],
      })}
      <p class="muted small">Passwords are never shown. Use “Reset password” to issue a new one.</p>
      <div class="row">
        <button class="btn go sm">Save account</button>
        ${btn('close', 'Cancel', 'line sm')}
      </div>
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
      <h2>Storefront contact</h2>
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
      </div>
      ${field('k-delivery-note', 'Footer delivery note', {
        value: settings.deliveryNote ?? state.boot?.settings?.deliveryNote ?? '',
        attrs: 'maxlength="180"',
      })}
      <button class="btn go sm">Save contact details</button>
      <p class="muted small">M-Pesa Till, Paybill and payment instructions now live in the
        <a class="link" href="/admin/mpesa">M-Pesa</a> section.</p>
    </form>

    <form class="panel stack" data-form="deliverytimes" novalidate style="align-items:stretch">
      <h2>Order timing &amp; overdue</h2>
      <p class="muted small">Every new order gets an expected time from these minutes. Orders past it are highlighted as overdue on the staff and admin dashboards.</p>
      <div class="form-grid">
        ${field('k-expected', 'Expected turnaround (minutes)', {
          type: 'number',
          value: settings.expectedMinutes ?? 90,
          attrs: 'min="15" max="1440" step="5"',
        })}
        ${field('k-overdue', 'Overdue alert after (minutes)', {
          type: 'number',
          value: settings.overdueMinutes ?? 60,
          attrs: 'min="15" max="1440" step="5"',
        })}
      </div>
      <button class="btn go sm">Save timing</button>
    </form>

    <div class="stack" style="align-items:stretch">
      <section class="panel stack" style="align-items:stretch">
        <h2>Administrator security</h2>
        <p class="muted small">You are signed in as <b>${esc(state.ownerName ?? 'Administrator')}</b>. Change your own password from
          <a class="link" href="/admin/team">Staff accounts → Reset password</a>. Disabling an account or resetting its password ends its sessions immediately.</p>
        <p class="muted small err">If you have not changed the default <code>admin</code> / <code>0000</code> password yet, reset it now — the default is published in the README.</p>
        <div class="row">
          <span class="badge ${setup.sessionSecretConfigured ? 'ok' : 'bad'}">Session secret ${setup.sessionSecretConfigured ? 'set' : 'missing'}</span>
          <span class="badge">Env: ${esc(setup.environment ?? 'production')}</span>
          <span class="badge ${live ? 'ok' : 'warn'}">${live ? `Paystack ${esc(setup.paystackMode ?? 'live')}` : 'Paystack not configured'}</span>
        </div>
      </section>

      <section class="panel stack" style="align-items:stretch">
        <h2>Operational readiness &amp; backups</h2>
        <p class="muted small">Download a sanitized JSON snapshot of products, areas, coupons, settings, orders, reviews, leads and audit history (secrets and password hashes are never exported).</p>
        <div class="row" style="flex-wrap:wrap">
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
