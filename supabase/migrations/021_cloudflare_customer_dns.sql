-- Mavly: automatic Cloudflare DNS for Vercel customer subdomains
--
-- Totalum generates. GitHub stores source. Vercel deploys and hosts.
-- Cloudflare creates one DNS record for each Mavly subdomain.
-- Mavly stores the mapping and the state. Only the trusted server writes.
--
-- Rules:
--   * Customer hostnames are <project>.sites.mavly.xyz only.
--   * One hostname maps to one Mavly website (019 already enforces this).
--   * One Cloudflare record id is unique inside its zone.
--   * One DNS operation row is reused per hostname. A retry resumes it.
--   * Customers may SELECT their own rows only. Writes use service_role.
--
-- Apply after 019_vercel_customer_deployments.sql and
-- 020_github_version_control.sql. Idempotent and safe to re-run.
-- This file does NOT prove the migration was applied in production.

begin;

do $$
begin
    if to_regclass('public.mavly_vercel_domains') is null then
        raise exception 'public.mavly_vercel_domains is missing. Apply 019_vercel_customer_deployments.sql first.';
    end if;
    if to_regclass('public.totalum_projects') is null then
        raise exception 'public.totalum_projects is missing. Apply 001_totalum_projects.sql first.';
    end if;
    if to_regprocedure('public.is_mavly_admin()') is null then
        raise exception 'public.is_mavly_admin() is missing. Apply 003_admin_allowlist.sql first.';
    end if;
end $$;

-- ---------------------------------------------------------------------------
-- Cloudflare columns on the existing domain registry
-- ---------------------------------------------------------------------------

alter table public.mavly_vercel_domains
    add column if not exists cloudflare_zone_id text,
    add column if not exists cloudflare_record_id text,
    add column if not exists dns_record_type text,
    add column if not exists dns_record_content text,
    add column if not exists dns_proxied boolean,
    add column if not exists dns_ttl integer,
    add column if not exists dns_ownership_marker text,
    add column if not exists cloudflare_status text,
    add column if not exists vercel_verification_state text,
    add column if not exists certificate_state text,
    add column if not exists https_state text,
    add column if not exists last_verified_at timestamptz,
    add column if not exists last_provider_error_code text;

comment on column public.mavly_vercel_domains.verification_state is
    'Domain DNS lifecycle: reserved, vercel_domain_attaching, vercel_config_pending, '
    'dns_record_creating, dns_record_created, dns_verifying, '
    'vercel_domain_verifying, certificate_pending, active, conflict, failed, '
    'removal_pending, removed. Legacy values pending_dns and verified may '
    'still exist on rows created before DNS automation.';

do $$
begin
    if not exists (
        select 1 from pg_constraint
        where conname = 'mavly_vercel_domains_dns_ttl_positive'
    ) then
        alter table public.mavly_vercel_domains
            add constraint mavly_vercel_domains_dns_ttl_positive
            check (dns_ttl is null or dns_ttl > 0);
    end if;
    if not exists (
        select 1 from pg_constraint
        where conname = 'mavly_vercel_domains_dns_record_type_check'
    ) then
        alter table public.mavly_vercel_domains
            add constraint mavly_vercel_domains_dns_record_type_check
            check (
                domain_type <> 'mavly_subdomain'
                or dns_record_type is null
                or dns_record_type in ('CNAME', 'TXT')
            );
    end if;
end $$;

-- One Cloudflare record id per zone. The same record can never be linked to
-- two Mavly domains.
create unique index if not exists uidx_mavly_vercel_domains_cloudflare_record
    on public.mavly_vercel_domains (cloudflare_zone_id, cloudflare_record_id)
    where cloudflare_record_id is not null;

create index if not exists idx_mavly_vercel_domains_dns_state
    on public.mavly_vercel_domains (verification_state, updated_at desc)
    where domain_type = 'mavly_subdomain';

create index if not exists idx_mavly_vercel_domains_cloudflare_status
    on public.mavly_vercel_domains (cloudflare_status, updated_at desc)
    where domain_type = 'mavly_subdomain';

-- ---------------------------------------------------------------------------
-- DNS operations. One row per hostname. A retry resumes the same row.
-- ---------------------------------------------------------------------------

create table if not exists public.mavly_cloudflare_dns_operations (
    id uuid primary key default gen_random_uuid(),
    operation_id text not null
        constraint mavly_cloudflare_dns_operations_operation_unique
        unique,
    hostname text not null
        check (hostname like '%.sites.mavly.xyz' and hostname not like '%.%.sites.mavly.xyz'),
    mavly_project_id text not null
        references public.totalum_projects (project_id) on delete cascade,
    mavly_owner_id uuid not null references auth.users (id) on delete cascade,
    status text not null default 'reserved'
        check (status in (
            'reserved',
            'vercel_domain_attaching',
            'vercel_config_pending',
            'dns_record_creating',
            'dns_record_created',
            'dns_verifying',
            'vercel_domain_verifying',
            'certificate_pending',
            'active',
            'conflict',
            'failed',
            'removal_pending',
            'removed'
        )),
    action text
        check (action is null or action in ('created', 'reused', 'updated')),
    cloudflare_record_id text,
    dns_target text,
    attempt_count integer not null default 0
        check (attempt_count >= 0),
    last_error_code text,
    last_error_message text,
    last_verified_at timestamptz,
    created_at timestamptz not null default timezone('utc', now()),
    updated_at timestamptz not null default timezone('utc', now()),
    constraint mavly_cloudflare_dns_operations_record_unique
        unique (cloudflare_record_id)
);

