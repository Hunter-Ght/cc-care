# Building and packaging CC Care

These rules apply to every contributor and agent working in `scripts/`.

## How to build

```bash
npm ci --ignore-scripts
bash scripts/build-mac-app.sh
node scripts/verify-mac-bundle.cjs "dist/CC Care.app"
bash scripts/package-mac-app.sh
```

- `scripts/build-mac-app.sh` automatically invokes `scripts/fetch-engines.sh` to download and SHA-256 verify the pinned Mihomo binary (`vendor/mihomo/manifest.json`) and build `vendor/mihomo-convert/cccare-convert` from vendored source (requires Go 1.26.8, or set `CAC_GO`).
- The App bundles the pinned official Node (`scripts/node-toolchain.json`, fetched and hash-checked by `scripts/fetch-node.sh` into `.build/toolchains`; the first build needs the network). Leave `CAC_NODE_BINARY` unset. Homebrew's node is refused: its dylibs target the build Mac's macOS and it ships no Node license; the build and `verify-mac-bundle.cjs` check for an empty `Resources/lib`, `ThirdPartyNotices/node-LICENSE` and node minos.
- Run the scripts with `bash`. Clear `NODE_OPTIONS` and `BUN_OPTIONS` first when building from inside a running CC Care environment.

## When a build step fails

Build failures here commonly come from restricted environments, not from the scripts or macOS:

- `iconutil`, `codesign`, `hdiutil` and `/bin/ps` fail inside restricted agent sandboxes (for example a workspace-write sandbox, or a Claude session started through a CC Care environment). They work in an ordinary Terminal on the same Mac. Rerun the step outside the sandbox.
- `go` missing: install Go 1.26.8 or point `CAC_GO` to it.
- A preloaded `NODE_OPTIONS` privacy shim breaks `npm run check` and tests: run them with a clean `env -i PATH="$PATH" HOME="$HOME"` environment and a temporary `CAC_HOME`.

Do not work around build failures by skipping checks, copying stale icons/signatures/manifests, or weakening bundle verification. Every artifact in the App must come from this checkout's build.

Cindy 的安装包由 `scripts/package-cindy-plugin.py` 从 `integrations/cindy-cc-care` 的发布文件生成，随 App 放在 `Contents/Resources/Integrations`。构建签名覆盖该文件，DMG 打包前再次核对归档与源码一致。
