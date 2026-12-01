import { readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { isContactDisplayPlaceholder } from '@mengine/contracts';

const root = path.resolve(__dirname, '../../../..');
const sensitiveLabel = /(?:姓名|姓氏|联系人|户名|账户名|商户号|商户名称|电话|手机号码?|银行卡号|证件号码?|身份证号|收款账[户号]|开户行|银行名称)$/u;
const sensitiveField = /(?:^|[.?])(?:(?:contact|owner|counterparty|landlord|tenant|guest|worker|other|client|customer|employee|recipient)?phone(?:Number)?|mobile|(?:client|owner)surname|(?:real|owner|tenant|landlord|contact|worker|guest|customer|employee|counterparty|legalPerson|operator|recipient|payee|account|settlementAccount)Name|bankCardNo|bankAccountNo|accountNumber|settlementAccount|refundAccountNo|(?:owner|landlord|legalPerson|operator)?idCard(?:Number)?|idNumber|businessLicenseNo|(?:mother|son)MerchantNo)(?:Masked|Snapshot)?$/i;
const displayConstant = /(?:^|_)(?:REDACTED|MASKED|MASK|PLACEHOLDER|EMPTY)(?:_|$)/i;

function productSources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return /^(?:node_modules|dist|\.next|__tests__|tests?|__fixtures__|fixtures|__mocks__)$/.test(entry.name)
        ? [] : productSources(file);
    }
    return /\.[cm]?[jt]sx?$/.test(file) && !/\.(?:test|spec|fixture|stories|d)\.[cm]?[jt]sx?$/.test(file) ? [file] : [];
  });
}

