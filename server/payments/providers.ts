/**
 * Payment provider registry.
 *
 * Dodo Payments is Mavly's chosen provider. It is intentionally NOT
 * integrated yet: no SDK, API key, checkout call, webhook handler or refund
 * call exists in this module or anywhere else. This registry is the single
 * place that future integration code should read for provider identity and
 * capabilities, so the rest of the payments layer never hard-codes a vendor.
 *
 * Contract for the future integration (do not bypass it):
 *   * Only a trusted server-side writer (service-role key) inserts or updates
 *     public.mavly_payments and public.mavly_payment_refunds. Browsers have no
 *     write privilege.
 *   * Amounts are stored in minor units in the provider's original currency and
 *     are never FX-converted for display.
 *   * Captured/succeeded is the only revenue-bearing state; authorized is
 *     pending. A refunded payment keeps its gross amount and subtracts each
 *     verified refund exactly once.
 *   * Every provider event is recorded in public.mavly_payment_provider_events
 *     (unique per provider + event id) before it is processed, and payment
 *     states only move forward.
 *
 * Status is read-only today: the admin Payments page renders what the backend
 * has already verified and adds no new payment behaviour.
 */

export type PaymentProviderId = 'dodo' | 'razorpay';

/**
 * `planned` = the provider Mavly will integrate next, with no live calls.
 * `legacy` = an identifier that exists only on historical rows; also not
 * integrated by this codebase.
 */
export type PaymentProviderLifecycle = 'planned' | 'legacy';

export interface PaymentProviderDescriptor {
  id: PaymentProviderId;
  displayName: string;
  lifecycle: PaymentProviderLifecycle;
  /** False means no request is made to the provider from this codebase. */
  integrated: boolean;
  supportsPartialRefunds: boolean;
  supportsCreditPacks: boolean;
}

export const PAYMENT_PROVIDERS: Record<
  PaymentProviderId,
  PaymentProviderDescriptor
> = {
  dodo: {
    id: 'dodo',
    displayName: 'Dodo Payments',
    lifecycle: 'planned',
    integrated: false,
    supportsPartialRefunds: true,
    supportsCreditPacks: true,
  },
  razorpay: {
    id: 'razorpay',
    displayName: 'Razorpay',
    lifecycle: 'legacy',
    integrated: false,
    supportsPartialRefunds: true,
    supportsCreditPacks: true,
  },
};

/**
 * No provider is connected yet. The future Dodo integration sets this only
 * after its checkout, verification, webhook and refund paths all exist.
 */
export const ACTIVE_PAYMENT_PROVIDER: PaymentProviderId | null = null;

export interface PaymentProviderSummary {
  id: string;
  displayName: string;
  lifecycle: PaymentProviderLifecycle | 'unknown';
  integrated: boolean;
  known: boolean;
}

export function describePaymentProvider(id: string): PaymentProviderSummary {
  if (Object.prototype.hasOwnProperty.call(PAYMENT_PROVIDERS, id)) {
    const descriptor = PAYMENT_PROVIDERS[id as PaymentProviderId];
    return {
      id: descriptor.id,
      displayName: descriptor.displayName,
      lifecycle: descriptor.lifecycle,
      integrated: descriptor.integrated,
      known: true,
    };
  }

  // Rows written by a future provider stay visible instead of being relabelled
  // as one of the known providers.
  return {
    id,
    displayName: id,
    lifecycle: 'unknown',
    integrated: false,
    known: false,
  };
}

export function listPaymentProviderDescriptors(): PaymentProviderDescriptor[] {
  return Object.values(PAYMENT_PROVIDERS);
}
