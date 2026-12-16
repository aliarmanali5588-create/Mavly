import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

/**
 * Migration 030 against the real 003 + 009 + 010 schema.
 *
 * This is not a text check. It builds the device/IP database, applies 030, and
 * asserts the objects are gone and signup is ungated. Two ordering bugs were
 * found this way and are now pinned: a trigger function must be dropped before
 * its function, and the table drops must follow the foreign-key direction.
 */

const DEVICE_TABLES = [
  'mavly_devices',
  'mavly_device_accounts',
  'mavly_signup_attempts',
  'mavly_security_events',
  'mavly_signup_reservations',
  'mavly_device_ip_observations',
];

const DEVICE_FUNCTIONS = [
  'register_or_verify_device_account',
  'reserve_mavly_device_signup',
  'record_mavly_device_login',
  'claim_mavly_device_signup',
  'release_mavly_device_signup',
  'admin_grant_device_exception',
  'record_mavly_device_ip_intelligence',
  'record_mavly_user_ip_intelligence',
  'record_mavly_failed_signup_challenge',
  'complete_mavly_device_signup_challenge',
  'require_mavly_signup_reservation',
  'link_mavly_reserved_signup',
  'prune_mavly_device_security_data',
  'set_mavly_devices_updated_at',
];

async function buildPopulatedDatabase(): Promise<PGlite> {
  const db = new PGlite();

  // Supabase role stand-ins: the migrations grant to and revoke from them.
  const roles = await db.query<{ rolname: string }>('select rolname from pg_roles');
  const have = new Set(roles.rows.map((r) => r.rolname));
  for (const role of ['anon', 'authenticated', 'service_role']) {
    if (!have.has(role)) {
      await db.exec(`create role "${role}" nologin noinherit`);
    }
  }

  await db.exec('create schema if not exists auth');
  await db.exec(`
    create function auth.uid() returns uuid language sql stable as
      $$ select null::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as
      $$ select '{}'::jsonb $$;
  `);
  await db.exec(`
    create table if not exists auth.users (
      id uuid primary key default gen_random_uuid(),
      email text,
      created_at timestamptz not null default now(),
      email_confirmed_at timestamptz,
      raw_app_meta_data jsonb not null default '{}'::jsonb
    );
  `);

  // 009 depends on the admin allowlist helper from 003.
  for (const file of [
    'supabase/migrations/003_admin_allowlist.sql',
    'supabase/migrations/009_device_security.sql',
    'supabase/migrations/010_ip_intelligence.sql',
  ]) {
    await db.exec(fs.readFileSync(file, 'utf8'));
  }
  return db;
}

test('migration 030 removes the device registry and ungates signup', async () => {
  const db = await buildPopulatedDatabase();

  try {
    // The gate must be live before the removal: this is what blocked signups.
    const before = await db.query<{ c: string }>(
      `select count(*)::text as c from pg_trigger t
       join pg_class c on c.oid = t.tgrelid
       where t.tgname = 'trg_mavly_require_signup_reservation'`
    );
    assert.equal(before.rows[0]?.c, '1', 'the signup gate must exist before 030');

    const migration = fs.readFileSync(
      'supabase/migrations/030_remove_ip_intelligence_and_device_security.sql',
      'utf8'
    );

    // Must apply cleanly, and again without erroring (idempotent).
    await db.exec(migration);
    await db.exec(migration);

    const tables = await db.query<{ relname: string }>(
      `select c.relname from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'r' and c.relname = any($1)`,
      [DEVICE_TABLES]
    );
    assert.deepEqual(
      tables.rows.map((r) => r.relname).sort(),
      [],
      'every device/IP table must be dropped'
    );

    const triggers = await db.query<{ c: string }>(
      `select count(*)::text as c from pg_trigger t
       join pg_class c on c.oid = t.tgrelid
       where t.tgname in (
         'trg_mavly_require_signup_reservation',
         'trg_mavly_link_reserved_signup'
       )`
    );
    assert.equal(triggers.rows[0]?.c, '0', 'both signup triggers must be dropped');

    const functions = await db.query<{ proname: string }>(
      `select p.proname from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = any($1)`,
      [DEVICE_FUNCTIONS]
    );
    assert.deepEqual(
      functions.rows.map((r) => r.proname).sort(),
      [],
      'every device/IP function must be dropped'
    );

    // Unrestricted signup: four accounts from one "device", no gate.
    for (const email of ['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com']) {
      await db.query(
        'insert into auth.users (id, email, email_confirmed_at) values (gen_random_uuid(), $1, now())',
        [email]
      );
    }
    const users = await db.query<{ c: string }>('select count(*)::text as c from auth.users');
    assert.equal(users.rows[0]?.c, '4', 'signup must succeed with no IP or device gate');

    // Unrelated security must survive: admin authorization is untouched.
    const admin = await db.query<{ c: string }>(
      `select count(*)::text as c from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'is_mavly_admin'`
    );
    assert.equal(admin.rows[0]?.c, '1', 'is_mavly_admin() must be preserved');

    const allowlist = await db.query<{ c: string }>(
      `select count(*)::text as c from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname = 'admin_allowlist'`
    );
    assert.equal(allowlist.rows[0]?.c, '1', 'the admin allowlist table must be preserved');
  } finally {
    await db.close();
  }
});
