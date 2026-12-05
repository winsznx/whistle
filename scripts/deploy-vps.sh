#!/usr/bin/env bash
# Ships the backend to the shared VPS and (re)starts the Compose project `whistle`.
# Touches only /home/ubuntu/whistle, the whistle-* containers and the whistle-data volume.
# The shared Caddy is configured once by hand, see ops/README.md.
#
# Usage: scripts/deploy-vps.sh [--skip-env]
#   --skip-env   do not upload .env (keep the one already on the VPS)
#
# The uploaded .env is a copy of the local one with BOT_ADDRESSES and DEMO_ADDRESS added
# (scripts/derive-public-env.ts), so the recorder can tag bot bets without the mnemonic.
# Compose reads it with --env-file and hands each container only the variables it lists.
set -euo pipefail

readonly REMOTE_HOST="${WHISTLE_SSH_HOST:-kordaen}"
readonly REMOTE_DIR="/home/ubuntu/whistle"
readonly COMPOSE=(docker compose -f ops/docker-compose.yml --env-file .env)

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${repo_root}"

upload_env=1
case "${1:-}" in
  "") ;;
  --skip-env) upload_env=0 ;;
  *) echo "usage: $0 [--skip-env]" >&2; exit 64 ;;
esac

die() {
  echo "deploy-vps: $*" >&2
  exit 1
}

remote() {
  ssh "${REMOTE_HOST}" "$@"
}

for required in Dockerfile ops/docker-compose.yml pnpm-lock.yaml deployments/testnet.json docs/evidence/outages.json; do
  [[ -f "${required}" ]] || die "missing ${required}"
done
upload_env_file=""
cleanup() {
  if [[ -n "${upload_env_file}" ]]; then
    rm -f "${upload_env_file}"
  fi
}
trap cleanup EXIT

if (( upload_env )); then
  [[ -f .env ]] || die "missing .env (or pass --skip-env)"
  upload_env_file="$(mktemp "${TMPDIR:-/tmp}/whistle-env.XXXXXX")"
  chmod 600 "${upload_env_file}"
  node scripts/derive-public-env.ts .env "${upload_env_file}" || die "could not derive public addresses from .env"
fi

echo "== preflight on ${REMOTE_HOST}"
remote "free -m && df -h /home/ubuntu && docker network inspect compose_default --format 'network {{.Name}} ok'" \
  || die "preflight failed: is the shared Caddy network compose_default present?"

echo "== sync repo subset to ${REMOTE_HOST}:${REMOTE_DIR}"
remote "mkdir -p '${REMOTE_DIR}/backups'"
sync_paths=()
for path in \
  Dockerfile .dockerignore .npmrc \
  package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json \
  packages services data deployments ops docs/evidence \
  apps/*/package.json; do
  if [[ -e "${path}" ]]; then
    sync_paths+=("${path}")
  fi
done

rsync -azR --delete \
  --exclude '.env' --exclude '.env.*' \
  --exclude 'internal/' \
  --exclude 'node_modules/' \
  --exclude 'contracts/lib/' \
  --exclude '.next/' \
  --exclude '*.sqlite' --exclude '*.sqlite-wal' --exclude '*.sqlite-shm' \
  --exclude '.DS_Store' \
  "${sync_paths[@]}" "${REMOTE_HOST}:${REMOTE_DIR}/"

if (( upload_env )); then
  echo "== upload .env (mode 600)"
  scp -q "${upload_env_file}" "${REMOTE_HOST}:${REMOTE_DIR}/.env.upload"
  remote "chmod 600 '${REMOTE_DIR}/.env.upload' && mv '${REMOTE_DIR}/.env.upload' '${REMOTE_DIR}/.env'"
else
  remote "test -f '${REMOTE_DIR}/.env'" || die "no .env on the VPS; run without --skip-env once"
  remote "grep -q '^BOT_ADDRESSES=' '${REMOTE_DIR}/.env'" \
    || echo "deploy-vps: warning: the VPS .env has no BOT_ADDRESSES; the recorder will not tag bot bets until a deploy without --skip-env" >&2
fi

git_commit="$(git rev-parse HEAD 2>/dev/null || true)"
if [[ -n "$(git status --porcelain 2>/dev/null)" ]]; then
  git_commit="${git_commit:+${git_commit}-dirty}"
fi
[[ "${git_commit}" =~ ^[0-9a-f]{40}(-dirty)?$ ]] || git_commit=""

echo "== build and start (commit ${git_commit:-unknown})"
remote "cd '${REMOTE_DIR}' && ${COMPOSE[*]} build && GIT_COMMIT='${git_commit}' ${COMPOSE[*]} up -d --force-recreate --remove-orphans"

echo "== remove superseded whistle images"
remote "docker image prune -f --filter label=com.whistle.project=whistle >/dev/null"

echo "== status"
remote "cd '${REMOTE_DIR}' && ${COMPOSE[*]} ps && docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' \$(${COMPOSE[*]} ps -q)"

cat <<EOF

Deployed. Check the API through Caddy:
  curl -fsS https://whistle-api.158.220.85.120.sslip.io/v1/healthz
Logs:
  ssh ${REMOTE_HOST} 'cd ${REMOTE_DIR} && ${COMPOSE[*]} logs -f --tail 100'
EOF
