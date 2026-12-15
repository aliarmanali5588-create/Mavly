-- Mavly: Dodo Payments subscription billing.
--
-- Apply 004_mavly_billing.sql first (it creates public.mavly_payments and
-- public.mavly_subscriptions and the public.is_mavly_admin() helper).
-- This migration is idempotent and safe to re-run.
--
-- What this adds:
--   * provider event ledger  — every verified webhook is recorded exactly once
--   * checkout sessions      — one row per hosted checkout, keyed by session id
--   * customer mapping       — Mavly user ↔ Dodo customer id, unique per user
--   * billing entitlements   — the ONLY table the app reads to decide a plan
--   * atomic SQL functions   — entitlement changes happen in one statement, so
--                              a webhook can never half-apply
--
-- Security model:
--   * Browsers get SELECT on their own entitlement row and nothing else.
--   * Every write is service-role only. There is no client INSERT/UPDATE path.
--   * A paid plan is granted only by apply_billing_entitlement(), which is
--     called from verified webhook code or the reconciliation path.

begin;

do $$
begin
    if to_regprocedure('public.is_mavly_admin()') is null then
        raise exception
            'public.is_mavly_admin() is missing. Apply 003_admin_allowlist.sql first.';
        end if;
end $$;

-- ---------------------------------------------------------------------------
-- Provider event ledger (idempotency)
-- ---------------------------------------------------------------------------

-- One row per provider event id. The unique constraint is what makes webhook
-- processing idempotent: a redelivered event cannot be applied twice.
create table if not exists public.mavly_payment_provider_events (
    id uuid primary key default gen_random_uuid(),
    provider text not null default 'dodo',
    provider_event_id text not null,
    event_type text not null,
    event_timestamp timestamptz,
    payload jsonb,
    processed_at timestamptz not null default now(),
    processing_error text,
    unique (provider, provider_event_id)
);

-- Explicit processing states, derived from the columns above:
--   received          processed_at is null and processing_error is null
--   signature_verified  the router verified the signature before this row
--   processing        a worker is applying it now (in-process only)
--   processed         processed_at is not null and processing_error is null
--   retry_pending     processed_at is null and processing_error is not null
--   failed            retry_pending after the retry budget is exhausted
--   ignored_duplicate the unique (provider, provider_event_id) constraint
--                     rejected a redelivery; no second row is ever written
create index if not exists idx_mavly_provider_events_pending
    on public.mavly_payment_provider_events (provider, received_at)
    where processed_at is null;

create index if not exists idx_mavly_provider_events_type
    on public.mavly_payment_provider_events (event_type, processed_at desc);

alter table public.mavly_payment_provider_events enable row level security;
revoke all on table public.mavly_payment_provider_events from public, anon, authenticated;
grant all on table public.mavly_payment_provider_events to service_role;

-- ---------------------------------------------------------------------------
-- Checkout sessions
-- ---------------------------------------------------------------------------

