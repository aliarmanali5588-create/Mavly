-- Mavly: Dodo Payments checkout reconstruction, plan-change safety,
-- payment currency/tax breakdown, and attempt verification tracking.
--
-- Apply after 026_github_app_lifecycle_webhooks.sql. Idempotent and safe to re-run.
-- Never deletes or mutates existing payment history or credit ledger rows.

begin;

do $$
begin
    if to_regclass('public.mavly_checkout_sessions') is null then
        raise exception 'public.mavly_checkout_sessions is missing. Apply 011_dodo_billing.sql first.';
    end if;
    if to_regclass('public.mavly_credit_pack_purchases') is null then
        raise exception 'public.mavly_credit_pack_purchases is missing. Apply 012_credit_packs.sql first.';
    end if;
    if to_regclass('public.mavly_payments') is null then
        raise exception 'public.mavly_payments is missing. Apply 004_mavly_billing.sql first.';
    end if;
    if to_regclass('public.credit_transactions') is null then
        raise exception 'public.credit_transactions is missing. Apply 013_credit_engine.sql first.';
    end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Checkout session reconstruction columns & constraints
-- ---------------------------------------------------------------------------

alter table public.mavly_checkout_sessions
    add column if not exists attempt_id text;
alter table public.mavly_checkout_sessions
    add column if not exists checkout_kind text not null default 'subscription';
alter table public.mavly_checkout_sessions
    add column if not exists product_id text;
alter table public.mavly_checkout_sessions
    add column if not exists checkout_url text;
alter table public.mavly_checkout_sessions
    add column if not exists provider_status text;
alter table public.mavly_checkout_sessions
    add column if not exists target_subscription_id text;
alter table public.mavly_checkout_sessions
    add column if not exists error_message text;
alter table public.mavly_checkout_sessions
    add column if not exists expires_at timestamptz;
alter table public.mavly_checkout_sessions
    add column if not exists completed_at timestamptz;

alter table public.mavly_checkout_sessions
    drop constraint if exists mavly_checkout_sessions_checkout_kind_check;
alter table public.mavly_checkout_sessions
    add constraint mavly_checkout_sessions_checkout_kind_check
    check (checkout_kind in ('subscription', 'plan_change', 'credit_pack'));

alter table public.mavly_checkout_sessions
    drop constraint if exists mavly_checkout_sessions_status_check;
alter table public.mavly_checkout_sessions
    add constraint mavly_checkout_sessions_status_check
    check (status in (
        'created', 'processing', 'requires_payment_action',
        'completed', 'expired', 'failed', 'cancelled', 'canceled'
    ));

create index if not exists idx_mavly_checkout_sessions_attempt
    on public.mavly_checkout_sessions (mavly_user_id, attempt_id)
    where attempt_id is not null;

create index if not exists idx_mavly_checkout_sessions_subscription
    on public.mavly_checkout_sessions (provider_subscription_id)
    where provider_subscription_id is not null;

-- ---------------------------------------------------------------------------
-- 2. Credit pack purchase tracking extensions
-- ---------------------------------------------------------------------------

alter table public.mavly_credit_pack_purchases
    add column if not exists attempt_id text;
alter table public.mavly_credit_pack_purchases
    add column if not exists product_id text;
alter table public.mavly_credit_pack_purchases
    add column if not exists checkout_url text;
alter table public.mavly_credit_pack_purchases
    add column if not exists provider_status text;
alter table public.mavly_credit_pack_purchases
    add column if not exists completed_at timestamptz;

alter table public.mavly_credit_pack_purchases
    drop constraint if exists mavly_credit_pack_purchases_status_check;
alter table public.mavly_credit_pack_purchases
    add constraint mavly_credit_pack_purchases_status_check
    check (status in (
        'created', 'processing', 'completed', 'expired',
        'failed', 'cancelled', 'canceled'
    ));

create index if not exists idx_mavly_credit_purchases_attempt
    on public.mavly_credit_pack_purchases (mavly_user_id, attempt_id)
    where attempt_id is not null;

-- ---------------------------------------------------------------------------
-- 3. Payment ledger breakdown extensions (adaptive currency + tax transparency)
-- ---------------------------------------------------------------------------

alter table public.mavly_payments
    add column if not exists tax_minor bigint;
alter table public.mavly_payments
    add column if not exists subtotal_minor bigint;
alter table public.mavly_payments
    add column if not exists settlement_currency text;
alter table public.mavly_payments
    add column if not exists payment_method_type text;
alter table public.mavly_payments
    add column if not exists provider_metadata jsonb not null default '{}'::jsonb;

-- ---------------------------------------------------------------------------
-- 4. Additive RPC helpers (preserves existing RPC signatures)
-- ---------------------------------------------------------------------------

