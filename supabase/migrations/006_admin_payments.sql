-- Mavly: real Payments & Transactions data layer (provider-agnostic).
--
-- Apply 003_admin_allowlist.sql and 004_mavly_billing.sql first. This
-- migration is idempotent and safe to re-run.
--
-- Scope:
--   * Extend public.mavly_payments so it can store a complete payment record
--     from any provider without provider-specific column names. Dodo Payments
--     is the planned provider; nothing is integrated by this migration and no
--     existing billing rule, price or credit allocation is changed.
--   * Add a refunds table so full/partial refunds are stored as their own
--     verified rows instead of being invented in the UI.
--   * Add a durable provider-event table for future webhook idempotency.
--   * Add admin-only list/summary/detail/filter functions used by
--     /api/admin/payments, and publish mavly_payments to Supabase Realtime.
--
-- Amounts stay in the smallest currency unit and are never converted across
-- currencies. The admin API converts to major units for display only.

begin;

do $$
begin
    if to_regprocedure('public.is_mavly_admin()') is null then
        raise exception
            'public.is_mavly_admin() is missing. Apply 003_admin_allowlist.sql first.';
    end if;
    if to_regclass('public.mavly_payments') is null then
        raise exception
            'public.mavly_payments is missing. Apply 004_mavly_billing.sql before 006_admin_payments.sql.';
    end if;
end $$;

/* -------------------------------------------------------------------------- */
/* Provider-agnostic payment columns                                          */
/* -------------------------------------------------------------------------- */

alter table public.mavly_payments
    add column if not exists transaction_reference text,
    add column if not exists provider_invoice_id text,
    add column if not exists purchase_type text,
    add column if not exists plan_name text,
    add column if not exists payment_method text,
    add column if not exists provider_created_at timestamptz,
    add column if not exists captured_at timestamptz,
    add column if not exists refunded_at timestamptz;

-- A write must name its provider explicitly. Keeping the old Razorpay default
-- would silently label Dodo Payments rows as Razorpay.
alter table public.mavly_payments
    alter column provider drop default;

alter table public.mavly_payments
    drop constraint if exists mavly_payments_purchase_type_check;
alter table public.mavly_payments
    add constraint mavly_payments_purchase_type_check check (
        purchase_type is null
        or purchase_type in ('subscription', 'credit_pack', 'one_time', 'other')
    );

alter table public.mavly_payments
    drop constraint if exists mavly_payments_refund_status_check;
alter table public.mavly_payments
    add constraint mavly_payments_refund_status_check check (
        refund_status is null
        or refund_status in ('none', 'requested', 'pending', 'processed', 'failed')
    );

comment on column public.mavly_payments.provider is
    'Payment provider that owns this record (e.g. dodo). Written only by the trusted server-side payment writer.';
comment on column public.mavly_payments.transaction_reference is
    'Stable, provider-agnostic reference shown in the admin transaction table.';
comment on column public.mavly_payments.purchase_type is
    'subscription (plan purchase), credit_pack, one_time or other.';
comment on column public.mavly_payments.amount_minor is
    'Amount in the smallest currency unit (cents/paise). Never converted across currencies.';

create index if not exists idx_mavly_payments_status
    on public.mavly_payments (status, created_at desc);
create index if not exists idx_mavly_payments_plan
    on public.mavly_payments (plan, created_at desc);
create index if not exists idx_mavly_payments_provider_payment
    on public.mavly_payments (provider, provider_payment_id);
create index if not exists idx_mavly_payments_user_email_lower
    on public.mavly_payments (lower(user_email));
create index if not exists idx_mavly_payments_occurred_at
    on public.mavly_payments (
        coalesce(paid_at, provider_created_at, created_at) desc
    );

/* -------------------------------------------------------------------------- */
/* Refunds                                                                    */
/* -------------------------------------------------------------------------- */

create table if not exists public.mavly_payment_refunds (
    id uuid primary key default gen_random_uuid(),
    payment_id uuid not null
        references public.mavly_payments (id) on delete cascade,
    provider text not null,
    provider_refund_id text not null,
    amount_minor bigint not null check (amount_minor > 0),
    currency text not null check (currency in ('USD', 'INR')),
    status text not null default 'pending'
        check (status in (
            'requested', 'pending', 'processed', 'succeeded', 'failed', 'cancelled'
        )),
    reason text,
    provider_created_at timestamptz,
    processed_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (provider, provider_refund_id)
);

create index if not exists idx_mavly_payment_refunds_payment
    on public.mavly_payment_refunds (payment_id, created_at desc);

