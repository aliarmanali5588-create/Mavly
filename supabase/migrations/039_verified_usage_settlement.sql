-- Mavly: verified Totalum usage settlement (credit multiplier rule).
--
-- Additive and backward-compatible. Does not alter wallets, balances, ledger
-- history, prices, plans or payment records.
--
-- Rule: Mavly charge = verified Totalum credits * TOTALUM_TO_MAVLY_CREDIT_MULTIPLIER
-- (configured server-side, initial value 2).
--
-- Safety:
--   * A reservation is a temporary hold and never caps the final charge.
--   * A wallet can never go negative: the charge is limited to available
--     credits, the unpaid remainder is recorded as outstanding, and the
--     operation is marked reconciliation_required (which blocks new paid
--     generations until reviewed).
--   * One attempt settles once: the ledger key and the verification row are
--     unique per operation/run.

begin;

alter table public.generation_operations
    add column if not exists calculated_mavly_credits numeric(24, 8);
alter table public.generation_operations
    add column if not exists outstanding_credits numeric(24, 8) not null default 0;
alter table public.generation_operations
    add column if not exists usage_multiplier numeric(24, 8);
alter table public.generation_operations
    add column if not exists usage_verified_at timestamptz;
alter table public.generation_operations
    add column if not exists totalum_usage_source text;
alter table public.generation_operations
    add column if not exists verification_status text not null default 'unverified';

do $$
begin
    if not exists (
        select 1 from pg_constraint
         where conname = 'generation_operations_outstanding_non_negative'
    ) then
        alter table public.generation_operations
            add constraint generation_operations_outstanding_non_negative
            check (outstanding_credits >= 0);
    end if;
    if not exists (
        select 1 from pg_constraint
         where conname = 'generation_operations_verification_status_check'
    ) then
        alter table public.generation_operations
            add constraint generation_operations_verification_status_check
            check (verification_status in (
                'unverified', 'pending', 'verified', 'rejected', 'reconciliation_required'
            ));
    end if;
end $$;

-- Immutable audit record of one verified usage observation per attempt.
create table if not exists public.generation_usage_verifications (
    id uuid primary key default gen_random_uuid(),
    operation_id uuid not null references public.generation_operations (id) on delete cascade,
    user_id uuid not null references auth.users (id) on delete cascade,
    project_id text not null,
    totalum_project_id text not null,
    totalum_run_id text not null,
    totalum_credits numeric(24, 8) not null check (totalum_credits >= 0),
    multiplier numeric(24, 8) not null check (multiplier > 0),
    calculated_mavly_credits numeric(24, 8) not null check (calculated_mavly_credits >= 0),
    charged_credits numeric(24, 8) not null default 0 check (charged_credits >= 0),
    outstanding_credits numeric(24, 8) not null default 0 check (outstanding_credits >= 0),
    source_endpoint text not null,
    source_payload jsonb not null default '{}'::jsonb,
    verification_status text not null default 'verified'
        check (verification_status in ('verified', 'pending', 'rejected')),
    usage_retrieved_at timestamptz not null default now(),
    verified_at timestamptz not null default now(),
    created_at timestamptz not null default now(),
    unique (operation_id)
);

create unique index if not exists uidx_generation_usage_verifications_run
    on public.generation_usage_verifications (totalum_project_id, totalum_run_id);

alter table public.generation_usage_verifications enable row level security;
revoke all on table public.generation_usage_verifications from public, anon, authenticated;
grant all on table public.generation_usage_verifications to service_role;

-- Replace the settlement wrapper: no reservation/authorization cap, record
-- full calculated charge, charged amount, outstanding remainder and state.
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
    v_state text;
    v_duplicate boolean := false;
