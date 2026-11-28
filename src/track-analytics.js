/**
 * Marketing plumbing: attribution capture, pixel events, WhatsApp sharing.
 *
 * Design rules, in order of importance:
 *
 *  1. Nothing here may break the shop. Every third-party call is wrapped in
 *     try/catch and every pixel is loaded defensively — a blocked tracker, an
 *     ad-blocker, a corporate proxy or a typo in the owner's pixel ID must
 *     never stop someone ordering a pack.
 *  2. No cookie is required for attribution. The UTM parameters are read from
 *     the URL on the first page view, stored in localStorage, and sent with the
 *     order. That survives the common "phone browser blocks third-party
 *     cookies" case that would otherwise report every M-Pesa sale as direct.
 *  3. No pixel script is injected unless the owner configured an ID. A shop
 *     with no marketing setup therefore ships zero third-party JavaScript.
 *
 * Events fired (standard e-commerce names, so Meta/TikTok/GA4 audiences and
 * lookalikes build themselves):
 *   ViewContent      on a product page
 *   AddToCart        on adding a pack
 *   InitiateCheckout on reaching checkout with a non-empty bag
 *   Purchase         on order creation, with KES value and the order id
 */

const KEY = 'pb254-source';
const MAX_AGE = 1000 * 60 * 60 * 24 * 30; // 30 days, same as most ad platforms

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
    return null; // private mode, disabled storage, corrupt value
  }
};

const writeStore = source => {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...source, at: Date.now() }));
  } catch {
    /* storage unavailable: attribution is simply not recorded */
  }
};

/**
 * Classify a referrer into the channel names the owner thinks in. This matters
 * because most Kenyan traffic arrives from an in-app browser, where the
 * `Referer` header is stripped and only these names make the report readable.
 */
