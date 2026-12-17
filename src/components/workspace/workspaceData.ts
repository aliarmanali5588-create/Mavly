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
export type LeftPanelView = 'conversation' | 'style';
export type StyleSubScreen =
  | 'overview'
  | 'colors'
  | 'typography'
  | 'visual'
  | 'components'
  | 'advanced';
export type PreviewDevice = 'desktop' | 'tablet' | 'mobile';
export type PreviewPageId = 'home' | 'about' | 'services' | 'contact';

export interface WorkspaceMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  attachmentName?: string;
  includesVisualDirection?: boolean;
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
      "I'll help you build a refined website for your business. Here's the proposed visual direction and site structure.",
    timestamp: 'Preview direction',
    includesVisualDirection: true,
  },
];

export const COLOR_PALETTE_PRESETS: readonly ColorPalettePreset[] = [
  {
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
  },
  {
    id: 'nordic-slate',
    name: 'Nordic Slate',
    description: 'Architectural mist with deep coastal slate highlights',
    background: '#F6F8F9',
    surface: '#FFFFFF',
    accent: '#344E5C',
    accentContrast: '#FFFFFF',
    text: '#162026',
    muted: '#64727A',
    softSurface: '#DCE5E9',
    border: 'rgba(22, 32, 38, 0.11)',
    swatches: [
      { label: 'Canvas', hex: '#F6F8F9' },
      { label: 'Surface', hex: '#FFFFFF' },
      { label: 'Accent', hex: '#344E5C' },
      { label: 'Ink', hex: '#162026' },
      { label: 'Tint', hex: '#DCE5E9' },
    ],
  },
  {
    id: 'terracotta-linen',
    name: 'Terracotta Linen',
    description: 'Warm gallery linen paired with kiln-fired clay',
    background: '#FAF7F3',
    surface: '#FFFFFF',
    accent: '#8D4F3E',
    accentContrast: '#FFFFFF',
    text: '#231A17',
    muted: '#7B6B65',
    softSurface: '#EFE2DA',
    border: 'rgba(35, 26, 23, 0.11)',
    swatches: [
      { label: 'Canvas', hex: '#FAF7F3' },
      { label: 'Surface', hex: '#FFFFFF' },
      { label: 'Accent', hex: '#8D4F3E' },
      { label: 'Ink', hex: '#231A17' },
      { label: 'Tint', hex: '#EFE2DA' },
    ],
  },
  {
    id: 'espresso-stone',
    name: 'Espresso Stone',
    description: 'Editorial parchment anchored by warm umber contrast',
    background: '#F8F6F2',
    surface: '#FFFFFF',
    accent: '#594838',
    accentContrast: '#FFFFFF',
    text: '#1D1814',
    muted: '#736A61',
    softSurface: '#E8E1D8',
    border: 'rgba(29, 24, 20, 0.11)',
    swatches: [
      { label: 'Canvas', hex: '#F8F6F2' },
      { label: 'Surface', hex: '#FFFFFF' },
      { label: 'Accent', hex: '#594838' },
      { label: 'Ink', hex: '#1D1814' },
      { label: 'Tint', hex: '#E8E1D8' },
    ],
  },
  {
    id: 'midnight-indigo',
    name: 'Midnight Indigo',
    description: 'Crisp studio paper with measured Prussian indigo',
    background: '#F7F8FA',
    surface: '#FFFFFF',
    accent: '#3B456B',
    accentContrast: '#FFFFFF',
    text: '#141724',
    muted: '#666B7D',
    softSurface: '#DFE3EE',
    border: 'rgba(20, 23, 36, 0.11)',
    swatches: [
      { label: 'Canvas', hex: '#F7F8FA' },
      { label: 'Surface', hex: '#FFFFFF' },
      { label: 'Accent', hex: '#3B456B' },
      { label: 'Ink', hex: '#141724' },
      { label: 'Tint', hex: '#DFE3EE' },
    ],
  },
];

export const THEME_PRESETS: readonly ThemePreset[] = [
  {
    id: 'architectural-porcelain',
    name: 'Architectural Porcelain',
    subtitle: 'Measured 1px borders and balanced editorial radii',
    radiusClass: 'rounded-xl',
    buttonRadiusClass: 'rounded-lg',
    headingTracking: '-0.028em',
    borderWidthClass: 'border',
    surfaceTint: 'default',
  },
  {
    id: 'editorial-sharp',
    name: 'Editorial Sharp',
    subtitle: 'Crisp geometric framing with minimal corner rounding',
    radiusClass: 'rounded-sm',
    buttonRadiusClass: 'rounded-sm',
    headingTracking: '-0.032em',
    borderWidthClass: 'border',
    surfaceTint: 'contrast',
  },
  {
    id: 'soft-atelier',
    name: 'Soft Atelier',
    subtitle: 'Generous corner softness and gentle surface warmth',
    radiusClass: 'rounded-2xl',
    buttonRadiusClass: 'rounded-xl',
    headingTracking: '-0.02em',
    borderWidthClass: 'border',
    surfaceTint: 'tinted',
  },
  {
    id: 'structured-mono',
    name: 'Structured Grid',
    subtitle: 'Clean modular blocks with pronounced hairline grid lines',
    radiusClass: 'rounded-md',
    buttonRadiusClass: 'rounded-md',
    headingTracking: '-0.024em',
    borderWidthClass: 'border-[1.5px]',
    surfaceTint: 'default',
  },
];

export const FONT_PRESETS: readonly FontPreset[] = [
  {
    id: 'dm-sans-inter',
    label: 'DM Sans + Inter',
    headingFont: 'DM Sans',
    bodyFont: 'Inter',
    headingFamily: "'DM Sans', sans-serif",
    bodyFamily: "'Inter', sans-serif",
  },
  {
    id: 'inter-open-sans',
    label: 'Inter + Open Sans',
    headingFont: 'Inter',
    bodyFont: 'Open Sans',
    headingFamily: "'Inter', sans-serif",
    bodyFamily: "'Open Sans', sans-serif",
  },
  {
    id: 'manrope-dm-sans',
    label: 'Manrope + DM Sans',
    headingFont: 'Manrope',
    bodyFont: 'DM Sans',
    headingFamily: "'Manrope', sans-serif",
    bodyFamily: "'DM Sans', sans-serif",
  },
  {
    id: 'public-sans-inter',
    label: 'Public Sans + Inter',
    headingFont: 'Public Sans',
    bodyFont: 'Inter',
    headingFamily: "'Public Sans', sans-serif",
    bodyFamily: "'Inter', sans-serif",
  },
  {
    id: 'dm-sans-pair',
    label: 'DM Sans + DM Sans',
    headingFont: 'DM Sans',
    bodyFont: 'DM Sans',
    headingFamily: "'DM Sans', sans-serif",
    bodyFamily: "'DM Sans', sans-serif",
  },
];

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

