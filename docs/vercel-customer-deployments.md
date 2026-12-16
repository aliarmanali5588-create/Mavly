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
- `server/cloudflare/config.ts` — Cloudflare environment parsing and validation.
- `server/cloudflare/cloudflareClient.ts` — Cloudflare DNS REST client.
- `server/cloudflare/cloudflareDnsService.ts` — namespace safety and record
  reconciliation (create, reuse, update, or conflict).
- `server/cloudflare/cloudflareDnsVerification.ts` — DNS, Vercel config,
  ownership and HTTPS readiness checks with bounded retries.
- `server/cloudflare/cloudflareDnsAutomation.ts` — full DNS lifecycle,
  persistence, retry and safe removal.
- `server/cloudflare/dnsAutomationTypes.ts` — contract used by the Vercel service.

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

## Cloudflare automatic DNS environment

Server-side only. Never use a `VITE_` prefix and never commit a real token.

```dotenv
CLOUDFLARE_API_TOKEN=
CLOUDFLARE_ZONE_ID=
CLOUDFLARE_ZONE_NAME=mavly.xyz
CLOUDFLARE_CUSTOMER_SUBDOMAIN_SUFFIX=sites.mavly.xyz
CLOUDFLARE_DNS_AUTOMATION_ENABLED=false
# Optional defaults
# CLOUDFLARE_DNS_DEFAULT_PROXIED=false
# CLOUDFLARE_DNS_TTL=1
# CLOUDFLARE_API_TIMEOUT_MS=20000
# CLOUDFLARE_DNS_MAX_RETRIES=3
# CLOUDFLARE_DNS_POLL_INTERVAL_MS=5000
# CLOUDFLARE_DNS_VERIFICATION_DEADLINE_MS=120000
```

- `CLOUDFLARE_DNS_AUTOMATION_ENABLED` is separate from
  `VERCEL_CUSTOMER_DEPLOYMENTS_ENABLED`. Keep it `false` until migration 021
  and the pilot pass. With it off, publishing works exactly as before and
  domains stay in the manual DNS path.
- With it on but no token or zone id, the server logs a config error and DNS
  creation fails closed. No DNS value is ever guessed.
- Customer records are created DNS Only (`proxied: false`, TTL `1`).

## Cloudflare API setup

1. Open the Cloudflare dashboard.
2. Go to My Profile -> API Tokens.
3. Create a dedicated token (Edit Zone DNS, or Zone -> DNS Read plus
   Zone -> DNS Write).
4. Restrict Zone Resources to the `mavly.xyz` zone only.
5. Copy the token into the server secret store. Do not paste it into chat.
6. Open the `mavly.xyz` zone overview and copy its Zone ID into
   `CLOUDFLARE_ZONE_ID`.
7. Do not use the Global API Key. Do not grant account-wide admin rights.

The token is only sent from the server as `Authorization: Bearer ...`. It
never appears in browser code, API responses or logs.

- Token: Vercel dashboard -> Account Settings -> Tokens. Scope it to Mavly's
  team. It needs project, deployment, file upload and project-domain access.
- Team ID: Vercel dashboard -> Team Settings -> General (`team_...`).
- Domain suffix: the dedicated customer namespace. Do not use the apex
  `mavly.xyz` or `www.mavly.xyz`.

The server logs configuration errors at startup and fails closed: with the flag
on but no token/team, publishes return `VERCEL_UNCONFIGURED`.

## Cloudflare DNS

### Manual path (automation disabled)

Add only the records that Vercel returns for the hostname. For the pilot:

1. Attach the test subdomain in Mavly (or call the subdomain route).
2. Read the required records from the API response and from
   `GET /v6/domains/{domain}/config`.
3. Create the matching record in Cloudflare, for example a `CNAME` for
   `mavtube.sites` pointing at the exact target Vercel returns. Do not guess
   the target and do not overwrite existing `mavly.xyz`, `www`, mail or
   verification records.
4. Verify the domain again from Mavly. The domain stays pending until the
   deployment is `READY`, Vercel reports `verified` and valid DNS config,
   and an HTTPS request succeeds. Only then does it become `active`.

### Automatic path (automation enabled)

When the domain is a Mavly subdomain and Vercel reports `READY`, Mavly:

1. Reads the exact DNS configuration from Vercel
   (`GET https://api.vercel.com/v6/domains/{domain}/config`) and selects the
   rank-1 `recommendedCNAME` entry.
2. Lists Cloudflare records for the exact hostname. No record -> create one
   CNAME, DNS Only, TTL 1, comment `Managed by Mavly - project <id>`, and
   store its record id. Matching managed record -> reuse it. Managed record
   with an old target -> update only that record. Unmanaged record or a
   conflicting A/AAAA record -> stop with a conflict. Nothing is overwritten
   or deleted.
3. If a create response is lost, Mavly queries the hostname again and
   reconciles the record instead of creating a duplicate.
4. Verifies the stored record id, DNS resolution to the expected target,
   Vercel `configuredBy: CNAME` with `misconfigured: false`, any TXT
   ownership challenge, certificate readiness, and an HTTPS request.
