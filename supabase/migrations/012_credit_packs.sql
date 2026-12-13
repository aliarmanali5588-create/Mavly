-- Mavly: one-time credit pack purchases.
--
-- Apply 011_dodo_billing.sql first (it creates the provider event ledger,
-- checkout sessions, entitlements and the atomic billing helpers).
-- This migration is idempotent and safe to re-run.
--
-- Why a new ledger exists:
--   Before this migration Mavly had no credit balance table at all; the
--   dashboard credit figures were sample data and credits existed only as
--   Totalum monthly caps (totalum_projects.credit_limits). A one-time credit
--   purchase needs a durable, append-only balance, so this adds one.
--
-- What is NOT changed:
--   * No subscription price, plan or credit rule is modified.
--   * totalum_projects.credit_limits is untouched; the generation worker keeps
--     reading it exactly as before.
--   * public.mavly_payments is reused as-is. A credit pack payment is stored
--     with purchase_type = 'credit_pack' and a NULL plan, which the existing
--     check constraints already allow.
--
-- Credit granting rules:
--   * Credits are written only by grant_pack_credits(), which is service-role
--     only and idempotent per provider payment id.
--   * A redelivered or concurrently processed webhook cannot double-grant:
--     the unique (provider, provider_payment_id) constraint is the gate.
--   * Failed, cancelled, pending or unverified payments never reach it.

begin;

do $$
begin
    if to_regclass('public.mavly_payment_provider_events') is null then
        raise exception
            'public.mavly_payment_provider_events is missing. Apply 011_dodo_billing.sql first.';
        end if;
    if to_regclass('public.mavly_payments') is null then
        raise exception
            'public.mavly_payments is missing. Apply 004_mavly_billing.sql first.';
        end if;
end $$;

-- ---------------------------------------------------------------------------
-- Credit packs: catalog mirror + purchase rows
-- ---------------------------------------------------------------------------

