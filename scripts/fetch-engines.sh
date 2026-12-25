#!/bin/bash
# Fetches and SHA-256 verifies the pinned Mihomo (GPL-3.0) binary for macOS arm64,
# and builds the reproducible cccare-convert (GPL-3.0) helper when missing.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"

MIHOMO_DIR="$ROOT/vendor/mihomo"
MIHOMO_BIN="$MIHOMO_DIR/mihomo"
MIHOMO_MANIFEST="$MIHOMO_DIR/manifest.json"

mihomo_sha=$(node -e 'process.stdout.write(require(process.argv[1]).sha256)' "$MIHOMO_MANIFEST")
archive_sha=$(node -e 'process.stdout.write(require(process.argv[1]).archiveSha256)' "$MIHOMO_MANIFEST")
binary_url=$(node -e 'process.stdout.write(require(process.argv[1]).binarySource)' "$MIHOMO_MANIFEST")

if [ -f "$MIHOMO_BIN" ] && [ "$(shasum -a 256 "$MIHOMO_BIN" | cut -d' ' -f1)" = "$mihomo_sha" ]; then
  echo "vendor/mihomo/mihomo already verified ($mihomo_sha)"
else
  echo "Downloading pinned Mihomo from $binary_url ..."
  stage=$(mktemp -d "${TMPDIR:-/tmp}/cccare-mihomo.XXXXXX")
  trap 'rm -rf "$stage"' EXIT
  curl -fL --retry 3 --connect-timeout 15 --max-time 300 "$binary_url" -o "$stage/mihomo.gz"
  actual_archive_sha=$(shasum -a 256 "$stage/mihomo.gz" | cut -d' ' -f1)
  if [ "$actual_archive_sha" != "$archive_sha" ]; then
    echo "Mihomo archive SHA-256 mismatch: got $actual_archive_sha, expected $archive_sha" >&2
    exit 1
  fi
  gunzip -c "$stage/mihomo.gz" > "$stage/mihomo"
  actual_bin_sha=$(shasum -a 256 "$stage/mihomo" | cut -d' ' -f1)
  if [ "$actual_bin_sha" != "$mihomo_sha" ]; then
    echo "Mihomo binary SHA-256 mismatch: got $actual_bin_sha, expected $mihomo_sha" >&2
    exit 1
  fi
  chmod 0755 "$stage/mihomo"
  mv "$stage/mihomo" "$MIHOMO_BIN"
  rm -rf "$stage"
  trap - EXIT
  echo "Verified vendor/mihomo/mihomo ($mihomo_sha)"
fi

CONVERT_DIR="$ROOT/vendor/mihomo-convert"
CONVERT_BIN="$CONVERT_DIR/cccare-convert"
CONVERT_MANIFEST="$CONVERT_DIR/manifest.json"
convert_sha=$(node -e 'process.stdout.write(require(process.argv[1]).sha256)' "$CONVERT_MANIFEST")

if [ -f "$CONVERT_BIN" ] && [ "$(shasum -a 256 "$CONVERT_BIN" | cut -d' ' -f1)" = "$convert_sha" ]; then
  echo "vendor/mihomo-convert/cccare-convert already verified ($convert_sha)"
else
  echo "Building vendor/mihomo-convert/cccare-convert from vendored source..."
  bash "$ROOT/scripts/build-convert-helper.sh"
fi
