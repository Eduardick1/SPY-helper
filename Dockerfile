# Self-contained build: run from SpyOwlUnified only:
#   docker compose build

# --- Stage 1: install production dependencies ---------------------------------
FROM node:20-slim AS deps

WORKDIR /build

COPY package.json package-lock.json* ./

# Puppeteer must not download Chromium; system package is used in runtime.
ENV PUPPETEER_SKIP_DOWNLOAD=true

RUN --mount=type=cache,target=/root/.npm \
    if [ -f package-lock.json ]; then \
        npm ci --omit=dev --no-audit --no-fund; \
    else \
        npm install --omit=dev --no-audit --no-fund; \
    fi


# --- Stage 2: runtime ---------------------------------------------------------
FROM node:20-slim AS runtime

ARG APP_VERSION=0.0.0
ARG VCS_REF=unknown
ARG BUILD_DATE=unknown

LABEL org.opencontainers.image.title="landing-processor" \
      org.opencontainers.image.description="Docker-based processor for SpyOwl landings" \
      org.opencontainers.image.version="${APP_VERSION}" \
      org.opencontainers.image.revision="${VCS_REF}" \
      org.opencontainers.image.created="${BUILD_DATE}" \
      org.opencontainers.image.licenses="UNLICENSED"

# unzip, ca-certificates, tini, ffmpeg, webp, chromium + libs — same set as upstream SpyOwl.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        unzip \
        ca-certificates \
        tini \
        ffmpeg \
        webp \
        chromium \
        chromium-sandbox \
        fonts-liberation \
        libnss3 \
        libatk-bridge2.0-0 \
        libatk1.0-0 \
        libcups2 \
        libdrm2 \
        libgbm1 \
        libgtk-3-0 \
        libxcomposite1 \
        libxdamage1 \
        libxrandr2 \
        libxkbcommon0 \
        libasound2 \
        libpango-1.0-0 \
        libpangocairo-1.0-0 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=deps /build/node_modules ./node_modules
COPY --from=deps /build/package.json ./package.json

COPY src/       ./src/
COPY templates/ ./templates/
COPY scripts/   ./scripts/

RUN mkdir -p /app-config /app/input /app/output

ENV NODE_ENV=production \
    LANDING_PROCESSOR_CONFIG_DIR=/app-config \
    LANDING_PROCESSOR_WORK_DIR=/app \
    LANDING_PROCESSOR_INPUT_DIR=/app/input \
    LANDING_PROCESSOR_OUTPUT_DIR=/app/output \
    PUPPETEER_SKIP_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium \
    CHROME_PATH=/usr/bin/chromium

ENTRYPOINT ["/usr/bin/tini", "--", "node", "/app/src/cli.js"]

# Full pipeline; paths match LANDING_PROCESSOR_* and compose volume mounts.
CMD ["--input", "/app/input", "--output", "/app/output"]
