import type { ServerConfig } from '../config.ts';
import { callTotalumApi } from '../totalumClient.ts';
import { readTotalumCredits } from './creditMath.ts';
import type { Decimal } from 'decimal.js';

/**
 * Read-only Totalum metering endpoints used by the credit engine.
 *
 * Every request runs from the Express backend with the server-side API key.
 * Nothing here deducts credits; it only reads authoritative usage.
 */

export interface TotalumAccountSnapshot {
  credits: string | null;
  recurrentCredits: string | null;
  oneTimeCredits: string | null;
  raw: Record<string, unknown>;
}

const COST_CACHE_TTL_MS = 10 * 60 * 1000;

let costCache:
  | {
      key: string;
      fetchedAt: number;
      costs: Record<string, string>;
      raw: unknown;
    }
  | null = null;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readDecimalString(value: unknown): string | null {
  const parsed = readTotalumCredits(value) as Decimal | null;
  return parsed ? parsed.toString() : null;
}

function normalizeOperationKey(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_]+/g, '-');
}

/** Extracts fixed operation costs from a flexible credit-cost payload. */
function extractOperationCosts(raw: unknown): Record<string, string> {
  const costs: Record<string, string> = {};
  const COST_KEYS = [
    'credits',
    'creditCost',
    'creditsCharged',
    'cost',
    'price',
    'creditPrice',
  ];
  const NAME_KEYS = ['operation', 'action', 'key', 'name', 'id', 'label'];

  const visit = (node: unknown, depth: number): void => {
    if (depth > 5 || node === null) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    const record = asRecord(node);
    if (!record) return;

    const nameKey = NAME_KEYS.find(
      (key) => typeof record[key] === 'string' && (record[key] as string).trim()
    );
    if (nameKey) {
      const costKey = COST_KEYS.find(
        (key) => readTotalumCredits(record[key]) !== null
      );
      if (costKey) {
        const amount = readTotalumCredits(record[costKey]);
        if (amount) {
          costs[normalizeOperationKey(record[nameKey] as string)] =
            amount.toString();
        }
      }
    }

    for (const value of Object.values(record)) {
      if (value && typeof value === 'object') visit(value, depth + 1);
    }
  };

  visit(raw, 0);
  return costs;
}

/**
 * Reads the runtime fixed-operation prices from GET /credit-costs?engine=v2.
 * Cached for 10 minutes; `force` bypasses the cache after a pricing change.
 */
export async function fetchTotalumCreditCosts(
  config: ServerConfig,
  options: { force?: boolean } = {}
): Promise<{
  ok: boolean;
  costs: Record<string, string>;
  fetchedAt: string | null;
  error?: { errorCode: string; errorMessage: string };
}> {
  const cacheKey = `${config.totalumBaseUrl}::v2`;
  const now = Date.now();

  if (
    !options.force &&
    costCache &&
    costCache.key === cacheKey &&
    now - costCache.fetchedAt < COST_CACHE_TTL_MS
  ) {
    return {
      ok: true,
      costs: costCache.costs,
      fetchedAt: new Date(costCache.fetchedAt).toISOString(),
    };
  }

  const result = await callTotalumApi<Record<string, unknown>>(
    config,
    '/credit-costs?engine=v2',
    { method: 'GET', timeoutMs: 15000 }
  );

  if (!result.ok) {
    return {
      ok: false,
      costs: costCache?.key === cacheKey ? costCache.costs : {},
      fetchedAt: costCache ? new Date(costCache.fetchedAt).toISOString() : null,
      error: result.error ?? {
        errorCode: 'CREDIT_COSTS_UNAVAILABLE',
        errorMessage: 'Totalum credit costs are unavailable.',
      },
    };
  }

  const costs = extractOperationCosts(result.data);
  costCache = { key: cacheKey, fetchedAt: now, costs, raw: result.data };

  return {
    ok: true,
    costs,
    fetchedAt: new Date(now).toISOString(),
  };
}

/** Looks up one fixed-operation price. Returns null when unknown. */
export async function resolveFixedActionPrice(
  config: ServerConfig,
  actionKeys: string[]
): Promise<{ credits: string | null; costsOk: boolean }> {
  const snapshot = await fetchTotalumCreditCosts(config);
  for (const key of actionKeys) {
    const normalized = normalizeOperationKey(key);
    if (snapshot.costs[normalized]) {
      return { credits: snapshot.costs[normalized]!, costsOk: snapshot.ok };
    }
  }
  return { credits: null, costsOk: snapshot.ok };
}

/** GET /account — account-wide Totalum balance, for monitoring only. */
export async function fetchTotalumAccount(
  config: ServerConfig
): Promise<TotalumAccountSnapshot | null> {
  const result = await callTotalumApi<Record<string, unknown>>(
    config,
    '/account',
    { method: 'GET', timeoutMs: 15000 }
  );
  if (!result.ok || !result.data) return null;
  const data = asRecord(result.data) ?? {};
  return {
    credits: readDecimalString(data.credits),
    recurrentCredits: readDecimalString(data.recurrentCredits),
    oneTimeCredits: readDecimalString(data.oneTimeCredits),
    raw: data,
  };
}

/** GET /projects/:projectId/credit-limits — project usage limits. */
export async function fetchProjectCreditLimits(
  config: ServerConfig,
  projectId: string
): Promise<Record<string, unknown> | null> {
  const result = await callTotalumApi<Record<string, unknown>>(
    config,
    `/projects/${encodeURIComponent(projectId)}/credit-limits`,
    { method: 'GET', timeoutMs: 15000 }
  );
  return result.ok && result.data ? result.data : null;
}

/**
 * GET /api/v1/credits/spending-analytics — outside the /vcaas path, so it is
 * called directly with the same server-side key.
 */
export async function fetchSpendingAnalytics(
  config: ServerConfig,
  params: { from?: string; to?: string } = {}
): Promise<
  | { ok: true; data: unknown }
  | { ok: false; error: { errorCode: string; errorMessage: string } }
> {
  if (!config.totalumApiKey) {
    return {
      ok: false,
      error: {
        errorCode: 'TOTALUM_UNCONFIGURED',
        errorMessage: 'TOTALUM_API_KEY is not configured on the server.',
      },
    };
  }

  const base = config.totalumBaseUrl.replace(/\/vcaas\/?$/i, '');
  const url = new URL(`${base}/api/v1/credits/spending-analytics`);
  if (params.from) url.searchParams.set('from', params.from);
  if (params.to) url.searchParams.set('to', params.to);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(url.toString(), {
      method: 'GET',
      headers: {
        'api-key': config.totalumApiKey,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (!response.ok) {
      return {
        ok: false,
        error: {
          errorCode:
            response.status === 429
              ? 'RATE_LIMITED'
              : `TOTALUM_HTTP_${response.status}`,
          errorMessage: `Totalum spending analytics returned HTTP ${response.status}.`,
        },
      };
    }
    const envelope = asRecord(parsed);
    return {
      ok: true,
      data: envelope && 'data' in envelope ? envelope.data : parsed,
    };
  } catch (err) {
    return {
      ok: false,
      error: {
        errorCode:
          err instanceof Error && err.name === 'AbortError'
            ? 'TOTALUM_TIMEOUT'
            : 'TOTALUM_NETWORK_ERROR',
        errorMessage: 'Unable to reach Totalum spending analytics.',
      },
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

export function resetCreditCostsCache(): void {
  costCache = null;
}
