/**
 * GET /api/bootstrap — the one payload the storefront needs to boot.
 *
 * Allow-list only. Members of this object are the ONLY things a stranger may
 * learn about the business: the public menu, meat availability, delivery zones,
 * public settings, the active seasonal campaign and whether STK is live.
 *
 * Never here: orders, customers, leads, coupons, staff, revenue, PIN hashes,
 * the offline-payment toggle, or any secret env var.
 */
import type { Campaign, Env } from './types';
import { getSettings, listAreas, listProducts, meatAvailability, toPublicProduct } from './catalog';
import { listPublicReviews, summarise } from './seo';
import { isDemo } from './crypto';

export const CAMPAIGNS: Record<Campaign, { label: string; headline: string; ribbon: string }> = {
  standard: {
    label: 'Standard',
    headline: '',
    ribbon: ''
  },
  christmas: {
    label: 'Christmas Nyama Drop',
    headline: 'CHRISTMAS NYAMA DROP · PRE-ORDER FAMILY PACKS',
    ribbon: 'Order by 20 December for delivery before the 24th'
  },
  easter: {
    label: 'Easter Family Grill',
    headline: 'EASTER FAMILY GRILL · BUNDLES FOR THE LONG WEEKEND',
    ribbon: 'Family bundles, packed cold, ready for the grill'
  }
};

export const isCampaign = (v: unknown): v is Campaign =>
  v === 'standard' || v === 'christmas' || v === 'easter';

export async function buildBootstrap(env: Env) {
  const [products, meats, areas, settings, reviews] = await Promise.all([
    listProducts(env),
    meatAvailability(env),
    listAreas(env),
    getSettings(env),
    listPublicReviews(env)
  ]);

  const campaign: Campaign = isCampaign(settings.campaign) ? settings.campaign : 'standard';

  return {
    ok: true,
    demoMode: isDemo(env),
    paystackLive: Boolean(env.PAYSTACK_SECRET_KEY),
    /** staff may type an M-Pesa code only when the owner switched this on */
    offlinePayments: settings.offline === '1',
    products: products.map(p => toPublicProduct(p, meats)),
    /**
     * Approved reviews only, never the moderation state and never the reviewer's
     * order id: this payload is public. Sharing `listPublicReviews` with the edge
     * renderer means the wall on screen and the ratings in JSON-LD cannot differ.
     */
    reviews: reviews.map(r => ({ name: r.name, rating: r.rating, body: r.body, productId: r.productId })),
    reviewsSummary: summarise(reviews),
    meats,
    meatOrder: Object.keys(meats),
    areas: areas.map(a => ({ name: a.name, fee: a.fee, kind: a.kind })),
    campaign,
    campaignMeta: CAMPAIGNS[campaign],
    campaignHeadline: settings.campaign_headline?.trim() || CAMPAIGNS[campaign].headline,
    settings: {
      whatsapp: settings.whatsapp ?? '',
      phone: settings.phone ?? '',
      videos: {
        grill: settings['videos.grill'] ?? '',
        pan: settings['videos.pan'] ?? '',
        bake: settings['videos.bake'] ?? ''
      },
      deliveryNote: settings.delivery_note ?? 'We deliver across Nairobi only for now.'
    },
    /**
     * Marketing IDs, public by design: they ship in the page so the browser can
     * fire pixels. Empty means "not configured", and the client then emits no
     * third-party script at all.
     */
    marketing: {
      ga4Id: settings.ga4_id ?? '',
      metaPixelId: settings.meta_pixel_id ?? '',
      tiktokPixelId: settings.tiktok_pixel_id ?? '',
      googleReviewUrl: settings.google_maps_review_url ?? '',
      shareText: settings.whatsapp_share_text?.trim() || ''
    }
  };
}
