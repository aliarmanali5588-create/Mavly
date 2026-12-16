import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { AlertCircle, ArrowLeft, ArrowRight, Check } from 'lucide-react';
import homeBannerUrl from '../../HomeBanner.avif';
import { useAuth, type OAuthProviderOption } from '../context/AuthContext';
import { readNextFromLocation } from '../lib/authOAuth';
import { MavlyButton } from './MavlyButton';
import { MavlyLogo } from './MavlyLogo';
import {
  precheckDeviceEligibility,
  releaseDeviceSignupReservation,
} from '../lib/deviceFingerprint';

const easeMinimal = [0.16, 1, 0.3, 1] as const;

const GoogleIcon: React.FC<{ muted?: boolean }> = ({ muted }) => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    className={muted ? 'opacity-50 transition-opacity duration-150' : 'transition-opacity duration-150'}
  >
    <path
      d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      fill="#4285F4"
    />
    <path
      d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      fill="#34A853"
    />
    <path
      d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      fill="#FBBC05"
    />
    <path
      d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      fill="#EA4335"
    />
  </svg>
);

const GitHubIcon: React.FC<{ muted?: boolean }> = ({ muted }) => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="currentColor"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    className={muted ? 'opacity-50 transition-opacity duration-150' : 'transition-opacity duration-150'}
  >
    <path
      fillRule="evenodd"
      clipRule="evenodd"
      d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"
    />
  </svg>
);

interface LoginPageProps {
  onNavigateHome?: () => void;
  onNavigateDashboard?: () => void;
  onNavigatePath?: (path: string) => void;
}

