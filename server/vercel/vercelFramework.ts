/**
 * Framework detection for a generated customer website.
 *
 * Only frameworks that this Mavly generation pipeline can produce are
 * supported. Detection reads the generated `package.json`, lockfile and build
 * scripts. An unknown framework fails the deployment with a clear code; the
 * generated source is never rewritten to fit a different framework.
 */

export type SupportedFramework =
  | 'nextjs'
  | 'vite'
  | 'astro'
  | 'sveltekit'
  | 'nuxtjs'
  | 'static';

export interface FrameworkBuildConfig {
  framework: SupportedFramework;
  /** Vercel framework id, or null for a plain static output. */
  vercelFramework: SupportedFramework | null;
  installCommand: string;
  buildCommand: string | null;
  outputDirectory: string | null;
  devCommand?: string;
  /** Adds a minimal SPA fallback when the project has no vercel.json. */
  needsSpaFallback: boolean;
  runtime?: 'nodejs20.x' | null;
  packageManager: 'npm' | 'yarn' | 'pnpm' | 'bun';
}

export interface DetectionSuccess {
  ok: true;
  config: FrameworkBuildConfig;
  warnings: string[];
}

export interface DetectionFailure {
  ok: false;
  code: 'UNSUPPORTED_FRAMEWORK' | 'INVALID_PACKAGE_JSON' | 'MISSING_ENTRY_POINT';
  message: string;
  detected: string | null;
}

function readJson(content: Buffer | undefined): Record<string, unknown> | null {
  if (!content) return null;
  try {
    const parsed = JSON.parse(content.toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function readStringMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const output: Record<string, string> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (typeof val === 'string') output[key] = val;
  }
  return output;
}

function detectPackageManager(paths: Set<string>): FrameworkBuildConfig['packageManager'] {
  if (
    paths.has('pnpm-lock.yaml') ||
    paths.has('pnpm-workspace.yaml')
  ) {
    return 'pnpm';
  }
  if (paths.has('yarn.lock')) return 'yarn';
  if (paths.has('bun.lockb') || paths.has('bun.lock')) return 'bun';
  return 'npm';
}

function installCommandFor(manager: FrameworkBuildConfig['packageManager']): string {
  switch (manager) {
    case 'pnpm':
      return 'pnpm install --frozen-lockfile=false';
    case 'yarn':
      return 'yarn install';
    case 'bun':
      return 'bun install';
    default:
      return 'npm install';
  }
}

function runCommandFor(manager: FrameworkBuildConfig['packageManager'], script: string): string {
  switch (manager) {
    case 'pnpm':
      return `pnpm run ${script}`;
    case 'yarn':
      return `yarn ${script}`;
    case 'bun':
      return `bun run ${script}`;
    default:
      return `npm run ${script}`;
  }
}

/**
 * Detects the framework from the generated project root. `files` is keyed by
 * relative POSIX path and must already be filtered of build output.
 */
export function detectFramework(
  files: Map<string, Buffer>
): DetectionSuccess | DetectionFailure {
  const paths = new Set(files.keys());
  const warnings: string[] = [];

  const rootPackage = files.get('package.json');
  const packageJson = rootPackage ? readJson(rootPackage) : null;
  if (rootPackage && !packageJson) {
    return {
      ok: false,
      code: 'INVALID_PACKAGE_JSON',
      message: 'The generated package.json is not valid JSON.',
      detected: null,
    };
  }

  const dependencies = {
    ...readStringMap(packageJson?.dependencies),
    ...readStringMap(packageJson?.devDependencies),
  };
  const scripts = readStringMap(packageJson?.scripts);
  const manager = detectPackageManager(paths);
  const installCommand = installCommandFor(manager);

  const buildCommandFromScript = scripts.build
    ? runCommandFor(manager, 'build')
    : null;

  if (dependencies.next) {
    return {
      ok: true,
      warnings,
      config: {
        framework: 'nextjs',
        vercelFramework: 'nextjs',
        installCommand,
        buildCommand: buildCommandFromScript ?? 'npx next build',
        outputDirectory: '.next',
        needsSpaFallback: false,
        runtime: 'nodejs20.x',
        packageManager: manager,
      },
    };
  }

  if (dependencies.vite) {
    return {
      ok: true,
      warnings,
      config: {
        framework: 'vite',
        vercelFramework: 'vite',
        installCommand,
        buildCommand: buildCommandFromScript ?? 'npx vite build',
        outputDirectory: 'dist',
        needsSpaFallback: !paths.has('vercel.json'),
        packageManager: manager,
      },
    };
  }

  if (dependencies.astro) {
    return {
      ok: true,
      warnings,
      config: {
        framework: 'astro',
        vercelFramework: 'astro',
        installCommand,
        buildCommand: buildCommandFromScript ?? 'npx astro build',
        outputDirectory: 'dist',
        needsSpaFallback: false,
        packageManager: manager,
      },
    };
  }

  if (dependencies['@sveltejs/kit']) {
    return {
      ok: true,
      warnings,
      config: {
        framework: 'sveltekit',
        vercelFramework: 'sveltekit',
        installCommand,
        buildCommand: buildCommandFromScript ?? 'npx vite build',
        outputDirectory: 'build',
        needsSpaFallback: false,
        runtime: 'nodejs20.x',
        packageManager: manager,
      },
    };
  }

  if (dependencies.nuxt) {
    return {
      ok: true,
      warnings,
      config: {
        framework: 'nuxtjs',
        vercelFramework: 'nuxtjs',
        installCommand,
        buildCommand: buildCommandFromScript ?? 'npx nuxi build',
        outputDirectory: '.output',
        needsSpaFallback: false,
        runtime: 'nodejs20.x',
        packageManager: manager,
      },
    };
  }

  const hasStaticEntry =
    paths.has('index.html') || paths.has('public/index.html');
  if (!packageJson && hasStaticEntry) {
    return {
      ok: true,
      warnings,
      config: {
        framework: 'static',
        vercelFramework: null,
        installCommand,
        buildCommand: null,
        outputDirectory: paths.has('public/index.html') ? 'public' : '.',
        needsSpaFallback: false,
        packageManager: manager,
      },
    };
  }

  if (packageJson && !scripts.build && hasStaticEntry) {
    warnings.push('package.json has no build script; deploying as static files.');
    return {
      ok: true,
      warnings,
      config: {
        framework: 'static',
        vercelFramework: null,
        installCommand,
        buildCommand: null,
        outputDirectory: '.',
        needsSpaFallback: false,
        packageManager: manager,
      },
    };
  }

  const detected = Object.keys(dependencies).find((name) =>
    ['remix', '@remix-run/react', 'gatsby', 'angular', '@angular/core'].includes(name)
  );

  return {
    ok: false,
    code: 'UNSUPPORTED_FRAMEWORK',
    message: detected
      ? `The generated project uses ${detected}, which Mavly does not deploy yet.`
      : 'Mavly could not detect a supported framework in the generated project.',
    detected: detected ?? null,
  };
}

/**
 * Minimal SPA fallback for Vite/static projects without their own vercel.json.
 * This is build configuration, not a rewrite of the customer's source code.
 */
export function spaFallbackFile(): Buffer {
  return Buffer.from(
    JSON.stringify(
      {
        $schema: 'https://openapi.vercel.sh/vercel.json',
        rewrites: [{ source: '/((?!api/).*)', destination: '/index.html' }],
      },
      null,
      2
    ),
    'utf8'
  );
}
