import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';

export type ThemeMode = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'mavly-theme';
const COLOR_SCHEME_QUERY = '(prefers-color-scheme: dark)';
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const THEME_TRANSITION_DURATION_MS = 700;
const CSS_TRANSITION_CLASS = 'mavly-theme-transitioning';
const VT_CAPTURE_CLASS = 'mavly-theme-vt-capture';

interface ViewTransitionLike {
  ready: Promise<void>;
  finished: Promise<void>;
  skipTransition?: () => void;
}

type DocumentWithViewTransition = Document & {
  startViewTransition?: (updateCallback: () => void | Promise<void>) => ViewTransitionLike;
};

interface ThemeContextValue {
  theme: ThemeMode;
  setTheme: (next: ThemeMode) => void;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function readStoredTheme(): ThemeMode | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'light' || raw === 'dark') {
      return raw;
    }
  } catch {
    // Ignore storage read errors in restricted environments
  }
  return null;
}

function getSystemTheme(): ThemeMode {
  if (typeof window === 'undefined' || !window.matchMedia) return 'light';
  try {
    return window.matchMedia(COLOR_SCHEME_QUERY).matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  try {
    return window.matchMedia(REDUCED_MOTION_QUERY).matches;
  } catch {
    return false;
  }
}

function resolveInitialTheme(): ThemeMode {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.getAttribute('data-theme');
    if (attr === 'light' || attr === 'dark') {
      return attr;
    }
  }
  return readStoredTheme() ?? getSystemTheme();
}

function applyDocumentTheme(theme: ThemeMode): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.setAttribute('data-theme', theme);
  root.style.colorScheme = theme;
}

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [theme, setThemeState] = useState<ThemeMode>(resolveInitialTheme);
  const themeRef = useRef<ThemeMode>(theme);
  themeRef.current = theme;

  const transitionIdRef = useRef(0);
  const cleanupTimerRef = useRef<number | null>(null);

  const clearCleanupTimer = useCallback(() => {
    if (cleanupTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(cleanupTimerRef.current);
      cleanupTimerRef.current = null;
    }
  }, []);

  // Sync root attributes whenever theme changes
  useEffect(() => {
    applyDocumentTheme(theme);
  }, [theme]);

  useEffect(() => {
    return () => {
      clearCleanupTimer();
      if (typeof document !== 'undefined') {
        document.documentElement.classList.remove(CSS_TRANSITION_CLASS, VT_CAPTURE_CLASS);
      }
    };
  }, [clearCleanupTimer]);

  const commitThemeTransition = useCallback(
    (next: ThemeMode, persist: boolean) => {
      if (persist && typeof window !== 'undefined') {
        try {
          window.localStorage.setItem(THEME_STORAGE_KEY, next);
        } catch {
          // Ignore storage write errors in restricted environments
        }
      }

      if (next === themeRef.current) {
        applyDocumentTheme(next);
        return;
      }

      themeRef.current = next;

      if (typeof document === 'undefined') {
        setThemeState(next);
        return;
      }

      const root = document.documentElement;
      const shouldAnimate =
        !prefersReducedMotion() && document.visibilityState === 'visible';

      clearCleanupTimer();
      const transitionId = ++transitionIdRef.current;

      if (!shouldAnimate) {
        root.classList.remove(CSS_TRANSITION_CLASS, VT_CAPTURE_CLASS);
        applyDocumentTheme(next);
        setThemeState(next);
        return;
      }

      const docWithVt = document as DocumentWithViewTransition;

      const runCssFallback = () => {
        root.classList.remove(VT_CAPTURE_CLASS);
        root.classList.add(CSS_TRANSITION_CLASS);
        // Resolve transition styles on all existing elements before updating theme tokens
        void root.offsetHeight;
        applyDocumentTheme(next);
        setThemeState(next);

        cleanupTimerRef.current = window.setTimeout(() => {
          if (transitionIdRef.current === transitionId) {
            root.classList.remove(CSS_TRANSITION_CLASS);
            cleanupTimerRef.current = null;
          }
        }, THEME_TRANSITION_DURATION_MS + 60);
      };

      if (typeof docWithVt.startViewTransition === 'function') {
        root.classList.remove(CSS_TRANSITION_CLASS);
        root.classList.add(VT_CAPTURE_CLASS);

        try {
          const viewTransition = docWithVt.startViewTransition(() => {
            root.classList.add(VT_CAPTURE_CLASS);
            flushSync(() => {
              applyDocumentTheme(next);
              setThemeState(next);
            });
          });

          const finishCleanup = () => {
            if (transitionIdRef.current === transitionId) {
              root.classList.remove(VT_CAPTURE_CLASS);
              clearCleanupTimer();
            }
          };

          cleanupTimerRef.current = window.setTimeout(
            finishCleanup,
            THEME_TRANSITION_DURATION_MS + 180
          );

          viewTransition.ready?.catch(() => {});
          viewTransition.finished?.then(finishCleanup, finishCleanup);
          return;
        } catch {
          runCssFallback();
          return;
        }
      }

      runCssFallback();
    },
    [clearCleanupTimer]
  );

  // Follow OS preference automatically only when no manual preference is saved
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;

    const mediaQuery = window.matchMedia(COLOR_SCHEME_QUERY);
    const handleSystemChange = (event: MediaQueryListEvent) => {
      if (readStoredTheme() === null) {
        commitThemeTransition(event.matches ? 'dark' : 'light', false);
      }
    };

    const handleStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY) return;
      if (event.newValue === 'light' || event.newValue === 'dark') {
        commitThemeTransition(event.newValue, false);
      } else if (event.newValue === null) {
        commitThemeTransition(getSystemTheme(), false);
      }
    };

    window.addEventListener('storage', handleStorage);
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleSystemChange);
      return () => {
        window.removeEventListener('storage', handleStorage);
        mediaQuery.removeEventListener('change', handleSystemChange);
      };
    }

    return () => {
      window.removeEventListener('storage', handleStorage);
    };
  }, [commitThemeTransition]);

  const setTheme = useCallback(
    (next: ThemeMode) => {
      commitThemeTransition(next, true);
    },
    [commitThemeTransition]
  );

  const toggleTheme = useCallback(() => {
    const next: ThemeMode = themeRef.current === 'light' ? 'dark' : 'light';
    commitThemeTransition(next, true);
  }, [commitThemeTransition]);

  const value = useMemo<ThemeContextValue>(
    () => ({ theme, setTheme, toggleTheme }),
    [theme, setTheme, toggleTheme]
  );

  return (
    <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
  );
};

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return ctx;
}
