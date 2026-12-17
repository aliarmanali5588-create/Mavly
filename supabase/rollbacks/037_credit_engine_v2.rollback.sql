-- Rollback for migration 037_credit_engine_v2.sql.
--
-- This drops ONLY the internal Credit Engine V2 accounting objects added by
-- 037. It does not touch existing credit balances, credit_transactions,
-- generation_operations, payments, subscriptions, plans or pricing.
--
-- WARNING: running this deletes internal V2 cost/revenue/margin/reconciliation
-- audit rows. Export them first if reconciliation is still open.

begin;

drop function if exists public.admin_pending_reservations(integer);
drop function if exists public.credit_pending_reservations(uuid);
-- Drop dependent triggers first (CASCADE would also work but be explicit)
drop trigger if exists trg_credit_task_costs_touch on public.credit_task_costs;
drop trigger if exists trg_credit_revenue_lots_touch on public.credit_revenue_lots;
drop trigger if exists trg_credit_engine_config_touch on public.credit_engine_config;

drop function if exists public.credit_v2_touch_updated_at();
-- Drop dependent triggers first
drop trigger if exists trg_credit_cost_events_immutable on public.credit_cost_events;
drop trigger if exists trg_credit_margin_snapshots_immutable on public.credit_margin_snapshots;
drop trigger if exists trg_credit_cost_allocations_immutable on public.credit_cost_allocations;

drop function if exists public.prevent_credit_v2_financial_mutation();



drop table if exists public.credit_reconciliation;
drop table if exists public.credit_cost_allocations;
drop table if exists public.credit_margin_snapshots;
drop table if exists public.credit_revenue_lots;
drop table if exists public.credit_task_costs;
drop table if exists public.credit_cost_events;
drop table if exists public.credit_engine_config;

commit;
