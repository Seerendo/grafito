# Grafito production build and runtime image containing only compiled output.

FROM docker.io/library/node:26.13.1-bookworm-slim AS deps
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
# Grafeno's SDK follows its latest release at every build instead of the lockfile's version.
# The app checks at runtime that it speaks the engine's API (server/graph/grafeno.ts).
RUN npm install --no-save --no-audit --no-fund @grafenodb/client@latest

FROM deps AS build
COPY . .
# Without DATABASE_URL, build-time migrations are skipped.
# Runtime database initialization applies them before the first query.
RUN npm run build

FROM docker.io/library/node:26.13.1-bookworm-slim AS runtime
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
