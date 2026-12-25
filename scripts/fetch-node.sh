#!/bin/bash
# Fetch the pinned official Node.js build used inside the App.
# The official darwin-arm64 build links only system libraries (minos 11.0), so
# it runs on every supported Mac. Homebrew's node pulls in dylibs built for the
# build Mac's macOS and must never be bundled (AGENTS.md, 0.36.22 / 0.36.28).
# Prints the absolute path of the node binary on success.
set -euo pipefail
cd "$(dirname "$0")/.."
pin=scripts/node-toolchain.json
read_pin() { /usr/bin/plutil -extract "$1" raw -o - "$pin"; }
version=$(read_pin version) platform=$(read_pin platform) url=$(read_pin url) sha=$(read_pin sha256)
name="node-$version-$platform"
root="$PWD/.build/toolchains"
dir="$root/$name"
if [[ -x "$dir/bin/node" && -f "$dir/LICENSE" && -f "$dir/.cccare-verified" && "$(cat "$dir/.cccare-verified")" == "$sha" ]]; then
  echo "$dir/bin/node"; exit 0
fi
mkdir -p "$root"
archive="$root/$name.tar.gz"
if [[ ! -f "$archive" ]] || [[ "$(/usr/bin/shasum -a 256 "$archive" | cut -d' ' -f1)" != "$sha" ]]; then
  rm -f "$archive.part"
  /usr/bin/curl -fsSL --proto '=https' --tlsv1.2 -o "$archive.part" "$url" >&2
  mv "$archive.part" "$archive"
fi
actual=$(/usr/bin/shasum -a 256 "$archive" | cut -d' ' -f1)
if [[ "$actual" != "$sha" ]]; then
  echo "Node archive hash mismatch: expected $sha, got $actual. Not using it." >&2
  rm -f "$archive"; exit 1
fi
# Extract into a fresh directory, then publish it whole.
stage=$(mktemp -d "$root/.node-stage.XXXXXX")
trap 'rm -rf "$stage"' EXIT
/usr/bin/tar -xzf "$archive" -C "$stage"
[[ -x "$stage/$name/bin/node" && -f "$stage/$name/LICENSE" ]] || { echo "Unexpected Node archive layout" >&2; exit 1; }
printf '%s' "$sha" > "$stage/$name/.cccare-verified"
rm -rf "$dir"; mv "$stage/$name" "$dir"
echo "$dir/bin/node"
