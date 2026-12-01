/**
 * Owner-configuration readiness — the single place that decides whether the
 * shop can actually take an order's payment and whether a customer can reach
 * the shop, and classifies every gap as either:
 *
 *   • `owner-config` — the owner has not filled something in yet
 *     (/admin/mpesa, /admin/settings). Not a code defect: the features exist,
 *     they are simply unconfigured.
 *   • `deployment`  — the deployment itself is wrong (missing SESSION_SECRET,
 *     unknown ENVIRONMENT, test Paystack key in production). Engineering task.
 *
 * Consumed by:
 *   • `GET /api/health`            → compact public summary (`readiness`)
 *   • `GET /api/admin/overview`    → full report for the owner dashboard
 *   • `GET /api/admin/settings`    → full report + generated contact links
 *   • `GET /api/admin/mpesa`       → payment half of the report
 *   • `GET /api/orders/:id`        → customer-facing payment/contact state
 *   • `GET /api/staff/board`       → what the order desk is allowed to do
 *
 * Nothing here reads a secret's value: Paystack readiness only inspects the
 * presence/shape of `PAYSTACK_SECRET_KEY`, exactly as `paystack.ts` does.
 */
import type { Env } from './types';
import { normalizePhone } from './catalog';
import { hasSessionSecret } from './crypto';
import { mpesaStatus, type MpesaState } from './paystack';

export type ReadyIssueKind = 'owner-config' | 'deployment';
export type ReadySeverity = 'blocking' | 'warning';

export interface ReadyIssue {
  key: string;
  kind: ReadyIssueKind;
  severity: ReadySeverity;
  /** What is wrong, in plain language. */
  message: string;
  /** Where the owner fixes it (a route or a Cloudflare Pages setting). */
  action: string;
}

/* ------------------------------------------------------------------------- */
/* Contact                                                                   */
/* ------------------------------------------------------------------------- */

export interface ContactActions {
  /** Normalised Kenyan numbers (07XXXXXXXX / 01XXXXXXXX) or '' when unusable. */
  whatsapp: string;
  phone: string;
  /** help_phone → phone → whatsapp, or '' when nothing is configured. */
  helpPhone: string;
  /** Ready-to-render links; '' when the underlying number is missing/broken. */
  whatsappLink: string;
  phoneLink: string;
  helpLink: string;
  /** True when at least one working contact action exists. */
  configured: boolean;
}

const EMPTY_CONTACT: ContactActions = {
  whatsapp: '',
  phone: '',
  helpPhone: '',
  whatsappLink: '',
  phoneLink: '',
  helpLink: '',
  configured: false,
};

/** `0712345678` → `https://wa.me/254712345678` ('' for anything unusable). */
export function waLink(local: string): string {
  const digits = String(local ?? '').replace(/\D/g, '');
  return /^0[17]\d{8}$/.test(digits) ? `https://wa.me/254${digits.slice(1)}` : '';
}

/** `0712345678` → `tel:+254712345678` ('' for anything unusable). */
export function telLink(local: string): string {
  const digits = String(local ?? '').replace(/\D/g, '');
  return /^0[17]\d{8}$/.test(digits) ? `tel:+254${digits.slice(1)}` : '';
}

/**
 * Contact actions the storefront may offer. Values that do not normalise to a
 * Kenyan number (empty, half-typed, or legacy rows written before validation
 * existed) are dropped, so the UI can never render a dead `wa.me`/`tel:` link
 * or send a customer to a WhatsApp number the shop does not monitor.
 */
export function contactActions(settings: Record<string, string> = {}): ContactActions {
  const rawWhatsapp = String(settings.whatsapp ?? '').trim();
  const rawPhone = String(settings.phone ?? '').trim();
  const rawHelp = String(settings.help_phone ?? '').trim();

  const whatsapp = normalizePhone(rawWhatsapp) ?? '';
  const phone = normalizePhone(rawPhone) ?? '';
  const helpPhone = normalizePhone(rawHelp) ?? (phone || whatsapp);

  const out: ContactActions = {
    ...EMPTY_CONTACT,
    whatsapp,
    phone,
    helpPhone,
    whatsappLink: waLink(whatsapp),
    phoneLink: telLink(phone),
    helpLink: telLink(helpPhone),
    configured: Boolean(whatsapp || phone),
  };
  return out;
}

/** True when a stored contact value is present but unusable (needs re-saving). */
export function brokenContactValues(settings: Record<string, string> = {}): string[] {
  const broken: string[] = [];
  for (const key of ['whatsapp', 'phone', 'help_phone'] as const) {
    const raw = String(settings[key] ?? '').trim();
    if (raw && !normalizePhone(raw)) broken.push(key);
  }
  return broken;
}

