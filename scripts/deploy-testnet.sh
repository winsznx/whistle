#!/usr/bin/env bash
# Deploys Whistle to Reactive Lasna, Unichain Sepolia and Base Sepolia in the documented order and funds what needs
# funding. Every step is skipped when deployments/testnet.json already records its result, so a failed run can be
# re-run from the top.
#
# Usage: scripts/deploy-testnet.sh
#
# Reads from .env: DEPLOYER_PRIVATE_KEY, PUBLISHER_ADDRESS (or PUBLISHER_PRIVATE_KEY), DEMO_ADDRESS, BOTS_MNEMONIC and
# the three RPC URLs. Amounts can be overridden with the variables below; all are in ether units of the chain's native
# token except the USDC values, which are in USDC.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${repo_root}"
[[ -f "${WHISTLE_ENV_FILE:-.env}" ]] || { echo "deploy-testnet: missing .env" >&2; exit 1; }
set -a
# shellcheck disable=SC1090
. "${WHISTLE_ENV_FILE:-./.env}"
set +a

readonly MANIFEST="${WHISTLE_MANIFEST:-deployments/testnet.json}"
export DEPLOYMENTS_FILE="../${MANIFEST}"
readonly LASNA_FAUCET_BASE="0x2afaFD298b23b62760711756088F75B7409f5967"
readonly BASE_USDC="0x036CbD53842c5426634e7929541eC2318f3dCF7e"
readonly UNI_USDC="0x31d0220469e10c4E71834a79b1f276d740d3768F"

LREACT_TARGET="${LREACT_TARGET:-40}"
REACTIVE_FUNDING_LREACT="${REACTIVE_FUNDING_LREACT:-30}"
RELAY_FUNDING_ETH="${RELAY_FUNDING_ETH:-0.02}"
PUBLISHER_UNI_ETH="${PUBLISHER_UNI_ETH:-0.05}"
WALLET_ETH="${WALLET_ETH:-0.01}"
VAULT_SEED_SHARE="${VAULT_SEED_SHARE:-0.9}"

B="${BASE_SEPOLIA_RPC}"
U="${UNICHAIN_SEPOLIA_RPC}"
L="${LASNA_RPC}"
deployer="$(cast wallet address --private-key "${DEPLOYER_PRIVATE_KEY}")"
publisher="${PUBLISHER_ADDRESS:-$(cast wallet address --private-key "${PUBLISHER_PRIVATE_KEY}")}"

log() { printf '== %s\n' "$*"; }
die() { printf 'deploy-testnet: %s\n' "$*" >&2; exit 1; }
manifest() { python3 -c "import json,sys;d=json.load(open('${MANIFEST}'));print(d['chains']['$1'].get('$2',''))"; }
deployed() { [[ "$(manifest "$1" "$2")" =~ ^0x[0-9a-fA-F]{40}$ ]]; }
eth() { cast balance "$1" --rpc-url "$2" -e; }
gte() { python3 -c "import sys;sys.exit(0 if float('$1')>=float('$2') else 1)"; }
send() { cast send --private-key "${DEPLOYER_PRIVATE_KEY}" --rpc-url "$@" >/dev/null; }
forge_run() {
  local script="$1" rpc="$2"
  shift 2
  (cd contracts && forge script "script/${script}" --rpc-url "${rpc}" --private-key "${DEPLOYER_PRIVATE_KEY}" --broadcast --slow "$@")
}

log "deployer ${deployer}"
log "balances: base $(eth "${deployer}" "$B") ETH, unichain $(eth "${deployer}" "$U") ETH, lasna $(eth "${deployer}" "$L") lREACT"

log "build"
(cd contracts && forge build >/dev/null)

