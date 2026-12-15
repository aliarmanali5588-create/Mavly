-- Mavly: permanent, non-expiring referral bonus bucket and final referral rules.
--
-- Apply after 023_provider_refunds.sql. Idempotent and safe to re-run.
--
-- Business rules enforced here:
--   * One referred account + one verified first paid subscription payment =
--     100 permanent credits for the referrer. Nothing else qualifies.
--   * The reward lives in its own `referral_credits` bucket. Subscription
--     resets, plan changes, cancellations, refunds and purchased-credit
--     adjustments never touch it.
--   * The reward is appended to `credit_transactions` with
--     transaction_type = 'referral_reward', credit_source = 'referral', and
--     expires_at = NULL.
--   * Automatic reversal is disabled. Referral bonuses are permanent once
--     awarded; any future reversal policy needs separate approval.
--   * Every profile gets a unique active referral code automatically.

begin;

do $$
begin
    if to_regclass('public.referral_profiles') is null
       or to_regclass('public.referral_rewards') is null then
        raise exception 'referral tables are missing. Apply 016_referrals.sql first.';
    end if;
    if to_regclass('public.user_credit_accounts') is null
       or to_regclass('public.credit_transactions') is null then
        raise exception 'credit engine tables are missing. Apply 013_credit_engine.sql first.';
    end if;
    if not exists (
        select 1
          from pg_attribute
         where attrelid = 'public.user_credit_accounts'::regclass
           and attname = 'admin_plan_credits'
           and not attisdropped
    ) then
        raise exception 'public.user_credit_accounts.admin_plan_credits is missing. Apply 017_admin_plan_assignments.sql first.';
    end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Dedicated non-expiring referral bucket
-- ---------------------------------------------------------------------------

alter table public.user_credit_accounts
    add column if not exists referral_credits numeric(24, 8) not null default 0
        check (referral_credits >= 0);

-- Move legacy referral balances out of the purchased bucket exactly once.
-- Old reward rows stay immutable with their original credit_source.
do $$
declare
    r record;
    v_move numeric(24, 8);
begin
    for r in
        select a.user_id,
               coalesce(sum(t.mavly_credits), 0) as net
          from public.user_credit_accounts a
          join public.credit_transactions t
            on t.user_id = a.user_id
         where t.transaction_type in (
                   'referral_reward',
                   'referral_reversal',
                   'referral_restore'
               )
           and t.credit_source = 'purchased'
           and t.status = 'settled'
           and a.referral_credits = 0
           and not exists (
               select 1
                 from public.credit_transactions n
                where n.user_id = a.user_id
                  and n.transaction_type = 'referral_reward'
                  and n.credit_source = 'referral'
           )
         group by a.user_id
    loop
        select least(greatest(r.net, 0), a.purchased_credits)
          into v_move
          from public.user_credit_accounts a
         where a.user_id = r.user_id;

        if coalesce(v_move, 0) > 0 then
            update public.user_credit_accounts
               set purchased_credits = purchased_credits - v_move,
                   referral_credits = referral_credits + v_move,
                   updated_at = now()
             where user_id = r.user_id;
        end if;
    end loop;
end $$;

-- Available credits always include the permanent referral bucket.
do $$
begin
    if not exists (
        select 1
          from pg_attribute a
          join pg_attrdef d
            on d.adrelid = a.attrelid
           and d.adnum = a.attnum
         where a.attrelid = 'public.user_credit_accounts'::regclass
           and a.attname = 'total_available_credits'
           and pg_get_expr(d.adbin, d.adrelid) like '%referral_credits%'
    ) then
        alter table public.user_credit_accounts
            drop column if exists total_available_credits;
        alter table public.user_credit_accounts
            add column total_available_credits numeric(24, 8)
            generated always as (
                subscription_credits + admin_plan_credits
                + purchased_credits + referral_credits - reserved_credits
            ) stored;
    end if;
end $$;

-- Suggested ledger attribute: permanent rows keep expires_at NULL.
alter table public.credit_transactions
    add column if not exists expires_at timestamptz;

-- One qualifying provider payment can only ever back one reward.
create unique index if not exists uidx_referral_rewards_provider_payment
    on public.referral_rewards (provider_payment_id)
    where provider_payment_id is not null;

-- ---------------------------------------------------------------------------
-- 2. Automatic unique referral code for every user
-- ---------------------------------------------------------------------------

