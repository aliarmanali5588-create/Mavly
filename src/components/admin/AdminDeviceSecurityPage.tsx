import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, RefreshCw, ShieldCheck } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  fetchAdminDeviceSecurity,
  grantAdminDeviceException,
  type AdminDeviceSecurityData,
} from './adminDeviceSecurityApi';

function formatTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function displayId(value: string | null): string {
  return value ? `${value.slice(0, 8)}…${value.slice(-4)}` : '—';
}

function severityClass(severity: string): string {
  if (severity === 'critical' || severity === 'high') {
    return 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger)]';
  }
  if (severity === 'warning') {
    return 'border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] text-[var(--color-warning)]';
  }
  return 'border-[var(--color-border)] bg-[var(--color-surface-elevated)] text-[var(--color-text-secondary)]';
}

export const AdminDeviceSecurityPage: React.FC = () => {
  const { accessToken } = useAuth();
  const [data, setData] = useState<AdminDeviceSecurityData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exceptionDeviceId, setExceptionDeviceId] = useState<string | null>(
    null
  );
  const [exceptionLimit, setExceptionLimit] = useState('5');
  const [exceptionReason, setExceptionReason] = useState('');
  const [savingException, setSavingException] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(
    async (showLoading = true) => {
      if (!accessToken) {
        setData(null);
        setLoading(false);
        setError('Your admin session has expired. Sign in again.');
        return;
      }

      if (showLoading) setLoading(true);
      setError(null);
      try {
        setData(await fetchAdminDeviceSecurity(accessToken));
      } catch (loadError) {
        setError(
          loadError instanceof Error
            ? loadError.message
            : 'The device security registry could not be loaded.'
        );
      } finally {
        setLoading(false);
      }
    },
    [accessToken]
  );

  useEffect(() => {
    void load();
  }, [load]);

  const submitException = async (deviceId: string) => {
    const maxAccounts = Number(exceptionLimit);
    if (
      !Number.isInteger(maxAccounts) ||
      maxAccounts < 2 ||
      maxAccounts > 50
    ) {
      setError('Choose an account limit between 2 and 50.');
      return;
    }
    if (exceptionReason.trim().length < 3) {
      setError('Enter a support reason of at least 3 characters.');
      return;
    }

    if (!accessToken) {
      setError('Your admin session has expired. Sign in again.');
      return;
    }

    setSavingException(true);
    setError(null);
    setNotice(null);
    try {
      await grantAdminDeviceException(
        accessToken,
        deviceId,
        maxAccounts,
        exceptionReason.trim()
      );
      setNotice('Shared-device exception saved and recorded.');
      setExceptionDeviceId(null);
      setExceptionReason('');
      await load(false);
    } catch (grantError) {
      setError(
        grantError instanceof Error
          ? grantError.message
          : 'The shared-device exception could not be saved.'
      );
    } finally {
      setSavingException(false);
    }
  };

  const accountCounts = new Map<string, number>();
  for (const account of data?.accounts ?? []) {
    if (account.status === 'active') {
      accountCounts.set(
        account.deviceId,
        (accountCounts.get(account.deviceId) ?? 0) + 1
      );
    }
  }

  return (
    <section className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[17px] font-semibold tracking-[-0.02em] text-[var(--color-text-primary)]">
            Device Security
          </h2>
          <p className="mt-1 max-w-[720px] text-[12.5px] leading-5 text-[var(--color-text-secondary)]">
            Review account registrations, risk events, and shared-device
            requests. Account suspensions remain managed from the Users page.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex h-9 items-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[12px] font-medium text-[var(--color-text-primary)] transition-colors hover:border-[var(--color-accent)]/45 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </header>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-4 py-3 text-[12.5px] text-[var(--color-danger)]"
        >
          {error}
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="rounded-xl border border-[var(--color-accent)]/25 bg-[var(--color-accent-tint)] px-4 py-3 text-[12.5px] text-[var(--color-text-primary)]"
        >
          {notice}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        {[
          ['Registered devices', data?.devices.length ?? 0],
          ['Flagged devices', data?.devices.filter((device) => device.isFlagged).length ?? 0],
          ['Recent signup attempts', data?.attempts.length ?? 0],
        ].map(([label, value]) => (
          <div
            key={label}
            className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4"
          >
            <p className="text-[11.5px] text-[var(--color-text-muted)]">
              {label}
            </p>
            <p className="mt-1 text-[21px] font-semibold text-[var(--color-text-primary)]">
              {loading ? '—' : value}
            </p>
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)]">
        <div className="flex items-center gap-2 border-b border-[var(--color-border)] px-4 py-3">
          <ShieldCheck className="h-4 w-4 text-[var(--color-accent)]" />
          <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">
            Device registry
          </h3>
        </div>
        {loading && !data ? (
          <p className="px-4 py-8 text-center text-[12.5px] text-[var(--color-text-muted)]">
            Loading security records…
          </p>
        ) : data?.devices.length ? (
          <div className="divide-y divide-[var(--color-border)]">
            {data.devices.map((device) => (
              <article key={device.id} className="space-y-3 px-4 py-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-mono text-[11.5px] text-[var(--color-text-primary)]">
                        {displayId(device.id)}
                      </p>
                      {device.isFlagged && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--color-warning)]">
                          <AlertTriangle className="h-3 w-3" />
                          Flagged
                        </span>
                      )}
                      {device.exceptionGranted && (
                        <span className="rounded-full border border-[var(--color-accent)]/25 bg-[var(--color-accent-tint)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--color-accent)]">
                          Shared-device exception
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-[11.5px] text-[var(--color-text-secondary)]">
                      {device.userAgentFamily || 'Unknown browser'} ·{' '}
                      {accountCounts.get(device.id) ?? 0} linked accounts /{' '}
                      {device.maxAccounts} allowed · Risk {device.riskScore}
                    </p>
                    <p className="mt-1 text-[10.5px] text-[var(--color-text-muted)]">
                      First seen {formatTime(device.firstSeenAt)} · Last seen{' '}
                      {formatTime(device.lastSeenAt)}
                    </p>
                    {device.exceptionReason && (
                      <p className="mt-1 text-[11px] text-[var(--color-text-muted)]">
                        Support reason: {device.exceptionReason}
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setExceptionDeviceId((current) =>
                        current === device.id ? null : device.id
                      );
                      setExceptionLimit(String(Math.max(5, device.maxAccounts)));
                      setExceptionReason('');
                      setError(null);
                    }}
                    className="h-8 shrink-0 rounded-lg border border-[var(--color-border)] px-2.5 text-[11px] font-medium text-[var(--color-text-secondary)] transition-colors hover:border-[var(--color-accent)]/45 hover:text-[var(--color-text-primary)]"
                  >
                    {device.exceptionGranted ? 'Update exception' : 'Grant exception'}
                  </button>
                </div>

                {exceptionDeviceId === device.id && (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      void submitException(device.id);
                    }}
                    className="grid gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-3 sm:grid-cols-[130px_minmax(0,1fr)_auto]"
                  >
                    <label className="space-y-1 text-[10.5px] text-[var(--color-text-muted)]">
                      Account limit
                      <input
                        type="number"
                        min={2}
                        max={50}
                        value={exceptionLimit}
                        onChange={(event) => setExceptionLimit(event.target.value)}
                        className="h-9 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-[12px] text-[var(--color-text-primary)] outline-none focus:border-[var(--color-accent)]"
                      />
                    </label>
                    <label className="space-y-1 text-[10.5px] text-[var(--color-text-muted)]">
                      Support reason
                      <input
                        value={exceptionReason}
                        onChange={(event) => setExceptionReason(event.target.value)}
                        maxLength={500}
                        required
                        className="h-9 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-[12px] text-[var(--color-text-primary)] outline-none focus:border-[var(--color-accent)]"
                        placeholder="Shared household or organization device"
                      />
                    </label>
                    <button
                      type="submit"
                      disabled={savingException}
                      className="mt-auto h-9 rounded-md bg-[var(--color-accent)] px-3 text-[11.5px] font-semibold text-white transition-opacity disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {savingException ? 'Saving…' : 'Save exception'}
                    </button>
                  </form>
                )}
              </article>
            ))}
          </div>
        ) : (
          <p className="px-4 py-8 text-center text-[12.5px] text-[var(--color-text-muted)]">
            {error ? 'Security records are unavailable.' : 'No devices registered yet.'}
          </p>
        )}
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <section className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)]">
          <h3 className="border-b border-[var(--color-border)] px-4 py-3 text-[13px] font-semibold text-[var(--color-text-primary)]">
            Recent security events
          </h3>
          <div className="divide-y divide-[var(--color-border)]">
            {(data?.events ?? []).slice(0, 20).map((entry) => {
              const categories = Array.isArray(entry.details.categories)
                ? entry.details.categories.filter(
                    (category): category is string =>
                      typeof category === 'string'
                  )
                : [];
              return (
                <div key={entry.id} className="flex items-start justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="break-words text-[11.5px] font-medium text-[var(--color-text-primary)]">
                      {entry.eventType.replaceAll('_', ' ')}
                    </p>
                    <p className="mt-1 text-[10.5px] text-[var(--color-text-muted)]">
                      Device {displayId(entry.deviceId)} · User {displayId(entry.userId)} · Risk {entry.riskScore}
                    </p>
                    {categories.length > 0 && (
                      <p className="mt-1 text-[10.5px] text-[var(--color-warning)]">
                        IP signals: {categories.join(', ')}
                      </p>
                    )}
                    <p className="mt-1 text-[10px] text-[var(--color-text-muted)]">
                      {formatTime(entry.createdAt)}
                    </p>
                  </div>
                  <span
                    className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium capitalize ${severityClass(entry.severity)}`}
                  >
                    {entry.severity}
                  </span>
                </div>
              );
            })}
            {!loading && !data?.events.length && (
              <p className="px-4 py-6 text-center text-[11.5px] text-[var(--color-text-muted)]">
                No security events recorded.
              </p>
            )}
          </div>
        </section>

        <section className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)]">
          <h3 className="border-b border-[var(--color-border)] px-4 py-3 text-[13px] font-semibold text-[var(--color-text-primary)]">
            Recent signup attempts
          </h3>
          <div className="divide-y divide-[var(--color-border)]">
            {(data?.attempts ?? []).slice(0, 20).map((attempt) => (
              <div key={attempt.id} className="px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11.5px] font-medium text-[var(--color-text-primary)]">
                    {attempt.outcome.replaceAll('_', ' ')}
                  </p>
                  <span className="text-[10.5px] text-[var(--color-text-muted)]">
                    {attempt.authProvider} · risk {attempt.riskScore}
                  </span>
                </div>
                <p className="mt-1 text-[10.5px] text-[var(--color-text-muted)]">
                  {attempt.emailDomain ?? 'No email domain'} · device{' '}
                  {displayId(attempt.deviceId)} · user {displayId(attempt.userId)}
                </p>
                {attempt.riskFlags.length > 0 && (
                  <p className="mt-1 break-words text-[10px] text-[var(--color-warning)]">
                    {attempt.riskFlags.join(', ')}
                  </p>
                )}
                <p className="mt-1 text-[10px] text-[var(--color-text-muted)]">
                  {formatTime(attempt.createdAt)}
                </p>
              </div>
            ))}
            {!loading && !data?.attempts.length && (
              <p className="px-4 py-6 text-center text-[11.5px] text-[var(--color-text-muted)]">
                No signup attempts recorded.
              </p>
            )}
          </div>
        </section>
      </div>
    </section>
  );
};
