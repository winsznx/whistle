#!/usr/bin/env bash
# Local three-chain harness: Anvil for Unichain Sepolia (1301), Lasna (5318007) and Base Sepolia (84532),
# contracts deployed by contracts/script/DeployLocal.s.sol, and the test delivery process from services/harness.
# Test wiring only. Never used for evidence or the demo.
set -euo pipefail
set -m

# shellcheck source=scripts/lib/local-env.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/local-env.sh"

readonly LOCAL_DEPLOYMENTS="${WHISTLE_REPO_ROOT}/deployments/local.json"
readonly ENV_FILE="${WHISTLE_LOCAL_DIR}/local.env"
readonly LOCAL_REACTIVE_FUNDING_WEI="1000000000000000000"
# Real chains mine on an interval. Automine would put every transaction in its own block and hide
# delivery latency, heartbeat ages and clock drift, so the harness mines one block per second.
readonly LOCAL_WALLET_USDC="10000000000"
readonly LOCAL_BLOCK_TIME_S="${WHISTLE_LOCAL_BLOCK_TIME:-1}"

die() {
  echo "local-up: $*" >&2
  exit 1
}

require() {
  local bin
  for bin in "$@"; do
    command -v "${bin}" >/dev/null 2>&1 || die "missing '${bin}' on PATH"
  done
}

wait_for_rpc() {
  local url="$1" expected="$2" got=""
  for _ in $(seq 1 50); do
    got="$(cast chain-id --rpc-url "${url}" 2>/dev/null || true)"
    [[ "${got}" == "${expected}" ]] && return 0
    sleep 0.2
  done
  die "${url} did not answer with chain id ${expected} (got '${got}')"
}

derive_key() {
  cast wallet private-key --mnemonic "${WHISTLE_LOCAL_MNEMONIC}" --mnemonic-index "$1"
}

start_anvil() {
  local name="$1" port="$2" chain_id="$3" url
  url="$(local_rpc_url "${port}")"
  if cast chain-id --rpc-url "${url}" >/dev/null 2>&1; then
    die "port ${port} already serves an RPC. Run scripts/local-down.sh first."
  fi
  anvil \
    --host 127.0.0.1 \
    --port "${port}" \
    --chain-id "${chain_id}" \
    --mnemonic "${WHISTLE_LOCAL_MNEMONIC}" \
    --accounts 10 \
    --balance 10000 \
    --block-time "${LOCAL_BLOCK_TIME_S}" \
    >"$(local_log_file "anvil-${name}")" 2>&1 &
  echo "$!" >"$(local_pid_file "anvil-${name}")"
  wait_for_rpc "${url}" "${chain_id}"
  echo "anvil ${name}: ${url} chain ${chain_id}"
}

write_env_file() {
  local deployer publisher demo
  deployer="$(derive_key 6)"
  publisher="$(derive_key 7)"
  demo="$(derive_key 5)"
  (
    umask 077
    cat >"${ENV_FILE}" <<EOF
UNICHAIN_SEPOLIA_RPC=$(local_rpc_url 8545)
LASNA_RPC=$(local_rpc_url 8546)
BASE_SEPOLIA_RPC=$(local_rpc_url 8547)
UNICHAIN_SEPOLIA_WSS=ws://127.0.0.1:8545
BASE_SEPOLIA_WSS=ws://127.0.0.1:8547
DEPLOYER_PRIVATE_KEY=${deployer}
PUBLISHER_PRIVATE_KEY=${publisher}
DEMO_PRIVATE_KEY=${demo}
BOTS_MNEMONIC="${WHISTLE_LOCAL_MNEMONIC}"
DEPLOYMENTS_PATH=${LOCAL_DEPLOYMENTS}
DATABASE_PATH=${WHISTLE_LOCAL_DIR}/whistle.sqlite
NEXT_PUBLIC_API_URL=http://localhost:8080/v1
NEXT_PUBLIC_UNICHAIN_SEPOLIA_RPC=$(local_rpc_url 8545)
NEXT_PUBLIC_LASNA_RPC=$(local_rpc_url 8546)
NEXT_PUBLIC_BASE_SEPOLIA_RPC=$(local_rpc_url 8547)
EOF
  )
}