create index if not exists idx_mavly_cloudflare_dns_ops_project
    on public.mavly_cloudflare_dns_operations (mavly_project_id, created_at desc);
create index if not exists idx_mavly_cloudflare_dns_ops_hostname
    on public.mavly_cloudflare_dns_operations (hostname, created_at desc);
create index if not exists idx_mavly_cloudflare_dns_ops_status
    on public.mavly_cloudflare_dns_operations (status, updated_at desc);

-- No duplicate pending or live operation for the same hostname.
create unique index if not exists uidx_mavly_cloudflare_dns_ops_live_hostname
    on public.mavly_cloudflare_dns_operations (hostname)
    where status in (
        'reserved',
        'vercel_domain_attaching',
        'vercel_config_pending',
        'dns_record_creating',
        'dns_record_created',
        'dns_verifying',
        'vercel_domain_verifying',
        'certificate_pending',
        'active',
        'removal_pending'
    );

-- ---------------------------------------------------------------------------
-- Ownership checks and updated_at triggers
-- ---------------------------------------------------------------------------

create or replace function public.mavly_verify_cloudflare_owner()
returns trigger
language plpgsql
as $$
declare
    project_owner uuid;
begin
    select owner_id into project_owner
    from public.totalum_projects
    where project_id = new.mavly_project_id;

    if project_owner is null then
        raise exception 'Mavly project % does not exist.', new.mavly_project_id
            using errcode = '23503';
    end if;
    if project_owner <> new.mavly_owner_id then
        raise exception 'DNS owner % does not own Mavly project %.',
            new.mavly_owner_id, new.mavly_project_id
            using errcode = '23514';
    end if;
    return new;
end;
$$;

drop trigger if exists trg_mavly_cloudflare_dns_ops_verify_owner
    on public.mavly_cloudflare_dns_operations;
create trigger trg_mavly_cloudflare_dns_ops_verify_owner
    before insert or update of mavly_project_id, mavly_owner_id
    on public.mavly_cloudflare_dns_operations
    for each row execute function public.mavly_verify_cloudflare_owner();

-- Reuse the touch function from 019 when it exists. Create it when missing.
create or replace function public.mavly_vercel_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
    new.updated_at = timezone('utc', now());
    return new;
end;
$$;

drop trigger if exists trg_mavly_cloudflare_dns_ops_touch
    on public.mavly_cloudflare_dns_operations;
create trigger trg_mavly_cloudflare_dns_ops_touch
    before update on public.mavly_cloudflare_dns_operations
    for each row execute function public.mavly_vercel_touch_updated_at();

-- ---------------------------------------------------------------------------
-- Row level security. Customers read their own rows. Only the server writes.
-- ---------------------------------------------------------------------------

alter table public.mavly_cloudflare_dns_operations enable row level security;

revoke all on table public.mavly_cloudflare_dns_operations
    from public, anon, authenticated;

grant select on table public.mavly_cloudflare_dns_operations to authenticated;
grant all on table public.mavly_cloudflare_dns_operations to service_role;

drop policy if exists "mavly_cloudflare_dns_ops_select_own"
    on public.mavly_cloudflare_dns_operations;
create policy "mavly_cloudflare_dns_ops_select_own"
    on public.mavly_cloudflare_dns_operations
    for select
    to authenticated
    using (auth.uid() = mavly_owner_id);

drop policy if exists "mavly_cloudflare_dns_ops_select_admin"
    on public.mavly_cloudflare_dns_operations;
create policy "mavly_cloudflare_dns_ops_select_admin"
    on public.mavly_cloudflare_dns_operations
    for select
    to authenticated
    using (public.is_mavly_admin());

commit;

-- ---------------------------------------------------------------------------
-- Verification queries. Run these after you apply the migration.
-- A matching row count proves the schema exists in that database.
-- ---------------------------------------------------------------------------
-- select to_regclass('public.mavly_cloudflare_dns_operations') as ops_table;
-- select column_name from information_schema.columns
--   where table_schema = 'public' and table_name = 'mavly_vercel_domains'
--     and column_name in ('cloudflare_zone_id','cloudflare_record_id',
--       'dns_record_type','dns_record_content','dns_proxied','dns_ttl',
--       'dns_ownership_marker','cloudflare_status',
--       'vercel_verification_state','certificate_state','https_state',
--       'last_verified_at','last_provider_error_code')
--   order by column_name;
-- select indexname from pg_indexes
--   where schemaname = 'public'
--     and indexname in ('uidx_mavly_vercel_domains_cloudflare_record',
--       'uidx_mavly_cloudflare_dns_ops_live_hostname');
-- select count(*) as managed_dns_records
--   from public.mavly_vercel_domains where cloudflare_record_id is not null;
-- select count(*) as dns_conflicts
--   from public.mavly_vercel_domains where verification_state = 'conflict';
-- select count(*) as failed_dns
--   from public.mavly_vercel_domains
--   where verification_state = 'failed' and domain_type = 'mavly_subdomain';
