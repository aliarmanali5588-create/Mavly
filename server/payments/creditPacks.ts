/**
 * Mavly credit pack catalog — the single server-side source of truth for
 * one-time credit purchases.
 *
 * A credit pack is a ONE-TIME purchase: it grants a fixed credit balance and
 * never creates or changes a subscription. The browser sends only a pack id;
 * the price, the credit quantity and the Dodo product id are resolved here.
 *
 * Display values are derived from these constants so the pricing card and the
 * ledger can never disagree.
 */

export const MAVLY_CREDIT_PACK_IDS = [
  'mini',
  'basic',
  'growth',
  'pro',
  'business',
  'enterprise',
] as const;

export type MavlyCreditPackId = (typeof MAVLY_CREDIT_PACK_IDS)[number];

export interface MavlyCreditPackDefinition {
  id: MavlyCreditPackId;
  name: string;
  /** One-time price in USD minor units (cents). Authoritative. */
  priceMinor: number;
  /** Credits granted on a verified successful payment. Authoritative. */
  credits: number;
  /** Environment variable holding the Dodo one-time product id. */
  productIdEnvVar:
    | 'DODO_CREDIT_MINI_PRODUCT_ID'
    | 'DODO_CREDIT_BASIC_PRODUCT_ID'
    | 'DODO_CREDIT_GROWTH_PRODUCT_ID'
    | 'DODO_CREDIT_PRO_PRODUCT_ID'
    | 'DODO_CREDIT_BUSINESS_PRODUCT_ID'
    | 'DODO_CREDIT_ENTERPRISE_PRODUCT_ID';
  /** The single pack highlighted as most popular. */
  mostPopular?: boolean;
}

export const MAVLY_CREDIT_PACKS: Record<
  MavlyCreditPackId,
  MavlyCreditPackDefinition
> = {
  mini: {
    id: 'mini',
    name: 'Mini',
    priceMinor: 500,
    credits: 20,
    productIdEnvVar: 'DODO_CREDIT_MINI_PRODUCT_ID',
  },
  basic: {
    id: 'basic',
    name: 'Basic',
    priceMinor: 1000,
    credits: 40,
    productIdEnvVar: 'DODO_CREDIT_BASIC_PRODUCT_ID',
  },
  growth: {
    id: 'growth',
    name: 'Growth',
    priceMinor: 2500,
    credits: 100,
    productIdEnvVar: 'DODO_CREDIT_GROWTH_PRODUCT_ID',
    mostPopular: true,
  },
  pro: {
    id: 'pro',
    name: 'Pro',
    priceMinor: 5000,
    credits: 200,
    productIdEnvVar: 'DODO_CREDIT_PRO_PRODUCT_ID',
  },
  business: {
    id: 'business',
    name: 'Business',
    priceMinor: 9500,
    credits: 400,
    productIdEnvVar: 'DODO_CREDIT_BUSINESS_PRODUCT_ID',
  },
  enterprise: {
    id: 'enterprise',
    name: 'Enterprise',
    priceMinor: 18500,
    credits: 800,
    productIdEnvVar: 'DODO_CREDIT_ENTERPRISE_PRODUCT_ID',
  },
};

/** Ordered catalog, matching the order shown in the dropdown. */
export const MAVLY_CREDIT_PACK_LIST: MavlyCreditPackDefinition[] =
  MAVLY_CREDIT_PACK_IDS.map((id) => MAVLY_CREDIT_PACKS[id]);

export const DEFAULT_CREDIT_PACK_ID: MavlyCreditPackId = 'growth';

/** Maps each pack to its product-id environment variable name. */
export const CREDIT_PACK_ENV_VARS: Record<
  MavlyCreditPackId,
  MavlyCreditPackDefinition['productIdEnvVar']
> = {
  mini: 'DODO_CREDIT_MINI_PRODUCT_ID',
  basic: 'DODO_CREDIT_BASIC_PRODUCT_ID',
  growth: 'DODO_CREDIT_GROWTH_PRODUCT_ID',
  pro: 'DODO_CREDIT_PRO_PRODUCT_ID',
  business: 'DODO_CREDIT_BUSINESS_PRODUCT_ID',
  enterprise: 'DODO_CREDIT_ENTERPRISE_PRODUCT_ID',
};

export function isMavlyCreditPackId(value: unknown): value is MavlyCreditPackId {
  return (
    typeof value === 'string' &&
    (MAVLY_CREDIT_PACK_IDS as readonly string[]).includes(value)
  );
}

/** Authoritative one-time price for a pack, in minor units. */
export function creditPackPriceMinor(id: MavlyCreditPackId): number {
  return MAVLY_CREDIT_PACKS[id].priceMinor;
}

/** Authoritative credit grant for a pack. */
export function creditPackCredits(id: MavlyCreditPackId): number {
  return MAVLY_CREDIT_PACKS[id].credits;
}

/**
 * The ledger `plan` column only allows Starter/Pro/Agency/Custom, so credit
 * pack payments are recorded with a null plan and purchase_type 'credit_pack'.
 */
export const CREDIT_PACK_PURCHASE_TYPE = 'credit_pack' as const;

/** Formats minor units as a plain USD string, e.g. 500 → "$5". */
export function formatUsdFromMinor(minor: number): string {
  const dollars = Math.round(minor) / 100;
  return `$${Number.isInteger(dollars) ? dollars : dollars.toFixed(2)}`;
}