# The deploy scripts update an existing file key by key, so start from the testnet shape with every
# deployed address cleared. Pinned Reactive addresses and token fields are kept for DeployLocal to override.
seed_deployments() {
  jq '
    .network = "local" | .commit = "" | .deployedAt = "" |
    .chains |= with_entries(.value |= with_entries(
      if .key == "deployBlock" then .value = 0
      elif (.key | IN("name", "usdc", "callbackProxy", "system")) then .
      else .value = "" end
    ))
  ' "${WHISTLE_REPO_ROOT}/deployments/testnet.json" >"${LOCAL_DEPLOYMENTS}"
}

local_address() {
  jq -r --arg chain "$1" --arg field "$2" '.chains[$chain][$field]' "${LOCAL_DEPLOYMENTS}"
}

# Runs one contracts/script/*.s.sol against a local chain with the local env loaded.
# Extra NAME=value arguments are exported for that run only.
run_forge_script() {
  local script="$1" rpc_url="$2"
  shift 2
  (
    set -a
    # shellcheck source=/dev/null
    source "${ENV_FILE}"
    set +a
    export DEPLOYMENTS_FILE="../deployments/local.json"
    # Local chains reuse the testnet chain ids, so their broadcast records must never land in contracts/broadcast.
    export FOUNDRY_BROADCAST="${WHISTLE_LOCAL_DIR}/broadcast"
    local assignment
    for assignment in "$@"; do
      export "${assignment?}"
    done
    cd "${WHISTLE_REPO_ROOT}/contracts"
    echo "== ${script} on ${rpc_url}"
    forge script "script/${script}" --rpc-url "${rpc_url}" --private-key "${DEPLOYER_PRIVATE_KEY}" --broadcast
  ) >>"$(local_log_file deploy)" 2>&1 || die "${script} failed, see $(local_log_file deploy)"
}

# Lasna's system contract does not exist on Anvil. The harness owns the stand-in: it records subscriptions and
# callback requests as the events its delivery process reads. It must be in place before WhistleReactive subscribes.
install_harness_stubs() {
  (
    cd "${WHISTLE_REPO_ROOT}"
    HARNESS_LASNA_RPC="$(local_rpc_url 8546)" HARNESS_BASE_RPC="$(local_rpc_url 8547)" \
      pnpm --filter @whistle/harness cli stubs
  ) >>"$(local_log_file deploy)" 2>&1 || die "installing the harness stubs failed, see $(local_log_file deploy)"
}

# Deployment order of PRD 13.7: feed, reactive contract, destinations (relay and markets), then wiring.
# Callback proxies keep their pinned addresses; the harness impersonates them.
deploy_contracts() {
  local unichain base lasna
  unichain="$(local_rpc_url 8545)"
  lasna="$(local_rpc_url 8546)"
  base="$(local_rpc_url 8547)"

  [[ -f "${WHISTLE_REPO_ROOT}/contracts/script/DeployLocal.s.sol" ]] || die "missing contracts/script/DeployLocal.s.sol"
  : >"$(local_log_file deploy)"
  seed_deployments
  (cd "${WHISTLE_REPO_ROOT}/contracts" && forge build) >>"$(local_log_file deploy)" 2>&1 \
    || die "forge build failed, see $(local_log_file deploy)"
  install_harness_stubs

  run_forge_script DeployFeed.s.sol "${unichain}"
  run_forge_script DeployReactive.s.sol "${lasna}" "REACTIVE_FUNDING=${LOCAL_REACTIVE_FUNDING_WEI}"
  local reactive
  reactive="$(local_address 5318007 reactive)"
  run_forge_script DeployLocal.s.sol "${base}" \
    "LOCAL_CALLBACK_PROXY=$(local_address 84532 callbackProxy)" "LOCAL_REACTIVE=${reactive}"
  run_forge_script DeployLocal.s.sol "${unichain}" \
    "LOCAL_CALLBACK_PROXY=$(local_address 1301 callbackProxy)" "LOCAL_REACTIVE=${reactive}"
  run_forge_script WireReactive.s.sol "${lasna}"

  jq -e '
    [.chains["1301"].feed, .chains["5318007"].reactive]
    + ([.chains["1301"], .chains["84532"]] | map(.relay, .book, .exchange, .vault, .controlBook, .usdc))
    | all(. != "")
  ' "${LOCAL_DEPLOYMENTS}" >/dev/null || die "${LOCAL_DEPLOYMENTS} is missing deployed addresses"
  echo "contracts deployed: ${LOCAL_DEPLOYMENTS#"${WHISTLE_REPO_ROOT}"/}"
}

