import { fileURLToPath } from 'node:url';
import js from '@eslint/js';
import nextPlugin from '@next/eslint-plugin-next';
import prettier from 'eslint-config-prettier';
import { createNodeResolver, flatConfigs as importConfigs } from 'eslint-plugin-import-x';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const root = fileURLToPath(new URL('.', import.meta.url));

// Every TypeScript project that ESLint may type-check against. A file must belong to one of them.
const projects = [
  'apps/api/tsconfig.test.json',
  'apps/panel/tsconfig.json',
  'apps/storefront/tsconfig.json',
  'apps/worker/tsconfig.test.json',
  'packages/database/tsconfig.test.json',
  'packages/domain/tsconfig.test.json',
  'packages/guest-theme/tsconfig.json',
  'packages/payments/tsconfig.test.json',
  'packages/sample-data/tsconfig.test.json',
];

const tsFiles = ['**/*.{ts,tsx,mts,cts}'];
const scriptFiles = ['**/*.{js,mjs,cjs}'];

/** Workspace packages that code may never reach into through a path, only through the package name. */
const deepWorkspaceImport = {
  // The sanctioned subpaths (see the packages' `exports` maps): `@qr/guest-theme/<name>.css`, and
  // the payments service's and the simulator's halves of @qr/payments (restricted below).
  group: ['@qr/*/*', '!@qr/guest-theme/*.css', '!@qr/payments/service', '!@qr/payments/simulator'],
  message: 'Import workspace packages by name only; deep paths bypass the package boundary.',
};

/** Selectors for every way, besides the two helpers, to set the tenant context (see below). */
function tenantContextSelectors() {
  const message =
    'Set the tenant context only through scopeToTenantOf (apps/api/src/database.ts) or ' +
    'withTenant (packages/database/src/tenant-context.ts).';
  const text = [/set_config/i, /qr\s*\.\s*tenant/i, /PGOPTIONS/i, /[?&]options=/i];
  const pattern = (regex) => '/' + regex.source + '/' + regex.flags;
  return [
    ...text.flatMap((regex) => [
      { selector: `Literal[value=${pattern(regex)}]`, message },
      { selector: `TemplateElement[value.raw=${pattern(regex)}]`, message },
    ]),
    { selector: "Identifier[name='PGOPTIONS']", message },
    { selector: "Property[key.value='PGOPTIONS']", message },
    // Session options on a connection config (`new Pool({ options: '-c …' })`), whatever value.
    {
      selector: "NewExpression[callee.name=/^(Pool|Client)$/] Property[key.name='options']",
      message,
    },
    {
      selector:
        "NewExpression[callee.property.name=/^(Pool|Client)$/] Property[key.name='options']",
      message,
    },
    { selector: "Property[key.name='options'][value.type=/^(Literal|TemplateLiteral)$/]", message },
  ];
}

/**
 * The halves of @qr/payments that hold the opening of sealed data (private keys), the provider
 * adapters and the simulator's server. Only the payments service (apps/worker) and tests and lab
 * tooling may import them; packages/payments/test/unit/boundary.test.ts checks the same.
 */
const paymentsServiceOnly = {
  group: ['@qr/payments/service', '@qr/payments/simulator'],
  message: 'Only the payments service opens sealed data or talks to providers (docs/tahsilat.md).',
};

