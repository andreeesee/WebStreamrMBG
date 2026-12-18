# --- Builder Stage (runs natively on host CPU for instant TypeScript compile) ---
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS builder
WORKDIR /app

COPY package*.json ./
RUN npm ci --ignore-scripts

COPY . .
RUN npm run build

# --- Production Runner Stage (Node 20 LTS has prebuilt ARM64 sqlite3 binaries) ---
FROM node:20-bookworm-slim
WORKDIR /app

# Install tini for proper PID 1 signal forwarding, wget, and ca-certificates
RUN apt-get update \
    && apt-get install -y --no-install-recommends wget tini ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=builder /app/dist ./dist

ENV NODE_ENV=production \
    PORT=51546 \
    HOST=0.0.0.0

EXPOSE 51546

HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
  CMD wget --quiet --tries=1 --spider http://localhost:51546/manifest.json || exit 1

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/index.js"]
