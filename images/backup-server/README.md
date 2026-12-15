# Backup server

An SSH server that only does backups: each user may run either `borg serve`, limited to their own
repository, or SFTP, and nothing else. It can also hold a WireGuard tunnel open for clients that
reach it over a VPN, and publish when each user last backed up.

One image, three roles, chosen by the command:

| Command | What it does | Needs |
|---|---|---|
| `backup-server-sshd` (default) | creates the accounts and runs sshd | the users file, the host keys, the share at `/mnt/backups` |
| `backup-server-vpn` | brings the tunnel up and keeps its endpoint resolved | `NET_ADMIN`, the host's `wireguard` module, `VPN_ADDRESS`, `VPN_GATEWAY`, `/etc/backup-server/vpn.conf` |
| `backup-server-exporter` | serves Prometheus metrics on `:9100/metrics` | the users file, the share at `/mnt/backups` (read-only), to run as root with `SETUID`/`SETGID` |

The sshd container is meant to share the VPN container's network namespace, so that the tunnel
reaches sshd and nothing else.

## Users file

`/etc/backup-server/users.conf`, one user per line:

```
# name     uid   protocol  max_age  backup_marker           key
hercules   1001  borg      129600   -                       ssh-ed25519 AAAA...
alice      1003  sftp      691200   duplicati-*.dlist.zip   ssh-ed25519 AAAA...
```

- **uid** must be within 1001–1999. The container is expected to map exactly that range onto the
  host's ids, so that files on the share carry the same ids everywhere.
- **protocol** is `borg` (repository at `/mnt/backups/<name>`) or `sftp`.
- **max_age** (seconds) is only published as a metric, for alerting.
- **backup_marker** is a file name pattern for files that only a completed backup writes at the top
  of the user's directory; the newest match is published as the user's last backup. `-` means the
  protocol's default: `index.*` for borg, none for sftp. To read it the exporter lists each user's
  directory as that user, which is why it runs as root and needs the same id mapping as sshd.

Each user's directory under `/mnt/backups` is created on start, as that user. If a directory with
the user's name already exists but belongs to someone else, the container refuses to start.

## Host keys

`/etc/backup-server/host-keys/ssh_host_{ed25519,ecdsa,rsa}_key`. Mount the keys clients already
trust; without them clients see a changed host key and refuse to connect.
