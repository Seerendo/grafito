# The recorder of the calls: one small binary that copies the picture and mixes the sound.
FROM golang:1.27.5-alpine3.25 AS build
RUN apk add --no-cache build-base opus-dev pkgconf
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY *.go black.vp8 ./
RUN CGO_ENABLED=1 go build -tags "nolibopusfile" -trimpath \
  -ldflags '-s -w' -o /recorder .

FROM alpine:3.25
RUN apk add --no-cache opus && mkdir -m 0700 /spool && chown 1000:1000 /spool
COPY --from=build /recorder /recorder
USER 1000:1000
VOLUME /spool
ENTRYPOINT ["/recorder"]
