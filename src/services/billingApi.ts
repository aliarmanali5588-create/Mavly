/**
 * Mavly billing API client (browser).
 *
 * The browser never sends a price, an amount or a product id: it sends a plan
 * id and a billing cycle, and the server decides what is charged. Entitlements
 * are only ever read back from the server.
 */

export type MavlyPlanId = 'starter' | 'pro' | 'agency';
export type MavlyBillingCycle = 'monthly' | 'yearly';

export interface PublicPlanOption {
  id: MavlyPlanId;
  name: string;
  tagline: string;
  currency: 'USD';
  monthlyMinor: number;
  yearlyMinor: number;
  monthlyCredits: number;
  features: readonly string[];
  monthlyAvailable?: boolean;
  yearlyAvailable?: boolean;
}

export interface PublicPlanCatalog {
  plans: PublicPlanOption[];
  billingConfigured: boolean;
}

export const MAVLY_OFFICIAL_PLAN_CATALOG: Record<MavlyPlanId, PublicPlanOption> = {
  starter: {
    id: 'starter',
    name: 'Starter',
    tagline: 'For individuals and small businesses.',
    currency: 'USD',
    monthlyMinor: 1900,
    yearlyMinor: 18240,
    monthlyCredits: 100,
    features: [
      'AI Website Generation',
      'Website Preview',
      'Production Publishing',
      'Mavly Subdomain',
      'Basic Website Templates',
      'Real Database & Backend',
      'Authentication & Forms',
      'AI Follow-up Editing',
    ],
  },
  pro: {
    id: 'pro',
    name: 'Pro',
    tagline: 'For freelancers and professional website builders.',
    currency: 'USD',
    monthlyMinor: 2900,
    yearlyMinor: 27840,
    monthlyCredits: 150,
    features: [
      'Everything in Starter',
      'Custom Domain',
      'Complete Source Code Download',
      'GitHub Integration',
      'All Available Templates',
      'Database Explorer',
      'Code Explorer',
      'Development & Production Environments',
      'Advanced Project Management',
    ],
  },
  agency: {
    id: 'agency',
    name: 'Agency',
    tagline: 'For freelancers and agencies managing multiple client projects.',
    currency: 'USD',
    monthlyMinor: 5900,
    yearlyMinor: 56640,
    monthlyCredits: 260,
    features: [
      'Everything in Pro',
      'Multiple Client Project Groups',
      'Higher Project Limits',
      'Client Project Organization',
      'Custom Domains for Client Projects',
      'GitHub Integration for Client Projects',
      'Priority Support',
      'Higher Usage Limits',
    ],
  },
};

export type MavlyCreditPackId =
  | 'mini'
  | 'basic'
  | 'growth'
  | 'pro'
  | 'business'
  | 'enterprise';

export interface CreditPackOption {
  id: MavlyCreditPackId;
  name: string;
  priceMinor: number;
  credits: number;
  mostPopular: boolean;
  available: boolean;
}

export interface CreditPackCatalog {
  packs: CreditPackOption[];
  defaultPackId: MavlyCreditPackId;
  balance: number;
  lifetimeGranted: number;
  provider: string | null;
  billingConfigured: boolean;
}

export interface CreditPurchase {
  checkoutUrl: string;
  sessionId: string;
  attemptId?: string;
  packId: MavlyCreditPackId;
  priceMinor: number;
  credits: number;
  currency: string;
}

export interface BillingSubscription {
  plan: string;
  status: string;
  currentPeriodEnd: string | null;
  cancelAtNextBillingDate: boolean;
  subscriptionId: string | null;
  billingCycle: string | null;
  provider: string | null;
  billingConfigured: boolean;
}

export interface BillingPaymentRecord {
  id: string;
  provider_payment_id: string;
  plan: string | null;
  amount_minor: number;
  currency: string;
  tax_minor?: number | null;
  subtotal_minor?: number | null;
  settlement_currency?: string | null;
  payment_method_type?: string | null;
  charge_type?: string | null;
  status: string;
  description: string | null;
  paid_at: string | null;
  created_at: string | null;
  provider_subscription_id: string | null;
}

