# Flappy Bird microservice — minimal production image
FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app

# Install production dependencies first (better layer caching)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# App files
COPY server.js index.html core.js ./

# Run as the unprivileged "node" user
USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO /dev/null http://127.0.0.1:3000/health || exit 1

CMD ["node", "server.js"]