create or replace function public.referral_ensure_default_link(p_user_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_existing text;
    v_slug text;
    v_inserted boolean := false;
    v_attempt integer := 0;
begin
    if p_user_id is null then
        raise exception 'a Mavly user id is required' using errcode = '22004';
    end if;

    select slug into v_existing
      from public.referral_links
     where user_id = p_user_id
       and is_active
     limit 1;
    if v_existing is not null then
        return v_existing;
    end if;

    loop
        v_attempt := v_attempt + 1;
        v_slug := 'mavly-' ||
            substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);

        begin
            insert into public.referral_links (
                user_id, referral_id, slug, is_active
            )
            select p_user_id, rp.referral_id, v_slug, true
              from public.referral_profiles rp
             where rp.user_id = p_user_id
            on conflict do nothing;

            get diagnostics v_inserted = row_count;
        exception
            when unique_violation then
                v_inserted := false;
        end;

        if v_inserted then
            return v_slug;
        end if;

        -- Another concurrent call may have created the active link first.
        select slug into v_existing
          from public.referral_links
         where user_id = p_user_id
           and is_active
         limit 1;
        if v_existing is not null then
            return v_existing;
        end if;

        if v_attempt >= 20 then
            raise exception 'could not allocate a unique referral code'
                using errcode = '23505';
        end if;
    end loop;
end;
$$;

revoke all on function public.referral_ensure_default_link(uuid)
from public, anon, authenticated;
grant execute on function public.referral_ensure_default_link(uuid)
to service_role;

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

    perform public.referral_ensure_default_link(p_user_id);

    select * into v_row
      from public.referral_profiles
     where user_id = p_user_id;

    return v_row;
end;
$$;

revoke all on function public.referral_ensure_profile(uuid)
from public, anon, authenticated;
grant execute on function public.referral_ensure_profile(uuid)
to service_role;

-- Backfill a permanent active link for every existing profile.
do $$
declare
    r record;
begin
    for r in select user_id from public.referral_profiles loop
        perform public.referral_ensure_default_link(r.user_id);
    end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Fixed 100-credit, exactly-once award into the referral bucket
-- ---------------------------------------------------------------------------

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
    v_credits numeric(24, 8) := 100;
begin
    if p_referred_user_id is null or p_provider_payment_id is null then
        raise exception 'a referred user and payment id are required'
            using errcode = '22004';
    end if;
    if p_credits is not null and p_credits <> 100 then
        raise exception 'referral reward must be exactly 100 credits'
            using errcode = '22023';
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

    -- Only the first successful subscription payment can qualify. Renewals,
    -- upgrades, downgrades and later purchases have an earlier payment.
    select provider_payment_id into v_first_payment
      from public.mavly_payments
     where user_id = p_referred_user_id
       and status = 'succeeded'
       and plan is not null
       and provider_subscription_id is not null
       and provider_subscription_id <> ''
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
        -- The reward row exists but the ledger row does not: never leave a
        -- half-applied reward behind.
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
           qualified_at = now()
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
            'subscriptionId', v_payment.provider_subscription_id
        )
    );

    return jsonb_build_object(
        'ok', true,
        'awarded', true,
        'credits', 100,
        'referrerUserId', v_attribution.referrer_user_id
    );
end;
$$;

revoke all on function public.referral_award(uuid, text, numeric)
from public, anon, authenticated;
grant execute on function public.referral_award(uuid, text, numeric)
to service_role;

-- ---------------------------------------------------------------------------
-- 4. No automatic clawback
-- ---------------------------------------------------------------------------

