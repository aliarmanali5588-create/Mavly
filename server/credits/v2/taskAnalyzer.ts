/**
 * Hybrid task analyzer for the Credit Engine V2.
 *
 * Classification and complexity are used only for preflight estimation and
 * budget planning. Final billing always uses measured actual costs. This
 * analyzer never invents a dollar or credit cost; it only records the category,
 * complexity and classification confidence for auditing.
 */

export type TaskCategory =
  | 'new_website'
  | 'landing_page'
  | 'multi_page_website'
  | 'saas_website'
  | 'existing_site_edit'
  | 'small_ui_change'
  | 'large_redesign'
  | 'new_page'
  | 'code_repair'
  | 'refactor'
  | 'other';

export type TaskComplexity = 'simple' | 'medium' | 'complex' | 'very_complex';

export interface TaskAnalyzeInput {
  prompt?: string | null;
  operationType?: string | null;
  isNewProject?: boolean;
  projectContext?: {
    pageCount?: number;
    fileCount?: number;
    hasDatabase?: boolean;
    hasAuth?: boolean;
    hasPayments?: boolean;
    isMultiPage?: boolean;
  };
}

export interface TaskAnalysis {
  category: TaskCategory;
  complexity: TaskComplexity;
  confidence: number;
  signals: string[];
  isFallback: boolean;
}

interface CategoryRule {
  category: TaskCategory;
  patterns: RegExp[];
  baseWeight: number;
}

const CATEGORY_RULES: CategoryRule[] = [
  {
    category: 'saas_website',
    patterns: [/\bsaas\b/i, /\bdashboard\b/i, /\bsubscription\b/i, /\bstripe\b/i, /\bmulti[- ]tenant\b/i],
    baseWeight: 0.35,
  },
  {
    category: 'multi_page_website',
    patterns: [
      /\bmulti[- ]page\b/i,
      /\bmultiple pages\b/i,
      /\b[3-9]\+? pages\b/i,
      /\bsite with .* pages\b/i,
      /\bblog\b.*\babout\b/i,
    ],
    baseWeight: 0.32,
  },
  {
    category: 'landing_page',
    patterns: [/\blanding page\b/i, /\bone[- ]page\b/i, /\bsingle page\b/i, /\bhero section\b/i],
    baseWeight: 0.34,
  },
  {
    category: 'new_website',
    patterns: [
      /\bcreate (a|an|new)? ?website\b/i,
      /\bbuild (a|an|new)? ?website\b/i,
      /\bnew website\b/i,
      /\bfrom scratch\b/i,
      /\bgenerate (a|an)? ?site\b/i,
    ],
    baseWeight: 0.28,
  },
  {
    category: 'large_redesign',
    patterns: [/\bredesign\b/i, /\boverhaul\b/i, /\brebrand\b/i, /\bmodernize\b/i, /\bcomplete revamp\b/i],
    baseWeight: 0.36,
  },
  {
    category: 'small_ui_change',
    patterns: [
      /\bchange (the )?colou?r\b/i,
      /\bupdate (the )?(text|copy|label|button|font|spacing|padding|margin)\b/i,
      /\bsmall (ui|visual|style) change\b/i,
      /\btweak\b/i,
      /\bmini(mal)? change\b/i,
    ],
    baseWeight: 0.38,
  },
  {
    category: 'new_page',
    patterns: [/\badd (a |an )?(new )?(page|route|screen)\b/i, /\bcreate (a |an )?(new )?(page|route)\b/i, /\bnew page\b/i],
    baseWeight: 0.36,
  },
  {
    category: 'code_repair',
    patterns: [/\bfix\b/i, /\bbug\b/i, /\berror\b/i, /\bbroken\b/i, /\bnot working\b/i, /\bcrash/i, /\brepair\b/i],
    baseWeight: 0.30,
  },
  {
    category: 'refactor',
    patterns: [/\brefactor\b/i, /\bclean up\b/i, /\breorganize\b/i, /\brestructure\b/i, /\bextract\b/i],
    baseWeight: 0.30,
  },
  {
    category: 'existing_site_edit',
    patterns: [
      /\bedit\b/i,
      /\bupdate\b/i,
      /\bmodify\b/i,
      /\bchange\b/i,
      /\badd .* to (the|my) (site|website|project)\b/i,
    ],
    baseWeight: 0.18,
  },
];