/* ------------------------------------------------------------------------- */
/* Payments                                                                  */
/* ------------------------------------------------------------------------- */

export type PaymentState = MpesaState;

export interface PaymentReadiness {
  /** Paystack secret present → an STK prompt can really be sent. */
  stkLive: boolean;
  mode: 'live' | 'test' | 'unconfigured';
  /** Published Lipa na M-Pesa details (what the customer is told to use). */
  pochi: string;
  till: string;
  paybill: string;
  /** pochi || till || paybill — the customer has something to pay with. */
  manualDetailsConfigured: boolean;
  /** `offline = 1` — staff/owner may record a receipt they verified by hand. */
  offlineReceipts: boolean;
  /** An automated prompt OR published manual details exist. */
  customerCanPay: boolean;
  /**
   * A customer may paste an M-Pesa confirmation code: always when manual
   * details are published, and also when no automated rail exists so an order
   * is never stranded without a way to prove payment.
   */
  customerCanClaim: boolean;
  state: PaymentState;
  /** What the customer is told about paying, in words the config supports. */
  customerMessage: string;
}

const MANUAL_MESSAGE =
  'When your pack is packed, your tracking page shows the exact amount and the Lipa na M-Pesa details (Pochi la Biashara, Till or Paybill). Pay from your phone, then paste the M-Pesa confirmation code there so the kitchen can verify it and release your rider.';

const ARRANGE_MESSAGE =
  'Nothing is charged when you order. When your pack is packed the kitchen contacts you on the number you ordered with to arrange M-Pesa payment; the rider is released once the payment is verified.';

export function paymentReadiness(
  env: Env,
  settings: Record<string, string> = {},
): PaymentReadiness {
  // `mpesaStatus` is the single source of truth for the payment state machine.
  const status = mpesaStatus(env, settings);
  return {
    stkLive: status.stkLive,
    mode: status.mode,
    pochi: String(settings.mpesa_pochi ?? '').trim(),
    till: String(settings.mpesa_till ?? '').trim(),
    paybill: String(settings.mpesa_paybill ?? '').trim(),
    manualDetailsConfigured: status.manualDetailsConfigured,
    offlineReceipts: status.offlineEnabled,
    customerCanPay: status.customerCanPay,
    customerCanClaim: status.customerCanClaim,
    state: status.state,
    customerMessage: status.stkLive
      ? status.manualDetailsConfigured
        ? 'When your pack is packed we send an M-Pesa prompt to your phone; enter your M-Pesa PIN and it is paid. If the prompt does not arrive, your tracking page shows the Lipa na M-Pesa details and a help line.'
        : 'When your pack is packed we send an M-Pesa prompt to your phone; enter your M-Pesa PIN and it is paid. If the prompt does not arrive, use the help line on your tracking page and we will sort it out.'
      : status.manualDetailsConfigured
        ? MANUAL_MESSAGE
        : ARRANGE_MESSAGE,
  };
}

/* ------------------------------------------------------------------------- */
/* Readiness report                                                          */
/* ------------------------------------------------------------------------- */

export interface ReadinessReport {
  environment: string;
  /** True when no *blocking* issue remains (owner configuration complete). */
  ready: boolean;
  issues: ReadyIssue[];
  blocking: ReadyIssue[];
  warnings: ReadyIssue[];
  /** Issues that are engineering/deployment problems rather than owner setup. */
  deploymentIssues: ReadyIssue[];
  payments: PaymentReadiness;
  contact: ContactActions;
}

const KNOWN_ENVIRONMENTS = new Set(['development', 'demo', 'preview', 'production']);

