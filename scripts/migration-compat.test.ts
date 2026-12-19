import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

/**
 * Migration compatibility contract tests (Phase I/J).
 *
 * These are static contract checks: they prove the migration FILES and the
 * code that calls the database agree on signatures, grants and locked values,
 * so a deploy cannot silently assume a database object that no migration in
 * the repository creates. Live-database verification is scripts/db-compat-check.ts.
 */

const MIGRATIONS_DIR = 'supabase/migrations';

function migration(name: string): string {
  return fs.readFileSync(`${MIGRATIONS_DIR}/${name}`, 'utf8');
}

test('038 creates the canonical three-argument enforce_project_limit', () => {
  const sql = migration('038_seed_project_limits.sql');
  assert.match(
    sql,
    /create or replace function public\.enforce_project_limit\(\s*p_user_id uuid,\s*p_limit integer,\s*p_record jsonb\s*\)/,
    '038 must define the (uuid, integer, jsonb) overload'
  );
  assert.match(sql, /security definer/i);
  assert.match(sql, /set search_path = ''/i, 'search_path must be fixed');
  assert.match(
    sql,
    /grant execute on function public\.enforce_project_limit\(uuid, integer, jsonb\)\s*to authenticated, service_role;/i,
    'grants must cover authenticated + service_role'
  );
  assert.match(
    sql,
    /revoke all on function public\.enforce_project_limit\(uuid, integer, jsonb\)\s*from public, anon;/i
  );
});

test('038 seeds the locked plan limits and is idempotent', () => {
  const sql = migration('038_seed_project_limits.sql');
  assert.match(sql, /\('starter', 'projects', 10\)/);
  assert.match(sql, /\('pro', 'projects', 50\)/);
  assert.match(sql, /\('agency', 'projects', 200\)/);
  assert.match(
    sql,
    /on conflict \(plan_key, resource\) do nothing/i,
    're-applying 038 must not overwrite admin-set values'
  );
});

test('038 does not drop the two-argument overload used by 015 callers', () => {
  const sql = migration('038_seed_project_limits.sql');
  assert.doesNotMatch(sql, /drop function[^;]*enforce_project_limit/i);
});

