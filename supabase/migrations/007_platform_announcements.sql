-- Mavly: global platform announcements (Admin Platform Controls).
--
-- Apply 003_admin_allowlist.sql first. This migration is idempotent and safe
-- to re-run.
--
-- Scope:
--   * public.platform_announcements is the single source of truth for notice
--     banners shown on the Homepage, Dashboard and Workspace.
--   * A banner type of Maintenance is only a notification category. Nothing in
--     this migration disables services, blocks sign-in or stops generation.
--   * Ordinary users (and anonymous visitors) may only read published
--     announcements; eligibility (active state, schedule window, placement and
--     per-user dismissal) is decided by active_platform_announcements(). Every
--     write goes through a SECURITY DEFINER admin function that re-checks
--     public.is_mavly_admin(); clients have no INSERT/UPDATE/DELETE privilege.
--   * public.platform_announcement_dismissals stores one row per user and
--     announcement so closing a banner never changes global state.
--   * All timestamps are stored in UTC (timestamptz). The admin API and UI
--     convert them for display.

begin;

do $$
begin
    if to_regprocedure('public.is_mavly_admin()') is null then
        raise exception
            'public.is_mavly_admin() is missing. Apply 003_admin_allowlist.sql first.';
    end if;
    if to_regprocedure('public.set_mavly_billing_updated_at()') is null then
        raise exception
            'public.set_mavly_billing_updated_at() is missing. Apply 004_mavly_billing.sql before 007_platform_announcements.sql.';
    end if;
end $$;

/* -------------------------------------------------------------------------- */
/* Announcements                                                              */
/* -------------------------------------------------------------------------- */

create table if not exists public.platform_announcements (
    id uuid primary key default gen_random_uuid(),
    heading text not null,
    message text not null,
    banner_type text not null default 'Informational'
        check (banner_type in (
            'Informational', 'Warning', 'Maintenance', 'Critical'
        )),
    display_placement text not null default 'Both'
        check (display_placement in (
            'Both', 'Homepage', 'Dashboard', 'Workspace'
        )),
    starts_at timestamptz,
    ends_at timestamptz,
    is_active boolean not null default false,
    published_at timestamptz,
    revision bigint not null default 1,
    created_by uuid references auth.users (id) on delete set null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    constraint platform_announcements_heading_check
        check (char_length(btrim(heading)) between 1 and 160),
    constraint platform_announcements_message_check
        check (char_length(btrim(message)) between 1 and 2000),
    constraint platform_announcements_schedule_check
        check (
            ends_at is null
            or starts_at is null
            or ends_at > starts_at
        )
);

create index if not exists idx_platform_announcements_updated
    on public.platform_announcements (updated_at desc);
create index if not exists idx_platform_announcements_display
    on public.platform_announcements (
        is_active,
        published_at desc,
        starts_at,
        ends_at,
        display_placement
    );

alter table public.platform_announcements enable row level security;
alter table public.platform_announcements replica identity full;

revoke all on table public.platform_announcements
    from public, anon, authenticated;
grant select on table public.platform_announcements to anon, authenticated;
grant all on table public.platform_announcements to service_role;

-- Public readers may see any *published* announcement, but drafts stay
-- private. Eligibility (active state, schedule window, placement, per-user
-- dismissal) is decided by active_platform_announcements(); the API never
-- returns an ineligible banner. Keeping published-but-deactivated rows readable
-- is what lets Realtime deliver the update that removes a banner immediately.
drop policy if exists "platform_announcements_select_public"
    on public.platform_announcements;
create policy "platform_announcements_select_public"
    on public.platform_announcements
    for select
    to anon, authenticated
    using (published_at is not null);

-- The single administrator may read every record, including drafts.
drop policy if exists "platform_announcements_select_admin"
    on public.platform_announcements;
create policy "platform_announcements_select_admin"
    on public.platform_announcements
    for select
    to authenticated
    using (public.is_mavly_admin());

drop trigger if exists trg_platform_announcements_updated_at
    on public.platform_announcements;
create trigger trg_platform_announcements_updated_at
    before update on public.platform_announcements
    for each row
    execute function public.set_mavly_billing_updated_at();

/* -------------------------------------------------------------------------- */
/* Per-user dismissals                                                        */
/* -------------------------------------------------------------------------- */

create table if not exists public.platform_announcement_dismissals (
    id uuid primary key default gen_random_uuid(),
    announcement_id uuid not null
        references public.platform_announcements (id) on delete cascade,
    user_id uuid not null references auth.users (id) on delete cascade,
    dismissed_at timestamptz not null default now(),
    unique (announcement_id, user_id)
);

