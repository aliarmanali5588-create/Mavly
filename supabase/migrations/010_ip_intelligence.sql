-- VPN/proxy/Tor/datacenter intelligence and short-lived signup challenges.
-- Apply after 009_device_security.sql.

begin;

do $$
begin
    if to_regclass('public.mavly_signup_reservations') is null
       or to_regclass('public.mavly_devices') is null
       or to_regclass('public.mavly_signup_attempts') is null then
        raise exception
            'Migration prerequisite missing: apply supabase/migrations/009_device_security.sql before 010_ip_intelligence.sql';
    end if;
end;
$$;

alter table public.mavly_signup_reservations
    add column if not exists ip_intel_provider text,
    add column if not exists ip_intel_status text not null default 'unverified'
        check (ip_intel_status in ('unverified', 'available', 'unavailable')),
    add column if not exists ip_intel_categories text[] not null default '{}',
    add column if not exists ip_intel_checked_at timestamptz,
    add column if not exists ip_intel_risk_score integer not null default 0
        check (ip_intel_risk_score between 0 and 100),
    add column if not exists security_challenge_hash text,
    add column if not exists security_challenge_expires_at timestamptz,
    add column if not exists security_challenge_passed_at timestamptz,
    add column if not exists security_challenge_required boolean not null default false,
    add column if not exists security_challenge_risk_score integer,
    add column if not exists security_challenge_attempts integer not null default 0
        check (security_challenge_attempts >= 0);

create table if not exists public.mavly_device_ip_observations (
    device_id uuid not null references public.mavly_devices (id) on delete cascade,
    ip_hash text not null,
    provider text not null,
    categories text[] not null default '{}',
    first_seen_at timestamptz not null default now(),
    last_seen_at timestamptz not null default now(),
    primary key (device_id, ip_hash)
);

create index if not exists idx_mavly_device_ip_observations_last_seen
    on public.mavly_device_ip_observations (last_seen_at);

alter table public.mavly_device_ip_observations enable row level security;
alter table public.mavly_device_ip_observations force row level security;
revoke all on table public.mavly_device_ip_observations
    from public, anon, authenticated;
grant all on table public.mavly_device_ip_observations to service_role;