const SIMPLE_SIGNALS = [/\bcolou?r\b/i, /\btext\b/i, /\blabel\b/i, /\bbutton\b/i, /\btypo\b/i, /\bfont\b/i]

function complexityFromMetrics(input: TaskAnalyzeInput, category: TaskCategory): TaskComplexity {
  const prompt = input.prompt ?? '';
  const ctx = input.projectContext ?? {};
  const pageCount = ctx.pageCount ?? 0;
  const fileCount = ctx.fileCount ?? 0;
  let score = 0;

  if (/\b(entire|whole|full|complete)\b/i.test(prompt)) score += 2;
  if (/\b(redesign|overhaul|rebrand|revamp)\b/i.test(prompt)) score += 2;
  if (/\b(complex|advanced|enterprise)\b/i.test(prompt)) score += 2;
  if (/\b(many|multiple|several)\b/i.test(prompt)) score += 1;
  if (/\b(database|auth|authentication|payment|payments|api|integration)\b/i.test(prompt)) score += 1;
  if (ctx.hasDatabase) score += 1;
  if (ctx.hasAuth) score += 1;
  if (ctx.hasPayments) score += 1;
  if (pageCount >= 8) score += 2;
  else if (pageCount >= 4) score += 1;
  if (fileCount >= 30) score += 2;
  else if (fileCount >= 10) score += 1;
  if (SIMPLE_SIGNALS.some((pattern) => pattern.test(prompt)) && prompt.length < 80) score -= 1;

  if (category === 'saas_website' || category === 'large_redesign') score += 2;
  else if (category === 'multi_page_website' || category === 'new_website') score += 1;
  else if (category === 'small_ui_change') score -= 1;

  if (score <= 0) return 'simple';
  if (score <= 2) return 'medium';
  if (score <= 4) return 'complex';
  return 'very_complex';
}

export function analyzeTask(input: TaskAnalyzeInput): TaskAnalysis {
  const prompt = (input.prompt ?? '').trim();
  const operationType = (input.operationType ?? '').trim().toLowerCase();
  const signals: string[] = [];
  const scores = new Map<TaskCategory, number>();

  for (const rule of CATEGORY_RULES) {
    let matched = 0;
    for (const pattern of rule.patterns) {
      if (pattern.test(prompt)) matched += 1;
    }
    if (matched > 0) {
      scores.set(rule.category, rule.baseWeight + Math.min(matched - 1, 3) * 0.08);
      signals.push(`${rule.category}:matched:${matched}`);
    }
  }

  if (operationType.includes('launch') || operationType.includes('create')) {
    scores.set('new_website', (scores.get('new_website') ?? 0) + 0.25);
    signals.push('operation_type:new');
  } else if (operationType.includes('edit') || operationType.includes('follow')) {
    scores.set('existing_site_edit', (scores.get('existing_site_edit') ?? 0) + 0.2);
    signals.push('operation_type:edit');
  }

  if (input.isNewProject === true) {
    scores.set('new_website', (scores.get('new_website') ?? 0) + 0.2);
    signals.push('context:new_project');
  }

  const ctx = input.projectContext ?? {};
  if (ctx.isMultiPage === true || (ctx.pageCount ?? 0) >= 3) {
    scores.set('multi_page_website', (scores.get('multi_page_website') ?? 0) + 0.15);
    signals.push('context:multi_page');
  }
  if (ctx.hasDatabase && ctx.hasAuth) {
    scores.set('saas_website', (scores.get('saas_website') ?? 0) + 0.12);
    signals.push('context:saas_features');
  }

  let category: TaskCategory = 'other';
  let best = 0;
  for (const [candidate, score] of scores) {
    if (score > best) {
      best = score;
      category = candidate;
    }
  }

  const isFallback = category === 'other';
  if (isFallback) {
    category =
      input.isNewProject === true
        ? 'new_website'
        : operationType.includes('edit')
          ? 'existing_site_edit'
          : 'other';
  }

  const matchedCount = signals.length;
  let confidence = isFallback ? 0.2 : Math.min(0.95, 0.4 + best + matchedCount * 0.04);
  if (!prompt) confidence = Math.min(confidence, 0.3);

  const complexity = complexityFromMetrics(input, category);
  return {
    category,
    complexity,
    confidence: Number(confidence.toFixed(2)),
    signals,
    isFallback,
  };
}
