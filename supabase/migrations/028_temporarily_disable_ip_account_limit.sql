-- ============================================================================
-- Migration: 028_temporarily_disable_ip_account_limit.sql
-- Description: Temporarily deactivate IP-based and device-based account
--              registration restrictions (one-account / two-account limit per
--              IP/device).
-- Marker: IP_ACCOUNT_LIMIT_TEMPORARILY_DISABLED
-- Preserves: All rate limiting (v_ip_attempts >= 100), disposable email
--            blocking, proof-of-work challenges, and session security.
-- ============================================================================

begin;

/* -------------------------------------------------------------------------- */
/* 1. Temporarily deactivate device precheck account limit                    */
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
        /* IP_ACCOUNT_LIMIT_TEMPORARILY_DISABLED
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
        */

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
/* 2. Temporarily deactivate device signup reservation limit                  */
/* -------------------------------------------------------------------------- */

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

    -- Rate limiting protection remains fully active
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

    -- Disposable email protection remains fully active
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

    /* IP_ACCOUNT_LIMIT_TEMPORARILY_DISABLED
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
    */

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

/* -------------------------------------------------------------------------- */
/* 3. Temporarily deactivate device signup claim limit                        */
/* -------------------------------------------------------------------------- */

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

    -- Disposable email protection remains fully active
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

    /* IP_ACCOUNT_LIMIT_TEMPORARILY_DISABLED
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
    */

    -- Rate limiting protection remains fully active while device account limit is deactivated
    if v_ip_attempts >= 100 then
        v_risk := least(100, v_risk + 25);
        v_flags := v_flags || jsonb_build_array('SIGNUP_RATE_LIMIT');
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
            'blocked_rate_limit',
            v_risk, v_flags, v_reservation.id
        );
        insert into public.mavly_security_events (
            device_id, event_type, severity, risk_score, details
        ) values (
            v_device.id,
            'signup_rate_limited',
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
            'reason', 'RATE_LIMITED'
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

commit;
