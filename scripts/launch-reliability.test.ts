import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  isActiveLaunchOperation,
  isMissingRpcFunctionError,
  isStaleLaunchOperation,
  LAUNCH_STALE_OPERATION_MS,
} from '../server/launchRecoveryPolicy.ts';
import { shouldClearGenerationOperationId } from '../src/lib/generationOperation.ts';

/**
 * Launch reliability contract tests.
 *
 * The SQL behavior of enforce_project_limit (signature, limits, concurrency,
 * idempotent seed, rollback) is exercised against real PostgreSQL behavior in
 * scripts/project-limits.test.ts. The generation operation state machine runs
 * against PGlite in scripts/generation-billing-sql.test.ts. This file covers
 * the recovery policy and the route/client invariants that prevent duplicate
 * launches and permanently stuck 409 states.
 */

function op(
  overrides: Partial<{
    state: string;
    updated_at: string;
    submitted_at: string | null;
    created_at: string;
  }> = {}
) {
  return {
    state: 'submitting',
    updated_at: '2026-12-18T10:00:00.000Z',
    submitted_at: '2026-12-18T10:00:00.000Z',
    created_at: '2026-12-18T10:00:00.000Z',
    ...overrides,
  };
}

test('active launch states include in-flight and replayable states', () => {
  for (const state of [
    'created',
    'reserved',
    'submitting',
    'submission_unknown',
    'submitted',
    'running',
    'usage_pending',
    'reconciliation_required',
  ]) {
    assert.equal(isActiveLaunchOperation(state), true, state);
  }
  for (const state of ['failed', 'released', 'settled', 'cancelled']) {
    assert.equal(isActiveLaunchOperation(state), false, state);
  }
});

test('stale recovery applies only after the bounded window and only to uncertain states', () => {
  const now = Date.parse('2026-12-18T10:10:00.000Z');
  for (const state of ['created', 'reserved', 'submitting', 'submission_unknown', 'submitted']) {
    assert.equal(isStaleLaunchOperation(op({ state }), now), true, state);
  }
  assert.equal(
    isStaleLaunchOperation(
      op({
        state: 'submitting',
        updated_at: new Date(now - LAUNCH_STALE_OPERATION_MS + 1000).toISOString(),
      }),
      now
    ),
    false,
    'recent operation is not stale'
  );
  for (const state of ['running', 'usage_pending', 'settled', 'failed', 'released']) {
    assert.equal(isStaleLaunchOperation(op({ state }), now), false, state);
  }
});

test('missing RPC detection covers PostgREST and Postgres function-not-found errors', () => {
  assert.equal(
    isMissingRpcFunctionError(
      {
        code: 'PGRST202',
        message:
          'Could not find the function public.enforce_project_limit(p_limit, p_record, p_user_id) in the schema cache',
      },
      'enforce_project_limit'
    ),
    true
  );
  assert.equal(
    isMissingRpcFunctionError(
      {
        code: '42883',
        message: 'function public.enforce_project_limit(uuid, integer, jsonb) does not exist',
      },
      'enforce_project_limit'
    ),
    true
  );
  assert.equal(
    isMissingRpcFunctionError(
      { code: 'PGRST202', message: 'Could not find the function public.other_rpc(a) in the schema cache' },
      'enforce_project_limit'
    ),
    false
  );
  assert.equal(isMissingRpcFunctionError({ code: '23505', message: 'duplicate key' }, 'enforce_project_limit'), false);
});

test('client keeps the operation id on retryable launch errors', () => {
  for (const input of [
    { status: 409, errorCode: 'GENERATION_SUBMISSION_PENDING' },
    { status: 409, errorCode: 'PROJECT_NOT_PERSISTED' },
    { status: 500, errorCode: 'LAUNCH_PROJECT_FAILED' },
    { status: 503, errorCode: 'PROJECT_REGISTRATION_FAILED' },
    { status: 504, errorCode: 'REQUEST_TIMEOUT' },
    { status: 0, errorCode: 'NETWORK_ERROR' },
  ]) {
    assert.equal(shouldClearGenerationOperationId(input), false, JSON.stringify(input));
  }
  for (const input of [
    { status: 400, errorCode: 'PROMPT_REQUIRED' },
    { status: 401, errorCode: 'UNAUTHORIZED' },
    { status: 402, errorCode: 'INSUFFICIENT_CREDITS' },
    { status: 403, errorCode: 'PROJECT_LIMIT_REACHED' },
    { status: 409, errorCode: 'GENERATION_ALREADY_PROCESSED' },
    { status: 409, errorCode: 'LAUNCH_OPERATION_EXPIRED' },
  ]) {
    assert.equal(shouldClearGenerationOperationId(input), true, JSON.stringify(input));
  }
});

