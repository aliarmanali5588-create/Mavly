-- Mavly: production credit engine ledger.
--
-- This migration adds the authoritative, append-only credit ledger that
-- converts authoritative Totalum usage into per-user Mavly credits.
--
-- Design rules enforced here:
--   * Balances live in PostgreSQL NUMERIC and are only changed inside
--     SECURITY DEFINER functions that lock the account row.
--   * credit_transactions is immutable (UPDATE and DELETE are rejected by a
--     trigger). Corrections must be compensating rows.
--   * Every financial operation carries a unique idempotency key, so a
--     redelivered webhook, SSE event, poll response or server restart can
--     never charge the same usage twice.
--   * Existing billing tables (mavly_credit_balances, mavly_payments, ...) are
--     not modified. This ledger is separate and is not activated until the
--     server feature flag CREDIT_ENGINE_ENABLED=true.
--
-- Apply after 012_credit_packs.sql. Idempotent and safe to re-run.

begin;

do $$
begin
    if to_regprocedure('public.is_mavly_admin()') is null then
        raise exception 'public.is_mavly_admin() is missing. Apply 003_admin_allowlist.sql first.';
    end if;
    if to_regclass('public.totalum_projects') is null then
        raise exception 'public.totalum_projects is missing. Apply 001_totalum_projects.sql first.';
    end if;
end $$;

-- ---------------------------------------------------------------------------
-- Per-user credit account
-- ---------------------------------------------------------------------------

