-- Mavly: referral identities, tracked links, first-touch attribution and the
-- exactly-once 100-credit referral reward.
--
-- Design rules enforced here:
--   * Every user has one permanent, immutable referral_id (an opaque uuid).
--     The public slug is editable; retired slugs remain permanent aliases and
--     can never be reassigned to a different user.
--   * A click is recorded server-side against a resolved slug. The browser
--     never supplies a referrer id.
--   * Attribution is first-touch and permanent. Existing accounts cannot be
--     attributed retroactively, and self-referral is rejected in SQL.
--   * Signup alone awards nothing. Exactly one reward per referred user is
--     created when a verified, successful, first paid subscription payment is
--     recorded. Renewals and upgrades are not "first" and never qualify.
--   * The reward and its credit-ledger row commit in the same transaction. The
--     ledger stays append-only: a refund or chargeback writes a compensating
--     `referral_reversal` row and never mutates history.
--   * All balances are updated inside SECURITY DEFINER functions that hold an
--     advisory lock for the referred user and a row lock on the account.
--
-- Apply after 015_entitlements.sql. Idempotent and safe to re-run.

begin;

do $$
begin
    if to_regprocedure('public.is_mavly_admin()') is null then
        raise exception 'public.is_mavly_admin() is missing. Apply 003_admin_allowlist.sql first.';
    end if;
    if to_regclass('public.user_credit_accounts') is null then
        raise exception 'public.user_credit_accounts is missing. Apply 013_credit_engine.sql first.';
    end if;
    if to_regclass('public.mavly_billing_entitlements') is null then
        raise exception 'public.mavly_billing_entitlements is missing. Apply 011_dodo_billing.sql first.';
    end if;
end $$;

-- ---------------------------------------------------------------------------
-- The ledger learns the referral transaction types
-- ---------------------------------------------------------------------------

alter table public.credit_transactions
    drop constraint if exists credit_transactions_transaction_type_check;

alter table public.credit_transactions
    add constraint credit_transactions_transaction_type_check
    check (transaction_type in (
        'subscription_grant',
        'recharge_purchase',
        'reservation',
        'actual_usage',
        'reservation_release',
        'refund',
        'adjustment',
        'infrastructure_usage',
        'fixed_action_usage',
        'referral_reward',
        'referral_reversal',
        'referral_restore'
    ));

-- ---------------------------------------------------------------------------
-- Permanent referral identity
-- ---------------------------------------------------------------------------

create table if not exists public.referral_profiles (
    user_id uuid primary key references auth.users (id) on delete cascade,
    referral_id uuid not null unique default gen_random_uuid(),
    referred_by_user_id uuid references auth.users (id) on delete set null,
    referred_by_referral_id uuid,
    attribution_click_id uuid,
    attributed_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    constraint referral_profiles_no_self
        check (referred_by_user_id is null or referred_by_user_id <> user_id)
);

create index if not exists idx_referral_profiles_referrer
    on public.referral_profiles (referred_by_user_id)
    where referred_by_user_id is not null;

alter table public.referral_profiles enable row level security;
revoke all on table public.referral_profiles from public, anon, authenticated;
grant select on table public.referral_profiles to authenticated;
grant all on table public.referral_profiles to service_role;

drop policy if exists "referral_profiles_select_own" on public.referral_profiles;
create policy "referral_profiles_select_own"
    on public.referral_profiles
    for select
    to authenticated
    using (auth.uid() = user_id);

drop policy if exists "referral_profiles_select_admin" on public.referral_profiles;
create policy "referral_profiles_select_admin"
    on public.referral_profiles
    for select
    to authenticated
    using (public.is_mavly_admin());

-- The permanent id and the person who referred this account are write-once.
create or replace function public.prevent_referral_profile_identity_change()
returns trigger
language plpgsql
as $$
begin
    if new.referral_id is distinct from old.referral_id then
        raise exception 'a referral id is permanent and cannot change'
            using errcode = '42501';
    end if;
    if old.referred_by_user_id is not null
        and new.referred_by_user_id is distinct from old.referred_by_user_id then
        raise exception 'referral attribution is permanent and cannot change'
            using errcode = '42501';
    end if;
    if old.referred_by_referral_id is not null
        and new.referred_by_referral_id is distinct from old.referred_by_referral_id then
        raise exception 'referral attribution is permanent and cannot change'
            using errcode = '42501';
    end if;
    return new;
