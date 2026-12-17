# Project Limits — Phase 2 Specification (for approval)

## Root cause of "unlimited projects" (Phase 1 audit finding)

The enforcement machinery **already exists** and is wired into the only project-creation route:

- `POST /api/totalum/projects/launch` (`server/routes/totalumRouter.ts:1584`) calls `checkLimit(req, 'projects', 0)` (`:1650`) then the `enforce_project_limit` RPC, which counts `totalum_projects WHERE owner_id = user` under a `pg_advisory_xact_lock` and rejects when count ≥ limit (`supabase/migrations/015_entitlements.sql:138-181`).
- The limit value comes from the admin-configured `public.plan_entitlement_limits` table (`015_entitlements.sql:23`). **No rows are ever seeded** — `server/entitlements/catalog.ts:80` documents this: "None has a hardcoded value." So `limit === null` → "not enforced" → unlimited creation for everyone. That is the root cause.
- Credits are reserved only **after** the limit check (`:1646` comment), so a rejected creation already deducts nothing. ✔ requirement met today.

### Entry-point audit
- `/projects/launch` is the **only** route that inserts `totalum_projects` rows (`insertOwnedProjectToDb`, `server/supabaseAdmin.ts:530`, sole caller `totalumRouter.ts:1910`). `reconcileOwnedProjectFromRemoteDb` (`:1223`) backfills rows for projects that already exist remotely — not a creation entry point. No admin route creates user projects. No other router writes `totalum_projects` inserts.
- Schema (`001_totalum_projects.sql`): **no soft-delete or archived columns exist**. Counting rule: count every row owned by the user. Deletion of projects is not implemented anywhere in the codebase today, so the exclude-deleted rule is moot; archived projects do not exist as a concept.

### Concurrency gap found (must fix)
The RPC takes the advisory lock and counts, but the row **insert happens in a later, separate request step** (`insertOwnedProjectToDb` at `:1910`, after the Totalum agent start). Two simultaneous launches by a user at 9/10 both pass the count (each sees 9) and both insert → 11. This violates the spec's concurrency requirement and must be closed.

## Proposed changes

### 1. Migration `038_seed_project_limits.sql` (no table/schema changes)
- Seed `plan_entitlement_limits`: `(starter, projects, 10)`, `(pro, projects, 50)`, `(agency, projects, 200)` via `INSERT ... ON CONFLICT DO NOTHING` (an admin-configured value, if any exists, is preserved).
- Replace `enforce_project_limit` with an atomic variant `enforce_project_limit(p_user_id, p_limit, p_record jsonb DEFAULT NULL)`:
  - Same advisory lock + count check.
  - When `p_record` is provided, **insert the project row inside the same transaction** under the lock (security definer, columns exactly the `insertOwnedProjectToDb` record shape), then return `{ok, current, limit}`.
  - When `p_record` is NULL: unchanged behavior (check-only), so nothing else breaks.
- Old two-arg signature stays callable (default parameter), grants unchanged.
- Rollback file: `supabase/rollbacks/038_project_limits.rollback.sql` (delete seeded rows, restore check-only function).

### 2. `server/routes/totalumRouter.ts` (launch route only)
- Move the project-row creation into the atomic RPC call: pass the derived record as `p_record`; drop the separate `insertOwnedProjectToDb` call in launch (function itself kept for compatibility).
- Error contract per spec: on rejection return **403 `PROJECT_LIMIT_REACHED`** with `{ current, limit, plan }` and message "You've reached your {Plan} plan limit of {limit} projects. Upgrade your plan to create more projects." (plan name from the existing resolver). Internal RPC `code` stays `LIMIT_REACHED`; only the wire code changes. Keep `PROJECT_LIMIT_CHECK_FAILED` 503 for RPC errors.
- Credits: unchanged ordering — nothing is reserved when the RPC rejects, so no deduction on rejection. No credit-engine changes.

