/**
 * The canonical Mavly feature catalog.
 *
 * This module is the only place that decides which features a plan includes.
 * The server enforces these values; the frontend may only display them.
 */

export const MAVLY_FEATURES = [
  'website.generate',
  'website.preview',
  'website.publish',
  'domain.mavly_subdomain',
  'templates.basic',
  'backend.database',
  'auth.forms',
  'generation.followup_edit',
  'domain.custom',
  'source_code.export',
  'github.integration',
  'templates.all',
  'explorer.database',
  'explorer.code',
  'environments.development_production',
  'project_management.advanced',
  'agency.project_groups',
  'agency.higher_project_limits',
  'agency.client_organization',
  'agency.client_custom_domains',
  'agency.client_github',
  'support.priority',
  'agency.higher_usage_limits',
] as const;

export type MavlyFeature = (typeof MAVLY_FEATURES)[number];

export type MavlyPlanKey = 'starter' | 'pro' | 'agency' | 'custom';

export const STARTER_FEATURES: readonly MavlyFeature[] = [
  'website.generate',
  'website.preview',
  'website.publish',
  'domain.mavly_subdomain',
  'templates.basic',
  'backend.database',
  'auth.forms',
  'generation.followup_edit',
];

export const PRO_FEATURES: readonly MavlyFeature[] = [
  ...STARTER_FEATURES,
  'domain.custom',
  'source_code.export',
  'github.integration',
  'templates.all',
  'explorer.database',
  'explorer.code',
  'environments.development_production',
  'project_management.advanced',
];

export const AGENCY_FEATURES: readonly MavlyFeature[] = [
  ...PRO_FEATURES,
  'agency.project_groups',
  'agency.higher_project_limits',
  'agency.client_organization',
  'agency.client_custom_domains',
  'agency.client_github',
  'support.priority',
  'agency.higher_usage_limits',
];

export const PLAN_FEATURES: Record<MavlyPlanKey, readonly MavlyFeature[]> = {
  starter: STARTER_FEATURES,
  pro: PRO_FEATURES,
  agency: AGENCY_FEATURES,
  // A Custom plan receives only the features written by an administrator.
  custom: [],
};

/** Numeric limits an administrator may configure. None has a hardcoded value. */
export const LIMIT_RESOURCES = [
  'projects',
  'project_groups',
  'projects_per_group',
  'concurrent_generations',
  'domain_connections',
  'github_projects',
  'monthly_usage_credits',
] as const;

export type MavlyLimitResource = (typeof LIMIT_RESOURCES)[number];

export function isMavlyFeature(value: unknown): value is MavlyFeature {
  return (
    typeof value === 'string' &&
    (MAVLY_FEATURES as readonly string[]).includes(value)
  );
}

export function isMavlyPlanKey(value: unknown): value is MavlyPlanKey {
  return (
    value === 'starter' ||
    value === 'pro' ||
    value === 'agency' ||
    value === 'custom'
  );
}

export function isLimitResource(value: unknown): value is MavlyLimitResource {
  return (
    typeof value === 'string' &&
    (LIMIT_RESOURCES as readonly string[]).includes(value)
  );
}

/** Maps a stored plan name to a catalog key. Unknown names stay unknown. */
export function planKeyFromStoredName(value: unknown): MavlyPlanKey | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return isMavlyPlanKey(normalized) ? normalized : null;
}

/** The plan a feature first appears in, used for upgrade messages. */
export function minimumPlanForFeature(
  feature: MavlyFeature
): 'Starter' | 'Pro' | 'Agency' | 'Custom' {
  if (STARTER_FEATURES.includes(feature)) return 'Starter';
  if (PRO_FEATURES.includes(feature)) return 'Pro';
  if (AGENCY_FEATURES.includes(feature)) return 'Agency';
  return 'Custom';
}
