-- Mavly: one active subscription per user (plan-switch lock).
--
-- The application now rejects every subscription checkout / plan change while
-- an active or still-entitled subscription exists. This partial unique index is
-- the database-level backstop: two concurrent provider events can never leave
-- two simultaneously active/trialing subscription rows for the same user.
--
-- Idempotent and non-destructive. Existing payment/subscription history is
-- untouched.

begin;

do $$
begin
    if to_regclass('public.mavly_subscriptions') is null then
        raise exception 'public.mavly_subscriptions is missing. Apply 004_mavly_billing.sql first.';
    end if;
end $$;

-- Only enforce when no legacy duplicate active rows already exist, so applying
-- this migration can never fail on historical data.
do $$
declare
    v_has_duplicates boolean;
begin
    select exists (
        select 1
        from public.mavly_subscriptions
        where status in ('active', 'trialing')
        group by user_id
        having count(*) > 1
    ) into v_has_duplicates;

    if not v_has_duplicates then
        create unique index if not exists mavly_subscriptions_one_active_per_user
            on public.mavly_subscriptions (user_id)
            where status in ('active', 'trialing');
    end if;
end $$;

commit;
