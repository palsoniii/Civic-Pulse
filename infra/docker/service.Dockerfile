# One image recipe for the gateway and every backend service:
#   docker build -f infra/docker/service.Dockerfile --build-arg SERVICE=user-service --build-arg PORT=3001 .
# The image runs the service, its worker (RUN_MODE=worker) or its migrations (prisma migrate deploy).
FROM node:24.24.0-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS base
# Prisma picks its database engine by looking at openssl
RUN apk add --no-cache openssl
WORKDIR /app
ARG SERVICE

FROM base AS manifests
COPY package.json package-lock.json ./
COPY packages/shared-types/package.json packages/shared-types/
COPY packages/shared-middleware/package.json packages/shared-middleware/
COPY packages/shared-redis/package.json packages/shared-redis/
COPY apps/${SERVICE}/package.json apps/${SERVICE}/

FROM manifests AS production-deps
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --workspace=apps/${SERVICE} --no-audit --no-fund \
    && mkdir -p apps/${SERVICE}/node_modules

FROM manifests AS build
RUN --mount=type=cache,target=/root/.npm npm ci --workspace=apps/${SERVICE} --include-workspace-root --no-audit --no-fund
COPY tsconfig.json turbo.json ./
COPY packages/ packages/
COPY apps/${SERVICE}/ apps/${SERVICE}/
RUN for p in shared-types shared-middleware shared-redis; do npm run build --workspace=packages/$p || exit 1; done \
    && npm run build --workspace=apps/${SERVICE} \
    # Only gives every service the folders copied below, also those without a database
    && mkdir -p apps/${SERVICE}/prisma apps/${SERVICE}/generated \
    && find packages apps -name '*.map' -not -path '*/node_modules/*' -delete

FROM base AS runtime
ARG PORT=3000
ENV NODE_ENV=production PORT=${PORT} CHECKPOINT_DISABLE=1 PATH=/app/node_modules/.bin:$PATH
COPY --from=production-deps /app/node_modules node_modules
COPY --from=production-deps /app/package.json ./
COPY --from=build /app/packages packages
COPY --from=production-deps /app/apps/${SERVICE} apps/${SERVICE}
COPY --from=build /app/apps/${SERVICE}/dist apps/${SERVICE}/dist
COPY --from=build /app/apps/${SERVICE}/prisma apps/${SERVICE}/prisma
COPY --from=build /app/apps/${SERVICE}/generated apps/${SERVICE}/generated
WORKDIR /app/apps/${SERVICE}
USER node
EXPOSE ${PORT}
HEALTHCHECK --interval=15s --timeout=5s --retries=3 --start-period=30s --start-interval=1s \
  CMD wget -qO /dev/null http://127.0.0.1:$PORT/readyz || exit 1
CMD ["node", "dist/server.js"]
