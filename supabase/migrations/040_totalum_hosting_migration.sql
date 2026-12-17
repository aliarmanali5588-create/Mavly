-- Mavly: Totalum-exclusive customer website hosting, deployment & domain persistence
--
-- Architecture split:
--   * Mavly owns user accounts, project ownership mapping (totalum_projects),
--     credits, billing, workspace UI, and server-side orchestration.
--   * Totalum exclusively builds, hosts, previews, publishes, and serves all
--     customer websites (frontend, backend, SQLite/D1 database, and domains).
--   * Cloudflare manages automatic DNS records only for Mavly-owned customer
--     subdomains pointing to Totalum's DNS targets.
--
-- Non-destructive guarantee:
--   * Existing historical mavly_vercel_* and github_* tables and rows are
--     preserved intact. Nothing is dropped or deleted.
--   * Customers may SELECT their own rows only. Only the trusted server
--     (service_role) writes to these tables after verifying project ownership.
--
-- Apply after 001_totalum_projects.sql and 003_admin_allowlist.sql.
-- Idempotent and safe to re-run.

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
-- Totalum deployment history
-- ---------------------------------------------------------------------------

create table if not exists public.mavly_project_deployments (
    id uuid primary key default gen_random_uuid(),
    operation_id text not null,
    mavly_project_id text not null
        references public.totalum_projects (project_id) on delete cascade,
    mavly_owner_id uuid not null references auth.users (id) on delete cascade,
    provider text not null default 'totalum'
        check (provider in ('totalum')),
    totalum_deployment_id text,
    development_version_id text,
    state text not null default 'queued'
        check (state in (
            'queued',
            'building',
            'migration',
            'upload',
            'probe',
            'fixing',
            'deploying',
            'published',
            'ready',
            'failed',
            'cancelled'
        )),
    step text,
    production_url text,
    error_code text,
    error_message text,
    error_details jsonb,
    is_current_production boolean not null default false,
    ready_at timestamptz,
    created_at timestamptz not null default timezone('utc', now()),
    updated_at timestamptz not null default timezone('utc', now()),
    constraint mavly_project_deployments_one_per_operation
        unique (mavly_project_id, operation_id)
);

create index if not exists idx_mavly_project_deployments_project
    on public.mavly_project_deployments (mavly_project_id, created_at desc);
create index if not exists idx_mavly_project_deployments_state
    on public.mavly_project_deployments (state, updated_at desc);
create index if not exists idx_mavly_project_deployments_owner
    on public.mavly_project_deployments (mavly_owner_id, created_at desc);

create unique index if not exists uidx_mavly_project_deployments_production
    on public.mavly_project_deployments (mavly_project_id)
    where is_current_production;

-- ---------------------------------------------------------------------------
-- Totalum customer & subdomain domain mapping (1 active domain per project)
-- ---------------------------------------------------------------------------

create table if not exists public.mavly_project_domains (
    id uuid primary key default gen_random_uuid(),
    hostname text not null,
    mavly_project_id text not null
        references public.totalum_projects (project_id) on delete cascade,
    mavly_owner_id uuid not null references auth.users (id) on delete cascade,
    provider text not null default 'totalum'
        check (provider in ('totalum')),
    domain_type text not null default 'custom'
        check (domain_type in ('custom', 'mavly_subdomain')),
    verification_state text not null default 'pending_dns',
    totalum_status text,
    totalum_ssl_status text,
    is_primary boolean not null default false,
    dns_records jsonb,
    cloudflare_zone_id text,
    cloudflare_record_id text,
    dns_record_type text,
    dns_record_content text,
    dns_proxied boolean,
    dns_ttl integer
        check (dns_ttl is null or dns_ttl > 0),
    dns_ownership_marker text,
    cloudflare_status text,
    certificate_state text,
    https_state text,
    last_verified_at timestamptz,
    last_provider_error_code text,
    created_at timestamptz not null default timezone('utc', now()),
    updated_at timestamptz not null default timezone('utc', now())
);

