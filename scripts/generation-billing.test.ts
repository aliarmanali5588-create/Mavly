import assert from 'node:assert/strict';
import test from 'node:test';
import type { ServerConfig } from '../server/config.ts';
import type { CreditEngine, GenerationOperation } from '../server/credits/creditEngine.ts';
import { resolveCreditEngineSettings } from '../server/credits/config.ts';
import { beginGenerationBilling } from '../server/credits/generationBilling.ts';

/**
 * Orchestration tests for the generation billing coordinator. The database
 * side is covered by scripts/generation-billing-sql.test.ts; here a fake engine
 * proves the ordering and fail-closed rules without a network or a database.
 */

const baseSettings = {
  CREDIT_ENGINE_ENABLED: 'true',
  MAVLY_CREDIT_CONVERSION_APPROVED: 'true',
  MAVLY_CREDIT_CONVERSION_RATE: '1',
  TOTALUM_MIN_AVAILABLE_CREDITS: '50',
  // The orchestrator test does not call Totalum; the SQL test exercises the
  // upstream budget. Disabling the preflight keeps this test hermetic.
  TOTALUM_PREFLIGHT_ENABLED: 'false',
} as NodeJS.ProcessEnv;

function configFrom(env: NodeJS.ProcessEnv = baseSettings): ServerConfig {
  return { credits: resolveCreditEngineSettings(env) } as ServerConfig;
}

function operation(overrides: Partial<GenerationOperation> = {}): GenerationOperation {
  return {
    id: 'op-row-1',
    user_id: 'user-1',
    project_id: 'proj-a',
    totalum_project_id: 'proj-a',
    client_operation_id: 'client-op-1',
    state: 'created',
    reservation_key: null,
    reserved_credits: '0.00000000',
    conversion_rate: '1',
    totalum_run_id: null,
    actual_totalum_credits: null,
    mavly_credits: null,
    authorized_credits: null,
    unbilled_credits: '0.00000000',
    overrun_resolved_at: null,
    overrun_resolved_by: null,
    overrun_note: null,
    submission_attempts: 0,
    submitted_at: null,
    last_observed_at: null,
    settled_at: null,
    failure_code: null,
    failure_message: null,
    metadata: {},
    checkpoint: {},
    checkpointed_at: null,
    paused_at: null,
    pause_reason: null,
    resumed_at: null,
    cancelled_at: null,
    resume_count: 0,
    available_credits_at_pause: null,
    created_at: new Date(0).toISOString(),
    updated_at: new Date(0).toISOString(),
    ...overrides,
  };
}

interface Calls {
  overrun: number;
  reserve: number;
  setReservation: number;
  claim: number;
}

function fakeEngine(options: {
  settings?: NodeJS.ProcessEnv;
  duplicate?: boolean;
  operation?: GenerationOperation;
  overrunPending?: boolean;
  claimed?: boolean;
  beginOk?: boolean;
} = {}) {
  const calls: Calls = { overrun: 0, reserve: 0, setReservation: 0, claim: 0 };
  const op = options.operation ?? operation();
  const settings = resolveCreditEngineSettings(options.settings ?? baseSettings);

  const engine = {
    active: settings.active,
    configError: settings.errors.join(' ') || null,
    settings,
    serviceClient: () => null,
    readOverrunStatus: async () => {
      calls.overrun += 1;
      return {
        pending: options.overrunPending === true,
        count: options.overrunPending ? 1 : 0,
        credits: options.overrunPending ? '20.00000000' : '0.00000000',
      };
    },
    beginGenerationOperation: async () => {
      if (options.beginOk === false) {
        return { ok: false, code: 'GENERATION_OPERATION_FAILED', message: 'no' };
      }
      return { ok: true, duplicate: options.duplicate === true, operation: op };
    },
    reserveGeneration: async () => {
      calls.reserve += 1;
      return {
        ok: true,
        reservationKey: 'reserve:gen:user-1:proj-a:client-op-1',
        reserved: '10.00000000',
        available: '90.00000000',
      };
    },
    setGenerationReservation: async () => {
      calls.setReservation += 1;
      return {
        ok: true,
        operation: operation({
          reservation_key: 'reserve:gen:user-1:proj-a:client-op-1',
          reserved_credits: '10.00000000',
        }),
      };
    },
    claimGenerationSubmission: async () => {
      calls.claim += 1;
      return {
        ok: true,
        claimed: options.claimed !== false,
        operation: op,
      };
    },
  } as unknown as CreditEngine;

  return { engine, calls };
}

