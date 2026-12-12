-- Mavly: persistent, append-only administrative audit trail.
--
-- Apply 003_admin_allowlist.sql, 004_mavly_billing.sql,
-- 005_account_suspension.sql, 006_admin_payments.sql and
-- 007_platform_announcements.sql first. This migration is idempotent.
--
-- Design:
--   * public.admin_activity_logs is the single source of truth for the Admin
--     Activity Log. Only the allowlisted administrator may read it (RLS); no
--     client role has INSERT/UPDATE/DELETE privileges.
--   * Administrative mutations are audited by AFTER triggers in the same
--     transaction as the change, so a successful mutation cannot silently lose
--     its audit record. The actor identity comes from auth.uid() (the verified
--     admin JWT), never from a client-supplied name, email or id.
--   * Payment records written by a trusted provider/webhook synchronizer have
--     no end-user JWT; those rows are attributed to "Mavly System".
--   * Session and security events are written through SECURITY DEFINER
--     functions. record_admin_activity() re-checks is_mavly_admin();
--     record_admin_security_event() records the caller's own identity only.
--   * There is no update or delete policy and no grant: the trail is
--     append-only and the API exposes read endpoints only.
--   * Details never contain passwords, tokens, API keys or payment
--     credentials.

begin;

do $$
begin
    if to_regprocedure('public.is_mavly_admin()') is null then
        raise exception
            'public.is_mavly_admin() is missing. Apply 003_admin_allowlist.sql first.';
    end if;
    if to_regclass('public.mavly_account_audit') is null then
        raise exception
            'public.mavly_account_audit is missing. Apply 005_account_suspension.sql before 008_admin_activity_logs.sql.';
    end if;
    if to_regclass('public.mavly_payments') is null then
        raise exception
            'public.mavly_payments is missing. Apply 004_mavly_billing.sql before 008_admin_activity_logs.sql.';
    end if;
    if to_regclass('public.mavly_payment_refunds') is null then
        raise exception
            'public.mavly_payment_refunds is missing. Apply 006_admin_payments.sql before 008_admin_activity_logs.sql.';
    end if;
    if to_regclass('public.platform_announcements') is null then
        raise exception
            'public.platform_announcements is missing. Apply 007_platform_announcements.sql before 008_admin_activity_logs.sql.';
    end if;
end $$;

/* -------------------------------------------------------------------------- */
/* Audit table                                                                */
/* -------------------------------------------------------------------------- */

create table if not exists public.admin_activity_logs (
    id uuid primary key default gen_random_uuid(),
    admin_user_id uuid references auth.users (id) on delete set null,
    admin_email text,
    admin_name text,
    action_type text not null
        check (action_type in (
            'authentication',
            'user_management',
            'payments',
            'platform_controls',
            'security'
        )),
    action_label text not null
        check (char_length(btrim(action_label)) between 1 and 120),
    target_type text
        check (
            target_type is null
            or target_type in (
                'user', 'announcement', 'payment', 'refund',
                'session', 'endpoint', 'system'
            )
        ),
    target_id text,
    target_label text,
    details jsonb not null default '{}'::jsonb,
    ip_address inet,
    user_agent text,
    created_at timestamptz not null default now(),
    constraint admin_activity_logs_details_object
        check (jsonb_typeof(details) = 'object')
);

create index if not exists idx_admin_activity_logs_created_at
    on public.admin_activity_logs (created_at desc, id desc);
create index if not exists idx_admin_activity_logs_admin
    on public.admin_activity_logs (admin_user_id, created_at desc);
create index if not exists idx_admin_activity_logs_action_type
    on public.admin_activity_logs (action_type, created_at desc);
create index if not exists idx_admin_activity_logs_target_type
    on public.admin_activity_logs (target_type, created_at desc);
create index if not exists idx_admin_activity_logs_target_id
    on public.admin_activity_logs (target_id, created_at desc);

alter table public.admin_activity_logs enable row level security;
alter table public.admin_activity_logs force row level security;
alter table public.admin_activity_logs replica identity full;

revoke all on table public.admin_activity_logs
    from public, anon, authenticated;
