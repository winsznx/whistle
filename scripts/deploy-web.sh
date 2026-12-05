#!/usr/bin/env bash
# Deploys apps/web to Vercel production with the CLI, without a Git connection.
#
# The web app imports @whistle/shared and deployments/testnet.json from the workspace, so the
# upload is a staged copy of the monorepo subset it needs, with the project Root Directory set to
# apps/web and the install run from the workspace root. Staging also guarantees .env, internal/
# and keys can never be uploaded.
#
# Usage: scripts/deploy-web.sh
# Env:   VERCEL_BIN (CLI path), VERCEL_PROJECT (default whistle), VERCEL_SCOPE (team slug, optional)
set -euo pipefail

readonly DEFAULT_VERCEL_BIN="${HOME}/.nvm/versions/node/v24.19.0/bin/vercel"
readonly PROJECT="${VERCEL_PROJECT:-whistle}"
readonly DEFAULT_API_URL="https://whistle-api.158.220.85.120.sslip.io/v1"

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${repo_root}"

die() {
  echo "deploy-web: $*" >&2
  exit 1
}

resolve_vercel() {
  if [[ -n "${VERCEL_BIN:-}" ]]; then
    printf '%s' "${VERCEL_BIN}"
  elif [[ -x "${DEFAULT_VERCEL_BIN}" ]]; then
    printf '%s' "${DEFAULT_VERCEL_BIN}"
  elif command -v vercel >/dev/null 2>&1; then
    command -v vercel
  else
    die "Vercel CLI not found. Set VERCEL_BIN."
  fi
}

vercel_bin="$(resolve_vercel)"
scope_args=()
if [[ -n "${VERCEL_SCOPE:-}" ]]; then
  scope_args=(--scope "${VERCEL_SCOPE}")
fi

vercel() {
  "${vercel_bin}" ${scope_args[@]+"${scope_args[@]}"} "$@"
}

[[ -f apps/web/package.json ]] || die "missing apps/web"
[[ -f pnpm-lock.yaml ]] || die "missing pnpm-lock.yaml"

# Corepack makes Vercel use the exact pnpm from package.json#packageManager.
# NEXT_PUBLIC_* values are public by definition (they ship in the browser bundle).
build_env=(--build-env "ENABLE_EXPERIMENTAL_COREPACK=1")
has_api_url=0
if [[ -f .env ]]; then
  while IFS= read -r line; do
    key="${line%%=*}"
    value="${line#*=}"
    value="${value%\"}"
    value="${value#\"}"
    [[ -n "${value}" ]] || continue
    if [[ "${value}" =~ ^(https?|wss?)://(localhost|127\.0\.0\.1)([:/]|$) ]]; then
      echo "skipping ${key}: points at this machine" >&2
      continue
    fi
    if [[ "${key}" == "NEXT_PUBLIC_API_URL" ]]; then
      has_api_url=1
    fi
    build_env+=(--build-env "${key}=${value}")
  done < <(grep -E '^NEXT_PUBLIC_[A-Z0-9_]+=' .env || true)
fi
if (( ! has_api_url )); then
  build_env+=(--build-env "NEXT_PUBLIC_API_URL=${DEFAULT_API_URL}")
fi

stage="$(mktemp -d "${TMPDIR:-/tmp}/whistle-web.XXXXXX")"
trap 'rm -rf -- "${stage}"' EXIT

echo "== stage monorepo subset"
stage_paths=()
for path in \
  package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json .npmrc \
  packages apps/web deployments \
  services/*/package.json; do
  if [[ -e "${path}" ]]; then
    stage_paths+=("${path}")
  fi
done
rsync -aR \
  --exclude 'node_modules/' --exclude '.next/' --exclude '.vercel/' \
  --exclude '.env' --exclude '.env.*' \
  --exclude 'playwright-report/' --exclude 'test-results/' \
  "${stage_paths[@]}" "${stage}/"

echo "== ensure project ${PROJECT}"
if ! vercel project inspect "${PROJECT}" >/dev/null 2>&1; then
  vercel project create "${PROJECT}"
fi
vercel project update "${PROJECT}" \
  --framework nextjs \
  --root-directory apps/web \
  --install-command "pnpm install --frozen-lockfile --filter @whistle/web..." \
  --auto-detect build-command \
  --auto-detect output-directory \
  --source-files-outside-root-directory \
  --node-version 22.x \
  --yes

echo "== deploy to production"
(
  cd "${stage}"
  vercel deploy --prod --yes --project "${PROJECT}" ${build_env[@]+"${build_env[@]}"}
)
