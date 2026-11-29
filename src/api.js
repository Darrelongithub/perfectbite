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
export const setUnauthorizedHandler = (fn) => {
  onUnauthorized = fn;
};

async function request(method, path, body, opts = {}) {
  const init = {
    method,
    credentials: 'same-origin',
    headers: { accept: opts.accept || 'application/json' },
    cache: 'no-store',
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
  if (opts.rawText || type.includes('text/csv')) {
    data = await res.text();
  } else if (type.includes('application/json')) {
    data = await res.json().catch(() => null);
  } else {
    data = await res.text().catch(() => null);
  }

  if (!res.ok || (data && typeof data === 'object' && data.ok === false)) {
    throw new ApiError(
      data?.error ?? `Request failed (${res.status}).`,
      res.status,
      data?.code ?? 'error',
      data?.fields,
    );
  }
  return data;
}

const get = (path, opts) => request('GET', path, undefined, opts);
const post = (path, body, opts) => request('POST', path, body ?? {}, opts);
const put = (path, body, opts) => request('PUT', path, body ?? {}, opts);
const del = (path, body, opts) => request('DELETE', path, body, opts);

function withCapability(path, capability) {
  if (capability?.token) {
    return `${path}${path.includes('?') ? '&' : '?'}t=${encodeURIComponent(capability.token)}`;
  }
  if (capability?.phone) {
    return `${path}${path.includes('?') ? '&' : '?'}phone=${encodeURIComponent(capability.phone)}`;
  }
  return path;
}

function capHeaders(capability) {
  return capability?.token ? { 'x-tracking-token': capability.token } : undefined;
}

function qs(params = {}) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export const api = {
  /* Public */
  bootstrap: () => get('/api/bootstrap'),
  products: () => get('/api/products'),
  areas: () => get('/api/areas'),
  createOrder: (payload, requestId) => post('/api/orders', { ...payload, requestId }),
  lookupOrder: (orderId, phone) => post('/api/orders/lookup', { orderId, phone }),

  /* Order tracker */
  getOrder: (id, capability) =>
    get(withCapability(`/api/orders/${encodeURIComponent(id)}`, capability), {
      headers: capHeaders(capability),
    }),
  sendPrompt: (id, capability) =>
    post(withCapability(`/api/orders/${encodeURIComponent(id)}/prompt`, capability), undefined, {
      headers: capHeaders(capability),
    }),
  pay: (id, capability) =>
    post(withCapability(`/api/orders/${encodeURIComponent(id)}/pay`, capability), undefined, {
      headers: capHeaders(capability),
    }),
  payOtp: (id, capability, otp, reference) =>
    post(
      withCapability(`/api/orders/${encodeURIComponent(id)}/pay/otp`, capability),
      { otp, reference },
      { headers: capHeaders(capability) },
    ),
  payVerify: (id, capability, reference) =>
    post(
      withCapability(`/api/orders/${encodeURIComponent(id)}/pay/verify`, capability),
      { reference },
      { headers: capHeaders(capability) },
    ),
  claimReceipt: (id, capability, receipt) =>
    post(
      withCapability(`/api/orders/${encodeURIComponent(id)}/claim-receipt`, capability),
      { receipt },
      { headers: capHeaders(capability) },
    ),

  /* Unified owner / staff sign-in */
  authLogin: (username, password) =>
    post('/api/auth/login', { username, password }, { redirectOn401: false }),
  authSession: () => get('/api/auth/session', { redirectOn401: false }),
  authLogout: () => post('/api/auth/logout', undefined, { redirectOn401: false }),

  /* Staff order desk */
  staffBoard: (since) => get(`/api/staff/board?since=${since}`, { redirectOn401: false }),
  staffOrder: (id) => get(`/api/staff/orders/${encodeURIComponent(id)}`, { redirectOn401: false }),
  staffSetStatus: (id, status, extra = {}) =>
    post(`/api/staff/orders/${encodeURIComponent(id)}/status`, { status, ...extra }),
  staffAdvance: (id, to, extra = {}) =>
    post(`/api/staff/orders/${encodeURIComponent(id)}/advance`, { to, ...extra }),
  staffReceipt: (id, receipt) =>
    post(`/api/staff/orders/${encodeURIComponent(id)}/receipt`, { receipt }),

  /* Owner admin */
  adminOverview: () => get('/api/admin/overview', { redirectOn401: false }),

  adminProducts: () => get('/api/admin/products'),
  adminSaveProduct: (id, data) =>
    id
      ? put(`/api/admin/products/${encodeURIComponent(id)}`, data)
      : post('/api/admin/products', data),
  adminDeleteProduct: (id) => del(`/api/admin/products/${encodeURIComponent(id)}`),
  adminStock: (id, stock) => post(`/api/admin/products/${encodeURIComponent(id)}/stock`, { stock }),
  adminUploadMedia: (dataUrl, productId) => post('/api/admin/media', { dataUrl, productId }),

  adminAreas: () => get('/api/admin/areas'),
  adminCreateArea: (name, fee, kind) => post('/api/admin/areas', { name, fee, kind }),
  adminUpdateArea: (id, feeOrData) =>
    put(`/api/admin/areas/${id}`, typeof feeOrData === 'object' ? feeOrData : { fee: feeOrData }),
  adminDeleteArea: (id) => del(`/api/admin/areas/${id}`),

  adminStaff: () => get('/api/admin/staff'),
  adminCreateStaff: (data) => post('/api/admin/staff', data),
  adminUpdateStaff: (id, data) => put(`/api/admin/staff/${encodeURIComponent(id)}`, data),
  adminRevokeStaff: (id) => del(`/api/admin/staff/${encodeURIComponent(id)}`),

  adminSettings: () => get('/api/admin/settings'),
  adminSaveSettings: (data) => put('/api/admin/settings', data),
  adminMpesa: () => get('/api/admin/mpesa'),
  adminMpesaTest: () => post('/api/admin/mpesa/test'),
  adminPricing: () => get('/api/admin/pricing'),
  adminSavePricing: (data) => put('/api/admin/pricing', data),

  adminOrders: (params = {}) =>
    get(`/api/admin/orders${typeof params === 'object' ? qs(params) : qs({ status: params })}`),
  adminOrderDetail: (id) => get(`/api/admin/orders/${encodeURIComponent(id)}`),
  adminOrderAdvance: (id, payload = {}) =>
    post(`/api/admin/orders/${encodeURIComponent(id)}/advance`, payload),
  adminSetOrderStatus: (id, status, extra = {}) =>
    post(`/api/admin/orders/${encodeURIComponent(id)}/status`, { status, ...extra }),
  adminOrderReceipt: (id, receipt) =>
    post(`/api/admin/orders/${encodeURIComponent(id)}/receipt`, { receipt }),
  adminOrderCancel: (id, reason) =>
    post(`/api/admin/orders/${encodeURIComponent(id)}/cancel`, { reason }),
  adminOrderRefund: (id, data) =>
    post(`/api/admin/orders/${encodeURIComponent(id)}/refund`, data),
  adminOrderNote: (id, note) =>
    post(`/api/admin/orders/${encodeURIComponent(id)}/note`, { note }),
  adminOrdersCSV: (params = {}) => get(`/api/admin/orders.csv${qs(params)}`),

  adminAudit: (params = {}) => get(`/api/admin/audit${qs(params)}`),
  adminBackupJSON: () => get('/api/admin/backup', { rawText: true }),
};

/** Trigger a browser download for a text body (CSV / JSON export). */
export function download(name, text, mime = 'text/csv') {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
