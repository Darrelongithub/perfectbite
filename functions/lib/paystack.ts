/**
 * Paystack Kenya M-Pesa STK push, OTP submission, transaction verify,
 * signed webhook verification, and refund initiation.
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

export const stkLive = (env: Env): boolean =>
  Boolean(env.PAYSTACK_SECRET_KEY && env.PAYSTACK_SECRET_KEY.trim().length > 10);

export function paystackMode(env: Env): 'live' | 'test' | 'unconfigured' {
  const key = (env.PAYSTACK_SECRET_KEY ?? '').trim();
  if (key.length <= 10) return 'unconfigured';
  if (key.startsWith('sk_live_')) return 'live';
  return 'test';
}

/**
 *   active   — Paystack secret present: a real STK prompt can be sent.
 *   manual   — no secret, but Pochi/Till/Paybill is published: the customer
 *              pays from their phone and pastes the confirmation code.
 *   receipts — nothing published to customers; only staff/owner may record a
 *              receipt they verified by hand (`offline = 1`). A customer who
 *              is not phoned by the kitchen has no way to pay, so this is a
 *              configuration gap, not a working state.
 *   awaiting — nothing configured at all.
 */
export type MpesaState = 'active' | 'manual' | 'receipts' | 'awaiting';

export interface MpesaStatus {
  state: MpesaState;
  label: string;
  stkLive: boolean;
  mode: 'live' | 'test' | 'unconfigured';
  tillConfigured: boolean;
  paybillConfigured: boolean;
  pochiConfigured: boolean;
  /** Lipa na M-Pesa details the customer is actually told to use. */
  manualDetailsConfigured: boolean;
  /** `offline = 1`: staff/owner may record a hand-verified receipt. */
  offlineEnabled: boolean;
  /** An automated prompt or published manual details exist. */
  customerCanPay: boolean;
  /**
   * The customer may paste a confirmation code for the kitchen to verify:
   * when Lipa na M-Pesa details are published, when the owner has switched
   * manual receipts on, or when no automated rail exists (so an order is never
   * stranded with no way to prove payment).
   */
  customerCanClaim: boolean;
}

/**
 * Owner-facing M-Pesa readiness. The secret key itself is NEVER read here
 * beyond its presence/mode — it lives only as a Cloudflare Pages secret
 * (PAYSTACK_SECRET_KEY) and is never stored in D1 or returned by any API.
 */
export function mpesaStatus(
  env: Env,
  settings: Record<string, string> = {},
): MpesaStatus {
  const live = stkLive(env);
  const mode = paystackMode(env);
  const tillConfigured = Boolean((settings.mpesa_till ?? '').trim());
  const paybillConfigured = Boolean((settings.mpesa_paybill ?? '').trim());
  const pochiConfigured = Boolean((settings.mpesa_pochi ?? '').trim());
  const offlineEnabled = settings.offline === '1';
  const manualDetailsConfigured = tillConfigured || paybillConfigured || pochiConfigured;
  const state: MpesaState = live
    ? 'active'
    : manualDetailsConfigured
      ? 'manual'
      : offlineEnabled
        ? 'receipts'
        : 'awaiting';
  const label =
    state === 'active'
      ? `Active — automated M-Pesa STK push (${mode} mode)`
      : state === 'manual'
        ? 'Manual M-Pesa — customers pay with the Lipa na M-Pesa details below and paste their confirmation code. Add PAYSTACK_SECRET_KEY for automated STK prompts.'
        : state === 'receipts'
          ? 'Staff can record M-Pesa receipts, but no Pochi/Till/Paybill is published — customers have no payment details. Add one below.'
          : 'Awaiting setup — add Pochi la Biashara, Till or Paybill below, or set PAYSTACK_SECRET_KEY for automated STK push';
  return {
    state,
    label,
    stkLive: live,
    mode,
    tillConfigured,
    paybillConfigured,
    pochiConfigured,
    manualDetailsConfigured,
    offlineEnabled,
    customerCanPay: live || manualDetailsConfigured,
    customerCanClaim: manualDetailsConfigured || offlineEnabled || !live,
  };
}

/** E.164 for Paystack: 0712… → +254712… */
export function toE164(kePhone: string): string {
  return '+254' + kePhone.replace(/^0/, '');
}

/** A stable synthetic address; Paystack requires one per charge. */
export const chargeEmail = (orderId: string): string =>
  `${orderId.toLowerCase()}@orders.perfectbite.co.ke`;

