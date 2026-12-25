#!/bin/bash
# Builds vendor/mihomo-convert/cccare-convert (GPL-3.0) from the bundled,
# hash-checked Mihomo source. Reproducible: pinned Go, -trimpath, no VCS stamp,
# no build ID (the git revision would otherwise change the binary on commit).
#   scripts/build-convert-helper.sh          build and update manifest.json
#   scripts/build-convert-helper.sh --check  rebuild into a temp file and
#                                            require the recorded SHA256
# Go: set CAC_GO to the go binary of the pinned version, or put it on PATH.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
HELPER="$ROOT/vendor/mihomo-convert"
GO_VERSION="go1.26.8"
GO="${CAC_GO:-go}"
CHECK=0
[ "${1:-}" = "--check" ] && CHECK=1

actual=$("$GO" env GOVERSION 2>/dev/null || true)
if [ "${actual}" != "$GO_VERSION" ]; then
  echo "需要 $GO_VERSION 才能复现同一个二进制，当前是：${actual:-未找到 go}。请用 CAC_GO 指向对应版本。" >&2
  exit 1
fi

source_sha=$(node -e 'process.stdout.write(require(process.argv[1]).sourceSha256)' "$ROOT/vendor/mihomo/manifest.json")
archive="$ROOT/vendor/mihomo/mihomo-v1.19.32-source.tar.gz"
if [ "$(shasum -a 256 "$archive" | cut -d' ' -f1)" != "$source_sha" ]; then
  echo "内置 Mihomo 源码包的 SHA256 与 vendor/mihomo/manifest.json 不一致，拒绝构建。" >&2
  exit 1
fi
rm -rf "$HELPER/.build"
mkdir -p "$HELPER/.build"
tar -xzf "$archive" -C "$HELPER/.build"

out="$HELPER/cccare-convert"
[ $CHECK = 1 ] && out=$(mktemp "${TMPDIR:-/tmp}/cccare-convert.XXXXXX")
(
  cd "$HELPER"
  CGO_ENABLED=0 GOOS=darwin GOARCH=arm64 GOTOOLCHAIN=local GOFLAGS=-mod=readonly \
    "$GO" build -trimpath -buildvcs=false -ldflags "-s -w -buildid=" -o "$out" .
)
sha=$(shasum -a 256 "$out" | cut -d' ' -f1)

if [ $CHECK = 1 ]; then
  recorded=$(node -e 'process.stdout.write(require(process.argv[1]).sha256)' "$HELPER/manifest.json")
  committed=$(shasum -a 256 "$HELPER/cccare-convert" | cut -d' ' -f1)
  rm -f "$out"
  if [ "${sha}" != "${recorded}" ] || [ "${committed}" != "${recorded}" ]; then
    echo "复现失败：重新编译 ${sha}，清单记录 ${recorded}，仓库二进制 ${committed}" >&2
    exit 1
  fi
  echo "复现一致：${sha}"
  exit 0
fi

node -e '
const fs=require("fs"),[file,go,sha,src]=process.argv.slice(1);
const m={schema:1,name:"cccare-convert",version:"1.0.0",mihomo:"v1.19.32",goVersion:go,platform:"darwin-arm64",
  sha256:sha,mihomoSourceSha256:src,license:"GPL-3.0",
  build:"CGO_ENABLED=0 GOOS=darwin GOARCH=arm64 go build -trimpath -buildvcs=false -ldflags \"-s -w -buildid=\"",
  source:"vendor/mihomo-convert (main.go, go.mod, go.sum) with vendor/mihomo/mihomo-v1.19.32-source.tar.gz"};
fs.writeFileSync(file,JSON.stringify(m,null,2)+"\n");
' "$HELPER/manifest.json" "$GO_VERSION" "${sha}" "$source_sha"
echo "$out"
echo "sha256 ${sha}"