test('generation billing: a disabled engine blocks generation instead of running unmetered', async () => {
  const { engine, calls } = fakeEngine({
    settings: {
      CREDIT_ENGINE_ENABLED: 'false',
    } as NodeJS.ProcessEnv,
  });
  const result = await beginGenerationBilling({
    config: configFrom({ CREDIT_ENGINE_ENABLED: 'false' } as NodeJS.ProcessEnv),
    engine,
    userId: 'user-1',
    projectId: 'proj-a',
    totalumProjectId: 'proj-a',
    operationId: 'client-op-1',
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.code, 'GENERATION_BILLING_UNAVAILABLE');
    assert.equal(result.status, 503);
  }
  assert.equal(calls.overrun, 0);
  assert.equal(calls.reserve, 0);
});

test('generation billing: an explicit development escape hatch still runs metered=false', async () => {
  const env = {
    CREDIT_ENGINE_ENABLED: 'false',
    MAVLY_GENERATION_UNMETERED_ALLOWED: 'true',
  } as NodeJS.ProcessEnv;
  const { engine } = fakeEngine({ settings: env });
  const result = await beginGenerationBilling({
    config: configFrom(env),
    engine,
    userId: 'user-1',
    projectId: 'proj-a',
    totalumProjectId: 'proj-a',
    operationId: 'client-op-1',
  });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.metered, false);
});

test('generation billing: an unapproved conversion rate blocks with a config error', async () => {
  const env = {
    CREDIT_ENGINE_ENABLED: 'true',
    MAVLY_CREDIT_CONVERSION_APPROVED: 'false',
    MAVLY_CREDIT_CONVERSION_RATE: '1',
  } as NodeJS.ProcessEnv;
  const { engine, calls } = fakeEngine({ settings: env });
  const result = await beginGenerationBilling({
    config: configFrom(env),
    engine,
    userId: 'user-1',
    projectId: 'proj-a',
    totalumProjectId: 'proj-a',
    operationId: 'client-op-1',
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, 'CREDIT_ENGINE_CONFIG_ERROR');
  assert.equal(calls.reserve, 0);
});

test('generation billing: an unresolved overrun blocks new generation', async () => {
  const { engine, calls } = fakeEngine({ overrunPending: true });
  const result = await beginGenerationBilling({
    config: configFrom(),
    engine,
    userId: 'user-1',
    projectId: 'proj-a',
    totalumProjectId: 'proj-a',
    operationId: 'client-op-1',
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.code, 'GENERATION_BILLING_REVIEW_REQUIRED');
    assert.equal(result.status, 409);
  }
  assert.equal(calls.reserve, 0);
});

test('generation billing: one operation reserves and claims exactly once', async () => {
  const { engine, calls } = fakeEngine();
  const result = await beginGenerationBilling({
    config: configFrom(),
    engine,
    userId: 'user-1',
    projectId: 'proj-a',
    totalumProjectId: 'proj-a',
    operationId: 'client-op-1',
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.metered, true);
    assert.equal(result.replay, false);
    assert.equal(result.shouldSubmit, true);
    assert.equal(result.operation?.id, 'op-row-1');
  }
  assert.equal(calls.reserve, 1);
  assert.equal(calls.setReservation, 1);
  assert.equal(calls.claim, 1);
});

test('generation billing: a duplicate with a run replays without resubmitting', async () => {
  const { engine, calls } = fakeEngine({
    duplicate: true,
    operation: operation({
      state: 'submitted',
      totalum_run_id: 'run-1',
      reservation_key: 'reserve:gen:user-1:proj-a:client-op-1',
    }),
  });
  const result = await beginGenerationBilling({
    config: configFrom(),
    engine,
    userId: 'user-1',
    projectId: 'proj-a',
    totalumProjectId: 'proj-a',
    operationId: 'client-op-1',
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.replay, true);
    assert.equal(result.shouldSubmit, false);
    assert.equal(result.operation?.totalum_run_id, 'run-1');
  }
  assert.equal(calls.reserve, 0);
  assert.equal(calls.claim, 0);
});

test('generation billing: a duplicate already submitting never claims again', async () => {
  const { engine, calls } = fakeEngine({
    duplicate: true,
    operation: operation({ state: 'submitting' }),
  });
  const result = await beginGenerationBilling({
    config: configFrom(),
    engine,
    userId: 'user-1',
    projectId: 'proj-a',
    totalumProjectId: 'proj-a',
    operationId: 'client-op-1',
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.replay, false);
    assert.equal(result.shouldSubmit, false);
  }
  assert.equal(calls.reserve, 0);
  assert.equal(calls.claim, 0);
});

test('generation billing: a lost submission claim reports the operation without reserving twice', async () => {
  const { engine, calls } = fakeEngine({ claimed: false });
  const result = await beginGenerationBilling({
    config: configFrom(),
    engine,
    userId: 'user-1',
    projectId: 'proj-a',
    totalumProjectId: 'proj-a',
    operationId: 'client-op-1',
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.replay, false);
    assert.equal(result.shouldSubmit, false);
  }
  assert.equal(calls.reserve, 1);
  assert.equal(calls.claim, 1);
});
