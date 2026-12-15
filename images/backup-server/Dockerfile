FROM docker.io/library/alpine:3.25.0

LABEL repository="ghcr.io/kriansa/docker-images/backup-server"

# Borg stays on the 1.x line on purpose: 2.x uses a different repository format and protocol, and
# every client of this server speaks 1.x. A 1.4 server keeps working with 1.2 clients.
ARG OPENSSH_VERSION=10.6_p2-r0
ARG BORGBACKUP_VERSION=1.4.5-r1
ARG WIREGUARD_TOOLS_VERSION=1.0.20260223-r1
ARG IPROUTE2_VERSION=7.3.0-r0
ARG SETPRIV_VERSION=2.42.4-r3
RUN apk add --no-cache dumb-init \
    "openssh-server=$OPENSSH_VERSION" \
    "borgbackup=$BORGBACKUP_VERSION" \
    "wireguard-tools-wg=$WIREGUARD_TOOLS_VERSION" \
    "iproute2=$IPROUTE2_VERSION" \
    "setpriv=$SETPRIV_VERSION" && \
  mkdir -p /etc/ssh/authorized_keys /etc/ssh/sshd_config.d

COPY sshd_config /etc/ssh/sshd_config
COPY bin/ /usr/local/bin/

ENTRYPOINT ["dumb-init", "--"]
CMD ["backup-server-sshd"]