create table if not exists public.user_credit_accounts (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null unique references auth.users (id) on delete cascade,
    subscription_credits numeric(24, 8) not null default 0
        check (subscription_credits >= 0),
    purchased_credits numeric(24, 8) not null default 0
        check (purchased_credits >= 0),
    reserved_credits numeric(24, 8) not null default 0
        check (reserved_credits >= 0),
    currency text not null default 'CREDITS'
        check (currency in ('CREDITS', 'USD')),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

-- Available credits are always derived, so no writer can drift the value.
alter table public.user_credit_accounts
    add column if not exists total_available_credits numeric(24, 8)
    generated always as (
        subscription_credits + purchased_credits - reserved_credits
    ) stored;

create index if not exists idx_user_credit_accounts_user
    on public.user_credit_accounts (user_id);

alter table public.user_credit_accounts enable row level security;
revoke all on table public.user_credit_accounts from public, anon, authenticated;
grant select on table public.user_credit_accounts to authenticated;
grant all on table public.user_credit_accounts to service_role;

drop policy if exists "user_credit_accounts_select_own" on public.user_credit_accounts;
create policy "user_credit_accounts_select_own"
    on public.user_credit_accounts
    for select
    to authenticated
    using (auth.uid() = user_id);

drop policy if exists "user_credit_accounts_select_admin" on public.user_credit_accounts;
create policy "user_credit_accounts_select_admin"
    on public.user_credit_accounts
    for select
    to authenticated
    using (public.is_mavly_admin());

-- ---------------------------------------------------------------------------
-- Immutable financial ledger
-- ---------------------------------------------------------------------------

create table if not exists public.credit_transactions (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade,
    project_id text,
    totalum_project_id text,
    totalum_run_id text,
    operation_id text,
    idempotency_key text not null unique,
    transaction_type text not null check (transaction_type in (
        'subscription_grant',
        'recharge_purchase',
        'reservation',
        'actual_usage',
        'reservation_release',
        'refund',
        'adjustment',
        'infrastructure_usage',
        'fixed_action_usage'
    )),
    credit_source text not null default 'none'
        check (credit_source in ('subscription', 'purchased', 'mixed', 'none')),
    -- Signed change to total available credits. Credits are 8-decimal NUMERIC.
    mavly_credits numeric(24, 8) not null,
    totalum_credits numeric(24, 8),
    conversion_rate numeric(24, 8),
    status text not null default 'settled'
        check (status in ('pending', 'settled', 'released', 'reconciled', 'void')),
    description text,
    metadata jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
);

create index if not exists idx_credit_transactions_user_created
    on public.credit_transactions (user_id, created_at desc);
create index if not exists idx_credit_transactions_project
    on public.credit_transactions (totalum_project_id, created_at desc);
create index if not exists idx_credit_transactions_run
    on public.credit_transactions (totalum_run_id);
create index if not exists idx_credit_transactions_type
    on public.credit_transactions (transaction_type, created_at desc);

alter table public.credit_transactions enable row level security;
revoke all on table public.credit_transactions from public, anon, authenticated;
grant select on table public.credit_transactions to authenticated;
grant all on table public.credit_transactions to service_role;

drop policy if exists "credit_transactions_select_own" on public.credit_transactions;
create policy "credit_transactions_select_own"
    on public.credit_transactions
    for select
    to authenticated
    using (auth.uid() = user_id);

drop policy if exists "credit_transactions_select_admin" on public.credit_transactions;
create policy "credit_transactions_select_admin"
    on public.credit_transactions
    for select
    to authenticated
    using (public.is_mavly_admin());

-- The ledger is append-only: a correction is a new compensating row, never an
-- edit. This trigger fires for every role, including service_role.
create or replace function public.prevent_credit_transaction_mutation()
returns trigger
language plpgsql
as $$
begin
    raise exception
        'credit_transactions is immutable; create a compensating transaction instead'
        using errcode = '42501';
end;
$$;

drop trigger if exists trg_credit_transactions_immutable on public.credit_transactions;
create trigger trg_credit_transactions_immutable
    before update or delete on public.credit_transactions
    for each row
    execute function public.prevent_credit_transaction_mutation();

-- ---------------------------------------------------------------------------
-- Normalized Totalum usage events
-- ---------------------------------------------------------------------------

create table if not exists public.credit_usage_events (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade,
    project_id text,
    totalum_project_id text,
    run_id text,
    operation_id text,
    event_type text not null check (event_type in (
        'generation',
        'fixed_action',
        'infrastructure',
        'monthly_fee',
        'reconciliation'
    )),
    totalum_credits numeric(24, 8),
    mavly_credits numeric(24, 8),
    source_endpoint text,
    source_payload jsonb not null default '{}'::jsonb,
    idempotency_key text not null unique,
    reconciliation_status text not null default 'pending'
        check (reconciliation_status in (
            'pending', 'settled', 'unmatched', 'reconciled', 'error', 'ignored'
        )),
    occurred_at timestamptz,
    recorded_at timestamptz not null default now()
);

create index if not exists idx_credit_usage_events_user
    on public.credit_usage_events (user_id, recorded_at desc);
create index if not exists idx_credit_usage_events_project
    on public.credit_usage_events (totalum_project_id, recorded_at desc);
create index if not exists idx_credit_usage_events_status
    on public.credit_usage_events (reconciliation_status, recorded_at desc);

-- One generation event per Totalum run, ever.
create unique index if not exists uidx_credit_usage_generation_run
    on public.credit_usage_events (totalum_project_id, run_id)
    where event_type = 'generation' and run_id is not null;

alter table public.credit_usage_events enable row level security;
revoke all on table public.credit_usage_events from public, anon, authenticated;
grant select on table public.credit_usage_events to authenticated;
grant all on table public.credit_usage_events to service_role;

drop policy if exists "credit_usage_events_select_own" on public.credit_usage_events;
create policy "credit_usage_events_select_own"
    on public.credit_usage_events
    for select
    to authenticated
    using (auth.uid() = user_id);

drop policy if exists "credit_usage_events_select_admin" on public.credit_usage_events;
create policy "credit_usage_events_select_admin"
    on public.credit_usage_events
    for select
    to authenticated
    using (public.is_mavly_admin());

-- ---------------------------------------------------------------------------
-- Reconciliation state
-- ---------------------------------------------------------------------------

create table if not exists public.totalum_credit_reconciliation (
    id uuid primary key default gen_random_uuid(),
    provider text not null default 'totalum',
    scope text not null check (scope in ('account', 'project', 'analytics')),
    -- Empty string (not NULL) for account scope so the unique key dedupes.
    totalum_project_id text not null default '',
    period_key text not null,
    totalum_credits numeric(24, 8),
    mavly_credits numeric(24, 8),
    difference_credits numeric(24, 8),
    status text not null default 'ok'
        check (status in ('ok', 'diff', 'unmatched', 'error', 'pending')),
    details jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now(),
    unique (provider, scope, totalum_project_id, period_key)
);

create index if not exists idx_totalum_credit_reconciliation_status
    on public.totalum_credit_reconciliation (status, created_at desc);

alter table public.totalum_credit_reconciliation enable row level security;
revoke all on table public.totalum_credit_reconciliation from public, anon, authenticated;
grant select on table public.totalum_credit_reconciliation to authenticated;
grant all on table public.totalum_credit_reconciliation to service_role;

drop policy if exists "totalum_credit_reconciliation_select_admin"
    on public.totalum_credit_reconciliation;
create policy "totalum_credit_reconciliation_select_admin"
    on public.totalum_credit_reconciliation
    for select
    to authenticated
    using (public.is_mavly_admin());

-- ---------------------------------------------------------------------------
-- updated_at trigger
-- ---------------------------------------------------------------------------

drop trigger if exists trg_user_credit_accounts_updated_at
    on public.user_credit_accounts;
create trigger trg_user_credit_accounts_updated_at
    before update on public.user_credit_accounts
    for each row
    execute function public.set_mavly_billing_updated_at();

-- ---------------------------------------------------------------------------
-- Account creation helper
-- ---------------------------------------------------------------------------

create or replace function public.credit_engine_ensure_account(p_user_id uuid)
returns public.user_credit_accounts
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.user_credit_accounts;
begin
    if p_user_id is null then
        raise exception 'a Mavly user id is required' using errcode = '22004';
    end if;

    insert into public.user_credit_accounts (user_id)
    values (p_user_id)
    on conflict (user_id) do nothing;

    select * into v_row
      from public.user_credit_accounts
     where user_id = p_user_id;

    return v_row;
end;
$$;

revoke all on function public.credit_engine_ensure_account(uuid)
from public, anon, authenticated;
grant execute on function public.credit_engine_ensure_account(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Grants: subscription credits and purchased credits
-- ---------------------------------------------------------------------------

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
-- Reservations
-- ---------------------------------------------------------------------------

create or replace function public.credit_engine_reserve(
    p_user_id uuid,
    p_amount numeric,
    p_idempotency_key text,
    p_operation_id text,
    p_project_id text,
    p_totalum_project_id text,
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
    v_inserted boolean := false;
begin
    if p_user_id is null then
        raise exception 'a Mavly user id is required' using errcode = '22004';
    end if;
    if p_amount is null or p_amount < 0 then
        raise exception 'reservation amount must not be negative' using errcode = '22023';
    end if;
    if p_idempotency_key is null or length(trim(p_idempotency_key)) = 0 then
        raise exception 'an idempotency key is required' using errcode = '22023';
    end if;

    perform public.credit_engine_ensure_account(p_user_id);

    -- A retry of the same operation never reserves twice.
    if exists (
        select 1 from public.credit_transactions
         where idempotency_key = p_idempotency_key
    ) then
        return jsonb_build_object(
            'ok', true, 'duplicate', true, 'reserved', p_amount
        );
    end if;

    select * into v_account
      from public.user_credit_accounts
     where user_id = p_user_id
       for update;

    if v_account.total_available_credits < p_amount then
        return jsonb_build_object(
            'ok', false,
            'duplicate', false,
            'error', 'INSUFFICIENT_CREDITS',
            'available', v_account.total_available_credits,
            'required', p_amount
        );
    end if;

    insert into public.credit_transactions (
        user_id, project_id, totalum_project_id, operation_id,
        idempotency_key, transaction_type, credit_source,
        mavly_credits, status, description, metadata
    ) values (
        p_user_id, p_project_id, p_totalum_project_id, p_operation_id,
        p_idempotency_key, 'reservation', 'none',
        -p_amount, 'pending', p_description, coalesce(p_metadata, '{}'::jsonb)
    )
    on conflict (idempotency_key) do nothing;

    get diagnostics v_inserted = row_count;
    if not v_inserted then
        return jsonb_build_object(
            'ok', true, 'duplicate', true, 'reserved', p_amount
        );
    end if;

    update public.user_credit_accounts
       set reserved_credits = reserved_credits + p_amount,
           updated_at = now()
     where user_id = p_user_id;

    return jsonb_build_object(
        'ok', true,
        'duplicate', false,
        'reserved', p_amount,
        'available', v_account.total_available_credits - p_amount
    );
end;
$$;

revoke all on function public.credit_engine_reserve(
    uuid, numeric, text, text, text, text, text, jsonb
) from public, anon, authenticated;
grant execute on function public.credit_engine_reserve(
    uuid, numeric, text, text, text, text, text, jsonb
) to service_role;

-- ---------------------------------------------------------------------------
-- Settlement
-- ---------------------------------------------------------------------------

-- Settles authoritative usage against a reservation.
--
-- Consumption order is subscription credits first, then purchased credits.
-- The remainder of the reservation is released. A charge can never make a
-- balance negative: if authoritative usage exceeds available credits, the
-- excess is recorded as unbilled metadata for reconciliation.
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

    -- Idempotency gate: the same run/operation settles exactly once.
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
        + v_account.purchased_credits
        - greatest(v_account.reserved_credits - v_reserved, 0);

    v_charge := least(p_mavly_credits, v_available_after);
    if v_charge < 0 then
        v_charge := 0;
    end if;
    v_unbilled := p_mavly_credits - v_charge;

    v_sub_used := least(v_account.subscription_credits, v_charge);
    v_purch_used := v_charge - v_sub_used;

    if v_charge = 0 then
        v_source := 'none';
    elsif v_purch_used = 0 then
        v_source := 'subscription';
    elsif v_sub_used = 0 then
        v_source := 'purchased';
    else
        v_source := 'mixed';
    end if;

    update public.user_credit_accounts
       set subscription_credits = subscription_credits - v_sub_used,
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

-- ---------------------------------------------------------------------------
-- Releasing an unused reservation
-- ---------------------------------------------------------------------------

create or replace function public.credit_engine_release(
    p_user_id uuid,
    p_reservation_key text,
    p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_reserved numeric(24, 8) := 0;
    v_inserted boolean := false;
    v_release_key text := 'release:' || p_reservation_key;
begin
    if p_user_id is null then
        raise exception 'a Mavly user id is required' using errcode = '22004';
    end if;

    if exists (
        select 1 from public.credit_transactions
         where idempotency_key = v_release_key
    ) then
        return jsonb_build_object('ok', true, 'duplicate', true, 'released', 0);
    end if;

    select coalesce(-t.mavly_credits, 0)
      into v_reserved
      from public.credit_transactions t
     where t.idempotency_key = p_reservation_key
       and t.user_id = p_user_id
       and t.transaction_type = 'reservation';

    v_reserved := coalesce(v_reserved, 0);
    if v_reserved <= 0 then
        return jsonb_build_object('ok', true, 'duplicate', false, 'released', 0);
    end if;

    perform public.credit_engine_ensure_account(p_user_id);

    insert into public.credit_transactions (
        user_id, idempotency_key, transaction_type, credit_source,
        mavly_credits, status, description, metadata, operation_id
    )
    select
        p_user_id, v_release_key, 'reservation_release', 'none',
        v_reserved, 'released', coalesce(p_reason, 'Reservation released'),
        jsonb_build_object('reservationKey', p_reservation_key),
        t.operation_id
      from public.credit_transactions t
     where t.idempotency_key = p_reservation_key
    on conflict (idempotency_key) do nothing;

    get diagnostics v_inserted = row_count;
    if not v_inserted then
        return jsonb_build_object('ok', true, 'duplicate', true, 'released', 0);
    end if;

    update public.user_credit_accounts
       set reserved_credits = greatest(reserved_credits - v_reserved, 0),
           updated_at = now()
     where user_id = p_user_id;

    return jsonb_build_object('ok', true, 'duplicate', false, 'released', v_reserved);
end;
$$;

revoke all on function public.credit_engine_release(uuid, text, text)
from public, anon, authenticated;
grant execute on function public.credit_engine_release(uuid, text, text)
to service_role;

-- ---------------------------------------------------------------------------
-- Adjustments (compensating transactions only)
-- ---------------------------------------------------------------------------

create or replace function public.credit_engine_adjust(
    p_user_id uuid,
    p_source text,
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
begin
    if p_user_id is null then
        raise exception 'a Mavly user id is required' using errcode = '22004';
    end if;
    if p_source not in ('subscription', 'purchased') then
        raise exception 'invalid credit source' using errcode = '22023';
    end if;
    if p_delta is null or p_delta = 0 then
        raise exception 'adjustment delta must not be zero' using errcode = '22023';
    end if;

    perform public.credit_engine_ensure_account(p_user_id);

    if exists (
        select 1 from public.credit_transactions
         where idempotency_key = p_idempotency_key
    ) then
        return jsonb_build_object('ok', true, 'duplicate', true, 'applied', 0);
    end if;

    select * into v_account
      from public.user_credit_accounts
     where user_id = p_user_id
       for update;

    if p_delta > 0 then
        v_applied := p_delta;
    else
        v_applied := -least(
            abs(p_delta),
            case when p_source = 'subscription'
                then v_account.subscription_credits
                else v_account.purchased_credits end
        );
    end if;

    if v_applied = 0 then
        return jsonb_build_object('ok', false, 'error', 'NOTHING_TO_ADJUST');
    end if;

    insert into public.credit_transactions (
        user_id, idempotency_key, transaction_type, credit_source,
        mavly_credits, status, description, metadata
    ) values (
        p_user_id, p_idempotency_key, 'adjustment', p_source,
        v_applied, 'settled', p_description, coalesce(p_metadata, '{}'::jsonb)
    )
    on conflict (idempotency_key) do nothing;

    if p_source = 'subscription' then
        update public.user_credit_accounts
           set subscription_credits = subscription_credits + v_applied,
               updated_at = now()
         where user_id = p_user_id;
    else
        update public.user_credit_accounts
           set purchased_credits = purchased_credits + v_applied,
               updated_at = now()
         where user_id = p_user_id;
    end if;

    return jsonb_build_object('ok', true, 'duplicate', false, 'applied', v_applied);
end;
$$;

revoke all on function public.credit_engine_adjust(uuid, text, numeric, text, text, jsonb)
from public, anon, authenticated;
grant execute on function public.credit_engine_adjust(uuid, text, numeric, text, text, jsonb)
to service_role;

-- ---------------------------------------------------------------------------
-- Balance read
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
    select * into v_row
      from public.user_credit_accounts
     where user_id = p_user_id;

    if v_row.user_id is null then
        return jsonb_build_object(
            'subscriptionCredits', 0,
            'purchasedCredits', 0,
            'reservedCredits', 0,
            'totalAvailableCredits', 0,
            'currency', 'CREDITS'
        );
    end if;

    return jsonb_build_object(
        'subscriptionCredits', v_row.subscription_credits,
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

-- ---------------------------------------------------------------------------
-- Admin monitoring aggregate
-- ---------------------------------------------------------------------------

create or replace function public.admin_credit_engine_summary(p_since timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_result jsonb;
begin
    if not public.is_mavly_admin() then
        raise exception 'not authorized' using errcode = '42501';
    end if;

    select jsonb_build_object(
        'accounts', (select count(*) from public.user_credit_accounts),
        'subscriptionCreditsGranted', coalesce((
            select sum(mavly_credits) from public.credit_transactions
             where transaction_type = 'subscription_grant'
               and created_at >= p_since), 0),
        'purchasedCreditsGranted', coalesce((
            select sum(mavly_credits) from public.credit_transactions
             where transaction_type = 'recharge_purchase'
               and created_at >= p_since), 0),
        'creditsConsumed', coalesce((
            select -sum(mavly_credits) from public.credit_transactions
             where transaction_type in (
                 'actual_usage', 'fixed_action_usage', 'infrastructure_usage'
             )
               and created_at >= p_since), 0),
        'creditsRefunded', coalesce((
            select sum(mavly_credits) from public.credit_transactions
             where transaction_type = 'refund'
               and created_at >= p_since), 0),
        'creditsReserved', coalesce((
            select sum(reserved_credits) from public.user_credit_accounts), 0),
        'pendingSettlements', coalesce((
            select count(*) from public.credit_transactions
             where status = 'pending' and created_at >= p_since), 0),
        'totalumCreditsConsumed', coalesce((
            select sum(totalum_credits) from public.credit_transactions
             where transaction_type in (
                 'actual_usage', 'fixed_action_usage', 'infrastructure_usage'
             )
               and created_at >= p_since), 0),
        'unmatchedUsage', coalesce((
            select count(*) from public.credit_usage_events
             where reconciliation_status in ('unmatched', 'pending', 'error')
               and recorded_at >= p_since), 0),
        'reconciliationDifferences', coalesce((
            select count(*) from public.totalum_credit_reconciliation
             where status in ('diff', 'error', 'unmatched')
               and created_at >= p_since), 0)
    ) into v_result;

    return v_result;
end;
$$;

revoke all on function public.admin_credit_engine_summary(timestamptz)
from public, anon, authenticated;
grant execute on function public.admin_credit_engine_summary(timestamptz)
to authenticated;

commit;