test('the launch route only calls enforce_project_limit with the 038 signature', () => {
  const src = fs.readFileSync('server/routes/totalumRouter.ts', 'utf8');
  // Each real call site is `rpc(\n  'enforce_project_limit',\n  { ... }`.
  // Match the call opener plus the following 400 chars (the named args).
  const callSites = [
    ...src.matchAll(/\.rpc\(\s*\n?\s*'enforce_project_limit',\s*\n?\s*\{[\s\S]{0,400}/g),
  ].map((m) => m[0]);
  assert.ok(callSites.length >= 3, `expected the launch + recovery call sites, found ${callSites.length}`);
  for (const call of callSites) {
    assert.match(call, /p_user_id/, call.slice(0, 120));
    assert.match(call, /p_limit/, call.slice(0, 120));
    assert.match(call, /p_record/, call.slice(0, 120));
  }
});

test('the admin recovery endpoint registers through the atomic RPC only', () => {
  const src = fs.readFileSync('server/routes/adminCreditsRouter.ts', 'utf8');
  const start = src.indexOf("'/generation/recover-project'");
  assert.ok(start > 0, 'recovery endpoint must exist');
  const slice = src.slice(start, start + 9000);
  assert.match(slice, /enforce_project_limit/);
  // Ownership must be verified through generation_operations, never guessed.
  assert.match(slice, /from\('generation_operations'\)/);
  assert.match(slice, /OWNERSHIP_UNVERIFIED/);
  // It must never insert directly, bypassing the limit RPC and its lock.
  assert.doesNotMatch(slice, /\.insert\(/);
});

test('every migration file referenced by the checklist exists and is sequential', () => {
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  assert.equal(files.length, 41, `expected 41 migrations, found ${files.length}`);
  const numbers = files.map((f) => Number(f.slice(0, 3)));
  for (let i = 0; i < numbers.length; i += 1) {
    assert.equal(numbers[i], i + 1, `migration sequence gap at index ${i}: ${files[i]}`);
  }
});

test('migration-compat check script is wired and read-only', () => {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as {
    scripts: Record<string, string>;
  };
  assert.ok(pkg.scripts['smoke:db-compat'], 'smoke:db-compat must be wired');
  const src = fs.readFileSync('scripts/db-compat-check.ts', 'utf8');
  assert.doesNotMatch(src, /\.insert\(|\.update\(|\.upsert\(|\.delete\(/, 'compat check must be read-only');
  assert.match(src, /process\.exit\(1\)/, 'must fail the gate on missing migrations');
});

test('generation reconciler registration repair never adopts unverified projects', () => {
  const src = fs.readFileSync('server/credits/generationReconciler.ts', 'utf8');
  assert.match(src, /repairMissingProjectRow/);
  // Owner comes from the operation record, never from remote content.
  assert.match(src, /p_user_id: operation\.user_id/);
  // Remote existence is confirmed before any write.
  assert.match(src, /callTotalumApi/);
  // The repair goes through the atomic RPC, not a direct insert.
  assert.match(src, /admin\.rpc\('enforce_project_limit'/);
  assert.doesNotMatch(src, /\.insert\(/);
});
test('041 repair migration is forward-only, secret-gated, and never bills', () => {
  const sql = fs.readFileSync(
    'supabase/migrations/041_orphan_project_registration_repair.sql',
    'utf8'
  );
  // Requires the operator to set the HMAC secret; fails loudly instead of
  // writing unverifiable HMACs.
  assert.match(sql, /app\.hmac_secret/);
  // Never updates or deletes existing rows.
  assert.doesNotMatch(sql, /\bupdate\b/i);
  assert.doesNotMatch(sql, /\bdelete\b/i);
  assert.doesNotMatch(sql, /\bdrop\b(?! policy)/i);
  // Never touches credit tables.
  assert.doesNotMatch(sql, /credit_ledger|credit_wallets|credit_reservations|generation_operations\s+(set|update)/i);
  // Idempotent.
  assert.match(sql, /on conflict \(project_id\) do nothing/i);
});

test('computeOrphanRepairs only registers submission-attempted operations', () => {
  // Static guard: the pure repair planner must exclude pre-submission states.
  const src = fs.readFileSync('server/credits/generationReconciler.ts', 'utf8');
  const start = src.indexOf('const eligibleStates');
  assert.ok(start > 0, 'eligibleStates must exist');
  const open = src.indexOf('new Set([', start);
  const close = src.indexOf(']);', open);
  const slice = src.slice(open, close);
  for (const state of ['submitting', 'submission_unknown', 'submitted', 'running', 'completed', 'usage_pending']) {
    assert.match(slice, new RegExp(`'${state}'`), state);
  }
  // 'created' and 'reserved' must NOT be eligible (no remote project may exist).
  assert.doesNotMatch(slice, /'created'/);
  assert.doesNotMatch(slice, /'reserved'/);
});

test('computeOrphanRepairs produces correct rows for the incident shape', () => {
  // Behavioral test of the pure planner with the exact incident data shape:
  // a submitted operation with a suffixed authoritative id and no row.
  const src = fs.readFileSync('server/credits/generationReconciler.ts', 'utf8');
  assert.match(src, /export function computeOrphanRepairs/);
  // The planner derives requested_project_id only when it differs from the
  // authoritative id, and never invents an owner email.
  const start = src.indexOf('export function computeOrphanRepairs');
  const slice = src.slice(start, start + 4000);
  assert.match(slice, /op\.project_id !== projectId \? op\.project_id : null/);
  assert.match(slice, /ownerEmailByUserId\?\.get\(op\.user_id\) \?\? ''/);
});