### 3. Entitlements architecture (no changes)
- Uses the existing resolver (`admin_grant` → `dodo_subscription` → `default_free`) and `plan_entitlement_limits`. Monthly/yearly/admin/Custom all resolve through the same path; renewals/cancellations/expiry behavior untouched. Custom plan keeps admin-configured `custom_limits` (already overrides).
- **Free users:** no limit seeded → unenforced, matching the existing "never invent a quota" principle and your table (free plan not listed). Flag if you want a free-tier cap.

### 4. Dashboard UI — `src/components/dashboard/DashboardLayout.tsx`
- The layout already loads `liveProjects` and there is an existing entitlements client (`src/services/entitlementsApi.ts`, `GET /api/entitlements/me` returns `limits.projects` + `configuredLimits`).
- Add a small usage indicator near the projects header: "**7 / 10 Projects**" when a limit is configured; when unconfigured, show just the count (no redesign, existing design tokens, light/dark safe).
- Over-limit banner (count > limit, existing users grandfathered): non-blocking notice with upgrade link to the existing pricing section. Existing projects remain fully accessible — nothing is restricted.

### 5. Project-creation experience — launch callers (dashboard/workspace create buttons)
- Map `PROJECT_LIMIT_REACHED` to the existing notification/error component: disable the create action, show usage + limit + "Upgrade" link to the existing pricing page. No new payment flow, no new components.

### 6. Pricing page — `server/payments/plans.ts` (single canonical source)
- Add to each plan's `features` array: Starter `'Up to 10 projects'`, Pro `'Up to 50 projects'`, Agency `'Up to 200 projects'`. `PricingSection.tsx` renders `features` from the server catalog automatically — no duplication, prices/toggle/CTA/layout untouched. Custom card already says "Custom Project Limits".

### 7. Tests — new `scripts/project-limits.test.ts` + regression runs
Using the existing `tsx --test` + PGlite/stub pattern from `scripts/preview-proxy.test.ts`:
1–6. Each plan: creates up to limit, blocked at limit (Starter 10 / Pro 50 / Agency 200) via the route with a stubbed resolver + RPC outcome.
7. Existing projects remain accessible (list/get routes unaffected).
8–9. Deleted/archived: schema has neither concept — test asserts count = all owned rows (documented rule).
10. Concurrency: two simultaneous launch calls with the atomic RPC — second sees updated count and is blocked (asserted via serialized RPC semantics in the stub harness).
11. Rejected creation performs no credit reservation (assert no engine calls).
12–13. Monthly and yearly subscriptions resolve the same limits (both map to the same plan_key).
14. Expired subscription → resolver falls back to existing behavior (existing `entitlements.test.ts` coverage re-run).
15. Frontend bypass: enforcement lives only in the server route; a direct client POST without the UI still hits the RPC check.
16. Dashboard usage uses server counts (component reads `/entitlements/me` + project list, no client-side invented count).
17. Pricing catalog test: features arrays contain the exact "Up to N projects" strings with unchanged prices (1900/2900/5900 minor, yearly 18240/27840/56640).
- Regression: re-run `scripts/entitlements.test.ts`, `scripts/workspace-entitlements.test.ts`, and the Dodo billing regression scripts.

## Files changed (final list)
1. `supabase/migrations/038_seed_project_limits.sql` (new)
2. `supabase/rollbacks/038_project_limits.rollback.sql` (new)
3. `server/routes/totalumRouter.ts` (launch route: atomic RPC call + error shape)
4. `server/payments/plans.ts` (3 feature strings)
5. `src/components/dashboard/DashboardLayout.tsx` (usage indicator + over-limit notice)
6. Dashboard/workspace create-button error mapping (small, existing components)
7. `scripts/project-limits.test.ts` (new)

Untouched by construction: prices, credit packs, credit engine, Dodo client/webhooks/checkout, subscriptions, entitlement resolver, pricing layout/CTA/toggle.

## Deployment
1. Apply migration 038 (seeds + atomic function; backward-compatible, check-only signature preserved).
2. Deploy code.
3. Verify: create projects as a test user at each tier boundary; watch that `enforce_project_limit` rows appear and limits take effect immediately (no purchase needed for existing users — limits come from plan_key, which the resolver already computes).
4. Rollback: rollback SQL + redeploy previous code; seeded limits simply become "unconfigured" again.