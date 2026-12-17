# Mavly — Protected Production Systems Inventory & Policy
**Document Reference:** `docs/architecture/PROTECTED_SYSTEMS.md`  
**Status:** ACTIVE & ENFORCED  
**Security & Architecture Classification:** CRITICAL PRODUCTION LOCK  
**Phase:** Phase 0 — Production Freeze & Migration Boundaries  
**Target Platform:** Mavly AI Website Builder  

---

## 1. Executive Summary & Purpose

This document establishes the authoritative, enforceable inventory of all protected production systems within the Mavly codebase.

Before initiating any customer website infrastructure migration to Totalum or removing legacy integrations (such as customer Vercel or GitHub links), strict protection boundaries must be observed. Under no circumstances may any protected system be refactored, replaced, migrated, bypassed, or compromised.

---

## 2. System A: Dodo Payments (Absolute Lock)

### 2.1 Overview & System Description
Dodo Payments is the sole, authoritative, active payment processing and billing infrastructure in production. It manages subscriptions, prorated plan upgrades/downgrades, one-time credit pack purchases, portal management, and automated webhook-based fulfillment and recovery.

### 2.2 Protected Files
- `server/payments/dodoClient.ts`
- `server/payments/dodoWebhooks.ts`
- `server/payments/billingService.ts`
- `server/payments/creditPacks.ts`
- `server/payments/plans.ts`
- `server/payments/previewStore.ts`
- `server/payments/providers.ts`
- `server/payments/subscriptionLock.ts`
- `server/payments/paymentsRepository.ts`
- `server/routes/billingRouter.ts`
- `server/webhookSignature.ts`
- `src/components/billing/MavlyCheckoutProvider.tsx`
- `src/components/billing/CreditPurchaseResumeBanner.tsx`
- `src/components/billing/CreditPacksSection.tsx`
- `src/components/billing/CreditExhaustionModal.tsx`
- `src/components/dashboard/settings/SettingsBillingPage.tsx`
- `src/components/dashboard/settings/SettingsInvoicesPage.tsx`
- `src/services/billingApi.ts`
- `src/lib/creditPurchaseContext.ts`
- `src/lib/currency.ts`
- `scripts/dodo-billing-routes.test.ts`
- `scripts/dodo-post-payment-sync.test.ts`
- `scripts/dodo-product-id-env.test.ts`
- `scripts/dodo-proration-preview.test.ts`
- `scripts/dodo-reconstruction.test.ts`
- `scripts/dodo-webhook-recovery.test.ts`
- `scripts/dodo-webhook-signature.test.ts`
- `scripts/billing-fulfillment.test.ts`
- `scripts/billing-fulfillment-sql.test.ts`
- `scripts/plan-switch-route.test.ts`
- `scripts/plan-switching-and-credits.test.ts`
- `scripts/subscription-lock-policy.test.ts`

### 2.3 Related API Routes
- `POST /api/billing/checkout` — Creates a Dodo checkout session for subscription plans.
- `POST /api/billing/credits/checkout` — Creates a Dodo checkout session for credit packs.
- `POST /api/billing/webhook` — Receives and verifies Dodo webhook payloads (HMAC signed over raw body).
- `POST /api/billing/portal` — Generates customer billing portal access URL.
- `POST /api/billing/cancel` — Initiates subscription cancellation at current period end.
- `POST /api/billing/change-plan` — Executes prorated plan change or billing cycle switch.
- `POST /api/billing/change-plan/preview` — Previews immediate proration diffs and credit balance adjustments.
- `GET /api/billing/plans` — Returns official subscription plan catalog and prices.
- `GET /api/billing/subscription` — Retrieves authenticated user's current subscription status and period end.
- `GET /api/billing/invoices` — Retrieves customer invoices and payment history.
- `GET /api/billing/credits` — Retrieves current wallet balance and credit breakdown.
- `GET /api/billing/credit-packs` — Returns available one-time credit pack tiers.

