-- Mavly: administrator plan assignments, assignment history, administrative
-- credit source, and the credit_engine_account read grant.
--
-- Apply after 016_referrals.sql.
--
-- This migration never invents a payment. An administrator assignment is its
-- own record and is reported as `admin_grant`; it never writes a Dodo
-- subscription id, a payment id, or a paid status.

begin;

do $$
begin
    if to_regclass('public.plan_entitlement_limits') is null then
        raise exception
            'public.plan_entitlement_limits is missing. Apply 015_entitlements.sql first.';
    end if;
    if to_regclass('public.user_credit_accounts') is null then
        raise exception
            'public.user_credit_accounts is missing. Apply 013_credit_engine.sql first.';
    end if;
    if to_regclass('public.credit_transactions') is null then
        raise exception
            'public.credit_transactions is missing. Apply 013_credit_engine.sql first.';
    end if;
end
$$;

-- Free may have an administrator-configured monthly usage allowance. No
-- default is inserted: an absent row means zero.
alter table public.plan_entitlement_limits
    drop constraint if exists plan_entitlement_limits_plan_key_check;
alter table public.plan_entitlement_limits
    add constraint plan_entitlement_limits_plan_key_check
    check (plan_key in ('free', 'starter', 'pro', 'agency'));

insert into public.plan_entitlement_limits (plan_key, resource, limit_value)
values
    ('starter', 'monthly_usage_credits', 100),
    ('pro', 'monthly_usage_credits', 150),
    ('agency', 'monthly_usage_credits', 260)
on conflict (plan_key, resource) do update
    set limit_value = excluded.limit_value,
        updated_by = null,
        updated_at = now();

-- Keep administrator plan credits in the existing account row so they can be
-- expired by credit period without touching paid, purchased, or referral funds.
alter table public.user_credit_accounts
    add column if not exists admin_plan_credits numeric(24, 8) not null default 0
        check (admin_plan_credits >= 0),
    add column if not exists admin_plan_period_start date;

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
           and pg_get_expr(d.adbin, d.adrelid) like '%admin_plan_credits%'
    ) then
        alter table public.user_credit_accounts
            drop column total_available_credits;
        alter table public.user_credit_accounts
            add column total_available_credits numeric(24, 8)
            generated always as (
                subscription_credits + admin_plan_credits
                + purchased_credits - reserved_credits
            ) stored;
    end if;
end
$$;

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
            'reservedCredits', 0,
            'totalAvailableCredits', 0,
            'currency', 'CREDITS'
        );
    end if;

    return jsonb_build_object(
        'subscriptionCredits', v_row.subscription_credits,
        'adminPlanCredits', v_row.admin_plan_credits,
        'purchasedCredits', v_row.purchased_credits,
        'reservedCredits', v_row.reserved_credits,
        'totalAvailableCredits', v_row.total_available_credits,
        'currency', v_row.currency,
        'updatedAt', v_row.updated_at
    );
end;
$$;

revoke all on function public.credit_engine_account(uuid)
from public, anon, authenticated;
grant execute on function public.credit_engine_account(uuid) to service_role;

-- Consume the new administrative allowance bucket through the existing
-- settlement path, preserving its source in the immutable usage ledger.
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
    v_purch_used := v_charge - v_sub_used - v_admin_plan_used;

    if v_charge = 0 then
        v_source := 'none';
    elsif v_sub_used > 0 and v_admin_plan_used = 0 and v_purch_used = 0 then
        v_source := 'subscription';
    elsif v_admin_plan_used > 0 and v_sub_used = 0 and v_purch_used = 0 then
        v_source := 'admin_plan';
    elsif v_purch_used > 0 and v_sub_used = 0 and v_admin_plan_used = 0 then
        v_source := 'purchased';
    else
        v_source := 'mixed';
    end if;

    update public.user_credit_accounts
       set subscription_credits = subscription_credits - v_sub_used,
           admin_plan_credits = admin_plan_credits - v_admin_plan_used,
           purchased_credits = purchased_credits - v_purch_used,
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

