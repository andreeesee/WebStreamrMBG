# --- Builder Stage ---
FROM node:22-bookworm-slim AS builder
WORKDIR /app

# Ensure native compilation tools are present if any addon lacks a prebuilt binary
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build
RUN npm prune --omit=dev

# --- Production Runner Stage ---
FROM node:22-bookworm-slim
WORKDIR /app

# Install tini for proper PID 1 signal forwarding, wget, and ca-certificates
RUN apt-get update \
    && apt-get install -y --no-install-recommends wget tini ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/package*.json ./
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules

ENV NODE_ENV=production \
    PORT=51546 \
    HOST=0.0.0.0

EXPOSE 51546

HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
  CMD wget --quiet --tries=1 --spider http://localhost:51546/manifest.json || exit 1

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/index.js"]
