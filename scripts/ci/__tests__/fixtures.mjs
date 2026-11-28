import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const VALID_PR_BODY = `## 范围
只改守卫。

## 双向权限验收清单
- [x] 纯函数层已有对应用例

## 对照验收表
不涉及页面。

## 金额核对
0.1 与 0.2 的和是 0.30。

## 自检
- [x] 已核对 diff 范围

## blast-radius
引导模式不会放过 work-context。

## 待采集
无。

## 合并后点页步骤
不涉及页面。
`;

export function makeRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'mengine-guard-'));
  const git = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  git(['init', '-b', 'main']);
  git(['config', 'user.email', 'guard-test@example.com']);
  git(['config', 'user.name', 'Guard Test']);
  return {
    dir,
    git,
    write(relativePath, content) {
      const absolute = path.join(dir, relativePath);
      mkdirSync(path.dirname(absolute), { recursive: true });
      writeFileSync(absolute, content);
    },
    commit(message) {
      git(['add', '-A']);
      git(['commit', '-m', message]);
      return git(['rev-parse', 'HEAD']).trim();
    },
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function replaced(before, after) {
  const beforeLines = before.split('\n');
  const afterLines = after.split('\n');
  return [
    {
      removed: beforeLines.map((text, index) => ({ line: index + 1, text })),
      added: afterLines.map((text, index) => ({ line: index + 1, text })),
    },
  ];
}
