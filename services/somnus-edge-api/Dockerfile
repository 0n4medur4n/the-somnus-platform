# syntax=docker/dockerfile:1.7
# Multi-stage, non-root, slim image for somnus-edge-api.
# The build plan §3.4 pins Node 24 LTS.

# ---- 1. build (deps, build, install all in one stage so the
#        pnpm-workspace symlinks resolve correctly) ----
FROM node:24-alpine AS build
WORKDIR /app/services/somnus-edge-api
RUN apk add --no-cache libc6-compat
RUN corepack enable
# pnpm-workspace and root package.json must be visible because pnpm
# resolves the workspace from the package being installed.
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml /app/
COPY packages /app/packages
COPY services/somnus-edge-api ./
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --config.dangerouslyAllowAllBuilds=true --filter @somnus/edge-api...
# Build the @somnus/* workspace packages this service depends on. Their dist/ is
# gitignored, so in a clean checkout (CI, and any fresh build context) it does
# not exist yet -- without this, `nest build` cannot resolve @somnus/* imports.
RUN pnpm --filter "@somnus/edge-api^..." --if-present run build
RUN pnpm exec nest build

# ---- 2. geoip: the IP-to-place database for the emergency numbers (ADR 0033).
#        Its own stage, so it downloads alongside the build. DB-IP City Lite,
#        CC BY 4.0 ("IP Geolocation by DB-IP"). ----
FROM node:24-alpine AS geoip
WORKDIR /geoip
COPY services/somnus-edge-api/scripts/fetch-geoip.mjs ./
RUN node fetch-geoip.mjs /geoip/dbip-city-lite.mmdb && rm fetch-geoip.mjs

# ---- 3. runtime ----
FROM node:24-alpine AS runtime
ENV NODE_ENV=production \
    PORT=8080 \
    SERVICE_NAME=somnus-edge-api
RUN addgroup -S somnus && adduser -S somnus -G somnus
# Keep the same WORKDIR as the build stage so the pnpm-workspace
# symlinks continue to resolve at runtime. The dist + node_modules
# are already in the right places.
WORKDIR /app/services/somnus-edge-api
COPY --from=build --chown=somnus:somnus /app/services/somnus-edge-api/dist ./dist
COPY --from=build --chown=somnus:somnus /app/services/somnus-edge-api/node_modules ./node_modules
# pnpm-workspace places transitive deps in a virtual store at
# /app/node_modules/.pnpm/ that the top-level symlinks resolve to.
COPY --from=build --chown=somnus:somnus /app/node_modules /app/node_modules
# The @somnus/* symlinks in node_modules resolve with four ".."
# segments to /app/packages/<name>. We must copy the packages tree
# at exactly that absolute path for the symlinks to resolve.
COPY --from=build --chown=somnus:somnus /app/packages /app/packages
# Read-only, read by PlaceResolver (default GEOIP_DB_PATH).
COPY --from=geoip /geoip/dbip-city-lite.mmdb /app/geoip/dbip-city-lite.mmdb
USER somnus
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD wget -qO- http://127.0.0.1:8080/health/live || exit 1
CMD ["node", "dist/main.js"]