export interface BillingCheckout {
  checkoutUrl: string;
  sessionId: string;
  attemptId?: string;
  plan: MavlyPlanId;
  billingCycle: MavlyBillingCycle;
  amountMinor: number;
  currency: string;
}

export interface ChangePlanPreviewLineItem {
  id: string | null;
  type: string;
  name: string | null;
  description: string | null;
  productId: string | null;
  currency: string;
  unitPriceMinor: number;
  quantity: number;
  prorationFactor: number | null;
  taxMinor: number | null;
  taxRate: number | null;
  subtotalMinor: number | null;
  totalAmountMinor: number;
  category: 'unused_credit' | 'new_plan_charge' | 'adjustment';
}

export interface ChangePlanFuturePaymentItem {
  billingDate: string | null;
  amountMinor: number;
  currency: string;
  taxMinor: number | null;
}

export interface ChangePlanPreview {
  previewId: string;
  previewedAt: string;
  expiresAt: string;
  currentPlan: string;
  currentPlanId: MavlyPlanId | null;
  currentCycle: MavlyBillingCycle;
  targetPlan: string;
  targetPlanId: MavlyPlanId;
  billingCycle: MavlyBillingCycle;
  targetProductId: string;
  isUpgrade: boolean;
  prorationBillingMode: string;
  policyNote: string;
  currentAmountMinor: number;
  targetAmountMinor: number;
  recurringPlanPrice: {
    amountMinor: number;
    currency: 'USD';
    interval: MavlyBillingCycle;
    providerRecurringAmountMinor: number | null;
    providerRecurringCurrency: string | null;
  };
  currentCredits: number;
  targetCredits: number;
  previewAvailable: boolean;
  immediateCharge: {
    totalAmountMinor: number;
    currency: string;
    subtotalAmountMinor: number;
    taxMinor: number | null;
    settlementAmountMinor: number | null;
    settlementCurrency: string | null;
    settlementTaxMinor: number | null;
    customerCreditsMinor: number | null;
    customerCreditsCurrency: string | null;
    unusedPlanCreditMinor: number | null;
    newPlanChargeMinor: number | null;
    lineItems: ChangePlanPreviewLineItem[];
  } | null;
  futurePayments: {
    nextBillingDate: string | null;
    nextRenewalAmountMinor: number | null;
    currency: string | null;
    taxMinor?: number | null;
    taxIncluded?: boolean | null;
    localizedConfirmed?: boolean;
    fallbackRecurringAmountMinor?: number;
    fallbackRecurringCurrency?: 'USD';
    items: ChangePlanFuturePaymentItem[];
  };
}

export interface ChangePlanPreviewSnapshot {
  previewId?: string;
  previewedAt: string;
  totalAmountMinor: number;
  currency: string;
  prorationBillingMode: string;
}

export type ChangePlanResult =
  | {
      requiresPaymentAction: true;
      checkoutUrl: string;
      paymentId: string | null;
      expiresOn: string | null;
      attemptId: string;
      subscriptionId: string;
      targetPlan: string;
      billingCycle: MavlyBillingCycle;
    }
  | {
      requiresPaymentAction: false;
      attemptId?: string;
      plan: string;
      status: string;
      billingCycle: string | null;
      currentPeriodEnd: string | null;
    };

export interface CheckoutStatusResult {
  found: boolean;
  status:
    | 'pending'
    | 'processing'
    | 'succeeded'
    | 'failed'
    | 'cancelled'
    | 'expired'
    | 'not_found';
  kind: 'subscription' | 'plan_change' | 'credit_pack' | null;
  attemptId: string | null;
  sessionId: string | null;
  paymentId: string | null;
  subscriptionId: string | null;
  targetPlan: string | null;
  targetBillingCycle: string | null;
  packId: string | null;
  amountMinor: number | null;
  currency: string | null;
  message: string;
  entitlement: {
    plan: string;
    status: string;
    currentPeriodEnd: string | null;
    billingCycle: string | null;
    subscriptionId: string | null;
  };
  credits: number | null;
}

export class BillingApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly data: unknown;

  constructor(
    message: string,
    status: number,
    code: string,
    data: unknown = null
  ) {
    super(message);
    this.name = 'BillingApiError';
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

function authHeaders(accessToken: string | null): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  return headers;
}

