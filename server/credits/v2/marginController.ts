import { Decimal } from 'decimal.js';
import { asDecimal, toUsdString } from './allocationHelpers.ts';
import {
  calculateRequiredCredits,
  evaluateActualMargin,
  validateMarginConfig,
  type DecimalInput,
  type MarginConfig,
  type MarginEvaluation,
  type MarginStatus,
} from './financialEngine.ts';

/**
 * Centralized margin controller.
 *
 * Enforces the locked target (65%), minimum (60%) and preferred (70%) levels,
 * detects overruns and prevents charging beyond the authorized budget. It never
 * falsifies a report: if revenue attribution is unresolved or actual cost
 * exceeds the authorized amount, the result is marked unresolved/overrun.
 */

export interface MarginControllerConfig extends MarginConfig {
  configVersion?: string;
  version?: string;
  creditPrecision: number;
}

export interface PreflightMarginDecision {
  ok: boolean;
  status: MarginStatus;
  projectedMargin: string | null;
  estimatedCostUsd: string | null;
  estimatedRevenueUsd: string | null;
  requiredCredits: string | null;
  authorizedCredits: string | null;
  budgetAuthorized: boolean;
  requiresAdditionalAuthorization: boolean;
  reasons: string[];
}

export interface ActualMarginDecision {
  status: MarginStatus;
  evaluation: MarginEvaluation;
  requiredCredits: string | null;
  chargedCredits: string;
  unbilledCredits: string;
  authorizedCredits: string | null;
  overrun: boolean;
  requiresAdditionalAuthorization: boolean;
  reasons: string[];
}

export function projectPreflightMargin(input: {
  estimatedCostUsd: DecimalInput | null | undefined;
  revenuePerCreditUsd: DecimalInput | null | undefined;
  estimatedRevenueUsd?: DecimalInput | null;
  authorizedCredits?: DecimalInput | null;
  config: MarginControllerConfig;
}): PreflightMarginDecision {
  const reasons: string[] = [];
  let margins: { target: Decimal; minimum: Decimal; preferred: Decimal };
  try {
    margins = validateMarginConfig(input.config);
  } catch (err) {
    return {
      ok: false,
      status: 'unresolved',
      projectedMargin: null,
      estimatedCostUsd: null,
      estimatedRevenueUsd: null,
      requiredCredits: null,
      authorizedCredits: null,
      budgetAuthorized: false,
      requiresAdditionalAuthorization: true,
      reasons: [err instanceof Error ? err.message : String(err)],
    };
  }

  const cost = asDecimal(input.estimatedCostUsd);
  const r = asDecimal(input.revenuePerCreditUsd);
  const authorized = asDecimal(input.authorizedCredits ?? null);
  if (!cost || cost.lt(0)) reasons.push('estimated_cost_unavailable');
  if (!r || r.lte(0)) reasons.push('revenue_attribution_unresolved');

  let required: string | null = null;
  let projected: string | null = null;
  let status: MarginStatus = 'unresolved';
  let estimatedRevenue = asDecimal(input.estimatedRevenueUsd ?? null);

  if (cost && r && r.gt(0)) {
    try {
      required = calculateRequiredCredits({
        actualCostUsd: cost,
        revenuePerCreditUsd: r,
        targetMargin: margins.target,
        precision: input.config.creditPrecision,
      }).toString();
      const revenue = estimatedRevenue ?? cost.dividedBy(new Decimal(1).minus(margins.target));
      estimatedRevenue = revenue;
      const evaluation = evaluateActualMargin({
        revenueUsd: revenue,
        costUsd: cost,
        config: input.config,
      });
      status = evaluation.status;
      projected = evaluation.actualMargin ? evaluation.actualMargin.toFixed(6) : null;
    } catch (err) {
      reasons.push(err instanceof Error ? err.message : String(err));
      status = 'unresolved';
    }
  }

  let budgetAuthorized = false;
  let requiresAdditionalAuthorization = false;
  if (required && authorized && authorized.gt(0)) {
    const requiredDec = new Decimal(required);
    budgetAuthorized = authorized.gte(requiredDec);
    if (!budgetAuthorized) {
      requiresAdditionalAuthorization = true;
      reasons.push('estimated_credits_exceed_authorized_budget');
    }
  } else if (required) {
    requiresAdditionalAuthorization = true;
    reasons.push('authorized_budget_missing');
  }

  return {
    ok: reasons.length === 0,
    status,
    projectedMargin: projected,
    estimatedCostUsd: cost ? toUsdString(cost) : null,
    estimatedRevenueUsd: estimatedRevenue ? toUsdString(estimatedRevenue) : null,
    requiredCredits: required,
    authorizedCredits: authorized ? authorized.toString() : null,
    budgetAuthorized,
    requiresAdditionalAuthorization,
    reasons,
  };
}