### 2.4 Related Database Tables
- `public.mavly_payments` — Ledger of every payment event, status, amount, and provider payment ID.
- `public.mavly_subscriptions` — User subscription records, current plan, status, and period timestamps.
- `public.mavly_billing_entitlements` — Authoritative per-user active entitlement record.
- `public.mavly_payment_provider_events` — Idempotency ledger storing every received provider webhook.
- `public.mavly_invoices` — Historic invoice records and downloadable receipts.
- `public.mavly_credit_pack_purchases` — Ledger of one-time pack purchases and granted credits.
- `public.mavly_plan_change_previews` — Proration preview records.

### 2.5 Related Database RPCs
- `public.apply_billing_entitlement` — Atomically activates plan entitlement and grants monthly plan credits.
- `public.record_payment_event` — Records raw webhook event idempotently before processing.
- `public.record_provider_refund` — Reconciles refunds and adjusts credit balances safely.
- `public.reconcile_subscription_state` — Reconciles out-of-order webhook events and periodic sweeps.
- `public.cancel_billing_subscription` — Marks subscription scheduled for cancellation without dropping access early.
- `public.fulfill_credit_pack_purchase` — Grants purchased credits to user wallet.

### 2.6 Related Environment Variables
- `DODO_PAYMENTS_API_KEY` — Private API key (test or live).
- `DODO_PAYMENTS_WEBHOOK_KEY` (or `DODO_PAYMENTS_WEBHOOK_SECRET`) — Webhook signing secret (`whsec_...`).
- `DODO_PAYMENTS_ENVIRONMENT` — `test_mode` or `live_mode`.
- `DODO_PAYMENTS_SUCCESS_URL` — Post-checkout redirect URL.
- `DODO_PAYMENTS_CANCEL_URL` — Checkout abandonment redirect URL.
- `DODO_STARTER_PRODUCT_ID` (`pdt_...`)
- `DODO_STARTER_YEARLY_PRODUCT_ID` (`pdt_...`)
- `DODO_PRO_PRODUCT_ID` (`pdt_...`)
- `DODO_PRO_YEARLY_PRODUCT_ID` (`pdt_...`)
- `DODO_AGENCY_PRODUCT_ID` (`pdt_...`)
- `DODO_AGENCY_YEARLY_PRODUCT_ID` (`pdt_...`)
- `DODO_CREDIT_MINI_PRODUCT_ID` (`pdt_...`)
- `DODO_CREDIT_BASIC_PRODUCT_ID` (`pdt_...`)
- `DODO_CREDIT_GROWTH_PRODUCT_ID` (`pdt_...`)
- `DODO_CREDIT_PRO_PRODUCT_ID` (`pdt_...`)
- `DODO_CREDIT_BUSINESS_PRODUCT_ID` (`pdt_...`)
- `DODO_CREDIT_ENTERPRISE_PRODUCT_ID` (`pdt_...`)

### 2.7 Protected Frontend Components
- `src/components/billing/MavlyCheckoutProvider.tsx` — Checkout modal and context provider.
- `src/components/billing/CreditPurchaseResumeBanner.tsx` — Resumes pending operations after purchase.
- `src/components/billing/CreditPacksSection.tsx` — Credit pack purchase drawer and card selection.
- `src/components/billing/CreditExhaustionModal.tsx` — Modal prompted when credits are exhausted.
- `src/components/dashboard/settings/SettingsBillingPage.tsx` — Plan management, change plan, cancel, portal.
- `src/components/dashboard/settings/SettingsInvoicesPage.tsx` — Invoice history and download receipts.

### 2.8 System Dependencies
- Requires `auth.users` for user identification (`sub` claim).
- Calls `CreditEngine` (`server/credits/creditEngine.ts`) for credit grants on fulfillment.
- Integrates with `Referrals` service (`server/referrals/service.ts`) for attribution on initial paid plan.

### 2.9 Allowed Operations
- Running read-only automated regression tests (`npm run test:billing-routes`, etc.).
- Reading public plan and pack information through established APIs.
- Querying user subscription status in user context.

