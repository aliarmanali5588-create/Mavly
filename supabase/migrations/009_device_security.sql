-- Mavly: Anti-Multi-Account & Device Security Registry
--
-- Apply 003_admin_allowlist.sql first (for public.is_mavly_admin()).
-- This migration is idempotent and safe to re-run.
--
-- Security model:
--   * Strict maximum of 2 accounts per physical device (configurable per device
--     only via admin-granted shared-device exceptions).
--   * Atomic PostgreSQL RPCs using pg_advisory_xact_lock prevent race conditions
--     across concurrent signups, incognito sessions, and OAuth callbacks.
--   * Direct table writes are revoked from anon/authenticated; only service_role
--     and SECURITY DEFINER RPCs mutate security state.
--   * Privacy-conscious: raw device tokens, emails, and IPs are never stored;
--     only server-salted HMAC hashes are persisted.

begin;

do $$
begin
    if to_regprocedure('public.is_mavly_admin()') is null then
        raise exception
            'public.is_mavly_admin() is missing. Apply 003_admin_allowlist.sql first.';
    end if;
end $$;

/* -------------------------------------------------------------------------- */
/* 1. Devices Registry                                                        */
/* -------------------------------------------------------------------------- */

create table if not exists public.mavly_devices (
    id uuid primary key default gen_random_uuid(),
    device_token_hash text not null unique,
    fingerprint_hash text,
    user_agent_family text,
    max_accounts integer not null default 2
        check (max_accounts >= 1 and max_accounts <= 50),
    exception_granted boolean not null default false,
    exception_reason text,
    exception_granted_by uuid references auth.users (id) on delete set null,
    exception_granted_at timestamptz,
    risk_score integer not null default 0
        check (risk_score >= 0 and risk_score <= 100),
    is_flagged boolean not null default false,
    last_ip_hash text,
    first_seen_at timestamptz not null default now(),
    last_seen_at timestamptz not null default now(),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists idx_mavly_devices_fingerprint_hash
    on public.mavly_devices (fingerprint_hash)
    where fingerprint_hash is not null;

create index if not exists idx_mavly_devices_flagged_risk
    on public.mavly_devices (is_flagged, risk_score desc, updated_at desc);

/* -------------------------------------------------------------------------- */
/* 2. Device-to-Account Mapping                                               */
/* -------------------------------------------------------------------------- */

create table if not exists public.mavly_device_accounts (
    id uuid primary key default gen_random_uuid(),
    device_id uuid not null references public.mavly_devices (id) on delete cascade,
    user_id uuid not null references auth.users (id) on delete cascade,
    auth_provider text not null default 'unknown',
    email_domain text,
    status text not null default 'active'
        check (status in ('active', 'blocked', 'revoked')),
    first_linked_at timestamptz not null default now(),
    last_seen_at timestamptz not null default now(),
    unique (device_id, user_id)
);

create index if not exists idx_mavly_device_accounts_user_id
    on public.mavly_device_accounts (user_id, status);

create index if not exists idx_mavly_device_accounts_device_status
    on public.mavly_device_accounts (device_id, status);

/* -------------------------------------------------------------------------- */
/* 3. Signup Attempts & Rate/Abuse Ledger                                     */
/* -------------------------------------------------------------------------- */

create table if not exists public.mavly_signup_attempts (
    id uuid primary key default gen_random_uuid(),
    device_id uuid references public.mavly_devices (id) on delete set null,
    device_token_hash text,
    fingerprint_hash text,
    ip_hash text,
    user_id uuid references auth.users (id) on delete set null,
    email_hash text,
    email_domain text,
    auth_provider text not null default 'unknown',
    outcome text not null
        check (outcome in (
            'allowed',
            'existing_account',
            'blocked_device_limit',
            'blocked_rate_limit',
            'blocked_disposable_email',
            'blocked_high_risk',
            'error'
        )),
    risk_score integer not null default 0,
    risk_flags jsonb not null default '[]'::jsonb,
    created_at timestamptz not null default now()
);

create index if not exists idx_mavly_signup_attempts_device_created
    on public.mavly_signup_attempts (device_id, created_at desc);

create index if not exists idx_mavly_signup_attempts_ip_created
    on public.mavly_signup_attempts (ip_hash, created_at desc)
    where ip_hash is not null;

/* -------------------------------------------------------------------------- */
/* 4. Auditable Security Events                                               */
/* -------------------------------------------------------------------------- */

create table if not exists public.mavly_security_events (
    id uuid primary key default gen_random_uuid(),
    device_id uuid references public.mavly_devices (id) on delete set null,
    user_id uuid references auth.users (id) on delete set null,
    event_type text not null,
    severity text not null default 'info'
        check (severity in ('info', 'warning', 'high', 'critical')),
    risk_score integer not null default 0,
    details jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
);

create index if not exists idx_mavly_security_events_created
    on public.mavly_security_events (created_at desc);

create index if not exists idx_mavly_security_events_device
    on public.mavly_security_events (device_id, created_at desc)
    where device_id is not null;

create index if not exists idx_mavly_security_events_user
    on public.mavly_security_events (user_id, created_at desc)
    where user_id is not null;

/* -------------------------------------------------------------------------- */
/* 5. RLS & Privileges                                                        */
/* -------------------------------------------------------------------------- */

alter table public.mavly_devices enable row level security;
alter table public.mavly_device_accounts enable row level security;
alter table public.mavly_signup_attempts enable row level security;
alter table public.mavly_security_events enable row level security;

revoke all on table public.mavly_devices from public, anon, authenticated;
revoke all on table public.mavly_device_accounts from public, anon, authenticated;
revoke all on table public.mavly_signup_attempts from public, anon, authenticated;
revoke all on table public.mavly_security_events from public, anon, authenticated;

grant all on table public.mavly_devices to service_role;
grant all on table public.mavly_device_accounts to service_role;
grant all on table public.mavly_signup_attempts to service_role;
grant all on table public.mavly_security_events to service_role;

-- Authenticated users may only view their own device-account link rows
drop policy if exists "mavly_device_accounts_select_own"
    on public.mavly_device_accounts;
create policy "mavly_device_accounts_select_own"
    on public.mavly_device_accounts
    for select
    to authenticated
    using (auth.uid() = user_id);

-- Admin read policies
drop policy if exists "mavly_devices_select_admin" on public.mavly_devices;
create policy "mavly_devices_select_admin"
    on public.mavly_devices
    for select
    to authenticated
    using (public.is_mavly_admin());

drop policy if exists "mavly_device_accounts_select_admin"
    on public.mavly_device_accounts;
create policy "mavly_device_accounts_select_admin"
    on public.mavly_device_accounts
    for select
    to authenticated
    using (public.is_mavly_admin());

drop policy if exists "mavly_signup_attempts_select_admin"
    on public.mavly_signup_attempts;
create policy "mavly_signup_attempts_select_admin"
    on public.mavly_signup_attempts
    for select
    to authenticated
    using (public.is_mavly_admin());

drop policy if exists "mavly_security_events_select_admin"
    on public.mavly_security_events;
create policy "mavly_security_events_select_admin"
    on public.mavly_security_events
    for select
    to authenticated
    using (public.is_mavly_admin());

/* -------------------------------------------------------------------------- */
/* 6. Updated-at trigger                                                      */
/* -------------------------------------------------------------------------- */

create or replace function public.set_mavly_devices_updated_at()
returns trigger
language plpgsql
as $$
begin
    new.updated_at = now();
    return new;
end;
$$;

drop trigger if exists trg_mavly_devices_updated_at on public.mavly_devices;
create trigger trg_mavly_devices_updated_at
    before update on public.mavly_devices
    for each row
    execute function public.set_mavly_devices_updated_at();

/* -------------------------------------------------------------------------- */
/* 7. Atomic Device Registration & Account Limit Enforcement RPC              */
/* -------------------------------------------------------------------------- */

create or replace function public.register_or_verify_device_account(
    p_device_token_hash text,
    p_fingerprint_hash text default null,
    p_user_agent_family text default null,
    p_ip_hash text default null,
    p_user_id uuid default null,
    p_auth_provider text default 'unknown',
    p_email_hash text default null,
    p_email_domain text default null,
    p_risk_score integer default 0,
    p_risk_flags jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_device public.mavly_devices%rowtype;
    v_fp_device public.mavly_devices%rowtype;
    v_existing_link public.mavly_device_accounts%rowtype;
    v_active_count integer := 0;
    v_cluster_count integer := 0;
    v_effective_limit integer := 2;
    v_next_risk integer := 0;
    v_is_flagged boolean := false;
    v_outcome text := 'allowed';
begin
    if p_device_token_hash is null or char_length(btrim(p_device_token_hash)) < 16 then
        raise exception 'Invalid device token hash' using errcode = '22023';
    end if;

    -- Acquire deterministic advisory locks in sorted order to eliminate
    -- concurrent race conditions (including incognito/multi-browser signups).
    perform pg_advisory_xact_lock(hashtext('mavly_dev:' || p_device_token_hash));
    if p_fingerprint_hash is not null and char_length(btrim(p_fingerprint_hash)) >= 16 then
        perform pg_advisory_xact_lock(hashtext('mavly_fp:' || p_fingerprint_hash));
    end if;

    -- 1. Find or create device by token hash
    select *
    into v_device
    from public.mavly_devices
    where device_token_hash = p_device_token_hash
    for update;

    if not found then
        -- Check if another device row shares the same strong fingerprint hash
        if p_fingerprint_hash is not null and char_length(btrim(p_fingerprint_hash)) >= 16 then
            select *
            into v_fp_device
            from public.mavly_devices
            where fingerprint_hash = p_fingerprint_hash
            order by exception_granted desc, first_seen_at asc
            limit 1;
        end if;

        v_next_risk := least(100, greatest(0, coalesce(p_risk_score, 0)));
        if v_fp_device.id is not null then
            -- Cookie/token reset or cross-browser session on same device fingerprint
            v_next_risk := least(100, v_next_risk + 15);
        end if;
        v_is_flagged := v_next_risk >= 60;

        insert into public.mavly_devices (
            device_token_hash,
            fingerprint_hash,
            user_agent_family,
            max_accounts,
            risk_score,
            is_flagged,
            last_ip_hash
        )
        values (
            p_device_token_hash,
            nullif(btrim(p_fingerprint_hash), ''),
            nullif(left(btrim(coalesce(p_user_agent_family, '')), 120), ''),
            coalesce(v_fp_device.max_accounts, 2),
            v_next_risk,
            v_is_flagged,
            nullif(btrim(p_ip_hash), '')
        )
        returning * into v_device;

        insert into public.mavly_security_events (
            device_id, user_id, event_type, severity, risk_score, details
        )
        values (
            v_device.id,
            p_user_id,
            case when v_fp_device.id is not null then 'token_reset_detected' else 'device_registered' end,
            case when v_fp_device.id is not null then 'warning' else 'info' end,
            v_next_risk,
            jsonb_build_object(
                'matched_fingerprint_device', v_fp_device.id,
                'user_agent_family', p_user_agent_family,
                'flags', coalesce(p_risk_flags, '[]'::jsonb)
            )
        );
    else
        -- Detect fingerprint drift on existing token
        if p_fingerprint_hash is not null
           and v_device.fingerprint_hash is not null
           and v_device.fingerprint_hash <> p_fingerprint_hash then
            v_next_risk := least(100, greatest(v_device.risk_score, coalesce(p_risk_score, 0)) + 15);
            insert into public.mavly_security_events (
                device_id, user_id, event_type, severity, risk_score, details
            )
            values (
                v_device.id,
                p_user_id,
                'fingerprint_drift',
                'warning',
                v_next_risk,
                jsonb_build_object('flags', coalesce(p_risk_flags, '[]'::jsonb))
            );
        else
            v_next_risk := least(100, greatest(v_device.risk_score, coalesce(p_risk_score, 0)));
        end if;

        v_is_flagged := v_device.is_flagged or v_next_risk >= 60;

        update public.mavly_devices
        set fingerprint_hash = coalesce(fingerprint_hash, nullif(btrim(p_fingerprint_hash), '')),
            user_agent_family = coalesce(nullif(left(btrim(coalesce(p_user_agent_family, '')), 120), ''), user_agent_family),
            last_ip_hash = coalesce(nullif(btrim(p_ip_hash), ''), last_ip_hash),
            risk_score = v_next_risk,
            is_flagged = v_is_flagged,
            last_seen_at = now()
        where id = v_device.id
        returning * into v_device;
    end if;

    v_effective_limit := v_device.max_accounts;

    -- Count distinct active accounts on this device token
    select count(distinct user_id)
    into v_active_count
    from public.mavly_device_accounts
    where device_id = v_device.id
      and status = 'active';

    -- Also count distinct active accounts across any device sharing this strong fingerprint
    if v_device.fingerprint_hash is not null then
        select count(distinct da.user_id)
        into v_cluster_count
        from public.mavly_device_accounts da
        join public.mavly_devices d on d.id = da.device_id
        where d.fingerprint_hash = v_device.fingerprint_hash
          and da.status = 'active';
    else
        v_cluster_count := v_active_count;
    end if;

    v_active_count := greatest(v_active_count, v_cluster_count);

    -- Pre-check only (no user_id yet, e.g., before OAuth redirect or email signup)
    if p_user_id is null then
        if v_active_count >= v_effective_limit and not v_device.exception_granted then
            insert into public.mavly_signup_attempts (
                device_id, device_token_hash, fingerprint_hash, ip_hash,
                email_hash, email_domain, auth_provider, outcome, risk_score, risk_flags
            ) values (
                v_device.id, p_device_token_hash, p_fingerprint_hash, p_ip_hash,
                p_email_hash, p_email_domain, coalesce(p_auth_provider, 'unknown'),
                'blocked_device_limit', v_next_risk, coalesce(p_risk_flags, '[]'::jsonb)
            );
            return jsonb_build_object(
                'allowed', false,
                'reason', 'DEVICE_ACCOUNT_LIMIT_REACHED',
                'device_id', v_device.id,
                'account_count', v_active_count,
                'max_accounts', v_effective_limit,
                'risk_score', v_next_risk,
                'is_flagged', v_is_flagged
            );
        end if;

        return jsonb_build_object(
            'allowed', true,
            'reason', 'precheck_ok',
            'device_id', v_device.id,
            'account_count', v_active_count,
            'max_accounts', v_effective_limit,
            'risk_score', v_next_risk,
            'is_flagged', v_is_flagged
        );
    end if;

    -- 2. If user is ALREADY linked to this device (or fingerprint cluster), always allow login!
    select da.*
    into v_existing_link
    from public.mavly_device_accounts da
    join public.mavly_devices d on d.id = da.device_id
    where da.user_id = p_user_id
      and da.status = 'active'
      and (
          da.device_id = v_device.id
          or (v_device.fingerprint_hash is not null and d.fingerprint_hash = v_device.fingerprint_hash)
      )
    limit 1;

    if found then
        update public.mavly_device_accounts
        set last_seen_at = now()
        where id = v_existing_link.id;

        insert into public.mavly_signup_attempts (
            device_id, device_token_hash, fingerprint_hash, ip_hash, user_id,
            email_hash, email_domain, auth_provider, outcome, risk_score, risk_flags
        ) values (
            v_device.id, p_device_token_hash, p_fingerprint_hash, p_ip_hash, p_user_id,
            p_email_hash, p_email_domain, coalesce(p_auth_provider, 'unknown'),
            'existing_account', v_next_risk, coalesce(p_risk_flags, '[]'::jsonb)
        );

        return jsonb_build_object(
            'allowed', true,
            'reason', 'existing_account',
            'device_id', v_device.id,
            'account_count', v_active_count,
            'max_accounts', v_effective_limit,
            'risk_score', v_next_risk,
            'is_flagged', v_is_flagged
        );
    end if;

    -- Auth users reach this branch only after the Before User Created hook and
    -- auth.users trigger have allowed creation. This RPC is also called for
    -- legacy users on login, who must remain able to sign in even if a device
    -- is already over the signup limit.
    if v_active_count >= v_effective_limit and not v_device.exception_granted then
        v_next_risk := least(100, v_next_risk + 25);
        v_is_flagged := true;

        update public.mavly_devices
        set risk_score = v_next_risk,
            is_flagged = true
        where id = v_device.id;

        insert into public.mavly_security_events (
            device_id, user_id, event_type, severity, risk_score, details
        ) values (
            v_device.id,
            p_user_id,
            'existing_account_over_limit_login',
            'warning',
            v_next_risk,
            jsonb_build_object(
                'account_count', v_active_count,
                'max_accounts', v_effective_limit,
                'auth_provider', coalesce(p_auth_provider, 'unknown'),
                'email_domain', p_email_domain,
                'flags', coalesce(p_risk_flags, '[]'::jsonb)
            )
        );
    end if;

    -- 4. Link account to device
    insert into public.mavly_device_accounts (
        device_id, user_id, auth_provider, email_domain, status
    )
    values (
        v_device.id,
        p_user_id,
        coalesce(nullif(btrim(p_auth_provider), ''), 'unknown'),
        nullif(btrim(p_email_domain), ''),
        'active'
    )
    on conflict (device_id, user_id) do update
    set last_seen_at = now(),
        status = 'active';

    insert into public.mavly_signup_attempts (
        device_id, device_token_hash, fingerprint_hash, ip_hash, user_id,
        email_hash, email_domain, auth_provider, outcome, risk_score, risk_flags
    ) values (
        v_device.id, p_device_token_hash, p_fingerprint_hash, p_ip_hash, p_user_id,
        p_email_hash, p_email_domain, coalesce(p_auth_provider, 'unknown'),
        v_outcome, v_next_risk, coalesce(p_risk_flags, '[]'::jsonb)
    );

    insert into public.mavly_security_events (
        device_id, user_id, event_type, severity, risk_score, details
    ) values (
        v_device.id,
        p_user_id,
        'account_linked',
        'info',
        v_next_risk,
        jsonb_build_object(
            'account_count', v_active_count + 1,
            'max_accounts', v_effective_limit,
            'auth_provider', coalesce(p_auth_provider, 'unknown')
        )
    );

    return jsonb_build_object(
        'allowed', true,
        'reason', 'account_linked',
        'device_id', v_device.id,
        'account_count', v_active_count + 1,
        'max_accounts', v_effective_limit,
        'risk_score', v_next_risk,
        'is_flagged', v_is_flagged
    );
end;
$$;

revoke all on function public.register_or_verify_device_account(
    text, text, text, text, uuid, text, text, text, integer, jsonb
) from public;
grant execute on function public.register_or_verify_device_account(
    text, text, text, text, uuid, text, text, text, integer, jsonb
) to service_role;

/* -------------------------------------------------------------------------- */
/* 8. Admin Shared-Device Exception RPC                                       */
/* -------------------------------------------------------------------------- */

create or replace function public.admin_grant_device_exception(
    p_device_id uuid,
    p_max_accounts integer,
    p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_admin_id uuid := auth.uid();
    v_updated public.mavly_devices%rowtype;
begin
    if not public.is_mavly_admin() then
        raise exception 'Forbidden' using errcode = '42501';
    end if;

    if p_max_accounts is null or p_max_accounts < 2 or p_max_accounts > 50 then
        raise exception 'max_accounts must be between 2 and 50' using errcode = '22023';
    end if;

    if p_reason is null or char_length(btrim(p_reason)) < 3 then
        raise exception 'A reason is required' using errcode = '22023';
    end if;

    update public.mavly_devices
    set max_accounts = p_max_accounts,
        exception_granted = true,
        exception_reason = left(btrim(p_reason), 500),
        exception_granted_by = v_admin_id,
        exception_granted_at = now(),
        is_flagged = false
    where id = p_device_id
    returning * into v_updated;

    if not found then
        raise exception 'Device not found' using errcode = 'P0002';
    end if;

    insert into public.mavly_security_events (
        device_id, user_id, event_type, severity, risk_score, details
    ) values (
        v_updated.id,
        v_admin_id,
        'exception_granted',
        'info',
        v_updated.risk_score,
        jsonb_build_object(
            'max_accounts', p_max_accounts,
            'reason', left(btrim(p_reason), 500)
        )
    );

    return jsonb_build_object(
        'device_id', v_updated.id,
        'max_accounts', v_updated.max_accounts,
        'exception_granted', v_updated.exception_granted
    );
end;
$$;

revoke all on function public.admin_grant_device_exception(uuid, integer, text) from public;
grant execute on function public.admin_grant_device_exception(uuid, integer, text) to authenticated, service_role;

commit;

/* -------------------------------------------------------------------------- */
/* 9. Signup Reservations & Auth-Creation Gate                                */
/* -------------------------------------------------------------------------- */

begin;

alter table public.mavly_devices
    add column if not exists cross_browser_hash text;

create index if not exists idx_mavly_devices_cross_browser_hash
    on public.mavly_devices (cross_browser_hash)
    where cross_browser_hash is not null;

create table if not exists public.mavly_signup_reservations (
    id uuid primary key default gen_random_uuid(),
    device_id uuid not null references public.mavly_devices (id) on delete cascade,
    device_token_hash text not null,
    fingerprint_hash text,
    cross_browser_hash text,
    ip_hash text not null,
    email_hash text,
    email_domain text,
    auth_provider text not null
        check (auth_provider in ('email', 'google', 'github')),
    status text not null default 'reserved'
        check (status in ('reserved', 'claimed', 'completed', 'denied', 'expired')),
    claimed_user_id uuid,
    risk_score integer not null default 0
        check (risk_score between 0 and 100),
    risk_flags jsonb not null default '[]'::jsonb,
    created_at timestamptz not null default now(),
    expires_at timestamptz not null default (now() + interval '10 minutes'),
    claimed_at timestamptz,
    completed_at timestamptz
);

create index if not exists idx_mavly_signup_reservations_device_status
    on public.mavly_signup_reservations (device_id, status, expires_at);

create index if not exists idx_mavly_signup_reservations_ip_provider
    on public.mavly_signup_reservations (ip_hash, auth_provider, created_at desc)
    where status = 'reserved';

create unique index if not exists idx_mavly_signup_reservations_pending_provider
    on public.mavly_signup_reservations (device_id, auth_provider)
    where status = 'reserved';

alter table public.mavly_signup_attempts
    add column if not exists reservation_id uuid
        references public.mavly_signup_reservations (id) on delete set null;

alter table public.mavly_signup_reservations enable row level security;
alter table public.mavly_signup_reservations force row level security;
revoke all on table public.mavly_signup_reservations
    from public, anon, authenticated;
grant all on table public.mavly_signup_reservations to service_role;

/* A reservation is created before leaving Mavly for OAuth. The advisory locks
   are held for the whole RPC transaction, so simultaneous tabs cannot reserve
   the last slot twice. */
create or replace function public.reserve_mavly_device_signup(
    p_device_token_hash text,
    p_fingerprint_hash text,
    p_cross_browser_hash text,
    p_user_agent_family text,
    p_ip_hash text,
    p_email_hash text,
    p_email_domain text,
    p_auth_provider text,
    p_risk_score integer,
    p_risk_flags jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_registration jsonb;
    v_device_id uuid;
    v_device public.mavly_devices%rowtype;
    v_reservation public.mavly_signup_reservations%rowtype;
    v_cross_match uuid;
    v_active_count integer := 0;
    v_pending_count integer := 0;
    v_max_accounts integer := 2;
    v_exception_granted boolean := false;
    v_device_attempts integer := 0;
    v_ip_attempts integer := 0;
    v_expired_count integer := 0;
    v_risk integer := least(100, greatest(0, coalesce(p_risk_score, 0)));
    v_flags jsonb := coalesce(p_risk_flags, '[]'::jsonb);
    v_email_domain text := lower(nullif(btrim(p_email_domain), ''));
begin
    if p_auth_provider is null
       or p_auth_provider not in ('email', 'google', 'github') then
        raise exception 'Unsupported authentication provider' using errcode = '22023';
    end if;
    if p_ip_hash is null or char_length(btrim(p_ip_hash)) < 16 then
        raise exception 'A server-derived IP hash is required' using errcode = '22023';
    end if;

    -- Include higher-entropy fingerprint signals (without browser storage) so
    -- exact matches can correlate private windows and other browsers. A
    -- probabilistic match is still only a best-effort device signal.
    if p_cross_browser_hash is not null then
        perform pg_advisory_xact_lock(hashtext('mavly_cross:' || p_cross_browser_hash));
    end if;

    v_registration := public.register_or_verify_device_account(
        p_device_token_hash => p_device_token_hash,
        p_fingerprint_hash => p_fingerprint_hash,
        p_user_agent_family => p_user_agent_family,
        p_ip_hash => p_ip_hash,
        p_user_id => null,
        p_auth_provider => p_auth_provider,
        p_email_hash => p_email_hash,
        p_email_domain => v_email_domain,
        p_risk_score => v_risk,
        p_risk_flags => v_flags
    );
    v_device_id := nullif(v_registration ->> 'device_id', '')::uuid;
    if v_device_id is null then
        raise exception 'Device registration did not return an ID';
    end if;

    select *
    into v_device
    from public.mavly_devices
    where id = v_device_id
    for update;

    update public.mavly_devices
    set cross_browser_hash = coalesce(
            cross_browser_hash,
            nullif(btrim(p_cross_browser_hash), '')
        ),
        last_ip_hash = null
    where id = v_device_id
    returning * into v_device;

    if p_cross_browser_hash is not null then
        select id
        into v_cross_match
        from public.mavly_devices
        where id <> v_device_id
          and cross_browser_hash = p_cross_browser_hash
        order by first_seen_at asc
        limit 1;
    end if;

    if v_cross_match is not null
       and v_device.first_seen_at > now() - interval '1 minute' then
        v_risk := least(100, greatest(v_device.risk_score, v_risk) + 15);
        v_flags := v_flags || jsonb_build_array('CROSS_BROWSER_DEVICE_CORRELATION');
        update public.mavly_devices
        set risk_score = greatest(risk_score, v_risk),
            is_flagged = is_flagged or v_risk >= 60
        where id = v_device_id
        returning * into v_device;
        insert into public.mavly_security_events (
            device_id, event_type, severity, risk_score, details
        ) values (
            v_device_id, 'cross_browser_device_correlation', 'warning', v_risk,
            jsonb_build_object('matched_device_id', v_cross_match)
        );
    end if;

    update public.mavly_signup_reservations
    set status = 'expired'
    where device_id = v_device_id
      and status in ('reserved', 'claimed')
      and expires_at <= now();

    select count(distinct da.user_id)
    into v_active_count
    from public.mavly_device_accounts da
    join public.mavly_devices d on d.id = da.device_id
    where da.status = 'active'
      and (
          d.id = v_device_id
          or (
              p_fingerprint_hash is not null
              and d.fingerprint_hash = p_fingerprint_hash
          )
          or (
              p_cross_browser_hash is not null
              and d.cross_browser_hash = p_cross_browser_hash
          )
      );

    select coalesce(max(d.max_accounts), v_device.max_accounts),
           coalesce(bool_or(d.exception_granted), v_device.exception_granted)
    into v_max_accounts, v_exception_granted
    from public.mavly_devices d
    where d.id = v_device_id
       or (
           p_fingerprint_hash is not null
           and d.fingerprint_hash = p_fingerprint_hash
       )
       or (
           p_cross_browser_hash is not null
           and d.cross_browser_hash = p_cross_browser_hash
       );

    select count(*)
    into v_pending_count
    from public.mavly_signup_reservations r
    join public.mavly_devices d on d.id = r.device_id
    where r.status in ('reserved', 'claimed')
      and r.expires_at > now()
      and (
          d.id = v_device_id
          or (
              p_fingerprint_hash is not null
              and d.fingerprint_hash = p_fingerprint_hash
          )
          or (
              p_cross_browser_hash is not null
              and d.cross_browser_hash = p_cross_browser_hash
          )
      );

    select count(*)
    into v_device_attempts
    from public.mavly_signup_attempts
    where device_id = v_device_id
      and created_at > now() - interval '10 minutes';

    select count(*)
    into v_ip_attempts
    from public.mavly_signup_attempts
    where ip_hash = p_ip_hash
      and created_at > now() - interval '1 hour';

    if v_device_attempts >= 15 or v_ip_attempts >= 100 then
        v_risk := least(100, v_risk + 30);
        v_flags := v_flags || jsonb_build_array('SIGNUP_RATE_LIMIT');
        insert into public.mavly_signup_attempts (
            device_id, device_token_hash, fingerprint_hash, ip_hash,
            email_hash, email_domain, auth_provider, outcome, risk_score, risk_flags
        ) values (
            v_device_id, p_device_token_hash, p_fingerprint_hash, p_ip_hash,
            p_email_hash, v_email_domain, p_auth_provider,
            'blocked_rate_limit', v_risk, v_flags
        );
        insert into public.mavly_security_events (
            device_id, event_type, severity, risk_score, details
        ) values (
            v_device_id, 'signup_rate_limited', 'high', v_risk,
            jsonb_build_object(
                'device_attempts_10m', v_device_attempts,
                'ip_attempts_1h', v_ip_attempts,
                'auth_provider', p_auth_provider
            )
        );
        return jsonb_build_object(
            'allowed', false,
            'reason', 'RATE_LIMITED',
            'device_id', v_device_id,
            'account_count', v_active_count,
            'max_accounts', v_max_accounts,
            'risk_score', v_risk,
            'risk_flags', v_flags,
            'is_flagged', true
        );
    end if;

    if v_email_domain = any (array[
        '10minutemail.com', '10minutemail.net', 'burnermail.io',
        'dispostable.com', 'emailondeck.com', 'fakeinbox.com',
        'getairmail.com', 'getnada.com', 'guerrillamail.biz',
        'guerrillamail.com', 'guerrillamail.de', 'guerrillamail.info',
        'guerrillamail.net', 'guerrillamail.org', 'harakirimail.com',
        'inboxbear.com', 'mailcatch.com', 'maildrop.cc', 'mailinator.com',
        'mailinator.net', 'mailnesia.com', 'mintemail.com', 'mohmal.com',
        'mytemp.email', 'sharklasers.com', 'spam4.me', 'spamgourmet.com',
        'temp-mail.io', 'temp-mail.org', 'tempmail.com', 'tempmail.net',
        'tempmailo.com', 'throwawaymail.com', 'trashmail.com',
        'trashmail.net', 'yopmail.com', 'yopmail.fr', 'yopmail.net'
    ]) then
        v_risk := least(100, v_risk + 35);
        v_flags := v_flags || jsonb_build_array('DISPOSABLE_EMAIL');
        insert into public.mavly_signup_attempts (
            device_id, device_token_hash, fingerprint_hash, ip_hash,
            email_hash, email_domain, auth_provider, outcome, risk_score, risk_flags
        ) values (
            v_device_id, p_device_token_hash, p_fingerprint_hash, p_ip_hash,
            p_email_hash, v_email_domain, p_auth_provider,
            'blocked_disposable_email', v_risk, v_flags
        );
        insert into public.mavly_security_events (
            device_id, event_type, severity, risk_score, details
        ) values (
            v_device_id, 'disposable_email_blocked', 'warning', v_risk,
            jsonb_build_object(
                'email_domain', v_email_domain,
                'auth_provider', p_auth_provider
            )
        );
        return jsonb_build_object(
            'allowed', false,
            'reason', 'DISPOSABLE_EMAIL_BLOCKED',
            'device_id', v_device_id,
            'account_count', v_active_count,
            'max_accounts', v_max_accounts,
            'risk_score', v_risk,
            'risk_flags', v_flags,
            'is_flagged', true
        );
    end if;

    if v_device_attempts >= 3 then
        v_risk := least(100, v_risk + 15);
        v_flags := v_flags || jsonb_build_array('REPEATED_SIGNUP_ATTEMPTS');
    end if;

    select *
    into v_reservation
    from public.mavly_signup_reservations
    where device_id = v_device_id
      and auth_provider = p_auth_provider
      and status = 'reserved'
      and expires_at > now()
      and ip_hash = p_ip_hash
      and email_hash is not distinct from p_email_hash
    for update;

    if found then
        update public.mavly_signup_reservations
        set risk_score = greatest(risk_score, v_risk),
            risk_flags = risk_flags || v_flags
        where id = v_reservation.id;
        return jsonb_build_object(
            'allowed', true,
            'reason', 'reservation_reused',
            'reservation_id', v_reservation.id,
            'device_id', v_device_id,
            'account_count', v_active_count,
            'max_accounts', v_max_accounts,
            'risk_score', v_risk,
            'risk_flags', v_flags,
            'is_flagged', v_device.is_flagged
        );
    end if;

    update public.mavly_signup_reservations
    set status = 'expired'
    where device_id = v_device_id
      and auth_provider = p_auth_provider
      and status = 'reserved'
      and expires_at > now();
    get diagnostics v_expired_count = row_count;
    v_pending_count := greatest(0, v_pending_count - v_expired_count);

    if v_active_count + v_pending_count >= v_max_accounts
       and not v_exception_granted then
        v_risk := least(100, v_risk + 25);
        v_flags := v_flags || jsonb_build_array('DEVICE_ACCOUNT_LIMIT_REACHED');
        update public.mavly_devices
        set risk_score = greatest(risk_score, v_risk),
            is_flagged = true
        where id = v_device_id;
        insert into public.mavly_signup_attempts (
            device_id, device_token_hash, fingerprint_hash, ip_hash,
            email_hash, email_domain, auth_provider, outcome, risk_score, risk_flags
        ) values (
            v_device_id, p_device_token_hash, p_fingerprint_hash, p_ip_hash,
            p_email_hash, v_email_domain, p_auth_provider,
            'blocked_device_limit', v_risk, v_flags
        );
        insert into public.mavly_security_events (
            device_id, event_type, severity, risk_score, details
        ) values (
            v_device_id, 'device_limit_blocked', 'high', v_risk,
            jsonb_build_object(
                'account_count', v_active_count,
                'pending_signups', v_pending_count,
                'max_accounts', v_max_accounts,
                'auth_provider', p_auth_provider,
                'risk_flags', v_flags
            )
        );
        return jsonb_build_object(
            'allowed', false,
            'reason', 'DEVICE_ACCOUNT_LIMIT_REACHED',
            'device_id', v_device_id,
            'account_count', v_active_count,
            'max_accounts', v_max_accounts,
            'risk_score', v_risk,
            'risk_flags', v_flags,
            'is_flagged', true
        );
    end if;

    insert into public.mavly_signup_reservations (
        device_id, device_token_hash, fingerprint_hash, cross_browser_hash,
        ip_hash, email_hash, email_domain, auth_provider, risk_score, risk_flags
    ) values (
        v_device_id, p_device_token_hash, p_fingerprint_hash,
        nullif(btrim(p_cross_browser_hash), ''), p_ip_hash, p_email_hash,
        v_email_domain, p_auth_provider, v_risk, v_flags
    )
    returning * into v_reservation;

    insert into public.mavly_signup_attempts (
        device_id, device_token_hash, fingerprint_hash, ip_hash,
        email_hash, email_domain, auth_provider, outcome, risk_score, risk_flags,
        reservation_id
    ) values (
        v_device_id, p_device_token_hash, p_fingerprint_hash, p_ip_hash,
        p_email_hash, v_email_domain, p_auth_provider, 'allowed', v_risk, v_flags,
        v_reservation.id
    );

    update public.mavly_devices
    set risk_score = greatest(risk_score, v_risk),
        is_flagged = is_flagged or v_risk >= 60
    where id = v_device_id;

    return jsonb_build_object(
        'allowed', true,
        'reason', 'precheck_ok',
        'reservation_id', v_reservation.id,
        'device_id', v_device_id,
        'account_count', v_active_count,
        'max_accounts', v_max_accounts,
        'risk_score', v_risk,
        'risk_flags', v_flags,
        'is_flagged', v_device.is_flagged or v_risk >= 60
    );
end;
$$;

revoke all on function public.reserve_mavly_device_signup(
    text, text, text, text, text, text, text, text, integer, jsonb
) from public, anon, authenticated;
grant execute on function public.reserve_mavly_device_signup(
    text, text, text, text, text, text, text, text, integer, jsonb
) to service_role;

create or replace function public.record_mavly_device_login(
    p_device_token_hash text,
    p_fingerprint_hash text,
    p_cross_browser_hash text,
    p_user_agent_family text,
    p_ip_hash text,
    p_user_id uuid,
    p_auth_provider text,
    p_email_hash text,
    p_email_domain text,
    p_risk_score integer,
    p_risk_flags jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_registration jsonb;
    v_device_id uuid;
    v_device public.mavly_devices%rowtype;
    v_account_count integer := 0;
    v_max_accounts integer := 2;
    v_exception_granted boolean := false;
begin
    if p_user_id is null or p_device_token_hash is null then
        raise exception 'A verified user and device token are required'
            using errcode = '22023';
    end if;

    if p_cross_browser_hash is not null then
        perform pg_advisory_xact_lock(hashtext('mavly_cross:' || p_cross_browser_hash));
    end if;

    v_registration := public.register_or_verify_device_account(
        p_device_token_hash => p_device_token_hash,
        p_fingerprint_hash => p_fingerprint_hash,
        p_user_agent_family => p_user_agent_family,
        p_ip_hash => p_ip_hash,
        p_user_id => p_user_id,
        p_auth_provider => p_auth_provider,
        p_email_hash => p_email_hash,
        p_email_domain => p_email_domain,
        p_risk_score => p_risk_score,
        p_risk_flags => p_risk_flags
    );
    if coalesce((v_registration ->> 'allowed')::boolean, false) is false then
        raise exception 'Verified account login could not be recorded';
    end if;

    v_device_id := nullif(v_registration ->> 'device_id', '')::uuid;
    if v_device_id is null then
        raise exception 'Device registration did not return an ID';
    end if;

    update public.mavly_devices
    set cross_browser_hash = coalesce(
            cross_browser_hash,
            nullif(btrim(p_cross_browser_hash), '')
        ),
        last_ip_hash = null
    where id = v_device_id
    returning * into v_device;

    select count(distinct da.user_id),
           coalesce(max(d.max_accounts), v_device.max_accounts),
           coalesce(bool_or(d.exception_granted), v_device.exception_granted)
    into v_account_count, v_max_accounts, v_exception_granted
    from public.mavly_device_accounts da
    join public.mavly_devices d on d.id = da.device_id
    where da.status = 'active'
      and (
          d.id = v_device_id
          or (
              p_fingerprint_hash is not null
              and d.fingerprint_hash = p_fingerprint_hash
          )
          or (
              p_cross_browser_hash is not null
              and d.cross_browser_hash = p_cross_browser_hash
          )
      );

    if v_account_count > v_max_accounts and not v_exception_granted then
        update public.mavly_devices
        set is_flagged = true,
            risk_score = greatest(risk_score, least(100, coalesce(p_risk_score, 0) + 25))
        where id = v_device_id;
        insert into public.mavly_security_events (
            device_id, user_id, event_type, severity, risk_score, details
        ) values (
            v_device_id,
            p_user_id,
            'existing_account_over_limit_login',
            'warning',
            least(100, coalesce(p_risk_score, 0) + 25),
            jsonb_build_object(
                'account_count', v_account_count,
                'max_accounts', v_max_accounts,
                'auth_provider', p_auth_provider
            )
        );
    end if;

    return jsonb_build_object(
        'allowed', true,
        'reason', coalesce(v_registration ->> 'reason', 'existing_account'),
        'device_id', v_device_id,
        'account_count', v_account_count,
        'max_accounts', v_max_accounts,
        'is_flagged', v_device.is_flagged or v_account_count > v_max_accounts
    );
end;
$$;

revoke all on function public.record_mavly_device_login(
    text, text, text, text, text, uuid, text, text, text, integer, jsonb
) from public, anon, authenticated;
grant execute on function public.record_mavly_device_login(
    text, text, text, text, text, uuid, text, text, text, integer, jsonb
) to service_role;

/* Called only by the signature-verified Supabase Before User Created HTTP hook.
   The one-time claim plus the auth.users trigger makes direct Auth API signups
   fail closed unless a server-side reservation was first accepted. */
create or replace function public.claim_mavly_device_signup(
    p_ip_hash text,
    p_email_hash text,
    p_email_domain text,
    p_auth_provider text,
    p_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_reservation public.mavly_signup_reservations%rowtype;
    v_device public.mavly_devices%rowtype;
    v_active_count integer := 0;
    v_pending_count integer := 0;
    v_max_accounts integer := 2;
    v_exception_granted boolean := false;
    v_is_disposable boolean := false;
    v_ip_attempts integer := 0;
    v_effective_ip_hash text := p_ip_hash;
    v_risk integer := 0;
    v_flags jsonb := '[]'::jsonb;
begin
    if p_ip_hash is null
       or (p_auth_provider = 'email' and p_email_hash is null)
       or p_user_id is null
       or p_auth_provider is null
       or p_auth_provider not in ('email', 'google', 'github') then
        raise exception 'Invalid signup hook request' using errcode = '22023';
    end if;

    perform pg_advisory_xact_lock(
        hashtext('mavly_hook:' || p_ip_hash || ':' || p_auth_provider)
    );

    select *
    into v_reservation
    from public.mavly_signup_reservations
    where auth_provider = p_auth_provider
      and status in ('reserved', 'claimed')
      and expires_at > now()
      and (
          (
              ip_hash = p_ip_hash
              and (email_hash is null or email_hash = p_email_hash)
          )
          or (
              p_auth_provider = 'email'
              and email_hash = p_email_hash
          )
      )
    order by created_at desc
    limit 1;

    if not found then
        insert into public.mavly_signup_attempts (
            ip_hash, email_hash, email_domain, auth_provider,
            outcome, risk_score, risk_flags
        ) values (
            p_ip_hash, p_email_hash, lower(nullif(btrim(p_email_domain), '')),
            p_auth_provider, 'blocked_high_risk', 60,
            '["UNRESERVED_AUTH_SIGNUP"]'::jsonb
        );
        insert into public.mavly_security_events (
            event_type, severity, risk_score, details
        ) values (
            'unreserved_auth_signup', 'high', 60,
            jsonb_build_object(
                'email_domain', lower(nullif(btrim(p_email_domain), '')),
                'auth_provider', p_auth_provider,
                'attempted_user_id', p_user_id
            )
        );
        return jsonb_build_object(
            'allowed', false,
            'reason', 'UNRESERVED_AUTH_SIGNUP'
        );
    end if;

    select *
    into v_device
    from public.mavly_devices
    where id = v_reservation.device_id
    for update;

    select *
    into v_reservation
    from public.mavly_signup_reservations
    where id = v_reservation.id
      and status in ('reserved', 'claimed')
      and expires_at > now()
    for update;
    if not found then
        return jsonb_build_object(
            'allowed', false,
            'reason', 'UNRESERVED_AUTH_SIGNUP'
        );
    end if;

    if v_reservation.status = 'claimed' then
        if v_reservation.claimed_user_id = p_user_id then
            return jsonb_build_object(
                'allowed', true,
                'reason', 'reservation_claimed',
                'reservation_id', v_reservation.id,
                'device_id', v_reservation.device_id,
                'risk_score', v_reservation.risk_score,
                'risk_flags', v_reservation.risk_flags
            );
        end if;
        return jsonb_build_object(
            'allowed', false,
            'reason', 'UNRESERVED_AUTH_SIGNUP'
        );
    end if;

    v_effective_ip_hash := v_reservation.ip_hash;

    select count(*)
    into v_ip_attempts
    from public.mavly_signup_attempts
    where ip_hash = v_effective_ip_hash
      and created_at > now() - interval '1 hour';

    v_is_disposable := lower(nullif(btrim(p_email_domain), '')) = any (array[
        '10minutemail.com', '10minutemail.net', 'burnermail.io',
        'dispostable.com', 'emailondeck.com', 'fakeinbox.com',
        'getairmail.com', 'getnada.com', 'guerrillamail.biz',
        'guerrillamail.com', 'guerrillamail.de', 'guerrillamail.info',
        'guerrillamail.net', 'guerrillamail.org', 'harakirimail.com',
        'inboxbear.com', 'mailcatch.com', 'maildrop.cc', 'mailinator.com',
        'mailinator.net', 'mailnesia.com', 'mintemail.com', 'mohmal.com',
        'mytemp.email', 'sharklasers.com', 'spam4.me', 'spamgourmet.com',
        'temp-mail.io', 'temp-mail.org', 'tempmail.com', 'tempmail.net',
        'tempmailo.com', 'throwawaymail.com', 'trashmail.com',
        'trashmail.net', 'yopmail.com', 'yopmail.fr', 'yopmail.net'
    ]);

    select count(distinct da.user_id)
    into v_active_count
    from public.mavly_device_accounts da
    join public.mavly_devices d on d.id = da.device_id
    where da.status = 'active'
      and (
          d.id = v_device.id
          or (
              v_reservation.fingerprint_hash is not null
              and d.fingerprint_hash = v_reservation.fingerprint_hash
          )
          or (
              v_reservation.cross_browser_hash is not null
              and d.cross_browser_hash = v_reservation.cross_browser_hash
          )
      );

    select coalesce(max(d.max_accounts), v_device.max_accounts),
           coalesce(bool_or(d.exception_granted), v_device.exception_granted)
    into v_max_accounts, v_exception_granted
    from public.mavly_devices d
    where d.id = v_device.id
       or (
           v_reservation.fingerprint_hash is not null
           and d.fingerprint_hash = v_reservation.fingerprint_hash
       )
       or (
           v_reservation.cross_browser_hash is not null
           and d.cross_browser_hash = v_reservation.cross_browser_hash
       );

    select count(*)
    into v_pending_count
    from public.mavly_signup_reservations r
    join public.mavly_devices d on d.id = r.device_id
    where r.status in ('reserved', 'claimed')
      and r.expires_at > now()
      and r.id <> v_reservation.id
      and (
          d.id = v_device.id
          or (
              v_reservation.fingerprint_hash is not null
              and d.fingerprint_hash = v_reservation.fingerprint_hash
          )
          or (
              v_reservation.cross_browser_hash is not null
              and d.cross_browser_hash = v_reservation.cross_browser_hash
          )
      );
    v_risk := greatest(v_reservation.risk_score, least(100, v_ip_attempts));
    v_flags := v_reservation.risk_flags;
    if v_ip_attempts >= 5 then
        v_risk := least(100, v_risk + 20);
        v_flags := v_flags || jsonb_build_array('HIGH_SIGNUP_VELOCITY');
    end if;

    if v_is_disposable then
        v_risk := least(100, v_risk + 35);
        v_flags := v_flags || jsonb_build_array('DISPOSABLE_EMAIL');
        update public.mavly_signup_reservations
        set status = 'denied',
            claimed_user_id = p_user_id,
            risk_score = v_risk,
            risk_flags = v_flags
        where id = v_reservation.id;
        insert into public.mavly_signup_attempts (
            device_id, device_token_hash, fingerprint_hash, ip_hash,
            email_hash, email_domain, auth_provider, outcome, risk_score, risk_flags,
            reservation_id
        ) values (
            v_device.id, v_reservation.device_token_hash,
            v_reservation.fingerprint_hash, v_effective_ip_hash, p_email_hash,
            lower(nullif(btrim(p_email_domain), '')), p_auth_provider,
            'blocked_disposable_email', v_risk, v_flags, v_reservation.id
        );
        insert into public.mavly_security_events (
            device_id, event_type, severity, risk_score, details
        ) values (
            v_device.id, 'disposable_email_blocked', 'warning', v_risk,
            jsonb_build_object(
                'email_domain', lower(nullif(btrim(p_email_domain), '')),
                'auth_provider', p_auth_provider
            )
        );
        return jsonb_build_object(
            'allowed', false,
            'reason', 'DISPOSABLE_EMAIL_BLOCKED'
        );
    end if;

    if v_ip_attempts >= 100
       or (v_active_count + v_pending_count >= v_max_accounts
           and not v_exception_granted) then
        v_risk := least(100, v_risk + 25);
        v_flags := v_flags || jsonb_build_array(
            case when v_ip_attempts >= 100
                then 'SIGNUP_RATE_LIMIT'
                else 'DEVICE_ACCOUNT_LIMIT_REACHED'
            end
        );
        update public.mavly_signup_reservations
        set status = 'denied',
            claimed_user_id = p_user_id,
            risk_score = v_risk,
            risk_flags = v_flags
        where id = v_reservation.id;
        insert into public.mavly_signup_attempts (
            device_id, device_token_hash, fingerprint_hash, ip_hash,
            email_hash, email_domain, auth_provider, outcome, risk_score, risk_flags,
            reservation_id
        ) values (
            v_device.id, v_reservation.device_token_hash,
            v_reservation.fingerprint_hash, v_effective_ip_hash, p_email_hash,
            lower(nullif(btrim(p_email_domain), '')), p_auth_provider,
            case when v_ip_attempts >= 100
                then 'blocked_rate_limit'
                else 'blocked_device_limit'
            end,
            v_risk, v_flags, v_reservation.id
        );
        insert into public.mavly_security_events (
            device_id, event_type, severity, risk_score, details
        ) values (
            v_device.id,
            case when v_ip_attempts >= 100
                then 'signup_rate_limited'
                else 'device_limit_blocked'
            end,
            'high',
            v_risk,
            jsonb_build_object(
                'account_count', v_active_count,
                'pending_signups', v_pending_count,
                'max_accounts', v_max_accounts,
                'auth_provider', p_auth_provider,
                'email_domain', lower(nullif(btrim(p_email_domain), ''))
            )
        );
        return jsonb_build_object(
            'allowed', false,
            'reason', case when v_ip_attempts >= 100
                then 'RATE_LIMITED'
                else 'DEVICE_ACCOUNT_LIMIT_REACHED'
            end
        );
    end if;

    update public.mavly_signup_reservations
    set status = 'claimed',
        claimed_user_id = p_user_id,
        email_hash = p_email_hash,
        email_domain = lower(nullif(btrim(p_email_domain), '')),
        claimed_at = now(),
        risk_score = v_risk,
        risk_flags = v_flags
    where id = v_reservation.id;

    insert into public.mavly_signup_attempts (
        device_id, device_token_hash, fingerprint_hash, ip_hash,
        user_id, email_hash, email_domain, auth_provider, outcome, risk_score, risk_flags,
        reservation_id
    ) values (
        v_device.id, v_reservation.device_token_hash,
        v_reservation.fingerprint_hash, v_effective_ip_hash, null,
        p_email_hash, lower(nullif(btrim(p_email_domain), '')),
        p_auth_provider, 'allowed', v_risk, v_flags, v_reservation.id
    );

    insert into public.mavly_security_events (
        device_id, event_type, severity, risk_score, details
    ) values (
        v_device.id, 'signup_reservation_claimed',
        case when v_risk >= 60 then 'high' else 'info' end,
        v_risk,
        jsonb_build_object(
            'auth_provider', p_auth_provider,
            'email_domain', lower(nullif(btrim(p_email_domain), '')),
            'risk_flags', v_flags
        )
    );

    return jsonb_build_object(
        'allowed', true,
        'reason', 'reservation_claimed',
        'reservation_id', v_reservation.id,
        'device_id', v_device.id,
        'risk_score', v_risk,
        'risk_flags', v_flags
    );
end;
$$;

revoke all on function public.claim_mavly_device_signup(text, text, text, text, uuid)
    from public, anon, authenticated;
grant execute on function public.claim_mavly_device_signup(text, text, text, text, uuid)
    to service_role;

create or replace function public.release_mavly_device_signup(
    p_reservation_id uuid,
    p_device_token_hash text,
    p_ip_hash text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_released integer := 0;
begin
    update public.mavly_signup_reservations
    set status = 'expired'
    where id = p_reservation_id
      and device_token_hash = p_device_token_hash
      and ip_hash = p_ip_hash
      and status = 'reserved';
    get diagnostics v_released = row_count;
    return v_released = 1;
end;
$$;

revoke all on function public.release_mavly_device_signup(uuid, text, text)
    from public, anon, authenticated;
grant execute on function public.release_mavly_device_signup(uuid, text, text)
    to service_role;

create or replace function public.require_mavly_signup_reservation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    if not exists (
        select 1
        from public.mavly_signup_reservations r
        where r.claimed_user_id = new.id
          and r.status = 'claimed'
          and r.claimed_at > now() - interval '10 minutes'
          and r.auth_provider = coalesce(new.raw_app_meta_data ->> 'provider', 'email')
    ) then
        raise exception 'Mavly signup requires a valid device reservation'
            using errcode = 'P0001';
    end if;
    return new;
end;
$$;

drop trigger if exists trg_mavly_require_signup_reservation on auth.users;
create trigger trg_mavly_require_signup_reservation
    before insert on auth.users
    for each row
    execute function public.require_mavly_signup_reservation();

create or replace function public.link_mavly_reserved_signup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_reservation public.mavly_signup_reservations%rowtype;
begin
    select *
    into v_reservation
    from public.mavly_signup_reservations
    where claimed_user_id = new.id
      and status = 'claimed'
    for update;

    if not found then
        raise exception 'Mavly signup reservation disappeared during account creation'
            using errcode = 'P0001';
    end if;

    insert into public.mavly_device_accounts (
        device_id, user_id, auth_provider, email_domain, status
    ) values (
        v_reservation.device_id,
        new.id,
        v_reservation.auth_provider,
        v_reservation.email_domain,
        'active'
    )
    on conflict (device_id, user_id) do update
    set last_seen_at = now(),
        status = 'active';

    update public.mavly_signup_reservations
    set status = 'completed',
        completed_at = now()
    where id = v_reservation.id;

    insert into public.mavly_security_events (
        device_id, user_id, event_type, severity, risk_score, details
    ) values (
        v_reservation.device_id,
        new.id,
        'account_linked',
        case when v_reservation.risk_score >= 60 then 'high' else 'info' end,
        v_reservation.risk_score,
        jsonb_build_object(
            'auth_provider', v_reservation.auth_provider,
            'risk_flags', v_reservation.risk_flags
        )
    );

    return new;
end;
$$;

drop trigger if exists trg_mavly_link_reserved_signup on auth.users;
create trigger trg_mavly_link_reserved_signup
    after insert on auth.users
    for each row
    execute function public.link_mavly_reserved_signup();

alter table public.mavly_signup_reservations
    alter column ip_hash drop not null;

create or replace function public.prune_mavly_device_security_data()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_attempt_hashes_scrubbed integer := 0;
    v_reservation_hashes_scrubbed integer := 0;
    v_device_hashes_scrubbed integer := 0;
    v_old_reservations_deleted integer := 0;
begin
    update public.mavly_signup_attempts
    set ip_hash = null
    where ip_hash is not null
      and created_at < now() - interval '24 hours';
    get diagnostics v_attempt_hashes_scrubbed = row_count;

    update public.mavly_signup_reservations
    set status = 'expired'
    where status in ('reserved', 'claimed')
      and expires_at <= now();

    update public.mavly_signup_reservations
    set ip_hash = null
    where ip_hash is not null
      and expires_at < now() - interval '24 hours';
    get diagnostics v_reservation_hashes_scrubbed = row_count;

    update public.mavly_devices
    set last_ip_hash = null
    where last_ip_hash is not null;
    get diagnostics v_device_hashes_scrubbed = row_count;

    delete from public.mavly_signup_reservations
    where status in ('completed', 'denied', 'expired')
      and created_at < now() - interval '30 days';
    get diagnostics v_old_reservations_deleted = row_count;

    delete from public.mavly_signup_attempts
    where created_at < now() - interval '365 days';

    return jsonb_build_object(
        'attempt_ip_hashes_scrubbed', v_attempt_hashes_scrubbed,
        'reservation_ip_hashes_scrubbed', v_reservation_hashes_scrubbed,
        'device_ip_hashes_scrubbed', v_device_hashes_scrubbed,
        'old_reservations_deleted', v_old_reservations_deleted
    );
end;
$$;

revoke all on function public.prune_mavly_device_security_data()
    from public, anon, authenticated;
grant execute on function public.prune_mavly_device_security_data()
    to service_role;

commit;
