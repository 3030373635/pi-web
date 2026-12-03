# syntax=docker/dockerfile:1
ARG GATEWAY_NODE_IMAGE=node:24.22.3-bookworm-slim
FROM ${GATEWAY_NODE_IMAGE} AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --no-audit --no-fund

FROM dependencies AS runtime
ENV NODE_ENV=production PORT=30141 HENGSHU_DATABASE_PATH=/data/auth.sqlite
RUN mkdir -p /data && chown node:node /data
COPY --chown=node:node server.mjs store.mjs proxy.mjs page.mjs captcha.mjs cli.mjs LICENSE.reference ./
COPY --chown=node:node public ./public
USER node
EXPOSE 30141
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:30141/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "server.mjs"]

FROM runtime AS test
COPY --chown=node:node *.test.mjs ./
CMD ["npm", "test"]

FROM runtime AS production