### 2.10 Prohibited Operations
- Modifying any payment client logic, signing verification, or webhook handling.
- Changing product IDs, plan mappings, price values, or credit quantities.
- Replacing Dodo Payments with any other payment provider (e.g. Razorpay, Stripe, Paddle).
- Triggering real production payment charges or issuing fake test transactions to live endpoints.
- Coupling payment logic to customer hosting infrastructure.

---

## 3. System B: Login & Authentication (Locked)

### 3.1 Overview & System Description
Mavly uses Supabase Auth for user authentication (email/password, OAuth with Google, password resets, and session tokens). The platform boundary ensures that user accounts remain platform-owned and strictly separate from any hosting provider or customer-generated code.

### 3.2 Protected Files
- `src/components/LoginPage.tsx`
- `src/components/auth/AuthCallbackPage.tsx`
- `src/components/auth/SuspendedAccountPage.tsx`
- `src/context/AuthContext.tsx`
- `src/context/AccountStatusContext.tsx`
- `src/lib/authOAuth.ts`
- `src/lib/supabaseClient.ts`
- `server/adminAuth.ts`
- `server/accountStatus.ts`
- `server/supabaseAdmin.ts`
- `server/routes/accountRouter.ts`
- `src/services/accountApi.ts`
- `scripts/auth-callback.test.ts`
- `scripts/auth-routing.test.ts`
- `scripts/ip-device-security-removal.test.ts`

### 3.3 Related API Routes
- `GET /api/account/status` — Returns account standing (active, suspended, verification state).
- `GET /api/account/profile` — Retrieves user profile, username, avatar metadata.
- `PATCH /api/account/profile` — Updates user profile preferences.
- `POST /api/account/avatar/upload` — Direct upload of user avatar image (bounded to 5MB).
- `GET /api/account/avatar/catalog` — Returns built-in curated avatar catalog.
- `POST /api/account/avatar/select` — Sets active avatar from catalog.

### 3.4 Related Database Tables
- `auth.users` — Supabase managed authentication records (ID, email, encrypted password, metadata).
- `public.user_profiles` — Profile data, avatar URL, full name, username.
- `public.account_suspensions` — Security suspension records and reasons.
- `public.admin_allowlist` — Security table identifying platform administrators.

### 3.5 Related Database RPCs
- `public.is_admin_user` — Verifies administrator privilege via `admin_allowlist`.
- `public.check_account_status` — Validates non-suspension and session health.

### 3.6 Related Environment Variables
- `SUPABASE_URL` / `VITE_SUPABASE_URL` — Supabase project URL.
- `SUPABASE_ANON_KEY` / `VITE_SUPABASE_ANON_KEY` — Client-safe anonymous API key.
- `SUPABASE_SERVICE_ROLE_KEY` — Server-side privileged key (strictly server-only).
- `SUPABASE_AUTH_HOOK_SECRET` — Webhook authentication secret.
- `HMAC_SECRET` — Server-side cryptographic HMAC secret for ownership verification.

### 3.7 Protected Frontend Components
- `src/components/LoginPage.tsx` — Login / Signup / Forgot password tabbed authentication card.
- `src/components/auth/AuthCallbackPage.tsx` — Handles OAuth redirects and token exchange.
- `src/components/auth/SuspendedAccountPage.tsx` — Screen displayed when account is under review.
- `src/context/AuthContext.tsx` — React authentication state provider.
- `src/context/AccountStatusContext.tsx` — React account standing and restriction provider.

### 3.8 System Dependencies
- Supplies user ID context (`req.user.id`) to billing, credits, workspace, and dashboard routes.
- Required by `server/adminAuth.ts` to enforce admin-only boundaries.

### 3.9 Allowed Operations
- Verifying valid JWTs presented in `Authorization: Bearer <token>` headers.
- Querying user session state and profile records.
- Running automated mock-auth test suites (`scripts/auth-callback.test.ts`, etc.).

### 3.10 Prohibited Operations
- Replacing Supabase Auth with another authentication provider or moving auth to Totalum.
- Exposing `SUPABASE_SERVICE_ROLE_KEY` to client-side code.
- Altering the login UI flow, signup requirements, or OAuth configuration.
- Removing or bypassing the authentication gate on protected routes.

