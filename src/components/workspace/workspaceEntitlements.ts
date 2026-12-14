import {
  hasFeature,
  type EffectiveEntitlements,
  type MavlyFeatureId,
} from '../../services/entitlementsApi';
import type { WorkspaceDashboardTab } from './workspaceData';

/**
 * Which workspace dashboard sections need a paid feature.
 *
 * This is presentation only: the server keeps enforcing the same restrictions
 * on every endpoint. A restricted section must render an upgrade notice rather
 * than call an endpoint that will answer FEATURE_NOT_IN_PLAN, and it must never
 * affect project loading, preview or generation.
 */
export const DASHBOARD_SECTION_FEATURES: Readonly<
  Partial<Record<WorkspaceDashboardTab, MavlyFeatureId>>
> = {
  database: 'explorer.database',
  code: 'explorer.code',
  versions: 'github.integration',
};

/**
 * The feature a section needs but the caller lacks, or null when the section is
 * included in the current plan. Unknown sections and a not-yet-loaded
 * entitlement object are treated as "no restriction known here", so a slow
 * entitlement fetch never blocks the workspace.
 */
export function blockedFeatureForTab(
  tab: WorkspaceDashboardTab,
  entitlements: EffectiveEntitlements | null
): MavlyFeatureId | null {
  const required = DASHBOARD_SECTION_FEATURES[tab];
  if (!required) return null;
  if (!entitlements) return null;
  return hasFeature(entitlements, required) ? null : required;
}

/** The plan name shown in the upgrade notice. */
export const REQUIRED_PLAN_LABEL: Record<MavlyFeatureId, string> = {
  'website.generate': 'Starter',
  'website.preview': 'Starter',
  'website.publish': 'Starter',
  'domain.mavly_subdomain': 'Starter',
  'templates.basic': 'Starter',
  'backend.database': 'Starter',
  'auth.forms': 'Starter',
  'generation.followup_edit': 'Starter',
  'domain.custom': 'Pro',
  'source_code.export': 'Pro',
  'github.integration': 'Pro',
  'templates.all': 'Pro',
  'explorer.database': 'Pro',
  'explorer.code': 'Pro',
  'environments.development_production': 'Pro',
  'project_management.advanced': 'Pro',
  'agency.project_groups': 'Agency',
  'agency.higher_project_limits': 'Agency',
  'agency.client_organization': 'Agency',
  'agency.client_custom_domains': 'Agency',
  'agency.client_github': 'Agency',
  'support.priority': 'Agency',
  'agency.higher_usage_limits': 'Agency',
};