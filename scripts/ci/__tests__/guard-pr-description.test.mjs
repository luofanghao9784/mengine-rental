import assert from 'node:assert/strict';
import test from 'node:test';
import { checkPrDescription } from '../guard-pr-description.mjs';
import { VALID_PR_BODY } from './fixtures.mjs';

test('八个标题都在且清单已勾选时通过', () => {
  const result = checkPrDescription({
    eventName: 'pull_request',
    author: 'someone',
    body: VALID_PR_BODY,
  });
  assert.deepEqual(result.failures, []);
});

test('push 事件和 dependabot 不检查描述', () => {
  assert.deepEqual(checkPrDescription({ eventName: 'push', author: 'someone', body: '' }).failures, []);
  assert.deepEqual(
    checkPrDescription({ eventName: 'pull_request', author: 'dependabot[bot]', body: '' }).failures,
    [],
  );
});

test('缺二级标题失败', () => {
  const body = VALID_PR_BODY.replace('## 待采集', '## 其他');
  const result = checkPrDescription({ eventName: 'pull_request', author: 'someone', body });
  assert.equal(result.failures.some((item) => item.rule === 'pr-heading-missing'), true);
});

test('清单小节为空失败', () => {
  const body = VALID_PR_BODY.replace('- [x] 纯函数层已有对应用例\n', '');
  const result = checkPrDescription({ eventName: 'pull_request', author: 'someone', body });
  assert.equal(result.failures.some((item) => item.rule === 'pr-checklist-empty'), true);
});

test('清单里有未勾选条目失败', () => {
  const body = VALID_PR_BODY.replace('- [x] 纯函数层已有对应用例', '- [ ] 纯函数层已有对应用例');
  const result = checkPrDescription({ eventName: 'pull_request', author: 'someone', body });
  assert.equal(result.failures.some((item) => item.rule === 'pr-checklist-unchecked'), true);
});