# On testnets the bot and guided-run wallets take Circle USDC from the faucet. Locally they get MockUSDC:
# BOTS_MNEMONIC indices 0 honest, 1 courtside, 2 maker, and index 5 the guided-run wallet.
fund_wallets() {
  local chain_id port usdc index address
  for chain_id in 1301 84532; do
    [[ "${chain_id}" == 1301 ]] && port=8545 || port=8547
    usdc="$(local_address "${chain_id}" usdc)"
    for index in 0 1 2 5; do
      address="$(cast wallet address --mnemonic "${WHISTLE_LOCAL_MNEMONIC}" --mnemonic-index "${index}")"
      cast send --rpc-url "$(local_rpc_url "${port}")" --private-key "$(derive_key 6)" \
        "${usdc}" "mint(address,uint256)" "${address}" "${LOCAL_WALLET_USDC}" >>"$(local_log_file deploy)" 2>&1 \
        || die "minting MockUSDC to ${address} on ${chain_id} failed, see $(local_log_file deploy)"
    done
  done
  echo "wallets funded: bots and guided-run wallet hold MockUSDC on 1301 and 84532"
}

start_harness() {
  [[ -f "${WHISTLE_REPO_ROOT}/services/harness/package.json" ]] || die "missing services/harness"
  (
    set -a
    # shellcheck source=/dev/null
    source "${ENV_FILE}"
    set +a
    cd "${WHISTLE_REPO_ROOT}"
    exec pnpm --filter @whistle/harness cli deliver --manifest "${LOCAL_DEPLOYMENTS}"
  ) >"$(local_log_file harness)" 2>&1 &
  echo "$!" >"$(local_pid_file harness)"
  sleep 2
  kill -0 "$(<"$(local_pid_file harness)")" 2>/dev/null || die "harness exited, see $(local_log_file harness)"
  echo "harness: running"
}

stop_started_on_failure() {
  local status=$?
  (( status == 0 )) && return 0
  echo "local-up: failed, stopping what was started. Logs kept in ${WHISTLE_LOCAL_DIR}" >&2
  local entry
  local_stop harness
  for entry in "${WHISTLE_LOCAL_CHAINS[@]}"; do
    local_stop "anvil-${entry%%:*}"
  done
  return "${status}"
}

main() {
  require anvil cast forge jq pnpm
  mkdir -p "${WHISTLE_LOCAL_DIR}"
  trap stop_started_on_failure EXIT

  local entry name port chain_id
  for entry in "${WHISTLE_LOCAL_CHAINS[@]}"; do
    IFS=: read -r name port chain_id <<<"${entry}"
    start_anvil "${name}" "${port}" "${chain_id}"
  done

  write_env_file
  deploy_contracts
  fund_wallets
  start_harness

  cat <<EOF

Local stack is up. State and logs: ${WHISTLE_LOCAL_DIR}

Next steps
  Load the local env:   set -a; source ${ENV_FILE}; set +a
  Run a replay:         pnpm publisher replay --match <statsbombId> --mode windows --feed-lag 1.5
  Start the API:        pnpm --filter @whistle/api start
  Run the web app:      pnpm dev
  End-to-end tests:     pnpm --filter @whistle/web test:e2e
  Stop everything:      bash scripts/local-down.sh
EOF
}

main "$@"
