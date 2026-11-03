# The customer website. Build from the repository root:
#   docker build -f apps/web/Dockerfile --build-arg API_URL=https://api.eventseva.in -t eventseva-web .
# API_URL is where /api sends requests; unlike the admin panel it is read at request time, but the
# NEXT_PUBLIC_* values below are written into the build, so changing one means rebuilding.
# The site holds no secrets: customers log in with an OTP, and their tokens stay in httpOnly cookies
# on this server (see src/lib/server/tokens.ts).
FROM node:22-slim

# pnpm is fetched once here, into a folder the runtime user can read, so starting needs no download.
ENV COREPACK_HOME=/opt/corepack
RUN corepack enable
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core packages/core
COPY packages/app-shared packages/app-shared
COPY apps/web apps/web

ARG API_URL=http://localhost:3000
# Public values, also written into the build (see apps/web/.env.example).
ARG NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME=keidpig5
ARG NEXT_PUBLIC_SUPPORT_EMAIL=support@eventseva.in
ARG NEXT_PUBLIC_SITE_URL=https://eventseva.in
ARG NEXT_PUBLIC_PANEL_URL=https://admin.eventseva.in
# Razorpay's own checkout, never the development shortcut, in an image meant for a server.
ARG NEXT_PUBLIC_PAYMENTS=live
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm install --frozen-lockfile --filter @eventseva/web... \
 && pnpm --filter @eventseva/core build \
 && API_URL=$API_URL \
    NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME=$NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME \
    NEXT_PUBLIC_SUPPORT_EMAIL=$NEXT_PUBLIC_SUPPORT_EMAIL \
    NEXT_PUBLIC_SITE_URL=$NEXT_PUBLIC_SITE_URL \
    NEXT_PUBLIC_PANEL_URL=$NEXT_PUBLIC_PANEL_URL \
    NEXT_PUBLIC_PAYMENTS=$NEXT_PUBLIC_PAYMENTS \
    pnpm --filter @eventseva/web build \
 && chown -R node:node apps/web/.next

ENV NODE_ENV=production
# Read at request time by the /api route handler, so it can be changed without a rebuild.
ENV API_URL=$API_URL
WORKDIR /app/apps/web
USER node
EXPOSE 3002
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://localhost:3002/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["pnpm", "start"]
