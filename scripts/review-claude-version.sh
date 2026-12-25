#!/bin/bash
# Runs the dynamic part of a Claude Code version review for the recommended
# catalog version. Run in an ordinary Terminal: the native checks apply their
# own macOS sandbox and cannot run inside an already sandboxed Claude session.
#
# Every check uses a disposable CAC_HOME, rejecting proxies or denied network.
# No real account, login, Claude request, Clash or system network change.
#
#   scripts/review-claude-version.sh [--skip-gui] [--old /abs/older/extension]
set -euo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
node="${CAC_NODE:-/Applications/CC Care.app/Contents/Resources/node}"
skip_gui=0
old="$HOME/.cac/software/claude-code/2.1.314-darwin-arm64/extension"
while [ $# -gt 0 ]; do
  case "$1" in
    --skip-gui) skip_gui=1 ;;
    --old) old="$2"; shift ;;
    *) echo "未知参数：$1" >&2; exit 2 ;;
  esac
  shift
done
[ -x "$node" ] || { echo "找不到 Node：$node（可用 CAC_NODE 指定）" >&2; exit 1; }
if ! /usr/bin/sandbox-exec -p '(version 1)(allow default)' /usr/bin/true 2>/dev/null; then
  echo "当前终端已经处在沙箱里（例如受保护的 Claude 会话），原生审核无法运行。请换一个普通终端窗口。" >&2
  exit 1
fi

clean() { env -i HOME="$HOME" PATH=/usr/bin:/bin:/usr/sbin:/sbin TMPDIR="$work/tmp" LANG=en_US.UTF-8 "$@"; }
work="$(mktemp -d /private/tmp/cccare-review-XXXXXX)"; mkdir -p "$work/tmp"
version="$(clean "$node" -p "require('$repo/runtime/program-catalog.cjs').recommended")"
out="$repo/dist/review-$version"; mkdir -p "$out"
trap 'rm -rf "$work"' EXIT
echo "审核 Claude Code $version，结果写入 $out"

step() { printf '\n== %s\n' "$1"; }
run() { # name, command...
  local name="$1"; shift
  if clean "$@" > "$out/$name.json" 2> "$out/$name.log"; then echo "通过：$name"; else echo "失败：$name（见 $out/$name.log）"; failed=1; fi
}
failed=0

step "1. 通过真实安装器下载官方 VSIX 并核对目录里的全部固定值"
cat > "$work/download.cjs" <<EOF
const fs=require('fs'),path=require('path'),crypto=require('crypto'),zlib=require('zlib');
const installer=require('$repo/runtime/extension-installer.cjs');
(async()=>{const r=await installer.install({version:'$version',onProgress:()=>{}});if(!r.ready)throw Error('not ready');
console.log(JSON.stringify({passed:true,version:'$version',extension:r.extension,binary:r.binary,receipt:JSON.parse(fs.readFileSync(path.join(path.dirname(r.extension),'receipt.json'),'utf8'))}));})().catch(e=>{console.error(e.stack);process.exitCode=1});
EOF
mkdir -p "$work/home"
if clean CAC_HOME="$work/home" "$node" "$work/download.cjs" > "$out/download.json" 2> "$out/download.log"; then echo "通过：download"; else echo "失败：download（见 $out/download.log）"; exit 1; fi
ext="$work/home/software/claude-code/$version-darwin-arm64/extension"
bin="$ext/resources/native-binary/claude"
codesign --verify --strict "$bin" && codesign -dv "$bin" 2>&1 | grep -E '^(Identifier|TeamIdentifier)=' > "$out/codesign.txt"
grep -q 'TeamIdentifier=Q6L2SF6YDW' "$out/codesign.txt" && echo "通过：Anthropic 官方签名" || { echo "失败：签名不是 Anthropic"; failed=1; }

step "2. 插件真实代码契约（遥测开关、浏览器入口、篡改拒绝、回滚）"
run vscode-extension "$node" "$repo/scripts/verify-vscode-extension.cjs" "$ext"
step "3. 原生程序离线隐私验证"
run native-privacy "$node" "$repo/scripts/verify-native-privacy.cjs" "$bin"
run offline-files "$node" "$repo/scripts/verify-offline-files.cjs" "$bin"
step "4. 专用浏览器转交与地区"
run browser-handoff "$node" "$repo/scripts/verify-browser-handoff-region.cjs" --binary "$bin" --output "$out/browser-handoff.report.json"
step "5. 原生地区与沙箱接口"
run native-region "$node" "$repo/scripts/verify-native-region.cjs" --binary "$bin" --mode sandbox-api --output "$out/native-region.report.json"
step "6. 账号命名空间与钥匙串名称（假钥匙串，禁网）"
run account-namespace "$node" "$repo/scripts/verify-account-namespace.cjs" "$bin"
step "7. 版本切换往返（旧版 -> $version -> 旧版，完整准备流程）"
if [ -d "$old" ]; then
  zip="$work/official.zip"
  url="$(clean "$node" -p "require('$repo/runtime/program-catalog.cjs').descriptor('$version').source")"
  curl -fsS --compressed -o "$zip" "$url"
  run roundtrip "$node" "$repo/scripts/verify-program-version-roundtrip.cjs" "$old" "$zip"
else
  echo "跳过：没有找到旧版插件 $old（可用 --old 指定）"
fi
if [ "$skip_gui" = 0 ]; then
  step "8. 真实 VSCode 空白资料面板测试（会短暂打开一个 VSCode 窗口，请勿操作）"
  run vscode-region "$node" "$repo/scripts/verify-vscode-region.cjs" "--extension=$ext"
else
  echo; echo "跳过：VSCode 面板测试（--skip-gui）"
fi
step "9. 全量单元测试"
if (cd "$repo" && clean CAC_HOME="$work/test-home" "$node" --test --test-timeout=60000 test/*.test.cjs > "$out/unit-tests.log" 2>&1); then echo "通过：unit-tests"; else echo "失败：unit-tests（见 $out/unit-tests.log）"; failed=1; fi
grep -E '^# (tests|pass|fail|skipped)' "$out/unit-tests.log" || true

echo
if [ "$failed" = 0 ]; then echo "全部通过。把 $out 交给开发者核对。"; else echo "有检查未通过，$version 暂时不能上线。"; exit 1; fi
