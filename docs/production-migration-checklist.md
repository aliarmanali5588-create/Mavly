# Mavly — Production Migration Checklist

Last updated: 2026-12-19 (Totalum integration incident repair)

This checklist exists because production launch failures were traced to a
database migration that the code assumed but production may not have had
(migration 038, `enforce_project_limit(uuid, integer, jsonb)`), and to a
stale PostgREST schema cache hiding a function that did exist.

## Before any deploy that touches launch, credits, or entitlements

1. Confirm the migration files in `supabase/migrations/` that are NEWER than
   the last applied production migration. Current sequence ends at
   `040_totalum_hosting_migration.sql`.
2. Apply them in order through the Supabase SQL editor or `supabase db push`.
   **Never** auto-execute SQL from application startup.
3. After applying, reload the PostgREST schema cache:
   ```sql
   notify pgrst, 'reload schema';
   ```
4. Run the compatibility gate (read-only, no writes):
   ```bash
   MAVLY_DB_COMPAT_URL=<project url> MAVLY_DB_COMPAT_SERVICE_KEY=<service key> \
     npx tsx scripts/db-compat-check.ts
   ```
   It must exit 0. It verifies:
   - `enforce_project_limit(uuid, integer, jsonb)` is discoverable and has
     the 038 body (rejects a NULL user id with the documented exception).
   - Plan project limits are seeded: starter=10, pro=50, agency=200.
   - `generation_operation_set_project(uuid, text)` is discoverable.
   - `totalum_projects` exists.

## Incident-specific manual SQL (2026-12-19 incident)

If `db-compat-check` reports `enforce_project_limit(uuid, integer, jsonb)`
missing, apply the contents of `supabase/migrations/038_seed_project_limits.sql`
manually (it is idempotent and safe to re-run), then reload the schema cache
as above.

Production state was verified on 2026-12-19: the three-argument RPC IS
present, the plan limits ARE seeded (starter=10, pro=50, agency=200), and
`generation_operation_set_project` IS discoverable. The incident's orphaned
projects came from registration attempts that failed at runtime, not from a
missing migration — so 038 does NOT need re-applying, but running it is
harmless and confirms the state.

### Orphan repair for the two incident projects

Two `generation_operations` rows from 2026-12-18 are stuck in `submitted`
with no `totalum_projects` row (see `.orphan_report.txt` / the
`admin_orphaned_launch_operations` view created by migration 041):

| Operation id | Owner user id | Requested slug | Authoritative Totalum id |
|---|---|---|---|
| `603dbd12-dfcf-4890-b306-aeb3c96a68d2` | `e3c6a8a9-1618-4d11-8f4f-642be7727c82` | create-a-simple-landing-page-create | `create-a-simple-landinyrbgbs` |
| `90771ced-4d66-416e-b1b6-de65457a11c4` | `ff529d01-b385-4146-937a-d2d391e7150e` | youtube-clone-banao-same-theme-yout | `youtube-clone-banao-samebeke` |

Recovery order (preferred first):

1. **Automatic**: deploy this code, then have an admin call
   `POST /api/admin/credits/generation/reconcile` once. The reconciler now
   re-reads each uncertain operation's remote project, confirms it exists,
   records the authoritative id, and re-registers the row through
   `enforce_project_limit`. No regeneration, no new credit reservation.
2. **Targeted manual**: for each project above, an admin calls
   `POST /api/admin/credits/generation/recover-project` with
   `{"totalumProjectId": "<id from table>", "ownerId": "<user id>"}`.
   It refuses to adopt unless a generation operation links that user to that
   project, and it is idempotent.
   The pure planner `computeOrphanRepairs` (server/credits/generationReconciler.ts)
   encodes the same eligibility rules as a unit-testable reference for any
   bulk backfill scripted outside the API.
3. **SQL backfill (last resort)**: apply
   `supabase/migrations/041_orphan_project_registration_repair.sql`. It is
   secret-gated: in the same SQL session run
   `set app.hmac_secret = '<HMAC_SECRET from the server env>';` first, or it
   raises and inserts nothing. It only registers operations in
   submission-attempted states and never touches credits.

Verify after recovery: both projects appear in Recent/All Websites,
`GET /api/totalum/projects/<id>` returns 200, and the workspace opens.

## Recovering orphaned remote projects (Phase D)

Two projects were created on Totalum during the incident without Mavly
registration rows. Recovery does NOT regenerate them:

1. Identify each project's authoritative Totalum project id (Totalum
   dashboard or Vercel logs around the incident window) and the owner's Mavly
   user id (from `generation_operations.user_id`).
2. Call the admin recovery endpoint (requires an admin session):
   ```
   POST /api/admin/credits/generation/recover-project
   { "totalumProjectId": "<authoritative id>", "ownerId": "<user uuid>" }
   ```
   It refuses to adopt a project unless a `generation_operations` row links
   that user to that project id, and it is idempotent.
3. Alternatively run the automatic reconciler once:
   ```
   POST /api/admin/credits/generation/reconcile
   ```
   It re-registers any uncertain-state operation whose remote project exists
   but whose `totalum_projects` row is missing.
4. Verify: the project appears in Recent/All Websites, the workspace opens,
   and `GET /api/totalum/projects/<id>` returns 200.

## After deploy

1. `npm run smoke:deploy` (module graph + live endpoint contract).
2. With `MAVLY_SMOKE_ACCESS_TOKEN` set, the authenticated layer exercises the
   protected project list (Recent/All Websites data source).
3. Spot-check one launch end-to-end with a test account.