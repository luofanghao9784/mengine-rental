import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';
import { isContactDisplayPlaceholder } from '@mengine/contracts';

const root = path.resolve(__dirname, '../../../..');
const scanRoots = ['apps/web/src', 'packages/contracts/src', 'packages/domain-rules/src'];
const sensitiveLabel = /(?:姓名|姓氏|联系人|户名|账户名|商户号|商户名称|电话|手机号码?|银行卡号|证件号码?|身份证号|收款账[户号]|开户行|银行名称)$/u;
const sensitiveField = /(?:^|[.?])(?:(?:contact|owner|counterparty|landlord|tenant|guest|worker|other|client|customer|employee|recipient)?phone(?:Number)?|mobile|(?:client|owner)surname|(?:real|owner|tenant|landlord|contact|worker|guest|customer|employee|counterparty|legalPerson|operator|recipient|payee|account|settlementAccount)Name|bankCardNo|bankAccountNo|accountNumber|settlementAccount|refundAccountNo|(?:owner|landlord|legalPerson|operator)?idCard(?:Number)?|idNumber|businessLicenseNo|(?:mother|son)MerchantNo)(?:Masked|Snapshot)?$/i;
const displayConstant = /(?:^|_)(?:REDACTED|MASKED|MASK|PLACEHOLDER|EMPTY)(?:_|$)/i;
// 只决定是否需要对文件做 AST 重解析，不改变扫描根目录和排除规则；带引号的单段空值 / 掩码字面量（如 '—'）也要进 AST。
const displayScanHint = /(?:姓名|姓氏|联系人|户名|账户名|商户号|商户名称|电话|手机|银行卡号|证件号|身份证号|收款账[户号]|开户行|银行名称|无权查看|脱敏|已遮|已隐藏|已屏蔽|已加密|不可见|暂未|尚未|未配置|未设置|未录入|未绑定|未填|暂无|已清空|emptyText|emptyMessage|Restricted|Hidden|Encrypted|Visible|CanView|(?:^|_)(?:REDACTED|MASKED|MASK|PLACEHOLDER|EMPTY)(?:_|$)|(?:Masked|Redacted)\b|phone|mobile|surname|bankCardNo|bankAccountNo|accountNumber|settlementAccount|refundAccountNo|idCard|idNumber|businessLicenseNo|MerchantNo|mask|redact|-{3,}|[–—]{2,}|['"`][ \t]*(?:[–—]+|[*＊﹡•●]+)[ \t]*['"`])/iu;
const extensionCandidates = ['', '.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'];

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

function mayNeedDisplayReparse(text: string): boolean {
  return displayScanHint.test(text) ||
    (/format|label/i.test(text) && /\bif\s*\(/.test(text) && /\breturn\s+['"`]/.test(text));
}

function findAncestor<T extends ts.Node>(
  ancestors: readonly ts.Node[],
  predicate: (node: ts.Node) => node is T,
): T | undefined {
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const candidate = ancestors[index];
    if (predicate(candidate)) return candidate;
  }
  return undefined;
}

// 只有这些表达式可能被 type checker 收窄成字符串字面量；null、对象、正则、模板拼接等无需进 program。
function mayResolveToStringLiteral(node: ts.Node): node is ts.Expression {
  return ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) ||
    ts.isCallExpression(node) || ts.isConditionalExpression(node) || ts.isBinaryExpression(node) ||
    ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node) || ts.isAwaitExpression(node) || ts.isNonNullExpression(node) ||
    ts.isTaggedTemplateExpression(node);
}

// 识别展示位置，与具体占位词独立。例如钱包的银行卡号换成新文案也必须被写入校验拒绝。
function displayLiterals(source: ts.SourceFile, checker?: ts.TypeChecker, pending?: ts.Expression[]) {
  const found = new Map<string, number>();
  const ancestors: ts.Node[] = [];
  function collect(node: ts.Node) {
    let value: string | undefined;
    if (ts.isStringLiteralLike(node) || ts.isJsxText(node)) {
      value = node.text.trim();
    } else if (checker && ts.isExpression(node)) {
      // 包括局部常量、跨文件 import 和 as const 的值。
      const type = checker.getTypeAtLocation(node);
      if (type.isStringLiteral()) value = type.value;
    } else if (pending && mayResolveToStringLiteral(node)) {
      // 留到小型 type checker 程序里再解析，避免为整棵源码树建 program。
      pending.push(node);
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
      const attribute = findAncestor(ancestors, ts.isJsxAttribute);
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
      const fn = findAncestor(ancestors, ts.isFunctionDeclaration);
      const condition = findAncestor(ancestors, ts.isIfStatement)?.expression.getText(source);
      const numericAmount = /^\d+(?:\.\d+)?元?$/.test(node.expression.text);
      if (!numericAmount && fn?.name && (/^(?:mask|redact)/i.test(fn.name.text) ||
          (/format|label/i.test(fn.name.text) && condition && /!\w+|={2,3} (?:null|undefined|'')/.test(condition)))) {
        collect(node.expression);
      }
    }
    if (ts.isStringLiteralLike(node) || ts.isJsxText(node)) {
      const value = node.text.trim();
      // 「暂无匹配的{类别}记录」等 JSX 拼接中的定语不是完整回显。
      const parent = ancestors[ancestors.length - 1];
      const partialText = ts.isJsxText(node) && parent && ts.isJsxElement(parent) &&
        parent.children.some(ts.isJsxExpression) && value.endsWith('的');
      if (!partialText && /^(?:[—–-]+|[*＊﹡•●]+|无权查看.*|脱敏(?:姓名|户名|企业).*|\S*已(?:遮[蔽挡罩盖]?|隐藏|屏蔽|加密)|不可见|(?:暂未|尚未|未)(?:配置|设置|录入|绑定|填写?|隐藏)|暂无[^。]*|(?:\p{Script=Han}{1,12}脱敏)|已清空（.*）)$/u.test(value)) {
        collect(node);
      }
    }
    ancestors.push(node);
    ts.forEachChild(node, visit);
    ancestors.pop();
  }
  visit(source);
  return found;
}

interface SourceScanCache {
  files: string[];
  texts: Map<string, string>;
  fileSet: Set<string>;
  parsed: Map<string, ts.SourceFile>;
  literalValues: Map<string, Map<string, number>>;
  unresolved: Map<string, ts.Expression[]>;
}

let sourceScan: SourceScanCache | undefined;

function loadSourceScan(): SourceScanCache {
  if (sourceScan) return sourceScan;
  const files = scanRoots.flatMap((dir) => productSources(path.join(root, dir)));
  const texts = new Map(files.map((file) => [file, readFileSync(file, 'utf8')]));
  const parsed = new Map<string, ts.SourceFile>();
  const literalValues = new Map<string, Map<string, number>>();
  const unresolved = new Map<string, ts.Expression[]>();
  for (const file of files) {
    const text = texts.get(file)!;
    if (!mayNeedDisplayReparse(text)) continue;
    const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false);
    const pending: ts.Expression[] = [];
    literalValues.set(file, displayLiterals(sourceFile, undefined, pending));
    if (pending.length > 0) {
      parsed.set(file, sourceFile);
      unresolved.set(file, pending);
    }
  }
  sourceScan = { files, texts, fileSet: new Set(files), parsed, literalValues, unresolved };
  return sourceScan;
}

function parsedSource(file: string, scan: SourceScanCache): ts.SourceFile {
  let sourceFile = scan.parsed.get(file);
  if (!sourceFile) {
    sourceFile = ts.createSourceFile(file, scan.texts.get(file)!, ts.ScriptTarget.Latest, false);
    scan.parsed.set(file, sourceFile);
  }
  return sourceFile;
}

function resolveModuleFile(fromFile: string, specifier: string, scan: SourceScanCache): string | undefined {
  let base: string;
  if (specifier.startsWith('.')) {
    base = path.resolve(path.dirname(fromFile), specifier);
  } else if (specifier === '@mengine/contracts' || specifier.startsWith('@mengine/contracts/')) {
    const rest = specifier === '@mengine/contracts' ? 'index' : specifier.slice('@mengine/contracts/'.length);
    base = path.join(root, 'packages/contracts/src', rest);
  } else if (specifier === '@mengine/domain-rules' || specifier.startsWith('@mengine/domain-rules/')) {
    const rest = specifier === '@mengine/domain-rules' ? 'index' : specifier.slice('@mengine/domain-rules/'.length);
    base = path.join(root, 'packages/domain-rules/src', rest);
  } else if (specifier.startsWith('@/')) {
    base = path.join(root, 'apps/web/src', specifier.slice(2));
  } else {
    return undefined;
  }
  for (const extension of extensionCandidates) {
    if (scan.fileSet.has(base + extension)) return base + extension;
  }
  for (const extension of extensionCandidates.slice(1)) {
    const index = path.join(base, `index${extension}`);
    if (scan.fileSet.has(index)) return index;
  }
  return undefined;
}

function declaresName(sourceFile: ts.SourceFile, name: string): boolean {
  return sourceFile.statements.some((statement) => {
    if (ts.isVariableStatement(statement)) {
      return statement.declarationList.declarations.some((declaration) =>
        ts.isIdentifier(declaration.name) && declaration.name.text === name);
    }
    return (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) || ts.isEnumDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement)) && statement.name?.text === name;
  });
}

