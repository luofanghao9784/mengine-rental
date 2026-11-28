import assert from 'node:assert/strict';
import test from 'node:test';
import { globMatch } from '../lib/glob.mjs';
import { parseNameStatus } from '../lib/diff.mjs';
import { checkProtectedFiles, isAllowed } from '../guard-protected-files.mjs';
import { makeRepo } from './fixtures.mjs';
import { showFile } from '../lib/git.mjs';

const workContext = 'apps/api/src/common/work-context.ts';

function change(path, hunks = [{ removed: [], added: [{ line: 1, text: 'export const x = 1;' }] }]) {
  return { path, oldPath: null, status: 'M', hunks };
}

test('通配符能匹配冻结路径和 vitest 配置', () => {
  assert.equal(globMatch('scripts/ci/**', 'scripts/ci/run-guards.mjs'), true);
  assert.equal(globMatch('scripts/ci/**', 'scripts/ci/lib/git.mjs'), true);
  assert.equal(globMatch('scripts/ci/**', 'scripts/other.mjs'), false);
  assert.equal(globMatch('**/vitest*.config.*', 'apps/web/vitest.config.ts'), true);
  assert.equal(globMatch('**/vitest*.config.*', 'vitest.config.ts'), true);
  assert.equal(globMatch('tests/e2e/tier2/**', 'tests/e2e/tier2/foo.e2e.test.ts'), true);
});

test('引导模式放过 scripts/ci 和 ci.yml，但不放过 work-context', () => {
  const allowed = checkProtectedFiles({
    bootstrap: true,
    changes: [change('scripts/ci/run-guards.mjs'), change('.github/workflows/ci.yml')],
    today: '2026-11-28',
  });
  assert.deepEqual(allowed.failures, []);
  const blocked = checkProtectedFiles({
    bootstrap: true,
    changes: [change(workContext)],
    today: '2026-11-28',
  });
  assert.equal(blocked.failures.some((item) => item.rule === 'frozen-file'), true);
});

test('非引导模式拦截 ci.yml、vitest 配置和 cdp 浏览器', () => {
  const result = checkProtectedFiles({
    bootstrap: false,
    changes: [
      change('.github/workflows/ci.yml'),
      change('apps/web/vitest.config.ts'),
      change('tests/e2e/lib/cdp-browser.ts'),
      change('eslint.config.mjs'),
      change('tests/support/vitest-global-setup.ts'),
    ],
    today: '2026-11-28',
  });
  assert.equal(result.failures.filter((item) => item.rule === 'frozen-file').length, 5);
});

test('只增不减文件可以加断言，不能删断言', () => {
  const added = checkProtectedFiles({
    bootstrap: false,
    changes: [
      change('packages/database/test/rls-isolation.spec.ts', [
        { removed: [], added: [{ line: 10, text: 'expect(rows).toHaveLength(1);' }] },
      ]),
    ],
    today: '2026-11-28',
  });
  assert.deepEqual(added.failures, []);
  const removed = checkProtectedFiles({
    bootstrap: false,
    changes: [
      change('tests/e2e/tier2/sample.e2e.test.ts', [
        { removed: [{ line: 4, text: 'expect(code).toBe(403);' }], added: [] },
      ]),
    ],
    today: '2026-11-28',
  });
  assert.equal(removed.failures.some((item) => item.rule === 'append-only-assertion-deleted'), true);
});

test('豁免必须字段齐全且未过期，过期或规则不匹配则不生效', () => {
  const entry = {
    path: workContext,
    rule: 'frozen-file',
    reason: '演练',
    approvedBy: '负责人',
    prNumber: 1,
    expires: '2099-01-01',
  };
  assert.equal(isAllowed([entry], workContext, 'frozen-file', '2026-11-28'), true);
  assert.equal(isAllowed([{ ...entry, expires: '2020-01-01' }], workContext, 'frozen-file', '2026-11-28'), false);
  assert.equal(isAllowed([{ ...entry, rule: 'append-only-assertion-deleted' }], workContext, 'frozen-file', '2026-11-28'), false);
  assert.equal(isAllowed([{ ...entry, reason: '' }], workContext, 'frozen-file', '2026-11-28'), false);
  const exempted = checkProtectedFiles({
    bootstrap: false,
    allowlist: [entry],
    changes: [change(workContext)],
    today: '2026-11-28',
  });
  assert.deepEqual(exempted.failures, []);
});

test('allowlist 只读 base 提交，不读 head', () => {
  const repo = makeRepo();
  try {
    repo.write('scripts/ci/allowlist.json', JSON.stringify([
      {
        path: workContext,
        rule: 'frozen-file',
        reason: '演练',
        approvedBy: '负责人',
        prNumber: 1,
        expires: '2099-01-01',
      },
    ]));
    repo.write('README.md', 'base\n');
    const base = repo.commit('base');
    repo.write('scripts/ci/allowlist.json', '[]\n');
    repo.write(workContext, 'export const changed = true;\n');
    repo.commit('head');
    const text = showFile(repo.dir, base, 'scripts/ci/allowlist.json');
    const allowlist = JSON.parse(text);
    const result = checkProtectedFiles({
      bootstrap: false,
      allowlist,
      changes: [change(workContext)],
      today: '2026-11-28',
    });
    assert.deepEqual(result.failures, []);
    const status = parseNameStatus(repo.git(['diff', '-M', '-z', '--name-status', base, 'HEAD']));
    assert.equal(status.some((item) => item.path === workContext), true);
  } finally {
    repo.cleanup();
  }
});
