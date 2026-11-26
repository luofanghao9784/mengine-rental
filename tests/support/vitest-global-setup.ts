import { spawnSync } from 'node:child_process';
import path from 'node:path';

/**
 * Vitest loads this file through its own runner. Keep the import graph empty
 * and reset the database in a separate tsx process, the same way `pnpm db:bootstrap` runs.
 */
export default function setup(): void {
  const root = path.resolve(__dirname, '../..');
  const tsxCli = path.join(root, 'node_modules/tsx/dist/cli.mjs');
  const script = path.join(root, 'tests/support/reset-demo-database.ts');
  const result = spawnSync(process.execPath, [tsxCli, script], {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
  });
  if (result.status !== 0) {
    throw new Error(`reset-demo-database exited with status ${result.status ?? 'null'}`);
  }
  warmApiAfterReset();
}

function warmApiAfterReset(): void {
  const body = JSON.stringify({
    account: 'admin@demo.local',
    password: 'DemoPass123!',
    companyId: '11111111-1111-4111-8111-111111111111',
  });
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const probe = spawnSync(
      'curl',
      [
        '-s',
        '-o',
        '/dev/null',
        '-w',
        '%{http_code}',
        '-X',
        'POST',
        'http://127.0.0.1:4000/api/v1/auth/login',
        '-H',
        'content-type: application/json',
        '-d',
        body,
      ],
      { encoding: 'utf8' },
    );
    const code = (probe.stdout || '').trim();
    if (code === '200' || code === '000' || code === '') return;
    spawnSync('sleep', ['0.25']);
  }
}
