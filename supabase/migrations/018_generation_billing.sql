-- Mavly: persistent generation billing operations and Totalum upstream budget.
--
-- This migration completes the generation billing lifecycle without creating a
-- second credit ledger. Mavly credits remain in `user_credit_accounts` and
-- `credit_transactions`; this migration only adds:
--
--   1. `generation_operations` — one persistent row per client operation id,
--      carrying the state machine, Totalum project/run identity, reservation,
--      conversion snapshot and settlement result.
--   2. `totalum_upstream_state` — the latest observed shared Totalum account
--      balance (monitoring / preflight only, never a customer charge source).
--   3. `totalum_upstream_reservations` — Mavly's protective budget held while
--      a run is in flight. This is NOT a reservation inside Totalum.
--
-- Design rules:
--   * A client operation id can create at most one generation operation and
--     therefore at most one Totalum run.
--   * Settlement and operation completion happen in one transaction.
--   * A missing `creditsSpent` is never treated as zero: it records
--     `usage_pending` and keeps the reservation.
--   * Upstream budget acquisition is serialized with a PostgreSQL advisory
--     lock, so it is safe across processes and instances.
--
-- Apply after 017_admin_plan_assignments.sql. Idempotent and safe to re-run.

begin;

do $$
begin
    if to_regclass('public.credit_transactions') is null then
        raise exception 'public.credit_transactions is missing. Apply 013_credit_engine.sql first.';
    end if;
    if to_regclass('public.user_credit_accounts') is null then
        raise exception 'public.user_credit_accounts is missing. Apply 013_credit_engine.sql first.';
    end if;
    if to_regprocedure('public.credit_engine_settle(uuid, text, text, text, text, text, numeric, numeric, numeric, text, text, text, text, text, text, jsonb)') is null then
        raise exception 'public.credit_engine_settle(...) is missing. Apply 017_admin_plan_assignments.sql first.';
    end if;
    if to_regprocedure('public.credit_engine_release(uuid, text, text)') is null then
        raise exception 'public.credit_engine_release(uuid, text, text) is missing. Apply 013_credit_engine.sql first.';
    end if;
end $$;

-- ---------------------------------------------------------------------------
-- Persistent generation operations
-- ---------------------------------------------------------------------------

create table if not exists public.generation_operations (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade,
    project_id text not null,
    totalum_project_id text not null,
    client_operation_id text not null,
    state text not null default 'created'
        check (state in (
            'created',
            'preflight_passed',
            'reserved',
            'submitting',
            'submission_unknown',
            'submitted',
            'running',
            'completed',
            'failed',
            'usage_pending',
            'settled',
            'released',
            'reconciliation_required'
        )),
    reservation_key text,
    reserved_credits numeric(24, 8) not null default 0
        check (reserved_credits >= 0),
    conversion_rate numeric(24, 8),
    totalum_run_id text,
    actual_totalum_credits numeric(24, 8),
    mavly_credits numeric(24, 8),
    -- Optional hard ceiling applied to this operation at settlement time.
    authorized_credits numeric(24, 8),
    unbilled_credits numeric(24, 8) not null default 0,
    -- An unbilled overrun blocks further generation until an admin reviews it.
    overrun_resolved_at timestamptz,
    overrun_resolved_by uuid,
    overrun_note text,
    submission_attempts integer not null default 0
        check (submission_attempts >= 0),
    submitted_at timestamptz,
    last_observed_at timestamptz,
    settled_at timestamptz,
    failure_code text,
    failure_message text,
    metadata jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (user_id, client_operation_id)
);

-- Safe re-run: an earlier 018 draft may not have these columns.
alter table public.generation_operations
    add column if not exists authorized_credits numeric(24, 8);
alter table public.generation_operations
    add column if not exists overrun_resolved_at timestamptz;
alter table public.generation_operations
    add column if not exists overrun_resolved_by uuid;
alter table public.generation_operations
    add column if not exists overrun_note text;

create index if not exists idx_generation_operations_state
    on public.generation_operations (state, updated_at desc);
create index if not exists idx_generation_operations_user
    on public.generation_operations (user_id, created_at desc);
create index if not exists idx_generation_operations_project
    on public.generation_operations (totalum_project_id, created_at desc);

-- One Totalum run can belong to only one Mavly operation.
create unique index if not exists uidx_generation_operations_run
    on public.generation_operations (totalum_project_id, totalum_run_id)
    where totalum_run_id is not null;

create or replace function public.generation_operations_touch()
returns trigger
language plpgsql
as $$
begin
    new.updated_at := now();
    return new;
end;
$$;

drop trigger if exists trg_generation_operations_touch
    on public.generation_operations;
create trigger trg_generation_operations_touch
    before update on public.generation_operations
    for each row
    execute function public.generation_operations_touch();

alter table public.generation_operations enable row level security;
revoke all on table public.generation_operations from public, anon, authenticated;
grant select on table public.generation_operations to authenticated;
grant all on table public.generation_operations to service_role;

