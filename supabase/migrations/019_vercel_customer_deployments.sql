-- Mavly: Vercel customer website publishing (project, deployment, domain state)
--
-- Totalum still generates the website. This migration only adds persistence for
-- the Vercel production hosting path that replaced Totalum production deploys.
--
-- Design rules:
--   * One Vercel project per Mavly website (unique mavly_project_id).
--   * One deployment row per publish operation (unique project + operation id),
--     so a retry or refresh cannot duplicate a deployment.
--   * One hostname can map to exactly one Mavly website (unique hostname).
--   * Ownership is verified against totalum_projects by trigger.
--   * Customers may SELECT their own rows only. All writes come from the
--     trusted server; the browser never creates a Vercel project or domain.
--
-- Apply after 018_generation_billing.sql. Idempotent and safe to re-run.

begin;

do $$
begin
    if to_regclass('public.totalum_projects') is null then
        raise exception 'public.totalum_projects is missing. Apply 001_totalum_projects.sql first.';
    end if;
    if to_regprocedure('public.is_mavly_admin()') is null then
        raise exception 'public.is_mavly_admin() is missing. Apply 003_admin_allowlist.sql first.';
    end if;
end $$;

-- ---------------------------------------------------------------------------
-- Customer Vercel project mapping
-- ---------------------------------------------------------------------------

create table if not exists public.mavly_vercel_projects (
    id uuid primary key default gen_random_uuid(),
    mavly_project_id text not null
        references public.totalum_projects (project_id) on delete cascade,
    mavly_owner_id uuid not null references auth.users (id) on delete cascade,
    vercel_project_id text not null,
    vercel_project_name text not null,
    vercel_team_id text,
    framework text,
    production_domain text,
    vercel_project_url text,
    latest_successful_deployment_id text,
    deployment_status text not null default 'not_deployed',
    created_at timestamptz not null default timezone('utc', now()),
    updated_at timestamptz not null default timezone('utc', now()),
    constraint mavly_vercel_projects_one_per_website unique (mavly_project_id),
    constraint mavly_vercel_projects_unique_vercel_id unique (vercel_project_id),
    constraint mavly_vercel_projects_unique_name unique (vercel_project_name),
    constraint mavly_vercel_projects_unique_domain unique (production_domain)
);

create index if not exists idx_mavly_vercel_projects_owner
    on public.mavly_vercel_projects (mavly_owner_id, updated_at desc);

-- ---------------------------------------------------------------------------
-- Deployment history
-- ---------------------------------------------------------------------------

create table if not exists public.mavly_vercel_deployments (
    id uuid primary key default gen_random_uuid(),
    operation_id text not null,
    mavly_project_id text not null
        references public.totalum_projects (project_id) on delete cascade,
    mavly_owner_id uuid not null references auth.users (id) on delete cascade,
    vercel_project_id text not null,
    vercel_deployment_id text,
    vercel_deployment_url text,
    deployment_target text not null default 'production',
    source_snapshot_hash text,
    framework text,
    build_config jsonb,
    state text not null default 'queued'
        check (state in (
            'queued',
            'preparing_files',
            'creating_vercel_project',
            'uploading_files',
            'creating_deployment',
            'building',
            'deployment_ready',
            'domain_verifying',
            'published',
            'failed',
            'cancelled',
            'reconciliation_required'
        )),
    step text,
    error_message text,
    error_details jsonb,
    previous_successful_deployment_id text,
    is_current_production boolean not null default false,
    ready_at timestamptz,
    created_at timestamptz not null default timezone('utc', now()),
    updated_at timestamptz not null default timezone('utc', now()),
    constraint mavly_vercel_deployments_one_per_operation
        unique (mavly_project_id, operation_id),
    constraint mavly_vercel_deployments_unique_vercel_id
        unique (vercel_deployment_id)
);

