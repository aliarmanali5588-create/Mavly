-- 034_checkout_lifecycle_repair.sql
-- Expand mavly_checkout_sessions status constraint to include explicit lifecycle states:
-- pending, processing, abandoned, succeeded, failed, cancelled, canceled, expired, created, completed, requires_payment_action.

do $$
begin
    if to_regclass('public.mavly_checkout_sessions') is not null then
        alter table public.mavly_checkout_sessions
            drop constraint if exists mavly_checkout_sessions_status_check;

        alter table public.mavly_checkout_sessions
            add constraint mavly_checkout_sessions_status_check
            check (status in (
                'pending',
                'processing',
                'abandoned',
                'succeeded',
                'failed',
                'cancelled',
                'canceled',
                'expired',
                'created',
                'completed',
                'requires_payment_action'
            ));
    end if;
end $$;