drop policy if exists "generation_operations_select_own"
    on public.generation_operations;
create policy "generation_operations_select_own"
    on public.generation_operations
    for select
    to authenticated
    using (auth.uid() = user_id);

drop policy if exists "generation_operations_select_admin"
    on public.generation_operations;
create policy "generation_operations_select_admin"
    on public.generation_operations
    for select
    to authenticated
    using (public.is_mavly_admin());

-- ---------------------------------------------------------------------------
-- Shared Totalum upstream balance and budget
-- ---------------------------------------------------------------------------

create table if not exists public.totalum_upstream_state (
    provider text primary key default 'totalum'
        check (provider = 'totalum'),
    available_credits numeric(24, 8),
    recurrent_credits numeric(24, 8),
    one_time_credits numeric(24, 8),
    safety_buffer numeric(24, 8),
    observed_at timestamptz,
    last_error text,
    updated_at timestamptz not null default now()
);

alter table public.totalum_upstream_state enable row level security;
revoke all on table public.totalum_upstream_state from public, anon, authenticated;
grant select on table public.totalum_upstream_state to authenticated;
grant all on table public.totalum_upstream_state to service_role;

drop policy if exists "totalum_upstream_state_select_admin"
    on public.totalum_upstream_state;
create policy "totalum_upstream_state_select_admin"
    on public.totalum_upstream_state
    for select
    to authenticated
    using (public.is_mavly_admin());