export function classifyReferrer(referrer) {
  if (!referrer) return '';
  let host = '';
  try {
    host = new URL(referrer).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
  if (location.hostname.endsWith(host)) return ''; // internal navigation
  if (/google\./.test(host)) return 'google';
  if (/(instagram|ig\.me)/.test(host)) return 'ig_bio';
  if (/tiktok/.test(host)) return 'tiktok';
  if (/(whatsapp|wa\.me)/.test(host)) return 'whatsapp_share';
  if (/(facebook|fb\.)/.test(host)) return 'facebook';
  return 'referral';
}

/**
 * Captures `?utm_source=…` on the first page view of a session and remembers
 * the first (not the most recent) touch, so a customer who lands from TikTok
 * and later clicks a WhatsApp share is still credited to TikTok.
 */
export function captureSource() {
  const params = new URLSearchParams(location.search);
  const tagged = params.get('utm_source');
  const existing = readStore();

  /**
   * First touch wins, with one exception: a stored "direct" is not a real
   * channel, it is the absence of one, so an explicit UTM may replace it. That
   * keeps a genuine first-touch attribution while still crediting the channel
   * when a visitor's first page was the bare homepage.
   */
  if (existing?.utmSource && existing.utmSource !== 'direct') return existing;

  const referrer = classifyReferrer(document.referrer);
  const source = {
    utmSource: tagged || referrer || 'direct',
    utmMedium: params.get('utm_medium') || (referrer ? 'referral' : ''),
    utmCampaign: params.get('utm_campaign') || '',
    referrer
  };
  writeStore(source);
  return source;
}

/** The payload `/api/orders` accepts as `source`. */
export const sourcePayload = () => {
  const s = readStore();
  if (!s) return { utmSource: 'direct' };
  return {
    utmSource: s.utmSource || 'direct',
    utmMedium: s.utmMedium || '',
    utmCampaign: s.utmCampaign || '',
    referrer: s.referrer || ''
  };
};

/** Marketing settings from /api/bootstrap, set once at boot. */
let boot = null;
export const setBoot = b => {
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

/** Injects only the trackers the owner actually configured. */
export function loadPixels(settings) {
  if (pixelsLoaded || !settings) return;
  pixelsLoaded = true;

  try {
    if (settings.ga4Id) {
      loadScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(settings.ga4Id)}`);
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
      queue.methods = ['page', 'track', 'identify', 'instances', 'debug', 'on', 'off', 'once', 'ready', 'alias', 'group', 'enableCookie', 'disableCookie'];
      queue.push(['init', settings.tiktokPixelId]);
      queue.push(['track', 'PageView']);
      loadScript(`https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=${encodeURIComponent(settings.tiktokPixelId)}&lib=ttq`);
    }
  } catch {
    /* ignore */
  }

  try {
    if (settings.metaPixelId) {
      /* Meta's own bootstrap, inlined so no extra request is needed before the
         first event. `fbq.callMethod` is only bound once fbevents.js loads. */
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
 * Fire one standard e-commerce event at every configured destination.
 * Silent by design: analytics must never surface an error to a customer.
 */
export function trackEvent(name, payload = {}) {
  const s = marketing();
  if (!s) return;
  const value = Number(payload.value ?? 0);

  try {
    window.gtag?.('event', name, {
      currency: 'KES',
      value,
      items: payload.items ?? undefined,
      transaction_id: payload.transactionId ?? undefined
    });
  } catch {
    /* ignore */
  }
  try {
    const map = { ViewContent: 'ViewContent', AddToCart: 'AddToCart', InitiateCheckout: 'InitiateCheckout', Purchase: 'Purchase' };
    if (map[name]) {
      window.ttq?.push?.(['track', map[name], { content_id: payload.contentId, content_type: 'product', currency: 'KES', value }]);
    }
  } catch {
    /* ignore */
  }
  try {
    if (['ViewContent', 'AddToCart', 'InitiateCheckout', 'Purchase'].includes(name)) {
      window.fbq?.('track', name, { currency: 'KES', value, content_ids: payload.contentId ? [payload.contentId] : undefined, content_type: 'product' });
    }
  } catch {
    /* ignore */
  }
}

/* -------------------------------------------------------------------------- */
/* WhatsApp referral loop                                                     */
/* -------------------------------------------------------------------------- */

/**
 * A pre-filled share link. The `utm_source=whatsapp_share` is the point: when
 * the recipient opens it and orders, the sale is attributed to the referral,
 * which is how the owner sees word-of-mouth in the traction report instead of
 * guessing.
 */
export function shareUrl(path = '/', text = '') {
  const base = location.origin;
  const url = `${base}${path}${path.includes('?') ? '&' : '?'}utm_source=whatsapp_share&utm_medium=referral`;
  /* Absolute, always: a relative link arrives dead in a WhatsApp chat. */
  const words = text || 'These are the best sausages I have had in Nairobi — 800g packs, made by hand, and you pay by M-Pesa only when your pack is ready.';
  return `https://wa.me/?text=${encodeURIComponent(`${words} ${url}`)}`;
}
/**
 * A pasted clip link becomes an inline player. The owner pastes a normal
 * TikTok/Instagram/YouTube share link; we recognise the three shapes that can
 * actually be embedded and otherwise keep it a plain link, so a link we cannot
 * embed still works instead of rendering a broken frame.
 */
export function embedUrl(url) {
  if (!url) return '';
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '');
    if (host === 'youtu.be' || host.endsWith('youtube.com')) {
      const id = host === 'youtu.be' ? u.pathname.slice(1) : u.searchParams.get('v') || u.pathname.split('/').filter(Boolean).pop();
      return /^[\w-]{6,20}$/.test(id ?? '') ? `https://www.youtube-nocookie.com/embed/${id}` : '';
    }
    if (host.endsWith('tiktok.com')) {
      const id = u.pathname.split('/').filter(Boolean).pop();
      return id && /^\d{8,25}$/.test(id) ? `https://www.tiktok.com/embed/v2/${id}` : '';
    }
    if (host.endsWith('instagram.com')) {
      const bit = u.pathname.split('/').filter(Boolean);
      if (bit[0] === 'reel' || bit[0] === 'p') return `https://www.instagram.com/${bit[0]}/${bit[1]}/embed/`;
    }
  } catch {
    /* not a URL, so nothing to embed */
  }
  return '';
}
