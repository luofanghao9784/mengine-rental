import { describe, expect, it } from 'vitest';
import { resolveTabForRoute } from './workspace-tabs-provider';

describe('工作区页签标题', () => {
  it('钱包页显示「钱包账户」而不是回退成「工作区」', () => {
    expect(resolveTabForRoute('/wallet', new URLSearchParams())).toEqual({
      key: '/wallet',
      title: '钱包账户',
      href: '/wallet',
    });
  });
});