# The backup services (docker-compose.yml): pg_dump, rclone for the files and for the encryption,
# and the same Postgres as the stack, to restore a copy into a throwaway database and check it.
FROM docker.io/library/postgres:16-alpine

# The distribution's own fixes, often newer than the base image. The release workflow sets the date
# so that its cache does not keep an old pass.
ARG SECURITY_UPDATES=
RUN echo "updates ${SECURITY_UPDATES}" && apk upgrade --no-cache && apk add --no-cache rclone

COPY --chmod=0755 grafito-backup /usr/local/bin/grafito-backup

ENTRYPOINT ["grafito-backup"]
CMD ["db"]
