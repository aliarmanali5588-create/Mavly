# Vercel customer website publishing

Totalum still generates every Mavly website. Vercel now builds, deploys and
hosts each generated website as its own Vercel project. Cloudflare keeps DNS.
Railway is not used.

## What replaced what

| Before | Now |
| --- | --- |
| `POST /api/totalum/projects/:id/deployments/deploy` called Totalum's production deploy | Same URL, handled by `VercelDeploymentService.publish()` |
| `GET /api/totalum/projects/:id/deployments/status` polled Totalum | Same URL, polls the Vercel deployment by ID |
| `GET/PUT /api/totalum/projects/:id/domain` used Totalum domains | Same URLs, backed by Vercel project domains |
| Totalum fixed-action deploy charge | No publish charge is created by the Vercel path |

Totalum generation, development preview, agent status/progress, SSE, project
file reads and source export are unchanged.

## New server modules

- `server/vercel/config.ts` — environment parsing and validation.
- `server/vercel/vercelClient.ts` — REST client with bounded retries, timeouts,
  rate-limit handling and documented endpoints only.
- `server/vercel/vercelFileManifest.ts` — safe paths, secret exclusions, SHA1
  digests and the immutable snapshot hash.
- `server/vercel/vercelFramework.ts` — framework detection and build settings.
- `server/vercel/totalumSource.ts` — complete generated file extraction.
- `server/vercel/vercelRepository.ts` — Supabase persistence.
- `server/vercel/vercelDeploymentService.ts` — publish, status, rollback and
  domain orchestration.

## Database migration

Apply `supabase/migrations/019_vercel_customer_deployments.sql` in the Supabase
SQL Editor after `018_generation_billing.sql`.

It creates:

- `mavly_vercel_projects` — exactly one Vercel project per Mavly website.
- `mavly_vercel_deployments` — deployment history keyed by a unique operation id.
- `mavly_vercel_domains` — one hostname per row, globally unique.

Verification queries are at the bottom of the migration file. A migration file
in the repository does not mean it has been applied: confirm with those queries.

## Environment variables

Set these server-side. Never use a `VITE_` prefix.

```dotenv
VERCEL_TOKEN=
VERCEL_TEAM_ID=
VERCEL_CUSTOMER_DOMAIN_SUFFIX=sites.mavly.xyz
VERCEL_CUSTOMER_DEPLOYMENTS_ENABLED=false
# Optional
# VERCEL_PROJECT_PREFIX=mavly
# VERCEL_API_TIMEOUT_MS=30000
# VERCEL_MAX_CONCURRENT_UPLOADS=6
# VERCEL_DEPLOYMENT_POLL_INTERVAL_MS=5000
# VERCEL_MAX_DEPLOYMENT_RETRIES=3
```

- Token: Vercel dashboard -> Account Settings -> Tokens. Scope it to Mavly's
  team. It needs project, deployment, file upload and project-domain access.
- Team ID: Vercel dashboard -> Team Settings -> General (`team_...`).
- Domain suffix: the dedicated customer namespace. Do not use the apex
  `mavly.xyz` or `www.mavly.xyz`.

The server logs configuration errors at startup and fails closed: with the flag
on but no token/team, publishes return `VERCEL_UNCONFIGURED`.

## Cloudflare DNS

Add only the records that Vercel returns for the hostname. For the pilot:

1. Attach the test subdomain in Mavly (or call the subdomain route).
2. Read the required records from the API response and from
   `GET /v6/domains/{domain}/config`.
3. Create the matching record in Cloudflare, for example a `CNAME` for
   `mavtube.sites` pointing at the exact target Vercel returns. Do not guess
   the target and do not overwrite existing `mavly.xyz`, `www`, mail or
   verification records.
4. Verify the domain again from Mavly. The domain stays `pending_dns` until
   Vercel reports `verified`.

## Administrator visibility

`GET /api/admin/vercel/overview` returns the managed Vercel project count,
published websites, active and failed deployments, and domain counts. It also
reports what the configured Vercel API scope cannot provide (team spend,
per-project bandwidth and function usage) instead of inventing values.

## Publish states

`queued`, `preparing_files`, `creating_vercel_project`, `uploading_files`,
`creating_deployment`, `building`, `deployment_ready`, `domain_verifying`,
`published`, `failed`, `cancelled`, `reconciliation_required`.

A deployment is marked published only after Vercel reports `READY` for a
production deployment. A failed build keeps the previous production deployment
and its domain.

## Controlled pilot

Keep `VERCEL_CUSTOMER_DEPLOYMENTS_ENABLED=false` until:

1. Migration `019` is applied and the verification queries pass.
2. `VERCEL_TOKEN` and `VERCEL_TEAM_ID` are set server-side.
3. `npx tsc --noEmit`, `npm run build` and the test suite pass.

Then enable the flag and run one existing project (for example MAVTUBE) through
this sequence: finish a Totalum run, publish, wait for `published`, attach and
verify the test subdomain, open the HTTPS URL, change the site through Totalum,
publish again and confirm the same Vercel project serves the update. Then force
a build failure and confirm the previous version stays live, and test rollback.

## Remaining blockers before a real pilot

- A Vercel token and team id must be provided by the account owner. They are
  not in the repository and must never be pasted into chat or committed.
- Migration `019` must be applied to the target Supabase project.
- The Cloudflare DNS record for the pilot subdomain must exist before Vercel
  can verify it. Mavly does not change DNS automatically.
- Admin capacity reporting for Vercel project counts, failed builds and rate
  limits is not part of this change.
