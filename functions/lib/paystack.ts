/**
 * Paystack Kenya M-Pesa STK push + webhook verification.
 *
 * Charge:  POST https://api.paystack.co/charge
 *          { email, amount: total*100, currency: "KES",
 *            mobile_money: { phone: "+2547…", provider: "mpesa" },
 *            metadata: { order_id } }
 *
 * Webhook: POST /api/webhooks/paystack, header x-paystack-signature =
 *          HMAC-SHA512(raw body, PAYSTACK_SECRET_KEY)
 *
 * Both the webhook and the verify path pass through markPaid(), so a forged or
 * replayed event cannot skip the receipt-uniqueness guard.
 */
import type { Env, OrderRow } from './types';
import { hmacHex, safeEqual } from './crypto';

export const PAYSTACK_BASE = 'https://api.paystack.co';

export interface ChargeResult {
  ok: boolean;
  reference?: string;
  message: string;
  /** "send_otp" | "pending" | "success" | "failed" */
  state: 'pending' | 'send_otp' | 'success' | 'failed';
}

export const stkLive = (env: Env): boolean => Boolean(env.PAYSTACK_SECRET_KEY && env.PAYSTACK_SECRET_KEY.trim());

/** E.164 for Paystack: 0712… → +254712… */
export function toE164(kePhone: string): string {
  return '+254' + kePhone.replace(/^0/, '');
}

/** A stable synthetic address; Paystack requires one per charge. */
export const chargeEmail = (orderId: string): string =>
  `${orderId.toLowerCase()}@orders.perfectbite.co.ke`;

export async function triggerCharge(env: Env, order: OrderRow): Promise<ChargeResult> {
  const secret = env.PAYSTACK_SECRET_KEY;
  if (!secret) return { ok: false, message: 'Card and M-Pesa payments are not switched on yet.', state: 'failed' };

  const payload = {
    email: chargeEmail(order.id),
    amount: order.total * 100, // Paystack works in the currency's smallest unit
    currency: 'KES',
    mobile_money: { phone: toE164(order.customer_phone), provider: 'mpesa' },
    metadata: {
      order_id: order.id,
      custom_fields: [
        { display_name: 'Order', variable_name: 'order_id', value: order.id },
        { display_name: 'Customer', variable_name: 'customer', value: order.customer_name }
      ]
    }
  };

  let res: Response;
  try {
    res = await fetch(`${PAYSTACK_BASE}/charge`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${secret}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify(payload)
    });
  } catch {
    return { ok: false, message: 'We could not reach M-Pesa. Try again, or resend the prompt.', state: 'failed' };
  }

  const body = (await res.json().catch(() => ({}))) as {
    status?: boolean;
    message?: string;
    data?: { reference?: string; status?: string };
  };

  if (!res.ok || body.status === false) {
    return {
      ok: false,
      message: body.message ?? 'M-Pesa did not accept the prompt. Try again in a moment.',
      state: 'failed',
      reference: body.data?.reference
    };
  }

  const status = (body.data?.status ?? '').toLowerCase();
  const state: ChargeResult['state'] =
    status === 'success' ? 'success' : status === 'send_otp' || status === 'send_birthday' ? 'send_otp' : 'pending';

  return {
    ok: true,
    reference: body.data?.reference,
    message: state === 'send_otp' ? 'Enter the OTP M-Pesa sent you.' : 'Check your phone for the M-Pesa prompt.',
    state
  };
}

/** True when the signature header matches HMAC-SHA512 of the raw body. */
export async function verifyWebhookSignature(env: Env, rawBody: string, header: string | null): Promise<boolean> {
  const secret = env.PAYSTACK_SECRET_KEY;
  if (!secret || !header) return false;
  const expected = await hmacHex(secret, rawBody, 'SHA-512');
  return safeEqual(expected, header.trim().toLowerCase());
}

export interface PaystackEvent {
  event?: string;
  data?: {
    reference?: string;
    status?: string;
    amount?: number;
    currency?: string;
    metadata?: { order_id?: string } | string;
    customer?: { email?: string };
    gateway_response?: string;
  };
}

export function orderIdFromEvent(event: PaystackEvent): string | null {
  const meta = event.data?.metadata;
  const metaObj = typeof meta === 'string' ? safeJson(meta) : meta;
  const fromMeta = metaObj?.order_id;
  if (fromMeta && /^PB-\d+$/.test(String(fromMeta).trim().toUpperCase())) {
    return String(fromMeta).trim().toUpperCase();
  }
  return null;
}

function safeJson(s: string): { order_id?: string } | null {
  try {
    return JSON.parse(s) as { order_id?: string };
  } catch {
    return null;
  }
}

/**
 * Ask Paystack for the authoritative state of a transaction, so a customer's
 * browser can confirm its own payment without waiting for the webhook.
 */
export async function verifyTransaction(
  env: Env,
  reference: string
): Promise<{ ok: boolean; status: string; amountMinor: number; currency: string; orderId: string | null }> {
  const secret = env.PAYSTACK_SECRET_KEY;
  if (!secret) return { ok: false, status: 'disabled', amountMinor: 0, currency: '', orderId: null };
  const res = await fetch(`${PAYSTACK_BASE}/transaction/verify/${encodeURIComponent(reference)}`, {
    headers: { authorization: `Bearer ${secret}` }
  });
  const body = (await res.json().catch(() => ({}))) as {
    status?: boolean;
    data?: { status?: string; amount?: number; currency?: string; metadata?: { order_id?: string } | string };
  };
  const status = (body.data?.status ?? '').toLowerCase();
  const meta = body.data?.metadata;
  const orderId =
    typeof meta === 'string' ? (safeJson(meta)?.order_id ?? null) : (meta?.order_id ?? null);
  return {
    ok: Boolean(body.status),
    status,
    amountMinor: Number(body.data?.amount ?? 0),
    currency: String(body.data?.currency ?? '').toUpperCase(),
    orderId: orderId ? String(orderId).toUpperCase() : null
  };
}