test('launch route recovers missing project rows and registers before marking submitted', () => {
  const src = fs.readFileSync('server/routes/totalumRouter.ts', 'utf8');
  const start = src.indexOf("'/projects/launch'");
  const end = src.indexOf('// Get single owned project metadata', start);
  assert.ok(start > 0 && end > start, 'launch route slice must be found');
  const launchSrc = src.slice(start, end);

  // Idempotent replay by project id and by active operation for a fresh op id.
  assert.match(launchSrc, /existingProjectBeforeLaunch/);
  assert.match(launchSrc, /getLatestLaunchOperationForProject/);
  assert.match(launchSrc, /isActiveLaunchOperation\(prior\.state\)/);

  // The old permanent 409 is replaced by recovery/persistence + bounded expiry.
  assert.doesNotMatch(launchSrc, /'That launch already started but its project is still being saved\. Retry shortly\.'/);
  assert.match(launchSrc, /PROJECT_REGISTRATION_FAILED/);
  assert.match(launchSrc, /RPC_FUNCTION_MISSING/);
  assert.match(launchSrc, /LAUNCH_OPERATION_EXPIRED/);
  assert.match(launchSrc, /isStaleLaunchOperation\(operation\)/);

  // Project registration must happen before the operation is marked submitted
  // on the normal launch path (last RPC call before last complete call).
  const lastRpc = launchSrc.lastIndexOf("client.rpc('enforce_project_limit'");
  const lastComplete = launchSrc.lastIndexOf('completeGenerationSubmission(');
  assert.ok(lastRpc > 0 && lastComplete > lastRpc, 'completeGenerationSubmission runs after project registration');

  // Retryable 5xx errors use a retryable wire shape, never a raw database error.
  assert.match(launchSrc, /errorCode: missingRpc\s*\?\s*'RPC_FUNCTION_MISSING'/);

  // The authoritative Totalum id write must be verified: a failed persistence
  // keeps the operation recoverable and never proceeds to registration as if
  // the id were stored (this is what orphaned the incident projects).
  assert.match(
    launchSrc,
    /const updated = await creditEngine\.setGenerationOperationProject\(/,
    'setGenerationOperationProject result must be checked'
  );
  assert.match(
    launchSrc,
    /PROJECT_ID_PERSISTENCE_FAILED/,
    'persistence failure must be logged with an explicit failure stage'
  );
  assert.match(
    launchSrc,
    /markGenerationSubmissionUnknown\(\s*launchOperation\.id,\s*'Authoritative Totalum project id could not be persisted'/,
    'failed id persistence must leave the operation recoverable, never submitted'
  );
});

test('setGenerationOperationProject never swallows persistence errors', () => {
  const src = fs.readFileSync('server/credits/creditEngine.ts', 'utf8');
  const start = src.indexOf('async setGenerationOperationProject');
  assert.ok(start > 0, 'method must exist');
  const slice = src.slice(start, start + 4000);
  // Every failure path logs a structured error with the failure stage.
  const logCalls = slice.match(/console\.error\(/g) ?? [];
  assert.ok(logCalls.length >= 3, 'all three failure paths must log');
  assert.match(slice, /failureStage/);
  assert.match(slice, /retryability/);
  // No silent `if (error) return null` without logging.
  assert.doesNotMatch(slice, /if \(error\) return null;/);
});

test('launch callers use the shared definitive-rejection check for operation ids', () => {
  for (const file of [
    'src/components/dashboard/DashboardHomePage.tsx',
    'src/components/IdeaComposer.tsx',
    'src/components/workspace/ProjectWorkspacePage.tsx',
  ]) {
    const src = fs.readFileSync(file, 'utf8');
    assert.match(src, /shouldClearGenerationOperationId/, file);
    assert.doesNotMatch(
      src,
      /err\.status > 0 && err\.status < 500\s*\)\s*\{\s*clearGenerationOperationId\(\)/,
      `${file} must not clear the operation id on retryable 4xx states`
    );
  }
});
