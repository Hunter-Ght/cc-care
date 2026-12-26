#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
APP="$PWD/dist/CC Care.app"
node scripts/verify-desktop-distribution.cjs "$APP"
codesign --verify --deep --strict "$APP"
python3 scripts/package-cindy-plugin.py --verify "$APP/Contents/Resources/Integrations/CC-Care-Claude.cindy"
# Default: the pinned tools in .build/dmg-tools (ignored, survives /tmp cleanup).
DEFAULT_DMG_PYTHON="$PWD/.build/dmg-tools/bin/python"
[ -x "$DEFAULT_DMG_PYTHON" ] || DEFAULT_DMG_PYTHON=python3
DMG_PYTHON="${CAC_DMG_PYTHON:-$DEFAULT_DMG_PYTHON}"
if ! "$DMG_PYTHON" -c 'import dmgbuild, ds_store' >/dev/null 2>&1; then
  echo 'DMG build dependencies missing. Install scripts/macos-packaging-requirements.txt in a Python virtual environment and set CAC_DMG_PYTHON to its python, for example: python3 -m venv .build/dmg-tools && .build/dmg-tools/bin/python -m pip install -r scripts/macos-packaging-requirements.txt' >&2
  exit 1
fi
VERSION=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Contents/Info.plist")
EDITION=$(/usr/libexec/PlistBuddy -c 'Print :CCCareEdition' "$APP/Contents/Info.plist" 2>/dev/null || echo open)
if [ "$EDITION" != "open" ]; then echo "Unexpected App edition: $EDITION" >&2; exit 1; fi
stage=$(mktemp -d "$PWD/dist/.dmg-build.XXXXXX")
trap 'rm -rf "$stage"' EXIT
name="CC-Care-$VERSION-macOS-arm64.dmg"
"$DMG_PYTHON" -m dmgbuild -s scripts/dmg-settings.py -D "app=$APP" "CC Care $VERSION" "$stage/$name"
"$DMG_PYTHON" scripts/verify-mac-dmg.py "$stage/$name"
mv "$stage/$name" "dist/$name"
(cd dist && shasum -a 256 "$name") > "dist/$name.sha256"