create index if not exists idx_platform_announcement_dismissals_user
    on public.platform_announcement_dismissals (user_id, dismissed_at desc);

alter table public.platform_announcement_dismissals enable row level security;

revoke all on table public.platform_announcement_dismissals
    from public, anon, authenticated;
grant select, insert on table public.platform_announcement_dismissals
    to authenticated;
grant all on table public.platform_announcement_dismissals to service_role;

drop policy if exists "platform_announcement_dismissals_select_own"
    on public.platform_announcement_dismissals;
create policy "platform_announcement_dismissals_select_own"
    on public.platform_announcement_dismissals
    for select
    to authenticated
    using (auth.uid() = user_id);

drop policy if exists "platform_announcement_dismissals_insert_own"
    on public.platform_announcement_dismissals;
create policy "platform_announcement_dismissals_insert_own"
    on public.platform_announcement_dismissals
    for insert
    to authenticated
    with check (auth.uid() = user_id);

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
              and tablename = 'platform_announcements'
        ) then
            alter publication supabase_realtime
                add table public.platform_announcements;
        end if;
    end if;
end $$;

/* -------------------------------------------------------------------------- */
/* Status + validation helpers                                                */
/* -------------------------------------------------------------------------- */

-- Single backend definition of the admin status label:
--   Draft     -> never published
--   Expired   -> end time has passed
--   Inactive  -> published but switched off
--   Scheduled -> start time is in the future
--   Active    -> published, enabled and currently inside its window
create or replace function public.platform_announcement_status(
    p_is_active boolean,
    p_published_at timestamptz,
    p_starts_at timestamptz,
    p_ends_at timestamptz
)
returns text
language sql
stable
set search_path = ''
as $$
    select case
        when p_published_at is null then 'Draft'
        when p_ends_at is not null and p_ends_at <= now() then 'Expired'
        when not coalesce(p_is_active, false) then 'Inactive'
        when p_starts_at is not null and p_starts_at > now() then 'Scheduled'
        else 'Active'
    end;
$$;

revoke all on function public.platform_announcement_status(
    boolean, timestamptz, timestamptz, timestamptz
) from public, anon, authenticated;

create or replace function public.platform_announcement_validate(
    p_heading text,
    p_message text,
    p_banner_type text,
    p_display_placement text,
    p_starts_at timestamptz,
    p_ends_at timestamptz
)
returns void
language plpgsql
immutable
set search_path = ''
as $$
declare
    v_heading text := btrim(coalesce(p_heading, ''));
    v_message text := btrim(coalesce(p_message, ''));
begin
    if char_length(v_heading) < 1 or char_length(v_heading) > 160 then
        raise exception 'heading must be between 1 and 160 characters'
            using errcode = '22023';
    end if;

    if char_length(v_message) < 1 or char_length(v_message) > 2000 then
        raise exception 'message must be between 1 and 2000 characters'
            using errcode = '22023';
    end if;

    if p_banner_type not in (
        'Informational', 'Warning', 'Maintenance', 'Critical'
    ) then
        raise exception 'invalid banner type' using errcode = '22023';
    end if;

    if p_display_placement not in (
        'Both', 'Homepage', 'Dashboard', 'Workspace'
    ) then
        raise exception 'invalid display placement' using errcode = '22023';
    end if;

    if p_starts_at is not null
       and p_ends_at is not null
       and p_ends_at <= p_starts_at
    then
        raise exception 'end date must be after the start date'
            using errcode = '22023';
    end if;
end;
$$;

revoke all on function public.platform_announcement_validate(
    text, text, text, text, timestamptz, timestamptz
) from public, anon, authenticated;

