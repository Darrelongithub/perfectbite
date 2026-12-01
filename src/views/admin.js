/**
 * Owner panels. Pure functions of the payloads returned by `/api/admin/*`.
 *
 * Sections:
 *   - Overview (`ownerToday`)
 *   - Orders (`ownerOrders`, `ownerOrderDetailDialog`)
 *   - Menu & stock (`ownerMenu`)
 *   - Pricing & delivery (`ownerPricing`)
 *   - Staff accounts (`ownerTeam`, `ownerStaffDialog`)
 *   - M-Pesa (`ownerMpesa`)
 *   - Audit log (`ownerAudit`)
 *   - Settings (`ownerSettings`)
 */
import { state, ksh, clock, since } from '../store.js';
import { esc, icon, btn, field, productImage } from '../ui.js';
import { PACK } from '../seo-copy.js';

const toggle = (act, arg, on, yes, no, label) =>
  `<button type="button" class="switch" data-act="${act}" data-arg="${esc(arg)}" aria-pressed="${on}" aria-label="${esc(
    label,
  )}: ${on ? yes : no}">${on ? yes : no}</button>`;

const fmtDate = (t) =>
  t ? new Date(t).toLocaleDateString('en-KE', { day: 'numeric', month: 'short', year: 'numeric' }) : '';

/* -------------------------------------------------------------------------- */
/* Readiness: owner configuration vs deployment problems                       */
/* -------------------------------------------------------------------------- */

/**
 * Turns the `/api/admin/*` readiness payload into an actionable panel.
 *
 * `kind` is the whole point: `owner-config` issues are things the owner fills
 * in on this dashboard (M-Pesa details, support contact), while `deployment`
 * issues are engineering problems (missing SESSION_SECRET, test Paystack key in
 * production). Missing/hostile payloads render nothing instead of throwing.
 */
export function readinessPanel(readiness) {
  if (!readiness || typeof readiness !== 'object') return '';
  const issues = Array.isArray(readiness.issues) ? readiness.issues : [];
  const usable = issues.filter((i) => i && typeof i.message === 'string');
  const blocking = usable.filter((i) => i.severity === 'blocking');
  const warnings = usable.filter((i) => i.severity !== 'blocking');

  const row = (i) => `<li style="margin-bottom:10px">
      <span class="badge ${i.kind === 'deployment' ? 'bad' : 'warn'}">${
        i.kind === 'deployment' ? 'Deployment' : 'Owner setup'
      }</span>
      <div style="margin-top:6px">${esc(i.message)}</div>
      ${i.action ? `<div class="small muted" style="margin-top:4px"><b>Fix:</b> ${esc(i.action)}</div>` : ''}
    </li>`;

  if (!usable.length) {
    return `<div class="note-block" style="margin-bottom:20px">
      <b>Payments and contact are configured.</b>
      <span class="small"> Customers can pay and reach you from every page.</span>
    </div>`;
  }

  return `
  ${blocking.length ? `<div class="err-block" role="alert" style="margin-bottom:20px">
      <b>Customers cannot complete an order yet — ${blocking.length} setup step${blocking.length === 1 ? '' : 's'} left</b>
      <ul style="margin:10px 0 0;padding-left:18px">${blocking.map(row).join('')}</ul>
    </div>` : ''}
  ${warnings.length ? `<div class="note-block" style="margin-bottom:20px">
      <b>Worth fixing${blocking.length ? ' next' : ''}</b>
      <ul style="margin:10px 0 0;padding-left:18px">${warnings.map(row).join('')}</ul>
    </div>` : ''}`;
}

