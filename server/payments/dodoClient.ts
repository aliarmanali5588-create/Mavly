import { Decimal } from 'decimal.js';
import type { DodoPaymentsConfig } from '../config.ts';

/**
 * Minimal Dodo Payments REST client.
 *
 * Written against the documented REST API rather than an SDK so Mavly does not
 * take a new runtime dependency for four endpoints. Base URL comes from the
 * configured environment (`https://test.dodopayments.com` or
 * `https://live.dodopayments.com`); the API key is read server-side only and
 * is sent as a bearer token.
 *
 * Every response is validated before use: a malformed or partial payload
 * raises DodoApiError instead of being trusted.
 */

export class DodoApiError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(message: string, status: number, code: string | null = null) {
    super(message);
    this.name = 'DodoApiError';
    this.status = status;
    this.code = code;
  }
}

export class DodoNotConfiguredError extends Error {
  constructor(message = 'Dodo Payments is not configured on the server.') {
    super(message);
    this.name = 'DodoNotConfiguredError';
  }
}

/** A checkout session as returned by POST /checkouts. */
export interface DodoCheckoutSession {
  session_id: string;
  checkout_url: string | null;
}

/** The subset of a Dodo subscription Mavly persists. */
export interface DodoSubscription {
  subscription_id: string;
  status: string | null;
  currency: string | null;
  recurring_pre_tax_amount: number | null;
  next_billing_date: string | null;
  previous_billing_date: string | null;
  cancelled_at: string | null;
  cancel_at_next_billing_date: boolean | null;
  product_id: string | null;
  customer_id: string | null;
  customer_email: string | null;
  metadata: Record<string, unknown> | null;
}

/** The subset of a Dodo payment Mavly persists. */
export interface DodoPayment {
  payment_id: string;
  status: string | null;
  total_amount: number | null;
  tax: number | null;
  refunded_amount: number | null;
  currency: string | null;
  settlement_amount: number | null;
  settlement_currency: string | null;
  payment_method_type: string | null;
  subscription_id: string | null;
  product_id: string | null;
  /** The checkout session that produced this payment (our purchase key). */
  checkout_session_id: string | null;
  customer_id: string | null;
  customer_email: string | null;
  created_at: string | null;
  metadata: Record<string, unknown> | null;
  error_code: string | null;
  error_message: string | null;
}

/** The status of a hosted checkout session. */
export interface DodoCheckoutStatus {
  session_id: string | null;
  payment_id: string | null;
  payment_status: string | null;
}

export interface DodoChangePlanLineItem {
  id: string | null;
  type: string;
  name: string | null;
  description: string | null;
  product_id: string | null;
  currency: string;
  unit_price: number;
  quantity: number;
  proration_factor: number | null;
  tax: number | null;
  tax_rate: number | null;
  subtotal: number | null;
  total_amount: number;
}

export interface DodoFuturePaymentItem {
  billing_date: string | null;
  amount: number;
  currency: string | null;
  currency_explicit: boolean;
  tax: number | null;
  tax_inclusive: boolean | null;
}

export interface DodoPlanChangeAddonInput {
  addon_id: string;
  quantity: number;
}

export interface DodoPreviewNewPlan extends DodoSubscription {
  payment_frequency_interval: string | null;
  payment_frequency_count: number | null;
  subscription_period_interval: string | null;
  subscription_period_count: number | null;
}

export interface DodoChangePlanPreview {
  immediate_charge: {
    summary: {
      total_amount: number;
      currency: string;
      tax: number | null;
      settlement_amount: number | null;
      settlement_currency: string | null;
      settlement_tax: number | null;
      customer_credits: number | null;
      customer_credits_currency: string | null;
    };
    line_items: DodoChangePlanLineItem[];
  };
  future_payments: DodoFuturePaymentItem[];
  new_plan: DodoPreviewNewPlan | null;
}

export interface DodoChangePlanResult {
  subscription: DodoSubscription | null;
  payment_id: string | null;
  payment_link: string | null;
  client_secret: string | null;
  expires_on: string | null;
}

