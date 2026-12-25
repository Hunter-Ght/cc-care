# cccare-convert (share-link converter)

`cccare-convert` is a separate executable that converts proxy share links
(vless://, vmess://, ss://, trojan://, hysteria2://, …) with Mihomo's own
`common/convert.ConvertsV2Ray`, so that CC Care reads links the same way as the
bundled Mihomo core. It is licensed under GPL-3.0 (see LICENSE) because it is
built from Mihomo source. CC Care's runtime only executes it over stdin and
stdout; no converter code is copied into CC Care's own code, and CC Care's own
(proprietary) license does not relicense or restrict this program or Mihomo.

Corresponding source, all in this directory and its sibling:

- `main.go`, `go.mod`, `go.sum`: this program.
- `../mihomo/mihomo-v1.19.32-source.tar.gz`: the pinned Mihomo v1.19.32 source.
  `go.mod` replaces `github.com/metacubex/mihomo` with that archive's contents,
  extracted to `.build/` after its SHA256 is checked against
  `../mihomo/manifest.json`.
- Other modules are fetched by their versions and hashes in `go.sum`.

Build (reproducible; `--check` rebuilds and compares the SHA256):

```
CAC_GO=/path/to/go1.26.8/bin/go scripts/build-convert-helper.sh
CAC_GO=/path/to/go1.26.8/bin/go scripts/build-convert-helper.sh --check
```

The script compiles with
`CGO_ENABLED=0 GOOS=darwin GOARCH=arm64 go build -trimpath -buildvcs=false -ldflags "-s -w -buildid="`
and records the result in `manifest.json` (`sha256`, `goVersion`,
`mihomoSourceSha256`). macOS packaging applies certificate-free local ad-hoc
signing; CC Care verifies the unsigned build digest recorded here before each
run, so packaging re-records the signed digest in the app's own manifest.

Behaviour: reads a JSON array of up to 512 links (4 MB) from stdin, converts
each link on its own, and writes `{"ok":true,"proxy":{…}}` or `{"ok":false}`
per link. It does not use the network or files, silences Mihomo's logger
(which would otherwise print whole links), and never writes input to stderr.
