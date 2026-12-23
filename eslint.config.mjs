import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

/**
 * ESLint flat config. Extends Next's baseline and layers a small set of
 * project-specific rules.
 *
 * Note: process.env is forbidden outside `src/env.ts`. Feature code must import
 * typed values from `@/env`. The linter enforces this via `no-restricted-syntax`.
 */
const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      'prefer-const': 'error',
      'no-restricted-syntax': [
        'error',
        {
          selector: "MemberExpression[object.name='process'][property.name='env']",
          message: 'Import typed values from "@/env" instead of touching process.env directly.',
        },
        {
          selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
          message: 'dangerouslySetInnerHTML is forbidden to prevent XSS vulnerabilities.',
        },
        {
          selector:
            "Property[key.name='headers'] > ObjectExpression Literal[value=/[^\\x00-\\x7F]/]",
          message:
            'HTTP header values must be ASCII: a non-ASCII character makes the header fail silently.',
        },
        {
          selector:
            "Property[key.name='headers'] > ObjectExpression TemplateElement[value.raw=/[^\\x00-\\x7F]/]",
          message:
            'HTTP header values must be ASCII: a non-ASCII character makes the header fail silently.',
        },
        {
          selector:
            'VariableDeclarator[id.name=/[Hh]eaders$/] ObjectExpression Literal[value=/[^\\x00-\\x7F]/]',
          message:
            'HTTP header values must be ASCII: a non-ASCII character makes the header fail silently.',
        },
        {
          selector:
            'AssignmentExpression[left.object.name=/[Hh]eaders$/] > Literal.right[value=/[^\\x00-\\x7F]/]',
          message:
            'HTTP header values must be ASCII: a non-ASCII character makes the header fail silently.',
        },
        {
          selector:
            'CallExpression[callee.property.name=/^(set|append)$/][callee.object.name=/[Hh]eaders$/] > Literal[value=/[^\\x00-\\x7F]/]',
          message:
            'HTTP header values must be ASCII: a non-ASCII character makes the header fail silently.',
        },
        {
          selector:
            "CallExpression[callee.property.name=/^(set|append)$/][callee.object.property.name='headers'] > Literal[value=/[^\\x00-\\x7F]/]",
          message:
            'HTTP header values must be ASCII: a non-ASCII character makes the header fail silently.',
        },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'warn',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-unused-vars': [
        'warn',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
    },
  },
  {
    // Prevent client bundles from importing server SDKs like Supabase direct client or Stripe
    files: ['src/components/**/*.{ts,tsx}', 'src/app/**/*client*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@supabase/*', 'stripe'],
              message: 'Server SDKs (@supabase/*, stripe) cannot be imported in client components.',
            },
          ],
        },
      ],
    },
  },
  {
    // Restrict admin-client.ts to account lifecycle services only
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/services/account/**/*.{ts,tsx}', 'src/services/auth/admin-client.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@/services/auth/admin-client',
              message: 'admin-client.ts may only be imported by account lifecycle services.',
            },
          ],
        },
      ],
    },
  },
  {
    // `src/env.ts`, site URL resolver, config files, and scripts are allowed to read process.env.
    files: [
      'src/env.ts',
      'src/lib/site-url.ts',
      '*.config.{ts,mjs,cjs,js}',
      'drizzle.config.ts',
      'next.config.ts',
      'scripts/**/*.{ts,mjs,cjs}',
    ],
    rules: {
      'no-restricted-syntax': 'off',
      'no-console': 'off',
    },
  },
  {
    files: ['e2e/**/*.ts'],
    rules: {
      'no-restricted-syntax': 'off',
      'no-console': 'off',
    },
  },
  {
    files: ['**/*.test.{ts,tsx}', 'test/**/*.{ts,tsx}'],
    rules: {
      'no-console': 'off',
    },
  },
  globalIgnores([
    '.next/**',
    'out/**',
    'build/**',
    'next-env.d.ts',
    'drizzle/migrations/**',
    'coverage/**',
    'orchestration/**',
    '**/.venv/**',
    '.claude/**',
    'scratch/**',
    // Pre-rewrite Flutter project — read-only, never linted.
    'legacy/**',
  ]),
]);

export default eslintConfig;
