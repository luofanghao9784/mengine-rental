import { spawnSync } from 'node:child_process';
import path from 'node:path';

/**
 * Vitest loads this file through its own runner. Keep the import graph empty
 * and reset the database in a separate tsx process, the same way `pnpm db:bootstrap` runs.
 */
export default function setup(): void {
  const root = path.resolve(__dirname, '../..');
  const script = path.join(root, 'tests/support/reset-demo-database.ts');
  // `pnpm exec` resolves workspace dependencies such as dotenv. A bare
  // `node tsx` spawn from tests/support does not.
  const result = spawnSync('pnpm', ['exec', 'tsx', script], {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
  });
  if (result.status !== 0) {
    throw new Error(`reset-demo-database exited with status ${result.status ?? 'null'}`);
  }
  warmApiAfterReset();
}

const API_WARMUP_MS = 30_000;
const API_WARMUP_INTERVAL_SEC = '0.5';

function warmApiAfterReset(): void {
  const body = JSON.stringify({
    account: 'admin@demo.local',
    password: 'DemoPass123!',
    companyId: '11111111-1111-4111-8111-111111111111',
  });
  const deadline = Date.now() + API_WARMUP_MS;
  let sawHttp = false;
  while (Date.now() < deadline) {
    const probe = spawnSync(
      'curl',
      [
        '-s',
        '-o',
        '/dev/null',
        '-w',
        '%{http_code}',
        '--max-time',
        '5',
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
    if (code === '200') return;
    if (code === '000' || code === '') {
      if (!sawHttp) return;
    } else {
      sawHttp = true;
    }
    if (Date.now() >= deadline) break;
    spawnSync('sleep', [API_WARMUP_INTERVAL_SEC]);
  }
  if (sawHttp) {
    throw new Error(
      `API on :4000 answered login with a non-200 status for ${API_WARMUP_MS / 1000}s after the demo database reset.`,
    );
  }
}
