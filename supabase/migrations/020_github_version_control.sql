-- Mavly: GitHub source version control, commits, revert/restore and rollback
--
-- Totalum generates source. GitHub stores every source version. Mavly owns the
-- mappings and operation history. Vercel deployments are linked to the exact
-- commit that produced them.
--
-- Design rules:
--   * One private GitHub repository per Mavly website.
--   * One commit per (website, operation id); retries cannot duplicate commits.
--   * One source version row per repository commit.
--   * One rollback row per (website, operation id).
--   * Webhook deliveries are deduplicated by GitHub delivery id.
--   * Customers may SELECT only their own rows. Server writes only.
--
-- Apply after 019_vercel_customer_deployments.sql. Idempotent and safe to re-run.

begin;

do $$
begin
    if to_regclass('public.totalum_projects') is null then
        raise exception 'public.totalum_projects is missing. Apply 001_totalum_projects.sql first.';
    end if;
    if to_regclass('public.mavly_vercel_deployments') is null then
        raise exception 'public.mavly_vercel_deployments is missing. Apply 019_vercel_customer_deployments.sql first.';
    end if;
    if to_regprocedure('public.is_mavly_admin()') is null then
        raise exception 'public.is_mavly_admin() is missing. Apply 003_admin_allowlist.sql first.';
    end if;
end $$;

-- ---------------------------------------------------------------------------
-- GitHub App connection per Mavly user
-- ---------------------------------------------------------------------------

create table if not exists public.github_connections (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade,
    installation_id text not null,
    account_id text,
    account_login text,
    account_type text,
    connection_status text not null default 'connected'
        check (connection_status in ('connected', 'disconnected')),
    created_at timestamptz not null default timezone('utc', now()),
    updated_at timestamptz not null default timezone('utc', now()),
    constraint github_connections_unique_installation
        unique (user_id, installation_id)
);

create index if not exists idx_github_connections_user
    on public.github_connections (user_id, updated_at desc);

-- ---------------------------------------------------------------------------
-- One repository per Mavly website
-- ---------------------------------------------------------------------------

create table if not exists public.github_project_repositories (
    id uuid primary key default gen_random_uuid(),
    mavly_project_id text not null
        references public.totalum_projects (project_id) on delete cascade,
    user_id uuid not null references auth.users (id) on delete cascade,
    installation_id text not null,
    repository_id text not null,
    repository_name text not null,
    repository_owner text not null,
    repository_url text not null,
    default_branch text not null default 'main',
    working_branch text not null default 'mavly/working',
    current_commit_sha text,
    last_synced_commit_sha text,
    sync_status text not null default 'not_connected',
    created_at timestamptz not null default timezone('utc', now()),
    updated_at timestamptz not null default timezone('utc', now()),
    constraint github_project_repositories_one_per_website
        unique (mavly_project_id),
    constraint github_project_repositories_unique_repository
        unique (repository_id)
);

create index if not exists idx_github_project_repositories_user
    on public.github_project_repositories (user_id, updated_at desc);

-- ---------------------------------------------------------------------------
-- Idempotent sync operations
-- ---------------------------------------------------------------------------

create table if not exists public.github_sync_operations (
    id uuid primary key default gen_random_uuid(),
    operation_id text not null,
    mavly_project_id text not null
        references public.totalum_projects (project_id) on delete cascade,
    user_id uuid not null references auth.users (id) on delete cascade,
    repository_id text not null,
    branch text not null default 'main',
    base_commit_sha text,
    resulting_commit_sha text,
    operation_type text not null default 'generation_update'
        check (operation_type in (
            'initial_commit',
            'generation_update',
            'editor_update',
            'revert',
            'restore',
            'external_push'
        )),
    generation_operation_id text,
    status text not null default 'started'
        check (status in ('started', 'completed', 'failed', 'conflict')),
    error_code text,
    created_at timestamptz not null default timezone('utc', now()),
    completed_at timestamptz,
    constraint github_sync_operations_unique_operation
        unique (mavly_project_id, operation_id)
);

