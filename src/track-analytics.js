/**
 * Marketing plumbing: attribution capture, pixel events, WhatsApp sharing,
 * and cooking clip embeds.
 *
 * Design rules:
 *  1. Nothing here may break the shop. Every third-party call is wrapped in
 *     try/catch and every pixel is loaded defensively.
 *  2. No cookie is required for attribution. First-touch UTM parameters are
 *     stored in localStorage and attached to order creation.
 *  3. No pixel script is injected unless the owner configured an ID.
 *  4. Unpaid order placement (`OrderPlaced`) is NEVER reported as `Purchase`.
 *     `Purchase` / GA4 `purchase` fires ONLY after verified M-Pesa payment
 *     (`order.paid && order.receipt`), deduplicated by `order.id`.
 */

const KEY = 'pb254-source';
const PURCHASED_KEY = 'pb254-purchased-orders';
const MAX_AGE = 1000 * 60 * 60 * 24 * 30; // 30 days

const purchasedInMemory = new Set();

/* -------------------------------------------------------------------------- */
/* Attribution                                                                */
/* -------------------------------------------------------------------------- */

const readStore = () => {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (Date.now() - Number(parsed.at ?? 0) > MAX_AGE) return null;
    return parsed;
  } catch {
    return null;
  }
};

const writeStore = (source) => {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...source, at: Date.now() }));
  } catch {
    /* storage unavailable */
  }
};