export const LoginPage: React.FC<LoginPageProps> = ({
  onNavigateHome,
  onNavigateDashboard,
  onNavigatePath,
}) => {
  const { user, isLoading, signInWithOAuth, signOut } = useAuth();
  const [isAgeConfirmed, setIsAgeConfirmed] = useState(false);
  const [isTermsAccepted, setIsTermsAccepted] = useState(false);
  const [pendingProvider, setPendingProvider] =
    useState<OAuthProviderOption | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const pendingTimerRef = useRef<number | null>(null);
  const oauthInFlightRef = useRef(false);
  const nextPath = readNextFromLocation();

  const canAuthenticate =
    isAgeConfirmed && isTermsAccepted && pendingProvider === null;

  // An already-authenticated visitor should not stay on the login page.
  useEffect(() => {
    if (isLoading || !user || authError || pendingProvider !== null) return;
    const destination = nextPath;
    if (onNavigatePath) {
      onNavigatePath(destination);
    } else if (destination === '/dashboard' && onNavigateDashboard) {
      onNavigateDashboard();
    } else {
      window.location.replace(destination);
    }
  }, [
    isLoading,
    user,
    authError,
    pendingProvider,
    nextPath,
    onNavigatePath,
    onNavigateDashboard,
  ]);

  useEffect(() => {
    return () => {
      if (pendingTimerRef.current !== null) {
        window.clearTimeout(pendingTimerRef.current);
      }
    };
  }, []);

  const handleBack = () => {
    if (onNavigateHome) {
      onNavigateHome();
      return;
    }

    window.location.assign('/');
  };

  const handleSignOut = () => {
    void signOut().finally(() => {
      if (onNavigateHome) {
        onNavigateHome();
      } else {
        window.location.assign('/');
      }
    });
  };

  const handleOAuthLogin = async (provider: OAuthProviderOption) => {
    if (!isAgeConfirmed || !isTermsAccepted) return;
    if (pendingProvider !== null || oauthInFlightRef.current) return;

    oauthInFlightRef.current = true;
    setAuthError(null);
    setPendingProvider(provider);

    if (pendingTimerRef.current !== null) {
      window.clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }

    try {
      const precheck = await precheckDeviceEligibility({
        authProvider: provider,
      });
      if (!precheck.allowed && precheck.errorCode) {
        if (precheck.errorCode !== 'DEVICE_ACCOUNT_LIMIT_REACHED') {
          void releaseDeviceSignupReservation();
          oauthInFlightRef.current = false;
          setAuthError(
            precheck.errorMessage ||
              'Signup security verification is temporarily unavailable. Please try again.'
          );
          setPendingProvider(null);
          return;
        }
        console.info(
          '[device-security] signup precheck deferred to the Supabase creation gate:',
          precheck.errorCode
        );
      }

      const { error } = await signInWithOAuth(provider, { next: nextPath });

      if (error) {
        void releaseDeviceSignupReservation();
        oauthInFlightRef.current = false;
        setAuthError(error);
        setPendingProvider(null);
        return;
      }

      // The browser normally navigates to the provider immediately. If that
      // navigation is blocked, never leave the button spinning forever.
      pendingTimerRef.current = window.setTimeout(() => {
        oauthInFlightRef.current = false;
        setPendingProvider(null);
        pendingTimerRef.current = null;
      }, 15000);
    } catch {
      void releaseDeviceSignupReservation();
      oauthInFlightRef.current = false;
      setAuthError(
        'We could not start sign-in. Check your connection and try again.'
      );
      setPendingProvider(null);
    }
  };

  return (
    <main className="relative grid min-h-[100dvh] w-full grid-cols-1 bg-[var(--color-background)] md:grid-cols-2">
      <button
        type="button"
        aria-label="Go back"
        onClick={handleBack}
        className="absolute left-5 top-5 z-10 cursor-pointer border-0 bg-transparent p-2 text-[var(--color-text-secondary)] transition-colors duration-150 hover:text-[var(--color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/30"
      >
        <ArrowLeft aria-hidden="true" className="h-5 w-5" strokeWidth={1.75} />
      </button>

      {/* Left Side: Full-Height Visual Area */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.55, ease: easeMinimal }}
        className="relative h-[28dvh] min-h-[180px] w-full overflow-hidden border-b border-[var(--color-border)] bg-[var(--color-accent-tint-soft)] md:h-auto md:min-h-[100dvh] md:border-b-0 md:border-r"
      >
        <img
          src={homeBannerUrl}
          alt="Mavly architectural preview"
          decoding="async"
          className="mavly-banner-img h-full w-full object-cover object-center"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[var(--color-background)]/20"
        />
      </motion.div>

      {/* Right Side: Framed Minimalist Login Card */}
      <section
        aria-label="Login options"
        className="flex flex-1 items-center justify-center bg-[var(--color-background)] px-4 py-10 sm:px-10 md:min-h-[100dvh]"
      >
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.45, delay: 0.06, ease: easeMinimal }}
          className="w-full max-w-[400px] rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 shadow-[var(--color-shadow-card)] sm:p-9"
        >
          {/* Mavly Brand Logo */}
          <div className="mb-7 flex justify-center">
            <MavlyLogo size="auth" onClick={onNavigateHome} />
          </div>

          {user && (
            <div className="mb-5 rounded-xl border border-[var(--color-accent)]/30 bg-[var(--color-accent-tint-soft)] p-3.5 text-[13px]">
              <p className="font-medium text-[var(--color-text-primary)]">
                Signed in as {user.email ?? 'Authenticated user'}
              </p>
              <div className="mt-2.5 flex items-center justify-between gap-2">
                {onNavigateDashboard && (
                  <button
                    type="button"
                    onClick={onNavigateDashboard}
                    className="inline-flex cursor-pointer items-center gap-1 font-medium text-[var(--color-accent)] hover:text-[var(--color-text-primary)]"
                  >
                    <span>Go to Dashboard</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="cursor-pointer text-[12px] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
                >
                  Sign out
                </button>
              </div>
            </div>
          )}

          {authError && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2 rounded-xl border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3 py-2.5 text-[12.5px] text-[var(--color-danger)]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{authError}</span>
            </div>
          )}

          {/* Two Authentication Buttons */}
          <div className="flex flex-col gap-3">
            <MavlyButton
              variant="secondary"
              size="lg"
              fullWidth
              disabled={!canAuthenticate}
              aria-busy={pendingProvider === 'google'}
              onClick={() => void handleOAuthLogin('google')}
            >
              <GoogleIcon muted={!canAuthenticate} />
              <span>
                {pendingProvider === 'google'
                  ? 'Redirecting to Google...'
                  : 'Continue with Google'}
              </span>
            </MavlyButton>

            <MavlyButton
              variant="secondary"
              size="lg"
              fullWidth
              disabled={!canAuthenticate}
              aria-busy={pendingProvider === 'github'}
              onClick={() => void handleOAuthLogin('github')}
            >
              <GitHubIcon muted={!canAuthenticate} />
              <span>
                {pendingProvider === 'github'
                  ? 'Redirecting to GitHub...'
                  : 'Continue with GitHub'}
              </span>
            </MavlyButton>
          </div>

          {/* Two Required Consent Checkboxes */}
          <div className="mt-6 space-y-3.5 border-t border-[var(--color-divider)] pt-6">
            <label className="group flex cursor-pointer items-start gap-3 select-none">
              <span className="relative mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center">
                <input
                  type="checkbox"
                  checked={isAgeConfirmed}
                  onChange={(e) => setIsAgeConfirmed(e.target.checked)}
                  className="peer sr-only"
                />
                <span
                  aria-hidden="true"
                  className={`flex h-[18px] w-[18px] items-center justify-center rounded-[5px] border transition-colors duration-150 peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--color-accent)]/25 peer-focus-visible:border-[var(--color-accent)] ${
                    isAgeConfirmed
                      ? 'border-[var(--color-accent)] bg-[var(--color-accent)]'
                      : 'border-[var(--color-border-strong)] bg-[var(--color-surface)] group-hover:border-[var(--color-accent)]/65'
                  }`}
                >
                  {isAgeConfirmed && (
                    <Check
                      className="h-3 w-3 text-[var(--color-accent-contrast)]"
                      strokeWidth={2.75}
                    />
                  )}
                </span>
              </span>
              <span className="text-[13.5px] leading-[1.45] text-[var(--color-text-secondary)]">
                I confirm that I am 18 years or older.
              </span>
            </label>

            <label className="group flex cursor-pointer items-start gap-3 select-none">
              <span className="relative mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center">
                <input
                  type="checkbox"
                  checked={isTermsAccepted}
                  onChange={(e) => setIsTermsAccepted(e.target.checked)}
                  className="peer sr-only"
                />
                <span
                  aria-hidden="true"
                  className={`flex h-[18px] w-[18px] items-center justify-center rounded-[5px] border transition-colors duration-150 peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--color-accent)]/25 peer-focus-visible:border-[var(--color-accent)] ${
                    isTermsAccepted
                      ? 'border-[var(--color-accent)] bg-[var(--color-accent)]'
                      : 'border-[var(--color-border-strong)] bg-[var(--color-surface)] group-hover:border-[var(--color-accent)]/65'
                  }`}
                >
                  {isTermsAccepted && (
                    <Check
                      className="h-3 w-3 text-[var(--color-accent-contrast)]"
                      strokeWidth={2.75}
                    />
                  )}
                </span>
              </span>
              <span className="text-[13.5px] leading-[1.45] text-[var(--color-text-secondary)]">
                I have read and agree to Mavly&apos;s{' '}
                <a
                  href="/terms"
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(event) => event.stopPropagation()}
                  className="font-medium text-[var(--color-text-primary)] underline decoration-[var(--color-border-strong)] underline-offset-2 transition-colors hover:text-[var(--color-accent)]"
                >
                  Terms and Conditions
                </a>
                .
              </span>
            </label>
          </div>
        </motion.div>
      </section>
    </main>
  );
};
