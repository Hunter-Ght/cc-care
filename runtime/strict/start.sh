#!/bin/sh
# Strict workload entry: the only configured way out is the egress container.
set -eu
: "${EXIT_PROXY:?EXIT_PROXY is required}"
export HTTPS_PROXY="$EXIT_PROXY" HTTP_PROXY="$EXIT_PROXY" https_proxy="$EXIT_PROXY" http_proxy="$EXIT_PROXY" NO_PROXY= no_proxy=
if [ -n "${CAC_IDE_BRIDGE_HOST:-}" ] && [ -n "${CAC_IDE_BRIDGE_PORT:-}" ]; then
  case "$CAC_IDE_BRIDGE_PORT" in
    ''|*[!0-9]*) echo "Invalid CAC_IDE_BRIDGE_PORT" >&2; exit 1 ;;
  esac
  case "$CAC_IDE_BRIDGE_HOST" in
    ide-bridge-[a-f0-9]*) ;;
    *) echo "Invalid CAC_IDE_BRIDGE_HOST" >&2; exit 1 ;;
  esac
  socat "TCP-LISTEN:${CAC_IDE_BRIDGE_PORT},bind=127.0.0.1,fork,reuseaddr" "TCP:${CAC_IDE_BRIDGE_HOST}:${CAC_IDE_BRIDGE_PORT}" >/dev/null 2>&1 &
  export NO_PROXY=127.0.0.1,localhost no_proxy=127.0.0.1,localhost
fi
if [ -n "${CAC_HOST_BRIDGE_HOST:-}" ] && [ -n "${CAC_HOST_BRIDGE_PORT:-}" ]; then
  case "$CAC_HOST_BRIDGE_PORT" in
    ''|*[!0-9]*) echo "Invalid CAC_HOST_BRIDGE_PORT" >&2; exit 1 ;;
  esac
  case "$CAC_HOST_BRIDGE_HOST" in
    host-bridge-[a-f0-9]*) ;;
    *) echo "Invalid CAC_HOST_BRIDGE_HOST" >&2; exit 1 ;;
  esac
  socat "TCP-LISTEN:${CAC_HOST_BRIDGE_PORT},bind=127.0.0.1,fork,reuseaddr" "TCP:${CAC_HOST_BRIDGE_HOST}:${CAC_HOST_BRIDGE_PORT}" >/dev/null 2>&1 &
  export NO_PROXY=127.0.0.1,localhost no_proxy=127.0.0.1,localhost
fi
exec "$@"
