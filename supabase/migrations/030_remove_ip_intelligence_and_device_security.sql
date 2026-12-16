-- ============================================================================
-- Migration: 030_remove_ip_intelligence_and_device_security.sql
-- Description: Removes the IP Intelligence and Device Security systems:
--              the auth.users signup gate, the device/IP registry tables,
--              all device-security RPCs, and the IP intelligence storage.
--              Forward-only: migrations 009, 010 and 028 are left untouched.
-- Preserves:   All unrelated auth, billing, credits, ownership and audit data.
--              The referral attribution RPC (016) reads mavly_device_accounts
--              inside an `exception when undefined_table` block, so it
--              degrades to v_shared := 0 after these tables are dropped.
-- ============================================================================

begin;

/* -------------------------------------------------------------------------- */
/* 1. Remove the auth.users signup gate triggers                              */
/* -------------------------------------------------------------------------- */

-- These two triggers are the hard blocker: they reject every auth.users insert
-- unless an IP reservation exists, which is what produced
-- IP_INTELLIGENCE_UNAVAILABLE at signup.
drop trigger if exists trg_mavly_require_signup_reservation on auth.users;
drop trigger if exists trg_mavly_link_reserved_signup on auth.users;

/* -------------------------------------------------------------------------- */
/* 2. Drop device-security and IP-intelligence RPCs                           */
/* -------------------------------------------------------------------------- */

-- Signature-independent drops. Migration 028 redefined some of these with a
-- different parameter list than 009/010 created, so naming an exact signature
-- would silently miss the live overload and leave a function that still
-- references the tables below. Dropping by name removes every overload.
do $$
declare
    v_fn record;
    v_sig text;
begin
    for v_fn in
        select p.oid, p.proname, pg_get_function_identity_arguments(p.oid) as args
        from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname in (
              'register_or_verify_device_account',
              'reserve_mavly_device_signup',
              'claim_mavly_device_signup',
              'record_mavly_device_login',
              'release_mavly_device_signup',
              'admin_grant_device_exception',
              'record_mavly_device_ip_intelligence',
              'record_mavly_user_ip_intelligence',
              'record_mavly_failed_signup_challenge',
              'complete_mavly_device_signup_challenge',
              'prune_mavly_device_security_data',
              'require_mavly_signup_reservation',
              'link_mavly_reserved_signup'
          )
    loop
        v_sig := format('drop function if exists public.%I(%s)',
                        v_fn.proname, v_fn.args);
        execute v_sig;
    end loop;
end;
$$;

-- Drop the updated-at trigger before its function: Postgres refuses to drop a
-- function that a trigger still depends on.
drop trigger if exists trg_mavly_devices_updated_at on public.mavly_devices;
drop function if exists public.set_mavly_devices_updated_at();

/* -------------------------------------------------------------------------- */
/* 3. Drop the device-security and IP-intelligence tables                     */
/* -------------------------------------------------------------------------- */

-- Drop order follows the foreign keys, not the logical grouping:
--   mavly_signup_attempts -> mavly_signup_reservations -> mavly_devices
--   mavly_security_events, mavly_device_accounts,
--   mavly_device_ip_observations -> mavly_devices
-- Every FK below points at a table already dropped at that point.
drop table if exists public.mavly_signup_attempts;
drop table if exists public.mavly_signup_reservations;
drop table if exists public.mavly_security_events;
drop table if exists public.mavly_device_accounts;
drop table if exists public.mavly_device_ip_observations;
drop table if exists public.mavly_devices;

commit;
