import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  ExternalLink,
  Globe,
  Info,
  Loader2,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  attachCustomProjectDomain,
  attachProjectSubdomain,
  getProjectHosting,
  removeProjectHostingDomain,
  verifyProjectHostingDomain,
  type HostingDnsInstruction,
  type HostingDomain,
  type HostingOverview,
} from '../../../services/totalumWorkspaceApi';
import {
  getTotalumDeploymentStatus,
  TotalumApiClientError,
} from '../../../services/totalumApi';

interface DomainsPanelProps {
  accessToken: string | null;
  projectId: string | null;
  productionUrl?: string | null;
  onRefreshProject: () => void;
}

type BusyAction =
  | 'refresh'
  | 'status'
  | 'subdomain'
  | 'attach'
  | 'remove'
  | null;

function describeError(err: unknown, fallback: string): string {
  if (err instanceof TotalumApiClientError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

const HOSTING_LABELS: Record<HostingOverview['hostingState'], string> = {
  not_published: 'Not Published',
  project_pending: 'Vercel Project Creation Pending',
  deployment_pending: 'Deployment Pending',
  building: 'Deployment Building',
  ready: 'Deployment Ready',
  failed: 'Failed',
  cancelled: 'Failed',
};

function domainStateLabel(state: string): string {
  switch (state) {
    case 'active':
      return 'Active';
    case 'reserved':
    case 'vercel_domain_attaching':
    case 'attaching':
      return 'Domain Attachment Pending';
    case 'deployment_pending':
      return 'Deployment Pending';
    case 'vercel_config_pending':
    case 'pending_dns':
    case 'dns_configuration_required':
    case 'dns_record_creating':
    case 'dns_record_created':
    case 'dns_verifying':
    case 'awaiting_dns':
    case 'creating_record':
      return 'DNS Configuration Required';
    case 'ownership_verification_pending':
    case 'vercel_domain_verifying':
    case 'verifying':
      return 'Ownership Verification Pending';
    case 'certificate_pending':
    case 'ssl_provisioning':
    case 'https_pending':
      return 'SSL Provisioning';
    case 'conflict':
    case 'failed':
    case 'removal_pending':
    case 'error':
      return 'Failed';
    default:
      return 'Domain Attachment Pending';
  }
}

function stateTone(state: string, active: boolean): string {
  if (active || state === 'active') {
    return 'border-[var(--color-accent)]/35 bg-[var(--color-accent-tint)] text-[var(--color-accent)]';
  }
  if (
    state === 'failed' ||
    state === 'conflict' ||
    state === 'error' ||
    state === 'removal_pending'
  ) {
    return 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger)]';
  }
  return 'border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-[var(--color-text-muted)]';
}

function hostingTone(state: HostingOverview['hostingState']): string {
  if (state === 'ready') return stateTone('active', true);
  if (state === 'failed' || state === 'cancelled') return stateTone('failed', false);
  return stateTone('pending', false);
}

function sslLabel(domain: HostingDomain): string {
  if (domain.httpsState === 'verified' || domain.httpsState === 'active') return 'Active';
  if (domain.certificateState === 'failed' || domain.httpsState === 'failed') return 'Failed';
  if (
    domain.verificationState === 'ssl_provisioning' ||
    domain.certificateState === 'pending'
  ) {
    return 'Provisioning';
  }
  return 'Pending';
}

function ownershipLabel(domain: HostingDomain): string {
  if (domain.vercelVerificationState === 'verified' || domain.active) return 'Verified';
  if (domain.verificationState === 'ownership_verification_pending') {
    return 'Verification required';
  }
  return 'Pending';
}

function dnsLabel(domain: HostingDomain): string {
  if (domain.active) return 'Configured';
  if (
    domain.verificationState === 'dns_configuration_required' ||
    domain.verificationState === 'pending_dns' ||
    domain.verificationState === 'vercel_config_pending'
  ) {
    return 'Configuration required';
  }
  return domainStateLabel(domain.verificationState);
}

