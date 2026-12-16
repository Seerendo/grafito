# Grafeno, the graph engine behind Grafito's graph and mentions (the `grafeno`
# service in docker-compose.yml). The official static Linux build of a release,
# checked against the checksums pinned here: changing GRAFENO_VERSION means
# changing both sums as well (the .sha256 files of that release).

FROM docker.io/library/alpine:3.25

# The distribution's own fixes, often newer than the base image. The release workflow sets the date
# so that its cache does not keep an old pass.
ARG SECURITY_UPDATES=
RUN echo "updates ${SECURITY_UPDATES}" && apk upgrade --no-cache

ARG GRAFENO_VERSION=0.10.1
ARG GRAFENO_SHA256_AMD64=2dfbeed104f8ef7670cb6429fa16938ed4bccfd9f0569e6c5d4389573a62dae7
ARG GRAFENO_SHA256_ARM64=1151be4d8afe941b9f0b15bbcf9873687eb68c4c47f5f27f8965f84df397fae8
ARG TARGETARCH

RUN set -eu; \
    case "${TARGETARCH:-amd64}" in \
      amd64) arch=x86_64; sum="$GRAFENO_SHA256_AMD64" ;; \
      arm64) arch=aarch64; sum="$GRAFENO_SHA256_ARM64" ;; \
      *) echo "Grafeno has no build for ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    file="grafeno-${arch}-unknown-linux-musl.tar.gz"; \
    wget -q -O "/tmp/${file}" \
      "https://github.com/grafenodb/grafeno/releases/download/v${GRAFENO_VERSION}/${file}"; \
    echo "${sum}  /tmp/${file}" | sha256sum -c -; \
    mkdir /tmp/grafeno; \
    tar -xzf "/tmp/${file}" -C /tmp/grafeno; \
    install -m 0755 /tmp/grafeno/grafeno /usr/local/bin/grafeno; \
    rm -rf /tmp/grafeno "/tmp/${file}"; \
    adduser -S -u 10001 -H grafeno; \
    mkdir /data; \
    chown grafeno /data

USER grafeno
ENV GRAFENO_DB=/data/grafeno.redb \
    GRAFENO_ADDR=0.0.0.0:7810
VOLUME /data
EXPOSE 7810
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=5 \
  CMD wget -q -O /dev/null http://127.0.0.1:7810/health || exit 1
ENTRYPOINT ["grafeno"]
CMD ["serve"]
