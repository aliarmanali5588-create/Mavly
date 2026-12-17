import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import {
  MAVLY_PLAN_IDS,
  type MavlyBillingCycle,
  type MavlyPlanId,
  resolveDodoBaseUrl,
  resolveDodoEnvironment,
} from './payments/plans.ts';
import {
  CREDIT_PACK_ENV_VARS,
  MAVLY_CREDIT_PACK_IDS,
  type MavlyCreditPackId,
} from './payments/creditPacks.ts';
import {
  resolveCreditEngineSettings,
  type CreditEngineSettings,
} from './credits/config.ts';
import {
  resolveCreditEngineV2Settings,
  type CreditEngineV2Settings,
} from './credits/v2/config.ts';
import {
  resolveReferralConfig,
  type ReferralConfig,
} from './referrals/config.ts';
import { resolveVercelConfig, type VercelConfig } from './vercel/config.ts';
import { resolveGitHubConfig, type GitHubConfig } from './github/config.ts';
import {
  resolveCloudflareConfig,
  type CloudflareConfig,
} from './cloudflare/config.ts';

export const VALID_AGENT_TIERS = [
  'auto',
  'cheap',
  'normal',
  'expensive',
] as const;

export type AgentTier = (typeof VALID_AGENT_TIERS)[number];

export interface CreditLimits {
  maxDevelopmentCreditsPerMonth: number | null;
  maxInfrastructureCreditsPerMonth: number | null;
}

export const DEFAULT_CONSERVATIVE_CREDIT_LIMITS: CreditLimits = {
  maxDevelopmentCreditsPerMonth: 250,
  maxInfrastructureCreditsPerMonth: 50,
};

/** Totalum refuses 0 and negative caps; null means "no cap". */
const MAX_CREDIT_LIMIT = 1_000_000;

export interface ServerConfig {
  port: number;
  isProd: boolean;
  hmacSecret: string;
  totalumApiKey: string;
  totalumBaseUrl: string;
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceRoleKey: string;
  supabaseAuthHookSecret: string;

  /** Dodo Payments server-side credentials. Never sent to the browser. */
  dodo: DodoPaymentsConfig;

  /** Credit engine settings and safety gates. Server-side only. */
  credits: CreditEngineSettings;

  /** Internal actual-cost Credit Engine V2 settings. Server-side only. */
  creditsV2: CreditEngineV2Settings;

  /** Referral attribution and reward settings. Server-side only. */
  referrals: ReferralConfig;

  /**
   * Vercel customer-website hosting. Tokens stay server-side; the feature flag
   * keeps publishing disabled until the pilot is verified.
   */
  vercel: VercelConfig;

  /** GitHub App source version control. Server-side only. */
  github: GitHubConfig;
  cloudflare: CloudflareConfig;
}

export type DodoEnvironment = 'test_mode' | 'live_mode';

export interface DodoPaymentsConfig {
  /** `DODO_PAYMENTS_API_KEY` — a test key starts with `dodo_test_`. */
  apiKey: string;
  /**
   * `DODO_PAYMENTS_WEBHOOK_KEY` — the endpoint signing secret (`whsec_...`).
   * Dodo's SDKs and docs call this the webhook key; Mavly accepts the
   * `DODO_PAYMENTS_WEBHOOK_SECRET` alias so either name works.
   */
  webhookKey: string;
  environment: DodoEnvironment;
  /** Base URL derived from the environment; never configured by hand. */
  baseUrl: string;
  /** Subscription product IDs resolved server-side. Never client-supplied. */
  productIds: Record<MavlyPlanId, string>;
  /** Yearly subscription product IDs, keyed by plan. */
  yearlyProductIds: Record<MavlyPlanId, string>;
  /** One-time credit pack product IDs, keyed by pack id. */
  creditPackProductIds: Record<MavlyCreditPackId, string>;
  /** Absolute URL the customer lands on after a completed checkout. */
  successUrl: string;
  /** Absolute URL the customer lands on after abandoning checkout. */
  cancelUrl: string;
}

export const DODO_TEST_BASE_URL = 'https://test.dodopayments.com';
export const DODO_LIVE_BASE_URL = 'https://live.dodopayments.com';

let envLoaded = false;

export function loadEnvFiles(): void {
  if (envLoaded) return;
  envLoaded = true;

  const cwd = process.cwd();
  const envLocalPath = path.resolve(cwd, '.env.local');
  const envPath = path.resolve(cwd, '.env');

  if (fs.existsSync(envLocalPath)) {
    dotenv.config({ path: envLocalPath });
  }
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath });
  }
}

