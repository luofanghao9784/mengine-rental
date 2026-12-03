#!/usr/bin/env bash
set +x
set -euo pipefail
cd "$(dirname "$0")/../.."

export E2E_WEB_BASE_URL="${E2E_WEB_BASE_URL:-http://mengine-test.tail368a7a.ts.net:8080}"
export E2E_API_BASE_URL="${E2E_API_BASE_URL:-$E2E_WEB_BASE_URL}"
export E2E_CHROME_PATH="${E2E_CHROME_PATH:-/usr/bin/google-chrome}"
test_host="${POST_DEPLOY_SSH_HOST:-mengine-test}"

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
  local state
  state="$(base64 -w0 < "$POST_DEPLOY_STATE")" || return 1
  ssh -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=5 -o ServerAliveCountMax=2 \
    -- "$test_host" "cd /opt/mengine-rental/current/apps/api && set -a && . /opt/mengine-rental/shared/.env && set +a && CHECK_MODE=$1 CHECK_STATE=$state node --input-type=module -" \
    < scripts/post-deploy/cleanup-fixtures.mjs
}

finish() {
  local status=$?
  unset E2E_SEED_PASSWORD
  if remote_cleanup clean; then
    rm -f -- "$POST_DEPLOY_STATE"
    rmdir -- "$state_dir"
  else
    echo "点检夹具清理失败；可能残留的房源 ID 及本次前缀（清理清单：$POST_DEPLOY_STATE）：" >&2
    cat -- "$POST_DEPLOY_STATE" >&2
    exit 1
  fi
  exit "$status"
}

if ! remote_cleanup preflight; then
  echo '测试机 Prisma 清理预检失败；尚未创建夹具。' >&2
  rm -f -- "$POST_DEPLOY_STATE"
  rmdir -- "$state_dir"
  exit 1
fi
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
pnpm exec vitest run --config tests/post-deploy/ui-check.config.ts
