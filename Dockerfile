# Grafito production build and runtime image containing only compiled output.

# Built on the machine's own architecture: the output is JavaScript, the same for every one, and
# emulating arm64 here took more than two hours.
FROM --platform=$BUILDPLATFORM docker.io/library/node:26.15.1-bookworm-slim AS deps
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM deps AS build
COPY . .
# Without DATABASE_URL, build-time migrations are skipped.
# Runtime database initialization applies them before the first query.
RUN npm run build

FROM docker.io/library/node:26.15.1-bookworm-slim AS runtime
WORKDIR /app

# The distribution's own fixes, often newer than the base image. The release workflow sets the date
# so that its cache does not keep an old pass.
ARG SECURITY_UPDATES=
ARG INSTALL_OCR=0
RUN echo "updates ${SECURITY_UPDATES}" && apt-get update && apt-get upgrade -y \
 && if [ "$INSTALL_OCR" = "1" ]; then apt-get install -y --no-install-recommends \
      tesseract-ocr tesseract-ocr-spa tesseract-ocr-eng poppler-utils util-linux; fi \
 && rm -rf /var/lib/apt/lists/* \
 # Only the compiled output runs here: no package manager to patch or to misuse.
 && rm -rf /usr/local/lib/node_modules /opt/yarn* /usr/local/bin/npm /usr/local/bin/npx \
      /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8080
# Looking up the name of an optional service that is stopped holds a thread for seconds. With
# Node's four, a few of them would leave the database waiting.
ENV UV_THREADPOOL_SIZE=16

COPY --from=build /app/.output ./.output
# The mail-sync worker (src/mail-worker), started by the mail-sync service with its own command.
COPY --from=build /app/.output-mail ./.output-mail

# The app runs as `node`, not root. The entrypoint starts as root only to hand
# the data folder (and older installations' secrets) to `node`.
COPY --chmod=0755 docker/app-entrypoint.sh /usr/local/bin/grafito-entrypoint
RUN mkdir -p /app/.data/secrets /app/.data/calls && chown -R node:node /app/.data

EXPOSE 8080

ENTRYPOINT ["grafito-entrypoint"]
CMD ["node", ".output/server/index.mjs"]