const REQUEST_TIMEOUT_MS = 20000;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/** Dodo list endpoints return `{ items: [...] }`, older ones a bare array. */
function readList(value: unknown): Record<string, unknown>[] {
  const row = asRecord(value);
  const items = Array.isArray(value)
    ? value
    : Array.isArray(row.items)
      ? row.items
      : [];
  return items
    .filter((item) => item && typeof item === 'object')
    .map((item) => item as Record<string, unknown>);
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** CustomerLimitedDetailsResponse: `customer_id` and `email`. */
function readCustomer(value: unknown): { id: string | null; email: string | null } {
  const customer = asRecord(value);
  return {
    id: asString(customer.customer_id) ?? asString(customer.customerId),
    email: asString(customer.email),
  };
}

function normalizeSubscription(raw: unknown): DodoSubscription {
  const row = asRecord(raw);
  const subscriptionId = asString(row.subscription_id);
  if (!subscriptionId) {
    throw new DodoApiError(
      'Dodo returned a subscription without a subscription_id.',
      502
    );
  }
  const customer = readCustomer(row.customer);
  return {
    subscription_id: subscriptionId,
    status: asString(row.status),
    currency: asString(row.currency),
    recurring_pre_tax_amount: asNumber(row.recurring_pre_tax_amount),
    next_billing_date:
      asString(row.next_billing_date) ?? asString(row.current_period_end),
    previous_billing_date:
      asString(row.previous_billing_date) ?? asString(row.current_period_start),
    cancelled_at: asString(row.cancelled_at),
    cancel_at_next_billing_date:
      typeof row.cancel_at_next_billing_date === 'boolean'
        ? row.cancel_at_next_billing_date
        : null,
    product_id: asString(row.product_id),
    customer_id: customer.id,
    customer_email: customer.email,
    metadata: row.metadata ? asRecord(row.metadata) : null,
  };
}

function normalizePayment(raw: unknown): DodoPayment {
  const row = asRecord(raw);
  const paymentId = asString(row.payment_id);
  if (!paymentId) {
    throw new DodoApiError('Dodo returned a payment without a payment_id.', 502);
  }
  const customer = readCustomer(row.customer);
  const firstCartItem = Array.isArray(row.product_cart)
    ? asRecord(row.product_cart[0])
    : {};
  return {
    payment_id: paymentId,
    status: asString(row.status),
    total_amount: asNumber(row.total_amount),
    tax: asNumber(row.tax),
    refunded_amount: asNumber(row.refunded_amount),
    currency: asString(row.currency),
    settlement_amount: asNumber(row.settlement_amount),
    settlement_currency: asString(row.settlement_currency),
    payment_method_type:
      asString(row.payment_method_type) ?? asString(row.payment_method),
    subscription_id:
      asString(row.subscription_id) ??
      asString(Array.isArray(row.subscription_ids)
        ? row.subscription_ids[0]
        : null),
    product_id: asString(row.product_id) ?? asString(firstCartItem.product_id),
    checkout_session_id: asString(row.checkout_session_id),
    customer_id: customer.id,
    customer_email: customer.email,
    created_at: asString(row.created_at),
    metadata: row.metadata ? asRecord(row.metadata) : null,
    error_code: asString(row.error_code),
    error_message: asString(row.error_message),
  };
}

function normalizePreviewLineItems(
  raw: unknown,
  fallbackCurrency: string
): DodoChangePlanLineItem[] {
  if (!Array.isArray(raw)) return [];
  const items: DodoChangePlanLineItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const row = asRecord(entry);
    const currency = asString(row.currency) ?? fallbackCurrency;
    const unitPrice = asNumber(row.unit_price) ?? 0;
    const quantity = asNumber(row.quantity) ?? 1;
    const prorationFactor = asNumber(row.proration_factor);
    const tax = asNumber(row.tax);
    const taxRate = asNumber(row.tax_rate);
    const explicitSubtotal = asNumber(row.subtotal) ?? asNumber(row.amount);
    const explicitTotal = asNumber(row.total_amount);

    const computedSubtotal =
      explicitSubtotal !== null
        ? Math.round(explicitSubtotal)
        : Math.round(
            new Decimal(unitPrice)
              .times(quantity)
              .times(prorationFactor ?? 1)
              .toNumber()
          );

    const computedTotal =
      explicitTotal !== null
        ? Math.round(explicitTotal)
        : Math.round(new Decimal(computedSubtotal).plus(tax ?? 0).toNumber());

    items.push({
      id: asString(row.id) ?? asString(row.addon_id) ?? asString(row.product_id),
      type: asString(row.type) ?? 'subscription',
      name: asString(row.name) ?? asString(row.title),
      description: asString(row.description),
      product_id: asString(row.product_id),
      currency,
      unit_price: Math.round(unitPrice),
      quantity,
      proration_factor: prorationFactor,
      tax: tax !== null ? Math.round(tax) : null,
      tax_rate: taxRate,
      subtotal: explicitSubtotal !== null ? Math.round(explicitSubtotal) : computedSubtotal,
      total_amount: computedTotal,
    });
  }
  return items;
}