alter table public.mavly_payment_refunds enable row level security;

revoke all on table public.mavly_payment_refunds
    from public, anon, authenticated;
grant select on table public.mavly_payment_refunds to authenticated;
grant all on table public.mavly_payment_refunds to service_role;

drop policy if exists "mavly_payment_refunds_select_admin"
    on public.mavly_payment_refunds;
create policy "mavly_payment_refunds_select_admin"
    on public.mavly_payment_refunds
    for select
    to authenticated
    using (public.is_mavly_admin());

drop trigger if exists trg_mavly_payment_refunds_updated_at
    on public.mavly_payment_refunds;
create trigger trg_mavly_payment_refunds_updated_at
    before update on public.mavly_payment_refunds
    for each row
    execute function public.set_mavly_billing_updated_at();

/* -------------------------------------------------------------------------- */
/* Provider webhook event store (idempotency groundwork, not yet written)      */
/* -------------------------------------------------------------------------- */

-- No integration writes this table yet. It exists so the future Dodo
-- Payments webhook can record each provider event exactly once and process it
-- idempotently without a breaking migration.
create table if not exists public.mavly_payment_provider_events (
    id uuid primary key default gen_random_uuid(),
    provider text not null,
    provider_event_id text not null,
    event_type text not null,
    payload jsonb,
    processing_status text not null default 'received'
        check (processing_status in ('received', 'processed', 'ignored', 'failed')),
    received_at timestamptz not null default now(),
    processed_at timestamptz,
    unique (provider, provider_event_id)
);

alter table public.mavly_payment_provider_events enable row level security;

revoke all on table public.mavly_payment_provider_events
    from public, anon, authenticated;
grant all on table public.mavly_payment_provider_events to service_role;

comment on table public.mavly_payment_provider_events is
    'Durable provider-event log for idempotent payment webhooks. Server-only; no client role has access.';

/* -------------------------------------------------------------------------- */
/* Realtime                                                                   */
/* -------------------------------------------------------------------------- */

alter table public.mavly_payments replica identity full;

do $$
begin
    if exists (
        select 1 from pg_publication where pubname = 'supabase_realtime'
    ) then
        if not exists (
            select 1
            from pg_publication_tables
            where pubname = 'supabase_realtime'
              and schemaname = 'public'
              and tablename = 'mavly_payments'
        ) then
            alter publication supabase_realtime
                add table public.mavly_payments;
        end if;
    end if;
end $$;

/* -------------------------------------------------------------------------- */
/* Admin read model                                                           */
/* -------------------------------------------------------------------------- */

-- The single mapping from a provider payment state to the four statuses the
-- admin table renders. Only verified captured states count as succeeded; an
-- authorized payment stays pending. A refunded payment is never also counted
-- as revenue elsewhere.
create or replace function public.mavly_payment_ui_status(
    p_status text,
    p_refund_amount_minor bigint
)
returns text
language sql
immutable
set search_path = ''
as $$
    select case
        when coalesce(p_refund_amount_minor, 0) > 0 then 'Refunded'
        when lower(coalesce(p_status, '')) in ('refunded', 'partially_refunded')
            then 'Refunded'
        when lower(coalesce(p_status, '')) in ('captured', 'succeeded', 'paid')
            then 'Succeeded'
        when lower(coalesce(p_status, '')) in ('failed', 'cancelled', 'canceled')
            then 'Failed'
        else 'Pending'
    end;
$$;

revoke all on function public.mavly_payment_ui_status(text, bigint)
    from public, anon, authenticated;