export function buildReadiness(
  env: Env,
  settings: Record<string, string> = {},
): ReadinessReport {
  const environment = String(env.ENVIRONMENT ?? '').trim().toLowerCase();
  const payments = paymentReadiness(env, settings);
  const contact = contactActions(settings);
  const issues: ReadyIssue[] = [];

  /* ---- payments: owner configuration ---------------------------------- */
  if (!payments.customerCanPay) {
    issues.push({
      key: 'payments.unconfigured',
      kind: 'owner-config',
      severity: 'blocking',
      message:
        'No usable payment method: automated M-Pesa prompts are off and no Pochi la Biashara, Till or Paybill is published. A customer whose pack is marked ready cannot pay.',
      action:
        'Open /admin/mpesa and add your Pochi la Biashara, Till or Paybill number (takes effect immediately), or set PAYSTACK_SECRET_KEY as a Cloudflare Pages secret for automated prompts.',
    });
  } else if (payments.stkLive && !payments.manualDetailsConfigured) {
    issues.push({
      key: 'payments.no_manual_fallback',
      kind: 'owner-config',
      severity: 'warning',
      message:
        'Automated M-Pesa prompts are on, but no Pochi/Till/Paybill fallback is published. If a prompt times out or is declined, the customer has no other way to pay from the tracking page.',
      action: 'Open /admin/mpesa and add at least one Lipa na M-Pesa option (Pochi la Biashara is recommended).',
    });
  }

  if (payments.stkLive && payments.mode === 'test' && environment === 'production') {
    issues.push({
      key: 'payments.test_key_in_production',
      kind: 'deployment',
      severity: 'warning',
      message:
        'This deployment is marked production but PAYSTACK_SECRET_KEY is a test key (sk_test_…), so no real money can move.',
      action:
        'Replace PAYSTACK_SECRET_KEY with the Paystack live secret key (sk_live_…) and redeploy, or treat this deployment as staging.',
    });
  }

  /* ---- contact: owner configuration ----------------------------------- */
  if (!contact.configured) {
    issues.push({
      key: 'contact.missing',
      kind: 'owner-config',
      severity: 'blocking',
      message:
        'No support contact is configured. The footer, /contact page, the tracker help button and the "delayed M-Pesa" help line all stay empty, so a customer with a payment problem has no way to reach the shop.',
      action:
        'Open /admin/settings and save a WhatsApp number and/or phone number (Kenyan format, e.g. 07XX XXX XXX).',
    });
  }
  for (const key of brokenContactValues(settings)) {
    issues.push({
      key: `contact.invalid.${key}`,
      kind: 'owner-config',
      severity: 'warning',
      message: `Stored ${key} is not a usable Kenyan number, so it is hidden from customers.`,
      action: `Open /admin/settings (or /admin/mpesa for help_phone) and re-enter ${key}.`,
    });
  }
  if (!String(settings.help_phone ?? '').trim() && contact.configured) {
    issues.push({
      key: 'contact.help_line_fallback',
      kind: 'owner-config',
      severity: 'warning',
      message:
        'No dedicated M-Pesa help line is set; customers waiting for a payment confirmation are told to call the storefront phone/WhatsApp number instead.',
      action: 'Optional: set the help line in /admin/mpesa if you want a separate number for payment issues.',
    });
  }

  /* ---- deployment / code configuration -------------------------------- */
  if (!hasSessionSecret(env)) {
    issues.push({
      key: 'session.secret_missing',
      kind: 'deployment',
      severity: 'blocking',
      message:
        'SESSION_SECRET is not configured on this deployment, so no session cookie can be signed or verified (owner and staff sign-in fails closed).',
      action:
        'Set SESSION_SECRET (32+ random characters) as a Cloudflare Pages secret, or in .dev.vars for local development, then redeploy.',
    });
  }
  if (!environment || !KNOWN_ENVIRONMENTS.has(environment)) {
    issues.push({
      key: 'environment.unknown',
      kind: 'deployment',
      severity: 'warning',
      message: `ENVIRONMENT is "${environment || '(unset)'}" — expected development, demo, preview or production.`,
      action: 'Set ENVIRONMENT in wrangler.toml [env.*.vars] (or Pages environment variables) and redeploy.',
    });
  }

  const blocking = issues.filter((i) => i.severity === 'blocking');
  const warnings = issues.filter((i) => i.severity === 'warning');

  return {
    environment: environment || 'production',
    ready: blocking.length === 0,
    issues,
    blocking,
    warnings,
    deploymentIssues: issues.filter((i) => i.kind === 'deployment'),
    payments,
    contact,
  };
}

/**
 * The subset safe to publish on the unauthenticated `GET /api/health`:
 * booleans and issue keys only — no phone numbers, no M-Pesa details, no
 * secret material.
 */
export function publicReadinessSummary(report: ReadinessReport) {
  return {
    ready: report.ready,
    environment: report.environment,
    payments: {
      state: report.payments.state,
      stkLive: report.payments.stkLive,
      mode: report.payments.mode,
      manualDetailsConfigured: report.payments.manualDetailsConfigured,
      offlineReceipts: report.payments.offlineReceipts,
      customerCanPay: report.payments.customerCanPay,
    },
    contact: {
      configured: report.contact.configured,
      hasWhatsApp: Boolean(report.contact.whatsapp),
      hasPhone: Boolean(report.contact.phone),
      hasHelpLine: Boolean(String(report.contact.helpPhone ?? '').trim()),
    },
    issues: report.issues.map((i) => ({
      key: i.key,
      kind: i.kind,
      severity: i.severity,
    })),
    blocking: report.blocking.map((i) => i.key),
  };
}