create or replace function public.credit_engine_grant(
    p_user_id uuid,
    p_source text,
    p_amount numeric,
    p_idempotency_key text,
    p_description text,
    p_metadata jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_inserted boolean := false;
begin
    if p_user_id is null then
        raise exception 'a Mavly user id is required' using errcode = '22004';
    end if;
    if p_source not in ('subscription', 'purchased') then
        raise exception 'invalid credit source' using errcode = '22023';
    end if;
    if p_amount is null or p_amount <= 0 then
        raise exception 'grant amount must be positive' using errcode = '22023';
    end if;
    if p_idempotency_key is null or length(trim(p_idempotency_key)) = 0 then
        raise exception 'an idempotency key is required' using errcode = '22023';
    end if;

    perform pg_advisory_xact_lock(
        hashtext('mavly_plan_allowance:' || p_user_id::text)
    );
    perform public.credit_engine_ensure_account(p_user_id);

    insert into public.credit_transactions (
        user_id, idempotency_key, transaction_type, credit_source,
        mavly_credits, status, description, metadata
    ) values (
        p_user_id,
        p_idempotency_key,
        case when p_source = 'subscription'
            then 'subscription_grant' else 'recharge_purchase' end,
        p_source,
        p_amount,
        'settled',
        p_description,
        coalesce(p_metadata, '{}'::jsonb)
    )
    on conflict (idempotency_key) do nothing;

    get diagnostics v_inserted = row_count;
    if not v_inserted then
        return jsonb_build_object('ok', true, 'granted', false, 'duplicate', true);
    end if;

    if p_source = 'subscription' then
        update public.user_credit_accounts
           set subscription_credits = subscription_credits + p_amount,
               updated_at = now()
         where user_id = p_user_id;
    else
        update public.user_credit_accounts
           set purchased_credits = purchased_credits + p_amount,
               updated_at = now()
         where user_id = p_user_id;
    end if;

    return jsonb_build_object('ok', true, 'granted', true, 'duplicate', false);
end;
$$;

revoke all on function public.credit_engine_grant(uuid, text, numeric, text, text, jsonb)
from public, anon, authenticated;
grant execute on function public.credit_engine_grant(uuid, text, numeric, text, text, jsonb)
to service_role;

-- ---------------------------------------------------------------------------
-- Administrative plan assignments
-- ---------------------------------------------------------------------------

create table if not exists public.admin_plan_assignments (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade,
    plan_key text not null
        check (plan_key in ('free', 'starter', 'pro', 'agency', 'custom')),
    status text not null default 'active'
        check (status in ('active', 'revoked', 'expired')),
    starts_at timestamptz not null default timezone('utc', now()),
    expires_at timestamptz,
    custom_features text[] not null default '{}',
    custom_credit_allocation numeric(24, 8),
    custom_limits jsonb not null default '{}'::jsonb,
    reason text not null default '',
    assigned_by uuid not null references auth.users (id) on delete restrict,
    idempotency_key text not null unique,
    created_at timestamptz not null default timezone('utc', now()),
    updated_at timestamptz not null default timezone('utc', now()),
    constraint admin_plan_assignments_expiry_after_start
        check (expires_at is null or expires_at > starts_at)
);

alter table public.admin_plan_assignments
    drop constraint if exists admin_plan_assignments_status_check;
alter table public.admin_plan_assignments
    add constraint admin_plan_assignments_status_check
    check (status in ('active', 'revoked', 'expired'));

create index if not exists idx_admin_plan_assignments_user
    on public.admin_plan_assignments (user_id, created_at desc);
create index if not exists idx_admin_plan_assignments_active
    on public.admin_plan_assignments (user_id, status, expires_at);

alter table public.admin_plan_assignments
    add column if not exists duration_days integer
        check (duration_days is null or duration_days in (7, 30, 90));

alter table public.admin_plan_assignments enable row level security;
revoke all on table public.admin_plan_assignments from public, anon, authenticated;
grant select on table public.admin_plan_assignments to authenticated;
grant all on table public.admin_plan_assignments to service_role;

drop policy if exists "admin_plan_assignments_select_own"
    on public.admin_plan_assignments;
create policy "admin_plan_assignments_select_own"
    on public.admin_plan_assignments
    for select
    to authenticated
    using (auth.uid() = user_id or public.is_mavly_admin());

-- ---------------------------------------------------------------------------
-- Permanent assignment history (append-only)
-- ---------------------------------------------------------------------------

create table if not exists public.admin_plan_assignment_history (
    id uuid primary key default gen_random_uuid(),
    assignment_id uuid not null references public.admin_plan_assignments (id) on delete cascade,
    user_id uuid not null references auth.users (id) on delete cascade,
    previous_plan text,
    new_plan text not null,
    previous_source text,
    new_source text not null,
    previous_limits jsonb not null default '{}'::jsonb,
    new_limits jsonb not null default '{}'::jsonb,
    previous_allowance numeric(24, 8),
    new_allowance numeric(24, 8),
    reason text not null default '',
    actor_id uuid not null references auth.users (id) on delete restrict,
    created_at timestamptz not null default timezone('utc', now())
);

create index if not exists idx_admin_plan_history_user
    on public.admin_plan_assignment_history (user_id, created_at desc);

alter table public.admin_plan_assignment_history
    add column if not exists credit_period_start date,
    add column if not exists credit_consumed numeric(24, 8),
    add column if not exists credit_delta numeric(24, 8),
    add column if not exists target_allowance numeric(24, 8);

alter table public.admin_plan_assignment_history enable row level security;
revoke all on table public.admin_plan_assignment_history from public, anon, authenticated;
grant select on table public.admin_plan_assignment_history to authenticated;
grant all on table public.admin_plan_assignment_history to service_role;

drop policy if exists "admin_plan_history_select_own"
    on public.admin_plan_assignment_history;
create policy "admin_plan_history_select_own"
    on public.admin_plan_assignment_history
    for select
    to authenticated
    using (auth.uid() = user_id or public.is_mavly_admin());

create or replace function public.prevent_admin_plan_history_mutation()
returns trigger
language plpgsql
as $$
begin
    raise exception
        'admin_plan_assignment_history is append-only'
        using errcode = '42501';
end;
$$;

drop trigger if exists trg_admin_plan_history_immutable
    on public.admin_plan_assignment_history;
create trigger trg_admin_plan_history_immutable
    before update or delete on public.admin_plan_assignment_history
    for each row
    execute function public.prevent_admin_plan_history_mutation();

alter table public.entitlement_audit_log
    add column if not exists idempotency_key text;
drop index if exists public.idx_entitlement_audit_idempotency;
create unique index idx_entitlement_audit_idempotency
    on public.entitlement_audit_log (idempotency_key);

-- ---------------------------------------------------------------------------
-- Administrative credit source
-- ---------------------------------------------------------------------------
-- The ledger already separates `subscription` (paid allowance) from
-- `purchased` (recharge). An administrator plan allowance is a third,
-- distinguishable category so it can never be mistaken for a paid grant or
-- expire with an unrelated Dodo reset.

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
        'admin_plan_grant',
        'admin_plan_adjustment',
        'credit_correction',
        'referral_reward',
        'referral_reversal',
        'referral_restore'
    ));

alter table public.credit_transactions
    add column if not exists credit_period_start date;
create index if not exists idx_credit_transactions_plan_period
    on public.credit_transactions (user_id, credit_period_start)
    where credit_period_start is not null;

alter table public.credit_transactions
    drop constraint if exists credit_transactions_credit_source_check;
alter table public.credit_transactions
    add constraint credit_transactions_credit_source_check
    check (credit_source in (
        'subscription',
        'purchased',
        'admin_plan',
        'referral',
        'mixed',
        'none'
    ));

-- ---------------------------------------------------------------------------
-- Exactly-once plan-period allowance
-- ---------------------------------------------------------------------------
-- Recomputes the plan-allowance bucket for one user and period. The delta is
-- applied as a single ledger row with a stable idempotency key, so a repeated
-- assignment or a concurrent retry cannot double-grant. Purchased and referral
-- credits are never touched.

