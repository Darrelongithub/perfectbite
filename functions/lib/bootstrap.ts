/**
 * GET /api/bootstrap — the single public payload the storefront needs to boot.
 *
 * Allow-list only. Never exposes orders, customers, leads, coupons, staff,
 * revenue, PIN hashes, or secret env vars.
 */
import type { Campaign, Env } from './types';
import { getSettings, listAreas, listProducts, meatAvailability, toPublicProduct } from './catalog';
import { isDemo } from './crypto';
import { stkLive } from './paystack';
import { listPublicReviews, summarise } from './seo';

export const CAMPAIGNS: Record<Campaign, { label: string; headline: string; ribbon: string }> = {
  standard: {
    label: 'Standard',
    headline: '',
    ribbon: '',
  },
  christmas: {
    label: 'Christmas Nyama Drop',
    headline: 'CHRISTMAS NYAMA DROP · PRE-ORDER FAMILY PACKS',
    ribbon: 'Order by 20 December for delivery before the 24th',
  },
  easter: {
    label: 'Easter Family Grill',
    headline: 'EASTER FAMILY GRILL · BUNDLES FOR THE LONG WEEKEND',
    ribbon: 'Family bundles, packed cold, ready for the grill',
  },
};

export const isCampaign = (v: unknown): v is Campaign =>
  v === 'standard' || v === 'christmas' || v === 'easter';

export async function buildBootstrap(env: Env) {
  const [products, meats, areas, settings, reviews] = await Promise.all([
    listProducts(env),
    meatAvailability(env),
    listAreas(env),
    getSettings(env),
    listPublicReviews(env),
  ]);

  const campaign: Campaign = isCampaign(settings.campaign) ? settings.campaign : 'standard';
  const campaignHeadline = settings.campaign_headline?.trim() || CAMPAIGNS[campaign].headline;
  const campaignRibbon = settings.campaign_ribbon?.trim() || CAMPAIGNS[campaign].ribbon;

  return {
    ok: true,
    demoMode: isDemo(env),
    paystackLive: stkLive(env),
    offlinePayments: settings.offline === '1',
    products: products.map((p) => toPublicProduct(p, meats)),
    reviews: reviews.map((r) => ({
      name: r.name,
      rating: r.rating,
      body: r.body,
      productId: r.productId,
    })),
    reviewsSummary: summarise(reviews),
    meats,
    meatOrder: Object.keys(meats),
    areas: areas.map((a) => ({ name: a.name, fee: a.fee, kind: a.kind })),
    campaign,
    campaignMeta: {
      ...CAMPAIGNS[campaign],
      headline: campaignHeadline,
      ribbon: campaignRibbon,
    },
    campaignHeadline,
    campaignRibbon,
    settings: {
      whatsapp: settings.whatsapp ?? '',
      phone: settings.phone ?? '',
      supportPhone: settings.support_phone ?? '',
      mpesa: {
        till: settings.mpesa_till ?? '',
        paybill: settings.mpesa_paybill ?? '',
        account: settings.mpesa_account ?? '',
        instructions: settings.mpesa_instructions ?? '',
      },
      videos: {
        grill: settings['videos.grill'] ?? '',
        pan: settings['videos.pan'] ?? '',
        bake: settings['videos.bake'] ?? '',
      },
      deliveryNote: settings.delivery_note ?? 'Same-day across Nairobi · order before 5 pm',
    },
    marketing: {
      ga4Id: settings.ga4_id ?? '',
      metaPixelId: settings.meta_pixel_id ?? '',
      tiktokPixelId: settings.tiktok_pixel_id ?? '',
      googleReviewUrl: settings.google_maps_review_url ?? '',
      shareText: settings.whatsapp_share_text?.trim() || '',
    },
  };
}