const JWT_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/**
 * Dodo issues every product id with the `pdt_` prefix, e.g.
 * `pdt_R8AWMPiV8RyJElcCKvAID` (see
 * https://docs.dodopayments.com/api-reference/products/get-products-1).
 * Product *collections* use `pdc_` and are not checkout products, so they
 * are rejected here. The body is alphanumeric plus underscores: Dodo's own
 * docs show ids such as `pdt_subscription_monthly`.
 */
const DODO_PRODUCT_ID_PATTERN = /^pdt_[A-Za-z0-9_]+$/;

/** True for a well-formed Dodo product id. */
export function isDodoProductId(value: unknown): value is string {
  return typeof value === 'string' && DODO_PRODUCT_ID_PATTERN.test(value);
}

/**
 * Reads one product id from the environment.
 *
 * A malformed value is a configuration error, not a product id. It is
 * reported without echoing the value and treated as unset, so checkout for
 * that plan or pack stays disabled instead of sending Dodo an id it will
 * reject at payment time.
 *
 * `legacyVars` are alternative names for the same product. They exist because
 * deployments were configured with a different convention
 * (`DODO_PRODUCT_<PLAN>_<CYCLE>`) than the one this file originally read. The
 * canonical name wins when both are set, so correcting Vercel cannot be
 * undone by a stale duplicate. No value is ever logged, only variable names.
 */
function readProductId(envVar: string, legacyVars: readonly string[] = []): string {
  for (const name of [envVar, ...legacyVars]) {
    const raw = process.env[name]?.trim() ?? '';
    if (!raw) continue;
    if (!isDodoProductId(raw)) {
      console.warn(
        `[mavly-server] WARNING: ${name} is not a Dodo product id (expected the form pdt_...). ` +
          'Checkout for that product stays disabled until the value is corrected.'
      );
      continue;
    }
    return raw;
  }
  return '';
}

/**
 * Legacy service-role keys are JWTs whose payload role is `service_role`;
 * newer secret keys are prefixed `sb_secret_`. An anon/publishable key must
 * never be used as an admin client: with RLS enabled every write would execute
 * as `anon` and be rejected by the owner-only policies.
 */
export function isServiceRoleKey(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('sb_secret_')) return true;
  if (trimmed.startsWith('sb_publishable_')) return false;
  if (!JWT_PATTERN.test(trimmed)) return false;

  try {
    const payload = JSON.parse(
      Buffer.from(trimmed.split('.')[1]!, 'base64url').toString('utf8')
    ) as { role?: unknown };
    return payload.role === 'service_role';
  } catch {
    return false;
  }
}

