# Verified Totalum usage settlement and centralized preview resolver

## Credit rule

`Mavly charge = verified Totalum credits × TOTALUM_TO_MAVLY_CREDIT_MULTIPLIER`

- `TOTALUM_TO_MAVLY_CREDIT_MULTIPLIER` is server-side only. It must be a
  positive decimal. Initial production value: `2`.
- The value is validated at startup. An invalid value disables the credit
  engine (no fallback multiplier).
- The verified source is `creditsSpent` from the Totalum run status/progress
  API, bound to the generation operation and Totalum run id.
- Cost/margin (Credit Engine V2) is internal reporting only and is not used to
  calculate the customer charge.
- A reservation is a temporary hold. It never caps the final charge.

## Insufficient balance

When the verified charge exceeds available credits:

- The wallet is charged only up to the available balance (never negative).
- The full verified usage, full calculated charge, charged amount and
  outstanding remainder are recorded in `generation_operations` and the
  immutable `generation_usage_verifications` row.
- State becomes `reconciliation_required` and `unbilled_credits` holds the
  outstanding amount, so `generation_overrun_pending` blocks new paid
  generations until an admin resolves it.
- No automatic recharge or waiver is applied.

## Migration

Apply `supabase/migrations/039_verified_usage_settlement.sql` after `018` (and
after any later applied migrations). It is additive. Rollback:
`supabase/rollbacks/039_verified_usage_settlement.rollback.sql` (then re-apply
the `credit_engine_settle_generation` block from `018`).

## Preview resolution

`server/preview/previewResolver.ts` is the single resolver:

- Accepts only HTTPS URLs on `*.totalum-project.com`.
- Uses the stored `totalum_projects.preview_url` when valid.
- If the stored URL is missing or invalid, reads the live Totalum project and
  refreshes only `preview_url` (no regeneration, no artifact changes).
- Preserves a preview base path in the signed preview token (`bp`).
- The signed proxy rejects upstream redirects to unapproved origins and keeps
  `Invalid preview path.` only for real invalid paths.

## Production environment

Required before enabling the new billing path:

- `CREDIT_ENGINE_ENABLED=true`
- `MAVLY_CREDIT_CONVERSION_APPROVED=true`
- `TOTALUM_TO_MAVLY_CREDIT_MULTIPLIER=2`
- Existing upstream preflight variables (`TOTALUM_MIN_AVAILABLE_CREDITS`,
  `TOTALUM_UPSTREAM_SAFETY_BUFFER`, `TOTALUM_PREFLIGHT_ENABLED`)
- `HMAC_SECRET`, `SUPABASE_*`, `TOTALUM_API_KEY`

## Staged rollout

1. Apply migration `039`.
2. Deploy code with `CREDIT_ENGINE_ENABLED=false` (no billing change yet).
3. Verify the existing project preview in the workspace.
4. Set `TOTALUM_TO_MAVLY_CREDIT_MULTIPLIER=2` (and keep/remove the legacy
   `MAVLY_CREDIT_CONVERSION_RATE`; the multiplier wins when both are set).
5. Enable billing and monitor reconciliation records.
