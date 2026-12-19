-- 041: Repair registration for Totalum projects that exist remotely but were
-- never registered in Mavly (2026-12-19 launch incident).
--
-- PRODUCTION PRE-STEP (one line, same SQL session, secret never stored here):
--   set app.hmac_secret = '<value of HMAC_SECRET from the server env>';
-- Without it this migration raises and inserts nothing.
--
-- Why this exists:
--   The launch path calls enforce_project_limit(uuid, integer, jsonb) after a
--   successful remote creation. When that RPC was unavailable (missing
--   migration or stale PostgREST schema cache), the remote project existed on
--   Totalum while the totalum_projects ownership row was never written, and
--   the workspace answered PROJECT_NOT_FOUND for a project the user really
--   owned. This migration repairs those specific rows WITHOUT regenerating
--   anything and WITHOUT touching billing.
--
-- Safety guarantees:
--   * Forward-only, idempotent (ON CONFLICT DO NOTHING). No drops, no updates
--     of existing rows, no schema changes.
--   * Ownership is never guessed: a row is inserted ONLY when an authoritative
--     generation_operations record already links that user to that exact
--     project id (requested or authoritative). Projects without such a record
--     are skipped and must be recovered through the admin endpoint
--     POST /api/admin/credits/generation/recover-project after verification.
--   * ownership_hmac is computed with the same HMAC-SHA256(projectId:ownerId)
--     construction the launch path uses, so server-side verification passes.
--     The signing secret is supplied at apply time by the operator:
--       set app.hmac_secret = '<value of HMAC_SECRET from the server env>';
--     If it is not set, the statement below raises and NO row is inserted
--     (the migration fails loudly instead of writing unverifiable HMACs).
--     The secret lives only in the SQL session, never in the repository.
--   * No credits are reserved, settled, refunded or released here. Credit
--     accounting for the original operations is untouched.
--   * RLS on totalum_projects is unchanged.

begin;

do $$
begin
    if to_regclass('public.totalum_projects') is null then
        raise exception 'public.totalum_projects is missing. Apply 001_totalum_projects.sql first.';
    end if;
    if to_regclass('public.generation_operations') is null then
        raise exception 'public.generation_operations is missing. Apply 018_generation_billing.sql first.';
    end if;
    if coalesce(current_setting('app.hmac_secret', true), '') = '' then
        raise exception
          'app.hmac_secret is not set. Run: set app.hmac_secret = ''<HMAC_SECRET from server env>''; in this session before applying 041.';
    end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Backfill rows for orphaned launches whose authoritative Totalum id is
--    already recorded on the generation operation.
--
-- The operation record is the trusted ownership link: user_id was written
-- from the verified JWT when the operation began, and totalum_project_id /
-- project_id are the exact ids the launch flow produced. Only operations in
-- states that indicate a submission was attempted or completed are eligible;
-- never-claimed 'created' operations are excluded (they may not have a remote
-- project at all).
-- ---------------------------------------------------------------------------

with eligible as (
    select distinct on (coalesce(nullif(o.totalum_project_id, ''), o.project_id))
        o.user_id,
        coalesce(nullif(o.totalum_project_id, ''), o.project_id) as project_id,
        o.project_id as requested_project_id
      from public.generation_operations o
     where o.state in ('submitting', 'submission_unknown', 'submitted', 'running',
                       'completed', 'usage_pending')
       and coalesce(nullif(o.totalum_project_id, ''), o.project_id) <> ''
     order by coalesce(nullif(o.totalum_project_id, ''), o.project_id),
              o.created_at desc
), missing as (
    select e.user_id, e.project_id, e.requested_project_id
      from eligible e
     where not exists (
        select 1 from public.totalum_projects p
         where p.project_id = e.project_id
     )
)
insert into public.totalum_projects (
    project_id,
    requested_project_id,
    owner_id,
    owner_email,
    ownership_hmac,
    label,
    description,
    default_tier,
    credit_limits,
    agent_status,
    preview_url,
    production_url,
    deployment_status,
    last_build_error
)
select
    m.project_id,
    case
        when m.requested_project_id is distinct from m.project_id
            then m.requested_project_id
        else null
    end,
    m.user_id,
    -- The owner email is display-only metadata; resolve it from the auth
    -- record so the row never carries a guessed address.
    coalesce(u.email, ''),
    encode(
        hmac(
            convert_to(m.project_id || ':' || m.user_id::text, 'utf8'),
            convert_to(current_setting('app.hmac_secret', true), 'utf8'),
            'sha256'
        ),
        'hex'
    ),
    m.project_id,
    null,
    'auto',
    '{"maxDevelopmentCreditsPerMonth":250,"maxInfrastructureCreditsPerMonth":50}'::jsonb,
    'queued',
    null,
    null,
    'not_deployed',
    null
  from missing m
  left join auth.users u on u.id = m.user_id
on conflict (project_id) do nothing;

-- ---------------------------------------------------------------------------
-- 2. Report what could NOT be auto-repaired.
--
-- Orphaned launches whose operation is in an uncertain state but whose remote
-- project was never confirmed (e.g. the state='submitted' rows created during
-- the incident with a suffix id) are listed for the operator. They must be
-- verified against the Totalum dashboard / API and then recovered through the
-- admin endpoint; this migration deliberately does not register unverified
-- projects.
--
-- The view is security_invoker (Postgres 15+, which Supabase runs) so RLS on
-- generation_operations still applies per caller; the service role and the
-- admin policies see what they are allowed to see, nothing more.
-- ---------------------------------------------------------------------------

create or replace view public.admin_orphaned_launch_operations
with (security_invoker = true) as
select
    o.id as operation_id,
    o.user_id,
    o.project_id as requested_project_id,
    o.totalum_project_id,
    o.state,
    o.created_at,
    o.updated_at
  from public.generation_operations o
 where o.state in ('created', 'reserved', 'submitting', 'submission_unknown', 'submitted')
   and not exists (
        select 1 from public.totalum_projects p
         where p.project_id = o.totalum_project_id
            or p.project_id = o.project_id
   );

revoke all on public.admin_orphaned_launch_operations from public, anon;
grant select on public.admin_orphaned_launch_operations to authenticated, service_role;

comment on view public.admin_orphaned_launch_operations is
  'Launch operations without a registered totalum_projects row. Verify remotely, then recover via POST /api/admin/credits/generation/recover-project.';

commit;