function addProviderForName(
  file: string,
  name: string,
  programFiles: Set<string>,
  scan: SourceScanCache,
  visited = new Set<string>(),
): boolean {
  if (visited.has(file)) return false;
  visited.add(file);
  const sourceFile = parsedSource(file, scan);
  if (declaresName(sourceFile, name)) {
    programFiles.add(file);
    return true;
  }
  let found = false;
  for (const statement of sourceFile.statements) {
    if (!ts.isExportDeclaration(statement) || !statement.moduleSpecifier ||
        !ts.isStringLiteralLike(statement.moduleSpecifier)) continue;
    const exportClause = statement.exportClause;
    if (exportClause && ts.isNamedExports(exportClause) &&
        !exportClause.elements.some((element) =>
          element.name.text === name || element.propertyName?.text === name)) continue;
    const target = resolveModuleFile(file, statement.moduleSpecifier.text, scan);
    if (target && addProviderForName(target, name, programFiles, scan, new Set(visited))) {
      programFiles.add(file);
      found = true;
    }
  }
  return found;
}

function addModuleWithReexports(
  file: string,
  programFiles: Set<string>,
  scan: SourceScanCache,
  visited = new Set<string>(),
): void {
  if (visited.has(file)) return;
  visited.add(file);
  programFiles.add(file);
  const sourceFile = parsedSource(file, scan);
  for (const statement of sourceFile.statements) {
    if (!ts.isExportDeclaration(statement) || !statement.moduleSpecifier ||
        !ts.isStringLiteralLike(statement.moduleSpecifier)) continue;
    const target = resolveModuleFile(file, statement.moduleSpecifier.text, scan);
    if (target) addModuleWithReexports(target, programFiles, scan, visited);
  }
}