-- Read access is granted to signed-in users but every row is gated by the
-- single-admin RLS policy below. No INSERT/UPDATE/DELETE privilege exists for
-- clients: rows are written only by trusted SECURITY DEFINER code/triggers.
grant select on table public.admin_activity_logs to authenticated;
grant all on table public.admin_activity_logs to service_role;

drop policy if exists "admin_activity_logs_select_admin"
    on public.admin_activity_logs;
create policy "admin_activity_logs_select_admin"
    on public.admin_activity_logs
    for select
    to authenticated
    using (public.is_mavly_admin());

/* -------------------------------------------------------------------------- */
/* Realtime                                                                   */
/* -------------------------------------------------------------------------- */

do $$
begin
    if exists (
        select 1 from pg_publication where pubname = 'supabase_realtime'
    ) then
        if not exists (
            select 1
            from pg_publication_tables
            where pubname = 'supabase_realtime'
              and schemaname = 'public'
              and tablename = 'admin_activity_logs'
        ) then
            alter publication supabase_realtime
                add table public.admin_activity_logs;
        end if;
    end if;
end $$;

/* -------------------------------------------------------------------------- */
/* Identity + insert helpers (internal)                                       */
/* -------------------------------------------------------------------------- */

-- Trusted admin identity for a given auth user. Returns null for system writes
-- (for example a provider webhook) that have no end-user JWT.
create or replace function public.admin_activity_actor(p_user_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
    select jsonb_build_object(
        'id', u.id,
        'email', u.email,
        'name', coalesce(
            nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
            nullif(btrim(u.raw_user_meta_data ->> 'name'), ''),
            nullif(btrim(u.raw_user_meta_data ->> 'display_name'), ''),
            split_part(coalesce(u.email, ''), '@', 1),
            'Mavly System'
        )
    )
    from auth.users u
    where u.id = p_user_id;
$$;

revoke all on function public.admin_activity_actor(uuid)
    from public, anon, authenticated;

create or replace function public.insert_admin_activity_log(
    p_admin_user_id uuid,
    p_admin_email text,
    p_admin_name text,
    p_action_type text,
    p_action_label text,
    p_target_type text,
    p_target_id text,
    p_target_label text,
    p_details jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_id uuid;
begin
    insert into public.admin_activity_logs (
        admin_user_id,
        admin_email,
        admin_name,
        action_type,
        action_label,
        target_type,
        target_id,
        target_label,
        details
    )
    values (
        p_admin_user_id,
        nullif(btrim(coalesce(p_admin_email, '')), ''),
        nullif(btrim(coalesce(p_admin_name, '')), ''),
        p_action_type,
        left(btrim(p_action_label), 120),
        p_target_type,
        left(nullif(btrim(coalesce(p_target_id, '')), ''), 300),
        left(nullif(btrim(coalesce(p_target_label, '')), ''), 300),
        coalesce(p_details, '{}'::jsonb)
    )
    returning id into v_id;

    return v_id;
end;
$$;

revoke all on function public.insert_admin_activity_log(
    uuid, text, text, text, text, text, text, text, jsonb
) from public, anon, authenticated;

/* -------------------------------------------------------------------------- */
/* Session + security events                                                  */
/* -------------------------------------------------------------------------- */

-- Records an event for the authenticated administrator. Deduplication prevents
-- a page refresh storm from writing a login row on every request.
create or replace function public.record_admin_activity(
    p_action_type text,
    p_action_label text,
    p_target_type text default null,
    p_target_id text default null,
    p_target_label text default null,
    p_details jsonb default '{}'::jsonb,
    p_dedupe_minutes integer default 0
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor jsonb;
    v_dedupe_minutes integer := least(greatest(coalesce(p_dedupe_minutes, 0), 0), 1440);
begin
    if not public.is_mavly_admin() then
        raise exception 'not authorized' using errcode = '42501';
    end if;

    if p_action_type not in (
        'authentication', 'user_management', 'payments',
        'platform_controls', 'security'
    ) then
        raise exception 'invalid action type' using errcode = '22023';
    end if;

    if char_length(btrim(coalesce(p_action_label, ''))) < 1
       or char_length(btrim(p_action_label)) > 120 then
        raise exception 'invalid action label' using errcode = '22023';
    end if;

    v_actor := public.admin_activity_actor(auth.uid());
    if v_actor is null then
        raise exception 'administrator identity not found' using errcode = '42501';
    end if;

    if v_dedupe_minutes > 0 and exists (
        select 1
        from public.admin_activity_logs l
        where l.admin_user_id = auth.uid()
          and l.action_label = btrim(p_action_label)
          and l.created_at > now() - make_interval(mins => v_dedupe_minutes)
    ) then
        return null;
    end if;

    return public.insert_admin_activity_log(
        auth.uid(),
        v_actor ->> 'email',
        v_actor ->> 'name',
        p_action_type,
        p_action_label,
        p_target_type,
        p_target_id,
        p_target_label,
        coalesce(p_details, '{}'::jsonb)
    );
end;
$$;

revoke all on function public.record_admin_activity(
    text, text, text, text, text, jsonb, integer
) from public, anon, authenticated;
grant execute on function public.record_admin_activity(
    text, text, text, text, text, jsonb, integer
) to authenticated;

-- Records an unauthorized attempt against a protected admin endpoint. Any
-- authenticated account may report only its own attempt; the admin identity is
-- taken from auth.uid(). Repeated attempts on the same route within five
-- minutes collapse into one row.
create or replace function public.record_admin_security_event(
    p_route text,
    p_method text,
    p_reason text,
    p_action_label text default 'Unauthorized Admin Access Attempt'
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor jsonb;
    v_uid uuid := auth.uid();
    v_route text := left(coalesce(nullif(btrim(p_route), ''), '/api/admin'), 300);
    v_method text := upper(left(coalesce(nullif(btrim(p_method), ''), 'GET'), 12));
    v_label text := left(
        coalesce(nullif(btrim(p_action_label), ''), 'Unauthorized Admin Access Attempt'),
        120
    );
begin
    if v_uid is null then
        raise exception 'authentication required' using errcode = '42501';
    end if;

    v_actor := public.admin_activity_actor(v_uid);
    if v_actor is null then
        raise exception 'authenticated identity not found' using errcode = '42501';
    end if;

    if exists (
        select 1
        from public.admin_activity_logs l
        where l.admin_user_id = v_uid
          and l.action_label = v_label
          and l.target_id = v_route
          and l.created_at > now() - interval '5 minutes'
    ) then
        return null;
    end if;

    return public.insert_admin_activity_log(
        v_uid,
        v_actor ->> 'email',
        v_actor ->> 'name',
        'security',
        v_label,
        'endpoint',
        v_route,
        v_method || ' ' || v_route,
        jsonb_build_object(
            'summary', format('Denied %s %s', v_method, v_route),
            'reason', left(coalesce(nullif(btrim(p_reason), ''), 'not authorized'), 300),
            'method', v_method,
            'route', v_route
        )
    );
end;
$$;

revoke all on function public.record_admin_security_event(text, text, text, text)
    from public, anon, authenticated;
grant execute on function public.record_admin_security_event(text, text, text, text)
    to authenticated;

/* -------------------------------------------------------------------------- */
/* Reads                                                                      */
/* -------------------------------------------------------------------------- */

create or replace function public.admin_activity_log_entry(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
    select jsonb_build_object(
        'id', l.id,
        'adminUserId', l.admin_user_id,
        'adminName', coalesce(l.admin_name, l.admin_email, 'Mavly System'),
        'adminEmail', l.admin_email,
        'actionType', l.action_type,
        'actionLabel', l.action_label,
        'targetType', l.target_type,
        'targetId', l.target_id,
        'targetLabel', l.target_label,
        'details', coalesce(l.details, '{}'::jsonb),
        'ipAddress', l.ip_address::text,
        'userAgent', l.user_agent,
        'createdAt', l.created_at
    )
    from public.admin_activity_logs l
    where l.id = p_id;
$$;

revoke all on function public.admin_activity_log_entry(uuid)
    from public, anon, authenticated;

create or replace function public.admin_list_activity_logs(
    p_search text default null,
    p_action_type text default null,
    p_admin_id uuid default null,
    p_from timestamptz default null,
    p_to timestamptz default null,
    p_limit integer default 25,
    p_offset integer default 0,
    p_sort text default 'desc'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_search text := nullif(btrim(coalesce(p_search, '')), '');
    v_type text := lower(nullif(btrim(coalesce(p_action_type, '')), ''));
    v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
    v_offset integer := greatest(coalesce(p_offset, 0), 0);
    v_sort text := lower(coalesce(nullif(btrim(p_sort), ''), 'desc'));
    v_entries jsonb;
    v_total bigint;
begin
    if not public.is_mavly_admin() then
        raise exception 'not authorized' using errcode = '42501';
    end if;

    if v_type in ('', 'all') then
        v_type := null;
    end if;

    if v_type is not null and v_type not in (
        'authentication', 'user_management', 'payments',
        'platform_controls', 'security'
    ) then
        raise exception 'invalid action type' using errcode = '22023';
    end if;

    if v_sort not in ('asc', 'desc') then
        raise exception 'invalid sort direction' using errcode = '22023';
    end if;

    with filtered as (
        select l.id, l.created_at
        from public.admin_activity_logs l
        where (
                v_search is null
                or position(
                    lower(v_search) in lower(concat_ws(
                        ' ',
                        l.admin_name,
                        l.admin_email,
                        l.action_label,
                        l.target_label,
                        l.target_id,
                        l.details::text
                    ))
                ) > 0
              )
          and (v_type is null or l.action_type = v_type)
          and (p_admin_id is null or l.admin_user_id = p_admin_id)
          and (p_from is null or l.created_at >= p_from)
          and (p_to is null or l.created_at < p_to)
    ),
    page as (
        select f.id, f.created_at
        from filtered f
        order by
            case when v_sort = 'asc' then f.created_at end asc nulls last,
            case when v_sort = 'desc' then f.created_at end desc nulls last,
            case when v_sort = 'asc' then f.id end asc,
            case when v_sort = 'desc' then f.id end desc
        limit v_limit
        offset v_offset
    )
    select
        coalesce(
            jsonb_agg(
                public.admin_activity_log_entry(p.id)
                order by
                    case when v_sort = 'asc' then p.created_at end asc nulls last,
                    case when v_sort = 'desc' then p.created_at end desc nulls last,
                    case when v_sort = 'asc' then p.id end asc,
                    case when v_sort = 'desc' then p.id end desc
            ),
            '[]'::jsonb
        ),
        (select count(*) from filtered)
    into v_entries, v_total
    from page p;

    return jsonb_build_object(
        'entries', v_entries,
        'total', coalesce(v_total, 0),
        'limit', v_limit,
        'offset', v_offset
    );
end;
$$;

revoke all on function public.admin_list_activity_logs(
    text, text, uuid, timestamptz, timestamptz, integer, integer, text
) from public;
grant execute on function public.admin_list_activity_logs(
    text, text, uuid, timestamptz, timestamptz, integer, integer, text
) to authenticated;

create or replace function public.admin_activity_log_filters()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
    if not public.is_mavly_admin() then
        raise exception 'not authorized' using errcode = '42501';
    end if;

    return jsonb_build_object(
        'actionTypes', jsonb_build_array(
            jsonb_build_object(
                'value', 'authentication', 'label', 'Authentication',
                'count', (select count(*) from public.admin_activity_logs where action_type = 'authentication')
            ),
            jsonb_build_object(
                'value', 'user_management', 'label', 'User Management',
                'count', (select count(*) from public.admin_activity_logs where action_type = 'user_management')
            ),
            jsonb_build_object(
                'value', 'payments', 'label', 'Payments',
                'count', (select count(*) from public.admin_activity_logs where action_type = 'payments')
            ),
            jsonb_build_object(
                'value', 'platform_controls', 'label', 'Platform Controls',
                'count', (select count(*) from public.admin_activity_logs where action_type = 'platform_controls')
            ),
            jsonb_build_object(
                'value', 'security', 'label', 'Security',
                'count', (select count(*) from public.admin_activity_logs where action_type = 'security')
            )
        ),
        'admins', coalesce(
            (
                select jsonb_agg(
                    jsonb_build_object(
                        'id', a.id,
                        'name', a.name,
                        'email', a.email,
                        'count', (
                            select count(*)
                            from public.admin_activity_logs l
                            where l.admin_user_id = a.id
                        )
                    )
                    order by a.name, a.email
                )
                from (
                    select distinct
                        u.id,
                        coalesce(
                            nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
                            nullif(btrim(u.raw_user_meta_data ->> 'name'), ''),
                            nullif(btrim(u.raw_user_meta_data ->> 'display_name'), ''),
                            split_part(coalesce(u.email, ''), '@', 1),
                            'Administrator'
                        ) as name,
                        u.email
                    from auth.users u
                    where exists (
                        select 1
                        from public.admin_allowlist al
                        where lower(al.email) = lower(u.email)
                    )
                ) a
            ),
            '[]'::jsonb
        )
    );
end;
$$;

revoke all on function public.admin_activity_log_filters() from public;
grant execute on function public.admin_activity_log_filters()
    to authenticated;

create or replace function public.admin_get_activity_log(p_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_entry jsonb;
begin
    if not public.is_mavly_admin() then
        raise exception 'not authorized' using errcode = '42501';
    end if;

    if p_id is null then
        raise exception 'invalid activity id' using errcode = '22023';
    end if;

    v_entry := public.admin_activity_log_entry(p_id);
    if v_entry is null then
        raise exception 'activity entry not found' using errcode = 'P0002';
    end if;

    return v_entry;
end;
$$;

revoke all on function public.admin_get_activity_log(uuid) from public;
grant execute on function public.admin_get_activity_log(uuid)
    to authenticated;

/* -------------------------------------------------------------------------- */
/* Platform announcement triggers                                             */
/* -------------------------------------------------------------------------- */

create or replace function public.audit_platform_announcement_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor jsonb := public.admin_activity_actor(auth.uid());
    v_label text;
    v_details jsonb;
    v_target_label text;
begin
    if tg_op = 'DELETE' then
        perform public.insert_admin_activity_log(
            (v_actor ->> 'id')::uuid,
            v_actor ->> 'email',
            v_actor ->> 'name',
            'platform_controls',
            'Announcement Deleted',
            'announcement',
            old.id::text,
            left(old.heading, 200),
            jsonb_build_object(
                'summary', format('Deleted the announcement "%s"', left(old.heading, 120)),
                'bannerType', old.banner_type,
                'placement', old.display_placement
            )
        );
        return old;
    end if;

    if tg_op = 'INSERT' then
        v_label := 'Announcement Created';
        v_details := jsonb_build_object(
            'summary', format(
                'Created a %s announcement for %s',
                new.banner_type,
                new.display_placement
            ),
            'bannerType', new.banner_type,
            'placement', new.display_placement,
            'status', public.platform_announcement_status(
                new.is_active, new.published_at, new.starts_at, new.ends_at
            )
        );
    else
        if new.published_at is not null and old.published_at is null then
            v_label := 'Announcement Published';
            v_details := jsonb_build_object(
                'summary', format('Published "%s"', left(new.heading, 120)),
                'placement', new.display_placement,
                'previousStatus', public.platform_announcement_status(
                    old.is_active, old.published_at, old.starts_at, old.ends_at
                ),
                'newStatus', public.platform_announcement_status(
                    new.is_active, new.published_at, new.starts_at, new.ends_at
                )
            );
        elsif new.is_active is distinct from old.is_active then
            if new.is_active then
                v_label := 'Announcement Published';
                v_details := jsonb_build_object(
                    'summary', format('Republished "%s"', left(new.heading, 120)),
                    'placement', new.display_placement
                );
            else
                v_label := 'Announcement Deactivated';
                v_details := jsonb_build_object(
                    'summary', format('Deactivated "%s"', left(new.heading, 120)),
                    'placement', new.display_placement
                );
            end if;
        elsif new.starts_at is distinct from old.starts_at
           or new.ends_at is distinct from old.ends_at then
            v_label := 'Announcement Schedule Changed';
            v_details := jsonb_build_object(
                'summary', format('Changed the schedule for "%s"', left(new.heading, 120)),
                'previousStartsAt', old.starts_at,
                'previousEndsAt', old.ends_at,
                'startsAt', new.starts_at,
                'endsAt', new.ends_at
            );
        elsif new.heading is distinct from old.heading
           or new.message is distinct from old.message
           or new.banner_type is distinct from old.banner_type
           or new.display_placement is distinct from old.display_placement then
            v_label := 'Announcement Updated';
            v_details := jsonb_build_object(
                'summary', format('Updated "%s"', left(new.heading, 120)),
                'bannerType', new.banner_type,
                'placement', new.display_placement,
                'headingChanged', new.heading is distinct from old.heading,
                'messageChanged', new.message is distinct from old.message,
                'typeChanged', new.banner_type is distinct from old.banner_type,
                'placementChanged', new.display_placement is distinct from old.display_placement
            );
        else
            -- Revision-only writes (for example an idempotent publish) are not
            -- new administrative actions and must not create duplicate events.
            return new;
        end if;
    end if;

    v_target_label := left(new.heading, 200);

    perform public.insert_admin_activity_log(
        (v_actor ->> 'id')::uuid,
        v_actor ->> 'email',
        v_actor ->> 'name',
        'platform_controls',
        v_label,
        'announcement',
        new.id::text,
        v_target_label,
        v_details
    );

    return new;
end;
$$;

revoke all on function public.audit_platform_announcement_change()
    from public, anon, authenticated;

drop trigger if exists trg_audit_platform_announcements
    on public.platform_announcements;
create trigger trg_audit_platform_announcements
    after insert or update or delete on public.platform_announcements
    for each row
    execute function public.audit_platform_announcement_change();

/* -------------------------------------------------------------------------- */
/* Account suspension / reactivation trigger                                  */
/* -------------------------------------------------------------------------- */

create or replace function public.audit_mavly_account_status_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor jsonb := public.admin_activity_actor(new.performed_by);
    v_target jsonb;
    v_label text;
begin
    select jsonb_build_object(
        'email', u.email,
        'name', coalesce(
            nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
            nullif(btrim(u.raw_user_meta_data ->> 'name'), ''),
            nullif(btrim(u.raw_user_meta_data ->> 'display_name'), ''),
            split_part(coalesce(u.email, ''), '@', 1)
        )
    )
    into v_target
    from auth.users u
    where u.id = new.user_id;

    v_label := case
        when new.action = 'suspended' then 'Account Suspended'
        else 'Account Reactivated'
    end;

    perform public.insert_admin_activity_log(
        (v_actor ->> 'id')::uuid,
        v_actor ->> 'email',
        coalesce(v_actor ->> 'name', 'Mavly System'),
        'user_management',
        v_label,
        'user',
        new.user_id::text,
        left(
            coalesce(
                nullif(v_target ->> 'name', '') || ' (' || (v_target ->> 'email') || ')',
                v_target ->> 'email',
                new.user_id::text
            ),
            300
        ),
        jsonb_build_object(
            'summary', case
                when new.action = 'suspended'
                    then 'Suspended this account'
                else 'Reactivated this account'
            end,
            'reason', new.reason,
            'accountAction', new.action
        )
    );

    return new;
end;
$$;

revoke all on function public.audit_mavly_account_status_change()
    from public, anon, authenticated;

drop trigger if exists trg_audit_mavly_account_status
    on public.mavly_account_audit;
create trigger trg_audit_mavly_account_status
    after insert on public.mavly_account_audit
    for each row
    execute function public.audit_mavly_account_status_change();

/* -------------------------------------------------------------------------- */
/* Payment + refund triggers                                                  */
/* -------------------------------------------------------------------------- */

create or replace function public.audit_mavly_payment_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor jsonb := public.admin_activity_actor(auth.uid());
    v_label text;
    v_details jsonb;
    v_amount text := to_char(new.amount_minor / 100.0, 'FM999999990.00');
begin
    if tg_op = 'INSERT' then
        v_label := 'Payment Recorded';
        v_details := jsonb_build_object(
            'summary', format(
                'Recorded a %s %s payment via %s',
                new.currency, v_amount, new.provider
            ),
            'provider', new.provider,
            'providerPaymentId', new.provider_payment_id,
            'amountMinor', new.amount_minor,
            'currency', new.currency,
            'status', new.status,
            'plan', new.plan
        );
    elsif new.status is distinct from old.status then
        v_label := 'Payment Status Updated';
        v_details := jsonb_build_object(
            'summary', format('Payment status changed from %s to %s', old.status, new.status),
            'previousStatus', old.status,
            'newStatus', new.status,
            'provider', new.provider,
            'currency', new.currency,
            'amountMinor', new.amount_minor
        );
    elsif new.refund_amount_minor is distinct from old.refund_amount_minor
       or new.refund_status is distinct from old.refund_status then
        v_label := 'Refund Processed';
        v_details := jsonb_build_object(
            'summary', format(
                'Refund recorded: %s %s',
                new.currency,
                to_char(new.refund_amount_minor / 100.0, 'FM999999990.00')
            ),
            'refundAmountMinor', new.refund_amount_minor,
            'refundStatus', new.refund_status,
            'currency', new.currency
        );
    else
        return new;
    end if;

    perform public.insert_admin_activity_log(
        (v_actor ->> 'id')::uuid,
        v_actor ->> 'email',
        coalesce(v_actor ->> 'name', 'Mavly System'),
        'payments',
        v_label,
        'payment',
        new.id::text,
        left(coalesce(new.provider_payment_id, new.id::text), 300),
        v_details
    );

    return new;
end;
$$;

revoke all on function public.audit_mavly_payment_change()
    from public, anon, authenticated;

drop trigger if exists trg_audit_mavly_payments
    on public.mavly_payments;
create trigger trg_audit_mavly_payments
    after insert or update on public.mavly_payments
    for each row
    execute function public.audit_mavly_payment_change();

create or replace function public.audit_mavly_payment_refund_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor jsonb := public.admin_activity_actor(auth.uid());
    v_label text;
    v_details jsonb;
    v_amount text := to_char(new.amount_minor / 100.0, 'FM999999990.00');
begin
    if tg_op = 'INSERT' then
        if new.status in ('processed', 'succeeded') then
            v_label := 'Refund Processed';
        else
            v_label := 'Refund Requested';
        end if;
        v_details := jsonb_build_object(
            'summary', format('Recorded a %s %s refund', new.currency, v_amount),
            'provider', new.provider,
            'providerRefundId', new.provider_refund_id,
            'amountMinor', new.amount_minor,
            'currency', new.currency,
            'status', new.status,
            'reason', new.reason
        );
    elsif new.status is distinct from old.status then
        if new.status in ('processed', 'succeeded') then
            v_label := 'Refund Processed';
        else
            v_label := 'Refund Status Updated';
        end if;
        v_details := jsonb_build_object(
            'summary', format('Refund status changed from %s to %s', old.status, new.status),
            'previousStatus', old.status,
            'newStatus', new.status,
            'currency', new.currency,
            'amountMinor', new.amount_minor
        );
    else
        return new;
    end if;

    perform public.insert_admin_activity_log(
        (v_actor ->> 'id')::uuid,
        v_actor ->> 'email',
        coalesce(v_actor ->> 'name', 'Mavly System'),
        'payments',
        v_label,
        'refund',
        new.id::text,
        left(new.provider_refund_id, 300),
        v_details
    );

    return new;
end;
$$;

revoke all on function public.audit_mavly_payment_refund_change()
    from public, anon, authenticated;

drop trigger if exists trg_audit_mavly_payment_refunds
    on public.mavly_payment_refunds;
create trigger trg_audit_mavly_payment_refunds
    after insert or update on public.mavly_payment_refunds
    for each row
    execute function public.audit_mavly_payment_refund_change();

commit;