-- Shared JSON shape for one payment row. Returns null when the row does not
-- exist. Not granted to client roles; used by the admin functions below.
create or replace function public.mavly_payment_admin_record(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
    select jsonb_build_object(
        'id', p.id,
        'provider', p.provider,
        'providerPaymentId', p.provider_payment_id,
        'providerOrderId', p.provider_order_id,
        'providerInvoiceId', p.provider_invoice_id,
        'transactionReference', p.transaction_reference,
        'userId', p.user_id,
        'userEmail', coalesce(
            nullif(btrim(p.user_email), ''),
            u.email
        ),
        'plan', p.plan,
        'planName', p.plan_name,
        'purchaseType', p.purchase_type,
        'amountMinor', p.amount_minor,
        'currency', p.currency,
        'providerStatus', p.status,
        'uiStatus', public.mavly_payment_ui_status(
            p.status,
            p.refund_amount_minor
        ),
        'refundStatus', p.refund_status,
        'refundAmountMinor', p.refund_amount_minor,
        'refundedAt', p.refunded_at,
        'paymentMethod', p.payment_method,
        'description', p.description,
        'paidAt', p.paid_at,
        'capturedAt', p.captured_at,
        'providerCreatedAt', p.provider_created_at,
        'createdAt', p.created_at,
        'updatedAt', p.updated_at
    )
    from public.mavly_payments p
    left join auth.users u on u.id = p.user_id
    where p.id = p_id;
$$;

revoke all on function public.mavly_payment_admin_record(uuid)
    from public, anon, authenticated;

-- Server-side search, filtering, pagination and the four summary-card counts.
-- Summary counts always describe the whole ledger, so the cards stay stable
-- while the administrator narrows the table with filters.
create or replace function public.admin_list_payments(
    p_search text default null,
    p_currency text default null,
    p_status text default null,
    p_plan text default null,
    p_date_days integer default null,
    p_limit integer default 50,
    p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
    v_offset integer := greatest(coalesce(p_offset, 0), 0);
    v_search text := nullif(btrim(coalesce(p_search, '')), '');
    v_currency text := upper(nullif(btrim(coalesce(p_currency, '')), ''));
    v_status text := nullif(btrim(coalesce(p_status, '')), '');
    v_plan text := nullif(btrim(coalesce(p_plan, '')), '');
    v_date_days integer := case
        when p_date_days is null or p_date_days <= 0 then null
        else least(p_date_days, 3650)
    end;
    v_result jsonb;
begin
    if not public.is_mavly_admin() then
        raise exception 'not authorized' using errcode = '42501';
    end if;

    if v_currency is not null and v_currency not in ('USD', 'INR') then
        raise exception 'invalid currency filter' using errcode = '22023';
    end if;

    if v_status is not null
       and lower(v_status) not in ('succeeded', 'pending', 'failed', 'refunded')
    then
        raise exception 'invalid status filter' using errcode = '22023';
    end if;

    if v_plan is not null
       and v_plan not in ('Starter', 'Pro', 'Agency', 'Custom', 'Credit pack')
    then
        raise exception 'invalid plan filter' using errcode = '22023';
    end if;

    with base as (
        select
            p.id,
            p.provider,
            p.provider_payment_id,
            p.provider_order_id,
            p.provider_invoice_id,
            p.transaction_reference,
            p.user_id,
            coalesce(nullif(btrim(p.user_email), ''), u.email) as resolved_email,
            p.plan,
            p.plan_name,
            p.purchase_type,
            p.amount_minor,
            p.currency,
            p.refund_amount_minor,
            coalesce(p.paid_at, p.provider_created_at, p.created_at)
                as occurred_at,
            public.mavly_payment_ui_status(
                p.status,
                p.refund_amount_minor
            ) as ui_status
        from public.mavly_payments p
        left join auth.users u on u.id = p.user_id
    ),
    filtered as (
        select b.*
        from base b
        where (
                v_search is null
                or b.resolved_email ilike '%' || v_search || '%'
                or b.transaction_reference ilike '%' || v_search || '%'
                or b.provider_payment_id ilike '%' || v_search || '%'
                or b.provider_order_id ilike '%' || v_search || '%'
                or b.provider_invoice_id ilike '%' || v_search || '%'
                or b.plan_name ilike '%' || v_search || '%'
            )
          and (v_currency is null or b.currency = v_currency)
          and (v_status is null or lower(b.ui_status) = lower(v_status))
          and (
                v_plan is null
                or (v_plan = 'Credit pack' and b.purchase_type = 'credit_pack')
                or (v_plan <> 'Credit pack' and b.plan = v_plan)
            )
          and (
                v_date_days is null
                or b.occurred_at >= now() - make_interval(days => v_date_days)
            )
    )
    select jsonb_build_object(
        'summary', (
            select jsonb_build_object(
                'successful', count(*) filter (where ui_status = 'Succeeded'),
                'pending', count(*) filter (where ui_status = 'Pending'),
                'failed', count(*) filter (where ui_status = 'Failed'),
                'refunds', count(*) filter (where ui_status = 'Refunded'),
                'total', count(*)
            )
            from base
        ),
        'total', (select count(*) from filtered),
        'limit', v_limit,
        'offset', v_offset,
        'payments', coalesce(
            (
                select jsonb_agg(
                    public.mavly_payment_admin_record(f.id)
                    order by f.occurred_at desc, f.id
                )
                from (
                    select id, occurred_at
                    from filtered
                    order by occurred_at desc, id
                    limit v_limit
                    offset v_offset
                ) f
            ),
            '[]'::jsonb
        )
    )
    into v_result;

    return v_result;
end;
$$;

revoke all on function public.admin_list_payments(
    text, text, text, text, integer, integer, integer
) from public;
grant execute on function public.admin_list_payments(
    text, text, text, text, integer, integer, integer
) to authenticated;

create or replace function public.admin_payment_summary()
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
        'successful', count(*) filter (where ui_status = 'Succeeded'),
        'pending', count(*) filter (where ui_status = 'Pending'),
        'failed', count(*) filter (where ui_status = 'Failed'),
        'refunds', count(*) filter (where ui_status = 'Refunded'),
        'total', count(*)
    )
    into v_result
    from (
        select public.mavly_payment_ui_status(
            p.status,
            p.refund_amount_minor
        ) as ui_status
        from public.mavly_payments p
    ) s;

    return v_result;
end;
$$;

revoke all on function public.admin_payment_summary() from public;
grant execute on function public.admin_payment_summary() to authenticated;

-- One payment plus its verified refund rows. Accepts the row id or any stored
-- provider reference so reconciliation links keep working.
create or replace function public.admin_get_payment(p_payment_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_lookup text := nullif(btrim(coalesce(p_payment_id, '')), '');
    v_uuid uuid;
    v_payment_id uuid;
    v_result jsonb;
begin
    if not public.is_mavly_admin() then
        raise exception 'not authorized' using errcode = '42501';
    end if;

    if v_lookup is null then
        raise exception 'invalid payment id' using errcode = '22023';
    end if;

    begin
        v_uuid := v_lookup::uuid;
    exception
        when others then
            v_uuid := null;
    end;

    select p.id
    into v_payment_id
    from public.mavly_payments p
    where (v_uuid is not null and p.id = v_uuid)
       or p.provider_payment_id = v_lookup
       or p.transaction_reference = v_lookup
       or p.provider_order_id = v_lookup
    limit 1;

    if v_payment_id is null then
        return null;
    end if;

    select jsonb_build_object(
        'payment', public.mavly_payment_admin_record(v_payment_id),
        'refunds', coalesce(
            (
                select jsonb_agg(
                    jsonb_build_object(
                        'id', r.id,
                        'provider', r.provider,
                        'providerRefundId', r.provider_refund_id,
                        'amountMinor', r.amount_minor,
                        'currency', r.currency,
                        'status', r.status,
                        'reason', r.reason,
                        'providerCreatedAt', r.provider_created_at,
                        'processedAt', r.processed_at,
                        'createdAt', r.created_at
                    )
                    order by r.created_at desc
                )
                from public.mavly_payment_refunds r
                where r.payment_id = v_payment_id
            ),
            '[]'::jsonb
        )
    )
    into v_result;

    return v_result;
end;
$$;

revoke all on function public.admin_get_payment(text) from public;
grant execute on function public.admin_get_payment(text) to authenticated;

create or replace function public.admin_payment_filters()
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

    with base as (
        select
            p.provider,
            p.currency,
            p.plan,
            p.purchase_type,
            public.mavly_payment_ui_status(
                p.status,
                p.refund_amount_minor
            ) as ui_status,
            coalesce(p.paid_at, p.provider_created_at, p.created_at)
                as occurred_at
        from public.mavly_payments p
    )
    select jsonb_build_object(
        'currencies', coalesce(
            (select jsonb_agg(distinct b.currency order by b.currency)
             from base b where b.currency is not null),
            '[]'::jsonb
        ),
        'statuses', coalesce(
            (select jsonb_agg(distinct b.ui_status order by b.ui_status)
             from base b),
            '[]'::jsonb
        ),
        'plans', coalesce(
            (select jsonb_agg(distinct b.plan order by b.plan)
             from base b where b.plan is not null),
            '[]'::jsonb
        ),
        'purchaseTypes', coalesce(
            (select jsonb_agg(distinct b.purchase_type order by b.purchase_type)
             from base b where b.purchase_type is not null),
            '[]'::jsonb
        ),
        'providers', coalesce(
            (select jsonb_agg(distinct b.provider order by b.provider)
             from base b where b.provider is not null),
            '[]'::jsonb
        ),
        'earliest', (select min(b.occurred_at) from base b),
        'latest', (select max(b.occurred_at) from base b),
        'total', (select count(*) from base)
    )
    into v_result;

    return v_result;
end;
$$;

revoke all on function public.admin_payment_filters() from public;
grant execute on function public.admin_payment_filters() to authenticated;

commit;