async function readPayload(response: Response): Promise<{
  data: unknown;
  error: { errorCode: string; errorMessage: string } | null;
}> {
  try {
    const json = (await response.json()) as {
      data?: unknown;
      errors?: { errorCode: string; errorMessage: string } | null;
    };
    return { data: json.data ?? null, error: json.errors ?? null };
  } catch {
    return { data: null, error: null };
  }
}

function unwrap<T>(
  payload: {
    data: unknown;
    error: { errorCode: string; errorMessage: string } | null;
  },
  response: Response
): T {
  if (!response.ok || payload.error) {
    throw new BillingApiError(
      payload.error?.errorMessage ?? 'The billing request failed.',
      response.status,
      payload.error?.errorCode ?? 'BILLING_REQUEST_FAILED',
      payload.data
    );
  }
  return payload.data as T;
}

export interface CheckoutReturnContext {
  resumeJob?: string;
  project?: string;
  checkoutRef?: string;
}

/** Reads the authoritative public subscription plan catalog from the server. */
export async function fetchBillingPlans(): Promise<PublicPlanCatalog> {
  const response = await fetch('/api/billing/plans', {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  });
  return unwrap<PublicPlanCatalog>(await readPayload(response), response);
}

/** Creates a hosted checkout and returns its URL. */
export async function createBillingCheckout(
  accessToken: string,
  input: {
    plan: MavlyPlanId;
    cycle: MavlyBillingCycle;
    attemptId?: string;
    returnContext?: CheckoutReturnContext;
  }
): Promise<BillingCheckout> {
  const response = await fetch('/api/billing/checkout', {
    method: 'POST',
    headers: {
      ...authHeaders(accessToken),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      plan: input.plan,
      cycle: input.cycle,
      ...(input.attemptId ? { attemptId: input.attemptId } : {}),
      ...(input.returnContext ? { returnContext: input.returnContext } : {}),
    }),
  });
  return unwrap<BillingCheckout>(await readPayload(response), response);
}

export async function fetchBillingSubscription(
  accessToken: string
): Promise<BillingSubscription> {
  const response = await fetch('/api/billing/subscription', {
    headers: authHeaders(accessToken),
    cache: 'no-store',
  });
  return unwrap<BillingSubscription>(await readPayload(response), response);
}

export async function fetchCheckoutStatus(
  accessToken: string,
  params: {
    attemptId?: string | null;
    sessionId?: string | null;
    paymentId?: string | null;
    subscriptionId?: string | null;
  }
): Promise<CheckoutStatusResult> {
  const search = new URLSearchParams();
  if (params.attemptId) search.set('attemptId', params.attemptId);
  if (params.sessionId) search.set('sessionId', params.sessionId);
  if (params.paymentId) search.set('paymentId', params.paymentId);
  if (params.subscriptionId) search.set('subscriptionId', params.subscriptionId);

  const response = await fetch(`/api/billing/checkout-status?${search.toString()}`, {
    headers: authHeaders(accessToken),
    cache: 'no-store',
  });
  return unwrap<CheckoutStatusResult>(await readPayload(response), response);
}

export interface BillingSyncResult {
  subscriptionsChecked: number;
  subscriptionRepaired: boolean;
  packsRecovered: number;
  paymentsChecked: number;
  errors: string[];
  entitlement: {
    plan: string;
    status: string;
    currentPeriodEnd: string | null;
    billingCycle: string | null;
  };
  credits: number | null;
}

/**
 * Asks the server to verify this user's purchases with the payment provider
 * and repair anything the webhook has not applied yet.
 */
export async function syncBilling(
  accessToken: string
): Promise<BillingSyncResult> {
  const response = await fetch('/api/billing/sync', {
    method: 'POST',
    headers: authHeaders(accessToken),
    cache: 'no-store',
  });
  return unwrap<BillingSyncResult>(await readPayload(response), response);
}

export async function fetchBillingPayments(
  accessToken: string
): Promise<BillingPaymentRecord[]> {
  const response = await fetch('/api/billing/payments', {
    headers: authHeaders(accessToken),
    cache: 'no-store',
  });
  const data = unwrap<{ payments: BillingPaymentRecord[] }>(
    await readPayload(response),
    response
  );
  return Array.isArray(data.payments) ? data.payments : [];
}