---

## 4. System C: Pricing Pages & Pricing System (Locked)

### 4.1 Overview & System Description
The pricing system defines the commercial plans (Starter, Pro, Agency), monthly and yearly pricing, credit allowances, project limits, and feature entitlements. All pricing information presented to customers across the landing page, dashboard, and settings is authoritative.

### 4.2 Protected Files
- `src/components/PricingSection.tsx`
- `server/payments/plans.ts`
- `server/payments/creditPacks.ts`
- `server/entitlements/catalog.ts`
- `server/entitlements/resolver.ts`
- `server/entitlements/guards.ts`
- `server/entitlements/entitlementsService.ts`
- `server/entitlements/adminPlanAssignment.ts`
- `server/entitlements/planAssignmentService.ts`
- `server/routes/entitlementsRouter.ts`
- `server/routes/adminEntitlementsRouter.ts`
- `src/services/entitlementsApi.ts`
- `src/hooks/useEntitlements.ts`
- `src/components/workspace/workspaceEntitlements.ts`
- `scripts/entitlements.test.ts`
- `scripts/admin-plan-assignment.test.ts`
- `scripts/admin-plan-assignment-sql.test.ts`
- `scripts/workspace-entitlements.test.ts`

### 4.3 Official Plan & Credit Pack Catalog (Locked Values)
- **Starter Plan**:
  - Monthly: $19/mo (1900¢) — 100 Credits/mo — Up to 10 projects
  - Yearly: $182.40/yr (18240¢) billed annually ($15.20/mo equivalent) — 100 Credits/mo — Up to 10 projects
- **Pro Plan**:
  - Monthly: $29/mo (2900¢) — 150 Credits/mo — Up to 50 projects, Code & Database Explorer
  - Yearly: $278.40/yr (27840¢) billed annually ($23.20/mo equivalent) — 150 Credits/mo — Up to 50 projects
- **Agency Plan**:
  - Monthly: $59/mo (5900¢) — 260 Credits/mo — Up to 200 projects, Full Developer Tools
  - Yearly: $566.40/yr (56640¢) billed annually ($47.20/mo equivalent) — 260 Credits/mo — Up to 200 projects
- **One-Time Credit Packs (Non-Expiring Wallet Additions)**:
  - Mini Pack: $5.00 (500¢) — 20 Credits
  - Basic Pack: $10.00 (1000¢) — 40 Credits
  - Growth Pack: $25.00 (2500¢) — 100 Credits (Most Popular)
  - Pro Pack: $50.00 (5000¢) — 200 Credits
  - Business Pack: $95.00 (9500¢) — 400 Credits
  - Enterprise Pack: $185.00 (18500¢) — 800 Credits

### 4.4 Related API Routes
- `GET /api/entitlements` — Returns current user's active plan, features, and limits.
- `GET /api/entitlements/check` — Tests if a specific feature flag is granted.
- `GET /api/billing/plans` — Exposes the frozen plan catalog to client applications.
- `POST /api/admin/entitlements/assign` — Admin plan override route.

### 4.5 Related Database Tables
- `public.mavly_billing_entitlements` — Stores active user plan key, expiration, and status.
- `public.plan_entitlement_limits` — Stores resource limits per plan key (projects: 10, 50, 200).
- `public.admin_plan_assignments` — Audit log of manual admin plan assignments.

### 4.6 Related Database RPCs
- `public.enforce_project_limit` — Server-side atomic enforcement of maximum project counts.
- `public.resolve_user_entitlements` — Resolves effective permissions from billing state.
- `public.admin_assign_plan` — Atomically assigns administrative plan tier.

### 4.7 Allowed Operations
- Displaying existing plan features and prices in the UI.
- Gating workspace features according to resolved entitlements.
- Executing entitlements regression tests (`npm run test:entitlements`).

