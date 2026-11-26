export type DemoLoginPrefill = {
  account: string;
  password: string;
  showShortcuts: boolean;
};

/**
 * Demo account hints for the login screen.
 * The production branch is a compile-time constant under Next.js (`NODE_ENV` is inlined),
 * so the password literal is dropped from production client bundles.
 * Login page must read this object and must not repeat the password outside that branch.
 */
export const demoLoginPrefill: DemoLoginPrefill =
  process.env.NODE_ENV === 'production'
    ? { account: '', password: '', showShortcuts: false }
    : {
        account: 'admin@demo.local',
        password: 'DemoPass123!',
        showShortcuts: true,
      };