function normalizePreviewNewPlan(
  raw: unknown,
  fallbackSubscriptionId: string
): DodoPreviewNewPlan | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = asRecord(raw);
  if (Object.keys(row).length === 0) return null;
  const sub = normalizeSubscription({
    subscription_id: asString(row.subscription_id) ?? fallbackSubscriptionId,
    ...row,
  });
  return {
    ...sub,
    payment_frequency_interval: asString(row.payment_frequency_interval),
    payment_frequency_count: asNumber(row.payment_frequency_count),
    subscription_period_interval: asString(row.subscription_period_interval),
    subscription_period_count: asNumber(row.subscription_period_count),
  };
}

function normalizeFuturePayments(raw: unknown): DodoFuturePaymentItem[] {
  if (!Array.isArray(raw)) return [];
  const items: DodoFuturePaymentItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const row = asRecord(entry);
    const totalVal = asNumber(row.total_amount);
    const amountVal = asNumber(row.amount);
    const amount = totalVal ?? amountVal;
    if (amount === null) continue;
    const explicitCurrency = asString(row.currency);
    items.push({
      billing_date:
        asString(row.billing_date) ??
        asString(row.date) ??
        asString(row.next_billing_date),
      amount: Math.round(amount),
      currency: explicitCurrency,
      currency_explicit: Boolean(explicitCurrency),
      tax: asNumber(row.tax) !== null ? Math.round(asNumber(row.tax)!) : null,
      tax_inclusive:
        typeof row.tax_inclusive === 'boolean'
          ? row.tax_inclusive
          : totalVal !== null
            ? true
            : null,
    });
  }
  return items;
}

function buildDodoPlanChangeFinancialBody(input: {
  productId: string;
  quantity?: number;
  prorationBillingMode:
    | 'prorated_immediately'
    | 'prorated_immediately_keep_cycle'
    | 'full_immediately'
    | 'difference_immediately'
    | 'do_not_bill';
  adaptiveCurrencyFeesInclusive?: boolean | null;
  discountCodes?: string[];
  addons?: DodoPlanChangeAddonInput[];
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    product_id: input.productId,
    quantity: input.quantity ?? 1,
    proration_billing_mode: input.prorationBillingMode,
  };
  if (typeof input.adaptiveCurrencyFeesInclusive === 'boolean') {
    body.adaptive_currency_fees_inclusive = input.adaptiveCurrencyFeesInclusive;
  }
  if (input.discountCodes && input.discountCodes.length > 0) {
    body.discount_codes = input.discountCodes;
  }
  if (input.addons && input.addons.length > 0) {
    body.addons = input.addons;
  }
  return body;
}

export interface DodoClientOptions {
  /** Overrides the base URL. Used by tests to point at a local stub. */
  baseUrl?: string;
  /** Injected fetch, mainly for tests. */
  fetchImpl?: typeof fetch;
}