### 4.8 Prohibited Operations
- Changing plan names, prices, billing cycles, or monthly credit allowances.
- Altering the project limits (10 for Starter, 50 for Pro, 200 for Agency).
- Bypassing entitlement checks on the client or server.
- Creating unauthorized promotional tiers or modifying existing feature lists.

---

## 5. System D: Credit Engine & Credit System (Absolute Lock)

### 5.1 Overview & System Description
The Credit Engine is the authoritative financial and resource metering core of Mavly. It maintains the user credit wallet, reserves credits prior to long-running generation operations, reconciles actual AI and platform costs at settlement, prevents negative balances, and tracks financial gross margins (target 65%, minimum 60%, preferred 70%).

### 5.2 Protected Files
- `server/credits/creditEngine.ts`
- `server/credits/config.ts`
- `server/credits/creditMath.ts`
- `server/credits/allowances.ts`
- `server/credits/planAllowance.ts`
- `server/credits/reconciliation.ts`
- `server/credits/fixedActionBilling.ts`
- `server/credits/generationBilling.ts`
- `server/credits/generationReconciler.ts`
- `server/credits/totalumMetering.ts`
- `server/credits/upstreamBudget.ts`
- `server/credits/v2/config.ts`
- `server/credits/v2/financialEngine.ts`
- `server/credits/v2/costIntelligence.ts`
- `server/credits/v2/revenueAttribution.ts`
- `server/credits/v2/marginController.ts`
- `server/credits/v2/infrastructureAllocation.ts`
- `server/credits/v2/settlementService.ts`
- `server/credits/v2/taskAnalyzer.ts`
- `server/credits/v2/allocationHelpers.ts`
- `server/credits/v2/repository.ts`
- `server/routes/creditsRouter.ts`
- `server/routes/adminCreditsRouter.ts`
- `src/services/creditsApi.ts`
- `src/hooks/useCreditBalance.ts`
- `src/components/credits/MavlyCreditWidget.tsx`
- `src/components/dashboard/DashboardCreditsPage.tsx`
- `src/lib/generationOperation.ts`
- `scripts/credit-engine.test.ts`
- `scripts/generation-billing.test.ts`
- `scripts/generation-billing-sql.test.ts`
- `scripts/verified-usage-settlement.test.ts`
- `scripts/project-limits.test.ts`

### 5.3 Related API Routes
- `GET /api/credits/balance` — Returns user's permanent, purchased, subscription, and available credits.
- `GET /api/credits/ledger` — Returns paginated history of credit deductions, grants, and refunds.
- `POST /api/credits/reserve` — Creates an atomic reservation before starting generation.
- `POST /api/credits/settle` — Settles final usage against actual costs, releasing any excess reservation.
- `POST /api/credits/refund` — Reverses an abandoned or failed reservation.
- `GET /api/admin/credits/users/:userId/ledger` — Admin inspection of a user's credit ledger.
- `POST /api/admin/credits/grant` — Administrative credit grant.
- `GET /api/admin/credits/cost-intelligence` — Admin actual cost and margin intelligence analytics.

### 5.4 Related Database Tables
- `public.credit_ledger` (and `mavly_credit_ledger`) — Immutable log of all balance modifications.
- `public.credit_wallets` — Aggregate wallet balances (purchased, subscription, permanent).
- `public.credit_reservations` — Active in-flight generation reservation holds.
- `public.generation_operations` — Operation lifecycle, authorized credits, settled charges, run IDs.
- `public.credit_cost_events` — Immutable provider cost events with token metrics and actual USD costs.
- `public.credit_task_costs` — Aggregated cost per task category.
- `public.credit_infrastructure_allocations` — Shared infrastructure cost allocation lots.
- `public.credit_revenue_lots` — Attributed revenue per credit bucket.
- `public.credit_reconciliation` — Mismatch and reconciliation queue.
- `public.credit_engine_config` — Versioned engine configurations and approval records.

