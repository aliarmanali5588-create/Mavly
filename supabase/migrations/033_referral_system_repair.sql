-- Mavly: complete referral attribution, slug availability, permanent reward
-- fulfillment repair, and historical pending-referral reconciliation.
--
-- Apply after 032_plan_change_previews.sql (or 024_referral_permanent_bucket.sql).
-- Idempotent and safe to re-run.

begin;

do $$
begin
    if to_regclass('public.referral_profiles') is null
       or to_regclass('public.referral_attributions') is null
       or to_regclass('public.referral_rewards') is null then
        raise exception 'referral tables are missing. Apply 016_referrals.sql and 024_referral_permanent_bucket.sql first.';
    end if;
    if to_regclass('public.user_credit_accounts') is null
       or to_regclass('public.credit_transactions') is null then
        raise exception 'credit engine tables are missing. Apply 013_credit_engine.sql first.';
    end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Schema hardening: case-insensitive slugs, click region, qualifying fields
-- ---------------------------------------------------------------------------

-- Normalize any legacy mixed-case slugs to lowercase before adding unique index.
update public.referral_links
   set slug = lower(btrim(slug))
 where slug <> lower(btrim(slug));

create unique index if not exists uidx_referral_links_slug_lower
    on public.referral_links (lower(slug));

alter table public.referral_clicks
    add column if not exists country_code text;

alter table public.referral_attributions
    drop constraint if exists referral_attributions_status_check;

alter table public.referral_attributions
    add constraint referral_attributions_status_check
    check (status in ('pending', 'qualified', 'reversed', 'blocked', 'ineligible'));

alter table public.referral_attributions
    add column if not exists qualifying_plan text,
    add column if not exists qualifying_payment_id text,
    add column if not exists qualifying_subscription_id text,
    add column if not exists qualifying_paid_at timestamptz,
    add column if not exists ineligible_reason text;

-- Backfill qualifying details on already-qualified rows from rewards + payments.
update public.referral_attributions a
   set qualifying_payment_id = coalesce(a.qualifying_payment_id, r.provider_payment_id),
       qualifying_subscription_id = coalesce(a.qualifying_subscription_id, r.provider_subscription_id),
       qualifying_plan = coalesce(
           a.qualifying_plan,
           (
               select p.plan
                 from public.mavly_payments p
                where p.provider_payment_id = r.provider_payment_id
                limit 1
           )
       ),
       qualifying_paid_at = coalesce(
           a.qualifying_paid_at,
           (
               select coalesce(p.paid_at, p.created_at)
                 from public.mavly_payments p
                where p.provider_payment_id = r.provider_payment_id
                limit 1
           ),
           r.granted_at
       )
  from public.referral_rewards r
 where r.referred_user_id = a.referred_user_id
   and a.status in ('qualified', 'reversed')
   and (
       a.qualifying_payment_id is null
       or a.qualifying_plan is null
       or a.qualifying_paid_at is null
   );

-- ---------------------------------------------------------------------------
-- 2. Slug availability check and synced slug management
-- ---------------------------------------------------------------------------

