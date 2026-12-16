-- Mavly: Repair Dodo post-payment entitlement and subscription sync.
--
-- Root cause addressed:
--   011_dodo_billing.sql created public.apply_billing_entitlement with 10 parameters.
--   025_credit_exhaustion_lifecycle.sql created public.apply_billing_entitlement with
--   11 parameters (adding `p_event_at timestamptz default null`) WITHOUT dropping the
--   10-parameter overload. Any call supplying the original 10 named parameters
--   failed in Postgres/PostgREST with SQLSTATE 42725 ("function is not unique"),
--   leaving `mavly_subscriptions` updated while `mavly_billing_entitlements` and
--   subscription credit allocation remained stuck on the previous plan (e.g. Starter).
--
-- Safe to run repeatedly and idempotent. Never mutates user balances or payment ledgers.

begin;

alter table public.mavly_billing_entitlements
    add column if not exists last_provider_event_at timestamptz;
alter table public.mavly_billing_entitlements
    add column if not exists subscription_started_at timestamptz;
alter table public.mavly_billing_entitlements
    add column if not exists next_credit_allocation_at timestamptz;

-- Drop the legacy 10-argument overload from 011_dodo_billing.sql so
-- `apply_billing_entitlement` resolves uniquely whether `p_event_at` is passed or omitted.
drop function if exists public.apply_billing_entitlement(
    uuid, text, text, text, text, text, text, timestamptz, timestamptz, boolean
);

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
        last_provider_event_at, subscription_started_at,
        next_credit_allocation_at, updated_at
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
        p_event_at,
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

revoke all on function public.apply_billing_entitlement(
    uuid, text, text, text, text, text, text, timestamptz, timestamptz, boolean, timestamptz
) from public, anon, authenticated;
grant execute on function public.apply_billing_entitlement(
    uuid, text, text, text, text, text, text, timestamptz, timestamptz, boolean, timestamptz
) to service_role;

commit;