### 5.5 Related Database RPCs
- `public.deduct_user_credits` — Atomically deducts credits in waterfall order (subscription -> purchased -> permanent).
- `public.reserve_generation_credits` — Places atomic lock on user credits during AI generation.
- `public.settle_generation_credits` — Finalizes generation charge and releases unused reservation.
- `public.refund_generation_credits` — Returns reserved credits if an upstream run aborts.
- `public.grant_wallet_credits` — Adds credits to wallet with correct expiration category.

### 5.6 Related Environment Variables
- `CREDIT_ENGINE_ENABLED` — Master switch for credit engine.
- `CREDIT_ENGINE_INFRASTRUCTURE_BILLING` — Enables infrastructure usage accounting.
- `MAVLY_CREDIT_CONVERSION_APPROVED` — Safety gate confirming rate approval.
- `MAVLY_CREDIT_CONVERSION_RATE` — Authoritative credit conversion factor.
- `MAVLY_GENERATION_RESERVATION_CREDITS` — Baseline reservation amount (e.g. 5 credits).
- `MAVLY_GENERATION_MAX_AUTHORIZED_CREDITS` — Ceiling on single operation authorization.
- `MAVLY_GENERATION_UNMETERED_ALLOWED` — Strict safety check (must be false in production).
- `TOTALUM_TO_MAVLY_CREDIT_MULTIPLIER` — Conversion ratio from upstream provider to customer credits.
- `TOTALUM_MIN_AVAILABLE_CREDITS` — Minimum preflight credit threshold.
- `TOTALUM_UPSTREAM_RESERVATION_CREDITS` — Upstream reservation baseline.
- `TOTALUM_UPSTREAM_SAFETY_BUFFER` — Upstream safety margin.
- `TOTALUM_PREFLIGHT_ENABLED` — Enables balance verification prior to dispatch.

### 5.7 Allowed Operations
- Querying credit balances and transaction histories.
- Placing reservations and settling usage through established `CreditEngine` methods.
- Executing credit test suites (`npm run test:credit-engine`, `npm run test:generation-billing`, etc.).

### 5.8 Prohibited Operations
- Modifying the credit deduction waterfall or formula.
- Allowing Totalum's internal provider credit costs to directly overwrite Mavly customer wallet credits.
- Allowing unmetered generation in production.
- Altering margin calculation thresholds (65% target, 60% minimum, 70% preferred).
- Removing database constraints or triggers that ensure ledger immutability.

---

## 6. System E: Legal Pages (Absolute Lock)

### 6.1 Overview & System Description
All customer-facing legal agreements, compliance policies, dispute terms, and business disclosures are strictly locked under the existing manifest (`docs/locks/legal-pages.lock.md`). These documents reflect solemn legal commitments, proprietorship disclosures, and consumer regulatory protections.

### 6.2 Protected Files
- `src/components/TermsPage.tsx`
- `src/components/PrivacyPolicyPage.tsx`
- `src/components/RefundPolicyPage.tsx`
- `src/components/CookiePolicyPage.tsx`
- `src/components/AcceptableUsePage.tsx`
- `src/components/Footer.tsx` (legal routes and links)
- `docs/locks/legal-pages.lock.md`

### 6.3 Frozen Checksums (SHA-256)
- `TermsPage.tsx`: `3e617885c960a9418978b35056b66e912af4956eb50e1a788cc48f6b9c1fc0d5`
- `PrivacyPolicyPage.tsx`: `3cbe0bbf2b5a0b4ac24fc101267c073fa7181dd7f8e11faa2a4086836739ac8f`
- `RefundPolicyPage.tsx`: `ecb1c34b90b02c6b318bdea2021ff9e8f71cc4b43b1b7a93911a88b33349909e`
- `CookiePolicyPage.tsx`: `9aad3d5adf17a6a57b91ff81217b9241060b736e582b86f8860c584f7d7b15d2`
- `AcceptableUsePage.tsx`: `192dd38eab73d2d1bbd28fd2bff1105727a1b4cab7c743dc0c8c3e1ace2e145e`

### 6.4 Protected Legal Routes
- `/terms` — Terms and Conditions.
- `/privacy` — Privacy Policy.
- `/refund-policy` — Refund and Cancellation Policy.
- `/cookie-policy` (and alias `/cookies`) — Cookie Policy.
- `/acceptable-use` — Acceptable Use Policy.

