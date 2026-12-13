export type DashboardRoute =
  | '/dashboard'
  | '/dashboard/templates'
  | `/dashboard/templates/${string}`
  | '/dashboard/websites'
  | '/dashboard/credits'
  | '/dashboard/pricing'
  | '/dashboard/settings/account'
  | '/dashboard/settings/domains'
  | '/dashboard/settings/billing'
  | '/dashboard/settings/invoices'
  | '/dashboard/invite'
  | '/dashboard/docs'
  | '/dashboard/community';

export type TemplateKind =
  | 'ecommerce'
  | 'saas'
  | 'portfolio'
  | 'restaurant'
  | 'agency'
  | 'business';

export interface DashboardTemplate {
  id: TemplateKind;
  name: string;
  category: string;
  description: string;
}

export interface DemoWebsiteProject {
  id: string;
  name: string;
  category: string;
  templateKind: TemplateKind;
  updatedLabel: string;
  isSample: true;
}

export const DASHBOARD_TEMPLATES: readonly DashboardTemplate[] = [
  {
    id: 'ecommerce',
    name: 'E-commerce Store',
    category: 'Commerce',
    description: 'Editorial storefront with product grid and bag summary.',
  },
  {
    id: 'saas',
    name: 'SaaS Landing Page',
    category: 'SaaS',
    description: 'Product value proposition, workflow sections, and pricing.',
  },
  {
    id: 'portfolio',
    name: 'Portfolio Website',
    category: 'Portfolio',
    description: 'Spacious project showcase built for visual disciplines.',
  },
  {
    id: 'restaurant',
    name: 'Restaurant Website',
    category: 'Hospitality',
    description: 'Seasonal tasting menu, hours, and table reservation details.',
  },
  {
    id: 'agency',
    name: 'Agency Website',
    category: 'Agency',
    description: 'Studio capabilities, selected monographs, and client index.',
  },
  {
    id: 'business',
    name: 'Business Website',
    category: 'Corporate',
    description: 'Structured practice overview, leadership, and contact intake.',
  },
];

export const INITIAL_DEMO_WEBSITES: DemoWebsiteProject[] = [
  {
    id: 'studio-horizon',
    name: 'Studio Horizon',
    category: 'Portfolio',
    templateKind: 'portfolio',
    updatedLabel: 'Sample project · Updated 2d ago',
    isSample: true,
  },
  {
    id: 'atelier-nord',
    name: 'Atelier Nord Botanicals',
    category: 'Commerce',
    templateKind: 'ecommerce',
    updatedLabel: 'Sample project · Updated 4d ago',
    isSample: true,
  },
  {
    id: 'planflow-app',
    name: 'Planflow Workspace',
    category: 'SaaS',
    templateKind: 'saas',
    updatedLabel: 'Sample project · Updated 6d ago',
    isSample: true,
  },
  {
    id: 'osteria-verde',
    name: 'Osteria Verde',
    category: 'Hospitality',
    templateKind: 'restaurant',
    updatedLabel: 'Sample project · Updated 1w ago',
    isSample: true,
  },
  {
    id: 'kestrel-advisory',
    name: 'Kestrel Advisory',
    category: 'Corporate',
    templateKind: 'business',
    updatedLabel: 'Sample project · Updated 2w ago',
    isSample: true,
  },
];

export interface DemoDomainEntry {
  id: string;
  domain: string;
  projectName: string;
  type: 'Mavly Subdomain' | 'Custom Domain';
  statusLabel: string;
  isLocalPreview?: boolean;
}

export const INITIAL_DEMO_SUBDOMAINS: readonly DemoDomainEntry[] = [
  {
    id: 'domain-studio-horizon',
    domain: 'studio-horizon.mavly.xyz',
    projectName: 'Studio Horizon',
    type: 'Mavly Subdomain',
    statusLabel: 'Sample preview',
  },
  {
    id: 'domain-atelier-nord',
    domain: 'atelier-nord.mavly.xyz',
    projectName: 'Atelier Nord Botanicals',
    type: 'Mavly Subdomain',
    statusLabel: 'Sample preview',
  },
  {
    id: 'domain-planflow',
    domain: 'planflow.mavly.xyz',
    projectName: 'Planflow Workspace',
    type: 'Mavly Subdomain',
    statusLabel: 'Sample preview',
  },
];

export const DEMO_REFERRAL_PREVIEW_URL = 'https://mavly.xyz/?ref=demo';

export interface AccountProfileState {
  initials: string;
  name: string;
  email: string;
  roleLabel: string;
  avatarDataUrl: string | null;
}

export const DEMO_USER_PROFILE: AccountProfileState = {
  initials: 'DW',
  name: 'Demo Workspace',
  email: 'demo@mavly.example',
  roleLabel: 'Sample account',
  avatarDataUrl: null,
};
