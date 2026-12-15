-- Mavly: credit exhaustion checkpoints, safe pause/resume, subscription expiry,
-- monthly quota cycles and seven-day renewal/expiry reminders.
--
-- Apply after 024_referral_permanent_bucket.sql. Idempotent and safe to re-run.
-- This migration does not introduce a second credit ledger. All balance changes
-- still go through the existing credit engine functions.

begin;

do $$
begin
    if to_regclass('public.generation_operations') is null then
        raise exception 'public.generation_operations is missing. Apply 018_generation_billing.sql first.';
    end if;
    if to_regclass('public.mavly_subscriptions') is null then
        raise exception 'public.mavly_subscriptions is missing. Apply 011_dodo_billing.sql first.';
    end if;
    if to_regclass('public.mavly_billing_entitlements') is null then
        raise exception 'public.mavly_billing_entitlements is missing. Apply 011_dodo_billing.sql first.';
    end if;
    if to_regprocedure('public.credit_engine_grant(uuid, text, numeric, text, text, jsonb)') is null then
        raise exception 'public.credit_engine_grant(...) is missing. Apply 013_credit_engine.sql first.';
    end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Generation job checkpoint and pause/resume states
-- ---------------------------------------------------------------------------

alter table public.generation_operations
    add column if not exists checkpoint jsonb not null default '{}'::jsonb;
alter table public.generation_operations
    add column if not exists checkpointed_at timestamptz;
alter table public.generation_operations
    add column if not exists paused_at timestamptz;
alter table public.generation_operations
    add column if not exists pause_reason text;
alter table public.generation_operations
    add column if not exists resumed_at timestamptz;
alter table public.generation_operations
    add column if not exists cancelled_at timestamptz;
alter table public.generation_operations
    add column if not exists resume_count integer not null default 0;
alter table public.generation_operations
    add column if not exists available_credits_at_pause numeric(24, 8);

alter table public.generation_operations
    drop constraint if exists generation_operations_state_check;
alter table public.generation_operations
    add constraint generation_operations_state_check
    check (state in (
        'created',
        'preflight_passed',
        'reserved',
        'submitting',
        'submission_unknown',
        'submitted',
        'running',
        'checkpointing',
        'paused_insufficient_credits',
        'resume_pending',
        'completed',
        'failed',
        'cancelled',
        'usage_pending',
        'settled',
        'released',
        'reconciliation_required'
    ));

create index if not exists idx_generation_operations_paused
    on public.generation_operations (user_id, updated_at desc)
    where state in ('paused_insufficient_credits', 'resume_pending', 'cancelled');