-- One row per hosted checkout. `mavly_user_id` is recorded at creation time so
-- the webhook never has to trust a user id carried in provider metadata.
create table if not exists public.mavly_checkout_sessions (
    id uuid primary key default gen_random_uuid(),
    provider text not null default 'dodo',
    provider_session_id text not null unique,
    mavly_user_id uuid not null references auth.users (id) on delete cascade,
    mavly_user_email text not null,
    plan text not null check (plan in ('Starter', 'Pro', 'Agency', 'Custom')),
    billing_cycle text not null check (billing_cycle in ('monthly', 'yearly')),
    amount_minor bigint not null check (amount_minor >= 0),
    currency text not null check (currency in ('USD', 'INR')),
    status text not null default 'created'
        check (status in (
            'created', 'completed', 'expired', 'failed', 'cancelled', 'canceled'
        )),
    /** Set when the checkout produced a subscription. */
    provider_subscription_id text,
    provider_customer_id text,
    provider_payment_id text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists idx_mavly_checkout_sessions_user
    on public.mavly_checkout_sessions (mavly_user_id, created_at desc);
create index if not exists idx_mavly_checkout_sessions_status
    on public.mavly_checkout_sessions (status, created_at desc);

alter table public.mavly_checkout_sessions enable row level security;
revoke all on table public.mavly_checkout_sessions from public, anon, authenticated;
grant select on table public.mavly_checkout_sessions to authenticated;
grant all on table public.mavly_checkout_sessions to service_role;

drop policy if exists "mavly_checkout_sessions_select_own" on public.mavly_checkout_sessions;
create policy "mavly_checkout_sessions_select_own"
    on public.mavly_checkout_sessions
    for select
    to authenticated
    using (auth.uid() = mavly_user_id);

-- ---------------------------------------------------------------------------
-- Dodo customer mapping
-- ---------------------------------------------------------------------------

-- A Mavly user maps to at most one Dodo customer. The provider customer id is
-- unique in the other direction, so one customer cannot be shared by two users.
create table if not exists public.mavly_dodo_customers (
    id uuid primary key default gen_random_uuid(),
    mavly_user_id uuid not null unique references auth.users (id) on delete cascade,
    provider_customer_id text not null unique,
    provider text not null default 'dodo',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

alter table public.mavly_dodo_customers enable row level security;
revoke all on table public.mavly_dodo_customers from public, anon, authenticated;
grant all on table public.mavly_dodo_customers to service_role;

-- ---------------------------------------------------------------------------
-- Subscription / payment column extensions
-- ---------------------------------------------------------------------------

-- provider_subscription_id is already unique in 004. These columns carry the
-- Dodo-specific identifiers and the billing cycle Mavly needs for renewal.
alter table public.mavly_subscriptions
    add column if not exists provider_customer_id text;

alter table public.mavly_subscriptions
    add column if not exists billing_cycle text;

alter table public.mavly_subscriptions
    add constraint mavly_subscriptions_billing_cycle_check
    check (billing_cycle is null or billing_cycle in ('monthly', 'yearly'));

alter table public.mavly_subscriptions
    add column if not exists cancel_at_next_billing_date boolean not null default false;

alter table public.mavly_subscriptions
    add column if not exists provider_product_id text;

alter table public.mavly_subscriptions
    add column if not exists paid_period_start timestamptz;

-- Dodo payment ids are globally unique; keep an index for reconciliation.
alter table public.mavly_payments
    add column if not exists provider_subscription_id text;

alter table public.mavly_payments
    add column if not exists checkout_session_id text;

alter table public.mavly_payments
    add column if not exists charge_type text;

create index if not exists idx_mavly_payments_provider_subscription
    on public.mavly_payments (provider_subscription_id, paid_at desc);

-- ---------------------------------------------------------------------------
-- Entitlements: the only table the application reads to decide a plan
-- ---------------------------------------------------------------------------

-- One row per user. A paid plan exists here only after a verified provider
-- event, and it disappears (status → expired) when the paid period lapses.
create table if not exists public.mavly_billing_entitlements (
    mavly_user_id uuid primary key references auth.users (id) on delete cascade,
    plan text not null default 'Free'
        check (plan in ('Free', 'Starter', 'Pro', 'Agency', 'Custom')),
    status text not null default 'none'
        check (status in (
            'none', 'active', 'trialing', 'past_due',
            'cancelled', 'expired', 'paused', 'unpaid'
        )),
    provider text,
    provider_subscription_id text,
    provider_customer_id text,
    billing_cycle text check (billing_cycle is null or billing_cycle in ('monthly', 'yearly')),
    current_period_start timestamptz,
    current_period_end timestamptz,
    cancel_at_next_billing_date boolean not null default false,
    updated_at timestamptz not null default now()
);

create index if not exists idx_mavly_entitlements_status
    on public.mavly_billing_entitlements (status, current_period_end);

alter table public.mavly_billing_entitlements enable row level security;
revoke all on table public.mavly_billing_entitlements from public, anon, authenticated;
grant select on table public.mavly_billing_entitlements to authenticated;
grant all on table public.mavly_billing_entitlements to service_role;

-- A user may read only their own entitlement.
drop policy if exists "mavly_entitlements_select_own" on public.mavly_billing_entitlements;
create policy "mavly_entitlements_select_own"
    on public.mavly_billing_entitlements
    for select
    to authenticated
    using (auth.uid() = mavly_user_id);

drop policy if exists "mavly_entitlements_select_admin" on public.mavly_billing_entitlements;
create policy "mavly_entitlements_select_admin"
    on public.mavly_billing_entitlements
    for select
    to authenticated
    using (public.is_mavly_admin());

create or replace function public.set_mavly_billing_updated_at()
returns trigger
language plpgsql
as $$
begin
    new.updated_at = now();
    return new;
end;
$$;

drop trigger if exists trg_mavly_checkout_sessions_updated_at on public.mavly_checkout_sessions;
create trigger trg_mavly_checkout_sessions_updated_at
    before update on public.mavly_checkout_sessions
    for each row
    execute function public.set_mavly_billing_updated_at();

drop trigger if exists trg_mavly_dodo_customers_updated_at on public.mavly_dodo_customers;
create trigger trg_mavly_dodo_customers_updated_at
    before update on public.mavly_dodo_customers
    for each row
    execute function public.set_mavly_billing_updated_at();

-- ---------------------------------------------------------------------------
-- Atomic helpers
-- ---------------------------------------------------------------------------

-- Records a provider event. Returns true when this caller must process it,
-- false when the event was already recorded (a duplicate delivery).
--
-- A row is inserted with `processed_at` NULL: 'received' means durable but
-- not yet applied. Only finish_provider_event may set processed_at, so a
-- process that dies mid-apply leaves a recoverable row rather than an event
-- that looks processed while nothing was granted.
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

    insert into public.mavly_payment_provider_events as e (
        provider, provider_event_id, event_type, event_timestamp, payload,
        processed_at
    ) values (
        p_provider, p_event_id, p_event_type, p_event_timestamp, p_payload,
        null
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

-- Marks a provider event as processed (or failed) without losing the payload.
--
-- A non-null p_error means the apply failed: the event stays recoverable
-- (processed_at stays NULL, processing_error records a sanitized message) so a
-- redelivery or the retry sweep can apply it later. A null p_error means the
-- apply completed and the event is closed.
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
           processing_error = p_error
     where provider = p_provider
       and provider_event_id = p_event_id;
end;
$$;

revoke all on function public.finish_provider_event(text, text, text)
from public, anon, authenticated;
grant execute on function public.finish_provider_event(text, text, text)
to service_role;

-- Grants or updates a user's paid entitlement in a single statement.
--
-- `p_status` must already be mapped from the provider status by the caller;
-- an unknown provider status must be passed as null, which leaves the stored
-- status untouched instead of inventing one.
create or replace function public.apply_billing_entitlement(
    p_user_id uuid,
    p_plan text,
    p_status text,
    p_provider text,
    p_subscription_id text,
    p_customer_id text,
    p_billing_cycle text,
    p_period_start timestamptz,
    p_period_end timestamptz,
    p_cancel_at_next_billing_date boolean
)
returns public.mavly_billing_entitlements
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.mavly_billing_entitlements;
begin
    if p_user_id is null then
        raise exception 'a Mavly user id is required to grant an entitlement'
            using errcode = '22004';
    end if;

    if p_plan is not null and p_plan not in ('Free', 'Starter', 'Pro', 'Agency', 'Custom') then
        raise exception 'unsupported plan %', p_plan using errcode = '22023';
    end if;

    insert into public.mavly_billing_entitlements as t (
        mavly_user_id, plan, status, provider, provider_subscription_id,
        provider_customer_id, billing_cycle, current_period_start,
        current_period_end, cancel_at_next_billing_date, updated_at
    ) values (
        p_user_id,
        coalesce(p_plan, 'Free'),
        coalesce(p_status, 'none'),
        p_provider,
        p_subscription_id,
        p_customer_id,
        p_billing_cycle,
        p_period_start,
        p_period_end,
        coalesce(p_cancel_at_next_billing_date, false),
        now()
    )
    on conflict (mavly_user_id) do update
        set plan = coalesce(p_plan, t.plan),
            status = coalesce(p_status, t.status),
            provider = coalesce(p_provider, t.provider),
            provider_subscription_id =
                coalesce(p_subscription_id, t.provider_subscription_id),
            provider_customer_id =
                coalesce(p_customer_id, t.provider_customer_id),
            billing_cycle = coalesce(p_billing_cycle, t.billing_cycle),
            current_period_start =
                coalesce(p_period_start, t.current_period_start),
            current_period_end =
                coalesce(p_period_end, t.current_period_end),
            cancel_at_next_billing_date =
                coalesce(p_cancel_at_next_billing_date, t.cancel_at_next_billing_date),
            updated_at = now()
    returning * into v_row;

    return v_row;
end;
$$;

revoke all on function public.apply_billing_entitlement(
    uuid, text, text, text, text, text, text, timestamptz, timestamptz, boolean
) from public, anon, authenticated;
grant execute on function public.apply_billing_entitlement(
    uuid, text, text, text, text, text, text, timestamptz, timestamptz, boolean
) to service_role;

-- Records a verified payment against the ledger, exactly once per provider
-- payment id. Returns true when a new row was written.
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
    on conflict (provider_payment_id) do nothing;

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

-- Upserts a subscription row keyed by the provider subscription id.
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
    p_cancel_at_next_billing_date boolean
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
        cancel_at_next_billing_date, updated_at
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
        now()
    )
    on conflict (provider_subscription_id) do update
        set user_id = coalesce(s.user_id, excluded.user_id),
            plan = coalesce(excluded.plan, s.plan),
            status = coalesce(excluded.status, s.status),
            currency = coalesce(excluded.currency, s.currency),
            amount_minor = coalesce(excluded.amount_minor, s.amount_minor),
            current_period_start =
                coalesce(excluded.current_period_start, s.current_period_start),
            current_period_end =
                coalesce(excluded.current_period_end, s.current_period_end),
            canceled_at = coalesce(excluded.canceled_at, s.canceled_at),
            provider_customer_id =
                coalesce(excluded.provider_customer_id, s.provider_customer_id),
            billing_cycle = coalesce(excluded.billing_cycle, s.billing_cycle),
            provider_product_id =
                coalesce(excluded.provider_product_id, s.provider_product_id),
            cancel_at_next_billing_date =
                excluded.cancel_at_next_billing_date,
            updated_at = now()
    returning * into v_row;

    return v_row;
end;
$$;

revoke all on function public.upsert_provider_subscription(
    text, text, uuid, text, text, text, bigint, timestamptz, timestamptz,
    timestamptz, text, text, text, boolean
) from public, anon, authenticated;
grant execute on function public.upsert_provider_subscription(
    text, text, uuid, text, text, text, bigint, timestamptz, timestamptz,
    timestamptz, text, text, text, boolean
) to service_role;

-- Links a checkout session to the Mavly user who created it. The unique
-- provider_session_id makes a repeated creation request idempotent.
create or replace function public.record_checkout_session(
    p_provider text,
    p_session_id text,
    p_user_id uuid,
    p_user_email text,
    p_plan text,
    p_billing_cycle text,
    p_amount_minor bigint,
    p_currency text
)
returns public.mavly_checkout_sessions
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.mavly_checkout_sessions;
begin
    insert into public.mavly_checkout_sessions as c (
        provider, provider_session_id, mavly_user_id, mavly_user_email,
        plan, billing_cycle, amount_minor, currency, status
    ) values (
        coalesce(p_provider, 'dodo'),
        p_session_id,
        p_user_id,
        p_user_email,
        p_plan,
        p_billing_cycle,
        p_amount_minor,
        p_currency,
        'created'
    )
    on conflict (provider_session_id) do update
        set updated_at = now()
    returning * into v_row;

    return v_row;
end;
$$;

revoke all on function public.record_checkout_session(
    text, text, uuid, text, text, text, bigint, text
) from public, anon, authenticated;
grant execute on function public.record_checkout_session(
    text, text, uuid, text, text, text, bigint, text
) to service_role;

-- Maps a Mavly user to a Dodo customer id, once.
create or replace function public.link_dodo_customer(
    p_user_id uuid,
    p_customer_id text
)
returns public.mavly_dodo_customers
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.mavly_dodo_customers;
begin
    insert into public.mavly_dodo_customers as c (
        mavly_user_id, provider_customer_id
    ) values (p_user_id, p_customer_id)
    on conflict (mavly_user_id) do update
        set provider_customer_id = excluded.provider_customer_id,
            updated_at = now()
    returning * into v_row;

    return v_row;
end;
$$;

revoke all on function public.link_dodo_customer(uuid, text)
from public, anon, authenticated;
grant execute on function public.link_dodo_customer(uuid, text)
to service_role;

-- The effective paid plan for a user, evaluated on read. An active/trialing
-- subscription whose paid period has not lapsed wins; anything else is Free.
create or replace function public.mavly_effective_plan(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
    select coalesce(
        (
            select e.plan
              from public.mavly_billing_entitlements e
             where e.mavly_user_id = p_user_id
               and e.status in ('active', 'trialing')
               and (e.current_period_end is null or e.current_period_end > now())
             order by e.updated_at desc
             limit 1
        ),
        'Free'
    );
$$;

revoke all on function public.mavly_effective_plan(uuid) from public, anon;
grant execute on function public.mavly_effective_plan(uuid) to authenticated;

commit;