import { afterEach, describe, expect, it, vi } from 'vitest';

async function loadPrefill(nodeEnv: string) {
  vi.stubEnv('NODE_ENV', nodeEnv);
  vi.resetModules();
  const mod = await import('./demo-credentials');
  return mod.demoLoginPrefill;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('demo login prefill', () => {
  it('prefills the demo account outside production', async () => {
    await expect(loadPrefill('development')).resolves.toEqual({
      account: 'admin@demo.local',
      password: 'DemoPass123!',
      showShortcuts: true,
    });
  });

  it('does not prefill or offer shortcuts in production', async () => {
    await expect(loadPrefill('production')).resolves.toEqual({
      account: '',
      password: '',
      showShortcuts: false,
    });
  });
});
