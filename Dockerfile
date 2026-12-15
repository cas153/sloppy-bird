LABEL org.opencontainers.image.source="https://github.com/cas153/sloppy-bird"

# Flappy Bird microservice — minimal production image
FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app

# Install production dependencies first (better layer caching)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# App files
COPY server.js scores.js index.html core.js ./

# Writable data dir for the scoreboard (mount a volume here to persist
# across container restarts: -v flappy-scores:/app/data)
RUN mkdir -p /app/data && chown node:node /app/data

# Run as the unprivileged "node" user
USER node

ENV SCORES_FILE=/app/data/scores.json

EXPOSE 3000

# Healthcheck follows the PORT env var (shell form so ${PORT} expands)
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO /dev/null "http://127.0.0.1:${PORT:-3000}/health" || exit 1

CMD ["node", "server.js"]