export function assertServerConfig(): ServerConfig {
  loadEnvFiles();

  const isProd = process.env.NODE_ENV === 'production';
  let hmacSecret = process.env.HMAC_SECRET?.trim() ?? '';

  if (!hmacSecret) {
    if (isProd) {
      throw new Error(
        '[mavly-server] FATAL: Mandatory environment variable HMAC_SECRET is missing or empty in production. ' +
          'Refusing to generate a random runtime fallback. Configure a stable HMAC_SECRET before starting the server.'
      );
    } else {
      hmacSecret = 'mavly-local-development-stable-hmac-secret-32-chars-minimum';
      console.warn(
        '[mavly-server] NOTICE: HMAC_SECRET is not set in development. Using a stable development fallback secret. Set HMAC_SECRET in .env for production.'
      );
    }
  }

  if (hmacSecret.length < 32) {
    console.warn(
      '[mavly-server] WARNING: HMAC_SECRET is shorter than 32 characters. Use at least 32 random characters in production.'
    );
  }

  const parsedPort = Number(process.env.PORT);
  const port =
    Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 3000;

  const totalumBaseRaw =
    process.env.TOTALUM_API_BASE_URL?.trim() ||
    'https://builder-api.totalum.app/api/v1/vcaas';

  const supabaseUrl =
    process.env.SUPABASE_URL?.trim() ||
    process.env.VITE_SUPABASE_URL?.trim() ||
    '';
  const supabaseAnonKey =
    process.env.SUPABASE_ANON_KEY?.trim() ||
    process.env.VITE_SUPABASE_ANON_KEY?.trim() ||
    '';
  const supabaseServiceRoleKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? '';
  const supabaseAuthHookSecret =
    process.env.SUPABASE_AUTH_HOOK_SECRET?.trim() ?? '';

  const dodo = resolveDodoConfig(isProd);
  const credits = resolveCreditEngineSettings(process.env);
  const creditsV2 = resolveCreditEngineV2Settings(process.env);
  const referrals = resolveReferralConfig(isProd);
  const vercel = resolveVercelConfig(process.env);
  const github = resolveGitHubConfig(process.env);
  const cloudflare = resolveCloudflareConfig(process.env);

  for (const error of cloudflare.errors) {
    console.error(`[mavly-server] CLOUDFLARE CONFIG: ${error}`);
  }
  if (!cloudflare.enabled) {
    console.warn(
      '[mavly-server] CLOUDFLARE: automatic customer DNS is disabled (CLOUDFLARE_DNS_AUTOMATION_ENABLED=false). Vercel deployments are unaffected.'
    );
  } else if (!cloudflare.configured) {
    console.error(
      '[mavly-server] CLOUDFLARE: DNS automation is enabled but the token or zone id is missing. DNS changes will fail closed.'
    );
  }

  for (const error of github.errors) {
    console.error(`[mavly-server] GITHUB CONFIG: ${error}`);
  }
  if (!github.enabled) {
    console.warn(
      '[mavly-server] GITHUB: version control is disabled (GITHUB_VERSION_CONTROL_ENABLED=false).'
    );
  } else if (!github.configured) {
    console.error(
      '[mavly-server] GITHUB: version control is enabled but the App is not configured. Requests will fail closed.'
    );
  }

  for (const error of vercel.errors) {
    console.error(`[mavly-server] VERCEL CONFIG: ${error}`);
  }
  if (vercel.enabled && !vercel.configured) {
    console.error(
      '[mavly-server] VERCEL: customer deployments are enabled but Vercel is not configured. Publishing will fail closed.'
    );
  }
  if (!vercel.enabled) {
    console.warn(
      '[mavly-server] VERCEL: customer deployments are disabled (VERCEL_CUSTOMER_DEPLOYMENTS_ENABLED=false).'
    );
  }

  if (!referrals.rewardsEnabled) {
    console.warn(
      '[mavly-server] REFERRALS: REFERRAL_REWARDS_ENABLED is false. Referral clicks, attribution and rewards stay disabled until the flag is enabled.'
    );
  }

  for (const error of credits.errors) {
    console.error(`[mavly-server] CREDIT ENGINE CONFIG: ${error}`);
  }
  for (const error of creditsV2.errors) {
    console.error(`[mavly-server] CREDIT ENGINE V2 CONFIG: ${error}`);
  }
  if (credits.enabled && !credits.active) {
    console.error(
      '[mavly-server] CREDIT ENGINE: enabled but NOT active. No credit deduction will run until the configuration is fixed and approved.'
    );
  }

  // A publishable/anon key is not an admin client. The server still verifies
  // sessions and writes through the user's JWT, so RLS stays in charge; warn
  // without ever printing the key so the misconfiguration stays visible.
  if (supabaseServiceRoleKey && !isServiceRoleKey(supabaseServiceRoleKey)) {
    console.warn(
      '[mavly-server] WARNING: SUPABASE_SERVICE_ROLE_KEY is not a service-role/secret key. ' +
        'Database access will be user-scoped so RLS authorizes every write.'
    );
  }

  return {
    port,
    isProd,
    hmacSecret,
    totalumApiKey: process.env.TOTALUM_API_KEY?.trim() ?? '',
    totalumBaseUrl: totalumBaseRaw.replace(/\/+$/, ''),
    supabaseUrl,
    supabaseAnonKey,
    supabaseServiceRoleKey,
    supabaseAuthHookSecret,
    dodo,
    credits,
    creditsV2,
    referrals,
    vercel,
    github,
    cloudflare,
  };
}

/**
 * Reads Dodo configuration from the environment only. Nothing here is ever
 * sent to the browser, and a missing value degrades to "checkout unavailable"
 * rather than to a placeholder credential.
 */