create index if not exists idx_mavly_vercel_deployments_project
    on public.mavly_vercel_deployments (mavly_project_id, created_at desc);
create index if not exists idx_mavly_vercel_deployments_state
    on public.mavly_vercel_deployments (state, updated_at desc);
create index if not exists idx_mavly_vercel_deployments_owner
    on public.mavly_vercel_deployments (mavly_owner_id, created_at desc);

-- At most one current production deployment per website.
create unique index if not exists uidx_mavly_vercel_deployments_production
    on public.mavly_vercel_deployments (mavly_project_id)
    where is_current_production;

-- ---------------------------------------------------------------------------
-- Domain mapping
-- ---------------------------------------------------------------------------

create table if not exists public.mavly_vercel_domains (
    id uuid primary key default gen_random_uuid(),
    hostname text not null,
    mavly_project_id text not null
        references public.totalum_projects (project_id) on delete cascade,
    mavly_owner_id uuid not null references auth.users (id) on delete cascade,
    vercel_project_id text not null,
    domain_type text not null default 'mavly_subdomain'
        check (domain_type in ('mavly_subdomain', 'custom')),
    verification_state text not null default 'pending_dns',
    is_primary boolean not null default false,
    verification jsonb,
    dns_records jsonb,
    created_at timestamptz not null default timezone('utc', now()),
    updated_at timestamptz not null default timezone('utc', now()),
    constraint mavly_vercel_domains_unique_hostname unique (hostname)
);

create index if not exists idx_mavly_vercel_domains_project
    on public.mavly_vercel_domains (mavly_project_id, created_at asc);

create unique index if not exists uidx_mavly_vercel_domains_primary
    on public.mavly_vercel_domains (mavly_project_id)
    where is_primary;

-- ---------------------------------------------------------------------------
-- Ownership verification and updated_at triggers
-- ---------------------------------------------------------------------------

create or replace function public.mavly_verify_vercel_owner()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
    project_owner uuid;
begin
    select owner_id into project_owner
      from public.totalum_projects
     where project_id = new.mavly_project_id;

    if project_owner is null then
        raise exception 'Mavly project % does not exist', new.mavly_project_id;
    end if;
    if project_owner <> new.mavly_owner_id then
        raise exception 'Vercel mapping owner does not match the Mavly project owner';
    end if;
    return new;
end;
$$;

drop trigger if exists trg_mavly_vercel_projects_verify_owner
    on public.mavly_vercel_projects;
create trigger trg_mavly_vercel_projects_verify_owner
    before insert or update of mavly_project_id, mavly_owner_id
    on public.mavly_vercel_projects
    for each row execute function public.mavly_verify_vercel_owner();

drop trigger if exists trg_mavly_vercel_deployments_verify_owner
    on public.mavly_vercel_deployments;
create trigger trg_mavly_vercel_deployments_verify_owner
    before insert or update of mavly_project_id, mavly_owner_id
    on public.mavly_vercel_deployments
    for each row execute function public.mavly_verify_vercel_owner();

drop trigger if exists trg_mavly_vercel_domains_verify_owner
    on public.mavly_vercel_domains;
create trigger trg_mavly_vercel_domains_verify_owner
    before insert or update of mavly_project_id, mavly_owner_id
    on public.mavly_vercel_domains
    for each row execute function public.mavly_verify_vercel_owner();

create or replace function public.mavly_vercel_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
    new.updated_at = timezone('utc', now());
    return new;
end;
$$;

drop trigger if exists trg_mavly_vercel_projects_touch on public.mavly_vercel_projects;
create trigger trg_mavly_vercel_projects_touch
    before update on public.mavly_vercel_projects
    for each row execute function public.mavly_vercel_touch_updated_at();

drop trigger if exists trg_mavly_vercel_deployments_touch on public.mavly_vercel_deployments;
create trigger trg_mavly_vercel_deployments_touch
    before update on public.mavly_vercel_deployments
    for each row execute function public.mavly_vercel_touch_updated_at();

