# Generation billing completion — task checklist

Audit performed against the repository at commit `5a59d0c` (clean tree).

## Phase 1 — audit (done)

- [x] Credit ledger: `user_credit_accounts`, `credit_transactions`,
      `credit_usage_events`, `totalum_credit_reconciliation` (migrations 013–017).
- [x] Reservation / settlement / release RPCs (`credit_engine_reserve`,
      `credit_engine_settle`, `credit_engine_release`).
- [x] Admin-plan bucket (`admin_plan_credits`) and monthly allowance sync.
- [x] Dodo grants, purchased credits, referral rewards (purchased bucket).
- [x] Totalum submission paths (`/projects/launch`, `/projects/:id/agent/start`).
- [x] Status / progress / history / SSE paths and `agentBridge`.
- [x] Fixed-action billing (deploy, domain, export).
- [x] Existing tests and `tsc` baseline.

### Gaps found

1. No Totalum upstream account preflight before generation.
2. No concurrency-safe upstream budget tracker.
3. No persistent generation-operation state machine.
4. A retried `agent/start` could submit a second Totalum run: the reservation
   was idempotent, the Totalum submission was not.
5. A launch/start without a `runId` released the reservation even though usage
   may still exist.
6. Missing `creditsSpent` stayed silently pending with no reconciler and no
   admin queue.
7. Billing disabled ⇒ generation ran unmetered.
8. Fixed reservation of 10 credits was treated as the maximum exposure.
9. `credit_engine_reserve` did not include `admin_plan_credits` in its source
   split, though `total_available_credits` did include it. Resolved: the
   reservation holds against `total_available_credits` and the authoritative
   split in `credit_engine_settle` (017) charges subscription → admin plan →
   purchased, so no held credit can be stranded by the split.

## Phase 2–18 — implementation (this change)

- [x] 018 migration: generation operations, upstream state/reservations,
      atomic settle/release wrappers, admin views.
- [x] Upstream preflight + shared-budget tracker (`upstreamBudget.ts`).
- [x] Persistent idempotent submission (`generationBilling.ts`).
- [x] Authority-based usage settlement + release-on-verified-zero.
- [x] Reconciler for pending/unknown/overrun operations.
- [x] Router integration for launch and follow-up generation.
- [x] Admin monitoring endpoints (upstream health, unresolved runs, overruns).
- [x] UI: client operation id, referral credit display, error states.
- [x] Tests: conversion, reservation, idempotency, upstream budget, SQL state.
- [ ] Live controlled test — requires approved conversion rate (not provided).

Tests added in this change:

- `scripts/generation-billing.test.ts` — orchestration: disabled engine blocks,
  unapproved rate blocks, overrun blocks, exactly-one claim, replay without a
  second Totalum call.
- `scripts/generation-billing-sql.test.ts` — executes migrations
  `013` + `017` + `018` in PGlite in production order: idempotent operation
  creation, upstream state unknown fails
  closed, one submission claim, authoritative settlement exactly once,
  missing usage stays pending, verified zero releases, the
  subscription → admin plan → purchased split, overrun flagged and
  blocked then cleared by an admin without charging.
- `scripts/credit-engine.test.ts` — new config tests for the upstream floor,
  unmetered escape hatch, optional authorization ceiling and derived upstream
  reservation.

## Activation gates (unchanged, now also gating generation)

- `CREDIT_ENGINE_ENABLED=true`
- `MAVLY_CREDIT_CONVERSION_APPROVED=true`
- `MAVLY_CREDIT_CONVERSION_RATE=<approved>`
- `TOTALUM_MIN_AVAILABLE_CREDITS=<approved floor>`
- `TOTALUM_UPSTREAM_SAFETY_BUFFER=<approved buffer>`
- `MAVLY_GENERATION_MAX_AUTHORIZED_CREDITS=<approved per-run exposure>`
- Migration `018_generation_billing.sql` applied with grants.

`MAVLY_GENERATION_UNMETERED_ALLOWED` must stay `false` in production: it is the
only way generation can run while billing is disabled, and it exists for local
development only.