create unique index if not exists uidx_mavly_project_domains_active_hostname
    on public.mavly_project_domains (hostname)
    where verification_state <> 'removed';

create index if not exists idx_mavly_project_domains_project
    on public.mavly_project_domains (mavly_project_id, created_at asc);

create unique index if not exists uidx_mavly_project_domains_primary
    on public.mavly_project_domains (mavly_project_id)
    where is_primary;

create unique index if not exists uidx_mavly_project_domains_active_project
    on public.mavly_project_domains (mavly_project_id)
    where verification_state <> 'removed';

create unique index if not exists uidx_mavly_project_domains_cloudflare_record
    on public.mavly_project_domains (cloudflare_zone_id, cloudflare_record_id)
    where cloudflare_record_id is not null;

-- ---------------------------------------------------------------------------
-- Cloudflare DNS operations for Totalum-backed Mavly customer subdomains
-- ---------------------------------------------------------------------------

create table if not exists public.mavly_hosting_dns_operations (
    id uuid primary key default gen_random_uuid(),
    operation_id text not null
        constraint mavly_hosting_dns_operations_operation_unique
        unique,
    hostname text not null,
    mavly_project_id text not null
        references public.totalum_projects (project_id) on delete cascade,
    mavly_owner_id uuid not null references auth.users (id) on delete cascade,
    status text not null default 'reserved'
        check (status in (
            'reserved',
            'totalum_domain_attaching',
            'totalum_config_pending',
            'dns_record_creating',
            'dns_record_created',
            'dns_verifying',
            'totalum_domain_verifying',
            'certificate_pending',
            'active',
            'conflict',
            'failed',
            'removal_pending',
            'removed'
        )),
    action text
        check (action is null or action in ('created', 'reused', 'updated')),
    cloudflare_record_id text
        constraint mavly_hosting_dns_operations_record_unique
        unique,
    dns_target text,
    attempt_count integer not null default 0
        check (attempt_count >= 0),
    last_error_code text,
    last_error_message text,
    last_verified_at timestamptz,
    created_at timestamptz not null default timezone('utc', now()),
    updated_at timestamptz not null default timezone('utc', now())
);

create index if not exists idx_mavly_hosting_dns_ops_project
    on public.mavly_hosting_dns_operations (mavly_project_id, created_at desc);
create index if not exists idx_mavly_hosting_dns_ops_hostname
    on public.mavly_hosting_dns_operations (hostname, created_at desc);
create index if not exists idx_mavly_hosting_dns_ops_status
    on public.mavly_hosting_dns_operations (status, updated_at desc);

create unique index if not exists uidx_mavly_hosting_dns_ops_live_hostname
    on public.mavly_hosting_dns_operations (hostname)
    where status in (
        'reserved',
        'totalum_domain_attaching',
        'totalum_config_pending',
        'dns_record_creating',
        'dns_record_created',
        'dns_verifying',
        'totalum_domain_verifying',
        'certificate_pending',
        'active',
        'removal_pending'
    );

-- ---------------------------------------------------------------------------
-- Ownership verification and updated_at triggers
-- ---------------------------------------------------------------------------

create or replace function public.mavly_verify_hosting_owner()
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
        raise exception 'Mavly project % does not exist', new.mavly_project_id
            using errcode = '23503';
    end if;
    if project_owner <> new.mavly_owner_id then
        raise exception 'Hosting owner % does not match Mavly project % owner',
            new.mavly_owner_id, new.mavly_project_id
            using errcode = '23514';
    end if;
    return new;
end;
$$;

drop trigger if exists trg_mavly_project_deployments_verify_owner
    on public.mavly_project_deployments;
create trigger trg_mavly_project_deployments_verify_owner
    before insert or update of mavly_project_id, mavly_owner_id
    on public.mavly_project_deployments
    for each row execute function public.mavly_verify_hosting_owner();

drop trigger if exists trg_mavly_project_domains_verify_owner
    on public.mavly_project_domains;