function programFilesForUnresolved(scan: SourceScanCache): Set<string> {
  const programFiles = new Set<string>();
  for (const [file, pending] of scan.unresolved) {
    programFiles.add(file);
    const sourceFile = parsedSource(file, scan);
    const names = new Set<string>();
    for (const node of pending) {
      for (const match of node.getText(sourceFile).matchAll(/[A-Za-z_$][\w$]*/g)) names.add(match[0]);
    }
    for (const statement of sourceFile.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteralLike(statement.moduleSpecifier)) continue;
      const clause = statement.importClause;
      if (!clause) continue;
      const target = resolveModuleFile(file, statement.moduleSpecifier.text, scan);
      if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
        if (target) addModuleWithReexports(target, programFiles, scan);
        continue;
      }
      const bindings = new Map<string, string>();
      if (clause.name) bindings.set(clause.name.text, 'default');
      if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const element of clause.namedBindings.elements) {
          bindings.set(element.name.text, element.propertyName?.text ?? element.name.text);
        }
      }
      for (const [local, exported] of bindings) {
        if (!target || !names.has(local)) continue;
        programFiles.add(target);
        if (exported === 'default' || !addProviderForName(target, exported, programFiles, scan)) {
          addModuleWithReexports(target, programFiles, scan);
        }
      }
    }
  }
  return programFiles;
}

describe('产品源码中的字段展示占位', () => {
  let scan: SourceScanCache;

  beforeAll(() => {
    scan = loadSourceScan();
  });

  it('通过字段位置发现新文案，并区分钱包的状态值', () => {
    const code = "const rows = [['银行卡号', '受保护内容'], ['账户状态', '正常']]; const value = contactPhone ?? '不可披露';";
    const source = ts.createSourceFile('example.ts', code, ts.ScriptTarget.Latest, false);
    expect([...displayLiterals(source).keys()]).toEqual(['受保护内容', '不可披露']);
    expect(isContactDisplayPlaceholder('正常')).toBe(false);
  });

  it('前端回显和共享 formatter 的固定文案均无法作为真实联系资料提交', () => {
    const missing: string[] = [];
    const files = scan.files;
    const wallet = path.join(root, 'apps/web/src/app/wallet/wallet-page-content.tsx');
    expect(files).toContain(wallet);
    let valuesByFile = scan.literalValues;
    if (scan.unresolved.size > 0) {
      const program = ts.createProgram([...programFilesForUnresolved(scan)], {
        allowJs: true, jsx: ts.JsxEmit.Preserve, noResolve: true, noLib: true, types: [], baseUrl: root,
        paths: {
          '@/*': ['apps/web/src/*'],
          '@mengine/contracts': ['packages/contracts/src/index.ts'],
          '@mengine/domain-rules': ['packages/domain-rules/src/index.ts'],
        },
      });
      const checker = program.getTypeChecker();
      valuesByFile = new Map(scan.literalValues);
      for (const file of scan.unresolved.keys()) {
        const sourceFile = program.getSourceFile(file);
        if (!sourceFile) continue;
        const values = new Map(valuesByFile.get(file) ?? []);
        for (const [value, line] of displayLiterals(sourceFile, checker)) values.set(value, line);
        valuesByFile.set(file, values);
      }
    }
    for (const file of files) {
      const values = valuesByFile.get(file) ?? new Map<string, number>();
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
