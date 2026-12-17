# syntax=docker/dockerfile:1.7
# Multi-stage, non-root, slim image for somnus-wellness-service (ADR 0034).
# The build plan §3.4 pins Node 24 LTS. Same shape as the other NestJS images.

# ---- 1. build (install, build the shared packages, build the service) ----
FROM node:24-alpine AS build
WORKDIR /app/services/somnus-wellness-service
RUN apk add --no-cache libc6-compat
RUN corepack enable
# pnpm resolves the workspace from the root files, so they must be visible.
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml /app/
COPY packages /app/packages
COPY services/somnus-wellness-service ./
# Exactly the versions in the lockfile, or the build fails.
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --config.dangerouslyAllowAllBuilds=true --filter @somnus/wellness-service...
# The @somnus/* packages' dist/ is gitignored; build them before nest build.
RUN pnpm --filter "@somnus/wellness-service^..." --if-present run build
RUN pnpm exec nest build
# The image migrates up only (`node dist/migrate.js`, ADR 0034 §3): the
# hand-written down migrations stay in the repository and never reach the image.
RUN find drizzle -name '*.down.sql' -delete && ! find drizzle -name '*.down.sql' | grep -q .

# ---- 2. runtime ----
FROM node:24-alpine AS runtime
ENV NODE_ENV=production \
    PORT=8080
RUN addgroup -S somnus && adduser -S somnus -G somnus
# Same WORKDIR as the build stage, so the pnpm-workspace symlinks resolve.
WORKDIR /app/services/somnus-wellness-service
COPY --from=build --chown=somnus:somnus /app/services/somnus-wellness-service/dist ./dist
# The migration history, up only, for the migration job (ADR 0034 §3). No secret in it.
COPY --from=build --chown=somnus:somnus /app/services/somnus-wellness-service/drizzle ./drizzle
COPY --from=build --chown=somnus:somnus /app/services/somnus-wellness-service/node_modules ./node_modules
COPY --from=build --chown=somnus:somnus /app/node_modules /app/node_modules
COPY --from=build --chown=somnus:somnus /app/packages /app/packages
USER somnus
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD wget -qO- http://127.0.0.1:8080/health/live || exit 1
CMD ["node", "dist/main.js"]
