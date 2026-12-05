import { expect, it } from 'vitest';
import { withHomeSettingsRestore } from './home-settings-restore';

it.each([[true, true], [true, false], [false, true], [false, false]])(
  '主体失败=%s，还原失败=%s', async (bodyFails, restoreFails) => {
    const calls: string[] = [];
    const bodyError = new Error('测试-勿用：保存失败');
    const restoreError = new Error('测试-勿用：快照不一致');
    const result = withHomeSettingsRestore(async () => {
      calls.push('主体');
      if (bodyFails) throw bodyError;
    }, async () => {
      calls.push('还原');
      if (restoreFails) throw restoreError;
    });

    if (bodyFails && restoreFails) {
      await expect(result).rejects.toThrow(/主体.*保存失败[\s\S]*还原.*快照不一致/);
      await result.catch((error: AggregateError) => {
        expect(error.errors).toHaveLength(2);
        expect(error.errors[0]).toBe(bodyError);
        expect(error.errors[1]).toBe(restoreError);
      });
    } else if (bodyFails || restoreFails) {
      await expect(result).rejects.toBe(bodyFails ? bodyError : restoreError);
    } else {
      await expect(result).resolves.toBeUndefined();
    }
    expect(calls).toStrictEqual(['主体', '还原']);
  },
);