export async function triggerCharge(env: Env, order: OrderRow): Promise<ChargeResult> {
  const secret = env.PAYSTACK_SECRET_KEY?.trim();
  if (!secret) {
    return {
      ok: false,
      message: 'Automated M-Pesa prompts are not configured yet.',
      state: 'failed',
    };
  }

  const reference = `${order.id}-${Date.now().toString(36).toUpperCase()}`;
  const payload = {
    email: chargeEmail(order.id),
    amount: order.total * 100, // KES cents
    currency: 'KES',
    reference,
    mobile_money: { phone: toE164(order.customer_phone), provider: 'mpesa' },
    metadata: {
      order_id: order.id,
      custom_fields: [
        { display_name: 'Order', variable_name: 'order_id', value: order.id },
        { display_name: 'Customer', variable_name: 'customer', value: order.customer_name },
      ],
    },
  };

  let res: Response;
  try {
    res = await fetch(`${PAYSTACK_BASE}/charge`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${secret}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
  } catch {
    return {
      ok: false,
      message: 'We could not reach M-Pesa. Try again, or resend the prompt.',
      state: 'failed',
    };
  }

  const body = (await res.json().catch(() => ({}))) as {
    status?: boolean;
    message?: string;
    data?: { reference?: string; status?: string; display_text?: string };
  };

  if (!res.ok || body.status === false) {
    return {
      ok: false,
      message: body.message ?? 'M-Pesa did not accept the prompt. Try again in a moment.',
      state: 'failed',
      reference: body.data?.reference,
    };
  }

  const status = (body.data?.status ?? '').toLowerCase();
  const state: ChargeResult['state'] =
    status === 'success'
      ? 'success'
      : status === 'send_otp' || status === 'send_birthday'
        ? 'send_otp'
        : 'pending';

  return {
    ok: true,
    reference: body.data?.reference || reference,
    message:
      body.data?.display_text ||
      (state === 'send_otp'
        ? 'Enter the OTP M-Pesa sent you.'
        : 'Check your phone for the M-Pesa prompt.'),
    state,
  };
}

/** Submit OTP when Paystack Charge returns `send_otp`. */
export async function submitChargeOtp(
  env: Env,
  reference: string,
  otp: string,
): Promise<ChargeResult> {
  const secret = env.PAYSTACK_SECRET_KEY?.trim();
  if (!secret) {
    return {
      ok: false,
      message: 'Automated M-Pesa prompts are not configured yet.',
      state: 'failed',
    };
  }
  let res: Response;
  try {
    res = await fetch(`${PAYSTACK_BASE}/charge/submit_otp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${secret}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ otp: otp.trim(), reference }),
    });
  } catch {
    return {
      ok: false,
      message: 'Could not reach Paystack to verify OTP. Try again.',
      state: 'failed',
    };
  }

  const body = (await res.json().catch(() => ({}))) as {
    status?: boolean;
    message?: string;
    data?: { reference?: string; status?: string; display_text?: string };
  };
  if (!res.ok || body.status === false) {
    return {
      ok: false,
      message: body.message ?? 'OTP verification failed. Check the code and try again.',
      state: 'failed',
      reference,
    };
  }
  const status = (body.data?.status ?? '').toLowerCase();
  const state: ChargeResult['state'] =
    status === 'success' ? 'success' : status === 'send_otp' ? 'send_otp' : 'pending';
  return {
    ok: true,
    reference: body.data?.reference || reference,
    message:
      body.data?.display_text ||
      (state === 'success'
        ? 'Payment confirmed.'
        : 'Check your phone to complete M-Pesa confirmation.'),
    state,
  };
}

/** True when the signature header matches HMAC-SHA512 of the raw body. */
export async function verifyWebhookSignature(
  env: Env,
  rawBody: string,
  header: string | null,
): Promise<boolean> {
  const secret = env.PAYSTACK_SECRET_KEY?.trim();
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

export async function verifyTransaction(
  env: Env,
  reference: string,
): Promise<{
  ok: boolean;
  status: string;
  amountMinor: number;
  currency: string;
  orderId: string | null;
}> {
  const secret = env.PAYSTACK_SECRET_KEY?.trim();
  if (!secret) {
    return { ok: false, status: 'disabled', amountMinor: 0, currency: '', orderId: null };
  }
  const res = await fetch(
    `${PAYSTACK_BASE}/transaction/verify/${encodeURIComponent(reference)}`,
    {
      headers: { authorization: `Bearer ${secret}` },
    },
  );
  const body = (await res.json().catch(() => ({}))) as {
    status?: boolean;
    data?: {
      status?: string;
      amount?: number;
      currency?: string;
      metadata?: { order_id?: string } | string;
    };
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
    orderId: orderId ? String(orderId).toUpperCase() : null,
  };
}

/** Optional server-to-server Paystack refund initiation for Paystack-settled orders. */
export async function initiatePaystackRefund(
  env: Env,
  transactionRef: string,
  amountKsh: number,
  note: string,
): Promise<{ ok: boolean; refundRef?: string; message: string }> {
  const secret = env.PAYSTACK_SECRET_KEY?.trim();
  if (!secret) {
    return { ok: false, message: 'PAYSTACK_SECRET_KEY is not configured.' };
  }
  let res: Response;
  try {
    res = await fetch(`${PAYSTACK_BASE}/refund`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${secret}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        transaction: transactionRef,
        amount: amountKsh * 100,
        currency: 'KES',
        merchant_note: note.slice(0, 200),
      }),
    });
  } catch {
    return { ok: false, message: 'Could not reach Paystack refund API.' };
  }
  const body = (await res.json().catch(() => ({}))) as {
    status?: boolean;
    message?: string;
    data?: { id?: number | string; transaction?: { reference?: string } };
  };
  if (!res.ok || !body.status) {
    return { ok: false, message: body.message || 'Paystack declined the refund request.' };
  }
  return {
    ok: true,
    refundRef: body.data?.id ? `PS-RF-${body.data.id}` : transactionRef,
    message: body.message || 'Paystack refund initiated.',
  };
}
