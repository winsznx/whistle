# syntax=docker/dockerfile:1.7
# Images for the backend services. Build one with its target:
#   docker build --target api .        (api, publisher, recorder, bots, backup)
# ops/docker-compose.yml builds all of them.
#
# The four Node images share every layer except the final ENV, so on the VPS they cost
# one copy of node_modules on disk, not four.

ARG NODE_IMAGE=node:22-bookworm-slim
ARG ALPINE_IMAGE=alpine:3.23

FROM ${NODE_IMAGE} AS node-base
ARG PNPM_VERSION=10.18.0
ENV COREPACK_HOME=/opt/corepack \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable \
    && corepack prepare "pnpm@${PNPM_VERSION}" --activate \
    && chmod -R a+rX "${COREPACK_HOME}"
WORKDIR /app

# Installs production dependencies for the four services and their workspace dependencies only.
# The services run TypeScript through tsx (a runtime dependency), so there is no compile step.
FROM node-base AS workspace
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY . .
RUN --mount=type=cache,id=whistle-pnpm-store,target=/opt/pnpm-store \
    pnpm install --frozen-lockfile --prod --store-dir /opt/pnpm-store --package-import-method copy \
      --filter "@whistle/api..." \
      --filter "@whistle/publisher..." \
      --filter "@whistle/recorder..." \
      --filter "@whistle/bots..."

FROM node-base AS runtime
LABEL org.opencontainers.image.title="whistle" \
      org.opencontainers.image.licenses="MIT" \
      com.whistle.project="whistle"
RUN apt-get update \
    && apt-get install -y --no-install-recommends wget \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /data /app/deployments /app/data \
    && chown node:node /data
COPY --from=workspace /app/package.json /app/pnpm-workspace.yaml /app/tsconfig.base.json ./
COPY --from=workspace /app/node_modules ./node_modules
COPY --from=workspace /app/packages ./packages
COPY --from=workspace /app/services ./services
COPY --chmod=0755 ops/docker/service-entrypoint.sh /usr/local/bin/whistle-service
ENV NODE_ENV=production \
    DATABASE_PATH=/data/whistle.sqlite \
    DEPLOYMENTS_PATH=/app/deployments/testnet.json
USER node
ENTRYPOINT ["/usr/local/bin/whistle-service"]

FROM runtime AS api
ENV WHISTLE_SERVICE=api
EXPOSE 8080

FROM runtime AS publisher
ENV WHISTLE_SERVICE=publisher
EXPOSE 8787 8788

FROM runtime AS recorder
ENV WHISTLE_SERVICE=recorder

FROM runtime AS bots
ENV WHISTLE_SERVICE=bots

# Nightly sqlite3 .backup of the shared database.
FROM ${ALPINE_IMAGE} AS backup
LABEL com.whistle.project="whistle"
RUN apk add --no-cache sqlite \
    && mkdir -p /data /backups \
    && chown 1000:1000 /data /backups
COPY --chmod=0755 ops/docker/backup.sh /usr/local/bin/whistle-backup
USER 1000:1000
ENTRYPOINT ["/usr/local/bin/whistle-backup"]
