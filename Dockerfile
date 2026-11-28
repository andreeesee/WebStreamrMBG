# --- Builder Stage ---
FROM node:24-bookworm AS builder
WORKDIR /app

# Ensure native compilation tools are present for ARM64/AMD64 native addons
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build
RUN npm prune --omit=dev

# --- Production Runner Stage ---
FROM node:24-bookworm-slim
WORKDIR /app

# Install tini for proper PID 1 signal forwarding, wget for healthcheck, and ca-certificates
RUN apt-get update \
    && apt-get install -y --no-install-recommends wget tini ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Create persistent cache directory and set ownership to node user
RUN mkdir -p /app/cache && chown -R node:node /app

COPY --from=builder --chown=node:node /app/package*.json ./
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/node_modules ./node_modules

# Run as non-root user for security
USER node

ENV NODE_ENV=production \
    PORT=51546 \
    HOST=0.0.0.0 \
    CACHE_DIR=/app/cache

EXPOSE 51546
VOLUME ["/app/cache"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://127.0.0.1:51546/ready || exit 1

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/index.js"]
