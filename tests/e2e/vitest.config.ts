import path from 'node:path';
import { defineConfig } from 'vitest/config';

const repoRoot = path.resolve(__dirname, '../..');

export default defineConfig({
  server: {
    fs: { allow: [repoRoot] },
  },
  test: {
    include: ['**/*.e2e.test.ts'],
    testTimeout: 60000,
    hookTimeout: 120000,
    fileParallelism: false,
    maxWorkers: 1,
    sequence: {
      concurrent: false,
    },
    globalSetup: [path.join(repoRoot, 'tests/support/vitest-global-setup.ts')],
  },
});