export async function createBillingPortalSession(
  accessToken: string
): Promise<string> {
  const response = await fetch('/api/billing/portal', {
    method: 'POST',
    headers: authHeaders(accessToken),
  });
  const data = unwrap<{ portalUrl: string }>(await readPayload(response), response);
  return data.portalUrl;
}

export async function cancelBillingSubscription(
  accessToken: string
): Promise<{ status: string; currentPeriodEnd: string | null }> {
  const response = await fetch('/api/billing/cancel', {
    method: 'POST',
    headers: authHeaders(accessToken),
  });
  return unwrap<{ status: string; currentPeriodEnd: string | null }>(
    await readPayload(response),
    response
  );
}

export async function previewBillingPlanChange(
  accessToken: string,
  plan: MavlyPlanId,
  cycle?: MavlyBillingCycle
): Promise<ChangePlanPreview> {
  const response = await fetch('/api/billing/change-plan/preview', {
    method: 'POST',
    headers: {
      ...authHeaders(accessToken),
      'Content-Type': 'application/json',
    },
    cache: 'no-store',
    body: JSON.stringify({
      plan,
      ...(cycle ? { cycle } : {}),
    }),
  });
  return unwrap<ChangePlanPreview>(await readPayload(response), response);
}

export async function changeBillingPlan(
  accessToken: string,
  plan: MavlyPlanId,
  input?: {
    cycle?: MavlyBillingCycle;
    attemptId?: string;
    returnContext?: CheckoutReturnContext;
    preview?: ChangePlanPreviewSnapshot;
  }
): Promise<ChangePlanResult> {
  const response = await fetch('/api/billing/change-plan', {
    method: 'POST',
    headers: {
      ...authHeaders(accessToken),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      plan,
      ...(input?.cycle ? { cycle: input.cycle } : {}),
      ...(input?.attemptId ? { attemptId: input.attemptId } : {}),
      ...(input?.returnContext ? { returnContext: input.returnContext } : {}),
      ...(input?.preview?.previewId ? { previewId: input.preview.previewId } : {}),
      ...(input?.preview ? { preview: input.preview } : {}),
    }),
  });
  return unwrap<ChangePlanResult>(await readPayload(response), response);
}

/** True when the server says a paid plan is currently in force. */
export function isPaidPlanActive(status: string): boolean {
  return status === 'active' || status === 'trialing';
}

/** Formats a renewal date for display, or null when there is none. */
export function formatRenewalDate(iso: string | null): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

/**
 * Reads the authoritative pack catalog. Prices, credit counts and the default
 * selection all come from the server; the browser never hardcodes them.
 */
export async function fetchCreditPackCatalog(
  accessToken: string
): Promise<CreditPackCatalog> {
  const response = await fetch('/api/billing/credit-packs', {
    headers: authHeaders(accessToken),
    cache: 'no-store',
  });
  return unwrap<CreditPackCatalog>(await readPayload(response), response);
}

/** Starts a one-time checkout for the selected pack. */
export async function createCreditPackPurchase(
  accessToken: string,
  packId: MavlyCreditPackId,
  returnContext?: CheckoutReturnContext,
  attemptId?: string
): Promise<CreditPurchase> {
  const response = await fetch('/api/billing/credit-packs/checkout', {
    method: 'POST',
    headers: {
      ...authHeaders(accessToken),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      packId,
      ...(attemptId ? { attemptId } : {}),
      ...(returnContext ? { returnContext } : {}),
    }),
  });
  return unwrap<CreditPurchase>(await readPayload(response), response);
}

/** Current balance plus the credit purchase history. */
export async function fetchCreditState(
  accessToken: string
): Promise<{ balance: number; lifetimeGranted: number; transactions: Array<Record<string, unknown>> }> {
  const response = await fetch('/api/billing/credits', {
    headers: authHeaders(accessToken),
    cache: 'no-store',
  });
  return unwrap<{ balance: number; lifetimeGranted: number; transactions: Array<Record<string, unknown>> }>(
    await readPayload(response),
    response
  );
}
