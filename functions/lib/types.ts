/** Shared types for the Perfect Bite 254 Pages Functions API. */

export interface Env {
  /** D1 binding (wrangler.toml → [[d1_databases]] binding = "DB") */
  DB: D1Database;
  /** Pages static asset binding */
  ASSETS?: { fetch(request: Request): Promise<Response> };
  /** Deployment environment: "development" | "demo" | "preview" | "production" */
  ENVIRONMENT?: string;
  /** Explicit opt-in pitch/demo flag ("true" only in [env.demo]; ignored when ENVIRONMENT="production"). */
  DEMO_MODE?: string;
  /** Non-production sandbox iframe preview flag (never active when ENVIRONMENT="production"). */
  PREVIEW_FRAME_ALLOW?: string;
  /** HMAC key for session cookies (required in all non-demo environments, >= 16 chars). */
  SESSION_SECRET?: string;
  /** Optional owner credential: "<salt>:<sha256hex>", "sha256:<hex>" or bare hex. */
  OWNER_PIN_HASH?: string;
  /** Paystack secret key. Absent → automated M-Pesa STK is not live. */
  PAYSTACK_SECRET_KEY?: string;
  PAYSTACK_PUBLIC_KEY?: string;
  SITE_NAME?: string;
  /** Canonical origin used for canonical URLs, Open Graph images and Merchant feed. */
  SITE_URL?: string;
  SITE_ORIGIN?: string;
  /** IndexNow key. When set, menu/campaign/review saves ping search indexes. */
  INDEXNOW_KEY?: string;
}

export type Role = 'Kitchen' | 'Packing' | 'Dispatch' | 'Staff' | 'Admin';

/** Owner vs regular staff — the only permission split the UI enforces. */
export type AccountRole = 'admin' | 'staff';

export interface SessionPayload {
  k: 'staff' | 'owner';
  /** staff row id, or 'owner' for the legacy owner_credentials session */
  id: string;
  name?: string;
  role?: Role;
  username?: string;
  accountRole?: AccountRole;
  /**
   * Fingerprint of the credential + session_epoch the session was issued against.
   * Rotating PINs, pausing, or revoking immediately invalidates existing cookies.
   */
  fp?: string;
  /** unix seconds */
  exp: number;
}

export interface OwnerCredentialRow {
  id: number;
  pin_hash: string;
  pin_salt: string;
  session_epoch: number;
  updated_at: number;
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
  media_id?: string | null;
  created_at?: number;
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

export interface CouponRow {
  id: number;
  code: string;
  kind: 'pct' | 'fixed';
  pct: number;
  amount: number;
  min_spend: number;
  expires_at: number | null;
  active: number;
  max_uses: number | null;
  uses: number;
  created_at: number;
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
  claimed_receipt?: string | null;
  payment_method: string | null;
  payment_ref: string | null;
  paid_at: number | null;
  tracking_token: string;
  request_key?: string | null;
  prompts_sent: number;
  rider_name: string;
  rider_phone: string;
  utm_source?: string | null;
  utm_medium?: string | null;
  utm_campaign?: string | null;
  referrer?: string | null;
  created_at: number;
  updated_at: number;
  ready_at: number | null;
  dispatched_at: number | null;
  delivered_at: number | null;
  /** Expected completion time (ms). Set at checkout; NULL = derive from created_at. */
  expected_at?: number | null;
  cancelled_at?: number | null;
  cancel_reason?: string;
  refunded_at?: number | null;
  refund_amount?: number;
  refund_ref?: string;
  refund_reason?: string;
  support_note?: string;
}

/** One row of the unified `staff` table (owner + staff accounts, migration 0007). */
export interface AccountRow {
  id: string;
  name: string;
  role: Role;
  username: string | null;
  account_role: AccountRole;
  pin_hash: string;
  pin_salt: string;
  active: number;
  revoked: number;
  last_login: number | null;
  created_at: number;
  session_epoch: number;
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
