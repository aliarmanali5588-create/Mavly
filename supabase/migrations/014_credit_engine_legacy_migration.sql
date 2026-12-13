-- Mavly: one-time migration of legacy pack balances into the credit ledger.
--
-- The previous credit-pack system kept a cached total in
-- public.mavly_credit_balances. Those credits were all purchased (recharge)
-- credits, so they map to the ledger's purchased balance.
--
-- This migration is additive and does not drop or rewrite the old table. It
-- records each migrated user exactly once, so re-running it cannot duplicate
-- or lose credits. Apply after 013_credit_engine.sql.
--
-- Run after applying, as a privileged user:
--   select public.credit_engine_migrate_legacy_balances();

begin;

create table if not exists public.credit_legacy_migrations (
    user_id uuid primary key references auth.users (id) on delete cascade,
    legacy_balance numeric(24, 8) not null check (legacy_balance >= 0),
    migrated_credits numeric(24, 8) not null check (migrated_credits >= 0),
    ledger_key text not null unique,
    migrated_at timestamptz not null default now()
);

alter table public.credit_legacy_migrations enable row level security;
revoke all on table public.credit_legacy_migrations from public, anon, authenticated;
grant all on table public.credit_legacy_migrations to service_role;

create or replace function public.credit_engine_migrate_legacy_balances()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row record;
    v_migrated integer := 0;
    v_skipped integer := 0;
    v_credits numeric(24, 8);
    v_key text;
begin
    if to_regclass('public.mavly_credit_balances') is null then
        return jsonb_build_object(
            'ok', true, 'migrated', 0, 'skipped', 0,
            'reason', 'legacy table does not exist'
        );
    end if;

    for v_row in
        select b.mavly_user_id, b.balance
          from public.mavly_credit_balances b
         where b.balance > 0
         order by b.mavly_user_id
    loop
        -- One stable key per user: a second run cannot grant again.
        v_key := 'migrate:legacy-balance:' || v_row.mavly_user_id::text;

        if exists (
            select 1 from public.credit_legacy_migrations m
             where m.user_id = v_row.mavly_user_id
        ) then
            v_skipped := v_skipped + 1;
            continue;
        end if;

        v_credits := v_row.balance::numeric(24, 8);

        perform public.credit_engine_grant(
            v_row.mavly_user_id,
            'purchased',
            v_credits,
            v_key,
            'Migrated purchased credits from the legacy balance',
            jsonb_build_object(
                'source', 'mavly_credit_balances',
                'legacyBalance', v_credits
            )
        );

        insert into public.credit_legacy_migrations (
            user_id, legacy_balance, migrated_credits, ledger_key
        ) values (
            v_row.mavly_user_id, v_credits, v_credits, v_key
        )
        on conflict (user_id) do nothing;

        v_migrated := v_migrated + 1;
    end loop;

    return jsonb_build_object(
        'ok', true, 'migrated', v_migrated, 'skipped', v_skipped
    );
end;
$$;

revoke all on function public.credit_engine_migrate_legacy_balances()
from public, anon, authenticated;
grant execute on function public.credit_engine_migrate_legacy_balances()
to service_role;

commit;
