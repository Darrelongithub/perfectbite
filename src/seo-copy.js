/**
 * One source of truth for the words.
 *
 * Imported by BOTH:
 *   - `functions/lib/seo.ts`   (server-side render for crawlers + first paint)
 *   - `src/views/*.js`         (client render after hydration)
 *
 * That is the whole point: if the FAQ answer or the comparison table lived in
 * two places, the version Google indexes and the version a customer reads would
 * eventually disagree. They cannot here, because there is only one copy.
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
  tiktok: 'https://www.tiktok.com/@perfectbite254',
  instagram: 'https://www.instagram.com/perfectbite254',
  currency: 'KES'
};

/** How many approved reviews the public wall shows. */
export const REVIEW_WALL_MAX = 24;

/**
 * The contrast section. Written as [supermarket claim, ours] so the client and
 * the server cannot render the columns in a different order.
 */
export const COMPARISON = [
  ['Rusk, soy and water bulking out the weight', { label: 'What is in the pack', value: 'Coarse-cut meat, our own spice mix, nothing else' }],
  ['Flavour sprayed on, heat from a bottle', { label: 'Chilli Honey', value: 'Real honey-chilli glaze, made in the kitchen' }],
  ['Cheese “flavour”', { label: 'Cheese', value: 'Real melted cheese through every bite' }],
  ['400 g, mostly air and casing', { label: 'Pack size', value: '800 g of heavy, meaty pack' }],
  ['Mass-produced in a factory, days in transit', { label: 'Where it is made', value: 'Small batches, prepped by hand in Nairobi' }],
  ['Pay at the till before you know what you got', { label: 'Paying', value: 'Pay by M-Pesa only when your pack is packed' }]
];

/**
 * Buyer FAQ. These exact strings are also emitted as FAQPage structured data,
 * so the rich result in Google matches the accordion on the page word for word
 * (a mismatch is a structured-data violation).
 */
export const DEFAULT_FAQ = [
  [
    'How much sausage is in a pack?',
    'Every pack is 800 g, which is roughly 8–10 thick sausages — enough for four people as a main, or six as part of a choma spread.'
  ],
  [
    'How long do they keep, and can I freeze them?',
    'Keep them refrigerated and cook within 3 days of delivery. They freeze well: freeze on the day they arrive and cook within 2 months, straight from frozen with a few extra minutes.'
  ],
  [
    'Where do you deliver in Nairobi, and what does it cost?',
    'We deliver to estates across Nairobi the same day, from KSh 250 (Kilimani, Kileleshwa, Westlands) up to KSh 450 for Rongai. There is also a Pickup Mtaani point at KSh 150. The exact fee for your area is shown at checkout before you order.'
  ],
  [
    'How does “pay when ready” work?',
    'You order with no payment. We cook and pack your sausages, then send an M-Pesa prompt to your phone through Paystack — you enter your M-Pesa PIN and that is it. If the prompt expires, you can resend it from your tracking page.'
  ],
  [
    'Do I need an account?',
    'No. You get a tracking link and your order number. Both work on any phone, and you can save your details on your own device if you order often.'
  ],
  [
    'How do I cook them?',
    'Grill for 6–8 minutes over medium coals, pan-fry for 8 minutes on medium heat, or bake at 200°C for 18 minutes. They are already fully seasoned, so no boiling and no piercing.'
  ],
  [
    'What if something is wrong with my order?',
    'Message us on WhatsApp with your order number. If a pack arrives damaged or wrong, we replace it.'
  ]
];

/**
 * Programmatic landing pages. Each has a distinct search intent, its own
 * headline, and enough genuinely different copy that three of them are not
 * thin duplicates of each other.
 */
