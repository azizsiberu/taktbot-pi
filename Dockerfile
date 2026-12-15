# Multi-stage production Dockerfile for Takt + built-in Antigravity CLI (agy)
FROM node:24-bookworm-slim AS builder

WORKDIR /app

# Build tools for native modules (e.g. better-sqlite3 on x64 & ARM64)
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    make \
    g++ \
  && rm -rf /var/lib/apt/lists/*

# Copy workspace manifests first for layer caching
COPY package.json package-lock.json pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/server/package.json ./apps/server/
COPY apps/web/package.json ./apps/web/

RUN npm ci

COPY packages ./packages
COPY apps ./apps

RUN npm run build

# Production runtime image (non-root with agy CLI pre-installed)
FROM node:24-bookworm-slim AS runtime

ARG INSTALL_CHROMIUM=true

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    git \
    openssh-client \
  && if [ "$INSTALL_CHROMIUM" = "true" ]; then \
      apt-get install -y --no-install-recommends \
        chromium \
        fonts-liberation \
        fonts-dejavu-core \
        fonts-noto-color-emoji; \
    fi \
  && rm -rf /var/lib/apt/lists/*

# Dedicated non-root user for bot workspaces & agy runs
RUN useradd -m -s /bin/bash -u 1001 takt \
  && mkdir -p /srv/takt/data /srv/takt/bots /home/takt/.gemini /home/takt/.local/bin \
  && chown -R takt:takt /srv/takt /home/takt

WORKDIR /app

COPY --from=builder --chown=takt:takt /app/package.json ./package.json
COPY --from=builder --chown=takt:takt /app/node_modules ./node_modules
COPY --from=builder --chown=takt:takt /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=builder --chown=takt:takt /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder --chown=takt:takt /app/apps/server/package.json ./apps/server/package.json
COPY --from=builder --chown=takt:takt /app/apps/server/dist ./apps/server/dist
COPY --from=builder --chown=takt:takt /app/apps/web/dist ./apps/web/dist

USER takt

# Install official Antigravity CLI (agy) directly inside the container
RUN curl -fsSL https://antigravity.google/cli/install.sh | bash \
  && /home/takt/.local/bin/agy --version

ENV PATH="/home/takt/.local/bin:${PATH}"
ENV HOME=/home/takt
ENV NODE_ENV=production
ENV PORT=3001
ENV HOST=0.0.0.0
ENV TAKT_DATA_DIR=/srv/takt/data
ENV TAKT_BOTS_DIR=/srv/takt/bots
ENV TAKT_WEB_DIST=/app/apps/web/dist
ENV TAKT_AGY_MODE=cli
ENV TAKT_AGY_BIN=/home/takt/.local/bin/agy
ENV TAKT_PRINT_TIMEOUT=900s
ENV CHROME_PATH=/usr/bin/chromium
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
ENV PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium
ENV REMOTION_BROWSER_EXECUTABLE=/usr/bin/chromium

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3001/api/health || exit 1

CMD ["node", "apps/server/dist/index.js"]