5. Only then marks the domain `active`. A pending result stays pending with
   bounded retries and a deadline. It never shows false success.

Domain DNS states are separate from deployment states:

`reserved`, `vercel_domain_attaching`, `vercel_config_pending`,
`dns_record_creating`, `dns_record_created`, `dns_verifying`,
`vercel_domain_verifying`, `certificate_pending`, `deployment_pending`,
`dns_configuration_required`, `ownership_verification_pending`,
`ssl_provisioning`, `active`, `conflict`, `failed`, `removal_pending`,
`removed`.

A website can have a successful Vercel deployment and a pending domain at
the same time. Rollback never removes the DNS record.

### Scope and safety

Automation only touches `<label>.sites.mavly.xyz` inside the configured zone.
It rejects the root domain, `www`, reserved labels, deeper names, invalid
syntax, and hostnames outside the namespace before any Cloudflare call. It
creates no wildcard record, changes no nameservers or zone settings, and does
not touch MX or existing TXT records. Customer-owned custom domains keep the
existing manual Vercel flow and the `domain.custom` entitlement; Mavly never
writes records for them. `GET /api/totalum/projects/:projectId/domains`
returns the exact DNS/ownership records from Vercel, and the Domains panel
shows them with copy buttons, Verify DNS, and a two-step Remove action. A
custom domain becomes active only after Vercel verifies ownership and DNS,
the production deployment is `READY`, and HTTPS succeeds. Removing an active
primary custom domain promotes the Mavly subdomain again.

### Removal and cleanup

Removing a Mavly subdomain first removes it from Vercel. Only then, if the
stored Cloudflare record id exists and still carries the Mavly ownership
comment for that project, Mavly deletes that one record. An id mismatch or
a missing marker stops cleanup and records `removal_pending` for an admin.
A failed Vercel removal never deletes a live DNS record.

### Failure recovery

- Token or zone missing: DNS fails closed, deployment rows are kept.
- Vercel target missing: state stays `vercel_config_pending`; nothing is guessed.
- Unmanaged or conflicting record: state `conflict`; an admin resolves it.
- DNS or HTTPS still pending: retry from the domain refresh action or the
  admin retry endpoint. The same operation row and record are resumed.
- Cloudflare unavailable: bounded retries, then a saved failure error code.

## Administrator visibility

`GET /api/admin/vercel/overview` returns the managed Vercel project count,
published websites, active and failed deployments, domain counts, and
Cloudflare DNS counts: managed records, active customer subdomains, pending
verifications, pending certificates, conflicts, failed operations, latest
error codes and stuck operations. It reports Cloudflare API health and the
zone name without ever showing the API token. It also reports what the
configured Vercel API scope cannot provide (team spend, per-project bandwidth
and function usage) instead of inventing values.

`POST /api/admin/vercel/dns/:hostname/retry` (admin only) resumes DNS
provisioning for one known Mavly hostname. It never creates a new domain
mapping and never touches an unmanaged record.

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

For automatic DNS, also apply
`supabase/migrations/021_cloudflare_customer_dns.sql` after `019` and `020`.
It adds Cloudflare columns to `mavly_vercel_domains` and the
`mavly_cloudflare_dns_operations` table (one row per hostname, resumed on
retry). Verification queries are in that file. Applying it was not verified
against production in this change.
2. `VERCEL_TOKEN` and `VERCEL_TEAM_ID` are set server-side.
3. `npx tsc --noEmit`, `npm run build` and the test suite pass.

Then enable the flag and run one existing project (for example MAVTUBE) through
this sequence: finish a Totalum run, publish, wait for `published`, attach and
verify the test subdomain, open the HTTPS URL, change the site through Totalum,
publish again and confirm the same Vercel project serves the update. Then force
a build failure and confirm the previous version stays live, and test rollback.

For the DNS pilot, keep `CLOUDFLARE_DNS_AUTOMATION_ENABLED=false` until
preflight passes (token valid and scoped to `mavly.xyz`, zone id correct,
migration 021 applied, Vercel token and team id valid). Then enable it for
the one test project only, publish, confirm the record is DNS Only, verify
DNS resolution, Vercel configuration, certificate and HTTPS, publish an
update and confirm the same hostname serves the new deployment. Confirm
`mavly.xyz` and its existing records are unchanged. Only then widen the flag.

## Remaining blockers before a real pilot

- A Vercel token and team id must be provided by the account owner. They are
  not in the repository and must never be pasted into chat or committed.
- Migration `019` must be applied to the target Supabase project.
- Migration `021` must be applied before DNS automation is enabled.
- With automation enabled, Mavly creates the pilot DNS record itself. With
  it disabled, the pilot record must exist manually before Vercel can verify
  it.
- No real Cloudflare or Vercel pilot was run for this change. DNS tests are
  mocked; no production zone was touched.
- Admin capacity reporting for Vercel project counts, failed builds and rate
  limits is not part of this change.
