/** Shared types for the Perfect Bite 254 Pages Functions API. */

export interface Env {
  /** D1 binding (wrangler.toml → [[d1_databases]] binding = "DB") */
  DB: D1Database;
  /** "true" for the pitch preview. Anything else is treated as production. */
  DEMO_MODE?: string;
  /** HMAC key for session cookies. Required in production. */
  SESSION_SECRET?: string;
  /** Owner credential: "<salt>:<sha256hex>", "sha256:<hex>" or bare hex. */
  OWNER_PIN_HASH?: string;
  /** Plain owner PIN — only honoured when DEMO_MODE === "true". */
  OWNER_PIN?: string;
  /** Paystack secret key. Absent → STK is not live. */
  PAYSTACK_SECRET_KEY?: string;
  SITE_NAME?: string;
  /**
   * Absolute origin used for canonical URLs, Open Graph images and the Merchant
   * feed. Falls back to the request origin, which is right in dev and wrong on
   * pages.dev, so production should set it.
   */
  SITE_URL?: string;
  /** IndexNow key. When set, menu/campaign saves ping the search indexes. */
  INDEXNOW_KEY?: string;
}

export type Role = 'Kitchen' | 'Packing' | 'Dispatch';

export interface SessionPayload {
  k: 'staff' | 'owner';
  /** staff row id, or 'owner' */
  id: string;
  name?: string;
  role?: Role;
  /**
   * Fingerprint of the credential the session was issued against: the staff
   * row's `pin_hash`. Pausing a staff member, rotating their PIN or having
   * them changed by the owner must end *existing* sessions, not merely block
   * the next login — a signed cookie with an 8-hour life otherwise outlives
   * the person's right to use it. Absent on old cookies, which then fail closed.
   */
  fp?: string;
  /** unix seconds */
  exp: number;
}

export interface ProductRow {
  id: string;
  name: string;
  short: string;
  meat: string;
  price: number;
  description: string;
  img: string;
  stock: number;
  tone: string;
  position: number;
  updated_at: number;
}

export interface PublicProduct {
  id: string;
  name: string;
  short: string;
  meat: string;
  price: number;
  description: string;
  img: string;
  tone: string;
  /** stock AND meat live — the only thing the storefront may sell. */
  available: boolean;
  soldOut: boolean;
}

export interface AreaRow {
  id: number;
  name: string;
  fee: number;
  kind: 'rider' | 'pickup';
  position: number;
  active: number;
}

export interface OrderRow {
  id: string;
  seq: number;
  status: number;
  customer_name: string;
  customer_phone: string;
  county: string;
  constituency: string;
  area: string;
  street: string;
  landmark: string;
  rider_note: string;
  subtotal: number;
  discount: number;
  fee: number;
  total: number;
  coupon_code: string | null;
  receipt: string | null;
  payment_method: string | null;
  payment_ref: string | null;
  paid_at: number | null;
  tracking_token: string;
  prompts_sent: number;
  rider_name: string;
  rider_phone: string;
  created_at: number;
  updated_at: number;
  ready_at: number | null;
  dispatched_at: number | null;
  delivered_at: number | null;
}

export interface OrderItemRow {
  id: number;
  order_id: string;
  product_id: string;
  name: string;
  price: number;
  qty: number;
  note: string;
}

export type Campaign = 'standard' | 'christmas' | 'easter';
