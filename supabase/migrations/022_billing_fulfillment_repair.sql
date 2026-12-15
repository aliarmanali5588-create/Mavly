-- Mavly: repair the billing fulfillment chain.
--
-- Apply after 021 (all earlier billing/credit migrations must exist).
-- This migration is idempotent and safe to re-run.
--
-- Why this migration exists
-- -------------------------
-- 006_admin_payments.sql creates public.mavly_payment_provider_events first,
-- with columns (id, provider, provider_event_id, event_type, payload,
-- processing_status, received_at, processed_at). 011_dodo_billing.sql then
-- uses `create table if not exists` for the same table and adds the Dodo
-- columns only in that skipped CREATE statement. On every deployment that
-- applied 006 before 011 — every deployment — the table therefore never got
-- `event_timestamp` or `processing_error`.
--
-- The result was total, silent fulfillment failure:
--   * record_provider_event() inserts event_timestamp  -> 42703 undefined_column
--   * finish_provider_event() writes processing_error  -> 42703 undefined_column
-- Every verified webhook was rejected by the database, the router only logged
-- it, and the customer was charged with nothing granted. This migration adds
-- the missing columns, makes processed_at nullable (011 declared it NOT NULL
-- default now(), which would also reject a "received but not applied" row),
-- and recreates the affected functions.
--
-- It also closes two smaller correctness gaps found in the audit:
--   * record_provider_payment() ignored a later status for a payment already
--     recorded (on conflict do nothing), so payment history could stay
--     'pending' forever after a processing -> succeeded transition.
--   * upsert_provider_subscription() had no out-of-order guard, so a delayed
--     webhook could regress a newer subscription state.
--
-- Nothing here changes prices, plans, product ids or credit quantities.

begin;

-- ---------------------------------------------------------------------------
-- Preconditions
-- ---------------------------------------------------------------------------

do $$
begin
    if to_regclass('public.mavly_payment_provider_events') is null then
        raise exception
            'public.mavly_payment_provider_events is missing. Apply 006_admin_payments.sql and 011_dodo_billing.sql first.';
    end if;
    if to_regclass('public.mavly_subscriptions') is null then
        raise exception
            'public.mavly_subscriptions is missing. Apply 004_mavly_billing.sql first.';
    end if;
    if to_regclass('public.mavly_credit_pack_purchases') is null then
        raise exception
            'public.mavly_credit_pack_purchases is missing. Apply 012_credit_packs.sql first.';
    end if;
end $$;

-- ---------------------------------------------------------------------------
-- Provider event ledger: restore every column 011 assumes
-- ---------------------------------------------------------------------------

alter table public.mavly_payment_provider_events
    add column if not exists event_timestamp timestamptz;

alter table public.mavly_payment_provider_events
    add column if not exists processing_error text;

alter table public.mavly_payment_provider_events
    add column if not exists received_at timestamptz not null default now();

alter table public.mavly_payment_provider_events
    add column if not exists processing_status text not null default 'received';

-- 011 declared processed_at NOT NULL default now(), which contradicts the
-- "received but not applied" row its own function inserts. A NULL processed_at
-- is the recoverable state; make it explicit and drop the misleading default.
alter table public.mavly_payment_provider_events
    alter column processed_at drop not null;
alter table public.mavly_payment_provider_events
    alter column processed_at drop default;

do $$
begin
    if not exists (
        select 1
          from pg_constraint
         where conrelid = 'public.mavly_payment_provider_events'::regclass
           and conname = 'mavly_payment_provider_events_processing_status_check'
    ) then
        alter table public.mavly_payment_provider_events
            add constraint mavly_payment_provider_events_processing_status_check
            check (processing_status in ('received', 'processed', 'ignored', 'failed'));
    end if;
end $$;

-- Close pre-integration placeholder rows (no payload means nothing to apply).
-- A row with a payload and no processed_at is a real recoverable event and is
-- deliberately left open for the retry sweep.
update public.mavly_payment_provider_events
   set processed_at = coalesce(processed_at, received_at),
       processing_status = 'processed'
 where payload is null
   and processed_at is null;

create index if not exists idx_mavly_provider_events_pending
    on public.mavly_payment_provider_events (provider, received_at)
    where processed_at is null;

create index if not exists idx_mavly_provider_events_type
    on public.mavly_payment_provider_events (event_type, processed_at desc);

-- ---------------------------------------------------------------------------
-- Subscriptions: out-of-order protection
-- ---------------------------------------------------------------------------

alter table public.mavly_subscriptions
    add column if not exists last_provider_event_at timestamptz;

-- 011 added this constraint without an existence guard, so a re-run failed.
-- Re-add it only when it is missing.
do $$
begin
    if not exists (
        select 1
          from pg_constraint
         where conrelid = 'public.mavly_subscriptions'::regclass
           and conname = 'mavly_subscriptions_billing_cycle_check'
    ) then
        alter table public.mavly_subscriptions
            add constraint mavly_subscriptions_billing_cycle_check
            check (billing_cycle is null or billing_cycle in ('monthly', 'yearly'));
    end if;
