/**
 * Types for `seo-copy.js`, which is plain JS so it can be imported directly by
 * both the Cloudflare Pages Function and the browser bundle.
 */
export interface ComparisonRow {
  label: string;
  value: string;
}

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

export declare const COMPARISON: readonly (readonly [string, ComparisonRow])[];

export declare const DEFAULT_FAQ: readonly (readonly [string, string])[];