export const LANDING_PAGES = {
  'pork-sausages-nairobi': {
    title: 'Fresh Pork Sausages in Nairobi — Same-Day Delivery | Perfect Bite 254',
    description:
      'Fresh pork sausages made by hand in Nairobi and delivered the same day. 800g packs, coarse-cut meat, zero filler. Pay by M-Pesa only when your pack is packed.',
    h1: 'Fresh Pork Sausages in Nairobi, Delivered the Same Day',
    intro:
      'If you are looking for fresh pork sausages in Nairobi that actually taste of pork, this is the page. We make them by hand in small batches, deliver across the city the same day, and you pay by M-Pesa only once your pack is packed and ready.',
    ogImage: '/img/classic.jpg',
    sections: [
      {
        h2: 'Why fresh beats frozen, every single time',
        body:
          'Supermarket sausage has usually been frozen, thawed and re-chilled before it reaches the shelf. Ours is made the day you order it. Coarse-cut pork shoulder, our own spice mix, natural casing — no rusk, no soy, no water padding the weight. That is why an 800 g pack feeds four people rather than shrinking to nothing in the pan.'
      },
      {
        h2: 'Same-day delivery across Nairobi',
        body:
          'Order before mid-afternoon and we deliver the same day to Kilimani, Kileleshwa, Westlands, Lavington, Parklands, South B, South C, Lang’ata, Karen and most other Nairobi estates. Fees start at KSh 250 and the exact amount for your estate is shown at checkout. Prefer to collect? Pickup Mtaani is KSh 150.'
      },
      {
        h2: 'Three ways to have them',
        body:
          'Classic for a breakfast fry-up, Chilli Honey for weekend choma, Cheese for hosting. All three are the same 800 g pack and the same coarse-cut pork — the difference is what we fold through it.'
      }
    ],
    keywords: ['fresh pork sausages nairobi', 'sausages delivery nairobi', 'buy sausages online kenya', 'pork sausages price nairobi']
  },

  'cheese-sausages-kenya': {
    title: 'Cheese & Chilli Honey Gourmet Sausages in Kenya | Perfect Bite 254',
    description:
      'Gourmet cheese sausages and chilli honey sausages, made in small batches in Nairobi. Real melted cheese, real honey-chilli glaze. 800g packs with M-Pesa payment when packed.',
    h1: 'Cheese & Chilli Honey Gourmet Sausages, Made in Kenya',
    intro:
      'Two flavours people travel across Nairobi for: Cheese, with real melted cheese folded through every bite, and Chilli Honey, glazed with our own honey-chilli mix. Both are 800 g, both are made by hand, and neither exists anywhere near a supermarket shelf.',
    ogImage: '/img/cheese.jpg',
    sections: [
      {
        h2: 'Cheese sausages with actual cheese in them',
        body:
          'Most “cheese” sausages in Kenya use a cheese-flavoured powder. We fold real cheese through coarse-cut pork so it melts into pockets as the sausage cooks. It is the pack that converts people who claim not to like sausages, and the one parents order because children finish the plate.'
      },
      {
        h2: 'Chilli Honey: heat you can taste, sweet you can feel',
        body:
          'Our honey-chilli glaze is made in the kitchen, not bought in a bottle. It caramelises slightly on the grill, which is why this is the pack that disappears first at a choma. Medium heat — enough to notice, not enough to ruin anyone’s evening.'
      },
      {
        h2: 'Made in Nairobi, priced in KES, paid by M-Pesa',
        body:
          'Both flavours are KSh 1,100–1,200 for an 800 g pack. You order without paying, we make and pack them, and then we send an M-Pesa prompt to your phone. No card, no deposit, no account.'
      }
    ],
    keywords: ['cheese sausages kenya', 'gourmet sausages nairobi', 'chilli honey sausages', 'best sausages in kenya']
  },

  'choma-packs-nairobi': {
    title: 'Nyama Choma Packs & BBQ Sausage Packs in Nairobi | Perfect Bite 254',
    description:
      'Weekend choma packs and BBQ sausage bundles for hosting in Nairobi. 800g gourmet sausage packs in Classic, Chilli Honey and Cheese, delivered same day. Pay by M-Pesa when packed.',
    h1: 'Choma Packs for Weekend Hosting in Nairobi',
    intro:
      'Choma is not a meal, it is an event — and the sausage is what people reach for first while the ribs are still on the grill. Our choma packs are built for that: 800 g of coarse-cut sausage per pack, enough for four to six people, delivered cold and ready for the coals.',
    ogImage: '/img/chilli.jpg',
    sections: [
      {
        h2: 'How many packs for your group',
        body:
          'Two packs cover a table of six to eight as part of a choma spread. Three packs comfortably feed ten when there is also meat on the grill. Our two-tap “help me choose” on the order page does the arithmetic for you if you would rather not think about it.'
      },
      {
        h2: 'What to order for a choma',
        body:
          'The crowd-pleasing combination is two Chilli Honey for the heat at the table and one Cheese for the people who want something milder. Classic is the safe third if you have children coming. All three grill in 6–8 minutes over medium coals.'
      },
      {
        h2: 'Order ahead, pay when it is packed',
        body:
          'Order the morning of your choma and we deliver the same day across Nairobi, from KSh 250 depending on your estate. Nothing is charged until your pack is packed and we send the M-Pesa prompt, so a plan that changes at the last minute costs you nothing.'
      }
    ],
    keywords: ['choma packs nairobi', 'nyama choma sausage', 'bbq packs nairobi', 'sausages for choma kenya']
  }
};

/** UTM capture: which channels the shop actually accepts and reports on. */
export const KNOWN_SOURCES = ['tiktok', 'ig_bio', 'instagram', 'google', 'whatsapp_share', 'direct', 'referral'];

/** The WhatsApp share copy, used by the tracker and the landing pages. */
export const SHARE_TEXT = 'These are the best sausages I have had in Nairobi — 800g packs, made by hand, and you pay by M-Pesa only when your pack is ready.';