/**
 * Evaluates the final actual charge. Never charges above the authorized
 * budget: required credits above authorization are recorded as unbilled and
 * flagged for approval/reconciliation instead of silently absorbed or
 * automatically deducted.
 */
export function evaluateActualMarginAndCharge(input: {
  actualCostUsd: DecimalInput;
  revenuePerCreditUsd: DecimalInput | null | undefined;
  authorizedCredits: DecimalInput | null | undefined;
  availableCredits?: DecimalInput | null;
  config: MarginControllerConfig;
  /** Platform-caused failures are absorbed by Mavly (charge 0). */
  billableToCustomer?: boolean;
}): ActualMarginDecision {
  const reasons: string[] = [];
  const cost = asDecimal(input.actualCostUsd);
  if (!cost || cost.lt(0)) {
    return {
      status: 'unresolved',
      evaluation: {
        revenueUsd: new Decimal(0),
        costUsd: cost ?? new Decimal(0),
        grossProfitUsd: new Decimal(0),
        actualMargin: null,
        status: 'unresolved',
        withinTarget: false,
        withinMinimum: false,
        meetsPreferred: false,
      },
      requiredCredits: null,
      chargedCredits: '0',
      unbilledCredits: '0',
      authorizedCredits: input.authorizedCredits ? String(input.authorizedCredits) : null,
      overrun: false,
      requiresAdditionalAuthorization: true,
      reasons: ['actual_cost_missing'],
    };
  }

  if (input.billableToCustomer === false) {
    const evaluation = evaluateActualMargin({
      revenueUsd: new Decimal(0),
      costUsd: cost,
      config: input.config,
    });
    return {
      status: 'unresolved',
      evaluation,
      requiredCredits: '0',
      chargedCredits: '0',
      unbilledCredits: '0',
      authorizedCredits: input.authorizedCredits ? String(input.authorizedCredits) : null,
      overrun: false,
      requiresAdditionalAuthorization: false,
      reasons: ['platform_failure_absorbed'],
    };
  }

  let required: Decimal | null = null;
  try {
    required = calculateRequiredCredits({
      actualCostUsd: cost,
      revenuePerCreditUsd: input.revenuePerCreditUsd,
      targetMargin: input.config.targetMargin,
      precision: input.config.creditPrecision,
    });
  } catch (err) {
    reasons.push(err instanceof Error ? err.message : String(err));
  }

  if (!required) {
    return {
      status: 'unresolved',
      evaluation: evaluateActualMargin({
        revenueUsd: null,
        costUsd: cost,
        config: input.config,
      }),
      requiredCredits: null,
      chargedCredits: '0',
      unbilledCredits: '0',
      authorizedCredits: input.authorizedCredits ? String(input.authorizedCredits) : null,
      overrun: false,
      requiresAdditionalAuthorization: true,
      reasons,
    };
  }

  const authorized = asDecimal(input.authorizedCredits ?? null);
  const available = asDecimal(input.availableCredits ?? null);
  let charge = required;
  let overrun = false;
  if (authorized && authorized.gte(0) && required.gt(authorized)) {
    charge = authorized;
    overrun = true;
    reasons.push('actual_credits_exceed_authorized_budget');
  }
  if (available && available.gte(0) && charge.gt(available)) {
    charge = available;
    overrun = true;
    reasons.push('insufficient_available_credits');
  }
  const unbilled = required.minus(charge);
  const revenue = charge.mul(input.revenuePerCreditUsd as DecimalInput);
  const evaluation = evaluateActualMargin({
    revenueUsd: revenue.gt(0) ? revenue : null,
    costUsd: cost,
    config: input.config,
  });
  if (!evaluation.withinMinimum) reasons.push('margin_below_minimum');
  else if (!evaluation.withinTarget) reasons.push('margin_below_target');
  if (overrun) {
    reasons.push('additional_budget_authorization_required');
  }

  return {
    status: evaluation.status,
    evaluation,
    requiredCredits: required.toString(),
    chargedCredits: charge.toString(),
    unbilledCredits: unbilled.toString(),
    authorizedCredits: authorized ? authorized.toString() : null,
    overrun,
    requiresAdditionalAuthorization: overrun,
    reasons,
  };
}
