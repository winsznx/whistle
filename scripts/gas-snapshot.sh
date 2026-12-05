#!/usr/bin/env bash
# Writes or checks contracts/.gas-snapshot with the exact flags CI uses.
# Usage: scripts/gas-snapshot.sh [--check]
# Fork tests need live RPCs. Fuzz gas averages differed between two runs with the same --fuzz-seed
# on Foundry 1.7.1, so the snapshot tracks deterministic unit tests only.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${repo_root}/contracts"

mode=()
if [[ "${1:-}" == "--check" ]]; then
  mode=(--check)
elif [[ $# -gt 0 ]]; then
  echo "usage: $0 [--check]" >&2
  exit 64
fi

forge snapshot ${mode[@]+"${mode[@]}"} \
  --no-match-path "test/fork/**" \
  --no-match-test "^(testFuzz|invariant)"