end;
$$;

drop trigger if exists trg_referral_profiles_identity on public.referral_profiles;
create trigger trg_referral_profiles_identity
    before update on public.referral_profiles
    for each row
    execute function public.prevent_referral_profile_identity_change();

drop trigger if exists trg_referral_profiles_updated_at on public.referral_profiles;
create trigger trg_referral_profiles_updated_at
    before update on public.referral_profiles
    for each row
    execute function public.set_mavly_billing_updated_at();

-- ---------------------------------------------------------------------------
-- Public links: current slug plus every retired alias
-- ---------------------------------------------------------------------------

create table if not exists public.referral_links (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade,
    referral_id uuid not null references public.referral_profiles (referral_id)
        on delete cascade,
    slug text not null,
    is_active boolean not null default true,
    created_at timestamptz not null default now(),
    retired_at timestamptz,
    constraint referral_links_slug_format
        check (slug ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$' and slug !~ '--'),
    constraint referral_links_slug_unique unique (slug)
);

-- One active link per user; retired aliases keep their row forever.
create unique index if not exists uidx_referral_links_active_per_user
    on public.referral_links (user_id)
    where is_active;

create index if not exists idx_referral_links_user_created
    on public.referral_links (user_id, created_at desc);

alter table public.referral_links enable row level security;
revoke all on table public.referral_links from public, anon, authenticated;
grant select on table public.referral_links to authenticated;
grant all on table public.referral_links to service_role;

drop policy if exists "referral_links_select_own" on public.referral_links;
create policy "referral_links_select_own"
    on public.referral_links
    for select
    to authenticated
    using (auth.uid() = user_id);

drop policy if exists "referral_links_select_admin" on public.referral_links;
create policy "referral_links_select_admin"
    on public.referral_links
    for select
    to authenticated
    using (public.is_mavly_admin());

-- ---------------------------------------------------------------------------
-- Clicks
-- ---------------------------------------------------------------------------

create table if not exists public.referral_clicks (
    id uuid primary key default gen_random_uuid(),
    referral_id uuid not null references public.referral_profiles (referral_id)
        on delete cascade,
    referrer_user_id uuid not null references auth.users (id) on delete cascade,
    slug text not null,
    visitor_hash text not null,
    user_agent_family text,
    is_bot boolean not null default false,
    is_suspicious boolean not null default false,
    utm jsonb not null default '{}'::jsonb,
    landing_path text,
    claimed_by_user_id uuid references auth.users (id) on delete set null,
    claimed_at timestamptz,
    created_at timestamptz not null default now()
);

create index if not exists idx_referral_clicks_referral_created
    on public.referral_clicks (referral_id, created_at desc);
create index if not exists idx_referral_clicks_visitor_created
    on public.referral_clicks (visitor_hash, created_at desc);
create index if not exists idx_referral_clicks_referrer_created
    on public.referral_clicks (referrer_user_id, created_at desc);

alter table public.referral_clicks enable row level security;
revoke all on table public.referral_clicks from public, anon, authenticated;
grant select on table public.referral_clicks to authenticated;
grant all on table public.referral_clicks to service_role;

drop policy if exists "referral_clicks_select_own" on public.referral_clicks;
create policy "referral_clicks_select_own"
    on public.referral_clicks
    for select
    to authenticated
    using (auth.uid() = referrer_user_id);

drop policy if exists "referral_clicks_select_admin" on public.referral_clicks;
create policy "referral_clicks_select_admin"
    on public.referral_clicks
    for select
    to authenticated
    using (public.is_mavly_admin());

-- ---------------------------------------------------------------------------
-- First-touch attribution (one row per referred account, forever)
-- ---------------------------------------------------------------------------

create table if not exists public.referral_attributions (
    id uuid primary key default gen_random_uuid(),
    referred_user_id uuid not null unique references auth.users (id) on delete cascade,
    referrer_user_id uuid not null references auth.users (id) on delete cascade,
    referral_id uuid not null references public.referral_profiles (referral_id)
        on delete cascade,
    click_id uuid references public.referral_clicks (id) on delete set null,
    status text not null default 'pending'
        check (status in ('pending', 'qualified', 'reversed', 'blocked')),
    attributed_at timestamptz not null default now(),
    signup_created_at timestamptz not null,
    qualified_at timestamptz,
    reversed_at timestamptz,
    risk_flags jsonb not null default '[]'::jsonb,
    constraint referral_attributions_no_self
        check (referrer_user_id <> referred_user_id)
);

create index if not exists idx_referral_attributions_referrer
    on public.referral_attributions (referrer_user_id, attributed_at desc);
create index if not exists idx_referral_attributions_status
    on public.referral_attributions (status, attributed_at desc);

alter table public.referral_attributions enable row level security;
revoke all on table public.referral_attributions from public, anon, authenticated;
grant select on table public.referral_attributions to authenticated;
grant all on table public.referral_attributions to service_role;

-- The referred user can only see that they were referred, never who.
drop policy if exists "referral_attributions_select_referrer" on public.referral_attributions;
create policy "referral_attributions_select_referrer"
    on public.referral_attributions
    for select
    to authenticated
    using (auth.uid() = referrer_user_id);

drop policy if exists "referral_attributions_select_admin" on public.referral_attributions;
create policy "referral_attributions_select_admin"
    on public.referral_attributions
    for select
    to authenticated
    using (public.is_mavly_admin());

-- ---------------------------------------------------------------------------
-- Rewards (at most one per referred account)
-- ---------------------------------------------------------------------------

create table if not exists public.referral_rewards (
    id uuid primary key default gen_random_uuid(),
    referred_user_id uuid not null unique references auth.users (id) on delete cascade,
    referrer_user_id uuid not null references auth.users (id) on delete cascade,
    referral_id uuid not null references public.referral_profiles (referral_id)
        on delete cascade,
    attribution_id uuid not null references public.referral_attributions (id)
        on delete restrict,
    credits numeric(24, 8) not null check (credits > 0),
    status text not null default 'granted'
        check (status in ('granted', 'reversed')),
    idempotency_key text not null unique,
    provider_payment_id text,
    provider_subscription_id text,
    grant_transaction_id uuid references public.credit_transactions (id)
        on delete set null,
    reversal_transaction_id uuid references public.credit_transactions (id)
        on delete set null,
    reversal_count integer not null default 0 check (reversal_count >= 0),
    -- How many credits the last reversal actually deducted. A refund can only
    -- remove credits that are still in the purchased pool, so a restore must
    -- return exactly this amount, never the original grant.
    reversed_credits numeric(24, 8) not null default 0
        check (reversed_credits >= 0),
    restore_count integer not null default 0 check (restore_count >= 0),
    granted_at timestamptz not null default now(),
    reversed_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    constraint referral_rewards_no_self
        check (referrer_user_id <> referred_user_id)
);

create index if not exists idx_referral_rewards_referrer
    on public.referral_rewards (referrer_user_id, granted_at desc);
create index if not exists idx_referral_rewards_status
    on public.referral_rewards (status, granted_at desc);

alter table public.referral_rewards enable row level security;
revoke all on table public.referral_rewards from public, anon, authenticated;
grant select on table public.referral_rewards to authenticated;
grant all on table public.referral_rewards to service_role;

drop policy if exists "referral_rewards_select_own" on public.referral_rewards;
create policy "referral_rewards_select_own"
    on public.referral_rewards
    for select
    to authenticated
    using (auth.uid() = referrer_user_id);

drop policy if exists "referral_rewards_select_admin" on public.referral_rewards;
create policy "referral_rewards_select_admin"
    on public.referral_rewards
    for select
    to authenticated
    using (public.is_mavly_admin());

drop trigger if exists trg_referral_rewards_updated_at on public.referral_rewards;
create trigger trg_referral_rewards_updated_at
    before update on public.referral_rewards
    for each row
    execute function public.set_mavly_billing_updated_at();

-- ---------------------------------------------------------------------------
-- Append-only audit trail for rejected / suspicious / qualified referrals
-- ---------------------------------------------------------------------------

create table if not exists public.referral_events (
    id uuid primary key default gen_random_uuid(),
    event_type text not null,
    severity text not null default 'info'
        check (severity in ('info', 'warning', 'high', 'critical')),
    referral_id uuid,
    referrer_user_id uuid references auth.users (id) on delete set null,
    referred_user_id uuid references auth.users (id) on delete set null,
    details jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
);

create index if not exists idx_referral_events_created
    on public.referral_events (created_at desc);
create index if not exists idx_referral_events_type
    on public.referral_events (event_type, created_at desc);
create index if not exists idx_referral_events_referred
    on public.referral_events (referred_user_id, created_at desc)
    where referred_user_id is not null;

alter table public.referral_events enable row level security;
revoke all on table public.referral_events from public, anon, authenticated;
grant select on table public.referral_events to authenticated;
grant all on table public.referral_events to service_role;

drop policy if exists "referral_events_select_admin" on public.referral_events;
create policy "referral_events_select_admin"
    on public.referral_events
    for select
    to authenticated
    using (public.is_mavly_admin());

create or replace function public.prevent_referral_event_mutation()
returns trigger
language plpgsql
as $$
begin
    raise exception 'referral_events is append-only'
        using errcode = '42501';
end;
$$;

drop trigger if exists trg_referral_events_immutable on public.referral_events;
create trigger trg_referral_events_immutable
    before update or delete on public.referral_events
    for each row
    execute function public.prevent_referral_event_mutation();

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function public.referral_mask_email(p_email text)
returns text
language sql
immutable
as $$
    select case
        when p_email is null or position('@' in p_email) = 0 then null
        else left(p_email, 1) || '***' || substring(p_email from position('@' in p_email))
    end;
$$;

revoke all on function public.referral_mask_email(text)
from public, anon, authenticated;
grant execute on function public.referral_mask_email(text) to service_role;

/** Creates the permanent referral identity on first use. */
create or replace function public.referral_ensure_profile(p_user_id uuid)
returns public.referral_profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.referral_profiles;
begin
    if p_user_id is null then
        raise exception 'a Mavly user id is required' using errcode = '22004';
    end if;

    insert into public.referral_profiles (user_id)
    values (p_user_id)
    on conflict (user_id) do nothing;

    select * into v_row
      from public.referral_profiles
     where user_id = p_user_id;

    return v_row;
end;
$$;

revoke all on function public.referral_ensure_profile(uuid)
from public, anon, authenticated;
grant execute on function public.referral_ensure_profile(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Slug management
-- ---------------------------------------------------------------------------

/**
 * Saves a new public slug for the caller.
 *
 * The previous slug is retired, not deleted: it keeps resolving to the same
 * person forever and can never be claimed by anyone else. Choosing one of your
 * own retired aliases simply re-activates it.
 */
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
        'api','admin','adminsh','auth','login','logout','signup','register',
        'dashboard','settings','billing','credits','credit','pricing','plans',
        'invite','invites','referral','referrals','ref','me','help','support',
        'docs','community','templates','template','workspace','workspaces',
        'projects','project','account','accounts','profile','terms','privacy',
        'cookies','legal','status','health','checkout','webhook','webhooks',
        'new','user','users','undefined','null','demo','sample','mavly','www',
        'app','static','assets','images','public'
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
     where slug = v_slug
     for update;

    if found and v_existing.user_id <> p_user_id then
        -- Including retired aliases: a slug is never reassigned.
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
        -- One of the caller's own retired aliases: re-activate that row so
        -- the slug history stays a single permanent record.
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

/**
 * Resolves a public slug (active or retired alias) to its permanent referral
 * identity. Safe to expose: it returns only what a click needs.
 */
create or replace function public.referral_resolve_slug(p_slug text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_slug text := lower(btrim(coalesce(p_slug, '')));
    v_row record;
begin
    if v_slug = '' then
        return jsonb_build_object('ok', false, 'error', 'UNKNOWN_REFERRAL');
    end if;

    select rl.slug, rl.referral_id, rl.user_id
      into v_row
      from public.referral_links rl
     where rl.slug = v_slug;

    if not found then
        return jsonb_build_object('ok', false, 'error', 'UNKNOWN_REFERRAL');
    end if;

    return jsonb_build_object(
        'ok', true,
        'slug', v_row.slug,
        'referralId', v_row.referral_id,
        'referrerUserId', v_row.user_id,
        'retired', not exists (
            select 1 from public.referral_links rl2
             where rl2.slug = v_slug and rl2.is_active
        )
    );
end;
$$;

revoke all on function public.referral_resolve_slug(text) from public;
grant execute on function public.referral_resolve_slug(text)
to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Click tracking
-- ---------------------------------------------------------------------------

/**
 * Records one server-observed click. Repeated calls from the same visitor
 * within 30 minutes return the same click id, so a refreshed page or a retried
 * request cannot inflate statistics.
 */
create or replace function public.referral_track_click(
    p_slug text,
    p_visitor_hash text,
    p_user_agent_family text,
    p_is_bot boolean,
    p_is_suspicious boolean,
    p_utm jsonb,
    p_landing_path text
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
        insert into public.referral_clicks (
            referral_id, referrer_user_id, slug, visitor_hash,
            user_agent_family, is_bot, is_suspicious, utm, landing_path
        ) values (
            v_referral_id, v_referrer, v_slug, p_visitor_hash,
            left(coalesce(p_user_agent_family, 'other'), 32),
            coalesce(p_is_bot, false),
            coalesce(p_is_suspicious, false),
            coalesce(p_utm, '{}'::jsonb),
            left(coalesce(p_landing_path, '/'), 300)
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
    text, text, text, boolean, boolean, jsonb, text
) from public;
grant execute on function public.referral_track_click(
    text, text, text, boolean, boolean, jsonb, text
) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Attribution claim
-- ---------------------------------------------------------------------------

/**
 * Claims first-touch attribution for a newly created account.
 *
 * Rejections are recorded as `blocked` attribution rows plus an audit event so
 * they can be reviewed, but the API never reveals the risk reason to the user.
 * A shared IP address is deliberately not considered: only a shared *device*
 * (the existing device-security signal) or a high-risk signup blocks a claim.
 */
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
    v_shared integer := 0;
    v_risk integer := 0;
    v_blocked boolean := false;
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

    -- A click must predate (or accompany) the account. This is what blocks
    -- retroactive attribution for an account that already existed.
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

    -- Existing device-security signals. A shared device with no granted
    -- exception is treated as a likely second account of the referrer.
    begin
        select count(*) into v_shared
          from public.mavly_device_accounts ra
          join public.mavly_device_accounts rb
            on rb.device_id = ra.device_id
          join public.mavly_devices d
            on d.id = ra.device_id
         where ra.user_id = v_referrer
           and rb.user_id = p_referred_user_id
           and ra.status = 'active'
           and rb.status = 'active'
           and d.exception_granted = false;
    exception
        when undefined_table then
            v_shared := 0;
    end;

    if v_shared > 0 then
        v_flags := v_flags || jsonb_build_array('SHARED_DEVICE');
        v_blocked := true;
    end if;

    begin
        select coalesce(max(risk_score), 0) into v_risk
          from public.mavly_signup_attempts
         where user_id = p_referred_user_id;
    exception
        when undefined_table then
            v_risk := 0;
    end;

    if v_risk >= 80 then
        v_flags := v_flags || jsonb_build_array('HIGH_RISK_SIGNUP');
        v_blocked := true;
    elsif v_risk >= 60 then
        v_flags := v_flags || jsonb_build_array('ELEVATED_RISK_SIGNUP');
    end if;

    insert into public.referral_attributions (
        referred_user_id, referrer_user_id, referral_id, click_id,
        status, signup_created_at, risk_flags, qualified_at
    ) values (
        p_referred_user_id, v_referrer, p_referral_id, p_click_id,
        case when v_blocked then 'blocked' else 'pending' end,
        v_user_created, v_flags, null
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
        case when v_blocked
            then 'attribution_blocked' else 'attribution_claimed' end,
        case when v_blocked then 'warning' else 'info' end,
        p_referral_id, v_referrer, p_referred_user_id,
        jsonb_build_object('clickId', p_click_id, 'riskFlags', v_flags)
    );

    return jsonb_build_object(
        'ok', true,
        'claimed', true,
        'status', v_attribution.status,
        'blocked', v_blocked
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
-- Exactly-once reward
-- ---------------------------------------------------------------------------

/**
 * Awards the referral bonus for a verified, successful, first subscription
 * payment.
 *
 * Everything below runs in one transaction: the reward row, the ledger row and
 * the account balance either all commit or all roll back. The caller can only
 * use a payment that is already stored in mavly_payments with status
 * `succeeded`; webhook arguments are never trusted for amount or ownership.
 */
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
    v_credits numeric := coalesce(p_credits, 100);
begin
    if p_referred_user_id is null or p_provider_payment_id is null then
        raise exception 'a referred user and payment id are required'
            using errcode = '22004';
    end if;
    if v_credits <= 0 or v_credits > 10000 then
        raise exception 'invalid referral reward amount' using errcode = '22023';
    end if;

    -- One lock per referred account serializes every qualification attempt,
    -- including concurrent webhook deliveries.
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
    if v_attribution.status in ('qualified', 'reversed') then
        return jsonb_build_object(
            'ok', true, 'awarded', false, 'reason', 'ALREADY_AWARDED'
        );
    end if;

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
    if v_payment.provider_subscription_id is null or v_payment.provider_subscription_id = '' then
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

    -- Only the first successful subscription payment ever qualifies. A renewal
    -- or an upgrade has an earlier successful payment, so it is never "first".
    select provider_payment_id into v_first_payment
      from public.mavly_payments
     where user_id = p_referred_user_id
       and status = 'succeeded'
       and plan is not null
     order by coalesce(paid_at, created_at) asc, created_at asc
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
        v_attribution.referral_id, v_attribution.id, v_credits, 'granted',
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
        mavly_credits, status, description, metadata
    ) values (
        v_attribution.referrer_user_id,
        'referral:reward:' || p_referred_user_id::text,
        'referral_reward',
        'purchased',
        v_credits,
        'settled',
        'Referral reward · first paid subscription',
        jsonb_build_object(
            'kind', 'referral_reward',
            'referredUserId', p_referred_user_id,
            'referredEmailMasked', (
                select public.referral_mask_email(u.email)
                  from auth.users u
                 where u.id = p_referred_user_id
            ),
            'providerPaymentId', p_provider_payment_id,
            'providerSubscriptionId', v_payment.provider_subscription_id,
            'plan', v_payment.plan
        )
    )
    on conflict (idempotency_key) do nothing;

    get diagnostics v_inserted = row_count;
    if not v_inserted then
        -- The reward row exists but the ledger row does not: never leave a
        -- half-applied reward behind.
        raise exception 'referral ledger row already exists without a reward'
            using errcode = '23505';
    end if;

    update public.user_credit_accounts
       set purchased_credits = purchased_credits + v_credits,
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
           qualified_at = now()
     where id = v_attribution.id;

    insert into public.referral_events (
        event_type, severity, referral_id, referrer_user_id,
        referred_user_id, details
    ) values (
        'reward_granted', 'info', v_attribution.referral_id,
        v_attribution.referrer_user_id, p_referred_user_id,
        jsonb_build_object(
            'credits', v_credits,
            'paymentId', p_provider_payment_id,
            'subscriptionId', v_payment.provider_subscription_id
        )
    );

    return jsonb_build_object(
        'ok', true,
        'awarded', true,
        'credits', v_credits,
        'referrerUserId', v_attribution.referrer_user_id
    );
end;
$$;

revoke all on function public.referral_award(uuid, text, numeric)
from public, anon, authenticated;
grant execute on function public.referral_award(uuid, text, numeric)
to service_role;

/**
 * Reverses a granted reward after a refund or a lost dispute.
 *
 * The ledger row is never edited. A compensating `referral_reversal` row is
 * appended and the balance is reduced by at most the purchased balance, so a
 * balance can never go negative. A shortfall is recorded in metadata.
 */
create or replace function public.referral_reverse_reward(
    p_referred_user_id uuid,
    p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_reward public.referral_rewards;
    v_account public.user_credit_accounts;
    v_applied numeric := 0;
    v_key text;
    v_tx uuid;
begin
    if p_referred_user_id is null then
        raise exception 'a referred user id is required' using errcode = '22004';
    end if;

    perform pg_advisory_xact_lock(
        hashtextextended('referral:reward:' || p_referred_user_id::text, 0)
    );

    select * into v_reward
      from public.referral_rewards
     where referred_user_id = p_referred_user_id
     for update;

    if not found or v_reward.status <> 'granted' then
        return jsonb_build_object('ok', true, 'reversed', false);
    end if;

    perform public.credit_engine_ensure_account(v_reward.referrer_user_id);
    select * into v_account
      from public.user_credit_accounts
     where user_id = v_reward.referrer_user_id
     for update;

    v_applied := least(v_reward.credits, greatest(v_account.purchased_credits, 0));
    v_key := 'referral:reversal:' || p_referred_user_id::text || ':' ||
        (v_reward.reversal_count + 1)::text;

    if v_applied > 0 then
        insert into public.credit_transactions (
            user_id, idempotency_key, transaction_type, credit_source,
            mavly_credits, status, description, metadata
        ) values (
            v_reward.referrer_user_id,
            v_key,
            'referral_reversal',
            'purchased',
            -v_applied,
            'settled',
            'Referral reward reversed',
            jsonb_build_object(
                'kind', 'referral_reversal',
                'referredUserId', p_referred_user_id,
                'reason', nullif(left(coalesce(p_reason, ''), 200), ''),
                'originalRewardCredits', v_reward.credits,
                'shortfallCredits', v_reward.credits - v_applied
            )
        )
        on conflict (idempotency_key) do nothing
        returning id into v_tx;

        if v_tx is null then
            -- This exact reversal was already written; do not touch the
            -- balance a second time.
            return jsonb_build_object('ok', true, 'reversed', false);
        end if;

        update public.user_credit_accounts
           set purchased_credits = purchased_credits - v_applied,
               updated_at = now()
         where user_id = v_reward.referrer_user_id;
    end if;

    update public.referral_rewards
       set status = 'reversed',
           reversed_at = now(),
           reversed_credits = v_applied,
           reversal_count = v_reward.reversal_count + 1,
           reversal_transaction_id = v_tx
     where id = v_reward.id;

    update public.referral_attributions
       set status = 'reversed',
           reversed_at = now()
     where referred_user_id = p_referred_user_id;

    insert into public.referral_events (
        event_type, severity, referral_id, referrer_user_id,
        referred_user_id, details
    ) values (
        'reward_reversed', 'warning', v_reward.referral_id,
        v_reward.referrer_user_id, p_referred_user_id,
        jsonb_build_object(
            'appliedCredits', v_applied,
            'reason', nullif(left(coalesce(p_reason, ''), 200), '')
        )
    );

    return jsonb_build_object(
        'ok', true,
        'reversed', true,
        'appliedCredits', v_applied
    );
end;
$$;

revoke all on function public.referral_reverse_reward(uuid, text)
from public, anon, authenticated;
grant execute on function public.referral_reverse_reward(uuid, text)
to service_role;

/**
 * Restores a reward when a dispute is won after a reversal. A new ledger row
 * is appended; nothing is edited.
 */
create or replace function public.referral_restore_reward(
    p_referred_user_id uuid,
    p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_reward public.referral_rewards;
    v_account public.user_credit_accounts;
    v_key text;
    v_tx uuid;
begin
    if p_referred_user_id is null then
        raise exception 'a referred user id is required' using errcode = '22004';
    end if;

    perform pg_advisory_xact_lock(
        hashtextextended('referral:reward:' || p_referred_user_id::text, 0)
    );

    select * into v_reward
      from public.referral_rewards
     where referred_user_id = p_referred_user_id
     for update;

    if not found or v_reward.status <> 'reversed' then
        return jsonb_build_object('ok', true, 'restored', false);
    end if;

    perform public.credit_engine_ensure_account(v_reward.referrer_user_id);
    select * into v_account
      from public.user_credit_accounts
     where user_id = v_reward.referrer_user_id
     for update;

    v_key := 'referral:restore:' || p_referred_user_id::text || ':' ||
        (v_reward.restore_count + 1)::text;

    v_tx := null;

    -- Only return what the reversal actually took. If the referrer had
    -- already spent the reward, the reversal was a no-op (shortfall) and a
    -- won dispute must not mint new credits.
    if v_reward.reversed_credits > 0 then
        insert into public.credit_transactions (
            user_id, idempotency_key, transaction_type, credit_source,
            mavly_credits, status, description, metadata
        ) values (
            v_reward.referrer_user_id,
            v_key,
            'referral_restore',
            'purchased',
            v_reward.reversed_credits,
            'settled',
            'Referral reward restored',
            jsonb_build_object(
                'kind', 'referral_restore',
                'referredUserId', p_referred_user_id,
                'restoredCredits', v_reward.reversed_credits,
                'reason', nullif(left(coalesce(p_reason, ''), 200), '')
            )
        )
        on conflict (idempotency_key) do nothing
        returning id into v_tx;

        if v_tx is null then
            return jsonb_build_object('ok', true, 'restored', false);
        end if;

        update public.user_credit_accounts
           set purchased_credits = purchased_credits + v_reward.reversed_credits,
               updated_at = now()
         where user_id = v_reward.referrer_user_id;
    end if;

    update public.referral_rewards
       set status = 'granted',
           reversed_at = null,
           reversed_credits = 0,
           restore_count = v_reward.restore_count + 1,
           grant_transaction_id = coalesce(v_tx, v_reward.grant_transaction_id)
     where id = v_reward.id;

    update public.referral_attributions
       set status = 'qualified',
           reversed_at = null
     where referred_user_id = p_referred_user_id;

    insert into public.referral_events (
        event_type, severity, referral_id, referrer_user_id,
        referred_user_id, details
    ) values (
        'reward_restored', 'info', v_reward.referral_id,
        v_reward.referrer_user_id, p_referred_user_id,
        jsonb_build_object(
            'credits', v_reward.reversed_credits,
            'reason', nullif(left(coalesce(p_reason, ''), 200), '')
        )
    );

    return jsonb_build_object(
        'ok', true,
        'restored', true,
        'credits', v_reward.reversed_credits
    );
end;
$$;

revoke all on function public.referral_restore_reward(uuid, text)
from public, anon, authenticated;
grant execute on function public.referral_restore_reward(uuid, text)
to service_role;

-- ---------------------------------------------------------------------------
-- Read models
-- ---------------------------------------------------------------------------

/** Dashboard payload: permanent id, current slug, aliases and counters. */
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
    v_earned numeric := 0;
    v_activity jsonb := '[]'::jsonb;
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

    -- Unique visitors: distinct non-bot visitor hashes, so a refresh or a
    -- second click from the same browser never inflates this counter.
    select count(distinct visitor_hash) into v_visitors
      from public.referral_clicks
     where referrer_user_id = p_user_id and is_bot = false;

    select
        count(*),
        count(*) filter (where status = 'pending'),
        count(*) filter (where status = 'qualified'),
        count(*) filter (where status = 'reversed')
      into v_signups, v_pending, v_qualified, v_reversed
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
            coalesce(r.credits, 0) as "credits"
          from public.referral_attributions a
          join auth.users u on u.id = a.referred_user_id
          left join public.referral_rewards r
            on r.referred_user_id = a.referred_user_id
         where a.referrer_user_id = p_user_id
           and a.status <> 'blocked'
         order by a.attributed_at desc
         limit 20
      ) activity;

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
            'creditsEarned', v_earned
        ),
        'activity', v_activity
    );
end;
$$;

revoke all on function public.referral_me(uuid)
from public, anon, authenticated;
grant execute on function public.referral_me(uuid) to authenticated, service_role;

/** Admin read model: one page of referral activity with both sides. */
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
            r.provider_payment_id as "paymentId"
          from public.referral_attributions a
          join auth.users ru on ru.id = a.referrer_user_id
          join auth.users uu on uu.id = a.referred_user_id
          left join public.referral_rewards r
            on r.referred_user_id = a.referred_user_id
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
