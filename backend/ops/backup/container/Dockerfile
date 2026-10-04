# Backup hosta: restic (dysk + Google Drive przez rclone) + supercronic. Obraz zostaje glucohost-backup (nazwa techniczna).
# Baza = Postgres 16.14 (ta sama wersja główna co staging) => zgodne pg_dump/pg_restore/initdb.
# Digest manifestu linux/amd64 (obraz i tak instaluje binarki amd64), rejestr Docker Hub, 2026-10-04.
# Indeks multi-arch tagu 16.14-bookworm: sha256:64154d0babcb1741988719e703419af0382b19953706149f9872fbd0f438efa8
FROM postgres:16.14-bookworm@sha256:714b08dd70c05160db032e4321033ac4e5b6328935b2d03ed419c3a898aa8219

# Sumy SHA-256 pinów: restic i rclone zgodne z SHA256SUMS wydań GitHub (2026-10-04),
# supercronic z hasha binarki. Przy budowie sha256sum sprawdza też mongodb-database-tools i mongosh.
ARG RESTIC_VERSION=0.19.1
ARG RESTIC_SHA256=f415415624dcc452f2a02b8c33641791a8c6d6d3b65bbb3543fcf9a25151585c
ARG RCLONE_VERSION=1.75.1
ARG RCLONE_SHA256=982b5aa772841168f8e380f139e9e787b2a105403e32b94da8676a0e1c0a13ab
ARG SUPERCRONIC_VERSION=0.2.49
ARG SUPERCRONIC_SHA256=a53ae236602c7338aba3fbaff40bda6300eae3b9fedb8261eb06cfe3724430c1
ARG MONGO_TOOLS_VERSION=100.19.1
ARG MONGO_TOOLS_SHA256=9ba637b2fee9cd5afd83ea93b688a0f6bf3e0e4a614d3b0c55f63fa66ae62e2f
ARG MONGOSH_VERSION=2.12.0
ARG MONGOSH_SHA256=aa42cb826b7b8e655c5481293f5365ddaf1a23e43af07520326e5bbc957838ad

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl jq bzip2 unzip tzdata util-linux findutils \
 && rm -rf /var/lib/apt/lists/* \
 && cd /tmp \
 && curl -fsSL -o restic.bz2 "https://github.com/restic/restic/releases/download/v${RESTIC_VERSION}/restic_${RESTIC_VERSION}_linux_amd64.bz2" \
 && echo "${RESTIC_SHA256}  restic.bz2" | sha256sum -c - \
 && bunzip2 restic.bz2 && install -m 0755 restic /usr/local/bin/restic \
 && curl -fsSL -o rclone.zip "https://github.com/rclone/rclone/releases/download/v${RCLONE_VERSION}/rclone-v${RCLONE_VERSION}-linux-amd64.zip" \
 && echo "${RCLONE_SHA256}  rclone.zip" | sha256sum -c - \
 && unzip -q rclone.zip && install -m 0755 "rclone-v${RCLONE_VERSION}-linux-amd64/rclone" /usr/local/bin/rclone \
 && curl -fsSL -o supercronic "https://github.com/aptible/supercronic/releases/download/v${SUPERCRONIC_VERSION}/supercronic-linux-amd64" \
 && echo "${SUPERCRONIC_SHA256}  supercronic" | sha256sum -c - \
 && install -m 0755 supercronic /usr/local/bin/supercronic \
 && curl -fsSL -o mt.tgz "https://fastdl.mongodb.org/tools/db/mongodb-database-tools-debian12-x86_64-${MONGO_TOOLS_VERSION}.tgz" \
 && echo "${MONGO_TOOLS_SHA256}  mt.tgz" | sha256sum -c - \
 && tar xzf mt.tgz && install -m 0755 mongodb-database-tools-*/bin/mongodump mongodb-database-tools-*/bin/mongorestore /usr/local/bin/ \
 && curl -fsSL -o mongosh.tgz "https://github.com/mongodb-js/mongosh/releases/download/v${MONGOSH_VERSION}/mongosh-${MONGOSH_VERSION}-linux-x64.tgz" \
 && echo "${MONGOSH_SHA256}  mongosh.tgz" | sha256sum -c - \
 && tar xzf mongosh.tgz && install -m 0755 "mongosh-${MONGOSH_VERSION}-linux-x64/bin/mongosh" /usr/local/bin/mongosh \
 && rm -rf /tmp/* \
 && if ! getent group 100 >/dev/null; then groupadd -g 100 gbackup; fi \
 && useradd -u 1000 -g 100 -d /tmp -s /bin/bash -M gbackup

COPY scripts/ /app/
RUN chmod 0755 /app/*.sh
ENV TZ=Europe/Warsaw HOME=/tmp
USER 1000:100
HEALTHCHECK --interval=60s --timeout=10s --start-period=90s --retries=3 CMD ["/app/healthcheck.sh"]
ENTRYPOINT ["/app/entrypoint.sh"]
