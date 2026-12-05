# syntax=docker/dockerfile:1.10
ARG NODE_IMAGE=node:22.23.4-alpine
FROM ${NODE_IMAGE} AS base
WORKDIR /app
# Package mirrors default to CN mirrors; CI overrides them with the upstream registries
# (--build-arg APK_MIRROR=dl-cdn.alpinelinux.org NPM_REGISTRY=https://registry.npmjs.org).
ARG APK_MIRROR=mirrors.aliyun.com
RUN sed -i "s|dl-cdn.alpinelinux.org|${APK_MIRROR}|g" /etc/apk/repositories

FROM base AS builder

RUN apk --no-cache upgrade && apk --no-cache add python3 make g++ linux-headers

ARG NPM_REGISTRY=https://registry.npmmirror.com
COPY package.json package-lock.json ./
RUN npm ci --registry=${NPM_REGISTRY}

COPY . ./
ENV NEXT_TELEMETRY_DISABLED=1
# Brand switch (src/shared/brand). Empty means the default brand. Next.js inlines
# NEXT_PUBLIC_BRAND into the bundles here, so an image is built for one brand;
# docker-publish.yml passes "tokenhop" for v1+ tags.
ARG NEXT_PUBLIC_BRAND=
ENV NEXT_PUBLIC_BRAND=${NEXT_PUBLIC_BRAND}
# Unreleased builds only: the dashboard version chip shows "<channel> <short sha>"
# instead of the package version. docker-publish.yml passes "dev" and the commit
# for master pushes; release tags leave both empty.
ARG NEXT_PUBLIC_BUILD_CHANNEL=
ARG NEXT_PUBLIC_BUILD_SHA=
ENV NEXT_PUBLIC_BUILD_CHANNEL=${NEXT_PUBLIC_BUILD_CHANNEL} \
    NEXT_PUBLIC_BUILD_SHA=${NEXT_PUBLIC_BUILD_SHA}
RUN npm run build

# Public Google "installed app" OAuth clients, embedded for published images only.
# docker-publish.yml passes them as BuildKit secrets (never ARG/ENV, so nothing lands in
# image history). Without the secrets /out stays empty and the image behaves as before.
# BuildKit cache keys ignore secret values, so builds skip this stage's cache with
# --no-cache-filter oauth-defaults. REQUIRE_OAUTH_DEFAULTS=1 (publish) fails the build
# when the secrets are missing.
FROM base AS oauth-defaults
COPY scripts/write-oauth-clients.cjs ./
ARG REQUIRE_OAUTH_DEFAULTS=
RUN --mount=type=secret,id=GEMINI_OAUTH_CLIENT_ID,env=GEMINI_OAUTH_CLIENT_ID \
    --mount=type=secret,id=GEMINI_OAUTH_CLIENT_SECRET,env=GEMINI_OAUTH_CLIENT_SECRET \
    --mount=type=secret,id=ANTIGRAVITY_OAUTH_CLIENT_ID,env=ANTIGRAVITY_OAUTH_CLIENT_ID \
    --mount=type=secret,id=ANTIGRAVITY_OAUTH_CLIENT_SECRET,env=ANTIGRAVITY_OAUTH_CLIENT_SECRET \
    --mount=type=secret,id=META_CODE_OAUTH_CLIENT_ID,env=META_CODE_OAUTH_CLIENT_ID \
    mkdir -p /out && node write-oauth-clients.cjs /out && \
    if [ -n "$REQUIRE_OAUTH_DEFAULTS" ]; then node write-oauth-clients.cjs --check /out; fi

FROM ${NODE_IMAGE} AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=20128
ENV HOSTNAME=0.0.0.0
ENV NEXT_TELEMETRY_DISABLED=1
ENV DATA_DIR=/app/data
# Server code, open-sse and the MITM child read the brand at runtime; it must match
# the brand inlined into the bundles at build time.
ARG NEXT_PUBLIC_BRAND=
ENV NEXT_PUBLIC_BRAND=${NEXT_PUBLIC_BRAND}

# The title follows the brand; the fallback must equal DEFAULT_BRAND_ID in
# src/shared/brand (tests/unit/docker-brand.test.js checks it). docker-publish.yml
# sets the same title through docker/metadata-action, whose labels win.
LABEL org.opencontainers.image.title="${NEXT_PUBLIC_BRAND:-tokenhop}" \
  org.opencontainers.image.description="Self-hosted AI routing gateway with an OpenAI-compatible endpoint" \
  org.opencontainers.image.source="https://github.com/tokenhop/tokenhop"

COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/custom-server.js ./custom-server.js
# oauth-clients.json (if embedded) must sit next to custom-server.js, which loads it.
COPY --from=oauth-defaults /out/ ./
COPY --from=builder /app/open-sse ./open-sse
# Next file tracing can omit sibling files; MITM runs server.js as a separate process.
COPY --from=builder /app/src/mitm ./src/mitm
# The MITM child process requires these shared modules outside src/mitm.
COPY --from=builder /app/src/shared/brand ./src/shared/brand
COPY --from=builder /app/src/shared/dataDir ./src/shared/dataDir
COPY --from=builder /app/src/shared/constants/mitmToolHosts.js ./src/shared/constants/mitmToolHosts.js
# Standalone node_modules may omit deps only required by the MITM child process.
COPY --from=builder /app/node_modules/node-forge ./node_modules/node-forge
# Ensure `next` is available at runtime in case tracing did not include it.
COPY --from=builder /app/node_modules/next ./node_modules/next
# sql.js loads dist/sql-wasm.wasm by path at runtime; tracing only follows JS imports,
# so the last-resort DB driver would abort with ENOENT on the missing binary.
COPY --from=builder /app/node_modules/sql.js ./node_modules/sql.js
# node-machine-id is createRequire-loaded at runtime; tracing omits it.
COPY --from=builder /app/node_modules/node-machine-id ./node_modules/node-machine-id

# Root's tokenhop and legacy data dirs both point at the data home; users may mount either.
RUN mkdir -p /app/data && chown -R node:node /app && \
  mkdir -p /app/data-home && chown node:node /app/data-home && \
  ln -sf /app/data-home /root/.tokenhop && \
  { ln -sf /app/data-home /root/.9router 2>/dev/null || true; } # legacy(9router): remove in v2

# Fix permissions at runtime (handles mounted volumes)
RUN apk --no-cache upgrade && apk --no-cache add su-exec && \
  printf '#!/bin/sh\nchown -R node:node /app/data /app/data-home 2>/dev/null\nexec su-exec node "$@"\n' > /entrypoint.sh && \
  chmod +x /entrypoint.sh

EXPOSE 20128

ENTRYPOINT ["/entrypoint.sh"]
CMD ["node", "custom-server.js"]
