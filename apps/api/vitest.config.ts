import path from 'node:path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

const repoRoot = path.resolve(__dirname, '../..');

export default defineConfig({
  server: {
    fs: { allow: [repoRoot] },
  },
  test: {
    globals: true,
    root: './',
    testTimeout: 30000,
    hookTimeout: 120000,
    // The suites share one Postgres database and one company-wide AUDIT_GATE row.
    // Parallel files race on that row and on unique phone/house-code fixtures.
    fileParallelism: false,
    maxWorkers: 1,
    sequence: {
      concurrent: false,
    },
    globalSetup: [path.join(repoRoot, 'tests/support/vitest-global-setup.ts')],
  },
  plugins: [
    swc.vite({
      module: { type: 'es6' },
    }),
  ],
});