export function resolveDodoConfig(isProd: boolean): DodoPaymentsConfig {
  const apiKey = process.env.DODO_PAYMENTS_API_KEY?.trim() ?? '';
  const webhookKey =
    process.env.DODO_PAYMENTS_WEBHOOK_KEY?.trim() ||
    process.env.DODO_PAYMENTS_WEBHOOK_SECRET?.trim() ||
    '';
  const environment = resolveDodoEnvironment(
    process.env.DODO_PAYMENTS_ENVIRONMENT
  );

  // A live key in a non-production process, or a test key in production, is a
  // misconfiguration that would either charge real cards from a laptop or
  // silently take no money in production. Surface it loudly.
  if (apiKey.startsWith('dodo_live_') && !isProd) {
    console.warn(
      '[mavly-server] WARNING: DODO_PAYMENTS_API_KEY is a live-mode key but NODE_ENV is not production. ' +
        'Set DODO_PAYMENTS_ENVIRONMENT=test_mode and use a dodo_test_ key outside production.'
    );
  }
  if (apiKey.startsWith('dodo_test_') && isProd) {
    console.warn(
      '[mavly-server] WARNING: DODO_PAYMENTS_API_KEY is a test-mode key in production. ' +
        'Payments will not be real until a dodo_live_ key is configured.'
    );
  }

  const productIds = {
    starter: readProductId('DODO_STARTER_PRODUCT_ID', [
      'DODO_PRODUCT_STARTER_MONTHLY',
    ]),
    pro: readProductId('DODO_PRO_PRODUCT_ID', ['DODO_PRODUCT_PRO_MONTHLY']),
    agency: readProductId('DODO_AGENCY_PRODUCT_ID', [
      'DODO_PRODUCT_AGENCY_MONTHLY',
    ]),
  } satisfies Record<MavlyPlanId, string>;

  const yearlyProductIds = {
    starter: readProductId('DODO_STARTER_YEARLY_PRODUCT_ID', [
      'DODO_PRODUCT_STARTER_YEARLY',
    ]),
    pro: readProductId('DODO_PRO_YEARLY_PRODUCT_ID', [
      'DODO_PRODUCT_PRO_YEARLY',
    ]),
    agency: readProductId('DODO_AGENCY_YEARLY_PRODUCT_ID', [
      'DODO_PRODUCT_AGENCY_YEARLY',
    ]),
  } satisfies Record<MavlyPlanId, string>;

  const creditPackProductIds = Object.fromEntries(
    MAVLY_CREDIT_PACK_IDS.map((packId) => {
      const envVar = CREDIT_PACK_ENV_VARS[packId];
      return [packId, readProductId(envVar)];
    })
  ) as Record<MavlyCreditPackId, string>;

  const missingCreditProducts = MAVLY_CREDIT_PACK_IDS.filter(
    (packId) => !creditPackProductIds[packId]
  );
  if (missingCreditProducts.length > 0) {
    console.warn(
      `[mavly-server] NOTICE: Dodo product ids are not configured for credit packs: ${missingCreditProducts.join(
        ', '
      )}. Those packs keep checkout disabled until the ids are set.`
    );
  }

  const missingProducts = MAVLY_PLAN_IDS.filter((id) => !productIds[id]);
  if (missingProducts.length > 0) {
    console.warn(
      `[mavly-server] NOTICE: Dodo product ids are not configured for: ${missingProducts.join(
        ', '
      )}. Checkout for those plans stays disabled until the ids are set.`
    );
  }

  // Guard against misconfigured duplicate product IDs across plans/cycles:
  // if two plans share a Dodo product ID, webhooks would misattribute Pro/Agency to Starter.
  const seenProductIds = new Map<string, string>();
  for (const id of MAVLY_PLAN_IDS) {
    for (const [cycleLabel, pid] of [
      ['monthly', productIds[id]],
      ['yearly', yearlyProductIds[id]],
    ] as const) {
      if (!pid) continue;
      const existing = seenProductIds.get(pid);
      if (existing) {
        console.error(
          `[mavly-server] ERROR: Duplicate Dodo product id configured for ${id} (${cycleLabel}) and ${existing}. ` +
            'Each plan and billing cycle must have its own unique Dodo product id.'
        );
      } else {
        seenProductIds.set(pid, `${id} (${cycleLabel})`);
      }
    }
  }

  const appOrigin = (
    process.env.VITE_AUTH_ORIGIN?.trim() ||
    (isProd ? 'https://www.mavly.xyz' : 'http://localhost:3000')
  ).replace(/\/+$/, '');

  return {
    apiKey,
    webhookKey,
    environment,
    baseUrl: resolveDodoBaseUrl(environment),
    productIds,
    yearlyProductIds,
    creditPackProductIds,
    successUrl: process.env.DODO_PAYMENTS_SUCCESS_URL?.trim() || `${appOrigin}/dashboard/settings/billing?payment=success`,
    cancelUrl: process.env.DODO_PAYMENTS_CANCEL_URL?.trim() || `${appOrigin}/dashboard/pricing?payment=cancelled`,
  };
}