create or replace function public.admin_plan_reconcile_allowance(
    p_user_id uuid,
    p_delta numeric,
    p_idempotency_key text,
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
    v_applied numeric(24, 8);
    v_existing text;
    v_period_start date := nullif(p_metadata->>'periodStart', '')::date;
    v_expired numeric(24, 8) := 0;
    v_expired_period date;
begin
    if p_user_id is null then
        raise exception 'a Mavly user id is required' using errcode = '22004';
    end if;
    if p_idempotency_key is null or length(p_idempotency_key) = 0 then
        raise exception 'an idempotency key is required' using errcode = '22004';
    end if;
    if p_delta is null then
        raise exception 'a plan allowance delta is required' using errcode = '22004';
    end if;

    perform pg_advisory_xact_lock(
        hashtext('mavly_plan_allowance:' || p_user_id::text)
    );

    select idempotency_key into v_existing
      from public.credit_transactions
     where idempotency_key = p_idempotency_key;

    if v_existing is not null then
        return jsonb_build_object(
            'ok', true, 'granted', false, 'duplicate', true,
            'applied', 0
        );
    end if;

    insert into public.user_credit_accounts (user_id)
    values (p_user_id)
    on conflict (user_id) do nothing;

    select * into v_account
      from public.user_credit_accounts
     where user_id = p_user_id
       for update;

    if v_period_start is not null
       and v_account.admin_plan_period_start is distinct from v_period_start then
        v_expired := v_account.admin_plan_credits;
        v_expired_period := v_account.admin_plan_period_start;
        update public.user_credit_accounts
           set admin_plan_credits = 0,
               admin_plan_period_start = v_period_start,
               updated_at = now()
         where user_id = p_user_id;
        v_account.admin_plan_credits := 0;
        v_account.admin_plan_period_start := v_period_start;

        if v_expired > 0 then
            insert into public.credit_transactions (
                user_id, transaction_type, credit_source, mavly_credits,
                credit_period_start, status, description, metadata, idempotency_key
            ) values (
                p_user_id, 'admin_plan_adjustment', 'admin_plan', -v_expired,
                v_expired_period, 'settled',
                'Expired prior-period administrative plan allowance',
                coalesce(p_metadata, '{}'::jsonb) || jsonb_build_object(
                    'expiredPeriodStart', v_expired_period,
                    'expiredAmount', v_expired
                ),
                p_idempotency_key || ':expiry'
            );
        end if;
    end if;

    if p_delta = 0 then
        return jsonb_build_object(
            'ok', true, 'granted', false, 'duplicate', false, 'applied', 0
        );
    end if;

    if p_delta > 0 then
        v_applied := p_delta;
        update public.user_credit_accounts
           set admin_plan_credits = admin_plan_credits + v_applied,
               admin_plan_period_start = coalesce(v_period_start, admin_plan_period_start),
               updated_at = now()
         where user_id = p_user_id;
    else
        -- Reconciliation removes administrative plan funds first, then paid
        -- subscription allowance if the old plan grant predates this bucket.
        -- Purchased and referral credits are never used to cover a shortfall.
        if abs(p_delta) >
           v_account.admin_plan_credits + v_account.subscription_credits then
            raise exception 'insufficient plan credits for reconciliation'
                using errcode = '23514';
        end if;
        v_applied := p_delta;
        update public.user_credit_accounts
           set admin_plan_credits =
                 admin_plan_credits - least(admin_plan_credits, abs(v_applied)),
               subscription_credits = subscription_credits
                 - greatest(abs(v_applied) - admin_plan_credits, 0),
               admin_plan_period_start = coalesce(v_period_start, admin_plan_period_start),
               updated_at = now()
         where user_id = p_user_id;
    end if;

    insert into public.credit_transactions (
        user_id, transaction_type, credit_source, mavly_credits,
        credit_period_start, status, description, metadata, idempotency_key
    ) values (
        p_user_id,
        case when p_delta > 0 then 'admin_plan_grant' else 'admin_plan_adjustment' end,
        'admin_plan',
        v_applied,
        nullif(p_metadata->>'periodStart', '')::date,
        'settled',
        p_description,
        coalesce(p_metadata, '{}'::jsonb),
        p_idempotency_key
    );

    return jsonb_build_object(
        'ok', true, 'granted', v_applied <> 0, 'duplicate', false,
        'applied', v_applied
    );
end;
$$;

revoke all on function
    public.admin_plan_reconcile_allowance(uuid, numeric, text, text, jsonb)
    from public, anon, authenticated;
grant execute on function
    public.admin_plan_reconcile_allowance(uuid, numeric, text, text, jsonb)
    to service_role;

create or replace function public.admin_plan_period_totals(
    p_user_id uuid,
    p_period_start date
)
returns table (granted numeric, consumed numeric)
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_period_end date := (p_period_start + interval '1 month')::date;
begin
    if p_user_id is null or p_period_start is null then
        raise exception 'user and credit period are required'
            using errcode = '22004';
    end if;

    if exists (
        select 1
          from public.credit_transactions t
         where t.user_id = p_user_id
           and t.transaction_type in (
               'actual_usage', 'fixed_action_usage', 'infrastructure_usage'
           )
           and t.status = 'settled'
           and t.created_at >= p_period_start::timestamptz
           and t.created_at < v_period_end::timestamptz
           and t.credit_source = 'mixed'
           and not (
               t.metadata ? 'subscriptionUsed'
               or t.metadata ? 'adminPlanUsed'
           )
    ) then
        raise exception 'mixed credit usage has no source breakdown'
            using errcode = '22023';
    end if;

    select coalesce(sum(t.mavly_credits), 0)
      into granted
      from public.credit_transactions t
     where t.user_id = p_user_id
       and coalesce(
           t.credit_period_start,
           date_trunc('month', t.created_at at time zone 'UTC')::date
       ) = p_period_start
       and (
           t.transaction_type = 'subscription_grant'
           or (
               t.transaction_type in (
                   'admin_plan_grant', 'admin_plan_adjustment'
               )
               and t.credit_source = 'admin_plan'
           )
       );

    select coalesce(sum(
        case
            when t.metadata ? 'subscriptionUsed'
                 or t.metadata ? 'adminPlanUsed'
            then coalesce(nullif(t.metadata->>'subscriptionUsed', '')::numeric, 0)
               + coalesce(nullif(t.metadata->>'adminPlanUsed', '')::numeric, 0)
            when t.credit_source in ('subscription', 'admin_plan')
            then abs(t.mavly_credits)
            else 0
        end
    ), 0)
      into consumed
      from public.credit_transactions t
     where t.user_id = p_user_id
       and t.transaction_type in (
           'actual_usage', 'fixed_action_usage', 'infrastructure_usage'
       )
       and t.status = 'settled'
       and t.created_at >= p_period_start::timestamptz
       and t.created_at < v_period_end::timestamptz;

    return next;
end;
$$;

revoke all on function public.admin_plan_period_totals(uuid, date)
    from public, anon, authenticated;
grant execute on function public.admin_plan_period_totals(uuid, date)
    to service_role;

create or replace function public.admin_plan_sync_monthly_allowance(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_now timestamptz := clock_timestamp();
    v_period_start date := date_trunc('month', clock_timestamp() at time zone 'UTC')::date;
    v_assignment public.admin_plan_assignments;
    v_billing public.mavly_billing_entitlements;
    v_plan text := 'free';
    v_source text := 'default_free';
    v_source_id text := 'free';
    v_allowance numeric(24, 8) := 0;
    v_granted numeric(24, 8) := 0;
    v_consumed numeric(24, 8) := 0;
    v_delta numeric(24, 8) := 0;
    v_reversible numeric(24, 8) := 0;
    v_has_period_subscription_grant boolean := false;
    v_ledger jsonb;
    v_key text;
begin
    if p_user_id is null then
        raise exception 'a Mavly user id is required' using errcode = '22004';
    end if;
    if auth.uid() is not null and auth.uid() <> p_user_id then
        raise exception 'not authorized to reconcile another user'
            using errcode = '42501';
    end if;

    perform pg_advisory_xact_lock(
        hashtext('mavly_plan_allowance:' || p_user_id::text)
    );

    with expired_assignments as (
        update public.admin_plan_assignments
           set status = 'expired',
               updated_at = v_now
         where user_id = p_user_id
           and status = 'active'
           and expires_at is not null
           and expires_at <= v_now
        returning id, user_id, plan_key, expires_at
    )
    insert into public.entitlement_audit_log (
        actor_id, target_user_id, action, reason, previous_value,
        new_value, idempotency_key
    )
    select
        null,
        e.user_id,
        'admin_plan_expired',
        'Administrative plan assignment expired',
        jsonb_build_object(
            'assignmentId', e.id,
            'planKey', e.plan_key,
            'planSource', 'admin_grant'
        ),
        jsonb_build_object(
            'assignmentId', e.id,
            'planSource', 'expired',
            'expiresAt', e.expires_at
        ),
        'plan-expiry:' || e.id::text
      from expired_assignments e
    on conflict (idempotency_key) do nothing;

    select * into v_assignment
      from public.admin_plan_assignments
     where user_id = p_user_id
       and status = 'active'
       and starts_at <= v_now
       and (expires_at is null or expires_at > v_now)
     order by created_at desc
     limit 1
     for update;

    if found then
        v_plan := v_assignment.plan_key;
        v_source := 'admin_grant';
        v_source_id := v_assignment.id::text;
        if v_plan = 'custom' then
            v_allowance := v_assignment.custom_credit_allocation;
        elsif v_plan = 'free' then
            select coalesce(limit_value, 0) into v_allowance
              from public.plan_entitlement_limits
             where plan_key = 'free'
               and resource = 'monthly_usage_credits';
            v_allowance := coalesce(v_allowance, 0);
        else
            select limit_value into v_allowance
              from public.plan_entitlement_limits
             where plan_key = v_plan
               and resource = 'monthly_usage_credits';
        end if;
    else
        select * into v_billing
          from public.mavly_billing_entitlements
         where mavly_user_id = p_user_id
         for update;
        if found
           and lower(coalesce(v_billing.status, '')) in ('active', 'trialing', 'cancelled')
           and v_billing.current_period_end > v_now then
            v_plan := lower(coalesce(v_billing.plan, 'free'));
            v_source := 'dodo_subscription';
            v_source_id := coalesce(v_billing.provider_subscription_id, v_billing.plan, 'subscription');
            if v_plan = 'custom' then
                select credit_allocation into v_allowance
                  from public.custom_entitlement_grants
                 where user_id = p_user_id and status = 'active';
            else
                select limit_value into v_allowance
                  from public.plan_entitlement_limits
                 where plan_key = v_plan
                   and resource = 'monthly_usage_credits';
            end if;
        else
            select coalesce(limit_value, 0) into v_allowance
              from public.plan_entitlement_limits
             where plan_key = 'free'
               and resource = 'monthly_usage_credits';
            v_allowance := coalesce(v_allowance, 0);
        end if;
    end if;

    if v_allowance is null or v_allowance < 0 then
        raise exception 'effective plan allowance is not configured'
            using errcode = '23514';
    end if;

    select t.granted, t.consumed
      into v_granted, v_consumed
      from public.admin_plan_period_totals(p_user_id, v_period_start) t;

    v_delta := greatest(v_allowance - v_consumed, 0)
        - greatest(v_granted - v_consumed, 0);
    if v_source = 'dodo_subscription' and v_delta > 0 then
        select coalesce(bool_or(t.transaction_type = 'subscription_grant'), false)
          into v_has_period_subscription_grant
          from public.credit_transactions t
         where t.user_id = p_user_id
           and t.transaction_type = 'subscription_grant'
           and coalesce(
               t.credit_period_start,
               date_trunc('month', t.created_at at time zone 'UTC')::date
           ) = v_period_start;
        select greatest(coalesce(sum(
            case
                when t.transaction_type = 'admin_plan_adjustment'
                     and t.mavly_credits < 0
                     and t.metadata ? 'assignmentId'
                then abs(t.mavly_credits)
                when t.transaction_type = 'admin_plan_grant'
                     and t.metadata ? 'assignmentId'
                then -t.mavly_credits
                else 0
            end
        ), 0), 0)
          into v_reversible
          from public.credit_transactions t
         where t.user_id = p_user_id
           and coalesce(
               t.credit_period_start,
               date_trunc('month', t.created_at at time zone 'UTC')::date
           ) = v_period_start;
        v_delta := case
            when v_has_period_subscription_grant
            then least(v_delta, v_reversible)
            else 0
        end;
    end if;
    v_key := format(
        'plan:%s:effective:%s:%s:%s:transition:%s',
        p_user_id,
        v_source,
        v_source_id,
        to_char(v_period_start, 'YYYY-MM'),
        gen_random_uuid()
    );

    v_ledger := public.admin_plan_reconcile_allowance(
        p_user_id,
        v_delta,
        v_key,
        format('Effective %s allowance reconciliation for %s', v_plan, to_char(v_period_start, 'YYYY-MM')),
        jsonb_build_object(
            'effectivePlan', v_plan,
            'effectivePlanSource', v_source,
            'sourceId', v_source_id,
            'periodStart', v_period_start,
            'allowance', v_allowance,
            'consumed', v_consumed
        )
    );
    if coalesce((v_ledger->>'ok')::boolean, false) is not true then
        raise exception 'effective plan allowance reconciliation failed'
            using errcode = '23514';
    end if;

    return jsonb_build_object(
        'ok', true,
        'plan', v_plan,
        'planSource', v_source,
        'periodStart', v_period_start,
        'allowance', v_allowance,
        'consumed', v_consumed,
        'delta', v_delta
    );
end;
$$;

revoke all on function public.admin_plan_sync_monthly_allowance(uuid)
    from public, anon, authenticated;
grant execute on function public.admin_plan_sync_monthly_allowance(uuid)
    to authenticated, service_role;

create or replace function public.admin_assign_plan_atomic(
    p_user_id uuid,
    p_actor_id uuid,
    p_plan_key text,
    p_duration_days integer,
    p_reason text,
    p_idempotency_key text,
    p_custom_features text[],
    p_custom_credit_allocation numeric,
    p_custom_limits jsonb,
    p_new_allowance numeric
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_now timestamptz := clock_timestamp();
    v_period_start date;
    v_period_end date;
    v_expires_at timestamptz;
    v_existing public.admin_plan_assignments;
    v_assignment public.admin_plan_assignments;
    v_history public.admin_plan_assignment_history;
    v_previous_assignment public.admin_plan_assignments;
    v_billing public.mavly_billing_entitlements;
    v_account public.user_credit_accounts;
    v_previous_plan text;
    v_previous_source text := 'default_free';
    v_previous_allowance numeric(24, 8);
    v_previous_limits jsonb := '{}'::jsonb;
    v_new_limits jsonb := '{}'::jsonb;
    v_granted numeric(24, 8) := 0;
    v_consumed numeric(24, 8) := 0;
    v_current_remaining numeric(24, 8) := 0;
    v_target_remaining numeric(24, 8) := 0;
    v_delta numeric(24, 8) := 0;
    v_ledger jsonb;
    v_allowance_key text;
begin
    if p_user_id is null or p_actor_id is null then
        raise exception 'target user and administrator are required'
            using errcode = '22004';
    end if;
    if p_plan_key not in ('free', 'starter', 'pro', 'agency', 'custom') then
        raise exception 'unsupported administrative plan'
            using errcode = '22023';
    end if;
    if p_duration_days is not null
       and p_duration_days not in (7, 30, 90) then
        raise exception 'unsupported assignment duration'
            using errcode = '22023';
    end if;
    if length(trim(coalesce(p_reason, ''))) < 3 then
        raise exception 'a reason of at least three characters is required'
            using errcode = '22023';
    end if;
    if length(trim(coalesce(p_idempotency_key, ''))) = 0 then
        raise exception 'an idempotency key is required'
            using errcode = '22023';
    end if;
    if p_new_allowance is not null and p_new_allowance < 0 then
        raise exception 'plan allowance must not be negative'
            using errcode = '22023';
    end if;

    v_period_start := date_trunc('month', v_now at time zone 'UTC')::date;
    v_period_end := (v_period_start + interval '1 month')::date;
    v_expires_at := case
        when p_duration_days is null then null
        else v_now + make_interval(days => p_duration_days)
    end;

    perform pg_advisory_xact_lock(
        hashtext('mavly_plan_allowance:' || p_user_id::text)
    );

    select * into v_existing
      from public.admin_plan_assignments
     where idempotency_key = p_idempotency_key
     for update;

    if found then
        if v_existing.user_id <> p_user_id
           or v_existing.assigned_by <> p_actor_id
           or v_existing.plan_key <> p_plan_key
           or v_existing.duration_days is distinct from p_duration_days
           or v_existing.reason <> p_reason
           or v_existing.custom_features is distinct from coalesce(p_custom_features, '{}'::text[])
           or v_existing.custom_credit_allocation is distinct from p_custom_credit_allocation
           or v_existing.custom_limits is distinct from coalesce(p_custom_limits, '{}'::jsonb) then
            return jsonb_build_object(
                'ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT'
            );
        end if;

        select * into v_history
          from public.admin_plan_assignment_history
         where assignment_id = v_existing.id
         order by created_at desc
         limit 1;

        return jsonb_build_object(
            'ok', true,
            'duplicate', true,
            'assignment', to_jsonb(v_existing),
            'credits', jsonb_build_object(
                'period', coalesce(v_history.credit_period_start, v_period_start),
                'periodStart', coalesce(v_history.credit_period_start, v_period_start),
                'periodEnd', v_period_end,
                'allowance', v_history.new_allowance,
                'consumed', coalesce(v_history.credit_consumed, 0),
                'previousAllowance', coalesce(v_history.previous_allowance, 0),
                'targetAllowance', coalesce(v_history.target_allowance, 0),
                'delta', coalesce(v_history.credit_delta, 0)
            )
        );
    end if;

    insert into public.user_credit_accounts (user_id)
    values (p_user_id)
    on conflict (user_id) do nothing;
    select * into v_account
      from public.user_credit_accounts
     where user_id = p_user_id
     for update;

    perform 1
      from public.mavly_billing_entitlements
     where mavly_user_id = p_user_id
     for update;
    select * into v_previous_assignment
      from public.admin_plan_assignments
     where user_id = p_user_id
       and status = 'active'
       and starts_at <= v_now
       and (expires_at is null or expires_at > v_now)
     order by created_at desc
     limit 1
     for update;

    if found then
        v_previous_source := 'admin_grant';
        v_previous_plan := v_previous_assignment.plan_key;
        if v_previous_plan = 'custom' then
            v_previous_allowance := v_previous_assignment.custom_credit_allocation;
            v_previous_limits := v_previous_assignment.custom_limits;
        elsif v_previous_plan = 'free' then
            select coalesce(limit_value, 0) into v_previous_allowance
              from public.plan_entitlement_limits
             where plan_key = 'free'
               and resource = 'monthly_usage_credits';
            v_previous_allowance := coalesce(v_previous_allowance, 0);
        else
            select limit_value into v_previous_allowance
              from public.plan_entitlement_limits
             where plan_key = v_previous_plan
               and resource = 'monthly_usage_credits';
            select coalesce(jsonb_object_agg(resource, limit_value), '{}'::jsonb)
              into v_previous_limits
              from public.plan_entitlement_limits
             where plan_key = v_previous_plan;
        end if;
    else
        select * into v_billing
          from public.mavly_billing_entitlements
         where mavly_user_id = p_user_id
         for update;
        if found
           and lower(coalesce(v_billing.status, '')) in ('active', 'trialing', 'cancelled')
           and v_billing.current_period_end > v_now then
            v_previous_plan := lower(coalesce(v_billing.plan, ''));
            v_previous_source := 'dodo_subscription';
            if v_previous_plan = 'custom' then
                select credit_allocation into v_previous_allowance
                  from public.custom_entitlement_grants
                 where user_id = p_user_id and status = 'active';
                select coalesce(limits, '{}'::jsonb) into v_previous_limits
                  from public.custom_entitlement_grants
                 where user_id = p_user_id and status = 'active';
            else
                v_previous_allowance := case v_previous_plan
                    when 'starter' then 100
                    when 'pro' then 150
                    when 'agency' then 260
                    else null
                end;
                select coalesce(jsonb_object_agg(resource, limit_value), '{}'::jsonb)
                  into v_previous_limits
                  from public.plan_entitlement_limits
                 where plan_key = v_previous_plan;
            end if;
        else
            v_previous_plan := 'free';
            select coalesce(limit_value, 0) into v_previous_allowance
              from public.plan_entitlement_limits
             where plan_key = 'free'
               and resource = 'monthly_usage_credits';
            v_previous_allowance := coalesce(v_previous_allowance, 0);
        end if;
    end if;

    select coalesce(jsonb_object_agg(resource, limit_value), '{}'::jsonb)
      into v_new_limits
      from public.plan_entitlement_limits
     where plan_key = p_plan_key;
    if p_plan_key = 'custom' then
        v_new_limits := coalesce(p_custom_limits, '{}'::jsonb);
    end if;

    select t.granted, t.consumed
      into v_granted, v_consumed
      from public.admin_plan_period_totals(p_user_id, v_period_start) t;
    v_current_remaining := greatest(v_granted - v_consumed, 0);
    v_target_remaining := greatest(coalesce(p_new_allowance, 0) - v_consumed, 0);
    v_delta := v_target_remaining - v_current_remaining;

    update public.admin_plan_assignments
       set status = 'revoked',
           updated_at = v_now
     where user_id = p_user_id
       and status = 'active';

    insert into public.admin_plan_assignments (
        user_id, plan_key, status, starts_at, expires_at, duration_days,
        custom_features, custom_credit_allocation, custom_limits, reason,
        assigned_by, idempotency_key
    ) values (
        p_user_id, p_plan_key, 'active', v_now, v_expires_at, p_duration_days,
        coalesce(p_custom_features, '{}'::text[]), p_custom_credit_allocation,
        coalesce(p_custom_limits, '{}'::jsonb), p_reason, p_actor_id,
        p_idempotency_key
    )
    returning * into v_assignment;

    v_allowance_key := format(
        'plan:%s:admin_grant:%s:%s:allowance',
        p_user_id, v_assignment.id, to_char(v_period_start, 'YYYY-MM')
    );
    v_ledger := public.admin_plan_reconcile_allowance(
        p_user_id,
        v_delta,
        v_allowance_key,
        format('Admin-granted %s allowance for %s', p_plan_key, to_char(v_period_start, 'YYYY-MM')),
        jsonb_build_object(
            'assignmentId', v_assignment.id,
            'planKey', p_plan_key,
            'period', to_char(v_period_start, 'YYYY-MM'),
            'periodStart', v_period_start,
            'targetAllowance', v_target_remaining,
            'consumed', v_consumed
        )
    );
    if coalesce((v_ledger->>'ok')::boolean, false) is not true then
        raise exception 'plan allowance ledger write failed'
            using errcode = '23514';
    end if;

    insert into public.admin_plan_assignment_history (
        assignment_id, user_id, previous_plan, new_plan, previous_source,
        new_source, previous_limits, new_limits, previous_allowance,
        new_allowance, reason, actor_id, credit_period_start,
        credit_consumed, credit_delta, target_allowance
    ) values (
        v_assignment.id, p_user_id, v_previous_plan, p_plan_key,
        v_previous_source, 'admin_grant', coalesce(v_previous_limits, '{}'::jsonb),
        v_new_limits, v_previous_allowance, p_new_allowance, p_reason,
        p_actor_id, v_period_start, v_consumed, v_delta, v_target_remaining
    );

    insert into public.entitlement_audit_log (
        actor_id, target_user_id, action, reason, previous_value, new_value,
        idempotency_key
    ) values (
        p_actor_id, p_user_id, 'admin_plan_assigned', p_reason,
        jsonb_build_object(
            'planKey', v_previous_plan,
            'planSource', v_previous_source,
            'limits', v_previous_limits,
            'allowance', v_previous_allowance
        ),
        jsonb_build_object(
            'assignmentId', v_assignment.id,
            'planKey', p_plan_key,
            'planSource', 'admin_grant',
            'durationDays', p_duration_days,
            'expiresAt', v_expires_at,
            'limits', v_new_limits,
            'allowance', p_new_allowance,
            'periodStart', v_period_start,
            'consumed', v_consumed,
            'delta', v_delta,
            'targetAllowance', v_target_remaining
        ),
        'plan-assignment:' || p_idempotency_key
    );

    return jsonb_build_object(
        'ok', true,
        'duplicate', false,
        'assignment', to_jsonb(v_assignment),
        'features', coalesce(p_custom_features, '{}'::text[]),
        'limits', v_new_limits,
        'credits', jsonb_build_object(
            'period', to_char(v_period_start, 'YYYY-MM'),
            'periodStart', v_period_start,
            'periodEnd', v_period_end,
            'allowance', p_new_allowance,
            'consumed', v_consumed,
            'previousAllowance', v_granted,
            'targetAllowance', v_target_remaining,
            'delta', v_delta
        )
    );
end;
$$;

revoke all on function public.admin_assign_plan_atomic(
    uuid, uuid, text, integer, text, text, text[], numeric, jsonb, numeric
) from public, anon, authenticated;
grant execute on function public.admin_assign_plan_atomic(
    uuid, uuid, text, integer, text, text, text[], numeric, jsonb, numeric
) to service_role;

create or replace function public.admin_clear_plan_assignment_atomic(
    p_user_id uuid,
    p_actor_id uuid,
    p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_now timestamptz := clock_timestamp();
    v_period_start date;
    v_period_end date;
    v_assignment public.admin_plan_assignments;
    v_billing public.mavly_billing_entitlements;
    v_plan text := 'free';
    v_source text := 'default_free';
    v_allowance numeric(24, 8);
    v_limits jsonb := '{}'::jsonb;
    v_granted numeric(24, 8) := 0;
    v_consumed numeric(24, 8) := 0;
    v_current_remaining numeric(24, 8) := 0;
    v_target_remaining numeric(24, 8) := 0;
    v_delta numeric(24, 8) := 0;
    v_reversible numeric(24, 8) := 0;
    v_has_period_subscription_grant boolean := false;
    v_ledger jsonb;
    v_key text;
begin
    if p_user_id is null or p_actor_id is null then
        raise exception 'target user and administrator are required'
            using errcode = '22004';
    end if;
    if length(trim(coalesce(p_reason, ''))) < 3 then
        raise exception 'a reason of at least three characters is required'
            using errcode = '22023';
    end if;

    v_period_start := date_trunc('month', v_now at time zone 'UTC')::date;
    v_period_end := (v_period_start + interval '1 month')::date;
    perform pg_advisory_xact_lock(
        hashtext('mavly_plan_allowance:' || p_user_id::text)
    );

    select * into v_assignment
      from public.admin_plan_assignments
     where user_id = p_user_id and status = 'active'
     order by created_at desc
     limit 1
     for update;
    if not found then
        return jsonb_build_object('ok', true, 'cleared', false);
    end if;

    insert into public.user_credit_accounts (user_id)
    values (p_user_id)
    on conflict (user_id) do nothing;
    perform 1
      from public.user_credit_accounts
     where user_id = p_user_id
     for update;
    perform 1
      from public.mavly_billing_entitlements
     where mavly_user_id = p_user_id
     for update;

    update public.admin_plan_assignments
       set status = 'revoked',
           updated_at = v_now
     where user_id = p_user_id and status = 'active';

    select * into v_billing
      from public.mavly_billing_entitlements
     where mavly_user_id = p_user_id;
    if found
       and lower(coalesce(v_billing.status, '')) in ('active', 'trialing', 'cancelled')
       and v_billing.current_period_end > v_now then
        v_plan := lower(coalesce(v_billing.plan, 'free'));
        v_source := 'dodo_subscription';
        if v_plan = 'custom' then
            select credit_allocation, coalesce(limits, '{}'::jsonb)
              into v_allowance, v_limits
              from public.custom_entitlement_grants
             where user_id = p_user_id and status = 'active';
        elsif v_plan = 'free' then
            select coalesce(limit_value, 0) into v_allowance
              from public.plan_entitlement_limits
             where plan_key = 'free'
               and resource = 'monthly_usage_credits';
            v_allowance := coalesce(v_allowance, 0);
        else
            select limit_value into v_allowance
              from public.plan_entitlement_limits
             where plan_key = v_plan
               and resource = 'monthly_usage_credits';
            select coalesce(jsonb_object_agg(resource, limit_value), '{}'::jsonb)
              into v_limits
              from public.plan_entitlement_limits
             where plan_key = v_plan;
        end if;
    else
        select coalesce(limit_value, 0) into v_allowance
          from public.plan_entitlement_limits
         where plan_key = 'free'
           and resource = 'monthly_usage_credits';
        v_allowance := coalesce(v_allowance, 0);
    end if;

    select t.granted, t.consumed
      into v_granted, v_consumed
      from public.admin_plan_period_totals(p_user_id, v_period_start) t;
    v_current_remaining := greatest(v_granted - v_consumed, 0);
    v_target_remaining := greatest(coalesce(v_allowance, 0) - v_consumed, 0);
    v_delta := v_target_remaining - v_current_remaining;
    if v_source = 'dodo_subscription' and v_delta > 0 then
        select coalesce(bool_or(t.transaction_type = 'subscription_grant'), false)
          into v_has_period_subscription_grant
          from public.credit_transactions t
         where t.user_id = p_user_id
           and t.transaction_type = 'subscription_grant'
           and coalesce(
               t.credit_period_start,
               date_trunc('month', t.created_at at time zone 'UTC')::date
           ) = v_period_start;
        select greatest(coalesce(sum(
            case
                when t.transaction_type = 'admin_plan_adjustment'
                     and t.mavly_credits < 0
                     and t.metadata ? 'assignmentId'
                then abs(t.mavly_credits)
                when t.transaction_type = 'admin_plan_grant'
                     and t.metadata ? 'assignmentId'
                then -t.mavly_credits
                else 0
            end
        ), 0), 0)
          into v_reversible
          from public.credit_transactions t
         where t.user_id = p_user_id
           and coalesce(
               t.credit_period_start,
               date_trunc('month', t.created_at at time zone 'UTC')::date
           ) = v_period_start;
        v_delta := case
            when v_has_period_subscription_grant
            then least(v_delta, v_reversible)
            else 0
        end;
    end if;

    v_key := format(
        'plan:%s:%s:%s:clear:%s',
        p_user_id, v_source, coalesce(v_assignment.id::text, 'none'),
        to_char(v_period_start, 'YYYY-MM')
    );
    v_ledger := public.admin_plan_reconcile_allowance(
        p_user_id,
        v_delta,
        v_key,
        format('Plan allowance reconciled after admin assignment clear for %s', to_char(v_period_start, 'YYYY-MM')),
        jsonb_build_object(
            'assignmentId', v_assignment.id,
            'effectivePlan', v_plan,
            'effectivePlanSource', v_source,
            'period', to_char(v_period_start, 'YYYY-MM'),
            'periodStart', v_period_start,
            'targetAllowance', v_target_remaining,
            'consumed', v_consumed
        )
    );
    if coalesce((v_ledger->>'ok')::boolean, false) is not true then
        raise exception 'plan allowance ledger write failed'
            using errcode = '23514';
    end if;

    insert into public.admin_plan_assignment_history (
        assignment_id, user_id, previous_plan, new_plan, previous_source,
        new_source, previous_limits, new_limits, previous_allowance,
        new_allowance, reason, actor_id, credit_period_start,
        credit_consumed, credit_delta, target_allowance
    ) values (
        v_assignment.id, p_user_id, v_assignment.plan_key, v_plan,
        'admin_grant', v_source, coalesce(v_assignment.custom_limits, '{}'::jsonb),
        v_limits, v_assignment.custom_credit_allocation, v_allowance,
        p_reason, p_actor_id, v_period_start, v_consumed, v_delta,
        v_target_remaining
    );

    insert into public.entitlement_audit_log (
        actor_id, target_user_id, action, reason, previous_value, new_value
    ) values (
        p_actor_id, p_user_id, 'admin_plan_assignment_cleared', p_reason,
        jsonb_build_object(
            'assignmentId', v_assignment.id,
            'planKey', v_assignment.plan_key,
            'planSource', 'admin_grant'
        ),
        jsonb_build_object(
            'planKey', v_plan,
            'planSource', v_source,
            'allowance', v_allowance,
            'periodStart', v_period_start,
            'delta', v_delta,
            'targetAllowance', v_target_remaining
        )
    );

    return jsonb_build_object(
        'ok', true,
        'cleared', true,
        'effectivePlan', v_plan,
        'planSource', v_source,
        'credits', jsonb_build_object(
            'period', to_char(v_period_start, 'YYYY-MM'),
            'allowance', v_allowance,
            'consumed', v_consumed,
            'delta', v_delta,
            'targetAllowance', v_target_remaining
        )
    );
end;
$$;

revoke all on function public.admin_clear_plan_assignment_atomic(uuid, uuid, text)
    from public, anon, authenticated;
grant execute on function public.admin_clear_plan_assignment_atomic(uuid, uuid, text)
    to service_role;

create or replace function public.admin_credit_adjustment_atomic(
    p_user_id uuid,
    p_actor_id uuid,
    p_amount numeric,
    p_source text,
    p_category text,
    p_reason text,
    p_reference text,
    p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_ledger_key text;
    v_audit_key text;
    v_existing public.entitlement_audit_log;
    v_ledger jsonb;
    v_transaction public.credit_transactions;
    v_applied numeric(24, 8);
begin
    if p_user_id is null or p_actor_id is null then
        raise exception 'target user and administrator are required'
            using errcode = '22004';
    end if;
    if p_amount is null or p_amount <= 0 then
        raise exception 'credit amount must be positive'
            using errcode = '22023';
    end if;
    if p_source not in ('subscription', 'purchased') then
        raise exception 'invalid credit correction source'
            using errcode = '22023';
    end if;
    if p_category not in (
        'subscription_allowance',
        'purchased_credit',
        'referral_reward',
        'manual_compensation'
    ) then
        raise exception 'invalid credit correction category'
            using errcode = '22023';
    end if;
    if (p_category = 'subscription_allowance' and p_source <> 'subscription')
       or (p_category <> 'subscription_allowance' and p_source <> 'purchased') then
        raise exception 'credit source does not match correction category'
            using errcode = '22023';
    end if;
    if length(trim(coalesce(p_reason, ''))) < 3 then
        raise exception 'a reason of at least three characters is required'
            using errcode = '22023';
    end if;
    if length(trim(coalesce(p_idempotency_key, ''))) = 0 then
        raise exception 'an idempotency key is required'
            using errcode = '22023';
    end if;

    v_ledger_key := 'admin-adjust:' || p_user_id::text || ':' || p_idempotency_key;
    v_audit_key := 'credit-adjustment:' || p_user_id::text || ':' || p_idempotency_key;

    perform pg_advisory_xact_lock(
        hashtext('mavly_credit_adjustment:' || p_user_id::text)
    );
    perform pg_advisory_xact_lock(
        hashtext('mavly_plan_allowance:' || p_user_id::text)
    );

    select * into v_existing
      from public.entitlement_audit_log
     where idempotency_key = v_audit_key
     for update;
    if found then
        if v_existing.target_user_id <> p_user_id
           or v_existing.actor_id <> p_actor_id
           or v_existing.new_value->>'category' <> p_category
           or v_existing.new_value->>'source' <> p_source
           or v_existing.new_value->>'reference' is distinct from p_reference
           or (v_existing.new_value->>'amount')::numeric <> p_amount
           or v_existing.reason <> p_reason then
            return jsonb_build_object(
                'ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT'
            );
        end if;
        select * into v_transaction
          from public.credit_transactions
         where idempotency_key = v_ledger_key;
        return jsonb_build_object(
            'ok', true,
            'duplicate', true,
            'applied', coalesce(v_transaction.mavly_credits, 0)
        );
    end if;

    v_ledger := public.credit_engine_adjust(
        p_user_id,
        p_source,
        p_amount,
        v_ledger_key,
        format('Manual credit correction (%s): %s', p_category, p_reason),
        jsonb_build_object(
            'category', p_category,
            'reason', p_reason,
            'actorId', p_actor_id,
            'reference', p_reference,
            'idempotencyKey', p_idempotency_key
        )
    );
    if coalesce((v_ledger->>'ok')::boolean, false) is not true then
        raise exception 'credit correction ledger write failed'
            using errcode = '23514';
    end if;

    select * into v_transaction
      from public.credit_transactions
     where idempotency_key = v_ledger_key;
    if not found then
        raise exception 'credit correction ledger row was not created'
            using errcode = '23514';
    end if;
    v_applied := v_transaction.mavly_credits;

    insert into public.entitlement_audit_log (
        actor_id, target_user_id, action, reason, previous_value, new_value,
        idempotency_key
    ) values (
        p_actor_id, p_user_id, 'credit_adjustment', p_reason,
        jsonb_build_object('category', p_category, 'reference', p_reference),
        jsonb_build_object(
            'amount', p_amount,
            'category', p_category,
            'source', p_source,
            'reference', p_reference,
            'idempotencyKey', p_idempotency_key,
            'applied', v_applied
        ),
        v_audit_key
    );

    return jsonb_build_object(
        'ok', true, 'duplicate', false, 'applied', v_applied
    );
end;
$$;

revoke all on function public.admin_credit_adjustment_atomic(
    uuid, uuid, numeric, text, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.admin_credit_adjustment_atomic(
    uuid, uuid, numeric, text, text, text, text, text
) to service_role;

-- ---------------------------------------------------------------------------
-- Phase 10: credit_engine_account read permission
-- ---------------------------------------------------------------------------
-- The balance read is invoked through the caller's own RLS-scoped client, so
-- `service_role` alone is not enough. This wrapper derives the user from the
-- verified JWT and refuses to read any other account, so authenticated users
-- get a read-only view of their own balance and nothing else.

create or replace function public.credit_engine_account_own()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := auth.uid();
begin
    if v_user is null then
        raise exception 'authentication required' using errcode = '42501';
    end if;

    return public.credit_engine_account(v_user);
end;
$$;

revoke all on function public.credit_engine_account_own() from public, anon;
grant execute on function public.credit_engine_account_own() to authenticated;

-- The privileged function itself stays service_role-only. No EXECUTE is
-- granted to PUBLIC or anon anywhere in this migration.

commit;