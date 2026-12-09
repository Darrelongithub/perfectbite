/**
 * Types for `seo-copy.js`, which is plain JS so it can be imported directly by
 * both the Cloudflare Pages Function and the browser bundle.
 */
export declare const RAW_SAUSAGES: string;

export declare const BRAND: {
  name: string;
  short: string;
  tagline: string;
  county: string;
  country: string;
  tiktok: string;
  instagram: string;
  currency: string;
};

export declare const PACK: {
  weight: string;
  weightLabel: string;
  count: string;
  countLong: string;
};

export declare const PACK_POINTS: readonly (readonly [string, string])[];

export declare const SERVING_NOTE: string;

export declare function servingAlt(name: string): string;

export declare const FOOD_SAFETY: {
  short: string;
  full: string;
  storage: string;
};

export declare const DEFAULT_FAQ: readonly (readonly [string, string])[];

export declare function flavourList(
  products?: readonly { short?: string; name?: string }[],
): string;
