/**
 * Shared storefront copy imported by BOTH:
 *   - `functions/lib/seo.ts`   (edge SSR + FAQPage JSON-LD)
 *   - `src/views/*.js`         (client render)
 *
 * Plain ES module, no DOM, no imports. Safe on the edge and in the browser.
 *
 * Nothing in this file names a product, a price or a meat. Flavour names, pack
 * prices, stock and descriptions are read from D1 (`products`) exactly as the
 * owner set them in /admin/menu, so the storefront can never drift from the
 * catalogue. Only brand level facts live here.
 */

/** What the business sells, in one phrase. No meat is claimed anywhere. */
export const RAW_SAUSAGES = 'Raw sausages';

export const BRAND = {
  name: 'Perfect Bite 254',
  short: 'Perfect Bite 254',
  tagline:
    'Raw sausages packed in Nairobi and delivered across the city. Order online, then pay by M-Pesa when your pack is ready.',
  county: 'Nairobi County',
  country: 'KE',
  tiktok: 'https://www.tiktok.com/@perfectbite00',
  instagram: 'https://www.instagram.com/perfectbites254',
  currency: 'KES',
};

/**
 * Pack facts confirmed by the owner. They describe every pack in the
 * catalogue, so they are kept in one place instead of being repeated (and
 * slowly drifting) across the homepage, product pages and FAQs.
 */
export const PACK = {
  weight: '800 g',
  weightLabel: '800 g or more',
  count: '9 to 10',
  countLong: 'typically 9 to 10 large sausages',
};

/** What a customer is actually buying. Rendered as a definition list. */
export const PACK_POINTS = [
  ['What you are buying', 'Raw sausages to cook at home, not cooked food.'],
  ['Pack weight', `${PACK.weightLabel} per pack.`],
  [
    'How many sausages',
    `${PACK.countLong}, and the exact number depends on how each one is stuffed.`,
  ],
  ['Where it comes from', 'Packed in Nairobi and delivered across the city.'],
  ['How to get it', 'Rider delivery to your estate, or collection from a Pickup Mtaani point.'],
];

/**
 * Food safety wording. The guidance is the Food Standards Scotland / FSA advice
 * for meat that has to be cooked right through (pork, poultry, and minced or
 * skewered products such as sausages): cook all the way through until the middle
 * is steaming hot with no pink meat and clear juices, which is 75 °C in the
 * thickest part on a probe thermometer. See HANDOVER_STOREFRONT.md for the
 * citation, and do not add figures that are not in that source.
 */
export const FOOD_SAFETY = {
  short: 'Cook them all the way through, not just until they look brown.',
  full:
    'Cook them all the way through. The middle should be steaming hot, the juices should run clear and there should be no pink meat. If you have a probe thermometer, 75 °C in the thickest part is the target. A charred outside does not mean the middle is cooked.',
  storage:
    'Keep them in the fridge from the moment they arrive and cook them by the date on the pack.',
};

/**
 * The photos in `public/img/` show sausages cooked and plated, not the raw pack
 * the customer receives. They stay as a serving suggestion until real photos of
 * the raw pack exist, and every surface that shows them says so, so a shopper is
 * never left thinking the cooked plate is what arrives.
 */
export const SERVING_NOTE = 'Serving suggestion: the photo shows them cooked';

/** Alt text for a product photo that shows cooked sausage. */
export const servingAlt = (name) => `${name}. Serving suggestion, the sausages cooked and plated.`;

/**
 * Buyer FAQ. These exact strings are also emitted as FAQPage structured data,
 * so the rich result in Google matches the accordion on the page word for word.
 *
 * `{tokens}` are filled from the live catalogue and the configured payment rail
 * by `src/pricing.js`. Keep a "pay when ready" question here: the checkout copy
 * and the tracking page link back to it by name.
 */
export const DEFAULT_FAQ = [
  [
    'What am I buying?',
    `Raw sausages to cook at home, not cooked food. Each pack is ${PACK.weightLabel}, ${PACK.countLong}, and the exact number depends on how each one is stuffed.`,
  ],
  [
    'How should I cook them safely?',
    `${FOOD_SAFETY.full} ${FOOD_SAFETY.storage}`,
  ],
  [
    'How does “pay when ready” work?',
    '{paymentSentence} Your pack is handed to the rider once payment is confirmed. If the payment takes long, use the help line shown on your tracking page.',
  ],
  [
    'Where do you deliver in Nairobi, and what does it cost?',
    'We deliver to estates across Nairobi, {deliveryRange}. {pickupSentence} The fee for your estate is shown at checkout before you order, and that is the fee your order is charged at.',
  ],
  [
    'How do I grill, pan fry or bake them?',
    'Grill over medium coals, pan fry on medium heat, or bake at 200 °C, turning them so they brown evenly. They are already seasoned, so there is no need to boil them or prick the skins. Judge them by the middle of the sausage, not by the clock.',
  ],
  [
    'How should I store them?',
    'Keep them in the fridge from the moment they arrive and cook them by the date on the pack. If you freeze them, thaw them in the fridge and then cook them all the way through.',
  ],
  [
    'Do I need an account?',
    'No. You get an order number and a tracking link, and both work on any phone.',
  ],
  [
    'What if something is wrong with my order?',
    'Message us on WhatsApp with your order number and tell us what went wrong, and we will look into it with you.',
  ],
];

/**
 * `['Classic', 'Chilli Honey', 'Cheese & Onion']` → `'Classic, Chilli Honey and
 * Cheese & Onion'`, built from whatever the catalogue holds right now.
 * Renderers use it so no page has to hardcode a flavour name.
 */
export const flavourList = (products = []) => {
  const names = products
    .map((p) => String(p?.short || p?.name || '').trim())
    .filter(Boolean);
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
};
