import React, { useMemo, useState } from 'react';
import { IllustrativeWebsitePreview } from './IllustrativeWebsitePreview';
import {
  INITIAL_SITE_SETTINGS,
  PREVIEW_PAGES,
  WORKSPACE_PREVIEW_STORAGE_KEY,
  type PreviewPageId,
  type WorkspaceSiteSettings,
} from './workspaceData';
import {
  createDefaultDesignSystem,
  parseDesignSystemInput,
  type ProjectDesignSystem,
} from '../../../shared/designSystem';
import {
  fontViewFromDesign,
  paletteViewFromDesign,
  themeViewFromDesign,
} from './designSystemView';

interface SavedPreviewSnapshot {
  themeId?: string;
  paletteId?: string;
  fontId?: string;
  designSystem?: unknown;
  siteSettings?: WorkspaceSiteSettings;
}

function isPreviewPageId(value: string | null): value is PreviewPageId {
  return PREVIEW_PAGES.some((p) => p.id === value);
}

export const WorkspaceStandalonePreviewPage: React.FC = () => {
  const initialPage = useMemo<PreviewPageId>(() => {
    if (typeof window === 'undefined') return 'home';
    const params = new URLSearchParams(window.location.search);
    const paramPage = params.get('page');
    return isPreviewPageId(paramPage) ? paramPage : 'home';
  }, []);

  const snapshot = useMemo<SavedPreviewSnapshot>(() => {
    if (typeof window === 'undefined') return {};
    try {
      const raw = window.localStorage.getItem(WORKSPACE_PREVIEW_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as SavedPreviewSnapshot) : {};
    } catch {
      return {};
    }
  }, []);

  const [activePage, setActivePage] = useState<PreviewPageId>(initialPage);

  const designSystem: ProjectDesignSystem = (() => {
    if (snapshot.designSystem) {
      const parsed = parseDesignSystemInput(snapshot.designSystem, {
        projectId: 'sample',
        fallback: createDefaultDesignSystem('sample'),
      });
      if (parsed.ok) return parsed.value;
    }
    return createDefaultDesignSystem('sample');
  })();
  const selectedTheme = themeViewFromDesign(designSystem);
  const selectedPalette = paletteViewFromDesign(designSystem);
  const selectedFont = fontViewFromDesign(designSystem);
  const siteSettings: WorkspaceSiteSettings =
    snapshot.siteSettings ?? INITIAL_SITE_SETTINGS;

  const handleNavigatePage = (nextPage: PreviewPageId) => {
    setActivePage(nextPage);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('page', nextPage);
      window.history.replaceState({}, '', url.toString());
    }
  };

  return (
    <div className="min-h-[100dvh] w-full bg-[var(--color-background)]">
      {/* Subtle honest preview notice bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-divider)] bg-[var(--color-surface)] px-3 py-2 text-[11.5px] text-[var(--color-text-muted)] sm:px-6">
        <span className="truncate font-medium text-[var(--color-text-secondary)]">
          Illustrative website preview ·{' '}
          <span className="capitalize text-[var(--color-text-primary)]">{activePage}</span>
        </span>
        <span className="shrink-0">Not published live</span>
      </div>

      <IllustrativeWebsitePreview
        activePage={activePage}
        onNavigatePage={handleNavigatePage}
        theme={selectedTheme}
        palette={selectedPalette}
        font={selectedFont}
        siteSettings={siteSettings}
        isMobileDevice={false}
        refreshVersion={0}
      />
    </div>
  );
};