const DomainsPanelComponent: React.FC<DomainsPanelProps> = ({
  accessToken,
  projectId,
  onRefreshProject,
}) => {
  const [overview, setOverview] = useState<HostingOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<BusyAction>(null);
  const [busyHostname, setBusyHostname] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [domainInput, setDomainInput] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadOverview = useCallback(
    async (showLoading = true) => {
      if (!accessToken || !projectId) {
        setOverview(null);
        setError(null);
        return;
      }
      if (showLoading) setLoading(true);
      try {
        const next = await getProjectHosting(accessToken, projectId);
        setOverview(next);
        setError(null);
      } catch (err) {
        setError(describeError(err, 'Unable to load the hosting status.'));
      } finally {
        if (showLoading) setLoading(false);
      }
    },
    [accessToken, projectId]
  );

  useEffect(() => {
    setOverview(null);
    setError(null);
    setActionError(null);
    setActionMessage(null);
    void loadOverview(true);
  }, [loadOverview]);

  const refreshDeploymentStatus = useCallback(
    async (silent = false) => {
      if (!accessToken || !projectId) return;
      if (!silent) {
        setBusy('status');
        setActionError(null);
      }
      try {
        await getTotalumDeploymentStatus(accessToken, projectId);
        await loadOverview(false);
        onRefreshProject();
      } catch (err) {
        if (!silent) {
          setActionError(
            describeError(err, 'Unable to refresh the deployment status.')
          );
        }
      } finally {
        if (!silent) setBusy(null);
      }
    },
    [accessToken, projectId, loadOverview, onRefreshProject]
  );

  // Poll Vercel-backed status while a deployment or domain is still settling.
  useEffect(() => {
    const state = overview?.hostingState;
    if (state !== 'project_pending' && state !== 'deployment_pending' && state !== 'building') {
      return;
    }
    const timer = window.setTimeout(() => {
      void refreshDeploymentStatus(true);
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [overview?.hostingState, refreshDeploymentStatus]);

  const copyText = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 1800);
    } catch {
      setActionError('Unable to copy to the clipboard. Select and copy the value manually.');
    }
  };

  const handleRefreshAll = async () => {
    setBusy('refresh');
    setActionError(null);
    setActionMessage(null);
    await loadOverview(false);
    setBusy(null);
  };

  const handleAttachSubdomain = async () => {
    if (!accessToken || !projectId) return;
    setBusy('subdomain');
    setActionError(null);
    setActionMessage(null);
    try {
      await attachProjectSubdomain(accessToken, projectId);
      await loadOverview(false);
      onRefreshProject();
      setActionMessage('Mavly subdomain attached. Follow the DNS status below.');
    } catch (err) {
      setActionError(
        describeError(err, 'Unable to set up the Mavly subdomain.')
      );
    } finally {
      setBusy(null);
    }
  };

  const handleAttachCustom = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!accessToken || !projectId) return;
    const hostname = domainInput.trim().toLowerCase();
    if (!hostname) {
      setFormError('Enter a custom domain such as viralagent.one or www.viralagent.one.');
      return;
    }
    if (hostname.endsWith('.totalum-project.com')) {
      setFormError('Totalum preview domains cannot be used as a production domain.');
      return;
    }
    setBusy('attach');
    setFormError(null);
    setActionError(null);
    setActionMessage(null);
    try {
      const result = await attachCustomProjectDomain(accessToken, projectId, hostname);
      setDomainInput('');
      setFormOpen(false);
      await loadOverview(false);
      onRefreshProject();
      const state = result.domain?.verificationState;
      setActionMessage(
        state === 'active'
          ? `${hostname} is connected and active.`
          : `${hostname} was attached to your Vercel project. Add the DNS records shown below, then verify DNS.`
      );
    } catch (err) {
      setFormError(describeError(err, 'Unable to connect the custom domain.'));
    } finally {
      setBusy(null);
    }
  };

  const handleVerifyDomain = async (hostname: string) => {
    if (!accessToken || !projectId) return;
    setBusy('attach');
    setBusyHostname(hostname);
    setActionError(null);
    setActionMessage(null);
    try {
      const result = await verifyProjectHostingDomain(accessToken, projectId, hostname);
      await loadOverview(false);
      onRefreshProject();
      const state = result.domain?.verificationState;
      setActionMessage(
        state === 'active'
          ? `${hostname} is verified and active.`
          : `${hostname} status checked: ${domainStateLabel(state ?? 'pending')}.`
      );
    } catch (err) {
      setActionError(describeError(err, `Unable to verify ${hostname}.`));
    } finally {
      setBusy(null);
      setBusyHostname(null);
    }
  };

  const handleRemoveDomain = async (hostname: string) => {
    if (!accessToken || !projectId) return;
    setBusy('remove');
    setBusyHostname(hostname);
    setActionError(null);
    setActionMessage(null);
    try {
      await removeProjectHostingDomain(accessToken, projectId, hostname);
      setConfirmRemove(null);
      await loadOverview(false);
      onRefreshProject();
      setActionMessage(`${hostname} was removed from this project.`);
    } catch (err) {
      setActionError(describeError(err, `Unable to remove ${hostname}.`));
    } finally {
      setBusy(null);
      setBusyHostname(null);
    }
  };

  if (!accessToken || !projectId) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-[13px] text-[var(--color-text-muted)]">
        Open a project to manage its production domains.
      </div>
    );
  }

  const project = overview?.project ?? null;
  const customDomains =
    overview?.domains.filter((domain) => domain.domainType === 'custom') ?? [];
  const subdomain = overview?.subdomain.domain ?? null;
  const subdomainActive =
    Boolean(overview?.subdomain.active) &&
    overview?.hostingState === 'ready' &&
    Boolean(overview?.productionUrl);
  const configBlocked = Boolean(
    overview && (!overview.enabled || !overview.configured)
  );
  const productionUrl = overview?.productionUrl ?? null;

  return (
    <div className="h-full overflow-y-auto px-4 py-5 sm:px-6">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-[16px] font-semibold text-[var(--color-text-primary)]">
              Domains
            </h2>
            <p className="mt-1 text-[12.5px] text-[var(--color-text-muted)]">
              Production hosting is powered by Vercel. Managed Mavly subdomains
              use Cloudflare DNS for the Mavly-owned zone.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleRefreshAll()}
            disabled={loading || busy !== null}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)] disabled:opacity-60"
          >
            {loading || busy === 'refresh' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Refresh
          </button>
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-4 py-3 text-[12.5px] text-[var(--color-danger)]">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="flex-1">
              <p>{error}</p>
              <button
                type="button"
                onClick={() => void loadOverview(true)}
                className="mt-1 text-[12px] font-medium underline"
              >
                Try again
              </button>
            </div>
          </div>
        )}

        {actionError && (
          <div className="flex items-start justify-between gap-3 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-4 py-3 text-[12.5px] text-[var(--color-danger)]">
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <p>{actionError}</p>
            </div>
            <button
              type="button"
              aria-label="Dismiss error"
              onClick={() => setActionError(null)}
              className="shrink-0 opacity-70 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {actionMessage && (
          <div className="flex items-start justify-between gap-3 rounded-xl border border-[var(--color-accent)]/35 bg-[var(--color-accent-tint)] px-4 py-3 text-[12.5px] text-[var(--color-accent)]">
            <div className="flex items-start gap-2">
              <Check className="mt-0.5 h-4 w-4 shrink-0" />
              <p>{actionMessage}</p>
            </div>
            <button
              type="button"
              aria-label="Dismiss message"
              onClick={() => setActionMessage(null)}
              className="shrink-0 opacity-70 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {loading && !overview && (
          <div className="flex items-center gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-6 text-[12.5px] text-[var(--color-text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading production hosting status...
          </div>
        )}

        {overview && configBlocked && (
          <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-[12.5px] text-[var(--color-text-secondary)]">
            <div className="flex items-start gap-2">
              <Info className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <p className="font-medium text-[var(--color-text-primary)]">
                  Vercel customer hosting is not available yet.
                </p>
                <p className="mt-1">
                  {!overview.enabled
                    ? 'VERCEL_CUSTOMER_DEPLOYMENTS_ENABLED is false. Enable it only after the Vercel setup has been verified in a safe test environment.'
                    : 'The server Vercel configuration is incomplete.'}
                </p>
                {overview.configErrors.length > 0 && (
                  <ul className="mt-2 list-disc space-y-0.5 pl-5 font-mono text-[11.5px]">
                    {overview.configErrors.map((message) => (
                      <li key={message}>{message}</li>
                    ))}
                  </ul>
                )}
                <p className="mt-2">
                  Publishing and domain changes are disabled. Totalum is not used
                  as a production hosting fallback.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* A. Production Hosting */}
        <section className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-divider)] px-4 py-3 sm:px-5">
            <div className="flex items-center gap-2">
              <Server className="h-4 w-4 text-[var(--color-text-muted)]" />
              <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">
                Production Hosting
              </h3>
            </div>
            <span
              className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${hostingTone(
                overview?.hostingState ?? 'not_published'
              )}`}
            >
              {HOSTING_LABELS[overview?.hostingState ?? 'not_published']}
            </span>
          </div>
          <div className="grid gap-3 px-4 py-4 text-[12.5px] sm:grid-cols-2 sm:px-5">
            <div>
              <p className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Hosting provider
              </p>
              <p className="mt-1 font-medium text-[var(--color-text-primary)]">
                Vercel
              </p>
            </div>
            <div>
              <p className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Deployment status
              </p>
              <p className="mt-1 text-[var(--color-text-secondary)]">
                {HOSTING_LABELS[overview?.hostingState ?? 'not_published']}
              </p>
            </div>
            <div>
              <p className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Vercel project
              </p>
              <p className="mt-1 font-mono text-[12px] text-[var(--color-text-secondary)]">
                {project ? project.vercelProjectName : 'No Vercel project yet'}
              </p>
            </div>
            <div>
              <p className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                Latest production deployment
              </p>
              <p className="mt-1 text-[var(--color-text-secondary)]">
                {overview?.deployment
                  ? HOSTING_LABELS[overview.hostingState]
                  : 'Not published'}
              </p>
            </div>
            {project && (
              <details className="sm:col-span-2">
                <summary className="cursor-pointer text-[12px] font-medium text-[var(--color-text-muted)]">
                  Advanced details
                </summary>
                <dl className="mt-2 grid gap-1 rounded-lg border border-[var(--color-divider)] bg-[var(--color-surface-subtle)] p-3 text-[11.5px] sm:grid-cols-2">
                  <div>
                    <dt className="text-[var(--color-text-muted)]">Project ID</dt>
                    <dd className="break-all font-mono text-[var(--color-text-secondary)]">
                      {project.vercelProjectId}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[var(--color-text-muted)]">Mapping updated</dt>
                    <dd className="font-mono text-[var(--color-text-secondary)]">
                      {project.updatedAt}
                    </dd>
                  </div>
                  {overview?.deployment?.deploymentId && (
                    <div className="sm:col-span-2">
                      <dt className="text-[var(--color-text-muted)]">
                        Deployment ID
                      </dt>
                      <dd className="break-all font-mono text-[var(--color-text-secondary)]">
                        {overview.deployment.deploymentId}
                      </dd>
                    </div>
                  )}
                </dl>
              </details>
            )}
            {overview?.deployment?.errorMessage && (
              <p className="rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3 py-2 text-[12px] text-[var(--color-danger)] sm:col-span-2">
                {overview.deployment.errorMessage}
              </p>
            )}
          </div>
        </section>

        {/* B. Production URL / Mavly Production Subdomain */}
        <section className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)]">
          <div className="border-b border-[var(--color-divider)] px-4 py-3 sm:px-5">
            <div className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-[var(--color-text-muted)]" />
              <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">
                Production Address
              </h3>
            </div>
          </div>
          <div className="px-4 py-4 sm:px-5">
            {!overview || overview.hostingState === 'not_published' ? (
              <p className="text-[12.5px] text-[var(--color-text-muted)]">
                Your website has not been published to Vercel yet. Publish your
                website to activate its production domain.
              </p>
            ) : productionUrl ? (
              <div className="flex flex-wrap items-center gap-2">
                <code className="min-w-0 flex-1 break-all rounded-lg border border-[var(--color-divider)] bg-[var(--color-surface-subtle)] px-3 py-2 font-mono text-[12px] text-[var(--color-text-secondary)]">
                  {productionUrl}
                </code>
                <button
                  type="button"
                  onClick={() => void copyText(productionUrl, 'production-url')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-2 text-[12px] font-medium text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)]"
                >
                  {copiedKey === 'production-url' ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  Copy URL
                </button>
                <a
                  href={productionUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-accent)]/35 bg-[var(--color-accent-tint)] px-2.5 py-2 text-[12px] font-medium text-[var(--color-accent)]"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Open Website
                </a>
                <button
                  type="button"
                  onClick={() => void refreshDeploymentStatus()}
                  disabled={busy !== null}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-2 text-[12px] font-medium text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)] disabled:opacity-60"
                >
                  {busy === 'status' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  Refresh Status
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-[12.5px] text-[var(--color-text-muted)]">
                  {overview.hostingState === 'ready'
                    ? 'The deployment is ready. The production address appears after its domain and SSL are verified by Vercel.'
                    : 'The production address appears after the Vercel deployment is Ready and its domain and SSL are verified.'}
                </p>
                <button
                  type="button"
                  onClick={() => void refreshDeploymentStatus()}
                  disabled={busy !== null}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-2 text-[12px] font-medium text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)] disabled:opacity-60"
                >
                  {busy === 'status' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  Refresh Status
                </button>
              </div>
            )}
          </div>
        </section>

        {/* Mavly Production Subdomain */}
        <section className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-divider)] px-4 py-3 sm:px-5">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[var(--color-text-muted)]" />
              <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">
                Mavly Production Subdomain
              </h3>
            </div>
            {subdomain && (
              <span
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${stateTone(
                  subdomain.verificationState,
                  subdomain.active
                )}`}
              >
                {domainStateLabel(subdomain.verificationState)}
              </span>
            )}
          </div>
          <div className="px-4 py-4 sm:px-5">
            {!project ? (
              <p className="text-[12.5px] text-[var(--color-text-muted)]">
                Publish your website to create its dedicated Vercel project and
                assign its unique Mavly subdomain.
              </p>
            ) : subdomainActive && productionUrl ? (
              <DomainRecordBody
                domain={subdomain as HostingDomain}
                copiedKey={copiedKey}
                onCopy={copyText}
                onVerify={handleVerifyDomain}
                busy={busy !== null}
                verifying={busyHostname === subdomain?.hostname}
                hideVerify={false}
              />
            ) : (
              <div className="space-y-3">
                <p className="text-[12.5px] text-[var(--color-text-muted)]">
                  {subdomain
                    ? 'The Mavly subdomain is waiting for DNS, ownership, SSL or deployment verification. It is not shown as an active production URL yet.'
                    : 'No Mavly subdomain has been attached yet. Attach it to the mapped Vercel project.'}
                </p>
                <div className="flex flex-wrap gap-2">
                  {!subdomain && (
                    <button
                      type="button"
                      onClick={() => void handleAttachSubdomain()}
                      disabled={busy !== null || configBlocked}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-accent)]/35 bg-[var(--color-accent-tint)] px-3 py-1.5 text-[12px] font-medium text-[var(--color-accent)] disabled:opacity-60"
                    >
                      {busy === 'subdomain' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Plus className="h-3.5 w-3.5" />
                      )}
                      Set up Mavly subdomain
                    </button>
                  )}
                  {subdomain && (
                    <button
                      type="button"
                      onClick={() => void handleVerifyDomain(subdomain.hostname)}
                      disabled={busy !== null || configBlocked}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--color-text-secondary)] disabled:opacity-60"
                    >
                      {busyHostname === subdomain.hostname ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      Verify DNS
                    </button>
                  )}
                </div>
                {subdomain && (
                  <DomainRecordBody
                    domain={subdomain}
                    copiedKey={copiedKey}
                    onCopy={copyText}
                    onVerify={handleVerifyDomain}
                    busy={busy !== null}
                    verifying={busyHostname === subdomain.hostname}
                    hideVerify
                  />
                )}
              </div>
            )}
          </div>
        </section>

        {/* C. Custom Domain */}
        <section className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-divider)] px-4 py-3 sm:px-5">
            <div>
              <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">
                Custom Domain
              </h3>
              <p className="mt-0.5 text-[12px] text-[var(--color-text-muted)]">
                Connect a domain you own, such as viralagent.one,
                www.viralagent.one or app.viralagent.one.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setFormOpen((open) => !open);
                setFormError(null);
              }}
              disabled={!project || configBlocked}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)] disabled:opacity-60"
            >
              {formOpen ? (
                <X className="h-3.5 w-3.5" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              {formOpen ? 'Close' : 'Connect Domain'}
            </button>
          </div>

          <div className="px-4 py-4 sm:px-5">
            {!project && (
              <p className="text-[12.5px] text-[var(--color-text-muted)]">
                Publish your website first. A custom domain is attached to the
                website&apos;s dedicated Vercel project.
              </p>
            )}

            {project && (
              <div className="rounded-lg border border-[var(--color-divider)] bg-[var(--color-surface-subtle)] px-3 py-2.5 text-[12px] text-[var(--color-text-muted)]">
                <div className="flex items-start gap-2">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <p>
                    Vercel returns the exact DNS records for each custom domain.
                    Add them at the domain&apos;s DNS provider. Mavly can only
                    edit DNS automatically for its own authorized Cloudflare
                    zone; it cannot modify external zones such as viralagent.one
                    without separate authorization.
                  </p>
                </div>
              </div>
            )}

            {formOpen && project && (
              <form onSubmit={handleAttachCustom} className="mt-4 space-y-2">
                <label
                  htmlFor="custom-domain-input"
                  className="block text-[12px] font-medium text-[var(--color-text-secondary)]"
                >
                  Custom domain
                </label>
                <div className="flex flex-wrap gap-2">
                  <input
                    id="custom-domain-input"
                    type="text"
                    value={domainInput}
                    onChange={(event) => setDomainInput(event.target.value)}
                    placeholder="viralagent.one"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={busy !== null}
                    className="min-w-0 flex-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 font-mono text-[12.5px] text-[var(--color-text-primary)] outline-none focus:border-[var(--color-accent)]"
                  />
                  <button
                    type="submit"
                    disabled={busy !== null}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-accent)]/35 bg-[var(--color-accent-tint)] px-3 py-2 text-[12px] font-medium text-[var(--color-accent)] disabled:opacity-60"
                  >
                    {busy === 'attach' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Plus className="h-3.5 w-3.5" />
                    )}
                    Connect Domain
                  </button>
                </div>
                {formError && (
                  <p className="text-[12px] text-[var(--color-danger)]">
                    {formError}
                  </p>
                )}
                <p className="text-[11.5px] text-[var(--color-text-muted)]">
                  The domain is attached to your Vercel project first. It becomes
                  Active only after Vercel confirms ownership, DNS configuration
                  and SSL readiness.
                </p>
              </form>
            )}

            {customDomains.length === 0 ? (
              project ? (
                <p className="mt-4 text-[12.5px] text-[var(--color-text-muted)]">
                  No custom domain is connected to this project yet.
                </p>
              ) : null
            ) : (
              <div className="mt-4 space-y-3">
                {customDomains.map((domain) => (
                  <div
                    key={domain.hostname}
                    className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)]"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[var(--color-divider)] px-4 py-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="break-all font-mono text-[12.5px] font-medium text-[var(--color-text-primary)]">
                            {domain.hostname}
                          </p>
                          {domain.isPrimary && (
                            <span className="rounded-full border border-[var(--color-accent)]/35 bg-[var(--color-accent-tint)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--color-accent)]">
                              Primary
                            </span>
                          )}
                          <span
                            className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${stateTone(
                              domain.verificationState,
                              domain.active
                            )}`}
                          >
                            {domainStateLabel(domain.verificationState)}
                          </span>
                        </div>
                        <p className="mt-1 text-[11.5px] text-[var(--color-text-muted)]">
                          Vercel project: {project?.vercelProjectName}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleVerifyDomain(domain.hostname)}
                          disabled={busy !== null || configBlocked}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--color-text-secondary)] disabled:opacity-60"
                        >
                          {busyHostname === domain.hostname && busy === 'attach' ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <RefreshCw className="h-3.5 w-3.5" />
                          )}
                          Verify DNS
                        </button>
                        {confirmRemove === domain.hostname ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleRemoveDomain(domain.hostname)}
                              disabled={busy !== null}
                              className="inline-flex items-center gap-1 rounded-lg border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--color-danger)] disabled:opacity-60"
                            >
                              {busy === 'remove' && busyHostname === domain.hostname ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="h-3.5 w-3.5" />
                              )}
                              Confirm remove
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmRemove(null)}
                              disabled={busy !== null}
                              className="rounded-lg border border-[var(--color-border)] px-2.5 py-1.5 text-[12px] text-[var(--color-text-muted)]"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmRemove(domain.hostname)}
                            disabled={busy !== null || configBlocked}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--color-text-secondary)] disabled:opacity-60"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Remove
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="grid gap-3 border-b border-[var(--color-divider)] px-4 py-3 text-[12px] sm:grid-cols-3">
                      <div>
                        <p className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                          DNS status
                        </p>
                        <p className="mt-1 text-[var(--color-text-secondary)]">
                          {dnsLabel(domain)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                          Ownership verification
                        </p>
                        <p className="mt-1 text-[var(--color-text-secondary)]">
                          {ownershipLabel(domain)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
                          SSL / HTTPS
                        </p>
                        <p className="mt-1 text-[var(--color-text-secondary)]">
                          {sslLabel(domain)}
                        </p>
                      </div>
                    </div>

                    <div className="px-4 py-3">
                      <DomainDnsRecords
                        domain={domain}
                        copiedKey={copiedKey}
                        onCopy={copyText}
                      />
                      {domain.lastProviderErrorCode && !domain.active && (
                        <p className="mt-3 rounded-lg border border-[var(--color-divider)] bg-[var(--color-surface-subtle)] px-3 py-2 text-[11.5px] text-[var(--color-text-muted)]">
                          Provider status: <span className="font-mono">{domain.lastProviderErrorCode}</span>
                        </p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {overview?.dnsAutomation && (
          <p className="text-[11.5px] text-[var(--color-text-muted)]">
            Cloudflare DNS automation:{' '}
            {overview.dnsAutomation.enabled && overview.dnsAutomation.configured
              ? `enabled for ${overview.dnsAutomation.zoneName} (${overview.dnsAutomation.customerSubdomainSuffix}, DNS Only)`
              : 'not enabled on this server. Managed Mavly subdomains may need manual DNS records.'}
          </p>
        )}
      </div>
    </div>
  );
};

const DomainDnsRecords: React.FC<{
  domain: HostingDomain;
  copiedKey: string | null;
  onCopy: (text: string, key: string) => void;
}> = ({ domain, copiedKey, onCopy }) => {
  const records: HostingDnsInstruction[] = domain.dnsInstructions ?? [];
  if (records.length === 0) {
    return (
      <p className="text-[12px] text-[var(--color-text-muted)]">
        {domain.active
          ? 'DNS is configured and verified.'
          : 'Vercel has not returned DNS records yet. Refresh the domain status.'}
      </p>
    );
  }
  return (
    <div>
      <p className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--color-text-muted)]">
        DNS records from Vercel
      </p>
      <div className="mt-2 overflow-x-auto overscroll-x-contain">
        <table className="w-full min-w-[560px] border-collapse text-left text-[12px]">
          <thead>
            <tr className="border-b border-[var(--color-divider)] text-[10.5px] font-medium uppercase tracking-[0.05em] text-[var(--color-text-muted)]">
              <th className="py-2 pr-3">Type</th>
              <th className="py-2 pr-3">Name</th>
              <th className="py-2 pr-3">Value</th>
              <th className="py-2 pr-3">Purpose</th>
              <th className="py-2">Copy</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--color-divider)]">
            {records.map((record, index) => (
              <tr key={`${record.type}-${record.name}-${record.value}-${index}`}>
                <td className="py-2 pr-3 font-mono text-[var(--color-accent)]">
                  {record.type}
                </td>
                <td className="break-all py-2 pr-3 font-mono text-[var(--color-text-secondary)]">
                  {record.name}
                </td>
                <td className="break-all py-2 pr-3 font-mono text-[var(--color-text-secondary)]">
                  {record.value}
                </td>
                <td className="py-2 pr-3 text-[var(--color-text-muted)]">
                  {record.purpose}
                </td>
                <td className="py-2">
                  <div className="flex items-center gap-1">
                    <CopyButton
                      label="name"
                      text={record.name}
                      copied={copiedKey === `${domain.hostname}-${index}-name`}
                      onCopy={() =>
                        onCopy(record.name, `${domain.hostname}-${index}-name`)
                      }
                    />
                    <CopyButton
                      label="value"
                      text={record.value}
                      copied={copiedKey === `${domain.hostname}-${index}-value`}
                      onCopy={() =>
                        onCopy(record.value, `${domain.hostname}-${index}-value`)
                      }
                    />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

const CopyButton: React.FC<{
  label: string;
  text: string;
  copied: boolean;
  onCopy: () => void;
}> = ({ label, text, copied, onCopy }) => (
  <button
    type="button"
    onClick={onCopy}
    title={`Copy ${label}: ${text}`}
    className="inline-flex items-center gap-1 rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-1 text-[10.5px] font-medium text-[var(--color-text-muted)] hover:bg-[var(--color-surface-subtle)]"
  >
    {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
    {label}
  </button>
);

const DomainRecordBody: React.FC<{
  domain: HostingDomain;
  copiedKey: string | null;
  onCopy: (text: string, key: string) => void;
  onVerify: (hostname: string) => void;
  busy: boolean;
  verifying: boolean;
  hideVerify?: boolean;
}> = ({ domain, copiedKey, onCopy, onVerify, busy, verifying, hideVerify }) => (
  <div className="space-y-3">
    <div className="flex flex-wrap items-center gap-2">
      <code className="break-all rounded-lg border border-[var(--color-divider)] bg-[var(--color-surface-subtle)] px-3 py-2 font-mono text-[12px] text-[var(--color-text-secondary)]">
        {domain.hostname}
      </code>
      <button
        type="button"
        onClick={() => onCopy(domain.hostname, `${domain.hostname}-host`)}
        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] px-2.5 py-2 text-[12px] font-medium text-[var(--color-text-secondary)]"
      >
        {copiedKey === `${domain.hostname}-host` ? (
          <Check className="h-3.5 w-3.5" />
        ) : (
          <Copy className="h-3.5 w-3.5" />
        )}
        Copy hostname
      </button>
      {!hideVerify && (
        <button
          type="button"
          onClick={() => onVerify(domain.hostname)}
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] px-2.5 py-2 text-[12px] font-medium text-[var(--color-text-secondary)] disabled:opacity-60"
        >
          {verifying ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" />
          )}
          Verify DNS
        </button>
      )}
    </div>
    <div className="grid gap-2 text-[12px] sm:grid-cols-3">
      <p className="text-[var(--color-text-muted)]">
        DNS: <span className="text-[var(--color-text-secondary)]">{dnsLabel(domain)}</span>
      </p>
      <p className="text-[var(--color-text-muted)]">
        SSL: <span className="text-[var(--color-text-secondary)]">{sslLabel(domain)}</span>
      </p>
      <p className="text-[var(--color-text-muted)]">
        Owner check:{' '}
        <span className="text-[var(--color-text-secondary)]">
          {ownershipLabel(domain)}
        </span>
      </p>
    </div>
    <DomainDnsRecords domain={domain} copiedKey={copiedKey} onCopy={onCopy} />
  </div>
);

export const DomainsPanel = React.memo(DomainsPanelComponent);
