import {
  FONT_CATALOG,
  PALETTE_PRESETS,
  THEME_PRESETS_CONFIG,
  parseDesignSystemInput,
  type ProjectDesignSystem,
} from '../../shared/designSystem.ts';

export type AiThemeResult =
  | { ok: true; design: ProjectDesignSystem }
  | { ok: false; status: number; code: string; message: string };

function extractJson(text: string): unknown {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * Optional AI theme generation. The model returns structured JSON only and
 * every field is validated by the same schema as manual edits. No generated
 * code or HTML is accepted.
 */
export async function generateAiTheme(input: {
  description: string;
  current: ProjectDesignSystem;
}): Promise<AiThemeResult> {
  const apiKey =
    process.env.GEMINI_API_KEY?.trim() ||
    process.env.GOOGLE_API_KEY?.trim() ||
    '';
  if (!apiKey) {
    return {
      ok: false,
      status: 503,
      code: 'AI_THEME_UNAVAILABLE',
      message:
        'AI theme generation is not configured. Set GEMINI_API_KEY on the server or use the manual theme, palette and font controls.',
    };
  }

  const allowedThemes = THEME_PRESETS_CONFIG.map((p) => p.id).join(', ');
  const allowedFonts = FONT_CATALOG.map((f) => `${f.family} (${f.weights.join('/')})`).join(', ');
  const paletteSummary = PALETTE_PRESETS.map((p) => `${p.id}: ${p.name}`).join('; ');

  const prompt = `You are a website design system generator for Mavly.
Return ONLY one JSON object matching the ProjectDesignSystem schema. Do not include markdown, code, HTML or explanations.
Use this exact shape:
{
  "themePreset": one of [${allowedThemes}],
  "colorPalette": "custom",
  "colors": {
    "pageBackground": "#RRGGBB", "surfacePrimary": "#RRGGBB", "surfaceSecondary": "#RRGGBB",
    "sectionBackground": "#RRGGBB", "textPrimary": "#RRGGBB", "textSecondary": "#RRGGBB",
    "textMuted": "#RRGGBB", "accentPrimary": "#RRGGBB", "accentSecondary": "#RRGGBB",
    "accentHover": "#RRGGBB", "accentTint": "#RRGGBB", "borderPrimary": "#RRGGBB",
    "borderSecondary": "#RRGGBB", "inputBackground": "#RRGGBB", "focusRing": "#RRGGBB",
    "headingColor": "#RRGGBB", "linkColor": "#RRGGBB"
  },
  "typography": {
    "headingFontFamily": one of supported fonts,
    "bodyFontFamily": one of supported fonts,
    "headingFontWeight": number, "bodyFontWeight": number,
    "headingLineHeight": number, "bodyLineHeight": number,
    "headingLetterSpacing": "-0.02em", "bodyLetterSpacing": "0em"
  },
  "layout": {
    "layoutPreset": "balanced-editorial" | "sharp-editorial" | "soft-atelier" | "modular-grid",
    "containerWidth": "1120px", "sectionSpacing": "96px", "contentSpacing": "24px",
    "gridColumns": number, "gridGap": "24px", "cardRadius": "12px", "buttonRadius": "8px",
    "inputRadius": "8px", "borderWidth": "1px",
    "shadowPreset": "none" | "soft" | "medium" | "strong",
    "cardStyle": "elevated" | "outlined" | "soft" | "grid" | "flat",
    "buttonStyle": "solid" | "outlined" | "square" | "pill" | "rounded"
  }
}
Supported fonts: ${allowedFonts}.
Existing palette presets for reference: ${paletteSummary}.
Ensure body and heading text have strong contrast against backgrounds. Preserve content and layout choices.
Current design reference:
${JSON.stringify({ themePreset: input.current.themePreset, colorPalette: input.current.colorPalette, colors: input.current.colors, typography: input.current.typography, layout: input.current.layout })}
User request:
${input.description}`;

  try {
    const genai = (await import('@google/genai')) as {
      GoogleGenAI: new (options: { apiKey: string }) => {
        models: {
          generateContent(input: {
            model: string;
            contents: string;
            config?: Record<string, unknown>;
          }): Promise<{ text?: string }>;
        };
      };
    };
    const ai = new genai.GoogleGenAI({ apiKey });
    const result = await ai.models.generateContent({
      model: process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        temperature: 0.4,
        maxOutputTokens: 2048,
      },
    });
    const raw = extractJson(result.text ?? '');
    if (!raw || typeof raw !== 'object') {
      return {
        ok: false,
        status: 502,
        code: 'AI_THEME_INVALID_RESPONSE',
        message: 'The AI returned an invalid theme. Please try again.',
      };
    }
    const parsed = parseDesignSystemInput(raw, {
      projectId: input.current.projectId,
      revision: input.current.revision,
      fallback: input.current,
    });
    if (!parsed.ok) {
      return {
        ok: false,
        status: 502,
        code: 'AI_THEME_VALIDATION_FAILED',
        message: `The AI theme failed validation: ${parsed.errors.slice(0, 2).join(' ')}`,
      };
    }
    return {
      ok: true,
      design: {
        ...parsed.value,
        colorPalette: 'custom',
      },
    };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      code: 'AI_THEME_GENERATION_FAILED',
      message: `AI theme generation failed: ${err instanceof Error ? err.message : 'unknown error'}`,
    };
  }
}
