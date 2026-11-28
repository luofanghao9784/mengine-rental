import { issue } from './lib/report.mjs';

export const REQUIRED_HEADINGS = [
  '## 范围',
  '## 双向权限验收清单',
  '## 对照验收表',
  '## 金额核对',
  '## 自检',
  '## blast-radius',
  '## 待采集',
  '## 合并后点页步骤',
];

export function checkPrDescription({ eventName, author, body }) {
  if (eventName !== 'pull_request') return { failures: [], warnings: [] };
  if (isDependabot(author)) return { failures: [], warnings: [] };
  const failures = [];
  const text = body ?? '';
  for (const heading of REQUIRED_HEADINGS) {
    if (sectionBody(text, heading) == null) {
      failures.push(issue('pr-heading-missing', `缺少二级标题 ${heading}`));
    }
  }
  const checklist = sectionBody(text, '## 双向权限验收清单');
  if (checklist != null && checklist.trim() === '') {
    failures.push(issue('pr-checklist-empty', '双向权限验收清单小节是空的'));
  }
  if (checklist != null && checklist.includes('- [ ]')) {
    failures.push(issue('pr-checklist-unchecked', '双向权限验收清单里还有未勾选的条目'));
  }
  return { failures, warnings: [] };
}

export function isDependabot(author) {
  const name = String(author || '').toLowerCase();
  return name === 'dependabot[bot]' || name === 'dependabot' || name.startsWith('dependabot');
}

export function sectionBody(markdown, heading) {
  const lines = String(markdown).split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start < 0) return null;
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (lines[index].startsWith('## ')) {
      end = index;
      break;
    }
  }
  return lines.slice(start + 1, end).join('\n');
}
