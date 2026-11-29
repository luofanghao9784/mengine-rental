import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

function readSource(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8');
}

describe('已租「更多」· 换房 / 原条件换房 / 延期 / 转租', () => {
  it('四个入口都存在，未采集项带待采集标记，原条件换房只打开占位', () => {
    const source = readSource('./property-rent-list-inner.tsx');

    expect(source).toContain('<span>换房</span>');
    expect(source).toContain('原条件换房');
    expect(source).toContain("setPendingCollectionFlow({ flowName: '原条件换房' })");
    expect(source).toContain('<PendingCollectionModal');
    expect(source).toMatch(/runRoomAction\(mr, 'extend'\)[\s\S]*?延期 <span data-pending-collection/);
    expect(source).toMatch(/runRoomAction\(mr, 'transfer'\)[\s\S]*?转租 <span data-pending-collection/);

    // 已采的是「租客换房」；原条件换房的差异表单未采集，列表里不得再出现自拟模式入口。
    expect(source).not.toContain('按原条件平移换房');
    expect(source).not.toContain('原条件平移换房');
    expect(source).not.toContain("mode: 'ORIGINAL_TERMS'");
  });

  it('延期 / 转租现有内部表单保留，但明确标注未与全房通核对', () => {
    const source = readSource('./property-rent-list-inner.tsx');
    expect(source).toContain('全房通「延期」办理表单待采集');
    expect(source).toContain('全房通「转租」办理表单待采集');
  });
});