/** True when checkout can be attempted at all. */
export function isDodoConfigured(config: DodoPaymentsConfig): boolean {
  return Boolean(config.apiKey);
}

/**
 * Resolves the Dodo product id for one plan and billing cycle.
 *
 * Dodo bills a yearly plan from its own product, so monthly and yearly ids
 * are configured separately. When a plan has no yearly id configured, the
 * monthly product is used rather than disabling checkout outright.
 */
export function productIdForCycle(
  config: DodoPaymentsConfig,
  planId: MavlyPlanId,
  cycle: MavlyBillingCycle
): string {
  if (cycle === 'yearly') {
    return config.yearlyProductIds[planId];
  }
  return config.productIds[planId];
}

/**
 * True if the resolved product ID for (planId, cycle) is also assigned to a
 * different plan or cycle in config. Prevents a misconfigured env from
 * activating Starter when Pro or Agency was selected.
 */
export function isDuplicatePlanProductId(
  config: DodoPaymentsConfig,
  planId: MavlyPlanId,
  cycle: MavlyBillingCycle
): boolean {
  const target = productIdForCycle(config, planId, cycle);
  if (!target) return false;
  for (const otherId of MAVLY_PLAN_IDS) {
    if (otherId !== planId && config.productIds[otherId] === target) return true;
    if (otherId !== planId && config.yearlyProductIds[otherId] === target) return true;
  }
  if (cycle === 'monthly' && config.yearlyProductIds[planId] === target) return true;
  if (cycle === 'yearly' && config.productIds[planId] === target) return true;
  return false;
}

export function normalizeAgentTier(input: unknown): AgentTier {
  if (
    typeof input === 'string' &&
    (VALID_AGENT_TIERS as readonly string[]).includes(input)
  ) {
    return input as AgentTier;
  }
  return 'auto';
}

function normalizeCreditLimit(
  value: unknown,
  fallback: number | null
): number | null {
  if (value === null) return null;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.min(MAX_CREDIT_LIMIT, Math.max(1, Math.round(value)));
  }
  return fallback;
}

/**
 * Mirrors the Totalum contract: a cap is a positive number or null (no cap).
 * Invalid input falls back to Mavly's conservative defaults rather than
 * silently raising the cap.
 */
export function normalizeCreditLimits(input: unknown): CreditLimits {
  if (!input || typeof input !== 'object') {
    return { ...DEFAULT_CONSERVATIVE_CREDIT_LIMITS };
  }

  const raw = input as Record<string, unknown>;
  return {
    maxDevelopmentCreditsPerMonth: normalizeCreditLimit(
      raw.maxDevelopmentCreditsPerMonth,
      DEFAULT_CONSERVATIVE_CREDIT_LIMITS.maxDevelopmentCreditsPerMonth
    ),
    maxInfrastructureCreditsPerMonth: normalizeCreditLimit(
      raw.maxInfrastructureCreditsPerMonth,
      DEFAULT_CONSERVATIVE_CREDIT_LIMITS.maxInfrastructureCreditsPerMonth
    ),
  };
}

// 4-35 chars, lowercase letters/digits, single hyphens, starts with a letter.
const TOTALUM_PROJECT_ID_REGEX = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export function isValidTotalumProjectId(projectId: string): boolean {
  if (projectId.length < 4 || projectId.length > 35) return false;
  if (!TOTALUM_PROJECT_ID_REGEX.test(projectId)) return false;
  if (projectId.includes('-dev-')) return false;
  return true;
}

function isDisallowedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!lower) return true;
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('fe80:')
  ) {
    return true;
  }
  const ipv4Match = lower.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  return false;
}

export function sanitizeExternalHttpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (isDisallowedHost(parsed.hostname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function computeOwnershipHmac(
  projectId: string,
  ownerId: string,
  hmacSecret: string
): string {
  return crypto
    .createHmac('sha256', hmacSecret)
    .update(`${projectId}:${ownerId}`)
    .digest('hex');
}

export function verifyOwnershipHmac(
  projectId: string,
  ownerId: string,
  storedHmac: string,
  hmacSecret: string
): boolean {
  if (!storedHmac || typeof storedHmac !== 'string') return false;
  const expectedHex = computeOwnershipHmac(projectId, ownerId, hmacSecret);
  const actualBuf = Buffer.from(storedHmac, 'utf8');
  const expectedBuf = Buffer.from(expectedHex, 'utf8');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}
