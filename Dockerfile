# syntax=docker/dockerfile:1.7

# OpenDeck is a pnpm workspace. The build stage compiles shared, engine, server
# and the Vite client; the runtime stage keeps only production dependencies and
# the compiled output. The pinned pnpm version matches package.json.
ARG NODE_VERSION=24-bookworm-slim

FROM node:${NODE_VERSION} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true
RUN corepack enable && corepack prepare pnpm@10.32.1 --activate
WORKDIR /app

FROM base AS manifests
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json ./apps/server/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/engine/package.json ./packages/engine/package.json
COPY packages/shared/package.json ./packages/shared/package.json

FROM manifests AS deps
RUN --mount=type=cache,id=opendeck-pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile

FROM manifests AS prod-deps
RUN --mount=type=cache,id=opendeck-pnpm,target=/pnpm/store \
    pnpm install --prod --frozen-lockfile

FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY packages/engine ./packages/engine
COPY apps/server ./apps/server
COPY apps/web ./apps/web
RUN pnpm build

FROM node:${NODE_VERSION} AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001 \
    WEB_DIST_DIR=/app/apps/web/dist \
    PACKS_DIR=/app/packs \
    DATABASE_PATH=/app/data/opendeck.db
WORKDIR /app

# Production workspace layout: root/package-level node_modules symlinks and the
# compiled workspace packages. Built files are copied from the build stage.
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=prod-deps --chown=node:node /app/packages ./packages
COPY --from=prod-deps --chown=node:node /app/apps/server ./apps/server
COPY --from=prod-deps --chown=node:node /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=build --chown=node:node /app/packages/shared/dist ./packages/shared/dist
COPY --from=build --chown=node:node /app/packages/engine/dist ./packages/engine/dist
COPY --from=build --chown=node:node /app/apps/server/dist ./apps/server/dist
COPY --from=build --chown=node:node /app/apps/web/dist ./apps/web/dist
COPY --chown=node:node packs ./packs

# The named data volume inherits this ownership on first creation. Packs are
# normally bind-mounted read-only by compose, while this baked copy keeps the
# image usable on its own.
RUN mkdir -p /app/data && chown -R node:node /app/data

USER node
EXPOSE 3001

HEALTHCHECK --interval=15s --timeout=3s --start-period=15s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || '3001') + '/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "apps/server/dist/index.js"]