if ! deployed 5318007 reactive; then
  lasna="$(eth "${deployer}" "$L")"
  if ! gte "${lasna}" "${LREACT_TARGET}"; then
    need="$(python3 -c "print(round((${LREACT_TARGET}-${lasna})/100+0.001,4))")"
    gte "$(eth "${deployer}" "$B")" "${need}" || die "need ${need} Base Sepolia ETH to buy lREACT"
    log "buy lREACT: ${need} Base Sepolia ETH to the Lasna faucet (1 ETH = 100 lREACT)"
    send "$B" "${LASNA_FAUCET_BASE}" "request(address)" "${deployer}" --value "${need}ether"
    for _ in $(seq 1 60); do
      gte "$(eth "${deployer}" "$L")" "${REACTIVE_FUNDING_LREACT}" && break
      sleep 5
    done
    gte "$(eth "${deployer}" "$L")" "${REACTIVE_FUNDING_LREACT}" || die "lREACT did not arrive on Lasna"
  fi
fi

if ! deployed 1301 feed; then
  log "DeployFeed on Unichain Sepolia"
  forge_run DeployFeed.s.sol "$U"
fi

if ! deployed 5318007 reactive; then
  log "DeployReactive on Lasna with ${REACTIVE_FUNDING_LREACT} lREACT"
  REACTIVE_FUNDING="$(cast to-wei "${REACTIVE_FUNDING_LREACT}")" forge_run DeployReactive.s.sol "$L"
fi

for chain in 84532 1301; do
  if ! deployed "${chain}" relay; then
    rpc="$U"; [[ "${chain}" == 84532 ]] && rpc="$B"
    log "DeployDestination on ${chain}"
    RELAY_FUNDING="$(cast to-wei "${RELAY_FUNDING_ETH}")" forge_run DeployDestination.s.sol "${rpc}"
  fi
done

reactive="$(manifest 5318007 reactive)"
wired="$(cast call "${reactive}" "relayChains()(uint256[])" --rpc-url "$L")"
if [[ "${wired}" != *84532* || "${wired}" != *1301* ]]; then
  log "WireReactive on Lasna"
  forge_run WireReactive.s.sol "$L"
fi

log "gas for the publisher and the service wallets"
pub_uni="$(eth "${publisher}" "$U")"
gte "${pub_uni}" "${PUBLISHER_UNI_ETH}" || send "$U" "${publisher}" --value "${PUBLISHER_UNI_ETH}ether"
wallets=("${DEMO_ADDRESS}")
for i in 0 1 2; do wallets+=("$(cast wallet address --mnemonic "${BOTS_MNEMONIC}" --mnemonic-index "$i")"); done
for w in "${wallets[@]}"; do
  for rpc in "$B" "$U"; do
    gte "$(eth "$w" "${rpc}")" "${WALLET_ETH}" || send "${rpc}" "$w" --value "${WALLET_ETH}ether"
  done
done

seed_vaults() {
  local chain="$1" rpc="$2" usdc="$3"
  local balance share vault
  balance="$(cast call "${usdc}" "balanceOf(address)(uint256)" "${deployer}" --rpc-url "${rpc}" | cut -d' ' -f1)"
  share="$(python3 -c "print(int(${balance}*${VAULT_SEED_SHARE}//2))")"
  if (( share < 1000000 )); then
    log "skip vault seeding on ${chain}: deployer holds ${balance} USDC base units"
    return
  fi
  for key in vault controlVault; do
    vault="$(manifest "${chain}" "${key}")"
    if [[ "$(cast call "${vault}" "totalSupply()(uint256)" --rpc-url "${rpc}" | cut -d' ' -f1)" != "0" ]]; then
      log "${key} on ${chain} already seeded"
      continue
    fi
    log "seed ${key} on ${chain} with ${share} USDC base units"
    send "${rpc}" "${usdc}" "approve(address,uint256)" "${vault}" "${share}"
    send "${rpc}" "${vault}" "deposit(uint256,address)" "${share}" "${deployer}"
  done
}
seed_vaults 84532 "$B" "${BASE_USDC}"
seed_vaults 1301 "$U" "${UNI_USDC}"

log "done. Commit ${MANIFEST}, then run scripts/deploy-vps.sh and scripts/deploy-web.sh"
