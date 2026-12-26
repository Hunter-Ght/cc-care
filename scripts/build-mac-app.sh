#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
EDITION="open"
if [ $# -gt 0 ]; then
  echo "usage: $0" >&2
  exit 2
fi
bash scripts/fetch-engines.sh
DEST="$PWD/dist/CC Care.app"
mkdir -p "$PWD/dist"
STAGE=$(mktemp -d "$PWD/dist/.cac-build.XXXXXX")
cleanup() {
  if [ ! -e "$DEST" ] && [ -d "$STAGE/previous.app" ]; then mv "$STAGE/previous.app" "$DEST"; fi
  rm -rf "$STAGE"
}
trap cleanup EXIT
APP="$STAGE/CC Care.app"
# Optional: with Command Line Tools only, point swiftc at Xcode's macro plugins.
SWIFT_PLUGIN_FLAGS=()
if [ -n "${CAC_SWIFT_PLUGIN_PATH:-}" ]; then SWIFT_PLUGIN_FLAGS=(-plugin-path "$CAC_SWIFT_PLUGIN_PATH"); fi
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/core"
xcrun swiftc -target arm64-apple-macosx14.0 -parse-as-library -O -module-cache-path /private/tmp/cac-swift-module-cache ${SWIFT_PLUGIN_FLAGS[@]+"${SWIFT_PLUGIN_FLAGS[@]}"} \
  macos/CAC.swift macos/Controller.swift macos/AppUpdate.swift macos/AutoStart.swift macos/DesktopViews.swift macos/Workbench.swift macos/ProjectStore.swift macos/ProjectActions.swift macos/DesktopText.swift macos/LocalData.swift macos/BrowserReport.swift macos/NetworkPage.swift macos/RegionReport.swift macos/RuntimeStore.swift macos/ProductNavigation.swift macos/RecoveryHub.swift macos/ChangeFlow.swift macos/ScriptPreview.swift macos/ClashSetup.swift macos/ISPSource.swift macos/TransitImport.swift macos/Subscriptions.swift macos/ProtectionReport.swift macos/ConnectionPage.swift macos/RouteEditor.swift macos/DesignKit.swift macos/ClaudePage.swift macos/EnvironmentDeletion.swift macos/StrictMode.swift macos/BackendMigration.swift macos/AppRouting.swift macos/ToolExits.swift macos/SpeedTools.swift macos/ProgramReview.swift \
  -o "$APP/Contents/MacOS/CCCare" -framework SwiftUI -framework AppKit
xcrun swiftc -target arm64-apple-macosx14.0 -O -module-cache-path /private/tmp/cac-swift-module-cache macos/NetworkHelper.swift -o "$APP/Contents/Resources/NetworkHelper"
xcrun swiftc -target arm64-apple-macosx14.0 -O -module-cache-path /private/tmp/cac-swift-module-cache macos/VZHelper.swift -o "$APP/Contents/Resources/VZHelper" -framework Virtualization -framework Foundation
# The icon is drawn fresh into this build's own staging directory on every build,
# never a shared /tmp folder that an earlier or restricted run may have left
# incomplete. There is deliberately no fallback to an older icon: if iconutil
# fails, the build stops so the cause gets fixed instead of shipped around.
ICONSET="$STAGE/CCCare.iconset"
xcrun swift -module-cache-path /private/tmp/cac-swift-module-cache scripts/generate-mac-icon.swift "$ICONSET"
if ! iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/CCCare.icns"; then
  echo 'iconutil could not convert the generated icon. It works on a normal macOS login;' >&2
  echo 'it fails inside restricted agent sandboxes. Rerun this build outside the sandbox' >&2
  echo '(an ordinary Terminal or an approved unsandboxed command). Do not copy an old icon' >&2
  echo 'or edit this script to skip the step. See scripts/AGENTS.md.' >&2
  exit 1
fi
# Only the official self-contained Node build is bundled: by default the pinned
# nodejs.org archive (scripts/fetch-node.sh, hash-checked). CAC_NODE_BINARY may
# name another copy of that build (an official tarball or an App built from it).
# Never Homebrew: its dylibs target the build Mac's macOS and crash on older ones.
if [[ -n "${CAC_NODE_BINARY:-}" ]]; then NODE_BIN="$CAC_NODE_BINARY"; else NODE_BIN="$(bash scripts/fetch-node.sh)"; fi
python3 scripts/bundle-node.py "$NODE_BIN" "$APP/Contents/Resources/node"
if [[ -n "$(ls -A "$APP/Contents/Resources/lib" 2>/dev/null)" ]]; then
  echo "Bundled Node needs extra dynamic libraries ($NODE_BIN); it is not the official self-contained build." >&2
  echo 'Unset CAC_NODE_BINARY to use the pinned official Node (scripts/fetch-node.sh). See scripts/AGENTS.md.' >&2
  exit 1
fi
# Node's MIT license and the notices of the libraries compiled into it.
NODE_LICENSE="$(dirname "$NODE_BIN")/../LICENSE"
if [[ -f "$NODE_LICENSE" ]]; then cp "$NODE_LICENSE" "$APP/Contents/Resources/ThirdPartyNotices/node-LICENSE"; fi
if [[ ! -f "$APP/Contents/Resources/ThirdPartyNotices/node-LICENSE" ]]; then
  echo "Node's LICENSE was not found next to $NODE_BIN. Use the pinned official Node (unset CAC_NODE_BINARY)." >&2
  exit 1
fi
mkdir -p "$APP/Contents/Resources/Help"
cp macos/使用说明.md macos/本地资料与恢复.md macos/迁移资料.md macos/专用浏览器与登录.md macos/时区语言与定位.md macos/后台运行与Clash客户端.md macos/新Mac先读这个.md macos/界面使用-0.12.md macos/isp_2覆写脚本与迁移说明.md "$APP/Contents/Resources/Help/"
cp macos/普通订阅接入-ClashParty与Verge.md "$APP/Contents/Resources/Help/"
cp macos/界面使用.md "$APP/Contents/Resources/Help/"
cp macos/休眠与网络恢复-0.28.md "$APP/Contents/Resources/Help/"
cp macos/0.19.7面板保护与浏览器使用.md "$APP/Contents/Resources/Help/"
cp macos/内置专用代理怎么用-0.22.md "$APP/Contents/Resources/Help/"
cp macos/直接添加订阅怎么用-0.23.md "$APP/Contents/Resources/Help/"
cp macos/节点导入与UDP支持-0.24.md "$APP/Contents/Resources/Help/"
cp macos/节点协议与域名接入-0.26.md "$APP/Contents/Resources/Help/"
cp macos/保护检查与修复-0.25.md "$APP/Contents/Resources/Help/"
cp macos/程序与存储-0.36.md "$APP/Contents/Resources/Help/"
cp macos/Claude-Code版本与更新-0.32.4.md "$APP/Contents/Resources/Help/"
cp macos/账号与工作资料隔离-0.21.md "$APP/Contents/Resources/Help/"
cp macos/账号保存切换与删除-0.29.md "$APP/Contents/Resources/Help/"
cp macos/新版界面与交互-0.30.md "$APP/Contents/Resources/Help/"
cp macos/两跳中转怎么用-0.31.md "$APP/Contents/Resources/Help/"
cp macos/AnyTLS证书自动兼容-0.31.8.md "$APP/Contents/Resources/Help/"
cp macos/连接与保护改版-功能位置对照.md "$APP/Contents/Resources/Help/"
cp macos/设置向导改版-功能位置对照.md "$APP/Contents/Resources/Help/"
cp macos/导航与页面改版-功能位置对照.md "$APP/Contents/Resources/Help/"
cp macos/设置与更新流程简化-对照.md "$APP/Contents/Resources/Help/"
cp macos/订阅与插件下载-0.30.3.md "$APP/Contents/Resources/Help/"
cp macos/独立环境怎么用-0.20.md "$APP/Contents/Resources/Help/"
cp macos/环境状态误判与进程复用-0.33.3.md "$APP/Contents/Resources/Help/"
cp docs/严格模式设计.md "$APP/Contents/Resources/Help/严格模式（实验）.md"
cp examples/clash-party-isp_2.js "$APP/Contents/Resources/Help/clash-party-isp_2.js"
cp LICENSE "$APP/Contents/Resources/Help/许可协议.md"
cp THIRD_PARTY_NOTICES.md "$APP/Contents/Resources/Help/THIRD_PARTY_NOTICES.md"
# Stage reviewed application files with deterministic integrity manifest.
# Vendor GPL engines and their corresponding sources are copied separately, unchanged.
node scripts/stage-desktop-core.cjs "$APP/Contents/Resources/core" "$EDITION"
xcrun clang -target arm64-apple-macosx14.0 -O2 -Wall -Wextra -Werror "$APP/Contents/Resources/core/runtime/native/process-identity.c" -o "$APP/Contents/Resources/core/runtime/native/process-identity"
mkdir -p "$APP/Contents/Resources/core/engine"
for item in mihomo manifest.json LICENSE NOTICE.md mihomo-v1.19.32-source.tar.gz; do
  ditto "vendor/mihomo/$item" "$APP/Contents/Resources/core/engine/$item"
done
printf '{"schema":1,"edition":"%s","appMajor":1}\n' "$EDITION" > "$APP/Contents/Resources/core/engine/edition.json"
# GPL-3.0 share-link converter: executable plus its corresponding source and notices.
mkdir -p "$APP/Contents/Resources/core/engine/mihomo-convert"
for item in cccare-convert manifest.json LICENSE NOTICE.md main.go go.mod go.sum; do
  ditto "vendor/mihomo-convert/$item" "$APP/Contents/Resources/core/engine/mihomo-convert/$item"
done
cp macos/独立连接与Party修复-0.16.md "$APP/Contents/Resources/Help/"
cp macos/0.18节点选择与设置流程.md "$APP/Contents/Resources/Help/"
cp macos/0.17安全评估与接入说明.md "$APP/Contents/Resources/Help/"
cp macos/Party断网修复与Claude网络隔离方案.md "$APP/Contents/Resources/Help/"
for dependency in yaml jsonc-parser; do
  ditto "node_modules/$dependency" "$APP/Contents/Resources/core/node_modules/$dependency"
done
cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleExecutable</key><string>CCCare</string><key>CFBundleIdentifier</key><string>local.cac.desktop</string><key>CFBundleIconFile</key><string>CCCare</string><key>CFBundleDisplayName</key><string>CC Care</string><key>CFBundleName</key><string>CC Care</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleShortVersionString</key><string>0.37.24</string><key>CCCareEdition</key><string>open</string><key>LSMinimumSystemVersion</key><string>15.0</string><key>NSHighResolutionCapable</key><true/></dict></plist>
PLIST
node -e 'require("./scripts/stage-desktop-core.cjs").verify(process.argv[1])' "$APP/Contents/Resources/core"
python3 scripts/package-cindy-plugin.py "$APP/Contents/Resources/Integrations/CC-Care-Claude.cindy"
bash scripts/sign-mac-app.sh "$APP"
if [ -n "${CAC_UI_RUNTIME_REFERENCE:-}" ]; then
  node scripts/preserve-ui-runtime.cjs "$APP" "$CAC_UI_RUNTIME_REFERENCE"
fi
if [ -e "$DEST" ]; then mv "$DEST" "$STAGE/previous.app"; fi
mv "$APP" "$DEST"
printf '%s (%s edition)\n' "$DEST" "$EDITION"
