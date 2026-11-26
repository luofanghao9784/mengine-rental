import path from 'node:path';
import { defineConfig } from 'vitest/config';

const repoRoot = path.resolve(__dirname, '../..');

export default defineConfig({
  server: {
    fs: { allow: [repoRoot] },
  },
  test: {
    hookTimeout: 120000,
    globalSetup: [path.join(repoRoot, 'tests/support/vitest-global-setup.ts')],
    fileParallelism: false,
    maxWorkers: 1,
  },
});
