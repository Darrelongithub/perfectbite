/**
 * The only place the browser talks to the server.
 * Every call is same-origin, credentials-included, JSON in / JSON out.
 */

export class ApiError extends Error {
  constructor(message, status, code, fields) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields ?? {};
  }
}

let onUnauthorized = () => {};
export const setUnauthorizedHandler = fn => {
  onUnauthorized = fn;
};

async function request(method, path, body, opts = {}) {
  const init = {
    method,
    credentials: 'same-origin',
    headers: { accept: 'application/json' },
    cache: 'no-store'
  };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  if (opts.headers) Object.assign(init.headers, opts.headers);

  let res;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError('You look offline. Check your connection and try again.', 0, 'offline');
  }

  if (res.status === 401 && opts.redirectOn401 !== false) onUnauthorized(path);

  let data = null;
  const type = res.headers.get('content-type') ?? '';
  if (type.includes('application/json')) data = await res.json().catch(() => null);
  else if (type.includes('text/csv')) data = await res.text();

  if (!res.ok || (data && data.ok === false)) {
    throw new ApiError(
      data?.error ?? `Request failed (${res.status}).`,
      res.status,
      data?.code ?? 'error',
      data?.fields
    );
  }
  return data;
}

const get = (path, opts) => request('GET', path, undefined, opts);
const post = (path, body, opts) => request('POST', path, body ?? {}, opts);
const put = (path, body, opts) => request('PUT', path, body ?? {}, opts);
const del = (path, body, opts) => request('DELETE', path, body, opts);

/* -------------------------------------------------------------------------- */
/* Public                                                                     */
/* -------------------------------------------------------------------------- */
export const api = {
  bootstrap: () => get('/api/bootstrap'),
  products: () => get('/api/products'),
  areas: () => get('/api/areas'),

  verifyCoupon: (code, items) => post('/api/coupons/verify', { code, items }),
  createOrder: (payload, requestId) => post('/api/orders', { ...payload, requestId }),
  lookupOrder: (orderId, phone) => post('/api/orders/lookup', { orderId, phone }),
  lead: (phone, meat) => post('/api/leads', { phone, meat }),

  getOrder: (id, capability) => {
    const q = capability?.token
      ? `?t=${encodeURIComponent(capability.token)}`
      : capability?.phone
        ? `?phone=${encodeURIComponent(capability.phone)}`
        : '';
    return get(`/api/orders/${encodeURIComponent(id)}${q}`, { headers: capability?.token ? { 'x-tracking-token': capability.token } : undefined });
  },
  sendPrompt: (id, capability) => post(withCapability(`/api/orders/${encodeURIComponent(id)}/prompt`, capability)),
  pay: (id, capability) => post(withCapability(`/api/orders/${encodeURIComponent(id)}/pay`, capability)),
  payVerify: (id, capability, reference) =>
    post(withCapability(`/api/orders/${encodeURIComponent(id)}/pay/verify`, capability), { reference }),
  demoApprove: (id, capability) => post(withCapability(`/api/orders/${encodeURIComponent(id)}/approve`, capability)),

  /**
   * A review is submitted with the same capability that opens the tracker, so
   * the server can prove the reviewer received the order.
   */
  reviewOrder: (id, capability, payload) =>
    post(withCapability(`/api/orders/${encodeURIComponent(id)}/review`, capability), payload),

  demoReset: () => post('/api/demo/reset'),

  /* owner: reviews + traction */
  adminReviews: () => get('/api/admin/reviews'),
  adminReviewModerate: (id, action) => post(`/api/admin/reviews/${encodeURIComponent(id)}?action=${encodeURIComponent(action)}`),
  adminTraction: (days = 30) => get(`/api/admin/traction?days=${days}`),

  /* staff */
  staffSession: () => get('/api/staff/session', { redirectOn401: false }),
  staffRoster: () => get('/api/staff/roster'),
  staffLogin: (staffId, pin) => post('/api/staff/login', { staffId, pin }, { redirectOn401: false }),
  staffLogout: () => post('/api/staff/logout'),
  staffBoard: since => get(`/api/staff/board?since=${since}`, { redirectOn401: false }),
  staffAdvance: (id, to, extra = {}) => post(`/api/staff/orders/${encodeURIComponent(id)}/advance`, { to, ...extra }),
  staffReceipt: (id, receipt) => post(`/api/staff/orders/${encodeURIComponent(id)}/receipt`, { receipt }),

  /* owner */
  adminSession: () => get('/api/admin/session', { redirectOn401: false }),
  adminLogin: pin => post('/api/admin/login', { pin }, { redirectOn401: false }),
  adminLogout: () => post('/api/admin/logout'),
  adminOverview: () => get('/api/admin/overview', { redirectOn401: false }),
  adminProducts: () => get('/api/admin/products'),
  adminSaveProduct: (id, data) => (id ? put(`/api/admin/products/${encodeURIComponent(id)}`, data) : post('/api/admin/products', data)),
  adminDeleteProduct: id => del(`/api/admin/products/${encodeURIComponent(id)}`),
  adminStock: (id, stock) => post(`/api/admin/products/${encodeURIComponent(id)}/stock`, { stock }),
  adminUploadMedia: (dataUrl, productId) => post('/api/admin/media', { dataUrl, productId }),
  adminMeat: (meat, live) => post('/api/admin/meats', { meat, live }),
  adminAreas: () => get('/api/admin/areas'),
  adminCreateArea: (name, fee, kind) => post('/api/admin/areas', { name, fee, kind }),
  adminUpdateArea: (id, fee) => put(`/api/admin/areas/${id}`, { fee }),
  adminDeleteArea: id => del(`/api/admin/areas/${id}`),
  adminCoupons: () => get('/api/admin/coupons'),
  adminCreateCoupon: (code, pct, maxUses) => post('/api/admin/coupons', { code, pct, maxUses }),
  adminUpdateCoupon: (id, data) => put(`/api/admin/coupons/${id}`, data),
  adminDeleteCoupon: id => del(`/api/admin/coupons/${id}`),
  adminStaff: () => get('/api/admin/staff'),
  adminCreateStaff: (name, role, pin) => post('/api/admin/staff', { name, role, pin }),
  adminUpdateStaff: (id, data) => put(`/api/admin/staff/${encodeURIComponent(id)}`, data),
  adminRevokeStaff: id => del(`/api/admin/staff/${encodeURIComponent(id)}`),
  adminSettings: () => get('/api/admin/settings'),
  adminSaveSettings: data => put('/api/admin/settings', data),
  adminOrders: status => get(`/api/admin/orders${status !== undefined && status !== '' ? `?status=${status}` : ''}`),
  adminOrdersCSV: () => get('/api/admin/leads.csv')
};

function withCapability(path, capability) {
  if (!capability?.token) return path;
  return `${path}?t=${encodeURIComponent(capability.token)}`;
}

/** Trigger a browser download for a text body (CSV export). */
export function download(name, text, mime = 'text/csv') {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