create or replace function public.platform_announcement_admin_record(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
    select jsonb_build_object(
        'id', a.id,
        'heading', a.heading,
        'message', a.message,
        'bannerType', a.banner_type,
        'placement', a.display_placement,
        'startsAt', a.starts_at,
        'endsAt', a.ends_at,
        'isActive', a.is_active,
        'publishedAt', a.published_at,
        'status', public.platform_announcement_status(
            a.is_active,
            a.published_at,
            a.starts_at,
            a.ends_at
        ),
        'revision', a.revision,
        'createdBy', a.created_by,
        'createdAt', a.created_at,
        'updatedAt', a.updated_at
    )
    from public.platform_announcements a
    where a.id = p_id;
$$;

revoke all on function public.platform_announcement_admin_record(uuid)
    from public, anon, authenticated;

/* -------------------------------------------------------------------------- */
/* Public eligible read                                                       */
/* -------------------------------------------------------------------------- */

-- Returns at most one announcement: the newest live banner that matches the
-- requested surface and has not been dismissed by the calling user. Placement
-- and schedule are decided here, so no browser timer can publish early or keep
-- an expired banner alive.
create or replace function public.active_platform_announcements(
    p_placement text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_placement text := lower(btrim(coalesce(p_placement, '')));
    v_result jsonb;
begin
    if v_placement not in ('homepage', 'dashboard', 'workspace') then
        raise exception 'invalid placement' using errcode = '22023';
    end if;

    select jsonb_agg(payload)
    into v_result
    from (
        select jsonb_build_object(
            'id', a.id,
            'heading', a.heading,
            'message', a.message,
            'bannerType', a.banner_type,
            'placement', a.display_placement,
            'startsAt', a.starts_at,
            'endsAt', a.ends_at,
            'publishedAt', a.published_at
        ) as payload
        from public.platform_announcements a
        where a.published_at is not null
          and a.is_active
          and (a.starts_at is null or a.starts_at <= now())
          and (a.ends_at is null or a.ends_at > now())
          and (
                lower(a.display_placement) = 'both'
                or lower(a.display_placement) = v_placement
              )
          and not exists (
                select 1
                from public.platform_announcement_dismissals d
                where d.announcement_id = a.id
                  and d.user_id = auth.uid()
              )
        order by a.published_at desc, a.updated_at desc
        limit 1
    ) eligible;

    return coalesce(v_result, '[]'::jsonb);
end;
$$;

revoke all on function public.active_platform_announcements(text) from public;
grant execute on function public.active_platform_announcements(text)
    to anon, authenticated;

create or replace function public.dismiss_platform_announcement(
    p_announcement_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user_id uuid := auth.uid();
begin
    if v_user_id is null then
        raise exception 'authentication required' using errcode = '42501';
    end if;

    if p_announcement_id is null then
        raise exception 'invalid announcement id' using errcode = '22023';
    end if;

    if not exists (
        select 1
        from public.platform_announcements a
        where a.id = p_announcement_id
          and a.published_at is not null
    ) then
        raise exception 'announcement not found' using errcode = 'P0002';
    end if;

    -- Idempotent: dismissing twice keeps a single row and never changes the
    -- global announcement.
    insert into public.platform_announcement_dismissals (
        announcement_id,
        user_id
    )
    values (p_announcement_id, v_user_id)
    on conflict (announcement_id, user_id) do nothing;

    return true;
end;
$$;

revoke all on function public.dismiss_platform_announcement(uuid) from public;
grant execute on function public.dismiss_platform_announcement(uuid)
    to authenticated;

/* -------------------------------------------------------------------------- */
/* Admin mutations                                                            */
/* -------------------------------------------------------------------------- */

create or replace function public.admin_list_platform_announcements()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_result jsonb;
begin
    if not public.is_mavly_admin() then
        raise exception 'not authorized' using errcode = '42501';
    end if;

    select coalesce(
        jsonb_agg(
            public.platform_announcement_admin_record(a.id)
            order by a.updated_at desc, a.id
        ),
        '[]'::jsonb
    )
    into v_result
    from public.platform_announcements a;

    return v_result;
end;
$$;

revoke all on function public.admin_list_platform_announcements() from public;
grant execute on function public.admin_list_platform_announcements()
    to authenticated;

create or replace function public.admin_get_platform_announcement(
    p_id uuid
)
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

    if p_id is null then
        raise exception 'invalid announcement id' using errcode = '22023';
    end if;

    return public.platform_announcement_admin_record(p_id);
end;
$$;

revoke all on function public.admin_get_platform_announcement(uuid) from public;
grant execute on function public.admin_get_platform_announcement(uuid)
    to authenticated;

create or replace function public.admin_create_platform_announcement(
    p_heading text,
    p_message text,
    p_banner_type text,
    p_display_placement text,
    p_starts_at timestamptz,
    p_ends_at timestamptz,
    p_is_active boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_id uuid;
begin
    if not public.is_mavly_admin() then
        raise exception 'not authorized' using errcode = '42501';
    end if;

    perform public.platform_announcement_validate(
        p_heading,
        p_message,
        p_banner_type,
        p_display_placement,
        p_starts_at,
        p_ends_at
    );

    insert into public.platform_announcements (
        heading,
        message,
        banner_type,
        display_placement,
        starts_at,
        ends_at,
        is_active,
        created_by
    )
    values (
        btrim(p_heading),
        btrim(p_message),
        p_banner_type,
        p_display_placement,
        p_starts_at,
        p_ends_at,
        coalesce(p_is_active, false),
        auth.uid()
    )
    returning id into v_id;

    return public.platform_announcement_admin_record(v_id);
end;
$$;

revoke all on function public.admin_create_platform_announcement(
    text, text, text, text, timestamptz, timestamptz, boolean
) from public;
grant execute on function public.admin_create_platform_announcement(
    text, text, text, text, timestamptz, timestamptz, boolean
) to authenticated;

create or replace function public.admin_update_platform_announcement(
    p_id uuid,
    p_heading text,
    p_message text,
    p_banner_type text,
    p_display_placement text,
    p_starts_at timestamptz,
    p_ends_at timestamptz,
    p_is_active boolean,
    p_expected_revision bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_revision bigint;
begin
    if not public.is_mavly_admin() then
        raise exception 'not authorized' using errcode = '42501';
    end if;

    if p_id is null then
        raise exception 'invalid announcement id' using errcode = '22023';
    end if;

    perform public.platform_announcement_validate(
        p_heading,
        p_message,
        p_banner_type,
        p_display_placement,
        p_starts_at,
        p_ends_at
    );

    select a.revision
    into v_revision
    from public.platform_announcements a
    where a.id = p_id
    for update;

    if v_revision is null then
        raise exception 'announcement not found' using errcode = 'P0002';
    end if;

    -- Optimistic concurrency: a second administrator editing a stale copy is
    -- rejected instead of silently overwriting the newer draft.
    if p_expected_revision is not null and p_expected_revision <> v_revision then
        raise exception 'announcement was changed by another session'
            using errcode = '40001';
    end if;

    update public.platform_announcements a
    set heading = btrim(p_heading),
        message = btrim(p_message),
        banner_type = p_banner_type,
        display_placement = p_display_placement,
        starts_at = p_starts_at,
        ends_at = p_ends_at,
        is_active = coalesce(p_is_active, false),
        revision = a.revision + 1
    where a.id = p_id;

    return public.platform_announcement_admin_record(p_id);
end;
$$;

revoke all on function public.admin_update_platform_announcement(
    uuid, text, text, text, text, timestamptz, timestamptz, boolean, bigint
) from public;
grant execute on function public.admin_update_platform_announcement(
    uuid, text, text, text, text, timestamptz, timestamptz, boolean, bigint
) to authenticated;

create or replace function public.admin_publish_platform_announcement(
    p_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
    if not public.is_mavly_admin() then
        raise exception 'not authorized' using errcode = '42501';
    end if;

    if p_id is null then
        raise exception 'invalid announcement id' using errcode = '22023';
    end if;

    -- Idempotent: publishing twice keeps the original published_at instead of
    -- resetting the schedule window.
    update public.platform_announcements a
    set published_at = coalesce(a.published_at, now()),
        is_active = true,
        revision = a.revision + 1
    where a.id = p_id;

    if not found then
        raise exception 'announcement not found' using errcode = 'P0002';
    end if;

    return public.platform_announcement_admin_record(p_id);
end;
$$;

revoke all on function public.admin_publish_platform_announcement(uuid)
    from public;
grant execute on function public.admin_publish_platform_announcement(uuid)
    to authenticated;

create or replace function public.admin_deactivate_platform_announcement(
    p_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
    if not public.is_mavly_admin() then
        raise exception 'not authorized' using errcode = '42501';
    end if;

    if p_id is null then
        raise exception 'invalid announcement id' using errcode = '22023';
    end if;

    update public.platform_announcements a
    set is_active = false,
        revision = a.revision + 1
    where a.id = p_id;

    if not found then
        raise exception 'announcement not found' using errcode = 'P0002';
    end if;

    return public.platform_announcement_admin_record(p_id);
end;
$$;

revoke all on function public.admin_deactivate_platform_announcement(uuid)
    from public;
grant execute on function public.admin_deactivate_platform_announcement(uuid)
    to authenticated;

create or replace function public.admin_delete_platform_announcement(
    p_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_deleted integer;
begin
    if not public.is_mavly_admin() then
        raise exception 'not authorized' using errcode = '42501';
    end if;

    if p_id is null then
        raise exception 'invalid announcement id' using errcode = '22023';
    end if;

    delete from public.platform_announcements a
    where a.id = p_id;

    get diagnostics v_deleted = row_count;

    if v_deleted = 0 then
        raise exception 'announcement not found' using errcode = 'P0002';
    end if;

    -- Dismissal rows are removed by the ON DELETE CASCADE constraint, so the
    -- banner disappears from every surface immediately after the Realtime
    -- delete event.
    return jsonb_build_object('deleted', true, 'id', p_id);
end;
$$;

revoke all on function public.admin_delete_platform_announcement(uuid)
    from public;
grant execute on function public.admin_delete_platform_announcement(uuid)
    to authenticated;

commit;