### 6.5 Protected Business & Entity Metadata
- **Entity Type:** Sole Proprietorship
- **Proprietor Name:** Mohammad Ashad
- **Jurisdiction:** Jaipur, Rajasthan, India
- **Official Contact Email:** `legal@mavly.xyz`
- **Support Contact Email:** `support@mavly.xyz`

### 6.6 Prohibited Operations
- Modifying, rephrasing, shortening, or restructuring any legal text or headings.
- Changing company, jurisdiction, or proprietorship details.
- Modifying payment disclosures, refund policies, or cancellation terms.
- Altering routes or removing footer navigation links.
- Regenerating legal components with AI tools.

---

## 7. System F: Other Production Systems (Locked)

### 7.1 Admin Portal & Platform Governance
- **Protected Files:**
  - `server/adminAuth.ts`
  - `server/audit/auditLogger.ts`
  - `server/routes/adminRouter.ts`
  - `server/routes/adminPaymentsRouter.ts`
  - `server/routes/adminCreditsRouter.ts`
  - `server/routes/adminEntitlementsRouter.ts`
  - `server/routes/adminReferralsRouter.ts`
  - `server/routes/adminActivityLogsRouter.ts`
  - `server/routes/platformAnnouncementsRouter.ts`
  - `src/components/admin/*`
- **Protection Rules:** Admin routes must strictly require verified admin emails from `admin_allowlist`. Analytics ledgers must remain read-only.

### 7.2 Customer Referral Program
- **Protected Files:**
  - `server/referrals/service.ts`
  - `server/referrals/rules.ts`
  - `server/referrals/config.ts`
  - `server/referrals/token.ts`
  - `server/routes/referralsRouter.ts`
  - `server/routes/adminReferralsRouter.ts`
  - `src/components/referrals/ReferralTracking.tsx`
  - `src/components/dashboard/DashboardInvitePage.tsx`
  - `src/services/referralLink.ts`
  - `src/services/referralsApi.ts`
  - `scripts/referrals.test.ts`
  - `scripts/referrals-sql.test.ts`
  - `scripts/referral-link.test.ts`
- **Protection Rules:** First-touch attribution is permanent; reward of 100 credits granted once per qualified first subscription payment. Self-referrals are blocked.

### 7.3 Project Ownership & Persistence Security
- **Protected Files:**
  - `server/projectPersistence.test.ts`
  - `server/config.ts` (`computeOwnershipHmac`, `verifyOwnershipHmac`, `isValidTotalumProjectId`)
- **Protected Database Table:** `public.totalum_projects`
- **Protection Rules:** Every project record in `totalum_projects` must be guarded by Row Level Security (RLS) matching `owner_id = auth.uid()` and verified server-side with `HMAC-SHA256(projectId:ownerId, HMAC_SECRET)`. No user may read, edit, or claim another user's project.

---

## 8. Summary Protection Matrix

| System | Classification | Files Protected | Routes Protected | Tables Protected | Allowed Changes |
|---|---|---|---|---|---|
| **Dodo Payments** | ABSOLUTE LOCK | 31 files | 12 routes | 7 tables | None (read-only tests only) |
| **Login & Auth** | LOCKED | 15 files | 7 routes | 4 tables | None (read-only tests only) |
| **Pricing & Plans** | LOCKED | 17 files | 4 routes | 3 tables | None (read-only tests only) |
| **Credit Engine** | ABSOLUTE LOCK | 32 files | 8 routes | 10 tables | None (read-only tests only) |
| **Legal Pages** | ABSOLUTE LOCK | 7 files | 5 routes | N/A | None (explicit authorization required) |
| **Admin & Referrals**| LOCKED | 22 files | 9 routes | 5 tables | None (read-only tests only) |
| **Project Ownership**| LOCKED | 2 files | All project APIs| 1 table | None (HMAC & RLS must be preserved) |

---
**END OF PROTECTED SYSTEMS DOCUMENT**