/** Builds a `no-restricted-imports` rule that forbids the given workspace packages. */
function forbidImports(patterns) {
  return { 'no-restricted-imports': ['error', { patterns: [deepWorkspaceImport, ...patterns] }] };
}

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/.next/**',
      '**/.local/**',
      '**/node_modules/**',
      '**/next-env.d.ts',
      '**/test-results/**',
      '**/playwright-report/**',
      'apps/storefront/public/**',
      'reports/**',
      'research_notes/**',
    ],
  },
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },

  // Baseline for all JavaScript and TypeScript.
  js.configs.recommended,
  importConfigs.recommended,
  {
    settings: {
      'import-x/extensions': ['.ts', '.tsx', '.mts', '.js', '.mjs'],
      // NodeNext sources import `./x.js` for a `./x.ts` file, hence the extension alias.
      'import-x/resolver-next': [
        createNodeResolver({
          extensions: ['.ts', '.tsx', '.mts', '.js', '.mjs', '.json'],
          extensionAlias: { '.js': ['.ts', '.tsx', '.js'], '.mjs': ['.mts', '.mjs'] },
          conditionNames: ['types', 'import', 'node', 'default'],
        }),
      ],
    },
    rules: {
      eqeqeq: ['error', 'always'],
      'no-var': 'error',
      'prefer-const': 'error',
      // Best-effort storage and cleanup calls are written as an empty `catch {}` on purpose.
      'no-empty': ['error', { allowEmptyCatch: true }],
      'import-x/no-duplicates': 'error',
      'import-x/no-self-import': 'error',
      'import-x/no-useless-path-segments': 'error',
      // Forbids reaching into a sibling package through `../../other/src`.
      'import-x/no-relative-packages': 'error',
      'import-x/no-extraneous-dependencies': [
        'error',
        { devDependencies: true, optionalDependencies: false, peerDependencies: false },
      ],
      'import-x/no-cycle': 'error',
      'import-x/first': 'error',
      // Resolution of `.js` specifiers to `.ts` sources and workspace links is tsc's job, and a
      // missing module already fails `pnpm build`. Re-checking it here only duplicates errors.
      'import-x/no-unresolved': 'off',
      // TypeScript knows which names a module exports, and `export default` is required by Next.
      'import-x/named': 'off',
      'import-x/default': 'off',
      'import-x/namespace': 'off',
      'import-x/no-named-as-default': 'off',
      'import-x/no-named-as-default-member': 'off',
    },
  },

  // Type-aware TypeScript rules.
  {
    files: tsFiles,
    extends: [...tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: { project: projects, tsconfigRootDir: root },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'separate-type-imports' },
      ],
      '@typescript-eslint/consistent-type-exports': 'error',
      '@typescript-eslint/no-import-type-side-effects': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': [
        'error',
        { requireDefaultForNonUnion: true },
      ],
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },

  // Plain JavaScript (config files and scripts) is not part of any tsconfig, so no type information.
  {
    files: scriptFiles,
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['apps/api/**/*.ts', 'apps/worker/**/*.ts', 'packages/**/*.ts'],
    languageOptions: { globals: globals.node },
  },

  // Storefront application code: React, hooks, accessibility and Next.js. The Playwright specs
  // and config are plain Node and Playwright code, so they are left out.
  ...[
    react.configs.flat.recommended,
    react.configs.flat['jsx-runtime'],
    {
      plugins: { 'react-hooks': reactHooks },
      // Only the two classic rules. The rest of the v7 preset is built for the React Compiler
      // (set-state-in-effect, refs, purity); this project does not use it, and its flagged patterns
      // (restoring sessionStorage after mount to stay hydration-safe) are deliberate.
      rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'error' },
    },
    jsxA11y.flatConfigs.recommended,
    {
      plugins: { '@next/next': nextPlugin },
      settings: { react: { version: 'detect' } },
      languageOptions: { globals: { ...globals.browser, ...globals.node } },
      rules: {
        ...nextPlugin.configs['core-web-vitals'].rules,
        // TypeScript checks props, and React 19 no longer needs PropTypes.
        'react/prop-types': 'off',
        // Photos are pre-sized static .webp files under /public, so the image optimizer endpoint
        // would add server work without a benefit. Plain <img> with dimensions is intended.
        '@next/next/no-img-element': 'off',
        // App Router only: there is no pages/ directory to check links against.
        '@next/next/no-html-link-for-pages': 'off',
      },
    },
  ].map((config) => ({
    ...config,
    files: ['apps/storefront/**/*.{ts,tsx,js,mjs}', 'apps/panel/**/*.{ts,tsx,js,mjs}'],
    ignores: [
      'apps/storefront/e2e/**',
      'apps/storefront/playwright.config.ts',
      'apps/panel/e2e/**',
      'apps/panel/playwright.config.ts',
    ],
  })),

  // A <dialog> closes on Escape natively; the backdrop click handler is only a pointer shortcut.
  // jsx-a11y does not know that <dialog> is interactive, so these two rules misfire on it.
  {
    files: [
      'apps/storefront/src/components/CategoryIndex.tsx',
      'apps/storefront/src/components/Shopping.tsx',
    ],
    rules: {
      'jsx-a11y/click-events-have-key-events': 'off',
      'jsx-a11y/no-noninteractive-element-interactions': 'off',
    },
  },
  // aria-description is a global attribute in ARIA 1.3; the plugin's role tables predate it.
  {
    files: ['apps/storefront/src/components/Menu.tsx'],
    rules: { 'jsx-a11y/role-supports-aria-props': 'off' },
  },

  // Tests read JSON bodies from the real HTTP surface and from mocked fetch calls, where `any`
  // is the honest type and the assertions are the validation. A throwing `!` is also an
  // acceptable failure mode there. Production code keeps all of these rules.
  {
    files: [
      '**/*.test.ts',
      '**/test/**/*.ts',
      'apps/storefront/e2e/**/*.ts',
      'apps/panel/e2e/**/*.ts',
    ],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },

  // Module boundaries. The dependency direction is domain <- database <- sample-data, and apps
  // depend on packages, never the reverse. guest-theme is a leaf that apps consume. Apps never
  // reach into one another. sample-data is seed and fixture data: production code never imports
  // it (apps may use it in tests only, enforced below).
  {
    files: ['packages/domain/**/*.ts'],
    rules: forbidImports([
      { group: ['@qr/*'], message: '@qr/domain must not depend on any other workspace package.' },
    ]),
  },
  {
    files: ['packages/database/**/*.ts'],
    rules: forbidImports([
      {
        group: ['@qr/*', '!@qr/domain'],
        message: '@qr/database may depend on @qr/domain only.',
      },
    ]),
  },
  {
    files: ['packages/sample-data/**/*.ts'],
    rules: forbidImports([
      {
        group: ['@qr/*', '!@qr/domain', '!@qr/database'],
        message: '@qr/sample-data may depend on @qr/domain and @qr/database only.',
      },
    ]),
  },
  {
    files: ['packages/payments/**/*.ts'],
    rules: forbidImports([
      {
        group: ['@qr/*', '!@qr/domain'],
        message: '@qr/payments may depend on @qr/domain only.',
      },
    ]),
  },
  {
    files: ['packages/guest-theme/**/*.ts'],
    rules: forbidImports([
      {
        group: [
          '@qr/api',
          '@qr/api/*',
          '@qr/panel',
          '@qr/panel/*',
          '@qr/storefront',
          '@qr/storefront/*',
        ],
        message: '@qr/guest-theme must not import from apps.',
      },
    ]),
  },
  {
    files: ['apps/api/**/*.ts'],
    rules: forbidImports([
      {
        group: [
          '@qr/panel',
          '@qr/panel/*',
          '@qr/storefront',
          '@qr/storefront/*',
          '@qr/worker',
          '@qr/worker/*',
        ],
        message: 'Apps must not import apps.',
      },
      paymentsServiceOnly,
    ]),
  },
  {
    files: ['apps/api/src/**/*.ts'],
    rules: forbidImports([
      {
        group: [
          '@qr/panel',
          '@qr/panel/*',
          '@qr/storefront',
          '@qr/storefront/*',
          '@qr/worker',
          '@qr/worker/*',
        ],
        message: 'Apps must not import apps.',
      },
      { group: ['@qr/sample-data'], message: 'Sample data is for seeds and tests only.' },
      paymentsServiceOnly,
    ]),
  },
  // The worker's jobs talk SQL as their own roles (qr_worker, qr_mailer, qr_payments): database
  // helpers and sample data are for its tests only. The payments service uses @qr/payments and
  // its service half; the simulator's server is for tests and the lab.
  {
    files: ['apps/worker/**/*.ts'],
    rules: forbidImports([
      {
        group: [
          '@qr/api',
          '@qr/api/*',
          '@qr/panel',
          '@qr/panel/*',
          '@qr/storefront',
          '@qr/storefront/*',
        ],
        message: 'Apps must not import apps.',
      },
    ]),
  },
  {
    files: ['apps/worker/src/**/*.ts'],
    rules: forbidImports([
      {
        group: [
          '@qr/api',
          '@qr/api/*',
          '@qr/panel',
          '@qr/panel/*',
          '@qr/storefront',
          '@qr/storefront/*',
        ],
        message: 'Apps must not import apps.',
      },
      {
        group: ['@qr/database', '@qr/sample-data', '@qr/domain', '@qr/payments/simulator'],
        message:
          'The worker runs plain SQL as its roles; workspace packages (but @qr/payments) are for its tests.',
      },
    ]),
  },
  {
    files: ['apps/storefront/**/*.{ts,tsx}'],
    rules: forbidImports([
      {
        group: ['@qr/api', '@qr/api/*', '@qr/panel', '@qr/panel/*', '@qr/worker', '@qr/worker/*'],
        message: 'Apps must not import apps.',
      },
      {
        group: ['@qr/database', '@qr/sample-data'],
        message: 'The storefront talks to the API only, never to the database packages.',
      },
      paymentsServiceOnly,
    ]),
  },
  {
    files: ['apps/panel/**/*.{ts,tsx}'],
    rules: forbidImports([
      {
        group: [
          '@qr/api',
          '@qr/api/*',
          '@qr/storefront',
          '@qr/storefront/*',
          '@qr/worker',
          '@qr/worker/*',
        ],
        message: 'Apps must not import apps.',
      },
      {
        group: ['@qr/database', '@qr/sample-data', '@qr/guest-theme'],
        message: 'The panel talks to the API only, never to database or guest-theme packages.',
      },
      paymentsServiceOnly,
    ]),
  },

  // The tenant context is set by exactly one helper per side: scopeToTenantOf in
  // apps/api/src/database.ts for the guest API, withTenant in packages/database/src/
  // tenant-context.ts for owner tooling (seed, fixtures, admin writers). This rule flags string
  // literals that could set it any other way while editing; the repo-wide text scan in
  // packages/database/test/unit/tenant-context.test.ts also catches what ESLint cannot see
  // (strings split across lines or concatenated). Tests set the context on purpose
  // to probe row-level security, which is why both cover application code only.
  {
    files: [
      'apps/*/src/**/*.{ts,tsx,mts,js,mjs}',
      'apps/*/*.{ts,mts,js,mjs}',
      'packages/*/src/**/*.{ts,tsx,mts,js,mjs}',
      'scripts/**/*.{js,mjs}',
    ],
    // The migration scanner names set_config only to refuse it in migration files.
    ignores: [
      'apps/api/src/database.ts',
      'packages/database/src/tenant-context.ts',
      'packages/database/src/migrations/sql-scan.ts',
    ],
    rules: {
      'no-restricted-syntax': ['error', ...tenantContextSelectors()],
    },
  },

  // Prettier owns formatting; this must stay last so it switches off any conflicting rule.
  prettier,
);
