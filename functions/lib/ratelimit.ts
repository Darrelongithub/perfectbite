/**
 * Fixed-window rate limiting in D1. Survives across edge locations (unlike a
 * per-isolate Map), which is what makes PIN guessing genuinely expensive.
 */
import type { Env } from './types';
import { tooMany } from './http';

export interface LimitResult {
  ok: boolean;
  remaining: number;
  retryAfter: number;
}

/**
 * Counts one hit against `bucket` and reports whether it is still allowed.
 * `limit` hits per `windowSeconds`; the first hit opens a new window.
 */
export async function hit(env: Env, bucket: string, limit: number, windowSeconds: number): Promise<LimitResult> {
  const now = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare('SELECT count, window_start FROM rate_limits WHERE bucket = ?')
    .bind(bucket)
    .first<{ count: number; window_start: number }>();

  if (!row || now - row.window_start >= windowSeconds) {
    await env.DB.prepare(
      `INSERT INTO rate_limits (bucket, count, window_start) VALUES (?, 1, ?)
       ON CONFLICT(bucket) DO UPDATE SET count = 1, window_start = excluded.window_start`
    )
      .bind(bucket, now)
      .run();
    return { ok: true, remaining: limit - 1, retryAfter: 0 };
  }

  if (row.count >= limit) {
    return { ok: false, remaining: 0, retryAfter: Math.max(1, windowSeconds - (now - row.window_start)) };
  }

  await env.DB.prepare('UPDATE rate_limits SET count = count + 1 WHERE bucket = ?').bind(bucket).run();
  return { ok: true, remaining: limit - row.count - 1, retryAfter: 0 };
}

/** Throws 429 when the bucket is exhausted. */
export async function enforce(
  env: Env,
  bucket: string,
  limit: number,
  windowSeconds: number,
  message = 'Too many attempts. Wait a few minutes and try again.'
): Promise<void> {
  const r = await hit(env, bucket, limit, windowSeconds);
  if (!r.ok) throw tooMany(`${message} (${Math.ceil(r.retryAfter / 60)} min)`);
}

/** Clear a bucket after a success so a legitimate user isn't punished. */
export async function clear(env: Env, bucket: string): Promise<void> {
  await env.DB.prepare('DELETE FROM rate_limits WHERE bucket = ?').bind(bucket).run();
}

export const LIMITS = {
  /** 5 failed PIN attempts per 10 minutes per IP */
  staffPin: { limit: 5, window: 600 },
  ownerPin: { limit: 5, window: 600 },
  /** order creation: generous but not infinite */
  createOrder: { limit: 20, window: 3600 },
  /** tracking lookup: stops phone/order enumeration */
  lookup: { limit: 15, window: 600 },
  /** coupon guessing */
  coupon: { limit: 20, window: 600 },
  /** STK push triggering */
  pay: { limit: 6, window: 600 },
  /** review submission: stops one connection spamming a delivered order */
  review: { limit: 5, window: 3600 }
} as const;
