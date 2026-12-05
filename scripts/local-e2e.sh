#!/usr/bin/env bash
# End-to-end check of the whole loop on the local three-chain harness: starts the publisher (serve), recorder, API
# and bots against the chains from scripts/local-up.sh, runs one guided run through the API and verifies every step
# with scripts/local-e2e-check.ts. Exits non-zero if any step is missing. Test wiring only, never evidence.
#
#   bash scripts/local-e2e.sh        uses a running local stack, or brings one up (and down again) itself
#
# Env: WHISTLE_E2E_TIMEOUT_S (default 240), WHISTLE_E2E_TRUTH_PORT (default 8787), WHISTLE_LOCAL_DIR.
set -euo pipefail
set -m

# shellcheck source=scripts/lib/local-env.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/local-env.sh"

readonly ENV_FILE="${WHISTLE_LOCAL_DIR}/local.env"
readonly API_URL="http://127.0.0.1:8080/v1"
readonly TIMEOUT_S="${WHISTLE_E2E_TIMEOUT_S:-240}"
readonly TRUTH_PORT="${WHISTLE_E2E_TRUTH_PORT:-8787}"
readonly SERVICES=(e2e-publisher e2e-recorder e2e-api e2e-bots e2e-stream)
started_stack=false

die() {
  echo "local-e2e: $*" >&2
  exit 1
}

cleanup() {
  local status=$? name
  for name in "${SERVICES[@]}"; do
    local_stop "${name}" >/dev/null
  done
  if [[ "${started_stack}" == true ]]; then
    bash "${WHISTLE_REPO_ROOT}/scripts/local-down.sh" >/dev/null
  elif (( status != 0 )); then
    echo "local-e2e: logs in ${WHISTLE_LOCAL_DIR}" >&2
  fi
  return "${status}"
}

# Runs `pnpm <args>` in the background with the local env plus the settings every service shares in this test.
start_service() {
  local name="$1"
  shift
  (
    set -a
    # shellcheck source=/dev/null
    source "${ENV_FILE}"
    INTERNAL_TOKEN=local-e2e-internal
    TRUTH_WS_TOKEN=local-e2e-truth
    TRUTH_WS_PORT="${TRUTH_PORT}"
    TRUTH_WS_URL="ws://127.0.0.1:${TRUTH_PORT}/truth"
    PUBLISHER_INTERNAL_URL=http://127.0.0.1:8788
    REPLAY_SCHEDULE_ENABLED=false
    API_HOST=127.0.0.1
    GUIDED_COOLDOWN_MS=0
    GUIDED_PER_IP_MS=0
    set +a
    cd "${WHISTLE_REPO_ROOT}"
    exec pnpm "$@"
  ) >"$(local_log_file "${name}")" 2>&1 &
  echo "$!" >"$(local_pid_file "${name}")"
}

wait_until() {
  local what="$1" seconds="$2"
  shift 2
  for _ in $(seq 1 "$((seconds * 2))"); do
    "$@" >/dev/null 2>&1 && return 0
    sleep 0.5
  done
  die "timed out after ${seconds} s waiting for ${what}"
}

main() {
  command -v pnpm >/dev/null || die "missing pnpm on PATH"
  trap cleanup EXIT
  if ! cast chain-id --rpc-url "$(local_rpc_url 8545)" >/dev/null 2>&1; then
    bash "${WHISTLE_REPO_ROOT}/scripts/local-up.sh"
    started_stack=true
  fi
  [[ -f "${ENV_FILE}" ]] || die "missing ${ENV_FILE}; run scripts/local-up.sh"

  start_service e2e-publisher --filter @whistle/publisher serve
  start_service e2e-recorder --filter @whistle/recorder start
  wait_until "the publisher" 60 curl -fsS -H "x-internal-token: local-e2e-internal" http://127.0.0.1:8788/internal/status
  start_service e2e-api --filter @whistle/api start
  start_service e2e-bots --filter @whistle/bots start
  wait_until "the API" 60 curl -fsS "${API_URL}/healthz"
  wait_until "the bots" 60 grep -q "truth channel connected" "$(local_log_file e2e-bots)"

  curl -sN "${API_URL}/stream" >"$(local_log_file e2e-stream)" 2>&1 &
  echo "$!" >"$(local_pid_file e2e-stream)"

  local response id
  response="$(curl -fsS -X POST "${API_URL}/guided-run")" || die "POST /guided-run failed"
  id="$(jq -r '.id' <<<"${response}")"
  [[ -n "${id}" && "${id}" != null ]] || die "POST /guided-run returned no id: ${response}"
  echo "guided run ${id} started"

  node --experimental-strip-types "${WHISTLE_REPO_ROOT}/scripts/local-e2e-check.ts" \
    --api "${API_URL}" --id "${id}" --stream "$(local_log_file e2e-stream)" --timeout-s "${TIMEOUT_S}"
}

main "$@"
