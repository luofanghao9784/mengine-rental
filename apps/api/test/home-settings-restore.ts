export async function withHomeSettingsRestore(body: () => Promise<void>, restore: () => Promise<void>) {
  try {
    await body();
  } catch (bodyError) {
    try {
      await restore();
    } catch (restoreError) {
      throw new AggregateError([bodyError, restoreError],
        `首页设置主体失败：${String(bodyError)}\n首页设置还原失败：${String(restoreError)}`);
    }
    throw bodyError;
  }
  await restore();
}
