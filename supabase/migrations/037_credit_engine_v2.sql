-- Mavly: Credit Engine V2 internal accounting layer.
--
-- This migration adds internal cost, revenue, margin, allocation and
-- reconciliation records used by the actual-cost Credit Engine V2. It does NOT
-- modify any customer pricing, plan allowance, payment flow, subscription
-- record, existing credit balance or historical ledger entry.
--
-- Safety:
--   * New tables only. Existing tables and balances are untouched.
--   * All new tables are service-role only (RLS enabled, no client grants).
--   * Unique keys and constraints prevent duplicate cost accounting and
--     duplicate settlements.
--   * Financial snapshots are immutable (UPDATE/DELETE rejected by trigger).
--   * Production activation stays behind the application approval gates.
--
-- Apply after 036_subscription_lock.sql. Idempotent and safe to re-run.

begin;

do $$
begin
    if to_regclass('public.credit_transactions') is null then
        raise exception 'public.credit_transactions is missing. Apply 013_credit_engine.sql first.';
    end if;
    if to_regclass('public.generation_operations') is null then
        raise exception 'public.generation_operations is missing. Apply 018_generation_billing.sql first.';
    end if;
end $$;

-- ---------------------------------------------------------------------------
-- Versioned internal configuration
-- ---------------------------------------------------------------------------

