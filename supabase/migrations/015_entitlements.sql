-- Mavly: subscription feature entitlements, configured limits and audit trail.
--
-- Apply after 011_dodo_billing.sql and 013_credit_engine.sql.
--
-- This migration does not invent numeric quotas. plan_entitlement_limits
-- starts empty; an administrator must configure a limit before the server
-- enforces or advertises it.

begin;

do $$
begin
    if to_regclass('public.mavly_billing_entitlements') is null then
        raise exception
            'public.mavly_billing_entitlements is missing. Apply 011_dodo_billing.sql first.';
    end if;
end $$;

-- ---------------------------------------------------------------------------
-- Administrator-configured plan limits
-- ---------------------------------------------------------------------------

create table if not exists public.plan_entitlement_limits (
    plan_key text not null
        check (plan_key in ('starter', 'pro', 'agency')),
    resource text not null
        check (resource in (
            'projects',
            'project_groups',
            'projects_per_group',
            'concurrent_generations',
            'domain_connections',
            'github_projects',
            'monthly_usage_credits'
        )),
    limit_value numeric(24, 0) not null check (limit_value >= 0),
    updated_by uuid references auth.users (id) on delete set null,
    updated_at timestamptz not null default now(),
    primary key (plan_key, resource)
);

alter table public.plan_entitlement_limits enable row level security;
revoke all on table public.plan_entitlement_limits
from public, anon, authenticated;
grant select on table public.plan_entitlement_limits to authenticated;
grant all on table public.plan_entitlement_limits to service_role;

drop policy if exists "plan_entitlement_limits_read"
    on public.plan_entitlement_limits;
create policy "plan_entitlement_limits_read"
    on public.plan_entitlement_limits
    for select
    to authenticated
    using (true);

-- ---------------------------------------------------------------------------
-- Explicit Custom entitlements
-- ---------------------------------------------------------------------------

create table if not exists public.custom_entitlement_grants (
    user_id uuid primary key references auth.users (id) on delete cascade,
    status text not null default 'active'
        check (status in ('active', 'revoked')),
    features text[] not null default '{}'::text[],
    credit_allocation numeric(24, 8)
        check (credit_allocation is null or credit_allocation >= 0),
    limits jsonb not null default '{}'::jsonb,
    approved_by uuid references auth.users (id) on delete set null,
    approved_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

alter table public.custom_entitlement_grants enable row level security;
revoke all on table public.custom_entitlement_grants
from public, anon, authenticated;
grant select on table public.custom_entitlement_grants to authenticated;
grant all on table public.custom_entitlement_grants to service_role;

drop policy if exists "custom_entitlement_grants_select_own"
    on public.custom_entitlement_grants;
create policy "custom_entitlement_grants_select_own"
    on public.custom_entitlement_grants
    for select
    to authenticated
    using (auth.uid() = user_id);

drop policy if exists "custom_entitlement_grants_select_admin"
    on public.custom_entitlement_grants;
create policy "custom_entitlement_grants_select_admin"
    on public.custom_entitlement_grants
    for select
    to authenticated
    using (public.is_mavly_admin());

drop trigger if exists trg_custom_entitlements_updated_at
    on public.custom_entitlement_grants;
create trigger trg_custom_entitlements_updated_at
    before update on public.custom_entitlement_grants
    for each row
    execute function public.set_mavly_billing_updated_at();

-- ---------------------------------------------------------------------------
-- Immutable entitlement audit trail
-- ---------------------------------------------------------------------------

create table if not exists public.entitlement_audit_log (
    id uuid primary key default gen_random_uuid(),
    actor_id uuid references auth.users (id) on delete set null,
    target_user_id uuid references auth.users (id) on delete cascade,
    action text not null,
    reason text not null,
    previous_value jsonb,
    new_value jsonb,
    created_at timestamptz not null default now()
);

create index if not exists idx_entitlement_audit_target
    on public.entitlement_audit_log (target_user_id, created_at desc);
create index if not exists idx_entitlement_audit_actor
    on public.entitlement_audit_log (actor_id, created_at desc);

alter table public.entitlement_audit_log enable row level security;
revoke all on table public.entitlement_audit_log
from public, anon, authenticated;
grant all on table public.entitlement_audit_log to service_role;

drop policy if exists "entitlement_audit_select_admin"
    on public.entitlement_audit_log;
create policy "entitlement_audit_select_admin"
    on public.entitlement_audit_log
    for select
    to authenticated
    using (public.is_mavly_admin());

-- Atomically check the configured project limit. The advisory lock makes two
-- simultaneous launches serialize, so both cannot pass the last free slot.
create or replace function public.enforce_project_limit(
    p_user_id uuid,
    p_limit integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_count integer;
begin
    if p_user_id is null then
        raise exception 'a Mavly user id is required' using errcode = '22004';
    end if;
    if auth.uid() is not null and auth.uid() <> p_user_id then
        raise exception 'not authorized' using errcode = '42501';
    end if;
    if p_limit is null or p_limit < 0 then
        return jsonb_build_object('ok', true, 'enforced', false);
    end if;

    perform pg_advisory_xact_lock(
        hashtext('mavly_project_limit:' || p_user_id::text)
    );

    select count(*) into v_count
      from public.totalum_projects
     where owner_id = p_user_id;

    if v_count >= p_limit then
        return jsonb_build_object(
            'ok', false,
            'enforced', true,
            'code', 'LIMIT_REACHED',
            'limit', p_limit,
            'current', v_count
        );
    end if;

    return jsonb_build_object(
        'ok', true, 'enforced', true, 'limit', p_limit, 'current', v_count
    );
end;
$$;

revoke all on function public.enforce_project_limit(uuid, integer)
from public, anon;
grant execute on function public.enforce_project_limit(uuid, integer)
to authenticated, service_role;

-- Audit rows cannot be edited or deleted through the API.
create or replace function public.prevent_entitlement_audit_mutation()
returns trigger
language plpgsql
as $$
begin
    raise exception 'entitlement_audit_log is append-only'
        using errcode = '42501';
end;
$$;

drop trigger if exists trg_entitlement_audit_immutable
    on public.entitlement_audit_log;
create trigger trg_entitlement_audit_immutable
    before update or delete on public.entitlement_audit_log
    for each row
    execute function public.prevent_entitlement_audit_mutation();

commit;
