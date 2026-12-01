/**
 * Public storefront bootstrap payload (`/api/bootstrap`).
 *
 * Returns only public catalogue, Nairobi delivery areas, M-Pesa customer
 * instructions, and storefront contact settings — never credentials, orders,
 * or internal revenue data.
 */
import type { Env } from './types';
import { getSettings, listAreas, listProducts, resolveHelpPhone, toPublicProduct } from './catalog';
import { stkLive } from './paystack';
import { getOverdueSettings } from './orders';
import { pricingTokens } from '../../src/pricing.js';

export async function buildBootstrap(env: Env) {
  const [products, areaRows, settings, overdue] = await Promise.all([
    listProducts(env),
    listAreas(env),
    getSettings(env),
    getOverdueSettings(env),
  ]);

  const paystackLive = stkLive(env);
  const mpesaTill = settings.mpesa_till ?? '';
  const mpesaPaybill = settings.mpesa_paybill ?? '';
  const mpesaAccount = settings.mpesa_account ?? 'Perfect Bite';
  const mpesaPochi = settings.mpesa_pochi ?? '';
  const helpPhone = resolveHelpPhone(settings);
  const manualPaymentEnabled =
    settings.offline === '1' ||
    Boolean(mpesaTill.trim()) ||
    Boolean(mpesaPaybill.trim()) ||
    Boolean(mpesaPochi.trim());
  const pricing = pricingTokens(products, areaRows, {
    live: paystackLive,
    till: mpesaTill,
    paybill: mpesaPaybill,
    pochi: mpesaPochi,
    manual: manualPaymentEnabled,
  });

  return {
    products: products.map((p) => toPublicProduct(p)),
    areas: areaRows.map((a) => ({ name: a.name, fee: a.fee, kind: a.kind })),
    pricing,
    expectedMinutes: overdue.expectedMinutes,
    settings: {
      whatsapp: settings.whatsapp ?? '',
      phone: settings.phone ?? '',
      deliveryNote: settings.delivery_note ?? 'Nairobi delivery. The fee for your area is shown at checkout.',
      mpesaTill,
      mpesaPaybill,
      mpesaAccount,
      mpesaInstructions: settings.mpesa_instructions ?? '',
      mpesaPochi,
      helpPhone,
      manualPaymentEnabled,
    },
    paystackLive,
    serverTime: Date.now(),
  };
}
