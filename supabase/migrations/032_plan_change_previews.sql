-- Mavly: Server-controlled plan-change preview snapshots.
--
-- Tracks active, superseded, expired, and consumed Dodo plan-change quotes
-- bound to the authenticated user and subscription so confirmation validates
-- server-persisted financial parameters rather than trusting client-supplied
-- totals or reusing stale preview IDs.
--
-- Apply after 031_billing_entitlement_sync_repair.sql. Idempotent and safe to re-run.

begin;

create table if not exists public.mavly_plan_change_previews (
    id uuid primary key default gen_random_uuid(),
    mavly_user_id uuid not null references auth.users (id) on delete cascade,
    provider_subscription_id text not null,
    current_plan text,
    current_billing_cycle text not null check (current_billing_cycle in ('monthly', 'yearly')),
    target_product_id text not null,
    target_plan text not null check (target_plan in ('Starter', 'Pro', 'Agency', 'Custom')),
    target_billing_cycle text not null check (target_billing_cycle in ('monthly', 'yearly')),
    quantity integer not null default 1 check (quantity > 0),
    proration_billing_mode text not null,
    adaptive_currency_fees_inclusive boolean,
    discount_codes jsonb not null default '[]'::jsonb,
    addons jsonb not null default '[]'::jsonb,
    immediate_total_minor bigint not null,
    charge_currency text not null,
    subtotal_minor bigint not null,
    tax_minor bigint,
    settlement_amount_minor bigint,
    settlement_currency text,
    future_renewal_amount_minor bigint,
    future_renewal_currency text,
    future_renewal_tax_minor bigint,
    next_billing_date timestamptz,
    previewed_at timestamptz not null default now(),
    expires_at timestamptz not null,
    status text not null default 'active'
        check (status in ('active', 'superseded', 'expired', 'consumed', 'cancelled')),
    attempt_id text,
    provider_payment_id text,
    raw_preview jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists idx_mavly_plan_change_previews_user_sub
    on public.mavly_plan_change_previews (mavly_user_id, provider_subscription_id, created_at desc);

create index if not exists idx_mavly_plan_change_previews_status_exp
    on public.mavly_plan_change_previews (status, expires_at);

alter table public.mavly_plan_change_previews enable row level security;
revoke all on table public.mavly_plan_change_previews from public, anon, authenticated;
grant all on table public.mavly_plan_change_previews to service_role;

commit;