create or replace function public.record_mavly_device_ip_intelligence(
    p_device_id uuid,
    p_reservation_id uuid,
    p_device_token_hash text,
    p_ip_hash text,
    p_status text,
    p_provider text,
    p_categories text[],
    p_challenge_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_reservation public.mavly_signup_reservations%rowtype;
    v_device public.mavly_devices%rowtype;
    v_category text;
    v_flags jsonb := '[]'::jsonb;
    v_categories text[] := coalesce(p_categories, '{}'::text[]);
    v_risk integer := 0;
    v_ip_risk integer := 0;
    v_challenge_required boolean := false;
    v_challenge_passed boolean := false;
    v_ip_changed boolean := false;
begin
    if p_status not in ('available', 'unavailable')
       or p_provider <> 'ipinfo'
       or p_device_id is null
       or p_reservation_id is null
       or p_device_token_hash is null
       or p_ip_hash is null then
        raise exception 'Invalid IP intelligence assessment'
            using errcode = '22023';
    end if;

    perform pg_advisory_xact_lock(
        hashtext('mavly_dev:' || p_device_token_hash)
    );
    select *
    into v_reservation
    from public.mavly_signup_reservations
    where id = p_reservation_id
      and device_id = p_device_id
      and device_token_hash = p_device_token_hash
      and ip_hash = p_ip_hash
      and status = 'reserved'
      and expires_at > now()
    for update;
    if not found then
        raise exception 'Signup reservation could not be verified'
            using errcode = '42501';
    end if;

    select *
    into v_device
    from public.mavly_devices
    where id = p_device_id
    for update;
    if not found then
        raise exception 'Device registration could not be verified'
            using errcode = 'P0002';
    end if;

    if p_status = 'unavailable' then
        update public.mavly_signup_reservations
        set ip_intel_provider = p_provider,
            ip_intel_status = 'unavailable',
            ip_intel_categories = '{}',
            ip_intel_checked_at = now(),
            security_challenge_required = false,
            security_challenge_hash = null,
            security_challenge_expires_at = null,
            security_challenge_passed_at = null
        where id = p_reservation_id;

        insert into public.mavly_security_events (
            device_id, event_type, severity, risk_score, details
        ) values (
            p_device_id, 'ip_intelligence_unavailable', 'warning',
            v_reservation.risk_score,
            jsonb_build_object('provider', p_provider)
        );

        return jsonb_build_object(
            'challenge_required', false,
            'risk_score', v_reservation.risk_score,
            'ip_changed', false
        );
    end if;

    foreach v_category in array v_categories loop
        if v_category not in ('vpn', 'proxy', 'tor', 'datacenter') then
            raise exception 'Invalid IP intelligence category'
                using errcode = '22023';
        end if;
        if v_category = 'vpn' then
            v_ip_risk := v_ip_risk + 10;
            v_flags := v_flags || '["IP_VPN"]'::jsonb;
        elsif v_category = 'proxy' then
            v_ip_risk := v_ip_risk + 25;
            v_flags := v_flags || '["IP_PROXY"]'::jsonb;
        elsif v_category = 'tor' then
            v_ip_risk := v_ip_risk + 35;
            v_flags := v_flags || '["IP_TOR"]'::jsonb;
        elsif v_category = 'datacenter' then
            v_ip_risk := v_ip_risk + 20;
            v_flags := v_flags || '["IP_DATACENTER"]'::jsonb;
        end if;
    end loop;
    select exists (
        select 1
        from public.mavly_device_ip_observations o
        join public.mavly_devices observed_device
          on observed_device.id = o.device_id
        where (
            o.device_id = p_device_id
            or (
                v_device.fingerprint_hash is not null
                and observed_device.fingerprint_hash = v_device.fingerprint_hash
            )
            or (
                v_device.cross_browser_hash is not null
                and observed_device.cross_browser_hash = v_device.cross_browser_hash
            )
        )
          and o.ip_hash <> p_ip_hash
          and o.last_seen_at > now() - interval '30 days'
    ) into v_ip_changed;

    v_risk := least(
        100,
        greatest(0, v_reservation.risk_score - v_reservation.ip_intel_risk_score)
            + v_ip_risk
            + case when v_ip_changed then 10 else 0 end
    );
    if v_ip_changed then
        v_flags := v_flags || '["IP_ADDRESS_CHANGED"]'::jsonb;
        v_ip_risk := v_ip_risk + 10;
    end if;
    v_challenge_required := v_risk >= 35;
    v_challenge_passed :=
        v_reservation.security_challenge_required
        and v_reservation.security_challenge_passed_at is not null
        and v_reservation.security_challenge_expires_at > now()
        and v_reservation.ip_intel_categories = v_categories
        and v_reservation.risk_score <=
            coalesce(v_reservation.security_challenge_risk_score, -1);
    if v_challenge_required and
       (p_challenge_hash is null or p_challenge_hash !~ '^[a-f0-9]{64}$') then
        raise exception 'A valid temporary challenge is required'
            using errcode = '22023';
    end if;

    insert into public.mavly_device_ip_observations (
        device_id, ip_hash, provider, categories, first_seen_at, last_seen_at
    ) values (
        p_device_id, p_ip_hash, p_provider, v_categories, now(), now()
    )
    on conflict (device_id, ip_hash) do update
    set provider = excluded.provider,
        categories = excluded.categories,
        last_seen_at = now();

    update public.mavly_signup_reservations
    set ip_intel_provider = p_provider,
        ip_intel_status = 'available',
        ip_intel_categories = v_categories,
        ip_intel_checked_at = now(),
        ip_intel_risk_score = least(100, v_ip_risk),
        risk_score = v_risk,
        risk_flags = risk_flags || v_flags ||
            '[]'::jsonb,
        security_challenge_required = v_challenge_required,
        security_challenge_hash = case
            when v_challenge_required and not v_challenge_passed
                then p_challenge_hash
            else null
        end,
        security_challenge_risk_score = case
            when v_challenge_required and not v_challenge_passed then v_risk
            when v_challenge_passed then security_challenge_risk_score
            else null
        end,
        security_challenge_expires_at = case
            when v_challenge_required and not v_challenge_passed
                then now() + interval '5 minutes'
            when v_challenge_passed
                then security_challenge_expires_at
            else null
        end,
        security_challenge_passed_at = case
            when v_challenge_passed then security_challenge_passed_at
            else null
        end
    where id = p_reservation_id;

    update public.mavly_signup_attempts
    set risk_score = v_risk,
        risk_flags = risk_flags || v_flags
    where reservation_id = p_reservation_id
      and outcome = 'allowed';

    if cardinality(v_categories) > 0 then
        insert into public.mavly_security_events (
            device_id, event_type, severity, risk_score, details
        ) values (
            p_device_id, 'ip_intelligence_detected',
            case when v_challenge_required then 'high' else 'warning' end,
            v_risk,
            jsonb_build_object(
                'provider', p_provider,
                'categories', to_jsonb(v_categories),
                'challenge_required', v_challenge_required
            )
        );
    end if;

    if v_ip_changed then
        insert into public.mavly_security_events (
            device_id, event_type, severity, risk_score, details
        ) values (
            p_device_id, 'ip_address_changed', 'info', v_risk,
            jsonb_build_object(
                'provider', p_provider,
                'categories', to_jsonb(v_categories)
            )
        );
    end if;

    return jsonb_build_object(
        'challenge_required', v_challenge_required,
        'challenge_passed', v_challenge_passed,
        'risk_score', v_risk,
        'ip_changed', v_ip_changed
    );
end;
$$;

revoke all on function public.record_mavly_device_ip_intelligence(
    uuid, uuid, text, text, text, text, text[], text
) from public, anon, authenticated;
grant execute on function public.record_mavly_device_ip_intelligence(
    uuid, uuid, text, text, text, text, text[], text
) to service_role;

create or replace function public.record_mavly_user_ip_intelligence(
    p_user_id uuid,
    p_device_token_hash text,
    p_ip_hash text,
    p_status text,
    p_provider text,
    p_categories text[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_device public.mavly_devices%rowtype;
    v_category text;
    v_categories text[] := coalesce(p_categories, '{}'::text[]);
    v_risk integer := 0;
    v_ip_changed boolean := false;
begin
    if p_user_id is null
       or p_device_token_hash is null
       or p_ip_hash is null
       or p_status not in ('available', 'unavailable')
       or p_provider <> 'ipinfo' then
        raise exception 'Invalid user IP intelligence assessment'
            using errcode = '22023';
    end if;

    perform pg_advisory_xact_lock(
        hashtext('mavly_dev:' || p_device_token_hash)
    );
    select d.*
    into v_device
    from public.mavly_devices d
    join public.mavly_device_accounts da on da.device_id = d.id
    where d.device_token_hash = p_device_token_hash
      and da.user_id = p_user_id
      and da.status = 'active'
    for update of d;
    if not found then
        raise exception 'Existing device-account association is required'
            using errcode = '42501';
    end if;

    if p_status = 'unavailable' then
        insert into public.mavly_security_events (
            device_id, user_id, event_type, severity, risk_score, details
        ) values (
            v_device.id, p_user_id, 'ip_intelligence_unavailable', 'warning',
            v_device.risk_score, jsonb_build_object('provider', p_provider)
        );
        return jsonb_build_object('ip_changed', false);
    end if;

    foreach v_category in array v_categories loop
        if v_category not in ('vpn', 'proxy', 'tor', 'datacenter') then
            raise exception 'Invalid IP intelligence category'
                using errcode = '22023';
        end if;
        if v_category = 'vpn' then
            v_risk := v_risk + 10;
        elsif v_category = 'proxy' then
            v_risk := v_risk + 25;
        elsif v_category = 'tor' then
            v_risk := v_risk + 35;
        elsif v_category = 'datacenter' then
            v_risk := v_risk + 20;
        end if;
    end loop;

    select exists (
        select 1
        from public.mavly_device_ip_observations o
        join public.mavly_devices observed_device
          on observed_device.id = o.device_id
        where (
            o.device_id = v_device.id
            or (
                v_device.fingerprint_hash is not null
                and observed_device.fingerprint_hash = v_device.fingerprint_hash
            )
            or (
                v_device.cross_browser_hash is not null
                and observed_device.cross_browser_hash = v_device.cross_browser_hash
            )
        )
          and o.ip_hash <> p_ip_hash
          and o.last_seen_at > now() - interval '30 days'
    ) into v_ip_changed;

    if v_ip_changed then
        v_risk := v_risk + 10;
    end if;
    v_risk := least(100, v_risk);

    insert into public.mavly_device_ip_observations (
        device_id, ip_hash, provider, categories, first_seen_at, last_seen_at
    ) values (
        v_device.id, p_ip_hash, p_provider, v_categories, now(), now()
    )
    on conflict (device_id, ip_hash) do update
    set provider = excluded.provider,
        categories = excluded.categories,
        last_seen_at = now();

    update public.mavly_devices
    set risk_score = greatest(risk_score, v_risk),
        is_flagged = is_flagged or v_risk >= 60
    where id = v_device.id;

    if cardinality(v_categories) > 0 then
        insert into public.mavly_security_events (
            device_id, user_id, event_type, severity, risk_score, details
        ) values (
            v_device.id, p_user_id, 'ip_intelligence_detected',
            case when v_risk >= 35 then 'high' else 'warning' end,
            v_risk,
            jsonb_build_object(
                'provider', p_provider,
                'categories', to_jsonb(v_categories)
            )
        );
    end if;

    if v_ip_changed then
        insert into public.mavly_security_events (
            device_id, user_id, event_type, severity, risk_score, details
        ) values (
            v_device.id, p_user_id, 'ip_address_changed', 'info', v_risk,
            jsonb_build_object(
                'provider', p_provider,
                'categories', to_jsonb(v_categories)
            )
        );
    end if;

    return jsonb_build_object('ip_changed', v_ip_changed, 'risk_score', v_risk);
end;
$$;

revoke all on function public.record_mavly_user_ip_intelligence(
    uuid, text, text, text, text, text[]
) from public, anon, authenticated;
grant execute on function public.record_mavly_user_ip_intelligence(
    uuid, text, text, text, text, text[]
) to service_role;

create or replace function public.record_mavly_failed_signup_challenge(
    p_reservation_id uuid,
    p_device_token_hash text,
    p_ip_hash text
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_device_id uuid;
    v_attempts integer;
    v_risk integer;
    v_flags jsonb;
begin
    update public.mavly_signup_reservations
    set security_challenge_attempts = security_challenge_attempts + 1,
        status = case
            when security_challenge_attempts + 1 >= 5 then 'expired'
            else status
        end
    where id = p_reservation_id
      and device_token_hash = p_device_token_hash
      and ip_hash = p_ip_hash
      and ip_intel_status = 'available'
      and security_challenge_required
      and security_challenge_expires_at > now()
      and status = 'reserved'
      and expires_at > now()
    returning device_id, security_challenge_attempts, risk_score, risk_flags
    into v_device_id, v_attempts, v_risk, v_flags;

    if not found then
        return 0;
    end if;

    insert into public.mavly_security_events (
        device_id, event_type, severity, risk_score, details
    ) values (
        v_device_id,
        'signup_security_challenge_failed',
        case when v_attempts >= 5 then 'high' else 'warning' end,
        v_risk,
        jsonb_build_object('attempts', v_attempts)
    );

    if v_attempts >= 5 then
        insert into public.mavly_signup_attempts (
            device_id, device_token_hash, risk_score, risk_flags, outcome,
            auth_provider
        )
        select
            r.device_id, r.device_token_hash, v_risk,
            v_flags || '["SECURITY_CHALLENGE_FAILED"]'::jsonb,
            'blocked_high_risk', r.auth_provider
        from public.mavly_signup_reservations r
        where r.id = p_reservation_id;
    end if;
    return v_attempts;
end;
$$;

revoke all on function public.record_mavly_failed_signup_challenge(
    uuid, text, text
) from public, anon, authenticated;
grant execute on function public.record_mavly_failed_signup_challenge(
    uuid, text, text
) to service_role;

create or replace function public.complete_mavly_device_signup_challenge(
    p_reservation_id uuid,
    p_device_token_hash text,
    p_ip_hash text,
    p_challenge_hash text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_device_id uuid;
begin
    update public.mavly_signup_reservations
    set security_challenge_passed_at = now()
    where id = p_reservation_id
      and device_token_hash = p_device_token_hash
      and ip_hash = p_ip_hash
      and ip_intel_status = 'available'
      and security_challenge_required
      and security_challenge_hash = p_challenge_hash
      and security_challenge_expires_at > now()
      and status = 'reserved'
      and expires_at > now()
    returning device_id into v_device_id;

    if not found then
        return false;
    end if;

    insert into public.mavly_security_events (
        device_id, event_type, severity, risk_score, details
    )
    select
        v_device_id, 'signup_security_challenge_passed', 'info',
        r.risk_score, jsonb_build_object('provider', r.ip_intel_provider)
    from public.mavly_signup_reservations r
    where r.id = p_reservation_id;
    return true;
end;
$$;

revoke all on function public.complete_mavly_device_signup_challenge(
    uuid, text, text, text
) from public, anon, authenticated;
grant execute on function public.complete_mavly_device_signup_challenge(
    uuid, text, text, text
) to service_role;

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
          and r.ip_intel_status = 'available'
          and (
              not r.security_challenge_required
              or (
                  r.security_challenge_passed_at is not null
                  and r.security_challenge_expires_at > now()
              )
          )
    ) then
        raise exception 'Mavly signup requires verified IP intelligence and any required security challenge'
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
    v_old_ip_observations_deleted integer := 0;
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

    delete from public.mavly_device_ip_observations
    where last_seen_at < now() - interval '30 days';
    get diagnostics v_old_ip_observations_deleted = row_count;

    delete from public.mavly_signup_attempts
    where created_at < now() - interval '365 days';

    return jsonb_build_object(
        'attempt_ip_hashes_scrubbed', v_attempt_hashes_scrubbed,
        'reservation_ip_hashes_scrubbed', v_reservation_hashes_scrubbed,
        'device_ip_hashes_scrubbed', v_device_hashes_scrubbed,
        'old_reservations_deleted', v_old_reservations_deleted,
        'old_ip_observations_deleted', v_old_ip_observations_deleted
    );
end;
$$;

commit;