/* -------------------------------------------------------------------------- */
/* Overview                                                                   */
/* -------------------------------------------------------------------------- */
export function ownerToday(data = {}) {
  const s = data.stats ?? {
    ordersToday: 0,
    revenueToday: 0,
    revenueWeek: 0,
    avgToReadyMin: 0,
    openOrders: 0,
    deliveredToday: 0,
  };
  const stuck = data.stuckOrders ?? [];
  const expectedMinutes = data.expectedMinutes ?? 90;
  const max = Math.max(1, ...(data.estates ?? []).map((e) => e.count));
  const flavourMax = Math.max(1, ...(data.flavours ?? []).map((f) => f.packs));

  return `
  ${readinessPanel(data.readiness)}
  ${
    stuck.length
      ? `<div class="err-block" role="alert" style="margin-bottom:20px">
           <b>Attention: ${stuck.length} open order${stuck.length === 1 ? ' is' : 's are'} past the ${expectedMinutes}-minute target</b>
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
      [s.deliveredToday ?? 0, 'Delivered today'],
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
        <a class="btn line sm" href="/admin/orders">Manage all orders →</a>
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
      <div style="margin-top:14px"><a class="btn line sm" href="/admin/audit">Full audit log →</a></div>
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
          hint: 'PB-1001, name, phone, area, receipt…',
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
    </p>

    <div class="panel">
      <h3 style="font-size:19px;margin-bottom:8px">Items &amp; totals</h3>
      <ul style="padding-left:18px" class="small">
        ${items.map((i) => `<li>${i.qty} × ${esc(i.name)} (${ksh(i.price)})${i.note ? ` — <em>${esc(i.note)}</em>` : ''}</li>`).join('')}
      </ul>
      <p class="small" style="margin-top:8px">
        Subtotal ${ksh(raw.subtotal)} · Delivery ${ksh(raw.fee)} ·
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

  return `<div class="grid2">
    <section class="panel">
      <div class="row between" style="margin-bottom:8px;flex-wrap:wrap;gap:8px">
        <h2 style="margin:0">Menu items (${products.length})</h2>
        <a class="link small" href="/admin/pricing">Manage pack prices →</a>
      </div>
      <p class="muted small" style="margin-bottom:14px">Edit names, descriptions, photos, sort order and daily availability. Pack prices are managed in <a class="link" href="/admin/pricing">Pricing &amp; delivery</a>.</p>
      ${products
        .map(
          (p) => `<form class="edit" data-form="product" data-id="${esc(p.id)}" novalidate>
            ${productImage(p.img, '', 'width="84" height="84"')}
            <div class="stack" style="align-items:stretch">
              <div class="row between" style="flex-wrap:wrap;gap:8px">
                <span class="badge">${ksh(p.price)} · ${PACK.weightLabel}</span>
                <a class="link small" href="/admin/pricing">Change price →</a>
              </div>
              <div class="form-grid">
                ${field(`pn-${p.id}`, 'Full name', { value: p.name })}
                ${field(`ps-${p.id}`, 'Short label', { value: p.short })}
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
      <form class="panel stack" data-form="newproduct" novalidate style="align-items:stretch">
        <h2>Add a product</h2>
        <div class="form-grid">
          ${field('np-name', 'Full name')}
          ${field('np-short', 'Short label', { hint: 'e.g. Garlic Herb' })}
          ${field('np-price', 'Starting price in KSh', { type: 'number', attrs: 'min="1" step="1"' })}
        </div>
        ${field('np-desc', 'Description', { area: true })}
        <button class="btn go sm">Add product</button>
        <p class="muted small">Upload its photo right after saving. Uses a default pack photo until replaced.</p>
      </form>
    </div>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Pricing & delivery — single control surface for prices and zones           */
/* -------------------------------------------------------------------------- */
export function ownerPricing(data = {}) {
  const products = data.products ?? [];
  const areas = data.areas ?? [];
  const tokens = data.tokens ?? {};
  const rider = areas.filter((a) => a.kind !== 'pickup');
  const pickup = areas.filter((a) => a.kind === 'pickup');

  const feeRow = (a) => `<div class="price-row">
      <span>
        <b>${esc(a.name)}</b>
        <small class="muted">${a.kind === 'pickup' ? 'Pickup Mtaani point' : 'Nairobi rider zone'}${
          a.active === 0 ? ' · paused' : ''
        }</small>
      </span>
      <span class="row" style="gap:8px;flex-wrap:wrap;justify-content:flex-end">
        <span class="price-input">
          <span class="muted small">KSh</span>
          <input type="number" inputmode="numeric" min="0" step="1" data-bind="fee-${a.id}" value="${Number(a.fee)}" aria-label="${esc(a.name)} delivery fee">
        </span>
        ${toggle('owner-area-active', String(a.id), a.active !== 0, 'Active', 'Paused', a.name)}
        ${btn('owner-delete-area', 'Remove', 'line sm', String(a.id), areas.length < 2 ? 'disabled' : '')}
      </span>
    </div>`;

  return `<div class="dash-section">
    <section class="panel">
      <div class="row between" style="flex-wrap:wrap;gap:10px;margin-bottom:6px">
        <div>
          <h2 style="margin:0">Pricing &amp; delivery</h2>
          <p class="muted small">One save updates the menu, delivery fees, checkout and every new order. Orders already placed keep the prices recorded when they were placed.</p>
        </div>
        <span class="badge ok">Live source · ${esc(data.source ?? 'D1')}</span>
      </div>
      <div class="kv-grid">
        <div><span>Menu range</span><b>${tokens.priceFrom ? `${esc(tokens.priceFrom)}${tokens.priceTo && tokens.priceTo !== tokens.priceFrom ? ` – ${esc(tokens.priceTo)}` : ''}` : '—'}</b></div>
        <div><span>Delivery from</span><b>${esc(tokens.deliveryFrom ?? '—')}</b></div>
        <div><span>Delivery up to</span><b>${esc(tokens.deliveryTo || '—')}</b></div>
        <div><span>Pickup Mtaani</span><b>${esc(tokens.pickupFee || '—')}</b></div>
      </div>
    </section>

    <form data-form="pricing" novalidate class="dash-section">
      <section class="panel">
        <div class="row between" style="margin-bottom:6px">
          <h2 style="margin:0">Pack prices</h2>
          <a class="link small" href="/admin/menu">Descriptions, photos &amp; stock →</a>
        </div>
        <p class="muted small">The exact <code>products.price</code> charged at checkout. Changing a price here updates the storefront immediately.</p>
        ${
          products
            .map(
              (p) => `<div class="price-row">
                <span>
                  <b>${esc(p.name)}</b>
                  <small class="muted">${esc(p.short)} · ${p.stock === 1 ? 'In stock' : 'Sold out'}</small>
                </span>
                <span class="price-input">
                  <span class="muted small">KSh</span>
                  <input type="number" inputmode="numeric" min="1" step="1" data-bind="price-${esc(p.id)}" value="${Number(p.price)}" aria-label="${esc(p.name)} price">
                </span>
              </div>`,
            )
            .join('') || '<p class="muted">No products yet.</p>'
        }
      </section>

      <section class="panel">
        <h2 style="margin:0 0 6px">Delivery &amp; Pickup Mtaani fees (${areas.length})</h2>
        <p class="muted small">Each active zone appears in the checkout dropdown with the fee entered here.</p>
        ${rider.map(feeRow).join('') || '<p class="muted">No delivery zones.</p>'}
        ${pickup.length ? `<h3 class="price-sub">Pickup Mtaani</h3>${pickup.map(feeRow).join('')}` : ''}
      </section>

      <div class="pricing-save">
        <div>
          <b>Save all prices &amp; fees</b>
          <p class="muted small">Validated on the server, written in one transaction and logged in the audit trail.</p>
        </div>
        <button class="btn go">Save pricing</button>
      </div>
    </form>

    <form class="panel stack" data-form="newarea" novalidate style="align-items:stretch">
      <h2 style="margin:0">Add a delivery zone or Pickup Mtaani point</h2>
      <div class="form-grid">
        ${field('na-name', 'Estate or Pickup point name', { hint: 'e.g. Ridgeways' })}
        ${field('na-fee', 'Fee in KSh', { type: 'number', attrs: 'min="0" step="1"' })}
        ${field('na-kind', 'Zone type', {
          options: [
            ['rider', 'Doorstep rider delivery'],
            ['pickup', 'Pickup Mtaani point'],
          ],
        })}
      </div>
      <div><button class="btn line sm">Add zone</button></div>
    </form>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Staff & Administrator accounts                                             */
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
      ${team.map(row).join('') || '<p class="muted">No staff accounts yet. Create one below.</p>'}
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
        hint: 'Staff: 4–64 chars · Administrator: 8–64 chars',
        attrs: 'autocomplete="new-password" maxlength="64"',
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
/* M-Pesa                                                                     */
/* -------------------------------------------------------------------------- */
export function ownerMpesa(data = {}) {
  const st = data.status ?? {};
  const paystack = data.paystack ?? {};
  const stateCls =
    st.state === 'active' ? 'ok' : st.state === 'manual' ? 'warn' : st.state === 'receipts' ? 'warn' : 'bad';
  const stateLabel =
    st.state === 'active'
      ? 'M-Pesa active'
      : st.state === 'manual'
        ? 'Manual M-Pesa'
        : st.state === 'receipts'
          ? 'Receipts only'
          : 'Awaiting setup';

  return `<div class="dash-section">
    ${readinessPanel(Array.isArray(data.issues) ? { issues: data.issues } : null)}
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
        <div><span>Pochi la Biashara</span><b>${data.pochi ? esc(data.pochi) : '—'}</b></div>
        <div><span>Till</span><b>${data.till ? esc(data.till) : '—'}</b></div>
        <div><span>Paybill</span><b>${data.paybill ? esc(data.paybill) : '—'}</b></div>
        <div><span>Account</span><b>${data.account ? esc(data.account) : '—'}</b></div>
        <div><span>Help line</span><b>${data.helpPhone ? esc(data.helpPhone) : data.contactConfigured ? '— (falls back to storefront phone)' : '— no support contact configured'}</b></div>
        <div><span>Staff receipt entry</span><b>${data.offline ? 'Allowed' : 'Off'}</b></div>
        <div><span>Public key</span><b>${paystack.publicKeyConfigured ? 'Saved' : '—'}</b></div>
      </div>
      <p class="note-block">${esc(data.nextStep ?? '')}</p>
      <div class="row">
        <button type="button" class="btn line sm" data-act="owner-mpesa-test">Run connection check</button>
      </div>
    </section>

    <form class="panel stack" data-form="mpesa" novalidate style="align-items:stretch">
      <h2>Lipa na M-Pesa (shown to customers)</h2>
      <p class="small">These options appear on the order tracker the moment the M-Pesa prompt fails or is skipped. If the customer pays this way, they paste the M-Pesa confirmation code on the tracker, and it shows up here as a claim for you to verify against your M-Pesa messages before releasing the pack.</p>
      <div class="form-grid">
        ${field('k-pochi', 'Pochi la Biashara number', {
          type: 'tel',
          value: data.pochi ?? '',
          hint: '07XX XXX XXX — customers choose “Pochi la Biashara” in Lipa na M-Pesa',
          attrs: 'inputmode="tel" maxlength="15"',
        })}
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
          hint: 'e.g. Perfect Bite',
          attrs: 'maxlength="40"',
        })}
        ${field('k-help', 'Help line for delayed M-Pesa confirmations', {
          type: 'tel',
          value: data.helpPhone ?? '',
          hint: 'Shown to customers waiting for the M-Pesa SMS — e.g. 07XX XXX XXX. Blank = storefront phone / WhatsApp',
          attrs: 'inputmode="tel" maxlength="15"',
          cls: 'full',
        })}
        ${field('k-pk', 'Paystack public key (optional)', {
          value: data.publicKey ?? '',
          hint: 'pk_live_… or pk_test_…',
          attrs: 'autocapitalize="none" spellcheck="false" maxlength="120"',
        })}
        ${field('k-instructions', 'Extra payment instructions (optional)', {
          value: data.instructions ?? '',
          area: true,
          cls: 'full',
          hint: 'e.g. Include your order number (PB-…) in the M-Pesa message, or “Pay exact amount”',
          attrs: 'maxlength="400"',
        })}
      </div>
      <label class="check"><input type="checkbox" data-bind="k-offline" ${data.offline ? 'checked' : ''} data-check="offline"> Allow staff to record verified M-Pesa receipts</label>
      <div class="row">
        <button class="btn go sm">Save M-Pesa settings</button>
      </div>
    </form>

    <section class="panel">
      <h2>Automated STK push</h2>
      <p class="small">
        Customers can pay straight from the order tracker when <code>PAYSTACK_SECRET_KEY</code> is configured as a Cloudflare Pages secret. It is never stored in the database and never leaves the server.
      </p>
      <ol class="steps">
        <li>Cloudflare Pages → <b>Settings → Environment variables</b>: add <code>PAYSTACK_SECRET_KEY</code> (or set it in <code>.dev.vars</code> locally).</li>
        <li>Paystack dashboard → <b>Settings → API Keys &amp; Webhooks</b>: set the webhook URL to <code>${esc(paystack.webhookUrl ?? '/api/webhooks/paystack')}</code>.</li>
        <li>Redeploy. This page will switch to <b>M-Pesa active</b> automatically.</li>
      </ol>
      <p class="muted small">Secret detected on this deployment: <b>${paystack.secretInEnv ? 'yes' : 'no'}</b>.</p>
    </section>
  </div>`;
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
        hint: 'PB-1001, order.paid, staff…',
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
  const contact = settings.contact ?? {};
  const mpesa = settings.mpesa ?? {};

  return `
  ${readinessPanel(settings.readiness)}
  <div class="grid2">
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
      ${
        contact.configured
          ? `<p class="small">Customers see:
              ${contact.whatsappLink ? `<a class="link" href="${esc(contact.whatsappLink)}" target="_blank" rel="noopener">WhatsApp ${esc(contact.whatsapp)}</a>` : 'no WhatsApp'}
              ${contact.phoneLink ? ` · <a class="link" href="${esc(contact.phoneLink)}">Call ${esc(contact.phone)}</a>` : ''}
              ${contact.helpLink && contact.helpPhone !== contact.phone ? ` · <a class="link" href="${esc(contact.helpLink)}">Help line ${esc(contact.helpPhone)}</a>` : ''}
             </p>`
          : `<p class="err-block small">No usable support contact yet — the footer, /contact page and the tracker help button stay empty, and a customer with a payment problem has no way to reach you.</p>`
      }
      <p class="muted small">Pochi la Biashara, Till, Paybill, the customer help line and payment instructions live in the
        <a class="link" href="/admin/mpesa">M-Pesa</a> section.</p>
    </form>

    <form class="panel stack" data-form="deliverytimes" novalidate style="align-items:stretch">
      <h2>Order turnaround target</h2>
      <p class="muted small">Every new order gets an expected completion time based on this target. Open orders past this target are highlighted as overdue on both the staff order desk and the owner overview.</p>
      ${field('k-expected', 'Expected turnaround (minutes)', {
        type: 'number',
        value: settings.expectedMinutes ?? 90,
        attrs: 'min="15" max="1440" step="5"',
      })}
      <button class="btn go sm">Save turnaround target</button>
    </form>

    <section class="panel stack" style="align-items:stretch">
      <h2>Deployment status</h2>
      <p class="muted small">You are signed in as <b>${esc(state.ownerName ?? 'Administrator')}</b>. Change your own password from
        <a class="link" href="/admin/team">Staff accounts → Reset password</a>. Disabling an account or resetting its password ends its sessions immediately.</p>
      <div class="row">
        <span class="badge ${setup.sessionSecretConfigured ? 'ok' : 'bad'}">Session secret ${setup.sessionSecretConfigured ? 'set' : 'missing'}</span>
        <span class="badge">Env: ${esc(setup.environment ?? 'production')}</span>
        <span class="badge ${live ? 'ok' : 'warn'}">${live ? `Paystack ${esc(setup.paystackMode ?? 'live')}` : 'Paystack not configured'}</span>
        <span class="badge ${mpesa.customerCanPay ? 'ok' : 'bad'}">${mpesa.customerCanPay ? 'Customers can pay' : 'Customers cannot pay'}</span>
      </div>
      <p class="muted small">Public origin used for links, canonical URLs and the Paystack webhook:
        <code>${esc(setup.siteUrl ?? '')}</code>. Change it with <code>SITE_URL</code> and redeploy.</p>
    </section>

    <section class="panel stack" style="align-items:stretch">
      <h2>Database backup</h2>
      <p class="muted small">Download a sanitized JSON snapshot of products, delivery zones, accounts, settings, orders and audit history (secrets and password hashes are never exported).</p>
      <div class="row">
        ${btn('owner-backup-json', 'Download D1 backup (JSON)', 'line sm')}
      </div>
      ${data?.stats ? `<p class="muted small">Open orders right now: <b>${data.stats.openOrders}</b></p>` : ''}
    </section>
  </div>`;
}

export { icon };
