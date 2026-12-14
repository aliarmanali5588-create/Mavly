import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  Globe,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  getProjectDomain,
  setProjectDomain,
  type ProjectDomain,
} from '../../../services/totalumWorkspaceApi';
import { TotalumApiClientError } from '../../../services/totalumApi';

interface DomainsPanelProps {
  accessToken: string | null;
  projectId: string | null;
  productionUrl: string | null;
  onRefreshProject: () => void;
}

function describeError(err: unknown, fallback: string): string {
  if (err instanceof TotalumApiClientError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

function statusTone(status: string | undefined): string {
  if (status === 'active') {
    return 'border-[var(--color-accent)]/35 bg-[var(--color-accent-tint)] text-[var(--color-accent)]';
  }
  return 'border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-[var(--color-text-muted)]';
}

export const DomainsPanel: React.FC<DomainsPanelProps> = ({
  accessToken,
  projectId,
  productionUrl,
  onRefreshProject,
}) => {
  const [domain, setDomain] = useState<ProjectDomain | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [formOpen, setFormOpen] = useState(false);
  const [domainInput, setDomainInput] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!accessToken || !projectId) {
      setDomain(null);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    void getProjectDomain(accessToken, projectId)
      .then((next) => {
        if (!cancelled) setDomain(next);
      })
      .catch((err) => {
        if (!cancelled) {
          setDomain(null);
          setError(describeError(err, 'Unable to load the domain status.'));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [accessToken, projectId, refreshKey]);

  const productionHost = productionUrl;

  const dnsRecords = (() => {
    if (!domain) return [];
    if (domain.dnsRecordsToAdd?.length) return domain.dnsRecordsToAdd;
    const fromHosts = (domain.hostnames ?? []).flatMap(
      (host) => host.dnsRecordsToAdd ?? []
    );
    return fromHosts;
  })();

  const verificationErrors = (domain?.hostnames ?? []).flatMap(
    (host) =>
      (host.verificationErrors ?? []).map(
        (message) => `${host.hostname}: ${message}`
      )
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken || !projectId || saving) return;

    const cleaned = domainInput
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '');

    if (
      !cleaned ||
      !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(
        cleaned
      )
    ) {
      setFormError('Enter a valid domain such as studio.example.com.');
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      const created = await setProjectDomain(accessToken, projectId, cleaned);
      // The PUT response has no SSL state or host list; re-read the domain.
      const refreshed = await getProjectDomain(accessToken, projectId).catch(
        () => null
      );
      setDomain(refreshed ?? created);
      setDomainInput('');
      setFormOpen(false);
      setRefreshKey((key) => key + 1);
      onRefreshProject();
    } catch (err) {
      setFormError(describeError(err, 'Unable to connect the domain.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-[820px] space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-[24px] font-semibold tracking-[-0.02em] text-[var(--color-text-primary)]">
            Domains
          </h1>
          <p className="mt-1 text-[14px] text-[var(--color-text-muted)]">
            The real addresses Vercel serves for this project.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setRefreshKey((key) => key + 1)}
            disabled={!accessToken || !projectId || loading}
            aria-label="Refresh domain status"
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--color-border)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          {accessToken && projectId && (
            <button
              type="button"
              onClick={() => {
                setFormOpen((open) => !open);
                setFormError(null);
              }}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--color-accent)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--color-accent-contrast)]"
            >
              <Plus className="h-3.5 w-3.5" />
              {domain ? 'Replace Domain' : 'Connect Domain'}
            </button>
          )}
        </div>
      </div>

      {!accessToken || !projectId ? (
        <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-5 py-10 text-center">
          <p className="text-[13.5px] font-medium text-[var(--color-text-primary)]">
            Open a live project to manage its domain.
          </p>
          <p className="mx-auto mt-1 max-w-[420px] text-[12.5px] text-[var(--color-text-muted)]">
            Domain status, DNS records and SSL are read from Totalum for the
            project you own.
          </p>
        </section>
      ) : (
        <>
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3.5 py-2.5 text-[12.5px] text-[var(--color-danger)]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              {error}
            </div>
          )}

          {formOpen && (
            <section className="rounded-2xl border border-[var(--color-accent)]/45 bg-[var(--color-surface-elevated)] p-4 sm:p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)]">
                    {domain ? 'Replace custom domain' : 'Connect custom domain'}
                  </h2>
                  <p className="mt-0.5 text-[12.5px] text-[var(--color-text-muted)]">
                    Publish the project first. Connecting costs 4 Totalum credits
                    (then 3 credits a month while active). Totalum returns the DNS
                    records to create and issues SSL automatically.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  aria-label="Close connect domain panel"
                  className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--color-text-muted)] hover:bg-[var(--color-accent-tint-soft)] hover:text-[var(--color-text-primary)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <form
                onSubmit={handleSubmit}
                className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end"
              >
                <div className="flex-1">
                  <label
                    htmlFor="workspace-domain-input"
                    className="block text-[12px] font-medium text-[var(--color-text-secondary)]"
                  >
                    Domain name
                  </label>
                  <input
                    id="workspace-domain-input"
                    type="text"
                    value={domainInput}
                    onChange={(e) => {
                      setDomainInput(e.target.value);
                      setFormError(null);
                    }}
                    placeholder="www.yourbusiness.com"
                    className="mt-1.5 h-10 w-full rounded-xl border border-[var(--color-border-strong)] bg-[var(--color-surface-subtle)] px-3.5 text-[13.5px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)] focus:border-[var(--color-accent)] focus:bg-[var(--color-surface-elevated)] focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-[var(--color-accent)] px-4 text-[13px] font-medium text-[var(--color-accent-contrast)] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {saving ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Check className="h-3.5 w-3.5" />
                  )}
                  {saving ? 'Connecting…' : 'Connect'}
                </button>
              </form>

              {formError && (
                <p className="mt-2.5 text-[12px] font-medium text-[var(--color-danger)]">
                  {formError}
                </p>
              )}
            </section>
          )}

          <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex items-start gap-3">
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--color-accent-tint)] text-[var(--color-accent)]">
                  <Globe className="h-4 w-4" strokeWidth={1.85} />
                </span>
                <div>
                  <h2 className="text-[14.5px] font-semibold text-[var(--color-text-primary)]">
                    Default production address
                  </h2>
                  <p className="mt-0.5 font-mono text-[12.5px] text-[var(--color-text-secondary)]">
                    {productionHost ?? 'Not published yet'}
                  </p>
                </div>
              </div>
              <span className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-text-muted)]">
                Totalum hosting
              </span>
            </div>
          </section>

          {loading && !domain ? (
            <div className="flex items-center justify-center gap-2 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-4 py-10 text-[12.5px] text-[var(--color-text-muted)]">
              <Loader2 className="h-4 w-4 animate-spin" /> Checking custom domain…
            </div>
          ) : !domain ? (
            <section className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-5 py-10 text-center">
              <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)]">
                No custom domain connected
              </h2>
              <p className="mx-auto mt-1 max-w-[420px] text-[12.5px] leading-[1.6] text-[var(--color-text-muted)]">
                Connect a domain you own to serve this project from it. Nothing
                is shown as active until Totalum confirms DNS and SSL.
              </p>
            </section>
          ) : (
            <section className="overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-elevated)]">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--color-divider)] px-4 py-3.5 sm:px-5">
                <div>
                  <h2 className="font-mono text-[14px] font-semibold text-[var(--color-text-primary)]">
                    {domain.hostname}
                  </h2>
                  <p className="mt-0.5 text-[12px] text-[var(--color-text-muted)]">
                    {domain.kind === 'domain' ? 'Whole domain' : 'Subdomain'}
                    {domain.source === 'purchase' ? ' · Bought on Totalum' : ' · Manual DNS'}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <span
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${statusTone(domain.status)}`}
                  >
                    DNS: {domain.status}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${statusTone(domain.sslStatus)}`}
                  >
                    <ShieldCheck className="h-3 w-3" />
                    SSL: {domain.sslStatus}
                  </span>
                </div>
              </div>

              {(domain.hostnames ?? []).length > 0 && (
                <div className="border-b border-[var(--color-divider)] px-4 py-3 sm:px-5">
                  <p className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                    Addresses
                  </p>
                  <ul className="mt-2 space-y-1.5">
                    {(domain.hostnames ?? []).map((host) => (
                      <li
                        key={`${host.hostname}-${host.role}`}
                        className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]"
                      >
                        <span className="font-mono text-[var(--color-text-secondary)]">
                          {host.hostname}
                        </span>
                        <span className="text-[11.5px] text-[var(--color-text-muted)]">
                          {host.role} · {host.status} · SSL {host.sslStatus}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="px-4 py-3.5 sm:px-5">
                <p className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                  DNS records
                </p>
                {dnsRecords.length === 0 ? (
                  <p className="mt-2 text-[12.5px] text-[var(--color-text-muted)]">
                    No DNS records are outstanding for this domain.
                  </p>
                ) : (
                  <div className="mt-2 overflow-x-auto overscroll-x-contain">
                    <table className="w-full min-w-[460px] border-collapse text-left text-[12px]">
                      <thead>
                        <tr className="border-b border-[var(--color-divider)] text-[10.5px] font-medium uppercase tracking-[0.05em] text-[var(--color-text-muted)]">
                          <th className="py-2 pr-3">Type</th>
                          <th className="py-2 pr-3">Name</th>
                          <th className="py-2">Value</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--color-divider)]">
                        {dnsRecords.map((record, index) => (
                          <tr key={`${record.type}-${record.name}-${index}`}>
                            <td className="py-2 pr-3 font-mono text-[var(--color-accent)]">
                              {record.type}
                            </td>
                            <td className="py-2 pr-3 font-mono text-[var(--color-text-secondary)]">
                              {record.name}
                            </td>
                            <td className="break-all py-2 font-mono text-[var(--color-text-secondary)]">
                              {record.value}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {verificationErrors.length > 0 && (
                  <ul className="mt-3 space-y-1 rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3 py-2 text-[12px] text-[var(--color-danger)]">
                    {verificationErrors.map((message) => (
                      <li key={message}>{message}</li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
};
