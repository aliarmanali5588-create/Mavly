import { requestTotalumApi } from './totalumApi';

/**
 * Browser client for the server-resolved entitlement object.
 * These values only control what the UI shows or disables. Every protected
 * operation checks the same records again on the server.
 */

export type MavlyFeatureId =
  | 'website.generate'
  | 'website.preview'
  | 'website.publish'
  | 'domain.mavly_subdomain'
  | 'templates.basic'
  | 'backend.database'
  | 'auth.forms'
  | 'generation.followup_edit'
  | 'domain.custom'
  | 'source_code.export'
  | 'github.integration'
  | 'templates.all'
  | 'explorer.database'
  | 'explorer.code'
  | 'environments.development_production'
  | 'project_management.advanced'
  | 'agency.project_groups'
  | 'agency.higher_project_limits'
  | 'agency.client_organization'
  | 'agency.client_custom_domains'
  | 'agency.client_github'
  | 'support.priority'
  | 'agency.higher_usage_limits';

export interface EffectiveEntitlements {
  userId: string;
  subscriptionId: string | null;
  planKey: 'starter' | 'pro' | 'agency' | 'custom' | 'none';
  planName: string;
  subscriptionStatus: string;
  billingInterval: 'monthly' | 'yearly' | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  entitled: boolean;
  denialReason: string | null;
  entitlements: MavlyFeatureId[];
  limits: Record<string, number>;
  configuredLimits: string[];
  subscriptionCredits: string;
  adminPlanCredits: string;
  purchasedCredits: string;
  availableCredits: string;
  customCreditAllocation: string | null;
}

interface EntitlementsResponse {
  entitlements: EffectiveEntitlements;
}

export async function fetchEntitlements(
  accessToken: string | null
): Promise<EffectiveEntitlements> {
  const response = await requestTotalumApi<EntitlementsResponse>(
    '/api/entitlements/me',
    accessToken
  );
  return response.entitlements;
}

export function hasFeature(
  entitlements: EffectiveEntitlements | null,
  feature: MavlyFeatureId
): boolean {
  return Boolean(
    entitlements?.entitled && entitlements.entitlements.includes(feature)
  );
}