drop trigger if exists trg_mavly_vercel_domains_touch on public.mavly_vercel_domains;
create trigger trg_mavly_vercel_domains_touch
    before update on public.mavly_vercel_domains
    for each row execute function public.mavly_vercel_touch_updated_at();

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

alter table public.mavly_vercel_projects enable row level security;
alter table public.mavly_vercel_deployments enable row level security;
alter table public.mavly_vercel_domains enable row level security;

revoke all on table public.mavly_vercel_projects from public, anon, authenticated;
revoke all on table public.mavly_vercel_deployments from public, anon, authenticated;
revoke all on table public.mavly_vercel_domains from public, anon, authenticated;

grant select on table public.mavly_vercel_projects to authenticated;
grant select on table public.mavly_vercel_deployments to authenticated;
grant select on table public.mavly_vercel_domains to authenticated;
grant all on table public.mavly_vercel_projects to service_role;
grant all on table public.mavly_vercel_deployments to service_role;
grant all on table public.mavly_vercel_domains to service_role;

drop policy if exists "mavly_vercel_projects_select_own" on public.mavly_vercel_projects;
create policy "mavly_vercel_projects_select_own"
    on public.mavly_vercel_projects
    for select
    to authenticated
    using (auth.uid() = mavly_owner_id);

drop policy if exists "mavly_vercel_projects_select_admin" on public.mavly_vercel_projects;
create policy "mavly_vercel_projects_select_admin"
    on public.mavly_vercel_projects
    for select
    to authenticated
    using (public.is_mavly_admin());

drop policy if exists "mavly_vercel_deployments_select_own" on public.mavly_vercel_deployments;
create policy "mavly_vercel_deployments_select_own"
    on public.mavly_vercel_deployments
    for select
    to authenticated
    using (auth.uid() = mavly_owner_id);

drop policy if exists "mavly_vercel_deployments_select_admin" on public.mavly_vercel_deployments;
create policy "mavly_vercel_deployments_select_admin"
    on public.mavly_vercel_deployments
    for select
    to authenticated
    using (public.is_mavly_admin());

drop policy if exists "mavly_vercel_domains_select_own" on public.mavly_vercel_domains;
create policy "mavly_vercel_domains_select_own"
    on public.mavly_vercel_domains
    for select
    to authenticated
    using (auth.uid() = mavly_owner_id);

drop policy if exists "mavly_vercel_domains_select_admin" on public.mavly_vercel_domains;
create policy "mavly_vercel_domains_select_admin"
    on public.mavly_vercel_domains
    for select
    to authenticated
    using (public.is_mavly_admin());

commit;

-- ---------------------------------------------------------------------------
-- Verification queries (run in the Supabase SQL Editor after applying)
-- ---------------------------------------------------------------------------
-- 1. Tables and constraints exist:
--    select table_name from information_schema.tables
--     where table_schema = 'public'
--       and table_name in (
--         'mavly_vercel_projects',
--         'mavly_vercel_deployments',
--         'mavly_vercel_domains'
--       );
-- 2. RLS is on and only SELECT policies exist for customers:
--    select relname, relrowsecurity from pg_class
--     where relname in (
--       'mavly_vercel_projects',
--       'mavly_vercel_deployments',
--       'mavly_vercel_domains'
--     );
--    select tablename, policyname, cmd from pg_policies
--     where tablename like 'mavly_vercel_%';
-- 3. One project per website and one hostname per website:
--    select mavly_project_id, count(*) from public.mavly_vercel_projects
--     group by mavly_project_id having count(*) > 1;
--    select hostname, count(*) from public.mavly_vercel_domains
--     group by hostname having count(*) > 1;
-- 4. Owner trigger rejects a forged mapping:
--    -- insert into public.mavly_vercel_projects (...) values (...);
--    -- expect: Vercel mapping owner does not match the Mavly project owner
