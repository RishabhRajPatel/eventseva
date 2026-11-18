# The API server. Build from the repository root:
#   docker build -f apps/backend/Dockerfile -t eventseva-api .
# Configure with environment variables (see apps/backend/.env.example); secrets are never baked in.
# On start it applies pending migrations, then serves on $PORT (default 3000).
FROM node:22-slim

# pnpm is fetched once here, into a folder the runtime user can read, so starting needs no download.
ENV COREPACK_HOME=/opt/corepack
RUN corepack enable
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core packages/core
COPY apps/backend apps/backend
COPY database database

RUN pnpm install --frozen-lockfile --filter @eventseva/backend... \
 && pnpm --filter @eventseva/core build \
 && pnpm --filter @eventseva/backend build

ENV NODE_ENV=production
WORKDIR /app/apps/backend
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://localhost:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# `pnpm start`, not `node dist/main.js`, so the `prestart` check runs: it refuses to serve compiled
# JavaScript older than the source it came from. Inside this image that can never happen — the build
# above is part of the image — but the same command is what people run outside it, and there it has
# caught an authorization guard that existed in src and not in dist.
CMD ["sh", "-c", "pnpm migrate && pnpm start"]
