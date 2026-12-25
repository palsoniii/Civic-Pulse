FROM node:24.24.0-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,target=/root/.npm npm ci --workspace=apps/web --include-workspace-root --no-audit --no-fund
COPY apps/web/ apps/web/
RUN npm run build --workspace=apps/web

# Runs as a normal user
FROM nginxinc/nginx-unprivileged:1.30.6-alpine@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03 AS runtime
# Where /api goes. Both settings are read when the container starts, so one image works everywhere
ENV GATEWAY_URL=http://gateway:3000
# The storage address browsers use, without a path. The security policy allows no other origin for photos
ENV S3_PUBLIC_URL=http://localhost:9000
ENV NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1
COPY infra/docker/nginx/security-headers.conf /etc/nginx/security-headers.conf
COPY infra/docker/nginx/default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 5173
HEALTHCHECK --interval=15s --timeout=5s --retries=3 --start-period=10s --start-interval=1s \
  CMD wget -qO /dev/null http://127.0.0.1:5173/livez || exit 1