create or replace function public.record_checkout_session_v2(
    p_provider text,
    p_session_id text,
    p_user_id uuid,
    p_user_email text,
    p_plan text,
    p_billing_cycle text,
    p_amount_minor bigint,
    p_currency text,
    p_attempt_id text default null,
    p_checkout_kind text default 'subscription',
    p_product_id text default null,
    p_checkout_url text default null,
    p_target_subscription_id text default null,
    p_expires_at timestamptz default null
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
        plan, billing_cycle, amount_minor, currency, status,
        attempt_id, checkout_kind, product_id, checkout_url,
        target_subscription_id, expires_at
    ) values (
        coalesce(p_provider, 'dodo'),
        p_session_id,
        p_user_id,
        p_user_email,
        p_plan,
        p_billing_cycle,
        p_amount_minor,
        p_currency,
        case when coalesce(p_checkout_kind, 'subscription') = 'plan_change'
             then 'requires_payment_action'
             else 'created' end,
        p_attempt_id,
        coalesce(p_checkout_kind, 'subscription'),
        p_product_id,
        p_checkout_url,
        p_target_subscription_id,
        p_expires_at
    )
    on conflict (provider_session_id) do update
        set attempt_id = coalesce(c.attempt_id, excluded.attempt_id),
            checkout_kind = coalesce(excluded.checkout_kind, c.checkout_kind),
            product_id = coalesce(excluded.product_id, c.product_id),
            checkout_url = coalesce(excluded.checkout_url, c.checkout_url),
            target_subscription_id = coalesce(excluded.target_subscription_id, c.target_subscription_id),
            expires_at = coalesce(excluded.expires_at, c.expires_at),
            updated_at = now()
    returning * into v_row;

    return v_row;
end;
$$;

revoke all on function public.record_checkout_session_v2(
    text, text, uuid, text, text, text, bigint, text,
    text, text, text, text, text, timestamptz
) from public, anon, authenticated;
grant execute on function public.record_checkout_session_v2(
    text, text, uuid, text, text, text, bigint, text,
    text, text, text, text, text, timestamptz
) to service_role;

create or replace function public.update_checkout_session_status(
    p_session_id text,
    p_status text,
    p_provider_status text default null,
    p_provider_payment_id text default null,
    p_provider_subscription_id text default null,
    p_provider_customer_id text default null,
    p_error_message text default null
)
returns public.mavly_checkout_sessions
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.mavly_checkout_sessions;
begin
    update public.mavly_checkout_sessions
       set status = case
               when status = 'completed' then 'completed'
               when p_status is not null then p_status
               else status
           end,
           provider_status = coalesce(p_provider_status, provider_status),
           provider_payment_id = coalesce(p_provider_payment_id, provider_payment_id),
           provider_subscription_id = coalesce(p_provider_subscription_id, provider_subscription_id),
           provider_customer_id = coalesce(p_provider_customer_id, provider_customer_id),
           error_message = coalesce(p_error_message, error_message),
           completed_at = case
               when coalesce(p_status, status) = 'completed' and completed_at is null then now()
               else completed_at
           end,
           updated_at = now()
     where provider_session_id = p_session_id
     returning * into v_row;

    return v_row;
end;
$$;

revoke all on function public.update_checkout_session_status(
    text, text, text, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.update_checkout_session_status(
    text, text, text, text, text, text, text
) to service_role;

create or replace function public.record_credit_pack_purchase_v2(
    p_provider text,
    p_session_id text,
    p_user_id uuid,
    p_user_email text,
    p_pack_id text,
    p_pack_name text,
    p_credits integer,
    p_amount_minor bigint,
    p_currency text,
    p_attempt_id text default null,
    p_product_id text default null,
    p_checkout_url text default null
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
        pack_id, pack_name, credits, amount_minor, currency, status,
        attempt_id, product_id, checkout_url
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
        'created',
        p_attempt_id,
        p_product_id,
        p_checkout_url
    )
    on conflict (provider_session_id) do update
        set attempt_id = coalesce(c.attempt_id, excluded.attempt_id),
            product_id = coalesce(excluded.product_id, c.product_id),
            checkout_url = coalesce(excluded.checkout_url, c.checkout_url),
            updated_at = now()
    returning * into v_row;

    return v_row;
end;
$$;

revoke all on function public.record_credit_pack_purchase_v2(
    text, text, uuid, text, text, text, integer, bigint, text,
    text, text, text
) from public, anon, authenticated;
grant execute on function public.record_credit_pack_purchase_v2(
    text, text, uuid, text, text, text, integer, bigint, text,
    text, text, text
) to service_role;

create or replace function public.update_provider_payment_details(
    p_provider_payment_id text,
    p_tax_minor bigint default null,
    p_subtotal_minor bigint default null,
    p_settlement_currency text default null,
    p_payment_method_type text default null,
    p_provider_metadata jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
    update public.mavly_payments
       set tax_minor = coalesce(p_tax_minor, tax_minor),
           subtotal_minor = coalesce(p_subtotal_minor, subtotal_minor),
           settlement_currency = coalesce(p_settlement_currency, settlement_currency),
           payment_method_type = coalesce(p_payment_method_type, payment_method_type),
           provider_metadata = coalesce(provider_metadata, '{}'::jsonb) || coalesce(p_provider_metadata, '{}'::jsonb),
           updated_at = now()
     where provider_payment_id = p_provider_payment_id;
end;
$$;

revoke all on function public.update_provider_payment_details(
    text, bigint, bigint, text, text, jsonb
) from public, anon, authenticated;
grant execute on function public.update_provider_payment_details(
    text, bigint, bigint, text, text, jsonb
) to service_role;

commit;
