FROM node:24-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable

FROM base AS build
WORKDIR /app
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml turbo.json ./
COPY packages/tsconfig/package.json packages/tsconfig/
COPY packages/contracts/package.json packages/contracts/
COPY packages/voice-murf/package.json packages/voice-murf/
COPY apps/voice-worker/package.json apps/voice-worker/
RUN pnpm install --frozen-lockfile

COPY packages/ packages/
COPY apps/voice-worker/ apps/voice-worker/
RUN pnpm --filter @nexus/voice-worker... run build

FROM base AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app /app
CMD ["node", "apps/voice-worker/dist/index.js", "start"]