export class DodoClient {
  private readonly config: DodoPaymentsConfig;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(config: DodoPaymentsConfig, options: DodoClientOptions = {}) {
    this.config = config;
    this.baseUrl = (options.baseUrl ?? config.baseUrl).replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    idempotencyKey?: string
  ): Promise<T> {
    if (!this.config.apiKey) {
      throw new DodoNotConfiguredError();
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.config.apiKey}`,
      Accept: 'application/json',
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    // Dodo supports an Idempotency-Key header; a repeated checkout POST with
    // the same key returns the original session instead of opening a second one.
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw new DodoApiError(
        `Dodo Payments could not be reached: ${
          err instanceof Error ? err.message : 'network error'
        }`,
        502
      );
    }

    const text = await response.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }

    if (!response.ok) {
      const payload = asRecord(parsed);
      const message =
        asString(payload.message) ??
        asString(payload.error) ??
        `Dodo Payments returned HTTP ${response.status}.`;
      // Log server-side detail only; the caller decides what is safe to show.
      console.error('[dodo] request failed', {
        method,
        path,
        status: response.status,
        message,
      });
      throw new DodoApiError(message, response.status, asString(payload.code));
    }

    return parsed as T;
  }

  /**
   * Creates a hosted checkout session for exactly one subscription product.
   * `productId` is resolved server-side from the plan; the browser never sends
   * a product id, price or amount.
   */
  async createSubscriptionCheckout(input: {
    productId: string;
    customerId?: string | null;
    customerEmail: string;
    customerName?: string | null;
    /** Server-derived metadata, e.g. the Mavly user id. */
    metadata: Record<string, unknown>;
    /** Stable per checkout attempt, so retries cannot open two sessions. */
    idempotencyKey: string;
    /** Optional server-validated return URL preserving job/attempt context. */
    returnUrl?: string;
    /** Optional explicit billing currency; otherwise Dodo Adaptive Currency applies. */
    billingCurrency?: string | null;
  }): Promise<DodoCheckoutSession> {
    const body: Record<string, unknown> = {
      product_cart: [{ product_id: input.productId, quantity: 1 }],
      customer: input.customerId
        ? { customer_id: input.customerId }
        : {
            email: input.customerEmail,
            ...(input.customerName ? { name: input.customerName } : {}),
          },
      confirm: false,
      metadata: input.metadata,
      return_url: input.returnUrl ?? this.config.successUrl,
      ...(input.billingCurrency ? { billing_currency: input.billingCurrency } : {}),
    };

    const payload = await this.request<unknown>(
      'POST',
      '/checkouts',
      body,
      input.idempotencyKey
    );

    const row = asRecord(payload);
    const sessionId = asString(row.session_id);
    const checkoutUrl = asString(row.checkout_url);
    if (!sessionId || !checkoutUrl) {
      throw new DodoApiError(
        'Dodo Payments did not return a hosted checkout URL.',
        502
      );
    }
    return { session_id: sessionId, checkout_url: checkoutUrl };
  }

  /**
   * Creates a hosted checkout for a ONE-TIME product (a credit pack).
   *
   * A one-time product produces a payment, not a subscription: no mandate is
   * created and nothing recurs. `productId` is resolved server-side from the
   * pack catalog, and the price and credit quantity never travel from the
   * browser.
   */
  async createOneTimeCheckout(input: {
    productId: string;
    customerId?: string | null;
    customerEmail: string;
    customerName?: string | null;
    metadata: Record<string, unknown>;
    idempotencyKey: string;
    /** Optional server-validated return URL preserving job/attempt context. */
    returnUrl?: string;
    /** Optional explicit billing currency; otherwise Dodo Adaptive Currency applies. */
    billingCurrency?: string | null;
  }): Promise<DodoCheckoutSession> {
    const body: Record<string, unknown> = {
      product_cart: [{ product_id: input.productId, quantity: 1 }],
      customer: input.customerId
        ? { customer_id: input.customerId }
        : {
            email: input.customerEmail,
            ...(input.customerName ? { name: input.customerName } : {}),
          },
      confirm: false,
      metadata: input.metadata,
      return_url: input.returnUrl ?? this.config.successUrl,
      ...(input.billingCurrency ? { billing_currency: input.billingCurrency } : {}),
    };

    const payload = await this.request<unknown>(
      'POST',
      '/checkouts',
      body,
      input.idempotencyKey
    );

    const row = asRecord(payload);
    const sessionId = asString(row.session_id);
    const checkoutUrl = asString(row.checkout_url);
    if (!sessionId || !checkoutUrl) {
      throw new DodoApiError(
        'Dodo Payments did not return a hosted checkout URL.',
        502
      );
    }
    return { session_id: sessionId, checkout_url: checkoutUrl };
  }

  async getSubscription(subscriptionId: string): Promise<DodoSubscription> {
    const payload = await this.request<unknown>(
      'GET',
      `/subscriptions/${encodeURIComponent(subscriptionId)}`
    );
    return normalizeSubscription(payload);
  }

  async getPayment(paymentId: string): Promise<DodoPayment> {
    const payload = await this.request<unknown>(
      'GET',
      `/payments/${encodeURIComponent(paymentId)}`
    );
    return normalizePayment(payload);
  }

  /**
   * Retrieves a hosted checkout session's outcome.
   *
   * A purchase row stores the session id returned at creation time, but the
   * payment id only exists once the customer pays. This call is what lets the
   * recovery sweep turn an old unfulfilled checkout into the payment that must
   * be credited.
   */
  async getCheckoutSession(sessionId: string): Promise<DodoCheckoutStatus> {
    const payload = await this.request<unknown>(
      'GET',
      `/checkouts/${encodeURIComponent(sessionId)}`
    );
    const row = asRecord(payload);
    return {
      session_id: asString(row.id) ?? asString(row.session_id),
      payment_id: asString(row.payment_id),
      payment_status: asString(row.payment_status),
    };
  }

  /** Lists payments for recovery. Filtered by customer when one is known. */
  async listPayments(input: {
    customerId?: string | null;
    productId?: string | null;
    status?: string | null;
    pageSize?: number;
  } = {}): Promise<DodoPayment[]> {
    const params = new URLSearchParams();
    if (input.customerId) params.set('customer_id', input.customerId);
    if (input.productId) params.set('product_id', input.productId);
    if (input.status) params.set('status', input.status);
    params.set(
      'page_size',
      String(Math.min(Math.max(1, Math.round(input.pageSize ?? 50)), 100))
    );
    const payload = await this.request<unknown>(
      'GET',
      `/payments?${params.toString()}`
    );
    return readList(payload)
      .map((row) => {
        try {
          return normalizePayment(row);
        } catch {
          return null;
        }
      })
      .filter((row): row is DodoPayment => row !== null);
  }

  /** Lists subscriptions for a customer, used to repair a lost activation. */
  async listSubscriptions(input: {
    customerId?: string | null;
    productId?: string | null;
    status?: string | null;
    pageSize?: number;
  } = {}): Promise<DodoSubscription[]> {
    const params = new URLSearchParams();
    if (input.customerId) params.set('customer_id', input.customerId);
    if (input.productId) params.set('product_id', input.productId);
    if (input.status) params.set('status', input.status);
    params.set(
      'page_size',
      String(Math.min(Math.max(1, Math.round(input.pageSize ?? 20)), 100))
    );
    const payload = await this.request<unknown>(
      'GET',
      `/subscriptions?${params.toString()}`
    );
    return readList(payload)
      .map((row) => {
        try {
          return normalizeSubscription(row);
        } catch {
          return null;
        }
      })
      .filter((row): row is DodoSubscription => row !== null);
  }

  /**
   * Previews the immediate proration and invoice summary for a subscription
   * plan change without mutating the subscription.
   */
  async previewChangePlan(input: {
    subscriptionId: string;
    productId: string;
    prorationBillingMode:
      | 'prorated_immediately'
      | 'prorated_immediately_keep_cycle'
      | 'full_immediately'
      | 'difference_immediately'
      | 'do_not_bill';
    quantity?: number;
    adaptiveCurrencyFeesInclusive?: boolean | null;
    discountCodes?: string[];
    addons?: DodoPlanChangeAddonInput[];
  }): Promise<DodoChangePlanPreview> {
    const payload = await this.request<unknown>(
      'POST',
      `/subscriptions/${encodeURIComponent(input.subscriptionId)}/change-plan/preview`,
      buildDodoPlanChangeFinancialBody(input)
    );

    const row = asRecord(payload);
    const immediateCharge = asRecord(row.immediate_charge);
    const summary = asRecord(immediateCharge.summary);
    const summaryCurrency = asString(summary.currency) ?? 'USD';
    const totalAmount = asNumber(summary.total_amount);
    if (totalAmount === null) {
      throw new DodoApiError(
        'Dodo preview response did not include an immediate charge total_amount.',
        502
      );
    }

    const lineItems = normalizePreviewLineItems(
      immediateCharge.line_items,
      summaryCurrency
    );
    const newPlan = normalizePreviewNewPlan(row.new_plan, input.subscriptionId);
    const futurePayments = normalizeFuturePayments(row.future_payments);

    return {
      immediate_charge: {
        summary: {
          total_amount: Math.round(totalAmount),
          currency: summaryCurrency,
          tax: asNumber(summary.tax) !== null ? Math.round(asNumber(summary.tax)!) : null,
          settlement_amount:
            asNumber(summary.settlement_amount) !== null
              ? Math.round(asNumber(summary.settlement_amount)!)
              : null,
          settlement_currency: asString(summary.settlement_currency),
          settlement_tax:
            asNumber(summary.settlement_tax) !== null
              ? Math.round(asNumber(summary.settlement_tax)!)
              : null,
          customer_credits:
            asNumber(summary.customer_credits) !== null
              ? Math.round(asNumber(summary.customer_credits)!)
              : null,
          customer_credits_currency: asString(summary.customer_credits_currency),
        },
        line_items: lineItems,
      },
      future_payments: futurePayments,
      new_plan: newPlan,
    };
  }

  /**
   * Changes a subscription's plan. `proration_billing_mode` is chosen by the
   * server, never by the client. Defaults to `on_payment_failure: 'prevent_change'`
   * so unpaid upgrades never appear active.
   */
  async changePlan(input: {
    subscriptionId: string;
    productId: string;
    prorationBillingMode:
      | 'prorated_immediately'
      | 'prorated_immediately_keep_cycle'
      | 'full_immediately'
      | 'difference_immediately'
      | 'do_not_bill';
    quantity?: number;
    adaptiveCurrencyFeesInclusive?: boolean | null;
    discountCodes?: string[];
    addons?: DodoPlanChangeAddonInput[];
    onPaymentFailure?: 'prevent_change' | 'apply_change';
    collectViaPaymentLink?: boolean;
    cancelOlderPaymentLink?: boolean;
    effectiveAt?: 'immediately' | 'next_billing_date';
    returnUrl?: string;
    idempotencyKey: string;
  }): Promise<DodoChangePlanResult> {
    const body: Record<string, unknown> = {
      ...buildDodoPlanChangeFinancialBody(input),
      on_payment_failure: input.onPaymentFailure ?? 'prevent_change',
    };
    if (input.collectViaPaymentLink) {
      body.collect_via_payment_link = true;
      body.effective_at = input.effectiveAt ?? 'immediately';
      if (input.cancelOlderPaymentLink !== undefined) {
        body.cancel_older_payment_link = input.cancelOlderPaymentLink;
      }
      if (input.returnUrl) {
        body.return_url = input.returnUrl;
      }
    } else if (input.effectiveAt) {
      body.effective_at = input.effectiveAt;
    }

    const payload = await this.request<unknown>(
      'POST',
      `/subscriptions/${encodeURIComponent(input.subscriptionId)}/change-plan`,
      body,
      input.idempotencyKey
    );

    const row = asRecord(payload);
    return {
      subscription: row.subscription_id ? normalizeSubscription(row) : null,
      payment_id: asString(row.payment_id),
      payment_link: asString(row.payment_link),
      client_secret: asString(row.client_secret),
      expires_on: asString(row.expires_on),
    };
  }

  /**
   * Cancels a subscription. `cancel_at_next_billing_date: true` keeps access
   * until the paid period ends, which is what Mavly's "cancel" button does.
   */
  async cancelSubscription(input: {
    subscriptionId: string;
    cancelAtNextBillingDate: boolean;
    idempotencyKey: string;
  }): Promise<DodoSubscription> {
    const payload = await this.request<unknown>(
      'PATCH',
      `/subscriptions/${encodeURIComponent(input.subscriptionId)}`,
      { cancel_at_next_billing_date: input.cancelAtNextBillingDate },
      input.idempotencyKey
    );
    return normalizeSubscription(payload);
  }

  /** Opens the Dodo-hosted customer billing portal. */
  async createCustomerPortalSession(input: {
    customerId: string;
    returnUrl?: string;
  }): Promise<{ link: string }> {
    const params = new URLSearchParams();
    if (input.returnUrl) params.set('return_url', input.returnUrl);
    const query = params.toString();
    const payload = await this.request<unknown>(
      'POST',
      `/customers/${encodeURIComponent(input.customerId)}/customer-portal/session${
        query ? `?${query}` : ''
      }`
    );
    const link = asString(asRecord(payload).link);
    if (!link) {
      throw new DodoApiError(
        'Dodo Payments did not return a billing portal link.',
        502
      );
    }
    return { link };
  }

  /**
   * Verifies a product exists, is a subscription product, and returns its
   * authoritative price. Used to reconcile what was actually sold.
   */
  async getProduct(productId: string): Promise<{
    product_id: string;
    is_recurring: boolean;
    price: number | null;
    currency: string | null;
    tax_inclusive: boolean | null;
  }> {
    const payload = await this.request<unknown>(
      'GET',
      `/products/${encodeURIComponent(productId)}`
    );
    const row = asRecord(payload);
    const id = asString(row.product_id);
    if (!id) {
      throw new DodoApiError('Dodo returned a product without a product_id.', 502);
    }
    const nestedPrice = asRecord(row.price);
    const priceDetail = asRecord(row.price_detail);
    return {
      product_id: id,
      is_recurring: row.is_recurring === true,
      price:
        asNumber(row.price) ??
        asNumber(nestedPrice.price) ??
        asNumber(priceDetail.price),
      currency:
        asString(row.currency) ??
        asString(nestedPrice.currency) ??
        asString(priceDetail.currency),
      tax_inclusive:
        typeof row.tax_inclusive === 'boolean'
          ? row.tax_inclusive
          : typeof row.is_tax_inclusive === 'boolean'
            ? row.is_tax_inclusive
            : null,
    };
  }
}