create trigger trg_mavly_project_domains_verify_owner
    before insert or update of mavly_project_id, mavly_owner_id
    on public.mavly_project_domains
    for each row execute function public.mavly_verify_hosting_owner();

drop trigger if exists trg_mavly_hosting_dns_ops_verify_owner
    on public.mavly_hosting_dns_operations;
create trigger trg_mavly_hosting_dns_ops_verify_owner
    before insert or update of mavly_project_id, mavly_owner_id
    on public.mavly_hosting_dns_operations
    for each row execute function public.mavly_verify_hosting_owner();

create or replace function public.mavly_hosting_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
    new.updated_at = timezone('utc', now());
    return new;
end;
$$;

drop trigger if exists trg_mavly_project_deployments_touch on public.mavly_project_deployments;
create trigger trg_mavly_project_deployments_touch
    before update on public.mavly_project_deployments
    for each row execute function public.mavly_hosting_touch_updated_at();

drop trigger if exists trg_mavly_project_domains_touch on public.mavly_project_domains;
create trigger trg_mavly_project_domains_touch
    before update on public.mavly_project_domains
    for each row execute function public.mavly_hosting_touch_updated_at();

drop trigger if exists trg_mavly_hosting_dns_ops_touch on public.mavly_hosting_dns_operations;
create trigger trg_mavly_hosting_dns_ops_touch
    before update on public.mavly_hosting_dns_operations
    for each row execute function public.mavly_hosting_touch_updated_at();

-- ---------------------------------------------------------------------------
-- Row level security (customer SELECT only, server service_role writes)
-- ---------------------------------------------------------------------------

alter table public.mavly_project_deployments enable row level security;
alter table public.mavly_project_domains enable row level security;
alter table public.mavly_hosting_dns_operations enable row level security;

revoke all on table public.mavly_project_deployments from public, anon, authenticated;
revoke all on table public.mavly_project_domains from public, anon, authenticated;
revoke all on table public.mavly_hosting_dns_operations from public, anon, authenticated;

grant select on table public.mavly_project_deployments to authenticated;
grant select on table public.mavly_project_domains to authenticated;
grant select on table public.mavly_hosting_dns_operations to authenticated;

grant all on table public.mavly_project_deployments to service_role;
grant all on table public.mavly_project_domains to service_role;
grant all on table public.mavly_hosting_dns_operations to service_role;

drop policy if exists "mavly_project_deployments_select_own" on public.mavly_project_deployments;
create policy "mavly_project_deployments_select_own"
    on public.mavly_project_deployments
    for select
    to authenticated
    using (auth.uid() = mavly_owner_id);

drop policy if exists "mavly_project_deployments_select_admin" on public.mavly_project_deployments;
create policy "mavly_project_deployments_select_admin"
    on public.mavly_project_deployments
    for select
    to authenticated
    using (public.is_mavly_admin());

drop policy if exists "mavly_project_domains_select_own" on public.mavly_project_domains;
create policy "mavly_project_domains_select_own"
    on public.mavly_project_domains
    for select
    to authenticated
    using (auth.uid() = mavly_owner_id);

drop policy if exists "mavly_project_domains_select_admin" on public.mavly_project_domains;
create policy "mavly_project_domains_select_admin"
    on public.mavly_project_domains
    for select
    to authenticated
    using (public.is_mavly_admin());

drop policy if exists "mavly_hosting_dns_ops_select_own" on public.mavly_hosting_dns_operations;
create policy "mavly_hosting_dns_ops_select_own"
    on public.mavly_hosting_dns_operations
    for select
    to authenticated
    using (auth.uid() = mavly_owner_id);

drop policy if exists "mavly_hosting_dns_ops_select_admin" on public.mavly_hosting_dns_operations;
create policy "mavly_hosting_dns_ops_select_admin"
    on public.mavly_hosting_dns_operations
    for select
    to authenticated
    using (public.is_mavly_admin());

commit;
