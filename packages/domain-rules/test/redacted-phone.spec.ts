import { describe, expect, it } from 'vitest';
import { REDACTED_PHONE } from '../src/redacted-phone';

describe('REDACTED_PHONE', () => {
  it('无电话查看权限时列表与导出共用的全遮蔽占位', () => {
    expect(REDACTED_PHONE).toBe('***********');
  });
});