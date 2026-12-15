/**
 * Mavly billing API client (browser).
 *
 * The browser never sends a price, an amount or a product id: it sends a plan
 * id and a billing cycle, and the server decides what is charged. Entitlements
 * are only ever read back from the server.
 */

export type MavlyPlanId = 'starter' | 'pro' | 'agency';
export type MavlyBillingCycle = 'monthly' | 'yearly';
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
  status: string;
  description: string | null;
  paid_at: string | null;
  created_at: string | null;
  provider_subscription_id: string | null;
}

export interface BillingCheckout {
  checkoutUrl: string;
  sessionId: string;
  plan: MavlyPlanId;
  billingCycle: MavlyBillingCycle;
  amountMinor: number;
  currency: string;
}

export class BillingApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'BillingApiError';
    this.status = status;
    this.code = code;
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

function unwrap<T>(payload: {
  data: unknown;
  error: { errorCode: string; errorMessage: string } | null;
}, response: Response): T {
  if (!response.ok || payload.error) {
    throw new BillingApiError(
      payload.error?.errorMessage ?? 'The billing request failed.',
      response.status,
      payload.error?.errorCode ?? 'BILLING_REQUEST_FAILED'
    );
  }
  return payload.data as T;
}

export interface CheckoutReturnContext {
  resumeJob?: string;
  project?: string;
  checkoutRef?: string;
}

/** Creates a hosted checkout and returns its URL. */
export async function createBillingCheckout(
  accessToken: string,
  input: {
    plan: MavlyPlanId;
    cycle: MavlyBillingCycle;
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
 *
 * Used after a checkout returns, so a lost webhook cannot leave a paying
 * customer looking at the free plan. The server decides everything; this only
 * triggers the check and reads back the result.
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

export async function changeBillingPlan(
  accessToken: string,
  plan: MavlyPlanId
): Promise<{ plan: string; status: string; currentPeriodEnd: string | null }> {
  const response = await fetch('/api/billing/change-plan', {
    method: 'POST',
    headers: {
      ...authHeaders(accessToken),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ plan }),
  });
  return unwrap<{ plan: string; status: string; currentPeriodEnd: string | null }>(
    await readPayload(response),
    response
  );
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
  returnContext?: CheckoutReturnContext
): Promise<CreditPurchase> {
  const response = await fetch('/api/billing/credit-packs/checkout', {
    method: 'POST',
    headers: {
      ...authHeaders(accessToken),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      packId,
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
