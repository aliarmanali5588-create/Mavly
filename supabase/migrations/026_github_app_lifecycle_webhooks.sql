-- Mavly: GitHub App lifecycle webhook support
--
-- The App lifecycle webhooks (`installation`, `installation_repositories`,
-- `repository`) need two states the original schema could not store:
--
--   * `github_connections.connection_status` allowed only 'connected' and
--     'disconnected', so a suspended installation could not be recorded.
--   * `github_project_repositories.sync_status` is unconstrained text, so the
--     new 'repository_removed' and 'repository_unavailable' values need no
--     schema change. They are documented here for the reader.
--
-- Nothing is deleted by this migration: historical mappings, commits and
-- deployments stay in place. A lifecycle event only changes a status.
--
-- Apply after 020_github_version_control.sql. Idempotent and safe to re-run.
--
-- Numbered 026 to avoid colliding with 022_billing_fulfillment_repair.sql,
-- which is already applied; the two migrations are unrelated.

begin;

-- ---------------------------------------------------------------------------
-- Allow 'suspended' on github_connections.connection_status
-- ---------------------------------------------------------------------------

-- Drop whatever check constraint currently guards connection_status, whatever
-- it was auto-named, then install the widened one. A named drop alone would
-- silently miss a constraint created under a different name, leaving the old
-- two-value rule in place and rejecting 'suspended' at runtime.
do $$
declare
    v_name text;
begin
    for v_name in
        select con.conname
          from pg_constraint con
          join pg_class rel on rel.oid = con.conrelid
          join pg_namespace nsp on nsp.oid = rel.relnamespace
         where nsp.nspname = 'public'
           and rel.relname = 'github_connections'
           and con.contype = 'c'
           and pg_get_constraintdef(con.oid) like '%connection_status%'
    loop
        execute format(
            'alter table public.github_connections drop constraint %I',
            v_name
        );
    end loop;
end $$;

alter table public.github_connections
    add constraint github_connections_connection_status_check
        check (connection_status in ('connected', 'disconnected', 'suspended'));

-- ---------------------------------------------------------------------------
-- sync_status vocabulary (documentation only; the column is unconstrained)
-- ---------------------------------------------------------------------------
--
--   not_connected           no repository linked yet
--   synced                  Mavly and GitHub agree on the commit
--   changes_pending         GitHub moved ahead; the customer must reconcile
--   repository_removed      the repository left the App installation
--   repository_unavailable  the repository was deleted on GitHub
--
-- A mapping in any of these states is still readable by its owner, and its
-- mavly_source_versions rows are untouched.

commit;