create index if not exists idx_github_sync_operations_project
    on public.github_sync_operations (mavly_project_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Source versions (real GitHub commits)
-- ---------------------------------------------------------------------------

create table if not exists public.mavly_source_versions (
    id uuid primary key default gen_random_uuid(),
    mavly_project_id text not null
        references public.totalum_projects (project_id) on delete cascade,
    repository_id text not null,
    commit_sha text not null,
    parent_commit_sha text,
    commit_message text not null,
    source_manifest_hash text,
    source_branch text not null default 'main',
    version_type text not null default 'generation',
    author_login text,
    committed_at timestamptz,
    created_at timestamptz not null default timezone('utc', now()),
    constraint mavly_source_versions_unique_commit
        unique (repository_id, commit_sha)
);

create index if not exists idx_mavly_source_versions_project
    on public.mavly_source_versions (mavly_project_id, committed_at desc);

-- ---------------------------------------------------------------------------
-- Production rollback operations
-- ---------------------------------------------------------------------------

create table if not exists public.mavly_rollback_operations (
    id uuid primary key default gen_random_uuid(),
    operation_id text not null,
    user_id uuid not null references auth.users (id) on delete cascade,
    mavly_project_id text not null
        references public.totalum_projects (project_id) on delete cascade,
    target_commit_sha text,
    target_deployment_id text,
    previous_production_deployment_id text,
    resulting_commit_sha text,
    resulting_deployment_id text,
    rollback_type text not null default 'vercel_instant'
        check (rollback_type in ('vercel_instant', 'redeployment')),
    status text not null default 'started'
        check (status in ('started', 'completed', 'failed')),
    error_message text,
    created_at timestamptz not null default timezone('utc', now()),
    completed_at timestamptz,
    constraint mavly_rollback_operations_unique_operation
        unique (mavly_project_id, operation_id)
);

create index if not exists idx_mavly_rollback_operations_project
    on public.mavly_rollback_operations (mavly_project_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Webhook delivery deduplication
-- ---------------------------------------------------------------------------

create table if not exists public.github_webhook_events (
    id uuid primary key default gen_random_uuid(),
    delivery_id text not null unique,
    event_type text not null,
    repository_id text,
    status text not null default 'received',
    created_at timestamptz not null default timezone('utc', now())
);

-- ---------------------------------------------------------------------------
-- Deployment history: exact source commit mapping
-- ---------------------------------------------------------------------------

alter table public.mavly_vercel_deployments
    add column if not exists source_commit_sha text;
alter table public.mavly_vercel_deployments
    add column if not exists source_repository_id text;
alter table public.mavly_vercel_deployments
    add column if not exists source_branch text;
alter table public.mavly_vercel_deployments
    add column if not exists deployment_origin text not null default 'mavly_publish';
alter table public.mavly_vercel_deployments
    add column if not exists rollback_source_deployment_id text;

create index if not exists idx_mavly_vercel_deployments_source_commit
    on public.mavly_vercel_deployments (mavly_project_id, source_commit_sha);

-- ---------------------------------------------------------------------------
-- Ownership verification and updated_at triggers
-- ---------------------------------------------------------------------------

create or replace function public.mavly_verify_github_owner()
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
    if project_owner <> new.user_id then
        raise exception 'GitHub mapping owner does not match the Mavly project owner';
    end if;
    return new;
end;
$$;

drop trigger if exists trg_github_project_repositories_verify_owner
    on public.github_project_repositories;
create trigger trg_github_project_repositories_verify_owner
    before insert or update of mavly_project_id, user_id
    on public.github_project_repositories
    for each row execute function public.mavly_verify_github_owner();

drop trigger if exists trg_github_sync_operations_verify_owner
    on public.github_sync_operations;
create trigger trg_github_sync_operations_verify_owner
    before insert or update of mavly_project_id, user_id
    on public.github_sync_operations
    for each row execute function public.mavly_verify_github_owner();

drop trigger if exists trg_mavly_source_versions_verify_owner
    on public.mavly_source_versions;
create trigger trg_mavly_source_versions_verify_owner
    before insert or update of mavly_project_id
    on public.mavly_source_versions
    for each row execute function public.mavly_verify_github_owner();

drop trigger if exists trg_mavly_rollback_operations_verify_owner
    on public.mavly_rollback_operations;
create trigger trg_mavly_rollback_operations_verify_owner
    before insert or update of mavly_project_id, user_id
    on public.mavly_rollback_operations
    for each row execute function public.mavly_verify_github_owner();

create or replace function public.mavly_github_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
    new.updated_at = timezone('utc', now());
    return new;
end;
$$;

drop trigger if exists trg_github_connections_touch on public.github_connections;
create trigger trg_github_connections_touch
    before update on public.github_connections
    for each row execute function public.mavly_github_touch_updated_at();

drop trigger if exists trg_github_project_repositories_touch
    on public.github_project_repositories;
create trigger trg_github_project_repositories_touch
    before update on public.github_project_repositories
    for each row execute function public.mavly_github_touch_updated_at();

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

alter table public.github_connections enable row level security;
alter table public.github_project_repositories enable row level security;
alter table public.github_sync_operations enable row level security;
alter table public.mavly_source_versions enable row level security;
alter table public.mavly_rollback_operations enable row level security;
alter table public.github_webhook_events enable row level security;

revoke all on table public.github_connections from public, anon, authenticated;
revoke all on table public.github_project_repositories from public, anon, authenticated;
revoke all on table public.github_sync_operations from public, anon, authenticated;
revoke all on table public.mavly_source_versions from public, anon, authenticated;
revoke all on table public.mavly_rollback_operations from public, anon, authenticated;
revoke all on table public.github_webhook_events from public, anon, authenticated;

grant select on table public.github_connections to authenticated;
grant select on table public.github_project_repositories to authenticated;
grant select on table public.github_sync_operations to authenticated;
grant select on table public.mavly_source_versions to authenticated;
grant select on table public.mavly_rollback_operations to authenticated;
grant all on table public.github_connections to service_role;
grant all on table public.github_project_repositories to service_role;
grant all on table public.github_sync_operations to service_role;
grant all on table public.mavly_source_versions to service_role;
grant all on table public.mavly_rollback_operations to service_role;
grant all on table public.github_webhook_events to service_role;

drop policy if exists "github_connections_select_own" on public.github_connections;
create policy "github_connections_select_own"
    on public.github_connections for select to authenticated
    using (auth.uid() = user_id);

drop policy if exists "github_connections_select_admin" on public.github_connections;
create policy "github_connections_select_admin"
    on public.github_connections for select to authenticated
    using (public.is_mavly_admin());

drop policy if exists "github_project_repositories_select_own" on public.github_project_repositories;
create policy "github_project_repositories_select_own"
    on public.github_project_repositories for select to authenticated
    using (auth.uid() = user_id);

drop policy if exists "github_project_repositories_select_admin" on public.github_project_repositories;
create policy "github_project_repositories_select_admin"
    on public.github_project_repositories for select to authenticated
    using (public.is_mavly_admin());

drop policy if exists "github_sync_operations_select_own" on public.github_sync_operations;
create policy "github_sync_operations_select_own"
    on public.github_sync_operations for select to authenticated
    using (auth.uid() = user_id);

drop policy if exists "mavly_source_versions_select_own" on public.mavly_source_versions;
create policy "mavly_source_versions_select_own"
    on public.mavly_source_versions for select to authenticated
    using (
        exists (
            select 1 from public.github_project_repositories r
             where r.mavly_project_id = mavly_source_versions.mavly_project_id
               and r.user_id = auth.uid()
        )
    );

drop policy if exists "mavly_rollback_operations_select_own" on public.mavly_rollback_operations;
create policy "mavly_rollback_operations_select_own"
    on public.mavly_rollback_operations for select to authenticated
    using (auth.uid() = user_id);

commit;

-- ---------------------------------------------------------------------------
-- Verification queries (run in the Supabase SQL Editor after applying)
-- ---------------------------------------------------------------------------
-- 1. Tables exist:
--    select table_name from information_schema.tables
--     where table_schema = 'public'
--       and table_name in (
--         'github_connections',
--         'github_project_repositories',
--         'github_sync_operations',
--         'mavly_source_versions',
--         'mavly_rollback_operations',
--         'github_webhook_events'
--       );
-- 2. Deployment columns exist:
--    select column_name from information_schema.columns
--     where table_name = 'mavly_vercel_deployments'
--       and column_name in (
--         'source_commit_sha',
--         'source_repository_id',
--         'source_branch',
--         'deployment_origin',
--         'rollback_source_deployment_id'
--       );
-- 3. RLS is enabled:
--    select relname, relrowsecurity from pg_class
--     where relname like 'github_%' or relname = 'mavly_source_versions'
--        or relname = 'mavly_rollback_operations';
-- 4. Duplicate guards:
--    select mavly_project_id, count(*) from public.github_project_repositories
--     group by mavly_project_id having count(*) > 1;
--    select repository_id, commit_sha, count(*) from public.mavly_source_versions
--     group by repository_id, commit_sha having count(*) > 1;
