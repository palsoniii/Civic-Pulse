FROM node:24.24.0-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,target=/root/.npm npm ci --workspace=apps/web --include-workspace-root --no-audit --no-fund
COPY apps/web/ apps/web/
RUN npm run build --workspace=apps/web

# The official image: the one made to run as a normal user gets security fixes weeks later. So do that here
FROM nginx:1.31.0-alpine@sha256:2f07d83bf561b506400dc183b1b2003803e39efbd22451f848adaba14d28c7c7 AS runtime
RUN sed -i -e '/^user /d' -e 's,^pid .*,pid /tmp/nginx.pid;,' \
      -e 's,^http {,http {\n    client_body_temp_path /tmp/client;\n    proxy_temp_path /tmp/proxy;\n    fastcgi_temp_path /tmp/fastcgi;\n    uwsgi_temp_path /tmp/uwsgi;\n    scgi_temp_path /tmp/scgi;,' /etc/nginx/nginx.conf \
    && chown -R nginx:nginx /etc/nginx/conf.d
USER 101
# Where /api goes. Both settings are read when the container starts, so one image works everywhere
ENV GATEWAY_URL=http://gateway:3000
# The storage address browsers use, without a path. The security policy allows no other origin for photos
ENV S3_PUBLIC_URL=http://localhost:9000
# Address search: anything that speaks like Nominatim. The public one allows one request a second for the whole site
ENV GEOCODER_URL=https://nominatim.openstreetmap.org
# In a public demo: {"accounts":[{"name","email","password"}],"resetAt":"03:00 UTC"}
ENV DEMO=null
ENV NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1
COPY infra/docker/nginx/security-headers.conf /etc/nginx/security-headers.conf
COPY infra/docker/nginx/default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 5173
HEALTHCHECK --interval=15s --timeout=5s --retries=3 --start-period=10s --start-interval=1s \
  CMD wget -qO /dev/null http://127.0.0.1:5173/livez || exit 1
