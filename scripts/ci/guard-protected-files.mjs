import { matchesAny } from './lib/glob.mjs';
import { issue } from './lib/report.mjs';

export const FROZEN_GLOBS = [
  'apps/api/src/common/work-context.ts',
  'apps/api/test/work-context.spec.ts',
  'apps/api/test/work-context.unit.spec.ts',
  'tests/e2e/tier4/work-context.e2e.test.ts',
  '.github/workflows/ci.yml',
  'scripts/ci/**',
  'eslint.config.mjs',
  '**/vitest*.config.*',
  'tests/support/vitest-global-setup.ts',
  'tests/e2e/lib/cdp-browser.ts',
];

/** 引导模式只放过这两类，其余冻结文件照常拦截。 */
export const BOOTSTRAP_FROZEN_ALLOW = ['scripts/ci/**', '.github/workflows/ci.yml'];

export const APPEND_ONLY_GLOBS = [
  'packages/database/test/rls-isolation.spec.ts',
  'apps/api/test/security-guards.spec.ts',
  'apps/api/test/qft-security-fixes.spec.ts',
  'tests/e2e/tier2/**',
  'tests/e2e/tier5/adversarial-gaps.e2e.test.ts',
];

const ASSERTION_LINE =
  /\b(?:expect|assert)\s*[(.]|\b(?:toBe|toEqual|toStrictEqual|toMatchObject|toHaveLength|toThrow)\s*\(/;

/**
 * changes: { path, oldPath, status, hunks }
 * allowlist 必须来自 base，不能来自 head。
 */
export function checkProtectedFiles({ changes, bootstrap = false, allowlist = [], today }) {
  const failures = [];
  for (const change of changes) {
    const paths = [change.path, change.oldPath].filter(Boolean);
    for (const filePath of paths) {
      if (!matchesAny(FROZEN_GLOBS, filePath)) continue;
      if (bootstrap && matchesAny(BOOTSTRAP_FROZEN_ALLOW, filePath)) continue;
      if (isAllowed(allowlist, filePath, 'frozen-file', today)) continue;
      failures.push(issue('frozen-file', '冻结文件出现改动', filePath, 1));
    }
    if (!change.path || !matchesAny(APPEND_ONLY_GLOBS, change.path)) continue;
    for (const hunk of change.hunks || []) {
      for (const removed of hunk.removed) {
        if (!ASSERTION_LINE.test(removed.text)) continue;
        if (isAllowed(allowlist, change.path, 'append-only-assertion-deleted', today)) continue;
        failures.push(
          issue('append-only-assertion-deleted', '只增不减文件删除了断言行', change.path, removed.line),
        );
      }
    }
  }
  return { failures, warnings: [] };
}

export function isAllowed(allowlist, filePath, rule, today) {
  const current = today || new Date().toISOString().slice(0, 10);
  return allowlist.some((entry) => {
    if (!entry || typeof entry !== 'object') return false;
    if (!entry.path || !entry.rule || !entry.reason || !entry.approvedBy) return false;
    if (entry.prNumber == null || entry.prNumber === '') return false;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(entry.expires || ''))) return false;
    if (String(entry.expires) < current) return false;
    if (entry.rule !== rule) return false;
    return matchesAny([entry.path], filePath);
  });
}
