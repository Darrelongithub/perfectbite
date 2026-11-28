/**
 * Types for `seo-copy.js`, which is intentionally plain JS: it is imported by
 * the Cloudflare worker AND shipped to the browser, so it must not need a build
 * step. This declaration file gives the server side its types without changing
 * what ships.
 */
export interface ComparisonRow {
  label: string;
  value: string;
}

export interface LandingSection {
  h2: string;
  body: string;
}

export interface LandingPage {
  title: string;
  description: string;
  h1: string;
  intro: string;
  ogImage?: string;
  sections: LandingSection[];
  keywords: string[];
}

export type LandingKey = 'pork-sausages-nairobi' | 'cheese-sausages-kenya' | 'choma-packs-nairobi';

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

export declare const REVIEW_WALL_MAX: number;

export declare const COMPARISON: readonly (readonly [string, ComparisonRow])[];

export declare const DEFAULT_FAQ: readonly (readonly [string, string])[];

export declare const LANDING_PAGES: Record<LandingKey, LandingPage>;

export declare const KNOWN_SOURCES: readonly string[];

export declare const SHARE_TEXT: string;
