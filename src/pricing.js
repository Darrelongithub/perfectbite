/**
 * Owner-configurable pricing → customer-facing words.
 *
 * Prices live in D1 (`products.price` and `areas.fee`). Copy uses `{tokens}`
 * and this module fills them from the live catalogue — the same catalogue the
 * checkout and the server-side order calculation use.
 *
 * Plain ES module with no imports, so the edge renderer and the browser bundle
 * resolve identical strings.
 */

const has = (n) => Number.isFinite(Number(n)) && Number(n) > 0;

/** `KSh 1,250` — plain spaces, safe for text and JSON-LD. */
export const money = (n) => `KSh ${Number(n || 0).toLocaleString('en-KE')}`;

/**
 * How a customer actually pays, in words the site can stand behind.
 *
 *   • live    — Paystack is configured, so an M-Pesa prompt is really sent.
 *   • manual  — no Paystack, but Pochi/Till/Paybill is published: the customer
 *               pays from their phone and pastes the code for verification.
 *   • arrange — neither is configured: the kitchen arranges payment directly.
 *
 * @param {{live?:boolean,till?:string,paybill?:string,pochi?:string,manual?:boolean}|null} payment
 */
export function paymentTokens(payment = null) {
  const live = payment?.live === true;
  const till = String(payment?.till ?? '').trim();
  const paybill = String(payment?.paybill ?? '').trim();
  const pochi = String(payment?.pochi ?? '').trim();

  if (live) {
    return {
      paymentSentence:
        'When your pack is packed we send an M-Pesa prompt to your phone through Paystack; enter your M-Pesa PIN and it is paid. If the prompt expires you can resend it from your tracking page.',
      paymentPromise:
        'Nothing is charged now. We send an M-Pesa prompt when your pack is packed.',
      paymentShort: 'M-Pesa prompt when ready',
      paymentStep:
        'Enter your M-Pesa PIN when the prompt arrives; the rider is released once the payment is confirmed.',
    };
  }

  // Offline receipts alone are not a customer-facing number: without a
  // published Pochi/Till/Paybill the customer must be told the kitchen will
  // arrange payment directly.
  const manual = Boolean(till || paybill || pochi);
  if (manual) {
    const where = pochi
      ? `Pochi la Biashara ${pochi}`
      : till
        ? `Buy Goods Till ${till}`
        : `Paybill ${paybill}`;
    return {
      paymentSentence: `When your pack is packed your tracking page shows the exact amount and the Lipa na M-Pesa details (${where}). Pay from your phone, then paste the M-Pesa confirmation code there so the kitchen can verify it and release your rider.`,
      paymentPromise: `Nothing is charged now. You pay by M-Pesa when your pack is packed, and the Lipa na M-Pesa details appear on your tracking page.`,
      paymentShort: 'Pay by M-Pesa when ready',
      paymentStep:
        'Pay with the Lipa na M-Pesa details shown on your tracking page, paste the M-Pesa confirmation code, and the rider is released once the kitchen verifies it.',
    };
  }

  return {
    paymentSentence:
      'Nothing is charged when you order. When your pack is packed the kitchen contacts you on the phone number you ordered with to arrange M-Pesa payment; payment is only confirmed once the kitchen has verified it.',
    paymentPromise:
      'Nothing is charged now. The kitchen confirms your order, then arranges M-Pesa payment with you directly.',
    paymentShort: 'Pay by M-Pesa after confirmation',
    paymentStep:
      'The kitchen confirms your order and arranges M-Pesa payment with you. The rider is released once payment is verified.',
  };
}

/**
 * Build the replacement map from live rows.
 * @param {{price:number}[]} products
 * @param {{fee:number,kind?:string}[]} areas
 * @param {{live?:boolean,till?:string,paybill?:string,pochi?:string,manual?:boolean}|null} payment
 */
export function pricingTokens(products = [], areas = [], payment = null) {
  const prices = products.map((p) => Number(p.price)).filter(has);
  const riderFees = areas
    .filter((a) => a.kind !== 'pickup')
    .map((a) => Number(a.fee))
    .filter((n) => Number.isFinite(n));
  const pickup = areas.find((a) => a.kind === 'pickup');
  const pickupFee = pickup ? Number(pickup.fee) : null;

  const deliveryFees = riderFees.length
    ? riderFees
    : areas.map((a) => Number(a.fee)).filter(Number.isFinite);
  const from = deliveryFees.length ? Math.min(...deliveryFees) : null;
  const to = deliveryFees.length ? Math.max(...deliveryFees) : null;
  const priceFrom = prices.length ? Math.min(...prices) : null;
  const priceTo = prices.length ? Math.max(...prices) : null;

  const deliveryRange =
    from === null
      ? 'with the fee shown at checkout'
      : from === to
        ? `from ${money(from)}`
        : `from ${money(from)} up to ${money(to)}`;

  return {
    deliveryFrom: from === null ? 'the fee shown at checkout' : money(from),
    deliveryTo: to === null ? '' : money(to),
    deliveryRange,
    pickupFee: pickupFee === null ? '' : money(pickupFee),
    pickupSentence:
      pickupFee === null ? '' : `There is also a Pickup Mtaani point at ${money(pickupFee)}.`,
    priceFrom: priceFrom === null ? '' : money(priceFrom),
    priceTo: priceTo === null ? '' : money(priceTo),
    priceRange:
      priceFrom === null
        ? 'priced daily'
        : priceFrom === priceTo
          ? `priced at ${money(priceFrom)}`
          : `${money(priceFrom)} to ${money(priceTo).replace(/^KSh\s?/, '')}`,
    ...paymentTokens(payment),
  };
}

/** Replace every `{token}` in one string, then tidy the spacing. */
export function fillPricing(text, tokens = {}) {
  return String(text ?? '')
    .replace(/\{(\w+)\}/g, (whole, key) => (key in tokens ? tokens[key] : whole))
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,;])/g, '$1')
    .trim();
}

/** Resolve a FAQ list of `[question, answer]` pairs. */
export function resolveFaq(faq, tokens) {
  return faq.map(([q, a]) => [fillPricing(q, tokens), fillPricing(a, tokens)]);
}

/** Read the payment state from `/api/bootstrap` without guessing. */
export function paymentFromBoot(boot) {
  const s = boot?.settings ?? {};
  return {
    live: boot?.paystackLive === true,
    till: s.mpesaTill ?? '',
    paybill: s.mpesaPaybill ?? '',
    pochi: s.mpesaPochi ?? '',
    manual: s.manualPaymentEnabled === true,
  };
}
