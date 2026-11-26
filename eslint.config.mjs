import { FlatCompat } from '@eslint/eslintrc';
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const compat = new FlatCompat({
  baseDirectory: import.meta.dirname,
});

/**
 * Next.js still ships an eslintrc preset. FlatCompat turns
 * `next/core-web-vitals` and `next/typescript` into flat config
 * and limits them to the web app so React rules do not run on Nest.
 */
const nextConfigs = compat
  .extends('next/core-web-vitals', 'next/typescript')
  .map((config) => ({
    ...config,
    files: ['apps/web/**/*.{js,jsx,mjs,cjs,ts,tsx}'],
  }));

/**
 * NestJS CLI preset (typescript-eslint recommended) with the schematic's
 * explicit-signature rules left off. `no-explicit-any` stays on so new
 * `any` in the API has to be intentional; test payloads that are loosely
 * typed are excluded below instead of weakening the service code.
 */
const nestConfigs = tseslint.config({
  files: ['apps/api/**/*.ts', 'packages/**/*.ts', 'tests/**/*.ts'],
  extends: [js.configs.recommended, ...tseslint.configs.recommended],
  languageOptions: {
    globals: {
      ...globals.node,
    },
  },
  rules: {
    '@typescript-eslint/explicit-function-return-type': 'off',
    '@typescript-eslint/explicit-module-boundary-types': 'off',
    '@typescript-eslint/no-unused-vars': [
      'error',
      {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_',
      },
    ],
  },
});

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.next/**',
      '**/out/**',
      '**/coverage/**',
      '**/*.tsbuildinfo',
      'pnpm-lock.yaml',
      'apps/web/next-env.d.ts',
    ],
  },
  ...nestConfigs,
  ...nextConfigs,
  {
    files: ['apps/web/**/*.{js,jsx,mjs,cjs,ts,tsx}'],
    settings: {
      next: {
        // Absolute so both `pnpm lint` (repo root) and `next build` (apps/web) resolve the app.
        rootDir: `${import.meta.dirname}/apps/web/`,
      },
    },
  },
  {
    files: [
      'apps/web/src/components/room-media-section.tsx',
      'apps/web/src/app/mobile-upload/page.tsx',
    ],
    rules: {
      // User uploads and blob/data URLs. next/image needs a loader and remotePatterns
      // and cannot optimize these sources.
      '@next/next/no-img-element': 'off',
    },
  },
  {
    files: ['tests/e2e/**/*.ts'],
    rules: {
      // HTTP fixtures in the e2e suite are asserted structurally.
      // Tightening them is out of scope for the CI baseline.
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
);
