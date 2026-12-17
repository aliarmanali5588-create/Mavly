-- Rollback for 038_seed_project_limits.sql
-- Restores the check-only enforce_project_limit and removes the seeded rows.
-- Safe to run even if 038 was never applied (IF EXISTS guards).

delete from public.plan_entitlement_limits
where resource = 'projects'
  and (
      (plan_key = 'starter' and limit_value = 10)
      or (plan_key = 'pro' and limit_value = 50)
      or (plan_key = 'agency' and limit_value = 200)
  );

-- Original check-only variant from 015_entitlements.sql.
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

drop function if exists public.enforce_project_limit(uuid, integer, jsonb);

grant execute on function public.enforce_project_limit(uuid, integer)
to authenticated, service_role;