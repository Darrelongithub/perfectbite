/**
 * Owner-configurable pricing → customer-facing words.
 *
 * Prices live in exactly two places, both in D1: `products.price` and
 * `areas.fee` (plus coupon `pct`/`amount`/`min_spend`). Marketing copy must not
 * repeat those numbers as literals, or a price change leaves the FAQ and the
 * landing pages advertising yesterday's value. Copy uses `{tokens}` instead and
 * this module fills them from the live catalogue — the same catalogue the
 * checkout and the server-side order calculation use.
 *
 * Plain ES module with no imports, so the edge renderer and the browser bundle
 * resolve the identical strings.
 */

const has = (n) => Number.isFinite(Number(n)) && Number(n) > 0;

/** `KSh 1,250` — plain spaces, safe for text and JSON-LD. */
export const money = (n) => `KSh ${Number(n || 0).toLocaleString('en-KE')}`;

/**
 * Build the replacement map from live rows.
 * @param {{price:number}[]} products
 * @param {{fee:number,kind?:string}[]} areas
 */
export function pricingTokens(products = [], areas = []) {
  const prices = products.map((p) => Number(p.price)).filter(has);
  const riderFees = areas
    .filter((a) => a.kind !== 'pickup')
    .map((a) => Number(a.fee))
    .filter((n) => Number.isFinite(n));
  const pickup = areas.find((a) => a.kind === 'pickup');
  const pickupFee = pickup ? Number(pickup.fee) : null;

  const deliveryFees = riderFees.length ? riderFees : areas.map((a) => Number(a.fee)).filter(Number.isFinite);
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
      pickupFee === null
        ? ''
        : `There is also a Pickup Mtaani point at ${money(pickupFee)}.`,
    priceFrom: priceFrom === null ? '' : money(priceFrom),
    priceTo: priceTo === null ? '' : money(priceTo),
    priceRange:
      priceFrom === null
        ? 'priced daily'
        : priceFrom === priceTo
          ? `priced at ${money(priceFrom)}`
          : `${money(priceFrom)}–${money(priceTo).replace(/^KSh\s?/, '')}`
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

/** Resolve a landing page's copy objects without mutating the source. */
export function resolveLanding(page, tokens) {
  if (!page) return page;
  return {
    ...page,
    title: fillPricing(page.title, tokens),
    description: fillPricing(page.description, tokens),
    h1: fillPricing(page.h1, tokens),
    intro: fillPricing(page.intro, tokens),
    sections: (page.sections ?? []).map((s) => ({
      ...s,
      h2: fillPricing(s.h2, tokens),
      body: fillPricing(s.body, tokens)
    }))
  };
}
