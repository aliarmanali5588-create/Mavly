-- Per-project website design system persisted for live preview and publishing.
-- Apply after 034_checkout_lifecycle_repair.sql.

create table if not exists public.mavly_project_design_systems (
  id uuid primary key default gen_random_uuid(),
  mavly_project_id text not null unique,
  mavly_owner_id uuid not null references auth.users(id) on delete cascade,
  design_system jsonb not null,
  revision integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_mavly_project_design_systems_owner
  on public.mavly_project_design_systems (mavly_owner_id, updated_at desc);

alter table public.mavly_project_design_systems enable row level security;

revoke all on table public.mavly_project_design_systems from public, anon;
grant select, insert, update on table public.mavly_project_design_systems to authenticated;
grant all on table public.mavly_project_design_systems to service_role;

drop policy if exists "mavly_project_design_systems_select_own"
  on public.mavly_project_design_systems;
create policy "mavly_project_design_systems_select_own"
  on public.mavly_project_design_systems
  for select
  using (mavly_owner_id = auth.uid());

drop policy if exists "mavly_project_design_systems_insert_own"
  on public.mavly_project_design_systems;
create policy "mavly_project_design_systems_insert_own"
  on public.mavly_project_design_systems
  for insert
  with check (mavly_owner_id = auth.uid());

drop policy if exists "mavly_project_design_systems_update_own"
  on public.mavly_project_design_systems;
create policy "mavly_project_design_systems_update_own"
  on public.mavly_project_design_systems
  for update
  using (mavly_owner_id = auth.uid())
  with check (mavly_owner_id = auth.uid());

create or replace function public.mavly_project_design_systems_touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_mavly_project_design_systems_touch
  on public.mavly_project_design_systems;
create trigger trg_mavly_project_design_systems_touch
  before update on public.mavly_project_design_systems
  for each row execute function public.mavly_project_design_systems_touch_updated_at();

comment on table public.mavly_project_design_systems is
  'One row per Mavly website. design_system stores the validated versioned design tokens and revision. Backend access only.';

-- Verification queries:
-- select tablename from pg_tables where tablename = 'mavly_project_design_systems';
-- select mavly_project_id, revision, updated_at from public.mavly_project_design_systems order by updated_at desc limit 10;