create or replace function public.referral_check_slug(
    p_user_id uuid,
    p_slug text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_caller uuid := auth.uid();
    v_slug text;
    v_existing public.referral_links;
    v_reserved text[] := array[
        'api','admin','adminsh','auth','callback','login','logout','signup',
        'register','onboarding','dashboard','settings','billing','credits',
        'credit','pricing','plans','invite','invites','referral','referrals',
        'ref','r','me','help','support','docs','community','templates',
        'template','workspace','workspaces','projects','project','account',
        'accounts','profile','terms','privacy','cookies','cookie-policy',
        'refund-policy','acceptable-use','legal','status','health','checkout',
        'webhook','webhooks','new','user','users','undefined','null','demo',
        'sample','mavly','www','app','static','assets','images','public'
    ];
begin
    if p_user_id is null then
        raise exception 'a Mavly user id is required' using errcode = '22004';
    end if;
    if v_caller is not null and v_caller <> p_user_id then
        raise exception 'a caller may only check referral availability for themselves'
            using errcode = '42501';
    end if;

    v_slug := lower(btrim(coalesce(p_slug, '')));
    if v_slug = '' or length(v_slug) < 3 or length(v_slug) > 32 then
        return jsonb_build_object(
            'ok', true,
            'available', false,
            'slug', v_slug,
            'reason', 'INVALID_SLUG'
        );
    end if;
    if v_slug !~ '^[a-z0-9][a-z0-9-]*[a-z0-9]$' or v_slug ~ '--' then
        return jsonb_build_object(
            'ok', true,
            'available', false,
            'slug', v_slug,
            'reason', 'INVALID_SLUG'
        );
    end if;
    if v_slug = any (v_reserved) then
        return jsonb_build_object(
            'ok', true,
            'available', false,
            'slug', v_slug,
            'reason', 'RESERVED_SLUG'
        );
    end if;

    select * into v_existing
      from public.referral_links
     where lower(slug) = v_slug
     limit 1;

    if not found then
        return jsonb_build_object(
            'ok', true,
            'available', true,
            'owned', false,
            'active', false,
            'slug', v_slug,
            'reason', 'AVAILABLE'
        );
    end if;

    if v_existing.user_id = p_user_id then
        return jsonb_build_object(
            'ok', true,
            'available', true,
            'owned', true,
            'active', v_existing.is_active,
            'slug', v_slug,
            'reason', case when v_existing.is_active then 'CURRENT_ACTIVE' else 'OWN_RETIRED_ALIAS' end
        );
    end if;

    return jsonb_build_object(
        'ok', true,
        'available', false,
        'owned', false,
        'active', false,
        'slug', v_slug,
        'reason', 'SLUG_TAKEN'
    );
end;
$$;

revoke all on function public.referral_check_slug(uuid, text)
from public, anon, authenticated;
grant execute on function public.referral_check_slug(uuid, text)
to authenticated, service_role;

create or replace function public.referral_set_slug(
    p_user_id uuid,
    p_slug text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_caller uuid := auth.uid();
    v_slug text;
    v_existing public.referral_links;
    v_previous text;
    v_changes integer;
    v_reserved text[] := array[
        'api','admin','adminsh','auth','callback','login','logout','signup',
        'register','onboarding','dashboard','settings','billing','credits',
        'credit','pricing','plans','invite','invites','referral','referrals',
        'ref','r','me','help','support','docs','community','templates',
        'template','workspace','workspaces','projects','project','account',
        'accounts','profile','terms','privacy','cookies','cookie-policy',
        'refund-policy','acceptable-use','legal','status','health','checkout',
        'webhook','webhooks','new','user','users','undefined','null','demo',
        'sample','mavly','www','app','static','assets','images','public'
    ];
begin
    if p_user_id is null then
        raise exception 'a Mavly user id is required' using errcode = '22004';
    end if;
    if v_caller is not null and v_caller <> p_user_id then
        raise exception 'a caller may only change their own referral link'
            using errcode = '42501';
    end if;

    v_slug := lower(btrim(coalesce(p_slug, '')));
    if v_slug = '' or length(v_slug) < 3 or length(v_slug) > 32 then
        return jsonb_build_object('ok', false, 'error', 'INVALID_SLUG');
    end if;
    if v_slug !~ '^[a-z0-9][a-z0-9-]*[a-z0-9]$' or v_slug ~ '--' then
        return jsonb_build_object('ok', false, 'error', 'INVALID_SLUG');
    end if;
    if v_slug = any (v_reserved) then
        return jsonb_build_object('ok', false, 'error', 'RESERVED_SLUG');
    end if;

    perform public.referral_ensure_profile(p_user_id);

    select count(*) into v_changes
      from public.referral_links
     where user_id = p_user_id
       and created_at > now() - interval '1 hour';
    if v_changes >= 10 then
        return jsonb_build_object('ok', false, 'error', 'RATE_LIMITED');
    end if;

    select * into v_existing
      from public.referral_links
     where lower(slug) = v_slug
     for update;

    if found and v_existing.user_id <> p_user_id then
        return jsonb_build_object('ok', false, 'error', 'SLUG_TAKEN');
    end if;

    select slug into v_previous
      from public.referral_links
     where user_id = p_user_id
       and is_active
     for update;

    if v_previous = v_slug then
        return jsonb_build_object('ok', true, 'slug', v_slug, 'unchanged', true);
    end if;

    update public.referral_links
       set is_active = false,
           retired_at = now()
     where user_id = p_user_id
       and is_active;

    if v_existing.id is not null then
        update public.referral_links
           set is_active = true,
               retired_at = null
         where id = v_existing.id;
    else
        begin
            insert into public.referral_links (user_id, referral_id, slug, is_active)
            select p_user_id, rp.referral_id, v_slug, true
              from public.referral_profiles rp
             where rp.user_id = p_user_id;
        exception
            when unique_violation then
                return jsonb_build_object('ok', false, 'error', 'SLUG_TAKEN');
        end;
    end if;

    return jsonb_build_object(
        'ok', true,
        'slug', v_slug,
        'previousSlug', v_previous
    );
end;
$$;

revoke all on function public.referral_set_slug(uuid, text)
from public, anon, authenticated;
grant execute on function public.referral_set_slug(uuid, text)
to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Click tracking with broad region & flood protection (single signature)
-- ---------------------------------------------------------------------------

drop function if exists public.referral_track_click(
    text, text, text, boolean, boolean, jsonb, text
);
drop function if exists public.referral_track_click(
    text, text, text, boolean, boolean, jsonb, text, text
);

create or replace function public.referral_track_click(
    p_slug text,
    p_visitor_hash text,
    p_user_agent_family text,
    p_is_bot boolean,
    p_is_suspicious boolean,
    p_utm jsonb,
    p_landing_path text,
    p_country_code text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_resolved jsonb;
    v_referral_id uuid;
    v_referrer uuid;
    v_slug text;
    v_click public.referral_clicks;
    v_deduped boolean := false;
    v_recent_clicks integer := 0;
    v_country text := nullif(upper(left(btrim(coalesce(p_country_code, '')), 8)), '');
begin
    if p_visitor_hash is null or length(trim(p_visitor_hash)) < 16 then
        return jsonb_build_object('ok', false, 'error', 'INVALID_VISITOR');
    end if;

    v_resolved := public.referral_resolve_slug(p_slug);
    if (v_resolved ->> 'ok')::boolean is not true then
        return v_resolved;
    end if;

    v_referral_id := (v_resolved ->> 'referralId')::uuid;
    v_referrer := (v_resolved ->> 'referrerUserId')::uuid;
    v_slug := v_resolved ->> 'slug';

    select * into v_click
      from public.referral_clicks
     where referral_id = v_referral_id
       and visitor_hash = p_visitor_hash
       and created_at > now() - interval '30 minutes'
     order by created_at desc
     limit 1;

    if found then
        v_deduped := true;
    else
        select count(*) into v_recent_clicks
          from public.referral_clicks
         where visitor_hash = p_visitor_hash
           and created_at > now() - interval '1 hour';

        if v_recent_clicks >= 40 then
            return jsonb_build_object('ok', false, 'error', 'RATE_LIMITED');
        end if;

        insert into public.referral_clicks (
            referral_id, referrer_user_id, slug, visitor_hash,
            user_agent_family, is_bot, is_suspicious, utm, landing_path,
            country_code
        ) values (
            v_referral_id, v_referrer, v_slug, p_visitor_hash,
            left(coalesce(p_user_agent_family, 'other'), 32),
            coalesce(p_is_bot, false),
            coalesce(p_is_suspicious, false),
            coalesce(p_utm, '{}'::jsonb),
            left(coalesce(p_landing_path, '/'), 300),
            v_country
        )
        returning * into v_click;
    end if;

    return jsonb_build_object(
        'ok', true,
        'clickId', v_click.id,
        'referralId', v_referral_id,
        'referrerUserId', v_referrer,
        'slug', v_slug,
        'isBot', v_click.is_bot,
        'deduped', v_deduped
    );
end;
$$;

revoke all on function public.referral_track_click(
    text, text, text, boolean, boolean, jsonb, text, text
) from public;
grant execute on function public.referral_track_click(
    text, text, text, boolean, boolean, jsonb, text, text
) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Attribution claim (without legacy dropped tables)
-- ---------------------------------------------------------------------------

create or replace function public.referral_claim_attribution(
    p_referred_user_id uuid,
    p_referral_id uuid,
    p_click_id uuid,
    p_window_days integer,
    p_risk_flags jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_caller uuid := auth.uid();
    v_user_created timestamptz;
    v_referrer uuid;
    v_click public.referral_clicks;
    v_existing public.referral_attributions;
    v_window integer := greatest(1, least(coalesce(p_window_days, 30), 365));
    v_flags jsonb := coalesce(p_risk_flags, '[]'::jsonb);
    v_attribution public.referral_attributions;
begin
    if p_referred_user_id is null then
        raise exception 'a Mavly user id is required' using errcode = '22004';
    end if;
    if v_caller is not null and v_caller <> p_referred_user_id then
        raise exception 'a caller may only claim their own attribution'
            using errcode = '42501';
    end if;

    -- First-touch is immutable: an existing row always wins.
    select * into v_existing
      from public.referral_attributions
     where referred_user_id = p_referred_user_id;
    if found then
        return jsonb_build_object(
            'ok', true,
            'claimed', false,
            'status', v_existing.status
        );
    end if;

    select created_at into v_user_created
      from auth.users
     where id = p_referred_user_id;
    if v_user_created is null then
        return jsonb_build_object('ok', false, 'error', 'UNKNOWN_USER');
    end if;

    select rp.user_id into v_referrer
      from public.referral_profiles rp
     where rp.referral_id = p_referral_id;
    if v_referrer is null then
        return jsonb_build_object('ok', false, 'error', 'UNKNOWN_REFERRAL');
    end if;

    if v_referrer = p_referred_user_id then
        insert into public.referral_events (
            event_type, severity, referral_id, referrer_user_id,
            referred_user_id, details
        ) values (
            'self_referral_blocked', 'warning', p_referral_id, v_referrer,
            p_referred_user_id, jsonb_build_object('reason', 'SELF_REFERRAL')
        );
        return jsonb_build_object('ok', false, 'error', 'NOT_ELIGIBLE');
    end if;

    select * into v_click
      from public.referral_clicks
     where id = p_click_id
     for update;

    if not found
        or v_click.referral_id <> p_referral_id
        or v_click.referrer_user_id <> v_referrer then
        insert into public.referral_events (
            event_type, severity, referral_id, referrer_user_id,
            referred_user_id, details
        ) values (
            'invalid_click_rejected', 'warning', p_referral_id, v_referrer,
            p_referred_user_id, jsonb_build_object('reason', 'CLICK_MISMATCH')
        );
        return jsonb_build_object('ok', false, 'error', 'INVALID_ATTRIBUTION');
    end if;

    if v_click.created_at > v_user_created + interval '2 minutes' then
        insert into public.referral_events (
            event_type, severity, referral_id, referrer_user_id,
            referred_user_id, details
        ) values (
            'retroactive_attribution_rejected', 'warning', p_referral_id,
            v_referrer, p_referred_user_id,
            jsonb_build_object(
                'clickAt', v_click.created_at,
                'accountCreatedAt', v_user_created
            )
        );
        return jsonb_build_object('ok', false, 'error', 'NOT_ELIGIBLE');
    end if;

    if v_click.created_at < now() - make_interval(days => v_window) then
        return jsonb_build_object('ok', false, 'error', 'ATTRIBUTION_EXPIRED');
    end if;

    if v_click.claimed_by_user_id is not null
        and v_click.claimed_by_user_id <> p_referred_user_id then
        return jsonb_build_object('ok', false, 'error', 'INVALID_ATTRIBUTION');
    end if;

    insert into public.referral_attributions (
        referred_user_id, referrer_user_id, referral_id, click_id,
        status, signup_created_at, risk_flags, qualified_at
    ) values (
        p_referred_user_id, v_referrer, p_referral_id, p_click_id,
        'pending', v_user_created, v_flags, null
    )
    on conflict (referred_user_id) do nothing
    returning * into v_attribution;

    if v_attribution.id is null then
        select * into v_attribution
          from public.referral_attributions
         where referred_user_id = p_referred_user_id;
        return jsonb_build_object(
            'ok', true,
            'claimed', false,
            'status', v_attribution.status
        );
    end if;

    update public.referral_clicks
       set claimed_by_user_id = p_referred_user_id,
           claimed_at = now()
     where id = p_click_id;

    perform public.referral_ensure_profile(p_referred_user_id);

    update public.referral_profiles
       set referred_by_user_id = v_referrer,
           referred_by_referral_id = p_referral_id,
           attribution_click_id = p_click_id,
           attributed_at = now()
     where user_id = p_referred_user_id;

    insert into public.referral_events (
        event_type, severity, referral_id, referrer_user_id,
        referred_user_id, details
    ) values (
        'attribution_claimed', 'info', p_referral_id, v_referrer,
        p_referred_user_id,
        jsonb_build_object('clickId', p_click_id, 'riskFlags', v_flags)
    );

    return jsonb_build_object(
        'ok', true,
        'claimed', true,
        'status', v_attribution.status,
        'blocked', false
    );
end;
$$;

revoke all on function public.referral_claim_attribution(
    uuid, uuid, uuid, integer, jsonb
) from public, anon, authenticated;
grant execute on function public.referral_claim_attribution(
    uuid, uuid, uuid, integer, jsonb
) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Safe payment-to-subscription link repair + hardened 100-credit award
-- ---------------------------------------------------------------------------

/**
 * Repairs mavly_payments rows for a user where a subscription payment (such as
 * a plan-change payment link or out-of-order webhook) was recorded before its
 * subscription id or plan was populated. Explicitly ignores credit packs.
 */
create or replace function public.referral_backfill_payment_links(p_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_updated integer := 0;
    v_sessions_exists boolean := to_regclass('public.mavly_checkout_sessions') is not null;
    v_subs_exists boolean := to_regclass('public.mavly_subscriptions') is not null;
    v_packs_exists boolean := to_regclass('public.mavly_credit_pack_purchases') is not null;
    v_has_checkout_col boolean := false;
    v_row integer := 0;
begin
    if p_user_id is null then
        return 0;
    end if;

    select exists (
        select 1
          from pg_attribute
         where attrelid = 'public.mavly_payments'::regclass
           and attname = 'checkout_session_id'
           and not attisdropped
    ) into v_has_checkout_col;

    if v_sessions_exists and v_has_checkout_col then
        update public.mavly_payments p
           set provider_subscription_id = coalesce(
                   nullif(p.provider_subscription_id, ''),
                   nullif(s.target_subscription_id, ''),
                   nullif(s.provider_subscription_id, '')
               ),
               plan = coalesce(
                   nullif(p.plan, ''),
                   nullif(s.plan, '')
               )
          from public.mavly_checkout_sessions s
         where p.user_id = p_user_id
           and p.status = 'succeeded'
           and coalesce(p.amount_minor, 0) > 0
           and s.mavly_user_id = p_user_id
           and s.checkout_kind in ('subscription', 'plan_change')
           and (
               (p.checkout_session_id is not null and s.provider_session_id = p.checkout_session_id)
               or s.provider_session_id = p.provider_payment_id
               or s.provider_payment_id = p.provider_payment_id
           )
           and (
               not v_packs_exists
               or not exists (
                   select 1
                     from public.mavly_credit_pack_purchases cp
                    where cp.provider_payment_id = p.provider_payment_id
                       or (p.checkout_session_id is not null and cp.provider_session_id = p.checkout_session_id)
               )
           )
           and (
               nullif(p.provider_subscription_id, '') is null
               or nullif(p.plan, '') is null
           );
        get diagnostics v_row = row_count;
        v_updated := v_updated + v_row;
    end if;

    if v_subs_exists then
        update public.mavly_payments p
           set plan = coalesce(nullif(p.plan, ''), s.plan)
          from public.mavly_subscriptions s
         where p.user_id = p_user_id
           and s.user_id = p_user_id
           and p.status = 'succeeded'
           and coalesce(p.amount_minor, 0) > 0
           and p.provider_subscription_id = s.provider_subscription_id
           and nullif(p.plan, '') is null
           and lower(coalesce(s.plan, '')) in ('starter', 'pro', 'agency', 'custom');
        get diagnostics v_row = row_count;
        v_updated := v_updated + v_row;
    end if;

    return v_updated;
end;
$$;

revoke all on function public.referral_backfill_payment_links(uuid)
from public, anon, authenticated;
grant execute on function public.referral_backfill_payment_links(uuid)
to service_role;

create or replace function public.referral_award(
    p_referred_user_id uuid,
    p_provider_payment_id text,
    p_credits numeric
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_attribution public.referral_attributions;
    v_payment record;
    v_first_payment text;
    v_reward public.referral_rewards;
    v_account public.user_credit_accounts;
    v_inserted boolean := false;
    v_is_pack boolean := false;
    v_packs_exists boolean := to_regclass('public.mavly_credit_pack_purchases') is not null;
begin
    if p_referred_user_id is null or p_provider_payment_id is null then
        raise exception 'a referred user and payment id are required'
            using errcode = '22004';
    end if;
    if p_credits is not null and p_credits <> 100 then
        raise exception 'referral reward must be exactly 100 credits'
            using errcode = '22023';
    end if;

    -- One advisory lock per referred account serializes all webhook/sync/reconcile races.
    perform pg_advisory_xact_lock(
        hashtextextended('referral:reward:' || p_referred_user_id::text, 0)
    );

    select * into v_attribution
      from public.referral_attributions
     where referred_user_id = p_referred_user_id
     for update;

    if not found then
        return jsonb_build_object(
            'ok', true, 'awarded', false, 'reason', 'NOT_ATTRIBUTED'
        );
    end if;
    if v_attribution.status = 'blocked' then
        return jsonb_build_object(
            'ok', true, 'awarded', false, 'reason', 'ATTRIBUTION_BLOCKED'
        );
    end if;
    if v_attribution.status = 'ineligible' then
        return jsonb_build_object(
            'ok', true, 'awarded', false, 'reason', 'ATTRIBUTION_INELIGIBLE'
        );
    end if;
    if v_attribution.status in ('qualified', 'reversed') then
        return jsonb_build_object(
            'ok', true, 'awarded', false, 'reason', 'ALREADY_AWARDED'
        );
    end if;

    -- Repair any payment-to-subscription link left incomplete by out-of-order webhooks.
    perform public.referral_backfill_payment_links(p_referred_user_id);

    select * into v_payment
      from public.mavly_payments
     where provider_payment_id = p_provider_payment_id
       and provider in ('dodo', 'dodopayments')
     limit 1;

    if not found then
        return jsonb_build_object(
            'ok', true, 'awarded', false, 'reason', 'PAYMENT_NOT_RECORDED'
        );
    end if;
    if v_payment.user_id is distinct from p_referred_user_id then
        return jsonb_build_object(
            'ok', true, 'awarded', false, 'reason', 'PAYMENT_USER_MISMATCH'
        );
    end if;
    if v_payment.status <> 'succeeded' then
        return jsonb_build_object(
            'ok', true, 'awarded', false, 'reason', 'PAYMENT_NOT_VERIFIED'
        );
    end if;
    if coalesce(v_payment.amount_minor, 0) <= 0 then
        return jsonb_build_object(
            'ok', true, 'awarded', false, 'reason', 'INVALID_AMOUNT'
        );
    end if;

    if v_packs_exists then
        select exists (
            select 1
              from public.mavly_credit_pack_purchases cp
             where cp.provider_payment_id = v_payment.provider_payment_id
        ) into v_is_pack;
        if v_is_pack then
            return jsonb_build_object(
                'ok', true, 'awarded', false, 'reason', 'NOT_A_SUBSCRIPTION_PAYMENT'
            );
        end if;
    end if;

    if v_payment.provider_subscription_id is null
       or v_payment.provider_subscription_id = '' then
        return jsonb_build_object(
            'ok', true, 'awarded', false, 'reason', 'NOT_A_SUBSCRIPTION_PAYMENT'
        );
    end if;
    if lower(coalesce(v_payment.plan, '')) not in
        ('starter', 'pro', 'agency', 'custom') then
        return jsonb_build_object(
            'ok', true, 'awarded', false, 'reason', 'PLAN_NOT_ELIGIBLE'
        );
    end if;

    -- Only the earliest verified paid subscription payment can qualify.
    -- $0/free/failed/credit-pack rows are excluded so they cannot shadow
    -- the user's actual first paid subscription charge.
    select p.provider_payment_id into v_first_payment
      from public.mavly_payments p
     where p.user_id = p_referred_user_id
       and p.status = 'succeeded'
       and coalesce(p.amount_minor, 0) > 0
       and lower(coalesce(p.plan, '')) in ('starter', 'pro', 'agency', 'custom')
       and p.provider_subscription_id is not null
       and p.provider_subscription_id <> ''
     order by coalesce(p.paid_at, p.created_at) asc, p.created_at asc
     limit 1;

    if v_first_payment is null or v_first_payment <> p_provider_payment_id then
        insert into public.referral_events (
            event_type, severity, referral_id, referrer_user_id,
            referred_user_id, details
        ) values (
            'reward_not_first_payment', 'warning', v_attribution.referral_id,
            v_attribution.referrer_user_id, p_referred_user_id,
            jsonb_build_object(
                'paymentId', p_provider_payment_id,
                'firstPaymentId', v_first_payment
            )
        );
        return jsonb_build_object(
            'ok', true, 'awarded', false, 'reason', 'NOT_FIRST_PAYMENT'
        );
    end if;

    insert into public.referral_rewards (
        referred_user_id, referrer_user_id, referral_id, attribution_id,
        credits, status, idempotency_key, provider_payment_id,
        provider_subscription_id
    ) values (
        p_referred_user_id, v_attribution.referrer_user_id,
        v_attribution.referral_id, v_attribution.id, 100, 'granted',
        'referral:reward:' || p_referred_user_id::text,
        p_provider_payment_id, v_payment.provider_subscription_id
    )
    on conflict (referred_user_id) do nothing
    returning * into v_reward;

    if v_reward.id is null then
        return jsonb_build_object(
            'ok', true, 'awarded', false, 'reason', 'ALREADY_AWARDED'
        );
    end if;

    perform public.credit_engine_ensure_account(v_attribution.referrer_user_id);
    select * into v_account
      from public.user_credit_accounts
     where user_id = v_attribution.referrer_user_id
     for update;

    insert into public.credit_transactions (
        user_id, idempotency_key, transaction_type, credit_source,
        mavly_credits, status, description, metadata, expires_at
    ) values (
        v_attribution.referrer_user_id,
        'referral:reward:' || p_referred_user_id::text,
        'referral_reward',
        'referral',
        100,
        'settled',
        'Referral bonus · first paid subscription',
        jsonb_build_object(
            'kind', 'referral_reward',
            'referralId', v_attribution.referral_id,
            'referredUserId', p_referred_user_id,
            'sourceUserId', p_referred_user_id,
            'referredEmailMasked', (
                select public.referral_mask_email(u.email)
                  from auth.users u
                 where u.id = p_referred_user_id
            ),
            'providerPaymentId', p_provider_payment_id,
            'providerSubscriptionId', v_payment.provider_subscription_id,
            'plan', v_payment.plan
        ),
        null
    )
    on conflict (idempotency_key) do nothing;

    get diagnostics v_inserted = row_count;
    if not v_inserted then
        raise exception 'referral ledger row already exists without a reward'
            using errcode = '23505';
    end if;

    update public.user_credit_accounts
       set referral_credits = referral_credits + 100,
           updated_at = now()
     where user_id = v_attribution.referrer_user_id;

    update public.referral_rewards
       set grant_transaction_id = (
            select id from public.credit_transactions
             where idempotency_key =
                'referral:reward:' || p_referred_user_id::text
           ),
           granted_at = now()
     where id = v_reward.id;

    update public.referral_attributions
       set status = 'qualified',
           qualified_at = now(),
           qualifying_plan = v_payment.plan,
           qualifying_payment_id = p_provider_payment_id,
           qualifying_subscription_id = v_payment.provider_subscription_id,
           qualifying_paid_at = coalesce(v_payment.paid_at, v_payment.created_at)
     where id = v_attribution.id;

    insert into public.referral_events (
        event_type, severity, referral_id, referrer_user_id,
        referred_user_id, details
    ) values (
        'reward_granted', 'info', v_attribution.referral_id,
        v_attribution.referrer_user_id, p_referred_user_id,
        jsonb_build_object(
            'credits', 100,
            'paymentId', p_provider_payment_id,
            'subscriptionId', v_payment.provider_subscription_id,
            'plan', v_payment.plan
        )
    );

    return jsonb_build_object(
        'ok', true,
        'awarded', true,
        'credits', 100,
        'referrerUserId', v_attribution.referrer_user_id,
        'paymentId', p_provider_payment_id,
        'plan', v_payment.plan
    );
end;
$$;

revoke all on function public.referral_award(uuid, text, numeric)
from public, anon, authenticated;
grant execute on function public.referral_award(uuid, text, numeric)
to service_role;

-- ---------------------------------------------------------------------------
-- 6. Idempotent user & historical pending-referral reconciliation
-- ---------------------------------------------------------------------------

/**
 * Reconciles a single referred user: if they are still in `pending` status
 * and already have at least one verified paid subscription payment in
 * mavly_payments, grants the referrer their 100 permanent credits using the
 * earliest verified paid subscription payment.
 */
create or replace function public.referral_reconcile_user(p_referred_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_attribution public.referral_attributions;
    v_first_payment text;
    v_packs_exists boolean := to_regclass('public.mavly_credit_pack_purchases') is not null;
begin
    if p_referred_user_id is null then
        raise exception 'a referred user id is required' using errcode = '22004';
    end if;

    perform pg_advisory_xact_lock(
        hashtextextended('referral:reward:' || p_referred_user_id::text, 0)
    );

    select * into v_attribution
      from public.referral_attributions
     where referred_user_id = p_referred_user_id
     for update;

    if not found then
        return jsonb_build_object('ok', true, 'awarded', false, 'reason', 'NOT_ATTRIBUTED');
    end if;
    if v_attribution.status <> 'pending' then
        return jsonb_build_object(
            'ok', true,
            'awarded', false,
            'reason', case
                when v_attribution.status in ('qualified', 'reversed') then 'ALREADY_AWARDED'
                else 'NOT_PENDING'
            end
        );
    end if;

    perform public.referral_backfill_payment_links(p_referred_user_id);

    select p.provider_payment_id into v_first_payment
      from public.mavly_payments p
     where p.user_id = p_referred_user_id
       and p.status = 'succeeded'
       and coalesce(p.amount_minor, 0) > 0
       and lower(coalesce(p.plan, '')) in ('starter', 'pro', 'agency', 'custom')
       and p.provider_subscription_id is not null
       and p.provider_subscription_id <> ''
       and (
           not v_packs_exists
           or not exists (
               select 1
                 from public.mavly_credit_pack_purchases cp
                where cp.provider_payment_id = p.provider_payment_id
           )
       )
     order by coalesce(p.paid_at, p.created_at) asc, p.created_at asc
     limit 1;

    if v_first_payment is null then
        return jsonb_build_object(
            'ok', true,
            'awarded', false,
            'reason', 'NO_QUALIFYING_PAYMENT'
        );
    end if;

    return public.referral_award(p_referred_user_id, v_first_payment, 100);
end;
$$;

revoke all on function public.referral_reconcile_user(uuid)
from public, anon, authenticated;
grant execute on function public.referral_reconcile_user(uuid)
to service_role;

/**
 * Reconciles pending attributions for one referrer (called safely on dashboard
 * load / self-sync) without modifying any non-qualifying or already-awarded row.
 */
create or replace function public.referral_reconcile_for_referrer(
    p_referrer_user_id uuid,
    p_limit integer default 50
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_limit integer := greatest(1, least(coalesce(p_limit, 50), 200));
    v_checked integer := 0;
    v_awarded integer := 0;
    v_row record;
    v_res jsonb;
begin
    if p_referrer_user_id is null then
        raise exception 'a referrer user id is required' using errcode = '22004';
    end if;

    for v_row in
        select a.referred_user_id
          from public.referral_attributions a
         where a.referrer_user_id = p_referrer_user_id
           and a.status = 'pending'
         order by a.attributed_at asc
         limit v_limit
    loop
        v_checked := v_checked + 1;
        v_res := public.referral_reconcile_user(v_row.referred_user_id);
        if (v_res ->> 'awarded')::boolean is true then
            v_awarded := v_awarded + 1;
        end if;
    end loop;

    return jsonb_build_object(
        'ok', true,
        'checked', v_checked,
        'awarded', v_awarded
    );
end;
$$;

revoke all on function public.referral_reconcile_for_referrer(uuid, integer)
from public, anon, authenticated;
grant execute on function public.referral_reconcile_for_referrer(uuid, integer)
to service_role;

/**
 * Batch reconciliation across all pending referrals in the system.
 */
create or replace function public.referral_reconcile_pending(
    p_limit integer default 100
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_limit integer := greatest(1, least(coalesce(p_limit, 100), 500));
    v_checked integer := 0;
    v_awarded integer := 0;
    v_row record;
    v_res jsonb;
    v_awarded_rows jsonb := '[]'::jsonb;
begin
    for v_row in
        select a.referred_user_id, a.referrer_user_id
          from public.referral_attributions a
         where a.status = 'pending'
         order by a.attributed_at asc
         limit v_limit
    loop
        v_checked := v_checked + 1;
        v_res := public.referral_reconcile_user(v_row.referred_user_id);
        if (v_res ->> 'awarded')::boolean is true then
            v_awarded := v_awarded + 1;
            v_awarded_rows := v_awarded_rows || jsonb_build_array(
                jsonb_build_object(
                    'referredUserId', v_row.referred_user_id,
                    'referrerUserId', v_row.referrer_user_id,
                    'paymentId', v_res ->> 'paymentId',
                    'plan', v_res ->> 'plan',
                    'credits', 100
                )
            );
        end if;
    end loop;

    return jsonb_build_object(
        'ok', true,
        'checked', v_checked,
        'awarded', v_awarded,
        'details', v_awarded_rows
    );
end;
$$;

revoke all on function public.referral_reconcile_pending(integer)
from public, anon, authenticated;
grant execute on function public.referral_reconcile_pending(integer)
to service_role;

-- ---------------------------------------------------------------------------
-- 7. Updated dashboard & admin read models (qualifying plan & purchase date)
-- ---------------------------------------------------------------------------

create or replace function public.referral_me(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_caller uuid := auth.uid();
    v_profile public.referral_profiles;
    v_active text;
    v_aliases jsonb;
    v_clicks bigint := 0;
    v_visitors bigint := 0;
    v_signups bigint := 0;
    v_pending bigint := 0;
    v_qualified bigint := 0;
    v_reversed bigint := 0;
    v_ineligible bigint := 0;
    v_earned numeric := 0;
    v_activity jsonb := '[]'::jsonb;
    v_rewards jsonb := '[]'::jsonb;
begin
    if p_user_id is null then
        raise exception 'a Mavly user id is required' using errcode = '22004';
    end if;
    if v_caller is not null and v_caller <> p_user_id then
        raise exception 'a caller may only read their own referral profile'
            using errcode = '42501';
    end if;

    v_profile := public.referral_ensure_profile(p_user_id);

    select slug into v_active
      from public.referral_links
     where user_id = p_user_id and is_active
     limit 1;

    select coalesce(jsonb_agg(slug order by created_at desc), '[]'::jsonb)
      into v_aliases
      from public.referral_links
     where user_id = p_user_id and not is_active;

    select count(*) into v_clicks
      from public.referral_clicks
     where referrer_user_id = p_user_id and is_bot = false;

    select count(distinct visitor_hash) into v_visitors
      from public.referral_clicks
     where referrer_user_id = p_user_id and is_bot = false;

    select
        count(*),
        count(*) filter (where status = 'pending'),
        count(*) filter (where status = 'qualified'),
        count(*) filter (where status = 'reversed'),
        count(*) filter (where status = 'ineligible')
      into v_signups, v_pending, v_qualified, v_reversed, v_ineligible
      from public.referral_attributions
     where referrer_user_id = p_user_id
       and status <> 'blocked';

    select coalesce(sum(credits), 0) into v_earned
      from public.referral_rewards
     where referrer_user_id = p_user_id and status = 'granted';

    select coalesce(jsonb_agg(row_to_json(activity) order by activity."attributedAt" desc), '[]'::jsonb)
      into v_activity
      from (
        select
            a.status,
            public.referral_mask_email(u.email) as "email",
            a.attributed_at as "attributedAt",
            a.qualified_at as "qualifiedAt",
            a.reversed_at as "reversedAt",
            coalesce(r.credits, 0) as "credits",
            coalesce(a.qualifying_plan, p.plan) as "plan",
            coalesce(a.qualifying_paid_at, p.paid_at, r.granted_at) as "purchaseDate",
            coalesce(a.qualifying_payment_id, r.provider_payment_id) as "paymentId"
          from public.referral_attributions a
          join auth.users u on u.id = a.referred_user_id
          left join public.referral_rewards r
            on r.referred_user_id = a.referred_user_id
          left join public.mavly_payments p
            on p.provider_payment_id = coalesce(a.qualifying_payment_id, r.provider_payment_id)
         where a.referrer_user_id = p_user_id
           and a.status <> 'blocked'
         order by a.attributed_at desc
         limit 50
      ) activity;

    select coalesce(jsonb_agg(row_to_json(rewards) order by rewards."grantedAt" desc), '[]'::jsonb)
      into v_rewards
      from (
        select
            r.id,
            r.credits,
            r.status,
            r.granted_at as "grantedAt",
            r.provider_payment_id as "paymentId",
            public.referral_mask_email(u.email) as "referredEmailMasked",
            coalesce(a.qualifying_plan, p.plan, ct.metadata ->> 'plan') as "plan",
            ct.expires_at as "expiresAt",
            (ct.expires_at is null) as "permanent"
          from public.referral_rewards r
          join auth.users u on u.id = r.referred_user_id
          left join public.referral_attributions a
            on a.referred_user_id = r.referred_user_id
          left join public.mavly_payments p
            on p.provider_payment_id = r.provider_payment_id
          left join public.credit_transactions ct
            on ct.id = r.grant_transaction_id
         where r.referrer_user_id = p_user_id
         order by r.granted_at desc
         limit 50
      ) rewards;

    return jsonb_build_object(
        'referralId', v_profile.referral_id,
        'slug', v_active,
        'aliases', v_aliases,
        'referredBy', v_profile.referred_by_user_id is not null,
        'createdAt', v_profile.created_at,
        'stats', jsonb_build_object(
            'clicks', v_clicks,
            'visitors', v_visitors,
            'signups', v_signups,
            'pending', v_pending,
            'qualified', v_qualified,
            'reversed', v_reversed,
            'ineligible', v_ineligible,
            'creditsEarned', v_earned
        ),
        'activity', v_activity,
        'rewards', v_rewards
    );
end;
$$;

revoke all on function public.referral_me(uuid)
from public, anon, authenticated;
grant execute on function public.referral_me(uuid) to authenticated, service_role;

create or replace function public.referral_admin_activity(
    p_limit integer default 50,
    p_offset integer default 0,
    p_status text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_limit integer := greatest(1, least(coalesce(p_limit, 50), 200));
    v_offset integer := greatest(0, coalesce(p_offset, 0));
    v_rows jsonb := '[]'::jsonb;
    v_total bigint := 0;
begin
    select count(*) into v_total
      from public.referral_attributions a
     where p_status is null or a.status = p_status;

    select coalesce(jsonb_agg(row_to_json(page) order by page."attributedAt" desc), '[]'::jsonb)
      into v_rows
      from (
        select
            a.id,
            a.status,
            a.attributed_at as "attributedAt",
            a.qualified_at as "qualifiedAt",
            a.reversed_at as "reversedAt",
            a.risk_flags as "riskFlags",
            public.referral_mask_email(ru.email) as "referrerEmail",
            public.referral_mask_email(uu.email) as "referredEmail",
            r.credits,
            r.status as "rewardStatus",
            coalesce(a.qualifying_payment_id, r.provider_payment_id) as "paymentId",
            coalesce(a.qualifying_plan, p.plan) as "plan",
            coalesce(a.qualifying_paid_at, p.paid_at, r.granted_at) as "purchaseDate"
          from public.referral_attributions a
          join auth.users ru on ru.id = a.referrer_user_id
          join auth.users uu on uu.id = a.referred_user_id
          left join public.referral_rewards r
            on r.referred_user_id = a.referred_user_id
          left join public.mavly_payments p
            on p.provider_payment_id = coalesce(a.qualifying_payment_id, r.provider_payment_id)
         where p_status is null or a.status = p_status
         order by a.attributed_at desc
         limit v_limit offset v_offset
      ) page;

    return jsonb_build_object(
        'total', v_total,
        'limit', v_limit,
        'offset', v_offset,
        'rows', v_rows
    );
end;
$$;

revoke all on function public.referral_admin_activity(integer, integer, text)
from public, anon, authenticated;
grant execute on function public.referral_admin_activity(integer, integer, text)
to service_role;

commit;
