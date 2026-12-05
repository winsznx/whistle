# Shared settings for scripts/local-up.sh and scripts/local-down.sh. Sourced, not executed.
# shellcheck shell=bash disable=SC2034

WHISTLE_REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WHISTLE_LOCAL_DIR="${WHISTLE_LOCAL_DIR:-${RUNNER_TEMP:-${TMPDIR:-/tmp}}/whistle-local}"
WHISTLE_LOCAL_DIR="${WHISTLE_LOCAL_DIR%/}"

# name:port:chain-id. Lasna sits between the two destination chains.
WHISTLE_LOCAL_CHAINS=(
  "unichain:8545:1301"
  "lasna:8546:5318007"
  "base:8547:84532"
)

# Anvil's public test mnemonic. These accounts hold no value anywhere.
WHISTLE_LOCAL_MNEMONIC="test test test test test test test test test test test junk"

local_rpc_url() {
  printf 'http://127.0.0.1:%s' "$1"
}

local_pid_file() {
  printf '%s/%s.pid' "${WHISTLE_LOCAL_DIR}" "$1"
}

local_log_file() {
  printf '%s/%s.log' "${WHISTLE_LOCAL_DIR}" "$1"
}

# Background jobs run in their own process group (set -m in the caller), so the
# group id equals the recorded pid and stopping it also stops child processes.
local_stop() {
  local name="$1" pid_file pid
  pid_file="$(local_pid_file "${name}")"
  [[ -f "${pid_file}" ]] || return 0
  pid="$(<"${pid_file}")"
  if kill -0 "${pid}" 2>/dev/null; then
    kill -TERM -- "-${pid}" 2>/dev/null || kill -TERM "${pid}" 2>/dev/null || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      kill -0 "${pid}" 2>/dev/null || break
      sleep 0.5
    done
    if kill -0 "${pid}" 2>/dev/null; then
      kill -KILL -- "-${pid}" 2>/dev/null || kill -KILL "${pid}" 2>/dev/null || true
    fi
    echo "stopped ${name} (pid ${pid})"
  fi
  rm -f "${pid_file}"
}
