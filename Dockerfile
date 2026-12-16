# Grafito production build and runtime image containing only compiled output.

# Built on the machine's own architecture: the output is JavaScript, the same for every one, and
# emulating arm64 here took more than two hours.
FROM --platform=$BUILDPLATFORM docker.io/library/node:26.15.0-bookworm-slim AS deps
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM deps AS build
COPY . .
# Without DATABASE_URL, build-time migrations are skipped.
# Runtime database initialization applies them before the first query.
RUN npm run build

FROM docker.io/library/node:26.15.0-bookworm-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8080

COPY --from=build /app/.output ./.output
# The mail-sync worker (src/mail-worker), started by the mail-sync service with its own command.
COPY --from=build /app/.output-mail ./.output-mail

# The app runs as `node`, not root. The entrypoint starts as root only to hand
# the data folder (and older installations' secrets) to `node`.
COPY --chmod=0755 docker/app-entrypoint.sh /usr/local/bin/grafito-entrypoint
RUN mkdir -p /app/.data/secrets && chown -R node:node /app/.data

EXPOSE 8080

ENTRYPOINT ["grafito-entrypoint"]
CMD ["node", ".output/server/index.mjs"]