// 识别展示位置，与具体占位词独立。例如钱包的银行卡号换成新文案也必须被写入校验拒绝。
function displayLiterals(source: ts.SourceFile, checker?: ts.TypeChecker) {
  const found = new Map<string, number>();
  function collect(node: ts.Node) {
    let value: string | undefined;
    if (ts.isStringLiteralLike(node) || ts.isJsxText(node)) {
      value = node.text.trim();
    } else if (checker && ts.isExpression(node)) {
      // 包括局部常量、跨文件 import 和 as const 的值。
      const type = checker.getTypeAtLocation(node);
      if (type.isStringLiteral()) value = type.value;
    }
    if (value) found.set(value, source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
  }

  function visit(node: ts.Node) {
    if (ts.isArrayLiteralExpression(node) && node.elements.length === 2) {
      const [label, value] = node.elements;
      if (ts.isStringLiteralLike(label) && sensitiveLabel.test(label.text)) collect(value);
    }
    if (ts.isObjectLiteralExpression(node)) {
      const fields = node.properties.filter(ts.isPropertyAssignment);
      const label = fields.find((field) => field.name.getText(source) === 'label')?.initializer;
      const value = fields.find((field) => field.name.getText(source) === 'value')?.initializer;
      if (label && ts.isStringLiteralLike(label) && sensitiveLabel.test(label.text) && value) collect(value);
    }
    if (ts.isPropertyAssignment(node) && /(?:Masked|Redacted)$/.test(node.name.getText(source))) {
      collect(node.initializer);
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const attributes = node.attributes.properties.filter(ts.isJsxAttribute);
      const label = attributes.find((attr) => attr.name.getText(source) === 'label')?.initializer;
      const value = attributes.find((attr) => attr.name.getText(source) === 'value')?.initializer;
      if (label && ts.isStringLiteral(label) && sensitiveLabel.test(label.text) && value) {
        if (ts.isJsxExpression(value) && value.expression) collect(value.expression);
        else collect(value);
      }
    }
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const name = node.name.getText(source).replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase();
      const validationError = name.endsWith('_MESSAGE') && ts.isStringLiteralLike(node.initializer) &&
        /不能.*提交/.test(node.initializer.text);
      if (displayConstant.test(name) && !name.endsWith('_TEST_ID') && !validationError) collect(node.initializer);
    }
    if (ts.isBinaryExpression(node) &&
        (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || node.operatorToken.kind === ts.SyntaxKind.BarBarToken) &&
        sensitiveField.test(node.left.getText(source))) {
      collect(node.right);
    }
    if (ts.isConditionalExpression(node)) {
      const condition = node.condition.getText(source);
      const attribute = ts.findAncestor(node, ts.isJsxAttribute);
      if ((!attribute || ['value', 'placeholder'].includes(attribute.name.getText(source))) &&
          /(?:Restricted|Hidden|Encrypted)$/.test(condition)) collect(node.whenTrue);
      if (/(?:Visible|CanView)$/.test(condition) && (!attribute || attribute.name.getText(source) === 'value')) {
        collect(node.whenFalse);
      }
      if (sensitiveField.test(condition)) collect(node.whenFalse);
    }
    if (ts.isJsxAttribute(node) && node.initializer && /^(?:emptyText|emptyMessage)$/.test(node.name.getText(source))) {
      collect(node.initializer);
    }
    if (ts.isReturnStatement(node) && node.expression && ts.isStringLiteralLike(node.expression)) {
      const fn = ts.findAncestor(node, ts.isFunctionDeclaration);
      const condition = ts.findAncestor(node, ts.isIfStatement)?.expression.getText(source);
      const numericAmount = /^\d+(?:\.\d+)?元?$/.test(node.expression.text);
      if (!numericAmount && fn?.name && (/^(?:mask|redact)/i.test(fn.name.text) ||
          (/format|label/i.test(fn.name.text) && condition && /!\w+|={2,3} (?:null|undefined|'')/.test(condition)))) {
        collect(node.expression);
      }
    }
    if (ts.isStringLiteralLike(node) || ts.isJsxText(node)) {
      const value = node.text.trim();
      // 「暂无匹配的{类别}记录」等 JSX 拼接中的定语不是完整回显。
      const partialText = ts.isJsxText(node) && ts.isJsxElement(node.parent) &&
        node.parent.children.some(ts.isJsxExpression) && value.endsWith('的');
      if (!partialText && /^(?:[—–-]+|[*＊﹡•●]+|无权查看.*|脱敏(?:姓名|户名|企业).*|\S*已(?:遮[蔽挡罩盖]?|隐藏|屏蔽|加密)|不可见|(?:暂未|尚未|未)(?:配置|设置|录入|绑定|填写?|隐藏)|暂无[^。]*|(?:\p{Script=Han}{1,12}脱敏)|已清空（.*）)$/u.test(value)) {
        collect(node);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return found;
}

describe('产品源码中的字段展示占位', () => {
  it('通过字段位置发现新文案，并区分钱包的状态值', () => {
    const code = "const rows = [['银行卡号', '受保护内容'], ['账户状态', '正常']]; const value = contactPhone ?? '不可披露';";
    const source = ts.createSourceFile('example.ts', code, ts.ScriptTarget.Latest, true);
    expect([...displayLiterals(source).keys()]).toEqual(['受保护内容', '不可披露']);
    expect(isContactDisplayPlaceholder('正常')).toBe(false);
  });

  it('前端回显和共享 formatter 的固定文案均无法作为真实联系资料提交', () => {
    const missing: string[] = [];
    const files = ['apps/web/src', 'packages/contracts/src', 'packages/domain-rules/src']
      .flatMap((dir) => productSources(path.join(root, dir)));
    const wallet = path.join(root, 'apps/web/src/app/wallet/wallet-page-content.tsx');
    expect(files).toContain(wallet);
    const program = ts.createProgram(files, {
      allowJs: true, jsx: ts.JsxEmit.Preserve, noResolve: true, noLib: true, types: [], baseUrl: root,
      paths: { '@/*': ['apps/web/src/*'], '@mengine/contracts': ['packages/contracts/src/index.ts'] },
    });
    const checker = program.getTypeChecker();
    for (const file of files) {
      const values = displayLiterals(program.getSourceFile(file)!, checker);
      if (file === wallet) {
        expect(values.has('已遮')).toBe(true);
        expect(values.has('正常')).toBe(false);
      }
      for (const [value, line] of values) {
        if (!isContactDisplayPlaceholder(value)) missing.push(`${path.relative(root, file)}:${line} ${value}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
