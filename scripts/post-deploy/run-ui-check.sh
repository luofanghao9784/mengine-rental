#!/usr/bin/env bash
set +x
set -euo pipefail
cd "$(dirname "$0")/../.."

export E2E_WEB_BASE_URL="${E2E_WEB_BASE_URL:-http://mengine-test.tail368a7a.ts.net:8080}"
export E2E_API_BASE_URL="${E2E_API_BASE_URL:-$E2E_WEB_BASE_URL}"
export E2E_CHROME_PATH="${E2E_CHROME_PATH:-/usr/bin/google-chrome}"
test_host="${POST_DEPLOY_SSH_HOST:-mengine-test}"
test_url='http://mengine-test.tail368a7a.ts.net:8080'
[[ "$test_host" = mengine-test && "$E2E_API_BASE_URL" = "$test_url" && "$E2E_WEB_BASE_URL" = "$test_url" ]] || {
  echo '改价点检仅限 mengine-test 同机 HTTP/API/SSH。' >&2; exit 1;
}
sha="$(git rev-parse HEAD)"
config_dir="$HOME/.config/mengine-rental"
window_end() {
  node - "$config_dir/bill-price-window.json" "$sha" <<'NODE'
const fs = require('node:fs');
const [file, sha] = process.argv.slice(2);
try {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077)) process.exit(1);
  const auth = JSON.parse(fs.readFileSync(file, 'utf8'));
  const end = Date.parse(auth.end);
  if (auth.exclusive !== true || auth.host !== 'mengine-test' || auth.companyId !== '11111111-1111-4111-8111-111111111111' ||
    auth.sha !== sha || !(Date.parse(auth.start) <= Date.now() && Date.now() < end)) process.exit(1);
  process.stdout.write(String(end));
} catch { process.exit(1); }
NODE
}
window_end >/dev/null || { echo '缺少本版本 Alpha 独占窗口授权，或授权已失效。' >&2; exit 1; }

if [[ -z "${E2E_SEED_PASSWORD:-}" ]]; then
  read_password() {
    if [[ -n "${SEED_DEMO_TS:-}" ]]; then
      cat -- "$SEED_DEMO_TS"
    elif git cat-file -e origin/main:apps/api/prisma/seed-demo.ts 2>/dev/null; then
      git show origin/main:apps/api/prisma/seed-demo.ts
    else
      git show origin/main:packages/database/scripts/seed-demo.ts
    fi
  }
  if ! E2E_SEED_PASSWORD="$(read_password | node -e \
    'const m = require("node:fs").readFileSync(0, "utf8").match(/hashPassword\(\x27([^\x27]+)\x27\)/); if (!m) process.exit(1); process.stdout.write(m[1])')"; then
    echo '无法从 seed-demo.ts 读取演示口令，请设置 SEED_DEMO_TS 或 E2E_SEED_PASSWORD。' >&2
    exit 1
  fi
  export E2E_SEED_PASSWORD
fi

[[ -x "$E2E_CHROME_PATH" ]] || { echo 'E2E_CHROME_PATH 不可执行。' >&2; exit 1; }

state_dir="$(mktemp -d)"
export POST_DEPLOY_STATE="$state_dir/fixtures.json"
node -e 'const { randomBytes } = require("node:crypto"); process.stdout.write(JSON.stringify({
  prefix: `测试-勿用-${randomBytes(8).toString("hex")}-`, housingIds: [],
}))' > "$POST_DEPLOY_STATE"

remote_cleanup() {
  local state revision_guard=''
  state="$(base64 -w0 < "${2:-$POST_DEPLOY_STATE}")" || return 1
  case "$1" in preflight|policy-open) revision_guard="test \"\$(cat /opt/mengine-rental/current/REVISION)\" = '$sha' && ";; esac
  ssh -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=5 -o ServerAliveCountMax=2 \
    -- "$test_host" "${revision_guard}cd /opt/mengine-rental/current/apps/api && set -a && . /opt/mengine-rental/shared/.env && set +a && CHECK_MODE=$1 CHECK_STATE=$state node --input-type=module -" \
    < scripts/post-deploy/cleanup-fixtures.mjs
}

finish() {
  local status=$? clean_status=0
  trap '' INT TERM
  unset E2E_SEED_PASSWORD
  if [[ -f "$state_dir/policy.json" ]]; then
    remote_cleanup policy-restore "$state_dir/policy.json" || clean_status=1
  fi
  if [[ "$preflight_ok" = 1 ]]; then remote_cleanup clean || clean_status=1; fi
  remote_cleanup release || clean_status=1
  if [[ "$clean_status" = 0 ]]; then
    rm -f -- "$POST_DEPLOY_STATE" "$POST_DEPLOY_STATE.verified" "$POST_DEPLOY_STATE.347-verified" "$state_dir/policy.json" "$state_dir/policy.tmp"
    rmdir -- "$state_dir"
  else
    echo "夹具清理或策略恢复核验失败；保留本轮清单：$state_dir" >&2
    if [[ "$status" = 0 ]]; then status=1; fi
  fi
  exit "$status"
}

preflight_ok=0
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
if ! remote_cleanup preflight; then
  echo '测试机 Prisma 清理预检失败；尚未创建夹具。' >&2
  exit 1
fi
preflight_ok=1
check=bill-price-decrease.ui-check.ts
pnpm exec vitest run --config tests/post-deploy/ui-check.config.ts --exclude "**/$check"
until_ms="$(window_end)" || { echo '金额点检开始前窗口授权已失效。' >&2; exit 1; }
snapshot="$(remote_cleanup policy-snapshot)"
# 先持久化原指纹和预分配 ID；即使 SSH 在提交后断开，EXIT 也能独立恢复。
node - "$POST_DEPLOY_STATE" "$snapshot" "$until_ms" > "$state_dir/policy.tmp" <<'NODE'
const [file, snapshot, until] = process.argv.slice(2);
const state = JSON.parse(require('node:fs').readFileSync(file, 'utf8'));
process.stdout.write(JSON.stringify({ ...state, ...JSON.parse(snapshot), until: Number(until),
  policyId: require('node:crypto').randomUUID(), ruleKey: `${state.prefix}320-price-window` }));
NODE
mv "$state_dir/policy.tmp" "$state_dir/policy.json"
remote_cleanup policy-open "$state_dir/policy.json"
remaining=$(( (until_ms - $(date +%s%3N)) / 1000 ))
(( remaining > 0 )) || exit 1
BILL_PRICE_WINDOW_OPEN=1 POST_DEPLOY_SHA="$sha" POST_DEPLOY_WINDOW_UNTIL="$until_ms" \
  timeout --foreground "$remaining" pnpm exec vitest run --config tests/post-deploy/ui-check.config.ts "$check"
[[ -f "$POST_DEPLOY_STATE.verified" ]] || { echo '未完成两次真实改价与刷新核账。' >&2; exit 1; }
[[ -f "$POST_DEPLOY_STATE.347-verified" ]] || { echo '未完成同房定金甲乙改价与刷新核账。' >&2; exit 1; }
