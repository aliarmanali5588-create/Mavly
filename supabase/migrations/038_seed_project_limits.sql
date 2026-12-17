-- 038: Seed the plan-based project limits and make enforcement atomic.
--
-- Backward compatible by construction:
--   * Only INSERTs config rows (ON CONFLICT DO NOTHING keeps any admin-set value).
--   * enforce_project_limit keeps a callable two-argument form (p_record is
--     declared without a default so this definition is always canonical and
--     cannot be shadowed by a re-apply of 015); callers that omit the record
--     get the original check-only behavior.
--   * No table or column changes.

-- ---------------------------------------------------------------------------
-- 1. Canonical project limits (final, locked)
-- ---------------------------------------------------------------------------

insert into public.plan_entitlement_limits (plan_key, resource, limit_value)
values
    ('starter', 'projects', 10),
    ('pro', 'projects', 50),
    ('agency', 'projects', 200)
on conflict (plan_key, resource) do nothing;

-- ---------------------------------------------------------------------------
-- 2. Atomic limit check + optional project-row insert
--
-- The advisory lock serializes concurrent launches for the same user, so two
-- simultaneous requests can no longer both take the last free slot: the second
-- sees the row the first inserted (same transaction) before counting.
--
-- p_record shape mirrors insertOwnedProjectToDb (server/supabaseAdmin.ts).
-- When provided, the row is inserted inside the same locked transaction and
-- counted; when NULL the function behaves exactly like the original check.
--
-- The p_record parameter is re-declared (no default) so this definition is
-- always the canonical (uuid, integer, jsonb) function: a later re-apply of
-- 015 (whose 2-argument create or replace would otherwise shadow it and drop
-- the insert path) cannot silently replace this behavior.
-- ---------------------------------------------------------------------------

create or replace function public.enforce_project_limit(
    p_user_id uuid,
    p_limit integer,
    p_record jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_count integer;
    v_existing integer;
begin
    if p_user_id is null then
        raise exception 'a Mavly user id is required' using errcode = '22004';
    end if;
    if auth.uid() is not null and auth.uid() <> p_user_id then
        raise exception 'not authorized' using errcode = '42501';
    end if;

    -- The lock and count also run when no limit is configured, so a launch
    -- without an enforced limit still takes the single atomic write path
    -- (p_record insert inside this transaction). Only a negative limit is
    -- rejected outright.
    if p_limit < 0 then
        raise exception 'p_limit must not be negative' using errcode = '22023';
    end if;

    perform pg_advisory_xact_lock(
        hashtext('mavly_project_limit:' || p_user_id::text)
    );

    select count(*) into v_count
      from public.totalum_projects
     where owner_id = p_user_id;

    if p_record is not null then
        -- (Unenforced launch: p_limit is NULL here; the row is still inserted
        -- under the lock so there is exactly one project-row write path.)
        -- Ownership is taken from p_user_id, never from the record body.
        if coalesce(p_record->>'project_id', '') = ''
            or coalesce(p_record->>'owner_email', '') = ''
            or coalesce(p_record->>'ownership_hmac', '') = ''
            or coalesce(p_record->>'label', '') = ''
        then
            raise exception 'incomplete project record' using errcode = '22023';
        end if;

        -- An existing row for the same project_id (e.g. relaunch of a project
        -- this user already owns) must not consume another slot nor error.
        -- This is checked BEFORE the limit: a user at their ceiling can still
        -- relaunch a project they already own.
        select 1 into v_existing
          from public.totalum_projects
         where project_id = p_record->>'project_id';
        if v_existing is not null then
            return jsonb_build_object(
                'ok', true, 'enforced', true,
                'limit', p_limit, 'current', v_count,
                'already_stored', true
            );
        end if;

        -- New project: enforce the configured limit before inserting.
        if p_limit is not null and v_count >= p_limit then
            return jsonb_build_object(
                'ok', false,
                'enforced', true,
                'code', 'LIMIT_REACHED',
                'limit', p_limit,
                'current', v_count
            );
        end if;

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
        ) values (
            p_record->>'project_id',
            nullif(p_record->>'requested_project_id', ''),
            p_user_id,
            p_record->>'owner_email',
            p_record->>'ownership_hmac',
            p_record->>'label',
            nullif(p_record->>'description', ''),
            coalesce(nullif(p_record->>'default_tier', ''), 'auto'),
            coalesce(
                nullif(p_record->'credit_limits', 'null'::jsonb),
                '{"maxDevelopmentCreditsPerMonth":250,"maxInfrastructureCreditsPerMonth":50}'::jsonb
            ),
            coalesce(nullif(p_record->>'agent_status', ''), 'queued'),
            nullif(p_record->>'preview_url', ''),
            nullif(p_record->>'production_url', ''),
            coalesce(nullif(p_record->>'deployment_status', ''), 'not_deployed'),
            nullif(p_record->>'last_build_error', '')
        );
        v_count := v_count + 1;
        return jsonb_build_object(
            'ok', true, 'enforced', true,
            'limit', p_limit, 'current', v_count,
            'already_stored', false
        );
    end if;

    return jsonb_build_object(
        'ok', true, 'enforced', true, 'limit', p_limit, 'current', v_count
    );
end;
$$;

-- Grants unchanged from 015: authenticated + service_role may execute.
revoke all on function public.enforce_project_limit(uuid, integer, jsonb)
from public, anon;
grant execute on function public.enforce_project_limit(uuid, integer, jsonb)
to authenticated, service_role;