create table if not exists public.credit_engine_config (
    id uuid primary key default gen_random_uuid(),
    version text not null unique,
    config jsonb not null default '{}'::jsonb,
    is_active boolean not null default false,
    approval_status text not null default 'pending'
        check (approval_status in ('pending', 'approved', 'rejected')),
    approved_by uuid references auth.users (id) on delete set null,
    approved_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

alter table public.credit_engine_config enable row level security;
revoke all on table public.credit_engine_config from public, anon, authenticated;
grant all on table public.credit_engine_config to service_role;

insert into public.credit_engine_config (version, config, is_active, approval_status)
values (
    'v2.0.0',
    jsonb_build_object(
        'totalumCostPerCreditUsd', '0.10',
        'targetMargin', '0.65',
        'minimumMarginThreshold', '0.60',
        'preferredMargin', '0.70',
        'billingStrategy', 'actual',
        'settlementStrategy', 'after_completion',
        'infrastructureAllocationEnabled', true,
        'infrastructureAllocationMethod', 'weighted_usage',
        'financialPrecision', 'decimal',
        'rounding', 'round_up',
        'creditPrecision', 4,
        'reservationEnabled', true,
        'productionActivationRequiresApproval', true
    ),
    false,
    'pending'
)
on conflict (version) do nothing;

-- ---------------------------------------------------------------------------
-- Idempotent provider cost events
-- ---------------------------------------------------------------------------

create table if not exists public.credit_cost_events (
    id uuid primary key default gen_random_uuid(),
    user_id uuid references auth.users (id) on delete set null,
    operation_id uuid references public.generation_operations (id) on delete set null,
    client_operation_id text,
    project_id text,
    totalum_project_id text,
    totalum_run_id text,
    category text not null check (category in (
        'totalum_development',
        'ai_inference',
        'infrastructure_direct',
        'infrastructure_shared',
        'other_direct'
    )),
    provider text not null,
    model text,
    operation_kind text,
    provider_usage_id text not null,
    idempotency_key text not null unique,
    quantity numeric(24, 8),
    unit text,
    input_tokens bigint,
    output_tokens bigint,
    cached_tokens bigint,
    reasoning_tokens bigint,
    retries integer not null default 0 check (retries >= 0),
    bundled boolean not null default false,
    totalum_credits numeric(24, 8),
    totalum_cost_per_credit_usd numeric(24, 8),
    billed_usd numeric(24, 8),
    cost_usd numeric(24, 8) not null default 0 check (cost_usd >= 0),
    cost_status text not null default 'actual'
        check (cost_status in ('actual', 'estimated', 'unallocated', 'pending')),
    billable_to_customer boolean not null default true,
    finalized boolean not null default true,
    occurred_at timestamptz not null default now(),
    config_version text not null,
    metadata jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now(),
    unique (provider, provider_usage_id)
);

create index if not exists idx_credit_cost_events_operation
    on public.credit_cost_events (operation_id, category);
create index if not exists idx_credit_cost_events_user_created
    on public.credit_cost_events (user_id, created_at desc);
create index if not exists idx_credit_cost_events_provider
    on public.credit_cost_events (provider, model);

alter table public.credit_cost_events enable row level security;
revoke all on table public.credit_cost_events from public, anon, authenticated;
grant all on table public.credit_cost_events to service_role;

-- ---------------------------------------------------------------------------
-- Operation task classification and final cost record
-- ---------------------------------------------------------------------------

create table if not exists public.credit_task_costs (
    id uuid primary key default gen_random_uuid(),
    operation_id uuid references public.generation_operations (id) on delete set null,
    client_operation_id text,
    user_id uuid references auth.users (id) on delete set null,
    project_id text,
    totalum_project_id text,
    totalum_run_id text,
    task_category text not null check (task_category in (
        'new_website', 'landing_page', 'multi_page_website', 'saas_website',
        'existing_site_edit', 'small_ui_change', 'large_redesign',
        'new_page', 'code_repair', 'refactor', 'other'
    )),
    complexity text not null check (complexity in (
        'simple', 'medium', 'complex', 'very_complex'
    )),
    classification_confidence numeric(6, 4),
    classification_signals jsonb not null default '[]'::jsonb,
    preflight_estimated_credits numeric(24, 8),
    preflight_estimated_usd numeric(24, 8),
    estimate_source text,
    config_version text not null,
    status text not null default 'preflight' check (status in (
        'preflight', 'pending', 'settled', 'failed', 'partial', 'absorbed', 'unresolved'
    )),
    billable_to_customer boolean not null default true,
    totalum_cost_usd numeric(24, 8),
    direct_ai_cost_usd numeric(24, 8),
    infrastructure_cost_usd numeric(24, 8),
    other_direct_cost_usd numeric(24, 8),
    actual_cost_usd numeric(24, 8),
    revenue_per_credit_usd numeric(24, 12),
    required_credits numeric(24, 8),
    authorized_credits numeric(24, 8),
    charged_credits numeric(24, 8),
    unbilled_credits numeric(24, 8) not null default 0,
    actual_margin numeric(24, 8),
    target_margin numeric(24, 8),
    margin_status text,
    provider_usage_event_ids jsonb not null default '[]'::jsonb,
    settlement_key text,
    idempotency_key text not null unique,
    reconciled boolean not null default false,
    metadata jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create unique index if not exists idx_credit_task_costs_operation
    on public.credit_task_costs (operation_id)
    where operation_id is not null;
create index if not exists idx_credit_task_costs_category
    on public.credit_task_costs (task_category, status);
create index if not exists idx_credit_task_costs_user
    on public.credit_task_costs (user_id, created_at desc);

alter table public.credit_task_costs enable row level security;
revoke all on table public.credit_task_costs from public, anon, authenticated;
grant all on table public.credit_task_costs to service_role;

-- ---------------------------------------------------------------------------
-- Revenue lots (separate attribution per credit source)
-- ---------------------------------------------------------------------------

create table if not exists public.credit_revenue_lots (
    id uuid primary key default gen_random_uuid(),
    user_id uuid references auth.users (id) on delete set null,
    lot_key text not null unique,
    source_type text not null check (source_type in (
        'subscription_monthly', 'subscription_yearly', 'credit_pack',
        'promotional', 'free', 'admin_plan', 'referral'
    )),
    source_id text not null,
    is_paid boolean not null default false,
    verified boolean not null default false,
    gross_revenue_usd numeric(24, 8) not null default 0
        check (gross_revenue_usd >= 0),
    net_revenue_usd numeric(24, 8) not null default 0
        check (net_revenue_usd >= 0),
    refund_usd numeric(24, 8) not null default 0 check (refund_usd >= 0),
    tax_usd numeric(24, 8) not null default 0 check (tax_usd >= 0),
    credits numeric(24, 8) not null default 0 check (credits >= 0),
    effective_revenue_per_credit_usd numeric(24, 12),
    currency text not null default 'USD',
    period_start timestamptz,
    period_end timestamptz,
    config_version text,
    metadata jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists idx_credit_revenue_lots_user
    on public.credit_revenue_lots (user_id, source_type);

alter table public.credit_revenue_lots enable row level security;
revoke all on table public.credit_revenue_lots from public, anon, authenticated;
grant all on table public.credit_revenue_lots to service_role;

-- ---------------------------------------------------------------------------
-- Immutable margin snapshots
-- ---------------------------------------------------------------------------

create table if not exists public.credit_margin_snapshots (
    id uuid primary key default gen_random_uuid(),
    operation_id uuid references public.generation_operations (id) on delete set null,
    client_operation_id text,
    user_id uuid references auth.users (id) on delete set null,
    project_id text,
    task_cost_id uuid references public.credit_task_costs (id) on delete set null,
    mode text not null check (mode in ('preflight', 'actual', 'shadow')),
    idempotency_key text not null unique,
    config_version text not null,
    actual_cost_usd numeric(24, 8) not null default 0 check (actual_cost_usd >= 0),
    allocated_infrastructure_usd numeric(24, 8) not null default 0
        check (allocated_infrastructure_usd >= 0),
    revenue_usd numeric(24, 8) not null default 0 check (revenue_usd >= 0),
    revenue_per_credit_usd numeric(24, 12),
    target_margin numeric(24, 8) not null,
    minimum_margin numeric(24, 8) not null,
    preferred_margin numeric(24, 8) not null,
    required_credits numeric(24, 8),
    authorized_credits numeric(24, 8),
    charged_credits numeric(24, 8) not null default 0 check (charged_credits >= 0),
    actual_margin numeric(24, 8),
    margin_status text,
    projected_margin numeric(24, 8),
    projected_margin_status text,
    cost_breakdown jsonb not null default '{}'::jsonb,
    unresolved boolean not null default false,
    unresolved_reason text,
    settlement_key text,
    created_at timestamptz not null default now()
);

create index if not exists idx_credit_margin_snapshots_operation
    on public.credit_margin_snapshots (operation_id, mode);
create index if not exists idx_credit_margin_snapshots_created
    on public.credit_margin_snapshots (created_at desc);

alter table public.credit_margin_snapshots enable row level security;
revoke all on table public.credit_margin_snapshots from public, anon, authenticated;
grant all on table public.credit_margin_snapshots to service_role;

-- ---------------------------------------------------------------------------
-- Monthly infrastructure allocation snapshots
-- ---------------------------------------------------------------------------

create table if not exists public.credit_cost_allocations (
    id uuid primary key default gen_random_uuid(),
    idempotency_key text not null unique,
    period_key text not null,
    period_start timestamptz,
    period_end timestamptz,
    task_id uuid references public.credit_task_costs (id) on delete set null,
    operation_id uuid references public.generation_operations (id) on delete set null,
    unallocated boolean not null default false,
    shared_cost_usd numeric(24, 8) not null default 0 check (shared_cost_usd >= 0),
    weighted_usage numeric(24, 8) not null default 0 check (weighted_usage >= 0),
    total_weighted_usage numeric(24, 8) not null default 0 check (total_weighted_usage >= 0),
    allocated_cost_usd numeric(24, 8) not null default 0 check (allocated_cost_usd >= 0),
    allocation_method text not null default 'weighted_usage'
        check (allocation_method in ('weighted_usage')),
    snapshot jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
);

create index if not exists idx_credit_cost_allocations_period
    on public.credit_cost_allocations (period_key, unallocated);
create index if not exists idx_credit_cost_allocations_operation
    on public.credit_cost_allocations (operation_id);

alter table public.credit_cost_allocations enable row level security;
revoke all on table public.credit_cost_allocations from public, anon, authenticated;
grant all on table public.credit_cost_allocations to service_role;

-- ---------------------------------------------------------------------------
-- Reconciliation records
-- ---------------------------------------------------------------------------

create table if not exists public.credit_reconciliation (
    id uuid primary key default gen_random_uuid(),
    reconciliation_key text not null unique,
    operation_id uuid references public.generation_operations (id) on delete set null,
    client_operation_id text,
    user_id uuid references auth.users (id) on delete set null,
    project_id text,
    kind text not null check (kind in (
        'unresolved_revenue', 'missing_telemetry', 'duplicate_usage',
        'overrun', 'reservation_mismatch', 'settlement_mismatch',
        'failure_absorbed', 'partial_generation', 'timeout_ambiguous',
        'provider_ambiguous', 'other'
    )),
    status text not null default 'pending'
        check (status in ('pending', 'resolved', 'ignored', 'duplicate')),
    severity text not null default 'warning'
        check (severity in ('info', 'warning', 'critical')),
    details jsonb not null default '{}'::jsonb,
    config_version text,
    created_at timestamptz not null default now(),
    resolved_at timestamptz,
    resolved_by uuid references auth.users (id) on delete set null,
    resolution_note text
);

create index if not exists idx_credit_reconciliation_status
    on public.credit_reconciliation (status, created_at desc);
create index if not exists idx_credit_reconciliation_operation
    on public.credit_reconciliation (operation_id);

alter table public.credit_reconciliation enable row level security;
revoke all on table public.credit_reconciliation from public, anon, authenticated;
grant all on table public.credit_reconciliation to service_role;

-- ---------------------------------------------------------------------------
-- Immutability for finalized cost events, snapshots and allocations
-- ---------------------------------------------------------------------------

create or replace function public.prevent_credit_v2_financial_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    raise exception 'Finalized Credit Engine V2 financial records are immutable; use a compensating record.'
        using errcode = '55000';
end;
$$;

drop trigger if exists trg_credit_cost_events_immutable on public.credit_cost_events;
create trigger trg_credit_cost_events_immutable
    before update or delete on public.credit_cost_events
    for each row execute function public.prevent_credit_v2_financial_mutation();

drop trigger if exists trg_credit_margin_snapshots_immutable on public.credit_margin_snapshots;
create trigger trg_credit_margin_snapshots_immutable
    before update or delete on public.credit_margin_snapshots
    for each row execute function public.prevent_credit_v2_financial_mutation();

drop trigger if exists trg_credit_cost_allocations_immutable on public.credit_cost_allocations;
create trigger trg_credit_cost_allocations_immutable
    before update or delete on public.credit_cost_allocations
    for each row execute function public.prevent_credit_v2_financial_mutation();

-- Keep task-cost and reconciliation rows updated_at accurate.
create or replace function public.credit_v2_touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    new.updated_at = now();
    return new;
end;
$$;

drop trigger if exists trg_credit_task_costs_touch on public.credit_task_costs;
create trigger trg_credit_task_costs_touch
    before update on public.credit_task_costs
    for each row execute function public.credit_v2_touch_updated_at();

drop trigger if exists trg_credit_revenue_lots_touch on public.credit_revenue_lots;
create trigger trg_credit_revenue_lots_touch
    before update on public.credit_revenue_lots
    for each row execute function public.credit_v2_touch_updated_at();

drop trigger if exists trg_credit_engine_config_touch on public.credit_engine_config;
create trigger trg_credit_engine_config_touch
    before update on public.credit_engine_config
    for each row execute function public.credit_v2_touch_updated_at();

-- ---------------------------------------------------------------------------
-- Correct pending-reservation reads (append-only correction, no ledger edits)
-- ---------------------------------------------------------------------------
-- A reservation row stays `pending` because the ledger is append-only. Once a
-- settlement writes its reservation_release row (or credit_engine_release
-- writes `release:<key>`), that reservation is no longer pending. These read
-- helpers exclude already released/settled reservations without mutating any
-- historical ledger row.

create or replace function public.credit_pending_reservations(p_user_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_caller uuid := nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    v_rows jsonb;
begin
    if p_user_id is null then
        return '[]'::jsonb;
    end if;
    if v_caller is not null
       and v_caller <> p_user_id
       and not public.is_mavly_admin() then
        raise exception 'not authorized to read another user reservations'
            using errcode = '42501';
    end if;

    select coalesce(jsonb_agg(row_to_json(r)), '[]'::jsonb)
      into v_rows
      from (
        select t.id,
               t.user_id,
               t.project_id,
               t.totalum_run_id,
               t.idempotency_key,
               t.mavly_credits,
               t.description,
               t.created_at
          from public.credit_transactions t
         where t.user_id = p_user_id
           and t.transaction_type = 'reservation'
           and t.status = 'pending'
           and not exists (
               select 1
                 from public.credit_transactions r
                where r.user_id = t.user_id
                  and r.transaction_type = 'reservation_release'
                  and (
                      r.idempotency_key = 'release:' || t.idempotency_key
                      or r.metadata->>'reservationKey' = t.idempotency_key
                  )
           )
         order by t.created_at desc
      ) r;
    return v_rows;
end;
$$;

revoke all on function public.credit_pending_reservations(uuid)
    from public, anon, authenticated;
grant execute on function public.credit_pending_reservations(uuid)
    to authenticated, service_role;

create or replace function public.admin_pending_reservations(p_limit integer default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
    v_rows jsonb;
begin
    select coalesce(jsonb_agg(row_to_json(r)), '[]'::jsonb)
      into v_rows
      from (
        select t.id,
               t.user_id,
               t.project_id,
               t.totalum_run_id,
               t.idempotency_key,
               t.mavly_credits,
               t.description,
               t.created_at
          from public.credit_transactions t
         where t.transaction_type = 'reservation'
           and t.status = 'pending'
           and not exists (
               select 1
                 from public.credit_transactions r
                where r.user_id = t.user_id
                  and r.transaction_type = 'reservation_release'
                  and (
                      r.idempotency_key = 'release:' || t.idempotency_key
                      or r.metadata->>'reservationKey' = t.idempotency_key
                  )
           )
         order by t.created_at desc
         limit v_limit
      ) r;
    return v_rows;
end;
$$;

revoke all on function public.admin_pending_reservations(integer)
    from public, anon, authenticated;
grant execute on function public.admin_pending_reservations(integer)
    to service_role;

commit;