export function classifyReferrer(referrer) {
  if (!referrer) return '';
  let host = '';
  try {
    host = new URL(referrer).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
  if (typeof location !== 'undefined' && location.hostname && location.hostname.endsWith(host)) {
    return '';
  }
  if (/google\./.test(host)) return 'google';
  if (/(instagram|ig\.me)/.test(host)) return 'ig_bio';
  if (/tiktok/.test(host)) return 'tiktok';
  if (/(whatsapp|wa\.me)/.test(host)) return 'whatsapp_share';
  if (/(facebook|fb\.)/.test(host)) return 'facebook';
  return 'referral';
}

export function captureSource() {
  const params = new URLSearchParams(location.search);
  const tagged = params.get('utm_source');
  const existing = readStore();

  if (existing?.utmSource && existing.utmSource !== 'direct') return existing;

  const referrer = classifyReferrer(document.referrer);
  const source = {
    utmSource: tagged || referrer || 'direct',
    utmMedium: params.get('utm_medium') || (referrer ? 'referral' : ''),
    utmCampaign: params.get('utm_campaign') || '',
    referrer,
  };
  writeStore(source);
  return source;
}

export const sourcePayload = () => {
  const s = readStore();
  if (!s) return { utmSource: 'direct' };
  return {
    utmSource: s.utmSource || 'direct',
    utmMedium: s.utmMedium || '',
    utmCampaign: s.utmCampaign || '',
    referrer: s.referrer || '',
  };
};

let boot = null;
export const setBoot = (b) => {
  boot = b;
};
const marketing = () => boot?.marketing;

/* -------------------------------------------------------------------------- */
/* Pixels                                                                     */
/* -------------------------------------------------------------------------- */

let pixelsLoaded = false;

const loadScript = (src, attrs = {}) => {
  const el = document.createElement('script');
  el.async = true;
  el.src = src;
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  document.head.appendChild(el);
  return el;
};

export function loadPixels(settings) {
  if (pixelsLoaded || !settings) return;
  pixelsLoaded = true;

  try {
    if (settings.ga4Id) {
      loadScript(
        `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(settings.ga4Id)}`,
      );
      window.dataLayer = window.dataLayer || [];
      window.gtag = function gtag() {
        window.dataLayer.push(arguments);
      };
      window.gtag('js', new Date());
      window.gtag('config', settings.ga4Id, { anonymize_ip: true });
    }
  } catch {
    /* ignore */
  }

  try {
    if (settings.tiktokPixelId) {
      window.TiktokAnalyticsObject = 'ttq';
      const queue = (window.ttq = window.ttq || []);
      queue.methods = [
        'page',
        'track',
        'identify',
        'instances',
        'debug',
        'on',
        'off',
        'once',
        'ready',
        'alias',
        'group',
        'enableCookie',
        'disableCookie',
      ];
      queue.push(['init', settings.tiktokPixelId]);
      queue.push(['track', 'PageView']);
      loadScript(
        `https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=${encodeURIComponent(settings.tiktokPixelId)}&lib=ttq`,
      );
    }
  } catch {
    /* ignore */
  }

  try {
    if (settings.metaPixelId) {
      const fbq = function () {
        if (fbq.callMethod) fbq.callMethod.apply(fbq, arguments);
        else fbq.queue.push(arguments);
      };
      window.fbq = window.fbq || fbq;
      if (!window._fbq) window._fbq = fbq;
      fbq.push = fbq;
      fbq.loaded = true;
      fbq.version = '2.0';
      fbq.queue = [];
      fbq('init', settings.metaPixelId);
      fbq('track', 'PageView');
      loadScript('https://connect.facebook.net/en_US/fbevents.js');
    }
  } catch {
    /* ignore */
  }
}

/**
 * GA4 standard snake_case e-commerce event mapping.
 */
const GA4_EVENT_NAMES = {
  ViewContent: 'view_item',
  AddToCart: 'add_to_cart',
  InitiateCheckout: 'begin_checkout',
  OrderPlaced: 'order_placed',
  Purchase: 'purchase',
};

function normalizeGaItems(items) {
  if (!Array.isArray(items) || !items.length) return undefined;
  return items.map((it) => ({
    item_id: it.item_id ?? it.id ?? it.productId,
    item_name: it.item_name ?? it.name,
    price: Number(it.price ?? it.unitPrice ?? 0),
    quantity: Number(it.quantity ?? it.qty ?? 1),
  }));
}

/**
 * Fire an e-commerce event at configured analytics destinations.
 * Note: `OrderPlaced` records unpaid order submission; `Purchase` is reserved
 * strictly for verified payments via `trackVerifiedPurchaseOnce(order)`.
 */
export function trackEvent(name, payload = {}) {
  const s = marketing();
  if (!s) return;
  const value = Number(payload.value ?? 0);
  const txId = payload.transactionId ?? payload.orderId ?? undefined;
  const shipping = payload.shipping ?? payload.fee ?? undefined;
  const coupon = payload.coupon ?? undefined;
  const gaItems = normalizeGaItems(payload.items);
  const gaName = GA4_EVENT_NAMES[name] || name;

  try {
    const gaParams = {
      currency: 'KES',
      value,
      ...(txId ? { transaction_id: txId } : {}),
      ...(shipping !== undefined ? { shipping: Number(shipping) } : {}),
      ...(coupon ? { coupon } : {}),
      ...(gaItems ? { items: gaItems } : {}),
    };
    window.gtag?.('event', gaName, gaParams);
  } catch {
    /* ignore */
  }

  try {
    const ttMap = {
      ViewContent: 'ViewContent',
      AddToCart: 'AddToCart',
      InitiateCheckout: 'InitiateCheckout',
      OrderPlaced: 'PlaceAnOrder',
      Purchase: 'CompletePayment',
    };
    if (ttMap[name]) {
      const ttParams = {
        content_id: payload.contentId ?? gaItems?.[0]?.item_id,
        content_type: 'product',
        currency: 'KES',
        value,
        ...(txId ? { event_id: txId } : {}),
      };
      if (typeof window.ttq?.track === 'function') {
        window.ttq.track(ttMap[name], ttParams);
      } else {
        window.ttq?.push?.(['track', ttMap[name], ttParams]);
      }
    }
  } catch {
    /* ignore */
  }

  try {
    if (name === 'OrderPlaced') {
      window.fbq?.('trackCustom', 'OrderPlaced', {
        currency: 'KES',
        value,
        order_id: txId,
      });
    } else if (['ViewContent', 'AddToCart', 'InitiateCheckout', 'Purchase'].includes(name)) {
      const params = {
        currency: 'KES',
        value,
        content_ids: payload.contentId ? [payload.contentId] : gaItems ? gaItems.map((i) => i.item_id) : undefined,
        content_type: 'product',
      };
      if (name === 'Purchase' && txId) {
        window.fbq?.('track', 'Purchase', params, { eventID: `purchase_${txId}` });
      } else {
        window.fbq?.('track', name, params);
      }
    }
  } catch {
    /* ignore */
  }
}

function readStoredList(storage) {
  try {
    const list = JSON.parse(storage?.getItem?.(PURCHASED_KEY) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function hasRecordedPurchase(orderId) {
  if (!orderId) return true;
  if (purchasedInMemory.has(orderId)) return true;
  if (typeof sessionStorage !== 'undefined' && readStoredList(sessionStorage).includes(orderId)) return true;
  if (typeof localStorage !== 'undefined' && readStoredList(localStorage).includes(orderId)) return true;
  return false;
}

function markRecordedPurchase(orderId) {
  purchasedInMemory.add(orderId);
  for (const storage of [
    typeof sessionStorage !== 'undefined' ? sessionStorage : null,
    typeof localStorage !== 'undefined' ? localStorage : null,
  ]) {
    if (!storage) continue;
    try {
      const list = readStoredList(storage).filter((x) => typeof x === 'string' && x !== orderId);
      list.push(orderId);
      storage.setItem(PURCHASED_KEY, JSON.stringify(list.slice(-100)));
    } catch {
      /* ignore */
    }
  }
}

/**
 * Fires `Purchase` / GA4 `purchase` ONLY when the order has a verified payment
 * (`order.status >= 3 && order.receipt && !order.cancelled`) and NEVER more than once per `order.id`.
 */
export function trackVerifiedPurchaseOnce(order) {
  if (!order || !order.id || order.cancelled || !(order.status >= 3 && order.receipt)) return false;
  if (hasRecordedPurchase(order.id)) return false;
  markRecordedPurchase(order.id);
  const items = normalizeGaItems(order.items);
  trackEvent('Purchase', {
    value: order.total,
    transactionId: order.id,
    shipping: order.fee,
    coupon: order.coupon,
    contentId: items?.[0]?.item_id,
    items,
  });
  return true;
}

/* -------------------------------------------------------------------------- */
/* WhatsApp referral loop & clip embeds                                       */
/* -------------------------------------------------------------------------- */

export function shareUrl(path = '/', text = '') {
  const base = location.origin;
  const url = `${base}${path}${path.includes('?') ? '&' : '?'}utm_source=whatsapp_share&utm_medium=referral`;
  const words =
    text ||
    'These are the best sausages I have had in Nairobi — 800g packs, made by hand, and you pay by M-Pesa only when your pack is ready.';
  return `https://wa.me/?text=${encodeURIComponent(`${words} ${url}`)}`;
}

export function embedUrl(url) {
  if (!url) return '';
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '');
    if (host === 'youtu.be' || host.endsWith('youtube.com')) {
      const id =
        host === 'youtu.be'
          ? u.pathname.slice(1)
          : u.searchParams.get('v') || u.pathname.split('/').filter(Boolean).pop();
      return /^[\w-]{6,20}$/.test(id ?? '') ? `https://www.youtube-nocookie.com/embed/${id}` : '';
    }
    if (host === 'vimeo.com' || host === 'player.vimeo.com') {
      const id = u.pathname.split('/').filter(Boolean).pop();
      return id && /^\d{6,16}$/.test(id) ? `https://player.vimeo.com/video/${id}` : '';
    }
    if (host.endsWith('tiktok.com')) {
      const id = u.pathname.split('/').filter(Boolean).pop();
      return id && /^\d{8,25}$/.test(id) ? `https://www.tiktok.com/embed/v2/${id}` : '';
    }
    if (host.endsWith('instagram.com')) {
      const bit = u.pathname.split('/').filter(Boolean);
      if ((bit[0] === 'reel' || bit[0] === 'p') && bit[1]) {
        return `https://www.instagram.com/${bit[0]}/${bit[1]}/embed/`;
      }
    }
  } catch {
    /* not a URL */
  }
  return '';
}