begin
    if p_operation_id is null or p_user_id is null then
        raise exception 'an operation id and user id are required' using errcode = '22004';
    end if;
    if p_conversion_rate is null or p_conversion_rate <= 0 then
        raise exception 'a positive conversion multiplier is required' using errcode = '22023';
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

    if v_op.state in ('settled', 'released')
       or (v_op.state = 'reconciliation_required' and v_op.settled_at is not null) then
        return jsonb_build_object(
            'ok', true, 'duplicate', true, 'pending', false,
            'charged', 0, 'unbilled', coalesce(v_op.unbilled_credits, 0),
            'outstanding', coalesce(v_op.outstanding_credits, 0),
            'state', v_op.state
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
               verification_status = 'pending',
               last_observed_at = now(),
               updated_at = now()
         where id = p_operation_id;
        return jsonb_build_object(
            'ok', true, 'duplicate', false, 'pending', true,
            'charged', 0, 'unbilled', 0, 'outstanding', 0,
            'state', 'usage_pending'
        );
    end if;

    if p_totalum_credits < 0 then
        raise exception 'Totalum credits must not be negative' using errcode = '22023';
    end if;
    if p_mavly_credits is null or p_mavly_credits < 0 then
        raise exception 'settlement amount must not be negative' using errcode = '22023';
    end if;

    v_settlement_key := 'usage:gen:' || v_op.totalum_project_id || ':' || v_run;
    v_event_key := 'gen:' || v_op.totalum_project_id || ':' || v_run;

    -- Full calculated charge. No cap from reservation or authorized credits.
    v_settle := public.credit_engine_settle(
        p_user_id,
        v_settlement_key,
        v_op.reservation_key,
        'actual_usage',
        'generation',
        v_event_key,
        p_totalum_credits,
        p_mavly_credits,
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
                'calculatedMavlyCredits', p_mavly_credits,
                'appliedMultiplier', p_conversion_rate,
                'verifiedTotalumCredits', p_totalum_credits
            )
    );

    if coalesce((v_settle->>'ok')::boolean, false) is not true then
        return v_settle;
    end if;

    v_duplicate := coalesce((v_settle->>'duplicate')::boolean, false);
    if v_duplicate then
        select coalesce(-t.mavly_credits, 0),
               coalesce((t.metadata->>'unbilledCredits')::numeric, 0)
          into v_charged, v_unbilled
          from public.credit_transactions t
         where t.idempotency_key = v_settlement_key;
        v_charged := coalesce(v_charged, 0);
        v_unbilled := coalesce(v_unbilled, 0);
    else
        v_charged := coalesce((v_settle->>'charged')::numeric, 0);
        v_unbilled := coalesce((v_settle->>'unbilled')::numeric, 0);
    end if;

    -- The verified remainder is outstanding when the wallet could not cover
    -- the full verified charge.
    if v_unbilled > 0 then
        v_state := 'reconciliation_required';
    elsif p_totalum_credits = 0 and v_charged = 0 then
        v_state := 'released';
    else
        v_state := 'settled';
    end if;

    update public.generation_operations
       set state = v_state,
           totalum_run_id = v_run,
           actual_totalum_credits = p_totalum_credits,
           calculated_mavly_credits = p_mavly_credits,
           mavly_credits = v_charged,
           conversion_rate = p_conversion_rate,
           usage_multiplier = p_conversion_rate,
           outstanding_credits = v_unbilled,
           unbilled_credits = v_unbilled,
           usage_verified_at = now(),
           totalum_usage_source = '/projects/:projectId/agent/status',
           verification_status = 'verified',
           authorized_credits = null,
           settled_at = now(),
           last_observed_at = now(),
           failure_code = case when v_unbilled > 0 then 'OUTSTANDING_CREDITS' else null end,
           failure_message = case
               when v_unbilled > 0 then
                   'Verified usage requires ' || p_mavly_credits::text
                   || ' Mavly credits; ' || v_unbilled::text
                   || ' credits remain outstanding and require reconciliation.'
               else null
           end,
           updated_at = now()
     where id = p_operation_id;

    insert into public.generation_usage_verifications (
        operation_id, user_id, project_id, totalum_project_id, totalum_run_id,
        totalum_credits, multiplier, calculated_mavly_credits, charged_credits,
        outstanding_credits, source_endpoint, source_payload, verification_status
    ) values (
        p_operation_id, p_user_id, v_op.project_id, v_op.totalum_project_id, v_run,
        p_totalum_credits, p_conversion_rate, p_mavly_credits, v_charged,
        v_unbilled, '/projects/:projectId/agent/status',
        coalesce(p_metadata, '{}'::jsonb), 'verified'
    )
    on conflict (operation_id) do nothing;

    update public.totalum_upstream_reservations
       set status = 'consumed',
           totalum_run_id = v_run,
           updated_at = now()
     where operation_id = p_operation_id;

    return jsonb_build_object(
        'ok', true,
        'duplicate', v_duplicate,
        'pending', false,
        'charged', v_charged,
        'unbilled', v_unbilled,
        'outstanding', v_unbilled,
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

commit;