-- Referral bonuses are permanent. These signatures stay callable by the
-- service role so an older deployment cannot fail, but they never move a
-- balance and never change a reward or attribution.
create or replace function public.referral_reverse_reward(
    p_referred_user_id uuid,
    p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
    return jsonb_build_object(
        'ok', true,
        'reversed', false,
        'reason', 'REFERRAL_BONUS_IS_PERMANENT'
    );
end;
$$;

revoke all on function public.referral_reverse_reward(uuid, text)
from public, anon, authenticated;
grant execute on function public.referral_reverse_reward(uuid, text)
to service_role;

create or replace function public.referral_restore_reward(
    p_referred_user_id uuid,
    p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
    return jsonb_build_object(
        'ok', true,
        'restored', false,
        'reason', 'NO_REVERSAL_APPLIED'
    );
end;
$$;

revoke all on function public.referral_restore_reward(uuid, text)
from public, anon, authenticated;
grant execute on function public.referral_restore_reward(uuid, text)
to service_role;

-- ---------------------------------------------------------------------------
-- 5. Credit engine reads and settlement include the referral bucket
-- ---------------------------------------------------------------------------

create or replace function public.credit_engine_account(p_user_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_row public.user_credit_accounts;
begin
    if p_user_id is null then
        raise exception 'a Mavly user id is required' using errcode = '22004';
    end if;

    select * into v_row
      from public.user_credit_accounts
     where user_id = p_user_id;

    if v_row.user_id is null then
        return jsonb_build_object(
            'subscriptionCredits', 0,
            'adminPlanCredits', 0,
            'purchasedCredits', 0,
            'referralCredits', 0,
            'reservedCredits', 0,
            'totalAvailableCredits', 0,
            'currency', 'CREDITS'
        );
    end if;

    return jsonb_build_object(
        'subscriptionCredits', v_row.subscription_credits,
        'adminPlanCredits', v_row.admin_plan_credits,
        'purchasedCredits', v_row.purchased_credits,
        'referralCredits', v_row.referral_credits,
        'reservedCredits', v_row.reserved_credits,
        'totalAvailableCredits', v_row.total_available_credits,
        'currency', v_row.currency,
        'updatedAt', v_row.updated_at
    );
end;
$$;

revoke all on function public.credit_engine_account(uuid)
from public, anon, authenticated;
grant execute on function public.credit_engine_account(uuid)
to service_role;

-- Consumption order: subscription, admin plan, purchased, then permanent
-- referral credits. A charge records exactly which buckets it consumed.
create or replace function public.credit_engine_settle(
    p_user_id uuid,
    p_settlement_key text,
    p_reservation_key text,
    p_transaction_type text,
    p_event_type text,
    p_event_key text,
    p_totalum_credits numeric,
    p_mavly_credits numeric,
    p_conversion_rate numeric,
    p_project_id text,
    p_totalum_project_id text,
    p_totalum_run_id text,
    p_operation_id text,
    p_source_endpoint text,
    p_description text,
    p_metadata jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_account public.user_credit_accounts;
    v_reserved numeric(24, 8) := 0;
    v_charge numeric(24, 8);
    v_unbilled numeric(24, 8) := 0;
    v_available_after numeric(24, 8);
    v_sub_used numeric(24, 8);
    v_admin_plan_used numeric(24, 8);
    v_purch_used numeric(24, 8);
    v_referral_used numeric(24, 8);
    v_source text;
    v_inserted boolean := false;
begin
    if p_user_id is null then
        raise exception 'a Mavly user id is required' using errcode = '22004';
    end if;
    if p_mavly_credits is null or p_mavly_credits < 0 then
        raise exception 'settlement amount must not be negative' using errcode = '22023';
    end if;
    if p_transaction_type not in (
        'actual_usage', 'fixed_action_usage', 'infrastructure_usage'
    ) then
        raise exception 'invalid settlement transaction type' using errcode = '22023';
    end if;
    if p_settlement_key is null or length(trim(p_settlement_key)) = 0 then
        raise exception 'a settlement key is required' using errcode = '22023';
    end if;

    perform public.credit_engine_ensure_account(p_user_id);

    if exists (
        select 1 from public.credit_transactions
         where idempotency_key = p_settlement_key
    ) then
        return jsonb_build_object(
            'ok', true, 'duplicate', true, 'charged', 0
        );
    end if;

    if p_reservation_key is not null then
        select coalesce(-t.mavly_credits, 0)
          into v_reserved
          from public.credit_transactions t
         where t.idempotency_key = p_reservation_key
           and t.user_id = p_user_id
           and t.transaction_type = 'reservation';
        v_reserved := coalesce(v_reserved, 0);
    end if;

    select * into v_account
      from public.user_credit_accounts
     where user_id = p_user_id
       for update;

    v_available_after :=
        v_account.subscription_credits
        + v_account.admin_plan_credits
        + v_account.purchased_credits
        + v_account.referral_credits
        - greatest(v_account.reserved_credits - v_reserved, 0);
    v_charge := least(p_mavly_credits, v_available_after);
    if v_charge < 0 then
        v_charge := 0;
    end if;
    v_unbilled := p_mavly_credits - v_charge;

    v_sub_used := least(v_account.subscription_credits, v_charge);
    v_admin_plan_used := least(
        v_account.admin_plan_credits,
        greatest(v_charge - v_sub_used, 0)
    );
    v_purch_used := least(
        v_account.purchased_credits,
        greatest(v_charge - v_sub_used - v_admin_plan_used, 0)
    );
    v_referral_used := least(
        v_account.referral_credits,
        greatest(v_charge - v_sub_used - v_admin_plan_used - v_purch_used, 0)
    );

    if v_charge = 0 then
        v_source := 'none';
    elsif v_sub_used > 0 and v_admin_plan_used = 0
          and v_purch_used = 0 and v_referral_used = 0 then
        v_source := 'subscription';
    elsif v_admin_plan_used > 0 and v_sub_used = 0
          and v_purch_used = 0 and v_referral_used = 0 then
        v_source := 'admin_plan';
    elsif v_purch_used > 0 and v_sub_used = 0
          and v_admin_plan_used = 0 and v_referral_used = 0 then
        v_source := 'purchased';
    elsif v_referral_used > 0 and v_sub_used = 0
          and v_admin_plan_used = 0 and v_purch_used = 0 then
        v_source := 'referral';
    else
        v_source := 'mixed';
    end if;

    update public.user_credit_accounts
       set subscription_credits = subscription_credits - v_sub_used,
           admin_plan_credits = admin_plan_credits - v_admin_plan_used,
           purchased_credits = purchased_credits - v_purch_used,
           referral_credits = referral_credits - v_referral_used,
           reserved_credits = greatest(reserved_credits - v_reserved, 0),
           updated_at = now()
     where user_id = p_user_id;

    insert into public.credit_transactions (
        user_id, project_id, totalum_project_id, totalum_run_id,
        operation_id, idempotency_key, transaction_type, credit_source,
        mavly_credits, totalum_credits, conversion_rate, status,
        description, metadata
    ) values (
        p_user_id, p_project_id, p_totalum_project_id, p_totalum_run_id,
        p_operation_id, p_settlement_key, p_transaction_type, v_source,
        -v_charge, p_totalum_credits, p_conversion_rate, 'settled',
        p_description,
        coalesce(p_metadata, '{}'::jsonb) || jsonb_build_object(
            'unbilledCredits', v_unbilled,
            'subscriptionUsed', v_sub_used,
            'adminPlanUsed', v_admin_plan_used,
            'purchasedUsed', v_purch_used,
            'referralUsed', v_referral_used,
            'reservedReleased', v_reserved
        )
    )
    on conflict (idempotency_key) do nothing;

    get diagnostics v_inserted = row_count;
    if not v_inserted then
        return jsonb_build_object('ok', true, 'duplicate', true, 'charged', 0);
    end if;

    if v_reserved > 0 then
        insert into public.credit_transactions (
            user_id, project_id, totalum_project_id, totalum_run_id,
            operation_id, idempotency_key, transaction_type, credit_source,
            mavly_credits, status, description, metadata
        ) values (
            p_user_id, p_project_id, p_totalum_project_id, p_totalum_run_id,
            p_operation_id, p_settlement_key || ':release', 'reservation_release',
            'none', v_reserved, 'settled', 'Unused reservation released',
            jsonb_build_object('reservationKey', p_reservation_key)
        )
        on conflict (idempotency_key) do nothing;
    end if;

    if p_event_key is not null then
        insert into public.credit_usage_events (
            user_id, project_id, totalum_project_id, run_id, operation_id,
            event_type, totalum_credits, mavly_credits, source_endpoint,
            source_payload, idempotency_key, reconciliation_status,
            occurred_at
        ) values (
            p_user_id, p_project_id, p_totalum_project_id, p_totalum_run_id,
            p_operation_id, coalesce(p_event_type, 'generation'),
            p_totalum_credits, v_charge, p_source_endpoint,
            coalesce(p_metadata, '{}'::jsonb), p_event_key, 'settled', now()
        )
        on conflict (idempotency_key) do update
            set totalum_credits = excluded.totalum_credits,
                mavly_credits = excluded.mavly_credits,
                reconciliation_status = 'settled',
                source_payload = excluded.source_payload;
    end if;

    return jsonb_build_object(
        'ok', true,
        'duplicate', false,
        'charged', v_charge,
        'unbilled', v_unbilled,
        'subscriptionUsed', v_sub_used,
        'adminPlanUsed', v_admin_plan_used,
        'purchasedUsed', v_purch_used,
        'referralUsed', v_referral_used,
        'reservedReleased', v_reserved
    );
end;
$$;

revoke all on function public.credit_engine_settle(
    uuid, text, text, text, text, text, numeric, numeric, numeric,
    text, text, text, text, text, text, jsonb
) from public, anon, authenticated;
grant execute on function public.credit_engine_settle(
    uuid, text, text, text, text, text, numeric, numeric, numeric,
    text, text, text, text, text, text, jsonb
) to service_role;

-- ---------------------------------------------------------------------------
-- 6. Dashboard read model with reward history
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

    select coalesce(jsonb_agg(row_to_json(rewards) order by rewards."grantedAt" desc), '[]'::jsonb)
      into v_rewards
      from (
        select
            r.id,
            r.credits,
            r.status,
            r.granted_at as "grantedAt",
            r.provider_payment_id as "paymentId",
            public.referral_mask_email(u.email) as "referredEmailMasked"
          from public.referral_rewards r
          join auth.users u on u.id = r.referred_user_id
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

commit;