end $$;

-- ---------------------------------------------------------------------------
-- Atomic helpers (recreated with the repaired columns)
-- ---------------------------------------------------------------------------

create or replace function public.record_provider_event(
    p_provider text,
    p_event_id text,
    p_event_type text,
    p_event_timestamp timestamptz,
    p_payload jsonb
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_inserted boolean := false;
begin
    if p_provider is null or p_event_id is null or p_event_type is null then
        raise exception 'provider, event id and event type are required'
            using errcode = '22004';
    end if;

    -- processed_at is explicitly NULL: the event is durable but not applied.
    -- Only finish_provider_event() closes it, so a crash mid-apply leaves a
    -- recoverable row instead of one that looks processed.
    insert into public.mavly_payment_provider_events as e (
        provider, provider_event_id, event_type, event_timestamp, payload,
        processing_status, processed_at
    ) values (
        p_provider, p_event_id, p_event_type, p_event_timestamp, p_payload,
        'received', null
    )
    on conflict (provider, provider_event_id) do nothing;

    get diagnostics v_inserted = row_count;
    return v_inserted;
end;
$$;

revoke all on function public.record_provider_event(text, text, text, timestamptz, jsonb)
from public, anon, authenticated;
grant execute on function public.record_provider_event(text, text, text, timestamptz, jsonb)
to service_role;

create or replace function public.finish_provider_event(
    p_provider text,
    p_event_id text,
    p_error text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
    update public.mavly_payment_provider_events
       set processed_at = case when p_error is null then now() else null end,
           processing_status = case when p_error is null then 'processed' else 'received' end,
           processing_error = p_error
     where provider = p_provider
       and provider_event_id = p_event_id;
end;
$$;

revoke all on function public.finish_provider_event(text, text, text)
from public, anon, authenticated;
grant execute on function public.finish_provider_event(text, text, text)
to service_role;

-- Records/updates a payment and never regresses its terminal state.
--
-- A `processing` event followed by `succeeded` used to leave the row pending
-- forever because the conflict branch did nothing. A delayed `processing`
-- event arriving after `succeeded` must not downgrade it either, so status
-- only moves forward:
--   pending  -> succeeded | failed | cancelled
--   failed/cancelled -> stays failed/cancelled
--   succeeded -> stays succeeded
create or replace function public.record_provider_payment(
    p_provider text,
    p_provider_payment_id text,
    p_user_id uuid,
    p_user_email text,
    p_plan text,
    p_amount_minor bigint,
    p_currency text,
    p_status text,
    p_description text,
    p_paid_at timestamptz,
    p_subscription_id text,
    p_checkout_session_id text,
    p_charge_type text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_inserted boolean := false;
begin
    insert into public.mavly_payments as p (
        provider, provider_payment_id, user_id, user_email, plan,
        amount_minor, currency, status, description, paid_at,
        provider_subscription_id, checkout_session_id, charge_type
    ) values (
        coalesce(p_provider, 'dodo'),
        p_provider_payment_id,
        p_user_id,
        p_user_email,
        p_plan,
        coalesce(p_amount_minor, 0),
        p_currency,
        coalesce(p_status, 'pending'),
        p_description,
        p_paid_at,
        p_subscription_id,
        p_checkout_session_id,
        p_charge_type
    )
    on conflict (provider_payment_id) do update
        set user_id = coalesce(p.user_id, excluded.user_id),
            user_email = coalesce(p.user_email, excluded.user_email),
            plan = coalesce(p.plan, excluded.plan),
            amount_minor = case
                when excluded.amount_minor > 0 then excluded.amount_minor
                else p.amount_minor
            end,
            currency = coalesce(excluded.currency, p.currency),
            status = case
                when p.status = 'succeeded' then p.status
                when excluded.status = 'succeeded' then excluded.status
                when p.status in ('failed', 'cancelled', 'canceled') then p.status
                else coalesce(excluded.status, p.status)
            end,
            description = coalesce(p.description, excluded.description),
            paid_at = coalesce(p.paid_at, excluded.paid_at),
            provider_subscription_id =
                coalesce(p.provider_subscription_id, excluded.provider_subscription_id),
            checkout_session_id =
                coalesce(p.checkout_session_id, excluded.checkout_session_id),
            charge_type = coalesce(p.charge_type, excluded.charge_type),
            updated_at = now();

    get diagnostics v_inserted = row_count;
    return v_inserted;
end;
$$;

revoke all on function public.record_provider_payment(
    text, text, uuid, text, text, bigint, text, text, text, timestamptz,
    text, text, text
) from public, anon, authenticated;
grant execute on function public.record_provider_payment(
    text, text, uuid, text, text, bigint, text, text, text, timestamptz,
    text, text, text
) to service_role;

-- Replaces the 14-argument version with an event-time aware one.
drop function if exists public.upsert_provider_subscription(
    text, text, uuid, text, text, text, bigint, timestamptz, timestamptz,
    timestamptz, text, text, text, boolean
);

create or replace function public.upsert_provider_subscription(
    p_provider text,
    p_subscription_id text,
    p_user_id uuid,
    p_plan text,
    p_status text,
    p_currency text,
    p_amount_minor bigint,
    p_period_start timestamptz,
    p_period_end timestamptz,
    p_cancelled_at timestamptz,
    p_customer_id text,
    p_billing_cycle text,
    p_product_id text,
    p_cancel_at_next_billing_date boolean,
    p_event_at timestamptz
)
returns public.mavly_subscriptions
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.mavly_subscriptions;
begin
    insert into public.mavly_subscriptions as s (
        provider, provider_subscription_id, user_id, plan, status,
        currency, amount_minor, current_period_start, current_period_end,
        canceled_at, provider_customer_id, billing_cycle, provider_product_id,
        cancel_at_next_billing_date, last_provider_event_at, updated_at
    ) values (
        coalesce(p_provider, 'dodo'),
        p_subscription_id,
        p_user_id,
        p_plan,
        coalesce(p_status, 'active'),
        p_currency,
        p_amount_minor,
        p_period_start,
        p_period_end,
        p_cancelled_at,
        p_customer_id,
        p_billing_cycle,
        p_product_id,
        coalesce(p_cancel_at_next_billing_date, false),
        p_event_at,
        now()
    )
    on conflict (provider_subscription_id) do update
        -- Out-of-order guard: a delayed event may only fill gaps, never
        -- regress state that a newer event already applied. `s` is the stored
        -- row, `excluded` is the incoming event.
        set user_id = coalesce(s.user_id, excluded.user_id),
            plan = case
                when excluded.last_provider_event_at is null
                  or s.last_provider_event_at is null
                  or excluded.last_provider_event_at >= s.last_provider_event_at
                    then coalesce(excluded.plan, s.plan)
                else s.plan
            end,
            status = case
                when excluded.last_provider_event_at is null
                  or s.last_provider_event_at is null
                  or excluded.last_provider_event_at >= s.last_provider_event_at
                    then coalesce(excluded.status, s.status)
                else s.status
            end,
            currency = coalesce(excluded.currency, s.currency),
            amount_minor = case
                when excluded.last_provider_event_at is null
                  or s.last_provider_event_at is null
                  or excluded.last_provider_event_at >= s.last_provider_event_at
                    then coalesce(excluded.amount_minor, s.amount_minor)
                else s.amount_minor
            end,
            current_period_start = case
                when excluded.last_provider_event_at is null
                  or s.last_provider_event_at is null
                  or excluded.last_provider_event_at >= s.last_provider_event_at
                    then coalesce(
                        excluded.current_period_start, s.current_period_start
                    )
                else s.current_period_start
            end,
            current_period_end = case
                when excluded.last_provider_event_at is null
                  or s.last_provider_event_at is null
                  or excluded.last_provider_event_at >= s.last_provider_event_at
                    then coalesce(excluded.current_period_end, s.current_period_end)
                else s.current_period_end
            end,
            canceled_at = case
                when excluded.last_provider_event_at is null
                  or s.last_provider_event_at is null
                  or excluded.last_provider_event_at >= s.last_provider_event_at
                    then coalesce(excluded.canceled_at, s.canceled_at)
                else s.canceled_at
            end,
            provider_customer_id =
                coalesce(excluded.provider_customer_id, s.provider_customer_id),
            billing_cycle = case
                when excluded.last_provider_event_at is null
                  or s.last_provider_event_at is null
                  or excluded.last_provider_event_at >= s.last_provider_event_at
                    then coalesce(excluded.billing_cycle, s.billing_cycle)
                else s.billing_cycle
            end,
            provider_product_id = case
                when excluded.last_provider_event_at is null
                  or s.last_provider_event_at is null
                  or excluded.last_provider_event_at >= s.last_provider_event_at
                    then coalesce(
                        excluded.provider_product_id, s.provider_product_id
                    )
                else s.provider_product_id
            end,
            cancel_at_next_billing_date = case
                when excluded.last_provider_event_at is null
                  or s.last_provider_event_at is null
                  or excluded.last_provider_event_at >= s.last_provider_event_at
                    then excluded.cancel_at_next_billing_date
                else s.cancel_at_next_billing_date
            end,
            last_provider_event_at = greatest(
                coalesce(s.last_provider_event_at, excluded.last_provider_event_at),
                coalesce(excluded.last_provider_event_at, s.last_provider_event_at)
            ),
            updated_at = now()
    returning * into v_row;

    return v_row;
end;
$$;

revoke all on function public.upsert_provider_subscription(
    text, text, uuid, text, text, text, bigint, timestamptz, timestamptz,
    timestamptz, text, text, text, boolean, timestamptz
) from public, anon, authenticated;
grant execute on function public.upsert_provider_subscription(
    text, text, uuid, text, text, text, bigint, timestamptz, timestamptz,
    timestamptz, text, text, text, boolean, timestamptz
) to service_role;

commit;
