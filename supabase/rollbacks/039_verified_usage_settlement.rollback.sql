-- Rollback for 039_verified_usage_settlement.sql.
-- Restores the 018 settlement wrapper and removes only the additive 039 objects.
-- Ledger rows and wallet balances are untouched.

begin;

drop table if exists public.generation_usage_verifications;

alter table public.generation_operations
    drop constraint if exists generation_operations_outstanding_non_negative;
alter table public.generation_operations
    drop constraint if exists generation_operations_verification_status_check;
alter table public.generation_operations
    drop column if exists calculated_mavly_credits,
    drop column if exists outstanding_credits,
    drop column if exists usage_multiplier,
    drop column if exists usage_verified_at,
    drop column if exists totalum_usage_source,
    drop column if exists verification_status;

-- Re-apply the 018 settlement function definition from
-- supabase/migrations/018_generation_billing.sql when rolling back
-- (run the migration file or copy its credit_engine_settle_generation block).

commit;