-- Remembers the original prompt so a resumed job can continue from its last
-- checkpoint instead of asking the user to describe the task again.
create or replace function public.generation_operation_remember_prompt(
    p_operation_id uuid,
    p_user_id uuid,
    p_prompt text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.generation_operations;
begin
    if p_prompt is null or length(trim(p_prompt)) = 0 then
        return jsonb_build_object('ok', false, 'error', 'PROMPT_REQUIRED');
    end if;
    update public.generation_operations
       set metadata = coalesce(metadata, '{}'::jsonb)
               || jsonb_build_object('originalPrompt', left(p_prompt, 4000)),
           updated_at = now()
     where id = p_operation_id
       and user_id = p_user_id
     returning * into v_row;
    if v_row.id is null then
        return jsonb_build_object('ok', false, 'error', 'OPERATION_NOT_FOUND');
    end if;
    return jsonb_build_object('ok', true, 'operation', to_jsonb(v_row));
end;
$$;

revoke all on function public.generation_operation_remember_prompt(uuid, uuid, text)
    from public, anon, authenticated;
grant execute on function public.generation_operation_remember_prompt(uuid, uuid, text)
    to service_role;

-- Saves the latest committed checkpoint without changing the job state. A
-- worker crash before pause still leaves the most recent committed checkpoint.
create or replace function public.generation_save_checkpoint(
    p_operation_id uuid,
    p_user_id uuid,
    p_checkpoint jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.generation_operations;
begin
    if p_checkpoint is null or jsonb_typeof(p_checkpoint) <> 'object' then
        raise exception 'checkpoint must be a JSON object' using errcode = '22023';
    end if;

    update public.generation_operations
       set checkpoint = p_checkpoint,
           checkpointed_at = now(),
           updated_at = now()
     where id = p_operation_id
       and user_id = p_user_id
       and state in (
           'created', 'reserved', 'submitting', 'submitted', 'running',
           'checkpointing', 'usage_pending', 'resume_pending',
           'paused_insufficient_credits'
       )
     returning * into v_row;

    if v_row.id is null then
        select * into v_row
          from public.generation_operations
         where id = p_operation_id and user_id = p_user_id;
        if v_row.id is null then
            return jsonb_build_object('ok', false, 'error', 'OPERATION_NOT_FOUND');
        end if;
        return jsonb_build_object('ok', false, 'error', 'OPERATION_NOT_ACTIVE',
                                  'operation', to_jsonb(v_row));
    end if;

    return jsonb_build_object('ok', true, 'operation', to_jsonb(v_row));
end;
$$;

revoke all on function public.generation_save_checkpoint(uuid, uuid, jsonb)
    from public, anon, authenticated;
grant execute on function public.generation_save_checkpoint(uuid, uuid, jsonb)
    to service_role;

-- Atomically checkpoints and pauses a job because credits are exhausted.
-- The job is never marked failed, the reservation stays held, and the
-- operation cannot be claimed by a normal worker while paused.
create or replace function public.generation_pause_for_credits(
    p_operation_id uuid,
    p_user_id uuid,
    p_checkpoint jsonb default '{}'::jsonb,
    p_reason text default 'INSUFFICIENT_CREDITS'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.generation_operations;
    v_available numeric(24, 8) := 0;
    v_checkpoint jsonb := coalesce(p_checkpoint, '{}'::jsonb);
begin
    if jsonb_typeof(v_checkpoint) <> 'object' then
        raise exception 'checkpoint must be a JSON object' using errcode = '22023';
    end if;

    perform pg_advisory_xact_lock(hashtext('mavly:gen:state:' || p_operation_id::text));
    select * into v_row
      from public.generation_operations
     where id = p_operation_id
       and user_id = p_user_id
       for update;

    if v_row.id is null then
        return jsonb_build_object('ok', false, 'error', 'OPERATION_NOT_FOUND');
    end if;

    perform public.credit_engine_ensure_account(p_user_id);
    select coalesce(total_available_credits, 0)
      into v_available
      from public.user_credit_accounts
     where user_id = p_user_id;

    if v_row.state = 'paused_insufficient_credits' then
        return jsonb_build_object(
            'ok', true, 'duplicate', true,
            'availableCredits', v_available,
            'operation', to_jsonb(v_row)
        );
    end if;

    if v_row.state not in (
        'created', 'reserved', 'submitting', 'submitted', 'running',
        'checkpointing', 'usage_pending', 'resume_pending'
    ) then
        return jsonb_build_object(
            'ok', false, 'error', 'NOT_PAUSABLE',
            'operation', to_jsonb(v_row)
        );
    end if;

    update public.generation_operations
       set state = 'paused_insufficient_credits',
           checkpoint = case
               when v_checkpoint = '{}'::jsonb then checkpoint
               else checkpoint || v_checkpoint
           end,
           checkpointed_at = now(),
           paused_at = now(),
           pause_reason = coalesce(nullif(trim(p_reason), ''), 'INSUFFICIENT_CREDITS'),
           available_credits_at_pause = v_available,
           failure_code = null,
           failure_message = null,
           updated_at = now()
     where id = p_operation_id
     returning * into v_row;

    return jsonb_build_object(
        'ok', true,
        'duplicate', false,
        'availableCredits', v_available,
        'operation', to_jsonb(v_row)
    );
end;
$$;

revoke all on function public.generation_pause_for_credits(uuid, uuid, jsonb, text)
    from public, anon, authenticated;
grant execute on function public.generation_pause_for_credits(uuid, uuid, jsonb, text)
    to service_role;

-- Validates the saved checkpoint and available credits before a resume.
-- It is idempotent: two resume clicks produce one resume_pending transition.
create or replace function public.generation_prepare_resume(
    p_operation_id uuid,
    p_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.generation_operations;
    v_available numeric(24, 8) := 0;
    v_required numeric(24, 8) := 0;
begin
    perform pg_advisory_xact_lock(hashtext('mavly:gen:state:' || p_operation_id::text));
    select * into v_row
      from public.generation_operations
     where id = p_operation_id
       and user_id = p_user_id
       for update;

    if v_row.id is null then
        return jsonb_build_object('ok', false, 'error', 'OPERATION_NOT_FOUND');
    end if;
    if v_row.state = 'cancelled' then
        return jsonb_build_object('ok', false, 'error', 'OPERATION_CANCELLED');
    end if;
    if v_row.state = 'resume_pending' then
        return jsonb_build_object(
            'ok', true, 'duplicate', true,
            'operation', to_jsonb(v_row)
        );
    end if;
    if v_row.state <> 'paused_insufficient_credits' then
        return jsonb_build_object(
            'ok', false, 'error', 'NOT_PAUSED',
            'operation', to_jsonb(v_row)
        );
    end if;
    if coalesce(v_row.checkpoint, '{}'::jsonb) = '{}'::jsonb then
        return jsonb_build_object('ok', false, 'error', 'CHECKPOINT_MISSING');
    end if;

    perform public.credit_engine_ensure_account(p_user_id);
    select coalesce(total_available_credits, 0)
      into v_available
      from public.user_credit_accounts
     where user_id = p_user_id;
    v_required := greatest(coalesce(v_row.reserved_credits, 0), 0);

    if v_available <= 0 or (v_required > 0 and v_available < v_required) then
        return jsonb_build_object(
            'ok', false, 'error', 'INSUFFICIENT_CREDITS',
            'availableCredits', v_available,
            'requiredCredits', v_required
        );
    end if;

    update public.generation_operations
       set state = 'resume_pending',
           resumed_at = now(),
           resume_count = resume_count + 1,
           failure_code = null,
           failure_message = null,
           updated_at = now()
     where id = p_operation_id
     returning * into v_row;

    return jsonb_build_object(
        'ok', true,
        'duplicate', false,
        'availableCredits', v_available,
        'operation', to_jsonb(v_row)
    );
end;
$$;

revoke all on function public.generation_prepare_resume(uuid, uuid)
    from public, anon, authenticated;
grant execute on function public.generation_prepare_resume(uuid, uuid)
    to service_role;

-- Stops a paused or active job safely. Completed work and the checkpoint stay
-- intact; only remaining execution is cancelled and the held reservation is
-- released. The job is not marked failed and the project is not deleted.
create or replace function public.generation_cancel_job(
    p_operation_id uuid,
    p_user_id uuid,
    p_reason text default 'USER_STOPPED'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.generation_operations;
    v_release jsonb;
    v_released numeric(24, 8) := 0;
begin
    perform pg_advisory_xact_lock(hashtext('mavly:gen:state:' || p_operation_id::text));
    select * into v_row
      from public.generation_operations
     where id = p_operation_id
       and user_id = p_user_id
       for update;

    if v_row.id is null then
        return jsonb_build_object('ok', false, 'error', 'OPERATION_NOT_FOUND');
    end if;
    if v_row.state = 'cancelled' then
        return jsonb_build_object(
            'ok', true, 'duplicate', true,
            'operation', to_jsonb(v_row)
        );
    end if;
    if v_row.state in ('settled', 'released', 'failed', 'completed') then
        return jsonb_build_object(
            'ok', false, 'error', 'ALREADY_TERMINAL',
            'operation', to_jsonb(v_row)
        );
    end if;

    if v_row.reservation_key is not null then
        v_release := public.credit_engine_release(
            p_user_id,
            v_row.reservation_key,
            coalesce(nullif(trim(p_reason), ''), 'User stopped the job')
        );
        v_released := coalesce((v_release->>'released')::numeric, 0);
    end if;

    update public.generation_operations
       set state = 'cancelled',
           cancelled_at = now(),
           pause_reason = coalesce(nullif(trim(p_reason), ''), pause_reason),
           failure_code = null,
           failure_message = null,
           updated_at = now()
     where id = p_operation_id
     returning * into v_row;

    update public.totalum_upstream_reservations
       set status = 'released',
           updated_at = now()
     where operation_id = p_operation_id
       and status = 'held';

    return jsonb_build_object(
        'ok', true,
        'duplicate', false,
        'released', v_released,
        'operation', to_jsonb(v_row)
    );
end;
$$;

revoke all on function public.generation_cancel_job(uuid, uuid, text)
    from public, anon, authenticated;
grant execute on function public.generation_cancel_job(uuid, uuid, text)
    to service_role;

-- A resumed job may claim submission again, but a paused or cancelled job can
-- never be claimed by the normal worker.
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
       and state in ('created', 'reserved', 'resume_pending')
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
       and state not in (
           'settled', 'released', 'paused_insufficient_credits', 'cancelled'
       )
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

-- ---------------------------------------------------------------------------
-- 2. Subscription lifecycle fields and monthly entitlement cycles
-- ---------------------------------------------------------------------------

alter table public.mavly_subscriptions
    add column if not exists subscription_started_at timestamptz;
alter table public.mavly_subscriptions
    add column if not exists next_credit_allocation_at timestamptz;
alter table public.mavly_billing_entitlements
    add column if not exists subscription_started_at timestamptz;
alter table public.mavly_billing_entitlements
    add column if not exists next_credit_allocation_at timestamptz;
alter table public.mavly_billing_entitlements
    add column if not exists last_provider_event_at timestamptz;

update public.mavly_subscriptions
   set subscription_started_at = coalesce(subscription_started_at, current_period_start)
 where subscription_started_at is null and current_period_start is not null;
update public.mavly_subscriptions
   set next_credit_allocation_at = current_period_start + interval '1 month'
 where next_credit_allocation_at is null and current_period_start is not null;
update public.mavly_billing_entitlements
   set subscription_started_at = coalesce(subscription_started_at, current_period_start)
 where subscription_started_at is null and current_period_start is not null;
update public.mavly_billing_entitlements
   set next_credit_allocation_at = current_period_start + interval '1 month'
 where next_credit_allocation_at is null and current_period_start is not null;

create table if not exists public.subscription_credit_cycles (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade,
    provider_subscription_id text,
    subscription_key text not null,
    plan text not null,
    billing_cycle text,
    cycle_start timestamptz not null,
    cycle_end timestamptz not null,
    credits numeric(24, 8) not null check (credits > 0),
    ledger_idempotency_key text not null unique,
    created_at timestamptz not null default now(),
    unique (subscription_key, cycle_start)
);

create index if not exists idx_subscription_cycles_user
    on public.subscription_credit_cycles (user_id, cycle_start desc);

alter table public.subscription_credit_cycles enable row level security;
revoke all on table public.subscription_credit_cycles from public, anon, authenticated;
grant all on table public.subscription_credit_cycles to service_role;

-- Recreates the provider subscription upsert with the authoritative period
-- fields and a monthly allocation anchor derived from the provider period start.
create or replace function public.upsert_provider_subscription(
    p_provider text,
    p_subscription_id text,
    p_user_id uuid,
    p_plan text,
    p_status text,
    p_currency text,
    p_amount_minor bigint,
    p_period_start timestamptz,
    p_period_end timestamptz,
    p_cancelled_at timestamptz,
    p_customer_id text,
    p_billing_cycle text,
    p_product_id text,
    p_cancel_at_next_billing_date boolean,
    p_event_at timestamptz
)
returns public.mavly_subscriptions
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.mavly_subscriptions;
begin
    insert into public.mavly_subscriptions as s (
        provider, provider_subscription_id, user_id, plan, status,
        currency, amount_minor, current_period_start, current_period_end,
        canceled_at, provider_customer_id, billing_cycle, provider_product_id,
        cancel_at_next_billing_date, last_provider_event_at,
        subscription_started_at, next_credit_allocation_at, updated_at
    ) values (
        coalesce(p_provider, 'dodo'),
        p_subscription_id,
        p_user_id,
        p_plan,
        coalesce(p_status, 'active'),
        p_currency,
        p_amount_minor,
        p_period_start,
        p_period_end,
        p_cancelled_at,
        p_customer_id,
        p_billing_cycle,
        p_product_id,
        coalesce(p_cancel_at_next_billing_date, false),
        p_event_at,
        p_period_start,
        case when p_period_start is null then null
             else p_period_start + interval '1 month' end,
        now()
    )
    on conflict (provider_subscription_id) do update
        set user_id = coalesce(s.user_id, excluded.user_id),
            plan = case
                when excluded.last_provider_event_at is null
                  or s.last_provider_event_at is null
                  or excluded.last_provider_event_at >= s.last_provider_event_at
                    then coalesce(excluded.plan, s.plan)
                else s.plan
            end,
            status = case
                when excluded.last_provider_event_at is null
                  or s.last_provider_event_at is null
                  or excluded.last_provider_event_at >= s.last_provider_event_at
                    then coalesce(excluded.status, s.status)
                else s.status
            end,
            currency = coalesce(excluded.currency, s.currency),
            amount_minor = case
                when excluded.last_provider_event_at is null
                  or s.last_provider_event_at is null
                  or excluded.last_provider_event_at >= s.last_provider_event_at
                    then coalesce(excluded.amount_minor, s.amount_minor)
                else s.amount_minor
            end,
            current_period_start = case
                when excluded.last_provider_event_at is null
                  or s.last_provider_event_at is null
                  or excluded.last_provider_event_at >= s.last_provider_event_at
                    then coalesce(excluded.current_period_start, s.current_period_start)
                else s.current_period_start
            end,
            current_period_end = case
                when excluded.last_provider_event_at is null
                  or s.last_provider_event_at is null
                  or excluded.last_provider_event_at >= s.last_provider_event_at
                    then coalesce(excluded.current_period_end, s.current_period_end)
                else s.current_period_end
            end,
            subscription_started_at = case
                when excluded.last_provider_event_at is null
                  or s.last_provider_event_at is null
                  or excluded.last_provider_event_at >= s.last_provider_event_at
                    then coalesce(s.subscription_started_at, excluded.subscription_started_at)
                else s.subscription_started_at
            end,
            next_credit_allocation_at = case
                when excluded.last_provider_event_at is null
                  or s.last_provider_event_at is null
                  or excluded.last_provider_event_at >= s.last_provider_event_at
                    then case
                        when excluded.current_period_start is not null
                         and (
                             s.current_period_start is distinct from excluded.current_period_start
                             or s.next_credit_allocation_at is null
                         )
                            then excluded.current_period_start + interval '1 month'
                        else coalesce(s.next_credit_allocation_at, excluded.next_credit_allocation_at)
                    end
                else s.next_credit_allocation_at
            end,
            canceled_at = case
                when excluded.last_provider_event_at is null
                  or s.last_provider_event_at is null
                  or excluded.last_provider_event_at >= s.last_provider_event_at
                    then coalesce(excluded.canceled_at, s.canceled_at)
                else s.canceled_at
            end,
            provider_customer_id =
                coalesce(excluded.provider_customer_id, s.provider_customer_id),
            billing_cycle = case
                when excluded.last_provider_event_at is null
                  or s.last_provider_event_at is null
                  or excluded.last_provider_event_at >= s.last_provider_event_at
                    then coalesce(excluded.billing_cycle, s.billing_cycle)
                else s.billing_cycle
            end,
            provider_product_id = case
                when excluded.last_provider_event_at is null
                  or s.last_provider_event_at is null
                  or excluded.last_provider_event_at >= s.last_provider_event_at
                    then coalesce(excluded.provider_product_id, s.provider_product_id)
                else s.provider_product_id
            end,
            cancel_at_next_billing_date = case
                when excluded.last_provider_event_at is null
                  or s.last_provider_event_at is null
                  or excluded.last_provider_event_at >= s.last_provider_event_at
                    then excluded.cancel_at_next_billing_date
                else s.cancel_at_next_billing_date
            end,
            last_provider_event_at = greatest(
                coalesce(s.last_provider_event_at, excluded.last_provider_event_at),
                coalesce(excluded.last_provider_event_at, s.last_provider_event_at)
            ),
            updated_at = now()
    returning * into v_row;

    return v_row;
end;
$$;

revoke all on function public.upsert_provider_subscription(
    text, text, uuid, text, text, text, bigint, timestamptz, timestamptz,
    timestamptz, text, text, text, boolean, timestamptz
) from public, anon, authenticated;
grant execute on function public.upsert_provider_subscription(
    text, text, uuid, text, text, text, bigint, timestamptz, timestamptz,
    timestamptz, text, text, text, boolean, timestamptz
) to service_role;

create or replace function public.apply_billing_entitlement(
    p_user_id uuid,
    p_plan text,
    p_status text,
    p_provider text,
    p_subscription_id text,
    p_customer_id text,
    p_billing_cycle text,
    p_period_start timestamptz,
    p_period_end timestamptz,
    p_cancel_at_next_billing_date boolean,
    p_event_at timestamptz default null
)
returns public.mavly_billing_entitlements
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.mavly_billing_entitlements;
begin
    if p_user_id is null then
        raise exception 'a Mavly user id is required to grant an entitlement'
            using errcode = '22004';
    end if;

    if p_plan is not null and p_plan not in ('Free', 'Starter', 'Pro', 'Agency', 'Custom') then
        raise exception 'unsupported plan %', p_plan using errcode = '22023';
    end if;

    insert into public.mavly_billing_entitlements as t (
        mavly_user_id, plan, status, provider, provider_subscription_id,
        provider_customer_id, billing_cycle, current_period_start,
        current_period_end, cancel_at_next_billing_date,
        subscription_started_at, next_credit_allocation_at, updated_at
    ) values (
        p_user_id,
        coalesce(p_plan, 'Free'),
        coalesce(p_status, 'none'),
        p_provider,
        p_subscription_id,
        p_customer_id,
        p_billing_cycle,
        p_period_start,
        p_period_end,
        coalesce(p_cancel_at_next_billing_date, false),
        p_period_start,
        case when p_period_start is null then null
             else p_period_start + interval '1 month' end,
        now()
    )
    on conflict (mavly_user_id) do update
        set plan = coalesce(p_plan, t.plan),
            status = coalesce(p_status, t.status),
            provider = coalesce(p_provider, t.provider),
            provider_subscription_id =
                coalesce(p_subscription_id, t.provider_subscription_id),
            provider_customer_id =
                coalesce(p_customer_id, t.provider_customer_id),
            billing_cycle = coalesce(p_billing_cycle, t.billing_cycle),
            current_period_start =
                coalesce(p_period_start, t.current_period_start),
            current_period_end =
                coalesce(p_period_end, t.current_period_end),
            cancel_at_next_billing_date =
                coalesce(p_cancel_at_next_billing_date, t.cancel_at_next_billing_date),
            subscription_started_at =
                coalesce(t.subscription_started_at, p_period_start),
            last_provider_event_at = greatest(
                coalesce(t.last_provider_event_at, p_event_at),
                coalesce(p_event_at, t.last_provider_event_at)
            ),
            next_credit_allocation_at = case
                when p_period_start is not null
                 and (
                     t.current_period_start is distinct from p_period_start
                     or t.next_credit_allocation_at is null
                     or (
                         t.last_provider_event_at is null
                         or t.last_provider_event_at is not null
                         and p_event_at is not null
                         and t.last_provider_event_at < p_event_at
                     )
                 )
                    then p_period_start + interval '1 month'
                else t.next_credit_allocation_at
            end,
            updated_at = now()
    where t.last_provider_event_at is null
      or p_event_at is null
      or p_event_at >= t.last_provider_event_at
    returning * into v_row;

    return v_row;
end;
$$;

-- A cancelled subscription keeps paid access until the confirmed paid-through

revoke all on function public.apply_billing_entitlement(
    uuid, text, text, text, text, text, text, timestamptz, timestamptz, boolean, timestamptz
) from public, anon, authenticated;
grant execute on function public.apply_billing_entitlement(
    uuid, text, text, text, text, text, text, timestamptz, timestamptz, boolean, timestamptz
) to service_role;

-- A cancelled subscription keeps paid access until the confirmed paid-through
-- date. Any other past-due/cancelled row past its date is Free.
create or replace function public.mavly_effective_plan(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
    select coalesce(
        (
            select e.plan
              from public.mavly_billing_entitlements e
             where e.mavly_user_id = p_user_id
               and (
                   (e.status in ('active', 'trialing')
                    and (e.current_period_end is null or e.current_period_end > now()))
                   or
                   (e.status in ('cancelled', 'past_due')
                    and e.current_period_end is not null
                    and e.current_period_end > now())
               )
             order by e.updated_at desc
             limit 1
        ),
        'Free'
    );
$$;

revoke all on function public.mavly_effective_plan(uuid) from public, anon;
grant execute on function public.mavly_effective_plan(uuid) to authenticated, service_role;

-- Expires lapsed paid access and returns the user to the Free state. Purchased,
-- referral and admin buckets are deliberately untouched.
create or replace function public.subscription_expire_lapsed()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    r record;
    v_subs integer := 0;
    v_entitlements integer := 0;
    v_sub numeric(24, 8) := 0;
    v_reserved numeric(24, 8) := 0;
    v_expired numeric(24, 8) := 0;
    v_inserted boolean := false;
begin
    -- Expire only unused subscription credits. Purchased, referral and admin
    -- plan buckets are never touched. Reserved subscription credits stay until
    -- the in-flight operation settles or releases, so no balance goes negative.
    for r in
        select e.mavly_user_id, e.provider_subscription_id, e.current_period_end
          from public.mavly_billing_entitlements e
         where e.status in ('active', 'trialing', 'cancelled', 'past_due')
           and e.current_period_end is not null
           and e.current_period_end <= now()
         for update
    loop
        perform public.credit_engine_ensure_account(r.mavly_user_id);
        select coalesce(subscription_credits, 0),
               coalesce(reserved_credits, 0)
          into v_sub, v_reserved
          from public.user_credit_accounts
         where user_id = r.mavly_user_id
           for update;
        v_expired := greatest(v_sub - v_reserved, 0);
        if v_expired > 0 then
            insert into public.credit_transactions (
                user_id, idempotency_key, transaction_type, credit_source,
                mavly_credits, status, description, metadata
            ) values (
                r.mavly_user_id,
                'subscription_expire:' ||
                    coalesce(nullif(r.provider_subscription_id, ''),
                             'user:' || r.mavly_user_id::text) || ':' ||
                    to_char(r.current_period_end at time zone 'UTC',
                            'YYYY-MM-DD"T"HH24:MI:SS'),
                'adjustment',
                'subscription',
                -v_expired,
                'settled',
                'Unused subscription credits expired',
                jsonb_build_object(
                    'provider', 'dodo',
                    'subscriptionId', r.provider_subscription_id,
                    'periodEnd', r.current_period_end,
                    'source', 'subscription_expiry'
                )
            )
            on conflict (idempotency_key) do nothing;
            get diagnostics v_inserted = row_count;
            if v_inserted then
                update public.user_credit_accounts
                   set subscription_credits = subscription_credits - v_expired,
                       updated_at = now()
                 where user_id = r.mavly_user_id;
            end if;
        end if;
    end loop;

    update public.mavly_subscriptions
       set status = 'expired',
           updated_at = now()
     where status in ('active', 'trialing', 'cancelled', 'past_due')
       and current_period_end is not null
       and current_period_end <= now();
    get diagnostics v_subs = row_count;

    update public.mavly_billing_entitlements
       set plan = 'Free',
           status = 'expired',
           cancel_at_next_billing_date = false,
           updated_at = now()
     where status in ('active', 'trialing', 'cancelled', 'past_due')
       and current_period_end is not null
       and current_period_end <= now();
    get diagnostics v_entitlements = row_count;

    return jsonb_build_object(
        'ok', true,
        'expiredSubscriptions', v_subs,
        'expiredEntitlements', v_entitlements
    );
end;
$$;

revoke all on function public.subscription_expire_lapsed()
    from public, anon, authenticated;
grant execute on function public.subscription_expire_lapsed()
    to service_role;

-- Allocates one monthly quota per entitlement cycle. The initial cycle is
-- granted by the verified webhook path with the same grant key. This function
-- covers subsequent monthly cycles of a yearly subscription (and catches up
-- safely if the scheduler missed a run). A cycle is never allocated past the
-- provider-confirmed period end.
create or replace function public.subscription_allocate_due_cycles(
    p_limit integer default 100
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    r record;
    v_limit integer := greatest(1, least(coalesce(p_limit, 100), 500));
    v_cycle_start timestamptz;
    v_cycle_end timestamptz;
    v_credits numeric(24, 8);
    v_key text;
    v_sub_key text;
    v_inserted boolean := false;
    v_count integer := 0;
begin
    for r in
        select *
          from public.mavly_billing_entitlements
         where plan in ('Starter', 'Pro', 'Agency')
           and status in ('active', 'trialing', 'cancelled', 'past_due')
           and current_period_start is not null
           and current_period_end is not null
           and current_period_end > now()
           and coalesce(next_credit_allocation_at,
                        current_period_start + interval '1 month') <= now()
           and coalesce(next_credit_allocation_at,
                        current_period_start + interval '1 month') < current_period_end
         order by coalesce(next_credit_allocation_at,
                           current_period_start + interval '1 month') asc
         limit v_limit
         for update skip locked
    loop
        v_cycle_start := coalesce(
            r.next_credit_allocation_at,
            r.current_period_start + interval '1 month'
        );
        v_cycle_end := least(v_cycle_start + interval '1 month', r.current_period_end);
        v_credits := case lower(r.plan)
            when 'starter' then 100
            when 'pro' then 150
            when 'agency' then 260
            else null
        end;
        if v_credits is null then
            continue;
        end if;

        v_sub_key := coalesce(
            nullif(r.provider_subscription_id, ''),
            'user:' || r.mavly_user_id::text
        );
        v_key := 'sub:' || v_sub_key || ':' ||
                 to_char(v_cycle_start at time zone 'UTC', 'YYYY-MM-DD');

        insert into public.subscription_credit_cycles (
            user_id, provider_subscription_id, subscription_key, plan,
            billing_cycle, cycle_start, cycle_end, credits,
            ledger_idempotency_key
        ) values (
            r.mavly_user_id, r.provider_subscription_id, v_sub_key, r.plan,
            r.billing_cycle, v_cycle_start, v_cycle_end, v_credits, v_key
        )
        on conflict (subscription_key, cycle_start) do nothing;
        get diagnostics v_inserted = row_count;

        if v_inserted then
            perform public.credit_engine_grant(
                r.mavly_user_id,
                'subscription',
                v_credits,
                v_key,
                r.plan || ' plan monthly allowance',
                jsonb_build_object(
                    'provider', 'dodo',
                    'subscriptionId', r.provider_subscription_id,
                    'billingCycle', r.billing_cycle,
                    'cycleStart', v_cycle_start,
                    'cycleEnd', v_cycle_end,
                    'source', 'monthly_entitlement_cycle'
                )
            );
            v_count := v_count + 1;
        end if;

        update public.mavly_billing_entitlements
           set next_credit_allocation_at = v_cycle_start + interval '1 month',
               updated_at = now()
         where mavly_user_id = r.mavly_user_id
           and provider_subscription_id is not distinct from r.provider_subscription_id;

        if r.provider_subscription_id is not null then
            update public.mavly_subscriptions
               set next_credit_allocation_at = v_cycle_start + interval '1 month',
                   updated_at = now()
             where provider_subscription_id = r.provider_subscription_id;
        end if;
    end loop;

    return jsonb_build_object('ok', true, 'allocatedCycles', v_count);
end;
$$;

revoke all on function public.subscription_allocate_due_cycles(integer)
    from public, anon, authenticated;
grant execute on function public.subscription_allocate_due_cycles(integer)
    to service_role;

-- ---------------------------------------------------------------------------
-- 3. In-app notifications, email outbox and seven-day reminders
-- ---------------------------------------------------------------------------

create table if not exists public.mavly_notifications (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade,
    type text not null,
    title text not null,
    body text not null,
    link text,
    dedupe_key text unique,
    metadata jsonb not null default '{}'::jsonb,
    read_at timestamptz,
    created_at timestamptz not null default now()
);

create index if not exists idx_mavly_notifications_user
    on public.mavly_notifications (user_id, created_at desc);

alter table public.mavly_notifications enable row level security;
revoke all on table public.mavly_notifications from public, anon, authenticated;
grant select on table public.mavly_notifications to authenticated;
grant all on table public.mavly_notifications to service_role;

drop policy if exists "mavly_notifications_select_own" on public.mavly_notifications;
create policy "mavly_notifications_select_own"
    on public.mavly_notifications
    for select
    to authenticated
    using (auth.uid() = user_id);

create table if not exists public.mavly_subscription_reminders (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade,
    provider_subscription_id text not null,
    plan text not null,
    billing_cycle text,
    period_end timestamptz not null,
    reminder_kind text not null check (reminder_kind in ('renewal', 'expiry')),
    scheduled_for timestamptz not null,
    notification_id uuid references public.mavly_notifications (id) on delete set null,
    created_at timestamptz not null default now(),
    unique (provider_subscription_id, period_end)
);

alter table public.mavly_subscription_reminders enable row level security;
revoke all on table public.mavly_subscription_reminders from public, anon, authenticated;
grant all on table public.mavly_subscription_reminders to service_role;

create table if not exists public.mavly_notification_outbox (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade,
    notification_id uuid references public.mavly_notifications (id) on delete set null,
    to_email text not null,
    subject text not null,
    body text not null,
    status text not null default 'pending'
        check (status in ('pending', 'sending', 'sent', 'failed', 'skipped_no_provider', 'superseded')),
    attempts integer not null default 0,
    last_error text,
    metadata jsonb not null default '{}'::jsonb,
    last_attempt_at timestamptz,
    sent_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists idx_mavly_notification_outbox_pending
    on public.mavly_notification_outbox (status, created_at)
    where status = 'pending';

alter table public.mavly_notification_outbox enable row level security;
revoke all on table public.mavly_notification_outbox from public, anon, authenticated;
grant all on table public.mavly_notification_outbox to service_role;

create or replace function public.subscription_reminders_dispatch_due(
    p_limit integer default 100
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    r record;
    v_limit integer := greatest(1, least(coalesce(p_limit, 100), 500));
    v_kind text;
    v_plan text;
    v_date text;
    v_body text;
    v_reminder_id uuid;
    v_notification_id uuid;
    v_outbox_id uuid;
    v_rows jsonb := '[]'::jsonb;
    v_count integer := 0;
    v_tz text;
begin
    perform public.subscription_expire_lapsed();
    perform public.subscription_allocate_due_cycles(v_limit);

    for r in
        select e.mavly_user_id, e.plan, e.status, e.billing_cycle,
               e.provider_subscription_id, e.current_period_end,
               e.cancel_at_next_billing_date, u.email as user_email,
               (to_jsonb(u)->'raw_user_meta_data'->>'timezone') as user_timezone
          from public.mavly_billing_entitlements e
          join auth.users u on u.id = e.mavly_user_id
         where e.plan in ('Starter', 'Pro', 'Agency')
           and e.status in ('active', 'trialing', 'cancelled', 'past_due')
           and e.provider_subscription_id is not null
           and e.current_period_end is not null
           and e.current_period_end > now()
           and e.current_period_end <= now() + interval '7 days'
           and not exists (
               select 1
                 from public.mavly_subscription_reminders rem
                where rem.provider_subscription_id = e.provider_subscription_id
                  and rem.period_end = e.current_period_end
           )
         order by e.current_period_end asc
         limit v_limit
    loop
        v_plan := r.plan;
        v_kind := case
            when r.status = 'cancelled' or coalesce(r.cancel_at_next_billing_date, false)
                then 'expiry'
            else 'renewal'
        end;
        -- Use the user's stored timezone when it is a valid IANA zone;
        -- otherwise fall back to UTC so the exact date is always deterministic.
        v_tz := coalesce(nullif(trim(r.user_timezone), ''), 'UTC');
        begin
            v_date := to_char(r.current_period_end at time zone v_tz,
                              'FMMonth FMDD, YYYY');
        exception when others then
            v_date := to_char(r.current_period_end at time zone 'UTC',
                              'FMMonth FMDD, YYYY');
        end;

        if v_kind = 'renewal' then
            v_body := 'Your Mavly ' || v_plan || ' subscription is scheduled to renew on '
                || v_date || '. Please review your subscription before that date.';
        elsif r.status = 'cancelled' then
            v_body := 'Your Mavly ' || v_plan || ' subscription is cancelled. '
                || 'Your access ends on ' || v_date
                || '. Please review your subscription before that date.';
        else
            v_body := 'Your Mavly ' || v_plan || ' subscription is scheduled to expire on '
                || v_date || '. Please review your subscription before that date.';
        end if;

        v_reminder_id := null;
        v_notification_id := null;
        v_outbox_id := null;

        insert into public.mavly_subscription_reminders (
            user_id, provider_subscription_id, plan, billing_cycle,
            period_end, reminder_kind, scheduled_for
        ) values (
            r.mavly_user_id, r.provider_subscription_id, v_plan, r.billing_cycle,
            r.current_period_end, v_kind, r.current_period_end - interval '7 days'
        )
        on conflict (provider_subscription_id, period_end) do nothing
        returning id into v_reminder_id;

        if v_reminder_id is null then
            continue;
        end if;

        insert into public.mavly_notifications (
            user_id, type, title, body, link, dedupe_key, metadata
        ) values (
            r.mavly_user_id, 'subscription_reminder', 'Subscription reminder',
            v_body, '/dashboard/settings/billing',
            'subscription-reminder:' || r.provider_subscription_id || ':' ||
                r.current_period_end::text,
            jsonb_build_object(
                'subscriptionId', r.provider_subscription_id,
                'plan', v_plan,
                'billingCycle', r.billing_cycle,
                'periodEnd', r.current_period_end,
                'kind', v_kind
            )
        )
        on conflict (dedupe_key) do nothing
        returning id into v_notification_id;

        if v_notification_id is not null then
            update public.mavly_subscription_reminders
               set notification_id = v_notification_id
             where id = v_reminder_id;

            if r.user_email is not null and length(trim(r.user_email)) > 0 then
                insert into public.mavly_notification_outbox (
                    user_id, notification_id, to_email, subject, body, status, metadata
                ) values (
                    r.mavly_user_id, v_notification_id, r.user_email,
                    'Mavly subscription reminder', v_body, 'pending',
                    jsonb_build_object(
                        'subscriptionId', r.provider_subscription_id,
                        'periodEnd', r.current_period_end,
                        'plan', v_plan,
                        'billingCycle', r.billing_cycle,
                        'kind', v_kind
                    )
                )
                returning id into v_outbox_id;
            end if;
        end if;

        v_rows := v_rows || jsonb_build_array(jsonb_build_object(
            'reminderId', v_reminder_id,
            'notificationId', v_notification_id,
            'outboxId', v_outbox_id,
            'userId', r.mavly_user_id,
            'email', r.user_email,
            'plan', v_plan,
            'billingCycle', r.billing_cycle,
            'periodEnd', r.current_period_end,
            'kind', v_kind,
            'title', 'Subscription reminder',
            'body', v_body,
            'link', '/dashboard/settings/billing'
        ));
        v_count := v_count + 1;
    end loop;

    return jsonb_build_object('ok', true, 'count', v_count, 'reminders', v_rows);
end;
$$;

revoke all on function public.subscription_reminders_dispatch_due(integer)
    from public, anon, authenticated;
grant execute on function public.subscription_reminders_dispatch_due(integer)
    to service_role;

create or replace function public.mavly_notification_outbox_claim(
    p_limit integer default 50
)
returns setof public.mavly_notification_outbox
language plpgsql
security definer
set search_path = ''
as $$
declare
    r public.mavly_notification_outbox;
    v_row public.mavly_notification_outbox;
    v_limit integer := greatest(1, least(coalesce(p_limit, 50), 200));
begin
    for r in
        select *
          from public.mavly_notification_outbox
         where status = 'pending'
           and attempts < 5
         order by created_at asc
         limit v_limit
         for update skip locked
    loop
        update public.mavly_notification_outbox
           set status = 'sending',
               attempts = attempts + 1,
               last_attempt_at = now(),
               updated_at = now()
         where id = r.id
         returning * into v_row;
        return next v_row;
    end loop;
    return;
end;
$$;

revoke all on function public.mavly_notification_outbox_claim(integer)
    from public, anon, authenticated;
grant execute on function public.mavly_notification_outbox_claim(integer)
    to service_role;

create or replace function public.mavly_notification_outbox_finish(
    p_id uuid,
    p_status text,
    p_error text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.mavly_notification_outbox;
begin
    if p_status not in ('pending', 'sent', 'failed', 'skipped_no_provider', 'superseded') then
        raise exception 'invalid outbox status' using errcode = '22023';
    end if;

    update public.mavly_notification_outbox
       set status = p_status,
           last_error = case when p_error is null then last_error else left(p_error, 500) end,
           sent_at = case when p_status = 'sent' then now() else sent_at end,
           updated_at = now()
     where id = p_id
     returning * into v_row;

    if v_row.id is null then
        return jsonb_build_object('ok', false, 'error', 'OUTBOX_NOT_FOUND');
    end if;
    return jsonb_build_object('ok', true, 'outbox', to_jsonb(v_row));
end;
$$;

revoke all on function public.mavly_notification_outbox_finish(uuid, text, text)
    from public, anon, authenticated;
grant execute on function public.mavly_notification_outbox_finish(uuid, text, text)
    to service_role;

commit;
