export const PROJECT_WORKSPACE_ROUTE = '/projectworkspace';
export const PROJECT_WORKSPACE_PREVIEW_ROUTE = '/projectworkspace/preview';
export const WORKSPACE_PREVIEW_STORAGE_KEY = 'mavly_workspace_preview_snapshot';

export type WorkspaceMode = 'preview' | 'dashboard';
export type WorkspaceDashboardTab =
  | 'database'
  | 'domains'
  | 'versions'
  | 'analytics'
  | 'code'
  | 'connectors'
  | 'settings';
export type PreviewDevice = 'desktop' | 'tablet' | 'mobile';
export type PreviewPageId = 'home' | 'about' | 'services' | 'contact';

export interface WorkspaceMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  attachmentName?: string;
  includesSiteStructure?: boolean;
  isDemoResponse?: boolean;
}

export interface PaletteSwatch {
  label: string;
  hex: string;
}

export interface ColorPalettePreset {
  id: string;
  name: string;
  description: string;
  background: string;
  surface: string;
  accent: string;
  accentContrast: string;
  text: string;
  muted: string;
  softSurface: string;
  border: string;
  swatches: readonly PaletteSwatch[];
}

export interface ThemePreset {
  id: string;
  name: string;
  subtitle: string;
  radiusClass: string;
  buttonRadiusClass: string;
  headingTracking: string;
  borderWidthClass: string;
  surfaceTint: string;
  cardShadowClass?: string;
}

export interface FontPreset {
  id: string;
  label: string;
  headingFont: string;
  bodyFont: string;
  headingFamily: string;
  bodyFamily: string;
}

export interface SiteStructurePageNode {
  id: PreviewPageId;
  title: string;
  sections: readonly string[];
}

export interface WorkspaceSiteSettings {
  siteTitle: string;
  siteDescription: string;
  showAttribution: boolean;
  faviconDataUrl: string | null;
  socialImageDataUrl: string | null;
}

export const INITIAL_USER_PROMPT =
  'Create a modern website for my business.';

export const INITIAL_WORKSPACE_MESSAGES: WorkspaceMessage[] = [
  {
    id: 'msg-user-1',
    role: 'user',
    content: INITIAL_USER_PROMPT,
    timestamp: 'Sample prompt',
  },
  {
    id: 'msg-assistant-1',
    role: 'assistant',
    content:
      "I'll help you build a refined website for your business. Here's the proposed site structure.",
    timestamp: 'Preview direction',
    includesSiteStructure: true,
  },
];

export const DEFAULT_COLOR_PALETTE: ColorPalettePreset = {
  id: 'verdant-sage',
  name: 'Verdant Sage',
  description: 'Porcelain canvas balanced with restrained forest tones',
  background: '#FAFAF8',
  surface: '#FFFFFF',
  accent: '#576A5A',
  accentContrast: '#FFFFFF',
  text: '#181C19',
  muted: '#6E776F',
  softSurface: '#DEE5DD',
  border: 'rgba(24, 28, 25, 0.11)',
  swatches: [
    { label: 'Canvas', hex: '#FAFAF8' },
    { label: 'Surface', hex: '#FFFFFF' },
    { label: 'Accent', hex: '#576A5A' },
    { label: 'Ink', hex: '#181C19' },
    { label: 'Tint', hex: '#DEE5DD' },
  ],
};

export const DEFAULT_THEME_PRESET: ThemePreset = {
  id: 'architectural-porcelain',
  name: 'Architectural Porcelain',
  subtitle: 'Measured 1px borders and balanced editorial radii',
  radiusClass: 'rounded-xl',
  buttonRadiusClass: 'rounded-lg',
  headingTracking: '-0.028em',
  borderWidthClass: 'border',
  surfaceTint: 'default',
};

export const DEFAULT_FONT_PRESET: FontPreset = {
  id: 'dm-sans-inter',
  label: 'DM Sans + Inter',
  headingFont: 'DM Sans',
  bodyFont: 'Inter',
  headingFamily: "'DM Sans', sans-serif",
  bodyFamily: "'Inter', sans-serif",
};

export const SITE_STRUCTURE_NODES: readonly SiteStructurePageNode[] = [
  {
    id: 'home',
    title: 'Home',
    sections: ['Hero', 'About', 'Features', 'Contact'],
  },
  {
    id: 'about',
    title: 'About',
    sections: ['Studio Story', 'Principles', 'Leadership'],
  },
  {
    id: 'services',
    title: 'Services',
    sections: ['Capabilities', 'Engagement Model', 'FAQ'],
  },
  {
    id: 'contact',
    title: 'Contact',
    sections: ['Direct Inquiry', 'Office Hours', 'Location'],
  },
];

export const PREVIEW_PAGES: readonly { id: PreviewPageId; label: string }[] = [
  { id: 'home', label: 'Home' },
  { id: 'about', label: 'About' },
  { id: 'services', label: 'Services' },
  { id: 'contact', label: 'Contact' },
];

export const INITIAL_SITE_SETTINGS: WorkspaceSiteSettings = {
  siteTitle: 'Atelier Nord Advisory',
  siteDescription:
    'Independent strategy and architectural design studio helping modern teams build lasting digital products.',
  showAttribution: true,
  faviconDataUrl: null,
  socialImageDataUrl: null,
};

export const ILLUSTRATIVE_PREVIEW_URL =
  'https://atelier-nord-preview.mavly.xyz';