create table if not exists public.totalum_upstream_reservations (
    id uuid primary key default gen_random_uuid(),
    operation_id uuid not null unique
        references public.generation_operations (id) on delete cascade,
    user_id uuid not null references auth.users (id) on delete cascade,
    reserved_credits numeric(24, 8) not null
        check (reserved_credits >= 0),
    status text not null default 'held'
        check (status in ('held', 'consumed', 'released', 'expired')),
    totalum_run_id text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists idx_totalum_upstream_reservations_status
    on public.totalum_upstream_reservations (status, created_at);
create index if not exists idx_totalum_upstream_reservations_user
    on public.totalum_upstream_reservations (user_id, created_at desc);

alter table public.totalum_upstream_reservations enable row level security;
revoke all on table public.totalum_upstream_reservations
    from public, anon, authenticated;
grant select on table public.totalum_upstream_reservations to authenticated;
grant all on table public.totalum_upstream_reservations to service_role;

drop policy if exists "totalum_upstream_reservations_select_admin"
    on public.totalum_upstream_reservations;
create policy "totalum_upstream_reservations_select_admin"
    on public.totalum_upstream_reservations
    for select
    to authenticated
    using (public.is_mavly_admin());

-- Records the latest authoritative GET /account observation. Passing NULL for
-- `p_available` clears usability (fail closed) while preserving the error.
create or replace function public.totalum_upstream_record(
    p_available numeric,
    p_recurrent numeric,
    p_one_time numeric,
    p_safety_buffer numeric,
    p_error text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
    insert into public.totalum_upstream_state (
        provider, available_credits, recurrent_credits, one_time_credits,
        safety_buffer, observed_at, last_error, updated_at
    ) values (
        'totalum', p_available, p_recurrent, p_one_time,
        greatest(coalesce(p_safety_buffer, 0), 0),
        case when p_available is null and p_error is not null then null else now() end,
        p_error, now()
    )
    on conflict (provider) do update
        set available_credits = excluded.available_credits,
            recurrent_credits = excluded.recurrent_credits,
            one_time_credits = excluded.one_time_credits,
            safety_buffer = excluded.safety_buffer,
            observed_at = excluded.observed_at,
            last_error = excluded.last_error,
            updated_at = now();

    return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.totalum_upstream_record(numeric, numeric, numeric, numeric, text)
    from public, anon, authenticated;
grant execute on function public.totalum_upstream_record(numeric, numeric, numeric, numeric, text)
    to service_role;

-- ---------------------------------------------------------------------------
-- Start an operation (idempotent by client operation id)
-- ---------------------------------------------------------------------------

drop function if exists public.generation_operation_begin(uuid, text, text, text, numeric, numeric);

create or replace function public.generation_operation_begin(
    p_user_id uuid,
    p_project_id text,
    p_totalum_project_id text,
    p_client_operation_id text,
    p_reserved_credits numeric,
    p_conversion_rate numeric default null,
    p_authorized_credits numeric default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_inserted boolean := false;
    v_row public.generation_operations;
begin
    if p_user_id is null then
        raise exception 'a Mavly user id is required' using errcode = '22004';
    end if;
    if p_client_operation_id is null or length(trim(p_client_operation_id)) = 0 then
        raise exception 'a client operation id is required' using errcode = '22023';
    end if;
    if p_reserved_credits is null or p_reserved_credits < 0 then
        raise exception 'reserved credits must not be negative' using errcode = '22023';
    end if;
    if p_authorized_credits is not null and p_authorized_credits <= 0 then
        raise exception 'authorized credits must be positive when set' using errcode = '22023';
    end if;

    insert into public.generation_operations (
        user_id, project_id, totalum_project_id, client_operation_id,
        state, reserved_credits, conversion_rate, authorized_credits
    ) values (
        p_user_id, p_project_id, p_totalum_project_id, trim(p_client_operation_id),
        'created', p_reserved_credits, p_conversion_rate, p_authorized_credits
    )
    on conflict (user_id, client_operation_id) do nothing;

    get diagnostics v_inserted = row_count;

    select * into v_row
      from public.generation_operations
     where user_id = p_user_id
       and client_operation_id = trim(p_client_operation_id)
       for update;

    return jsonb_build_object(
        'ok', true,
        'duplicate', not v_inserted,
        'operation', to_jsonb(v_row)
    );
end;
$$;

revoke all on function public.generation_operation_begin(uuid, text, text, text, numeric, numeric, numeric)
    from public, anon, authenticated;
grant execute on function public.generation_operation_begin(uuid, text, text, text, numeric, numeric, numeric)
    to service_role;

-- ---------------------------------------------------------------------------
-- Upstream budget acquisition (serialized, cross-instance)
-- ---------------------------------------------------------------------------

create or replace function public.generation_upstream_reserve(
    p_operation_id uuid,
    p_reservation_credits numeric,
    p_min_available numeric
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_op public.generation_operations;
    v_state public.totalum_upstream_state;
    v_held numeric(24, 8) := 0;
    v_usable numeric(24, 8);
    v_existing public.totalum_upstream_reservations;
begin
    if p_reservation_credits is null or p_reservation_credits < 0 then
        raise exception 'upstream reservation must not be negative' using errcode = '22023';
    end if;

    -- One global lock per Totalum shared account. Database-level, so it holds
    -- across every server instance and serverless worker.
    perform pg_advisory_xact_lock(hashtext('mavly:totalum:upstream:budget'));

    select * into v_op
      from public.generation_operations
     where id = p_operation_id
       for update;
    if v_op.id is null then
        return jsonb_build_object('ok', false, 'error', 'OPERATION_NOT_FOUND');
    end if;

    select * into v_existing
      from public.totalum_upstream_reservations
     where operation_id = p_operation_id;
    if v_existing.id is not null
       and v_existing.status in ('held', 'consumed') then
        return jsonb_build_object(
            'ok', true, 'duplicate', true,
            'reserved', v_existing.reserved_credits
        );
    end if;

    select * into v_state
      from public.totalum_upstream_state
     where provider = 'totalum'
       for update;

    if v_state.provider is null
       or v_state.available_credits is null
       or v_state.observed_at is null then
        return jsonb_build_object(
            'ok', false, 'error', 'UPSTREAM_STATE_UNKNOWN',
            'lastError', v_state.last_error
        );
    end if;

    select coalesce(sum(r.reserved_credits), 0)
      into v_held
      from public.totalum_upstream_reservations r
     where r.status = 'held'
       and r.operation_id <> p_operation_id;

    v_usable := v_state.available_credits
        - v_held
        - greatest(coalesce(v_state.safety_buffer, 0), 0);

    if v_usable < p_reservation_credits then
        return jsonb_build_object(
            'ok', false, 'error', 'UPSTREAM_INSUFFICIENT',
            'available', v_state.available_credits,
            'held', v_held,
            'usable', v_usable,
            'required', p_reservation_credits
        );
    end if;

    if (v_usable - p_reservation_credits) < greatest(coalesce(p_min_available, 0), 0) then
        return jsonb_build_object(
            'ok', false, 'error', 'UPSTREAM_BELOW_FLOOR',
            'available', v_state.available_credits,
            'held', v_held,
            'usable', v_usable,
            'floor', greatest(coalesce(p_min_available, 0), 0),
            'required', p_reservation_credits
        );
    end if;

    insert into public.totalum_upstream_reservations (
        operation_id, user_id, reserved_credits, status
    ) values (
        p_operation_id, v_op.user_id, p_reservation_credits, 'held'
    )
    on conflict (operation_id) do update
        set reserved_credits = excluded.reserved_credits,
            status = 'held',
            updated_at = now();

    update public.generation_operations
       set state = case
               when state in ('created', 'preflight_passed') then 'reserved'
               else state
           end,
           updated_at = now()
     where id = p_operation_id;

    return jsonb_build_object(
        'ok', true, 'duplicate', false,
        'reserved', p_reservation_credits,
        'available', v_state.available_credits,
        'held', v_held + p_reservation_credits,
        'usable', v_usable - p_reservation_credits
    );
end;
$$;

revoke all on function public.generation_upstream_reserve(uuid, numeric, numeric)
    from public, anon, authenticated;
grant execute on function public.generation_upstream_reserve(uuid, numeric, numeric)
    to service_role;

create or replace function public.generation_upstream_set_status(
    p_operation_id uuid,
    p_status text,
    p_totalum_run_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
    if p_status not in ('held', 'consumed', 'released', 'expired') then
        raise exception 'invalid upstream reservation status' using errcode = '22023';
    end if;
    update public.totalum_upstream_reservations
       set status = p_status,
           totalum_run_id = coalesce(p_totalum_run_id, totalum_run_id),
           updated_at = now()
     where operation_id = p_operation_id;
    return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.generation_upstream_set_status(uuid, text, text)
    from public, anon, authenticated;
grant execute on function public.generation_upstream_set_status(uuid, text, text)
    to service_role;

-- ---------------------------------------------------------------------------
-- Submission claim / state transitions
-- ---------------------------------------------------------------------------

-- Exactly one concurrent request may move an operation from reserved to
-- submitting. A second request sees claimed=false and must not call Totalum.
create or replace function public.generation_claim_submission(
    p_operation_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.generation_operations;
begin
    update public.generation_operations
       set state = 'submitting',
           submission_attempts = submission_attempts + 1,
           submitted_at = coalesce(submitted_at, now()),
           updated_at = now()
     where id = p_operation_id
       and state in ('created', 'reserved')
     returning * into v_row;

    if v_row.id is not null then
        return jsonb_build_object(
            'ok', true, 'claimed', true, 'operation', to_jsonb(v_row)
        );
    end if;

    select * into v_row
      from public.generation_operations
     where id = p_operation_id;
    if v_row.id is null then
        return jsonb_build_object('ok', false, 'error', 'OPERATION_NOT_FOUND');
    end if;

    return jsonb_build_object(
        'ok', true, 'claimed', false, 'operation', to_jsonb(v_row)
    );
end;
$$;

revoke all on function public.generation_claim_submission(uuid)
    from public, anon, authenticated;
grant execute on function public.generation_claim_submission(uuid)
    to service_role;

create or replace function public.generation_mark_submitted(
    p_operation_id uuid,
    p_totalum_run_id text,
    p_state text default 'submitted'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.generation_operations;
begin
    if p_state not in ('submitted', 'running') then
        raise exception 'invalid submitted state' using errcode = '22023';
    end if;

    update public.generation_operations
       set state = p_state,
           totalum_run_id = coalesce(nullif(trim(p_totalum_run_id), ''), totalum_run_id),
           submitted_at = coalesce(submitted_at, now()),
           last_observed_at = now(),
           failure_code = null,
           failure_message = null,
           updated_at = now()
     where id = p_operation_id
       and state not in ('settled', 'released', 'reconciliation_required')
     returning * into v_row;

    if v_row.id is null then
        select * into v_row from public.generation_operations where id = p_operation_id;
    end if;
    return jsonb_build_object('ok', v_row.id is not null, 'operation', to_jsonb(v_row));
end;
$$;

revoke all on function public.generation_mark_submitted(uuid, text, text)
    from public, anon, authenticated;
grant execute on function public.generation_mark_submitted(uuid, text, text)
    to service_role;

create or replace function public.generation_mark_submission_unknown(
    p_operation_id uuid,
    p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.generation_operations;
begin
    update public.generation_operations
       set state = 'submission_unknown',
           failure_code = 'SUBMISSION_UNKNOWN',
           failure_message = p_reason,
           last_observed_at = now(),
           updated_at = now()
     where id = p_operation_id
       and state in ('created', 'reserved', 'submitting')
     returning * into v_row;

    if v_row.id is null then
        select * into v_row from public.generation_operations where id = p_operation_id;
    end if;
    return jsonb_build_object('ok', v_row.id is not null, 'operation', to_jsonb(v_row));
end;
$$;

revoke all on function public.generation_mark_submission_unknown(uuid, text)
    from public, anon, authenticated;
grant execute on function public.generation_mark_submission_unknown(uuid, text)
    to service_role;

create or replace function public.generation_mark_usage_pending(
    p_operation_id uuid,
    p_totalum_run_id text,
    p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.generation_operations;
begin
    update public.generation_operations
       set state = case
               when state in ('settled', 'released', 'reconciliation_required') then state
               else 'usage_pending'
           end,
           totalum_run_id = coalesce(nullif(trim(p_totalum_run_id), ''), totalum_run_id),
           failure_code = 'USAGE_PENDING',
           failure_message = p_reason,
           last_observed_at = now(),
           updated_at = now()
     where id = p_operation_id
     returning * into v_row;

    return jsonb_build_object('ok', v_row.id is not null, 'operation', to_jsonb(v_row));
end;
$$;

revoke all on function public.generation_mark_usage_pending(uuid, text, text)
    from public, anon, authenticated;
grant execute on function public.generation_mark_usage_pending(uuid, text, text)
    to service_role;

create or replace function public.generation_mark_reconciliation_required(
    p_operation_id uuid,
    p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
    update public.generation_operations
       set state = 'reconciliation_required',
           failure_code = coalesce(failure_code, 'RECONCILIATION_REQUIRED'),
           failure_message = coalesce(p_reason, failure_message),
           updated_at = now()
     where id = p_operation_id
       and state not in ('settled', 'released');
    return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.generation_mark_reconciliation_required(uuid, text)
    from public, anon, authenticated;
grant execute on function public.generation_mark_reconciliation_required(uuid, text)
    to service_role;

-- First time a run id is observed for an operation (for example while
-- recovering an unknown submission), adopt it without resubmitting.
create or replace function public.generation_adopt_run(
    p_operation_id uuid,
    p_totalum_run_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.generation_operations;
begin
    update public.generation_operations
       set totalum_run_id = coalesce(totalum_run_id, nullif(trim(p_totalum_run_id), '')),
           state = case
               when state in ('submitted', 'submitting', 'submission_unknown')
                   then 'running'
               else state
           end,
           failure_code = case
               when failure_code = 'SUBMISSION_UNKNOWN' then null
               else failure_code
           end,
           last_observed_at = now(),
           updated_at = now()
     where id = p_operation_id
     returning * into v_row;
    return jsonb_build_object('ok', v_row.id is not null, 'operation', to_jsonb(v_row));
end;
$$;

revoke all on function public.generation_adopt_run(uuid, text)
    from public, anon, authenticated;
grant execute on function public.generation_adopt_run(uuid, text)
    to service_role;

-- A launch may return an authoritative project id that differs from the id
-- requested (Totalum appends a suffix when the id is taken). Record it.
create or replace function public.generation_operation_set_project(
    p_operation_id uuid,
    p_totalum_project_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.generation_operations;
begin
    update public.generation_operations
       set totalum_project_id = coalesce(nullif(trim(p_totalum_project_id), ''), totalum_project_id),
           updated_at = now()
     where id = p_operation_id
     returning * into v_row;
    return jsonb_build_object('ok', v_row.id is not null, 'operation', to_jsonb(v_row));
end;
$$;

revoke all on function public.generation_operation_set_project(uuid, text)
    from public, anon, authenticated;
grant execute on function public.generation_operation_set_project(uuid, text)
    to service_role;

-- Persists the deterministic credit reservation key created by the engine.
create or replace function public.generation_operation_set_reservation(
    p_operation_id uuid,
    p_reservation_key text,
    p_reserved_credits numeric
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.generation_operations;
begin
    update public.generation_operations
       set reservation_key = coalesce(nullif(trim(p_reservation_key), ''), reservation_key),
           reserved_credits = greatest(coalesce(p_reserved_credits, reserved_credits), 0),
           state = case
               when state = 'created' then 'reserved'
               else state
           end,
           updated_at = now()
     where id = p_operation_id
     returning * into v_row;
    return jsonb_build_object('ok', v_row.id is not null, 'operation', to_jsonb(v_row));
end;
$$;

revoke all on function public.generation_operation_set_reservation(uuid, text, numeric)
    from public, anon, authenticated;
grant execute on function public.generation_operation_set_reservation(uuid, text, numeric)
    to service_role;

-- Records that Totalum is running an operation (observation only).
create or replace function public.generation_mark_running(
    p_operation_id uuid,
    p_totalum_run_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.generation_operations;
begin
    update public.generation_operations
       set state = case
               when state in ('submitted', 'submitting', 'submission_unknown')
                   then 'running'
               else state
           end,
           totalum_run_id = coalesce(totalum_run_id, nullif(trim(p_totalum_run_id), '')),
           last_observed_at = now(),
           updated_at = now()
     where id = p_operation_id
       and state not in ('settled', 'released')
     returning * into v_row;

    if v_row.id is null then
        select * into v_row from public.generation_operations where id = p_operation_id;
    end if;
    return jsonb_build_object('ok', v_row.id is not null, 'operation', to_jsonb(v_row));
end;
$$;

revoke all on function public.generation_mark_running(uuid, text)
    from public, anon, authenticated;
grant execute on function public.generation_mark_running(uuid, text)
    to service_role;

-- True while a customer has an unreviewed unbilled overrun. New generation is
-- blocked for that customer until an admin resolves it.
create or replace function public.generation_overrun_pending(p_user_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_count integer := 0;
    v_credits numeric(24, 8) := 0;
begin
    if p_user_id is null then
        return jsonb_build_object('pending', false, 'count', 0, 'credits', 0);
    end if;

    select count(*), coalesce(sum(unbilled_credits), 0)
      into v_count, v_credits
      from public.generation_operations
     where user_id = p_user_id
       and unbilled_credits > 0
       and overrun_resolved_at is null;

    return jsonb_build_object(
        'pending', v_count > 0,
        'count', v_count,
        'credits', v_credits
    );
end;
$$;

revoke all on function public.generation_overrun_pending(uuid)
    from public, anon, authenticated;
grant execute on function public.generation_overrun_pending(uuid)
    to service_role;

-- Admin review of an unbilled overrun. Does not create a charge; it only
-- clears the operational block and records who reviewed it.
create or replace function public.admin_resolve_generation_overrun(
    p_operation_id uuid,
    p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.generation_operations;
begin
    if not public.is_mavly_admin() then
        raise exception 'not authorized' using errcode = '42501';
    end if;

    update public.generation_operations
       set overrun_resolved_at = now(),
           overrun_resolved_by = auth.uid(),
           overrun_note = nullif(left(coalesce(p_note, ''), 500), ''),
           updated_at = now()
     where id = p_operation_id
       and unbilled_credits > 0
     returning * into v_row;

    if v_row.id is null then
        return jsonb_build_object('ok', false, 'error', 'OVERRUN_NOT_FOUND');
    end if;
    return jsonb_build_object('ok', true, 'operation', to_jsonb(v_row));
end;
$$;

revoke all on function public.admin_resolve_generation_overrun(uuid, text)
    from public, anon;
grant execute on function public.admin_resolve_generation_overrun(uuid, text)
    to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Atomic settlement and release
-- ---------------------------------------------------------------------------

-- Wraps the existing ledger settlement so the operation row, the upstream
-- reservation and the immutable credit ledger commit together. A NULL
-- `p_totalum_credits` means "not available yet" and never settles zero.
-- `p_authorized_credits` is an optional hard ceiling: usage above it is
-- recorded as an unbilled overrun and flagged for admin review.
drop function if exists public.credit_engine_settle_generation(
    uuid, uuid, text, numeric, numeric, numeric, text, jsonb
);

create or replace function public.credit_engine_settle_generation(
    p_operation_id uuid,
    p_user_id uuid,
    p_totalum_run_id text,
    p_totalum_credits numeric,
    p_mavly_credits numeric,
    p_conversion_rate numeric,
    p_description text,
    p_metadata jsonb default '{}'::jsonb,
    p_authorized_credits numeric default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_op public.generation_operations;
    v_run text;
    v_settlement_key text;
    v_event_key text;
    v_settle jsonb;
    v_charged numeric(24, 8) := 0;
    v_unbilled numeric(24, 8) := 0;
    v_authorization_overrun numeric(24, 8) := 0;
    v_authorized numeric(24, 8);
    v_state text;
begin
    if p_operation_id is null or p_user_id is null then
        raise exception 'an operation id and user id are required' using errcode = '22004';
    end if;

    perform pg_advisory_xact_lock(hashtext('mavly:gen:settle:' || p_operation_id::text));

    select * into v_op
      from public.generation_operations
     where id = p_operation_id
       and user_id = p_user_id
       for update;

    if v_op.id is null then
        return jsonb_build_object('ok', false, 'error', 'OPERATION_NOT_FOUND');
    end if;

    if v_op.state in ('settled', 'released') then
        return jsonb_build_object(
            'ok', true, 'duplicate', true, 'pending', false,
            'charged', 0, 'unbilled', 0, 'state', v_op.state
        );
    end if;

    v_run := coalesce(nullif(trim(p_totalum_run_id), ''), v_op.totalum_run_id);
    if v_run is null then
        return jsonb_build_object('ok', false, 'error', 'RUN_ID_REQUIRED');
    end if;

    if v_op.totalum_run_id is not null and v_op.totalum_run_id <> v_run then
        return jsonb_build_object(
            'ok', false, 'error', 'RUN_MISMATCH',
            'expectedRunId', v_op.totalum_run_id,
            'observedRunId', v_run
        );
    end if;

    -- Authoritative usage is not available yet: keep the reservation.
    if p_totalum_credits is null then
        update public.generation_operations
           set state = 'usage_pending',
               totalum_run_id = v_run,
               last_observed_at = now(),
               updated_at = now()
         where id = p_operation_id;
        return jsonb_build_object(
            'ok', true, 'duplicate', false, 'pending', true,
            'charged', 0, 'unbilled', 0, 'state', 'usage_pending'
        );
    end if;

    if p_totalum_credits < 0 then
        raise exception 'Totalum credits must not be negative' using errcode = '22023';
    end if;

    v_settlement_key := 'usage:gen:' || v_op.totalum_project_id || ':' || v_run;
    v_event_key := 'gen:' || v_op.totalum_project_id || ':' || v_run;

    v_authorized := case
        when p_authorized_credits is null then p_mavly_credits
        else least(p_mavly_credits, greatest(p_authorized_credits, 0))
    end;
    v_authorization_overrun := p_mavly_credits - v_authorized;

    v_settle := public.credit_engine_settle(
        p_user_id,
        v_settlement_key,
        v_op.reservation_key,
        'actual_usage',
        'generation',
        v_event_key,
        p_totalum_credits,
        v_authorized,
        p_conversion_rate,
        v_op.project_id,
        v_op.totalum_project_id,
        v_run,
        v_op.client_operation_id,
        '/projects/:projectId/agent/status',
        coalesce(
            p_description,
            'Generation run ' || v_run || ' ('
                || p_totalum_credits::text || ' Totalum credits)'
        ),
        coalesce(p_metadata, '{}'::jsonb)
            || jsonb_build_object(
                'operationId', v_op.client_operation_id,
                'authorizedCredits', v_authorized,
                'authorizationOverrun', v_authorization_overrun
            )
    );

    if coalesce((v_settle->>'ok')::boolean, false) is not true then
        return v_settle;
    end if;

    if coalesce((v_settle->>'duplicate')::boolean, false) then
        select coalesce(-t.mavly_credits, 0),
               coalesce((t.metadata->>'unbilledCredits')::numeric, 0)
          into v_charged, v_unbilled
          from public.credit_transactions t
         where t.idempotency_key = v_settlement_key;
        v_charged := coalesce(v_charged, 0);
        v_unbilled := coalesce(v_unbilled, 0);
    else
        v_charged := coalesce((v_settle->>'charged')::numeric, 0);
        v_unbilled := coalesce((v_settle->>'unbilled')::numeric, 0)
            + v_authorization_overrun;
    end if;

    v_state := case
        when p_totalum_credits = 0 and v_charged = 0 then 'released'
        else 'settled'
    end;

    update public.generation_operations
       set state = v_state,
           totalum_run_id = v_run,
           actual_totalum_credits = p_totalum_credits,
           mavly_credits = v_charged,
           conversion_rate = p_conversion_rate,
           authorized_credits = coalesce(p_authorized_credits, authorized_credits),
           unbilled_credits = v_unbilled,
           settled_at = now(),
           last_observed_at = now(),
           failure_code = case when v_unbilled > 0 then 'UNBILLED_OVERRUN' else null end,
           failure_message = case
               when v_unbilled > 0 then
                   'Authoritative usage exceeded the authorized or available credits; '
                   || v_unbilled::text || ' Mavly credits remain unbilled.'
               else null
           end,
           updated_at = now()
     where id = p_operation_id;

    update public.totalum_upstream_reservations
       set status = 'consumed',
           totalum_run_id = v_run,
           updated_at = now()
     where operation_id = p_operation_id;

    return jsonb_build_object(
        'ok', true,
        'duplicate', coalesce((v_settle->>'duplicate')::boolean, false),
        'pending', false,
        'charged', v_charged,
        'unbilled', v_unbilled,
        'state', v_state,
        'operationId', p_operation_id
    );
end;
$$;

revoke all on function public.credit_engine_settle_generation(
    uuid, uuid, text, numeric, numeric, numeric, text, jsonb, numeric
) from public, anon, authenticated;
grant execute on function public.credit_engine_settle_generation(
    uuid, uuid, text, numeric, numeric, numeric, text, jsonb, numeric
) to service_role;

-- Releases the customer reservation and the upstream budget for an operation
-- that is authoritatively known not to have consumed credits.
create or replace function public.credit_engine_release_generation(
    p_operation_id uuid,
    p_user_id uuid,
    p_reason text,
    p_state text default 'released'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_op public.generation_operations;
    v_release jsonb;
    v_released numeric(24, 8) := 0;
begin
    if p_state not in ('released', 'failed') then
        raise exception 'invalid release state' using errcode = '22023';
    end if;

    perform pg_advisory_xact_lock(hashtext('mavly:gen:settle:' || p_operation_id::text));

    select * into v_op
      from public.generation_operations
     where id = p_operation_id
       and user_id = p_user_id
       for update;
    if v_op.id is null then
        return jsonb_build_object('ok', false, 'error', 'OPERATION_NOT_FOUND');
    end if;

    if v_op.state in ('settled', 'released') then
        return jsonb_build_object(
            'ok', true, 'duplicate', true, 'released', 0, 'state', v_op.state
        );
    end if;

    if v_op.reservation_key is not null then
        v_release := public.credit_engine_release(
            p_user_id, v_op.reservation_key, coalesce(p_reason, 'Generation released')
        );
        v_released := coalesce((v_release->>'released')::numeric, 0);
    end if;

    update public.generation_operations
       set state = p_state,
           settled_at = now(),
           last_observed_at = now(),
           failure_message = coalesce(p_reason, failure_message),
           updated_at = now()
     where id = p_operation_id;

    update public.totalum_upstream_reservations
       set status = 'released',
           updated_at = now()
     where operation_id = p_operation_id;

    return jsonb_build_object(
        'ok', true, 'duplicate', false,
        'released', v_released, 'state', p_state
    );
end;
$$;

revoke all on function public.credit_engine_release_generation(uuid, uuid, text, text)
    from public, anon, authenticated;
grant execute on function public.credit_engine_release_generation(uuid, uuid, text, text)
    to service_role;

-- ---------------------------------------------------------------------------
-- Read helpers
-- ---------------------------------------------------------------------------

create or replace function public.generation_operation_get(
    p_user_id uuid,
    p_client_operation_id text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_row public.generation_operations;
begin
    select * into v_row
      from public.generation_operations
     where user_id = p_user_id
       and client_operation_id = trim(p_client_operation_id);
    return case when v_row.id is null then null else to_jsonb(v_row) end;
end;
$$;

revoke all on function public.generation_operation_get(uuid, text)
    from public, anon, authenticated;
grant execute on function public.generation_operation_get(uuid, text)
    to service_role;

create or replace function public.generation_operation_for_run(
    p_user_id uuid,
    p_totalum_project_id text,
    p_totalum_run_id text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_row public.generation_operations;
begin
    select * into v_row
      from public.generation_operations
     where user_id = p_user_id
       and totalum_project_id = p_totalum_project_id
       and totalum_run_id = p_totalum_run_id;
    return case when v_row.id is null then null else to_jsonb(v_row) end;
end;
$$;

revoke all on function public.generation_operation_for_run(uuid, text, text)
    from public, anon, authenticated;
grant execute on function public.generation_operation_for_run(uuid, text, text)
    to service_role;

-- Pending work for the reconciler and admin queue. Service-role only.
create or replace function public.generation_operations_pending(p_limit integer default 100)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_rows jsonb;
begin
    select coalesce(jsonb_agg(to_jsonb(t) order by t.created_at), '[]'::jsonb)
      into v_rows
      from (
          select *
            from public.generation_operations
           where state in (
               'reserved', 'submitting', 'submission_unknown', 'submitted',
               'running', 'usage_pending', 'reconciliation_required'
           )
           order by created_at
           limit greatest(least(coalesce(p_limit, 100), 500), 1)
      ) t;
    return v_rows;
end;
$$;

revoke all on function public.generation_operations_pending(integer)
    from public, anon, authenticated;
grant execute on function public.generation_operations_pending(integer)
    to service_role;

-- ---------------------------------------------------------------------------
-- Admin monitoring
-- ---------------------------------------------------------------------------

create or replace function public.admin_generation_operations(p_limit integer default 100)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_rows jsonb;
begin
    if not public.is_mavly_admin() then
        raise exception 'not authorized' using errcode = '42501';
    end if;

    select coalesce(jsonb_agg(to_jsonb(t) order by t.created_at desc), '[]'::jsonb)
      into v_rows
      from (
          select *
            from public.generation_operations
           order by created_at desc
           limit greatest(least(coalesce(p_limit, 100), 500), 1)
      ) t;
    return v_rows;
end;
$$;

revoke all on function public.admin_generation_operations(integer)
    from public, anon;
grant execute on function public.admin_generation_operations(integer)
    to authenticated, service_role;

create or replace function public.admin_generation_billing_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_upstream public.totalum_upstream_state;
begin
    if not public.is_mavly_admin() then
        raise exception 'not authorized' using errcode = '42501';
    end if;

    select * into v_upstream
      from public.totalum_upstream_state
     where provider = 'totalum';

    return jsonb_build_object(
        'upstream', case when v_upstream.provider is null
            then null
            else jsonb_build_object(
                'availableCredits', v_upstream.available_credits,
                'recurrentCredits', v_upstream.recurrent_credits,
                'oneTimeCredits', v_upstream.one_time_credits,
                'safetyBuffer', v_upstream.safety_buffer,
                'observedAt', v_upstream.observed_at,
                'lastError', v_upstream.last_error,
                'updatedAt', v_upstream.updated_at
            )
        end,
        'heldUpstreamCredits', coalesce((
            select sum(reserved_credits)
              from public.totalum_upstream_reservations
             where status = 'held'), 0),
        'inFlightOperations', coalesce((
            select count(*) from public.generation_operations
             where state in (
                 'reserved', 'submitting', 'submission_unknown',
                 'submitted', 'running'
             )), 0),
        'unknownSubmissions', coalesce((
            select count(*) from public.generation_operations
             where state = 'submission_unknown'), 0),
        'pendingUsage', coalesce((
            select count(*) from public.generation_operations
             where state = 'usage_pending'), 0),
        'reconciliationRequired', coalesce((
            select count(*) from public.generation_operations
             where state = 'reconciliation_required'), 0),
        'overrunOperations', coalesce((
            select count(*) from public.generation_operations
             where unbilled_credits > 0), 0),
        'unresolvedOverrunOperations', coalesce((
            select count(*) from public.generation_operations
             where unbilled_credits > 0 and overrun_resolved_at is null), 0),
        'unbilledCredits', coalesce((
            select sum(unbilled_credits) from public.generation_operations), 0),
        'unresolvedUnbilledCredits', coalesce((
            select sum(unbilled_credits) from public.generation_operations
             where overrun_resolved_at is null), 0)
    );
end;
$$;

revoke all on function public.admin_generation_billing_summary()
    from public, anon;
grant execute on function public.admin_generation_billing_summary()
    to authenticated, service_role;

commit;
