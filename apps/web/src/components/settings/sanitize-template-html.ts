const ALLOWED_TAGS = new Set([
  'p', 'br', 'div', 'span', 'table', 'thead', 'tbody', 'tr', 'td', 'th',
  'h1', 'h2', 'h3', 'h4', 'strong', 'em', 'b', 'i', 'u', 'ul', 'ol', 'li', 'hr',
]);

const DANGEROUS_BLOCK =
  /<\s*(script|style|iframe|object|embed|svg|math|form|noscript)\b[^>]*>[\s\S]*?(?:<\s*\/\s*\1\s*>|$)/gi;

const DANGEROUS_TAG =
  /<\/?\s*(script|style|iframe|object|embed|svg|math|form|noscript|link|meta|base|img|a|video|audio|source|frame|frameset|applet)\b[^>]*>/gi;

/**
 * 与 apps/api/src/modules/contract/template-html.ts 保持同一口径。
 * 去掉脚本、事件属性和 http(s)、javascript 外链。占位符原样保留，不替换成租客数据。
 */
export function sanitizeContractTemplateHtml(input: string): string {
  if (!input) return '';
  let html = input.replace(/<!--[\s\S]*?-->/g, '');
  let previous = '';
  while (html !== previous) {
    previous = html;
    html = html.replace(DANGEROUS_BLOCK, '');
  }
  html = html.replace(DANGEROUS_TAG, '');
  html = html.replace(/<\/?([a-zA-Z][\w:-]*)\b[^>]*>/g, (full, rawName: string) => {
    const name = rawName.toLowerCase();
    if (!ALLOWED_TAGS.has(name)) return '';
    if (full.startsWith('</')) return `</${name}>`;
    if (name === 'br' || name === 'hr') return `<${name}>`;
    return `<${name}>`;
  });
  html = html.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  html = html.replace(/javascript\s*:/gi, '');
  html = html.replace(/https?:\/\/[^\s<]*/gi, '');
  return html;
}
