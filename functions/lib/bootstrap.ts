/**
 * Public storefront bootstrap payload (`/api/bootstrap`).
 *
 * Returns only public catalogue, Nairobi delivery areas, M-Pesa customer
 * instructions, and storefront contact settings — never credentials, orders,
 * or internal revenue data.
 *
 * Contact values published here are sanitised through `contactActions()`: a
 * blank or unnormalisable number is published as '' (and its link as ''), so
 * the storefront, footer, /contact page and tracker can never render a dead
 * `wa.me`/`tel:` action or send a customer to a WhatsApp number the shop does
 * not monitor. The owner still sees the raw stored value in /admin/settings.
 */
import type { Env } from './types';
import { getSettings, listAreas, listProducts, toPublicProduct } from './catalog';
import { contactActions, paymentReadiness } from './readiness';
import { getOverdueSettings } from './orders';
import { pricingTokens } from '../../src/pricing.js';

export async function buildBootstrap(env: Env) {
  const [products, areaRows, settings, overdue] = await Promise.all([
    listProducts(env),
    listAreas(env),
    getSettings(env),
    getOverdueSettings(env),
  ]);

  const payments = paymentReadiness(env, settings);
  const contact = contactActions(settings);
  const mpesaTill = payments.till;
  const mpesaPaybill = payments.paybill;
  const mpesaAccount = settings.mpesa_account ?? 'Perfect Bite';
  const mpesaPochi = payments.pochi;
  const manualPaymentEnabled = payments.manualDetailsConfigured;
  const pricing = pricingTokens(products, areaRows, {
    live: payments.stkLive,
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
      whatsapp: contact.whatsapp,
      phone: contact.phone,
      whatsappLink: contact.whatsappLink,
      phoneLink: contact.phoneLink,
      helpLink: contact.helpLink,
      contactConfigured: contact.configured,
      deliveryNote: settings.delivery_note ?? 'Nairobi delivery. The fee for your area is shown at checkout.',
      mpesaTill,
      mpesaPaybill,
      mpesaAccount,
      mpesaInstructions: settings.mpesa_instructions ?? '',
      mpesaPochi,
      helpPhone: contact.helpPhone,
      manualPaymentEnabled,
      paymentState: payments.state,
      customerCanPay: payments.customerCanPay,
      paymentMessage: payments.customerMessage,
    },
    paystackLive: payments.stkLive,
    serverTime: Date.now(),
  };
}
