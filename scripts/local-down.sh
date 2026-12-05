#!/usr/bin/env bash
# Stops everything scripts/local-up.sh started and removes its state directory.
# deployments/local.json is kept; the next local-up overwrites it.
set -euo pipefail

# shellcheck source=scripts/lib/local-env.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/local-env.sh"

local_stop harness
for entry in "${WHISTLE_LOCAL_CHAINS[@]}"; do
  local_stop "anvil-${entry%%:*}"
done

if [[ -d "${WHISTLE_LOCAL_DIR}" ]]; then
  rm -rf -- "${WHISTLE_LOCAL_DIR}"
  echo "removed ${WHISTLE_LOCAL_DIR}"
fi
