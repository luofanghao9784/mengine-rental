#!/usr/bin/env bash
# Run every test suite from a freshly bootstrapped database.
# Requires PostgreSQL (DATABASE_URL / MIGRATOR_DATABASE_URL), Redis, and Chrome/Chromium.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if [[ ! -f .env ]]; then
  cp .env.example .env
fi

port_open() {
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "$1" || true)"
  [[ "${code}" != "000" && -n "${code}" ]]
}
if port_open "http://127.0.0.1:4000/" || port_open "http://127.0.0.1:3000/login"; then
  echo "pnpm test:all rebuilds the database. Stop processes on :4000 and :3000 first." >&2
  exit 1
fi

pnpm --filter @mengine/contracts build
pnpm --filter @mengine/domain-rules build
pnpm --filter @mengine/database build
pnpm --filter @mengine/api build

pnpm db:bootstrap -- --reset
pnpm --filter @mengine/database seed:qft

pnpm test

API_PID=""
WEB_PID=""
cleanup() {
  if [[ -n "${API_PID}" ]]; then
    kill "${API_PID}" 2>/dev/null || true
    wait "${API_PID}" 2>/dev/null || true
  fi
  if [[ -n "${WEB_PID}" ]]; then
    kill "${WEB_PID}" 2>/dev/null || true
    wait "${WEB_PID}" 2>/dev/null || true
  fi
}
trap cleanup EXIT

login_code() {
  curl -s -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:4000/api/v1/auth/login \
    -H 'content-type: application/json' \
    -d '{"account":"admin@demo.local","password":"DemoPass123!","companyId":"11111111-1111-4111-8111-111111111111"}' \
    || true
}

if [[ "$(login_code)" != "200" ]]; then
  node apps/api/dist/main.js > /tmp/mengine-api-test-all.log 2>&1 &
  API_PID=$!
fi

if ! curl -sf -o /dev/null http://127.0.0.1:3000/login; then
  pnpm --filter @mengine/web dev > /tmp/mengine-web-test-all.log 2>&1 &
  WEB_PID=$!
fi

ready=0
for _ in $(seq 1 90); do
  web_code="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/login || true)"
  if [[ "$(login_code)" == "200" && "${web_code}" == "200" ]]; then
    ready=1
    break
  fi
  sleep 1
done
if [[ "${ready}" != "1" ]]; then
  echo "API or web did not become ready. See /tmp/mengine-api-test-all.log and /tmp/mengine-web-test-all.log" >&2
  exit 1
fi

CHROME="${E2E_CHROME_PATH:-}"
if [[ -z "${CHROME}" ]]; then
  for candidate in google-chrome google-chrome-stable chromium chromium-browser; do
    if command -v "${candidate}" >/dev/null 2>&1; then
      CHROME="$(command -v "${candidate}")"
      break
    fi
  done
fi
if [[ -z "${CHROME}" ]]; then
  echo "Chrome/Chromium is required. Set E2E_CHROME_PATH." >&2
  exit 1
fi

E2E_CHROME_PATH="${CHROME}" ./node_modules/.bin/vitest run --config tests/e2e/vitest.config.ts
