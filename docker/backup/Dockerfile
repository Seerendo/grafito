# The backup services (docker-compose.yml): pg_dump, rclone for the files and for the encryption,
# and the same Postgres as the stack, to restore a copy into a throwaway database and check it.
FROM docker.io/library/postgres:16-alpine

# The distribution's own fixes, often newer than the base image. The release workflow sets the date
# so that its cache does not keep an old pass.
ARG SECURITY_UPDATES=
RUN echo "updates ${SECURITY_UPDATES}" && apk upgrade --no-cache

# rclone from its own release: the distribution's package is built with an older Go and older
# libraries. The checksums are the ones in the release's SHA256SUMS; a new version changes all three.
ARG RCLONE_VERSION=1.76.1
ARG RCLONE_SHA256_AMD64=76e009a1d5d9325eeec3f9e0f6140c48f7b06a8cc66cec4d8ce8f1024ffa6c31
ARG RCLONE_SHA256_ARM64=3eef4b7ed3f71f9d8c37ab63939caafb35f61441819bb91c53b4ce5c1181c698
ARG TARGETARCH
RUN set -eu; \
    arch="${TARGETARCH:-$(uname -m)}"; \
    case "$arch" in \
      amd64|x86_64) arch=amd64; sum="$RCLONE_SHA256_AMD64" ;; \
      arm64|aarch64) arch=arm64; sum="$RCLONE_SHA256_ARM64" ;; \
      *) echo "no rclone for $arch" >&2; exit 1 ;; \
    esac; \
    name="rclone-v${RCLONE_VERSION}-linux-${arch}"; \
    wget -q -O /tmp/rclone.zip "https://github.com/rclone/rclone/releases/download/v${RCLONE_VERSION}/${name}.zip"; \
    echo "${sum}  /tmp/rclone.zip" | sha256sum -c -; \
    unzip -q /tmp/rclone.zip -d /tmp; \
    install -m 0755 "/tmp/${name}/rclone" /usr/local/bin/rclone; \
    rm -rf /tmp/rclone.zip "/tmp/${name}"; \
    rclone version | head -1

COPY --chmod=0755 grafito-backup /usr/local/bin/grafito-backup

ENTRYPOINT ["grafito-backup"]
CMD ["db"]