-- One row per pack purchase attempt. The unique provider_session_id makes a
-- repeated checkout request idempotent, and mavly_user_id is recorded while
-- the user is authenticated so the webhook never trusts client metadata.
create table if not exists public.mavly_credit_pack_purchases (
    id uuid primary key default gen_random_uuid(),
    provider text not null default 'dodo',
    provider_session_id text not null unique,
    mavly_user_id uuid not null references auth.users (id) on delete cascade,
    mavly_user_email text not null,
    pack_id text not null check (pack_id in (
        'mini', 'basic', 'growth', 'pro', 'business', 'enterprise'
    )),
    pack_name text not null,
    credits integer not null check (credits > 0),
    amount_minor bigint not null check (amount_minor >= 0),
    currency text not null check (currency in ('USD', 'INR')),
    status text not null default 'created'
        check (status in (
            'created', 'completed', 'expired', 'failed', 'cancelled', 'canceled'
        )),
    provider_payment_id text,
    granted_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists idx_mavly_credit_purchases_user
    on public.mavly_credit_pack_purchases (mavly_user_id, created_at desc);
create index if not exists idx_mavly_credit_purchases_status
    on public.mavly_credit_pack_purchases (status, created_at desc);
create index if not exists idx_mavly_credit_purchases_payment
    on public.mavly_credit_pack_purchases (provider_payment_id);

alter table public.mavly_credit_pack_purchases enable row level security;
revoke all on table public.mavly_credit_pack_purchases from public, anon, authenticated;
grant select on table public.mavly_credit_pack_purchases to authenticated;
grant all on table public.mavly_credit_pack_purchases to service_role;

drop policy if exists "mavly_credit_purchases_select_own"
    on public.mavly_credit_pack_purchases;
create policy "mavly_credit_purchases_select_own"
    on public.mavly_credit_pack_purchases
    for select
    to authenticated
    using (auth.uid() = mavly_user_id);

-- ---------------------------------------------------------------------------
-- Append-only credit ledger
-- ---------------------------------------------------------------------------

-- Every grant is one row. The balance is the SUM of the deltas, so the ledger
-- is auditable and a grant can never be silently overwritten.
create table if not exists public.mavly_credit_transactions (
    id uuid primary key default gen_random_uuid(),
    mavly_user_id uuid not null references auth.users (id) on delete cascade,
    provider text not null default 'dodo',
    provider_payment_id text,
    /** 'pack_purchase' for one-time packs; kept open for future sources. */
    source text not null default 'pack_purchase'
        check (source in ('pack_purchase', 'subscription_grant', 'adjustment')),
    pack_id text check (pack_id is null or pack_id in (
        'mini', 'basic', 'growth', 'pro', 'business', 'enterprise'
    )),
    credits integer not null check (credits <> 0),
    description text,
    created_at timestamptz not null default now(),
    -- A provider payment may grant credits exactly once, ever.
    unique (provider, provider_payment_id)
);

create index if not exists idx_mavly_credit_tx_user
    on public.mavly_credit_transactions (mavly_user_id, created_at desc);

alter table public.mavly_credit_transactions enable row level security;
revoke all on table public.mavly_credit_transactions from public, anon, authenticated;
grant select on table public.mavly_credit_transactions to authenticated;
grant all on table public.mavly_credit_transactions to service_role;

drop policy if exists "mavly_credit_tx_select_own" on public.mavly_credit_transactions;
create policy "mavly_credit_tx_select_own"
    on public.mavly_credit_transactions
    for select
    to authenticated
    using (auth.uid() = mavly_user_id);

-- Cached balance for fast reads. It is only ever moved by
-- grant_pack_credits(), in the same transaction as the ledger insert.
create table if not exists public.mavly_credit_balances (
    mavly_user_id uuid primary key references auth.users (id) on delete cascade,
    balance integer not null default 0 check (balance >= 0),
    lifetime_granted integer not null default 0 check (lifetime_granted >= 0),
    updated_at timestamptz not null default now()
);

alter table public.mavly_credit_balances enable row level security;
revoke all on table public.mavly_credit_balances from public, anon, authenticated;
grant select on table public.mavly_credit_balances to authenticated;
grant all on table public.mavly_credit_balances to service_role;

drop policy if exists "mavly_credit_balances_select_own"
    on public.mavly_credit_balances;
create policy "mavly_credit_balances_select_own"
    on public.mavly_credit_balances
    for select
    to authenticated
    using (auth.uid() = mavly_user_id);

drop trigger if exists trg_mavly_credit_purchases_updated_at
    on public.mavly_credit_pack_purchases;
create trigger trg_mavly_credit_purchases_updated_at
    before update on public.mavly_credit_pack_purchases
    for each row
    execute function public.set_mavly_billing_updated_at();

-- ---------------------------------------------------------------------------
-- Atomic helpers
-- ---------------------------------------------------------------------------

-- Records a pack checkout. Returns the row; a repeated session id is a no-op
-- update so a double click cannot create two purchases.
create or replace function public.record_credit_pack_purchase(
    p_provider text,
    p_session_id text,
    p_user_id uuid,
    p_user_email text,
    p_pack_id text,
    p_pack_name text,
    p_credits integer,
    p_amount_minor bigint,
    p_currency text
)
returns public.mavly_credit_pack_purchases
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.mavly_credit_pack_purchases;
begin
    if p_user_id is null then
        raise exception 'a Mavly user id is required' using errcode = '22004';
    end if;
    if p_credits is null or p_credits <= 0 then
        raise exception 'credits must be positive' using errcode = '22023';
    end if;

    insert into public.mavly_credit_pack_purchases as c (
        provider, provider_session_id, mavly_user_id, mavly_user_email,
        pack_id, pack_name, credits, amount_minor, currency, status
    ) values (
        coalesce(p_provider, 'dodo'),
        p_session_id,
        p_user_id,
        p_user_email,
        p_pack_id,
        p_pack_name,
        p_credits,
        coalesce(p_amount_minor, 0),
        p_currency,
        'created'
    )
    on conflict (provider_session_id) do update
        set updated_at = now()
    returning * into v_row;

    return v_row;
end;
$$;

revoke all on function public.record_credit_pack_purchase(
    text, text, uuid, text, text, text, integer, bigint, text
) from public, anon, authenticated;
grant execute on function public.record_credit_pack_purchase(
    text, text, uuid, text, text, text, integer, bigint, text
) to service_role;

-- Grants credits for a verified successful payment, exactly once.
--
-- Returns true when the credits were granted by this call, false when the
-- payment had already been applied (a duplicate or concurrent redelivery).
-- The ledger insert and the balance update happen in one statement each, in
-- the same transaction, so a crash cannot leave a half-applied grant.
create or replace function public.grant_pack_credits(
    p_provider text,
    p_payment_id text,
    p_user_id uuid,
    p_pack_id text,
    p_credits integer,
    p_description text
)
returns boolean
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
    if p_credits is null or p_credits <= 0 then
        raise exception 'credits must be positive' using errcode = '22023';
    end if;

    insert into public.mavly_credit_transactions as t (
        mavly_user_id, provider, provider_payment_id, source, pack_id,
        credits, description
    ) values (
        p_user_id,
        coalesce(p_provider, 'dodo'),
        p_payment_id,
        'pack_purchase',
        p_pack_id,
        p_credits,
        p_description
    )
    on conflict (provider, provider_payment_id) do nothing;

    get diagnostics v_inserted = row_count;

    if not v_inserted then
        return false;
    end if;

    insert into public.mavly_credit_balances as b (
        mavly_user_id, balance, lifetime_granted, updated_at
    ) values (
        p_user_id, p_credits, p_credits, now()
    )
    on conflict (mavly_user_id) do update
        set balance = b.balance + excluded.balance,
            lifetime_granted = b.lifetime_granted + excluded.lifetime_granted,
            updated_at = now();

    return true;
end;
$$;

revoke all on function public.grant_pack_credits(text, text, uuid, text, integer, text)
from public, anon, authenticated;
grant execute on function public.grant_pack_credits(text, text, uuid, text, integer, text)
to service_role;

-- Marks a pack purchase completed and links its payment.
create or replace function public.complete_credit_pack_purchase(
    p_session_id text,
    p_payment_id text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
    update public.mavly_credit_pack_purchases
       set status = 'completed',
           provider_payment_id = p_payment_id,
           granted_at = now(),
           updated_at = now()
     where provider_session_id = p_session_id;
end;
$$;

revoke all on function public.complete_credit_pack_purchase(text, text)
from public, anon, authenticated;
grant execute on function public.complete_credit_pack_purchase(text, text)
to service_role;

-- Reads a balance, creating a zero row on first access.
create or replace function public.mavly_credit_balance(p_user_id uuid)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_balance integer;
begin
    select coalesce(
        (
            select b.balance
              from public.mavly_credit_balances b
             where b.mavly_user_id = p_user_id
        ),
        0
    ) into v_balance;

    return coalesce(v_balance, 0);
end;
$$;

revoke all on function public.mavly_credit_balance(uuid) from public, anon;
grant execute on function public.mavly_credit_balance(uuid) to authenticated;

commit;