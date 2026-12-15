-- Mavly: verified Dodo refund ledger and payment refund state.
--
-- Apply after 022_billing_fulfillment_repair.sql (and 006_admin_payments.sql,
-- which creates public.mavly_payment_refunds). This migration is idempotent
-- and safe to re-run.
--
-- Why this exists
-- ---------------
-- The webhook receiver recorded `refund.succeeded` / `refund.failed` events
-- but nothing applied them to the billing ledger. The refunds table and the
-- payment refund columns existed, and the admin payment view expected them,
-- but no server path ever wrote them. This adds one atomic RPC that:
--   * stores each provider refund exactly once (unique refund id);
--   * never regresses a terminal refund status on a delayed delivery;
--   * recomputes the payment's refund total from succeeded refund rows;
--   * moves the payment to refunded / partially_refunded when appropriate.
--
-- It does not change prices, plans, product ids or credit quantities.

begin;

do $$
begin
    if to_regclass('public.mavly_payments') is null then
        raise exception
            'public.mavly_payments is missing. Apply 004_mavly_billing.sql first.';
    end if;
    if to_regclass('public.mavly_payment_refunds') is null then
        raise exception
            'public.mavly_payment_refunds is missing. Apply 006_admin_payments.sql first.';
    end if;
end $$;

create or replace function public.record_provider_refund(
    p_provider text,
    p_provider_refund_id text,
    p_provider_payment_id text,
    p_amount_minor bigint,
    p_currency text,
    p_status text,
    p_reason text,
    p_provider_created_at timestamptz,
    p_processed_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_provider text := coalesce(nullif(trim(p_provider), ''), 'dodo');
    v_payment public.mavly_payments;
    v_refund public.mavly_payment_refunds;
    v_refunded_total bigint := 0;
    v_full_refund boolean := false;
    v_currency text;
begin
    if p_provider_refund_id is null or length(trim(p_provider_refund_id)) = 0 then
        raise exception 'a provider refund id is required' using errcode = '22004';
    end if;
    if p_provider_payment_id is null or length(trim(p_provider_payment_id)) = 0 then
        raise exception 'a provider payment id is required' using errcode = '22004';
    end if;
    if p_amount_minor is null or p_amount_minor <= 0 then
        raise exception 'a refund amount must be positive' using errcode = '22023';
    end if;
    if p_status not in ('requested', 'pending', 'processed', 'succeeded', 'failed', 'cancelled') then
        raise exception 'unsupported refund status %', p_status using errcode = '22023';
    end if;

    -- Out-of-order safety: a refund can only be applied after its payment
    -- exists in the ledger. Raising keeps the verified event open so the
    -- retry sweep applies it once the payment event has been recorded.
    select * into v_payment
      from public.mavly_payments
     where provider_payment_id = p_provider_payment_id
     for update;
    if not found then
        raise exception 'payment % is not recorded yet', p_provider_payment_id
            using errcode = 'P0002';
    end if;

    v_currency := case
        when upper(coalesce(p_currency, '')) in ('USD', 'INR')
            then upper(p_currency)
        else v_payment.currency
    end;

    insert into public.mavly_payment_refunds as r (
        payment_id, provider, provider_refund_id, amount_minor, currency,
        status, reason, provider_created_at, processed_at, updated_at
    ) values (
        v_payment.id,
        v_provider,
        p_provider_refund_id,
        least(p_amount_minor, greatest(v_payment.amount_minor, p_amount_minor)),
        v_currency,
        p_status,
        p_reason,
        p_provider_created_at,
        case when p_status in ('succeeded', 'processed', 'failed', 'cancelled')
            then coalesce(p_processed_at, now()) else null end,
        now()
    )
    on conflict (provider, provider_refund_id) do update
        set payment_id = r.payment_id,
            amount_minor = r.amount_minor,
            currency = coalesce(r.currency, excluded.currency),
            status = case
                when r.status in ('succeeded', 'processed') then r.status
                when excluded.status in ('succeeded', 'processed') then excluded.status
                when r.status in ('failed', 'cancelled') then r.status
                else coalesce(excluded.status, r.status)
            end,
            reason = coalesce(r.reason, excluded.reason),
            provider_created_at =
                coalesce(r.provider_created_at, excluded.provider_created_at),
            processed_at = coalesce(r.processed_at, excluded.processed_at),
            updated_at = now()
    returning * into v_refund;

    select coalesce(sum(r.amount_minor), 0)
      into v_refunded_total
      from public.mavly_payment_refunds r
     where r.payment_id = v_payment.id
       and r.status in ('succeeded', 'processed');

    v_refunded_total := least(v_refunded_total, v_payment.amount_minor);
    v_full_refund :=
        v_payment.amount_minor > 0 and v_refunded_total >= v_payment.amount_minor;

    update public.mavly_payments p
       set refund_amount_minor = v_refunded_total,
           refund_status = case
               when v_refunded_total > 0 then 'processed'
               else p.refund_status
           end,
           status = case
               when v_full_refund then 'refunded'
               when v_refunded_total > 0 then 'partially_refunded'
               else p.status
           end,
           refunded_at = case
               when v_full_refund then coalesce(p.refunded_at, now())
               else p.refunded_at
           end,
           updated_at = now()
     where p.id = v_payment.id;

    return jsonb_build_object(
        'ok', true,
        'paymentId', v_payment.provider_payment_id,
        'paymentRowId', v_payment.id,
        'userId', v_payment.user_id,
        'plan', v_payment.plan,
        'amountMinor', v_payment.amount_minor,
        'currency', v_currency,
        'refundId', v_refund.provider_refund_id,
        'refundAmountMinor', v_refund.amount_minor,
        'refundStatus', v_refund.status,
        'refundedAmountMinor', v_refunded_total,
        'fullRefund', v_full_refund
    );
end;
$$;

revoke all on function public.record_provider_refund(
    text, text, text, bigint, text, text, text, timestamptz, timestamptz
) from public, anon, authenticated;
grant execute on function public.record_provider_refund(
    text, text, text, bigint, text, text, text, timestamptz, timestamptz
) to service_role;

commit;
