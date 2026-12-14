# GitHub source version control

Totalum generates and edits the website. GitHub stores every source version.
Mavly owns authorization, mappings and the version UI. Vercel deploys a chosen
commit. Cloudflare keeps DNS. Railway is not used.

## What was added

- `server/github/config.ts` — validated server-only App configuration.
- `server/github/githubAppAuth.ts` — RS256 App JWT and cached installation tokens.
- `server/github/githubClient.ts` — documented GitHub REST calls.
- `server/github/githubSourceSync.ts` — snapshot commits, revert, restore, secret scan.
- `server/github/githubRepository.ts` — Supabase persistence.
- `server/github/githubService.ts` — orchestration, history, compare, deploy, rollback.
- `server/github/githubWebhook.ts` — signature verification and push handling.
- `server/routes/githubRouter.ts` — customer API.
- `server/routes/githubWebhookRouter.ts` — webhook endpoint.
- `src/components/workspace/panels/VersionControlPanel.tsx` — Versions tab.

The existing Vercel deployment service is unchanged in behavior. It gains an
optional `sourceCommitSha` so a deployment records the exact commit it built.

## GitHub App setup

1. Create a GitHub App (Settings -> Developer settings -> GitHub Apps).
2. Permissions: Metadata read, Contents read and write, Administration write
   only if Mavly must create repositories for the selected owner.
3. Subscribe to the `push` event only.
4. Set the Setup URL to `https://<mavly-host>/api/github/callback`.
5. Set the Webhook URL to `https://<mavly-host>/api/github/webhook`.
6. Generate a private key and a webhook secret.
7. Install the App on the account or organization the customer chooses.

Environment variables (server-side only, never `VITE_`):

```dotenv
GITHUB_APP_ID=
GITHUB_APP_PRIVATE_KEY=
GITHUB_APP_SLUG=
GITHUB_WEBHOOK_SECRET=
GITHUB_VERSION_CONTROL_ENABLED=false
# Optional
# GITHUB_APP_CLIENT_ID=
# GITHUB_APP_CLIENT_SECRET=
# GITHUB_APP_INSTALLATION_ID=
```

The server logs configuration errors and fails closed. Installation tokens are
cached in memory for less than one hour and never stored.

## Database

Apply `supabase/migrations/020_github_version_control.sql` after migration 019.
It adds:

- `github_connections`
- `github_project_repositories` (one private repository per website)
- `github_sync_operations` (idempotent operation ids)
- `mavly_source_versions` (real GitHub commits)
- `mavly_rollback_operations`
- `github_webhook_events` (delivery deduplication)
- deployment columns: `source_commit_sha`, `source_repository_id`,
  `source_branch`, `deployment_origin`, `rollback_source_deployment_id`

Verification queries are at the end of the migration. A file in the repository
does not prove the migration was applied.

## Commit behavior

- Initial commit message: `Initial website created with Mavly`.
- Generation/editor syncs: `AI website update` by default, or a supplied message.
- A snapshot with no content change makes no commit.
- A repeated operation id returns the same commit.
- A stale parent commit is rejected (`STALE_BRANCH`); Mavly never force-pushes.
- Secret scanning blocks `.env` content, private keys, GitHub/Stripe/Dodo live
  tokens, AWS keys and server-secret assignments before any commit.
- Every commit also advances `mavly/working` to the same SHA. `main` stays the
  production branch.

## Revert and restore

- Revert creates a new commit with the inverse file changes of the selected
  commit. Later commits are preserved. A later edit to the same file reports
  `REVERT_CONFLICT` and changes nothing.
- Restore creates a new commit whose tree is the selected historical version,
  with the current HEAD as its parent. History is preserved.
- Neither operation publishes automatically. Use Deploy version or Publish.

## Deployment and rollback

Every deployment row stores the source commit. `Deploy version` sends that
commit to the existing Vercel service, which uploads exactly those files.

Production rollback:

1. Verifies the deployment belongs to the customer's website.
2. Calls the Vercel rollback endpoint for that deployment.
3. Creates a new GitHub commit restoring the same source version.
4. Records the rollback operation with both the deployment and commit ids.

Instant rollback eligibility is checked by Vercel; an ineligible deployment
fails with a clear error and no production change is claimed.

## Webhooks

Pushes to the linked repository are accepted only when:

- `X-Hub-Signature-256` matches `GITHUB_WEBHOOK_SECRET`.
- The numeric repository id matches a Mavly mapping.
- The installation id matches that mapping.
- The delivery id was not seen before.

External changes set the mapping to `changes_pending` and add a source version.
Mavly never overwrites newer local changes with a stale external commit.

## Pilot

Keep `GITHUB_VERSION_CONTROL_ENABLED=false` until:

1. Migration 020 is applied and its verification queries pass.
2. The GitHub App exists with the permissions above.
3. `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_SLUG` and
   `GITHUB_WEBHOOK_SECRET` are set on the server.
4. `npx tsc --noEmit`, `npm run build` and the test suites pass.

Then enable the flag, connect GitHub, create the private repository for one
test website, sync, check history, revert one commit, restore an older version,
deploy a version and roll production back. Confirm the live URL and that the
GitHub branch and production pointer agree.

## Remaining blockers

- A real GitHub App, private key and webhook secret must be created by the
  account owner. They are not in the repository.
- Migration 020 must be applied to the target Supabase project.
- The App Setup URL and Webhook URL must point at the deployed Mavly host.
- No real repository, commit, deployment or rollback was run in this change.
- Revert is not offered for a root commit (no parent to invert).
