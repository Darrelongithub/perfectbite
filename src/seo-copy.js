/**
 * Shared storefront copy imported by BOTH:
 *   - `functions/lib/seo.ts`   (edge SSR + FAQPage JSON-LD)
 *   - `src/views/*.js`         (client render)
 *
 * Plain ES module, no DOM, no imports. Safe on the edge and in the browser.
 */

export const BRAND = {
  name: 'Perfect Bite 254',
  short: 'Perfect Bite',
  tagline:
    'Handcrafted 800g gourmet sausages, made in small batches in Nairobi. Real coarse-cut meat, zero filler, and you pay by M-Pesa only when your pack is packed.',
  county: 'Nairobi County',
  country: 'KE',
  tiktok: 'https://www.tiktok.com/@perfectbite00',
  instagram: 'https://www.instagram.com/perfectbites254',
  currency: 'KES',
};

/**
 * The contrast section. Written as [supermarket claim, ours] so the client and
 * the server render the exact same table.
 */
export const COMPARISON = [
  [
    'Rusk, soy and water bulking out the weight',
    { label: 'What is in the pack', value: 'Coarse-cut meat, our own spice mix, nothing else' },
  ],
  [
    'Flavour sprayed on, heat from a bottle',
    { label: 'Chilli Honey', value: 'Real honey-chilli glaze, made in the kitchen' },
  ],
  ['Cheese “flavour”', { label: 'Cheese', value: 'Real melted cheese through every bite' }],
  ['400 g, mostly air and casing', { label: 'Pack size', value: '800 g of heavy, meaty pack' }],
  [
    'Mass-produced in a factory, days in transit',
    { label: 'Where it is made', value: 'Small batches, prepped by hand in Nairobi' },
  ],
  [
    'Pay at the till before you know what you got',
    { label: 'Paying', value: 'Pay by M-Pesa only when your pack is packed' },
  ],
];

/**
 * Buyer FAQ. These exact strings are also emitted as FAQPage structured data,
 * so the rich result in Google matches the accordion on the page word for word.
 */
export const DEFAULT_FAQ = [
  [
    'How much sausage is in a pack?',
    'Every pack is 800 g, which is roughly 8–10 thick sausages — enough for four people as a main, or six as part of a choma spread.',
  ],
  [
    'How long do they keep, and can I freeze them?',
    'Keep them refrigerated and cook within 3 days of delivery. They freeze well: freeze on the day they arrive and cook within 2 months, straight from frozen with a few extra minutes.',
  ],
  [
    'Where do you deliver in Nairobi, and what does it cost?',
    'We deliver to estates across Nairobi the same day, {deliveryRange}. {pickupSentence} The exact fee for your estate is shown at checkout before you order — it is the same fee the order is charged at.',
  ],
  [
    'How does “pay when ready” work?',
    'You order with no payment. We cook and pack your sausages, then send an M-Pesa prompt to your phone — you enter your M-Pesa PIN and that is it. If the prompt expires or never arrives, your tracking page shows the Lipa na M-Pesa option (Pochi la Biashara, Till or Paybill) — pay that way and paste your M-Pesa confirmation code there. Your pack ships once the M-Pesa message is confirmed; if it takes too long, call the help line shown on the page.',
  ],
  [
    'Do I need an account?',
    'No. You get a tracking link and your order number. Both work on any phone, and you can save your details on your own device if you order often.',
  ],
  [
    'How do I cook them?',
    'Grill for 6–8 minutes over medium coals, pan-fry for 8 minutes on medium heat, or bake at 200°C for 18 minutes. They are already fully seasoned, so no boiling and no piercing.',
  ],
  [
    'What if something is wrong with my order?',
    'Message us on WhatsApp with your order number. If a pack arrives damaged or wrong, we replace it.',
  ],
];
