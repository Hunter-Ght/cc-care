# CC Care 第三方组件与许可 / Third-Party Notices

CC Care 本身以 GNU GPL v3.0 开源（见 LICENSE）。下列随附组件按各自的许可证提供；
App 内路径都相对于 `CC Care.app/Contents/Resources/`。

## cac（MIT）

CC Care 最初基于 `nmhjklnm/cac` 1.5.7（commit
`b1c8f42b5b861d1edf443ac763dca0d1b195db28`）开发，部分代码源自该项目。
来源说明见 UPSTREAM.md。

```
MIT License

Copyright (c) 2025 nmhjklnm

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Claude Cage 设备身份生成（Apache-2.0）

`runtime/guest-identity.cjs` 是 Claude Cage（github.com/Lee-xeo/Claude-Cage，commit
`1e67196ade5c015f10bd75ecf5ded556dbeee9cd`）`shared/guestidentity` 的 JavaScript 移植；
`runtime/guest-identity/hardware.csv` 与 `hostname-sources.json`（公开的电脑与主板型号名）
原样取自该目录。该目录以 Apache-2.0 授权（文件头 `SPDX-License-Identifier: Apache-2.0`），
许可证全文见 `runtime/guest-identity/LICENSE`。改动：用 JavaScript 重写生成与校验逻辑，
校验错误改为中文提示，未修改型号数据。

```
Copyright (c) 2026 Sylvain Zimmer
Copyright (c) 2026 Claude Cage contributors
```

## Claude Cage 本机自动执行文件清单、挂载安全、拨号分类与导入规则（MIT）

`runtime/host-exec-files.cjs`、`runtime/node-diagnose.cjs`、`runtime/node-hosts.cjs` 与 `runtime/proxy-import.cjs`
借鉴并移植了 Claude Cage（github.com/Lee-xeo/Claude-Cage，commit
`1e67196ade5c015f10bd75ecf5ded556dbeee9cd`）的 `internal/guard/guard.go`（`Defaults` 文件清单）、
`internal/mounts/safety.go`（版本库根目录与裸仓库拒绝规则）、`internal/managedproxy/dial_failure.go`（分阶段拨号错误码分类规则）、
`internal/managedproxy/import.go`（占位节点、旧字段别名与节点 `hosts` 范围规则）以及
`internal/proxyimport/{discover,surge}.go`（本机客户端路径探测、加密格式拒绝与 Surge 解析规则）。
许可证全文见 `runtime/host-exec-files/LICENSE`。

```
MIT License
Copyright (c) 2026 Sylvain Zimmer
Copyright (c) 2026 Claude Cage contributors
```

## china_ip_list 中国大陆 IPv4 CIDR 数据集（MIT）

`runtime/exit-policy/mainland-ipv4.txt` 与 `runtime/exit-policy/source.json` 来自 `china_ip_list`
（经由 Claude Cage commit `1e67196ade5c015f10bd75ecf5ded556dbeee9cd` 的 `internal/exitpolicy/data/mainland-ipv4.txt`），
用于离线双重拦截中国大陆出口 IPv4。许可证全文见 `runtime/exit-policy/LICENSE`。

```
MIT License
Copyright (c) 2017 Yifan Gao
```

## Mihomo v1.19.32（GPL-3.0）

内置专用代理核心，作为独立程序运行，CC Care 只通过本机接口与它通信。

- 程序：`core/engine/mihomo`
- 许可证：`core/engine/LICENSE`（GNU GPL v3）
- 对应源码：`core/engine/mihomo-v1.19.32-source.tar.gz`
- 来源与校验：`core/engine/NOTICE.md`、`core/engine/manifest.json`

## cccare-convert（GPL-3.0）

分享链接转换程序，由 Mihomo 源码中的 `common/convert` 构建，作为独立程序运行，
CC Care 只通过标准输入输出调用它。

- 程序：`core/engine/mihomo-convert/cccare-convert`
- 许可证：`core/engine/mihomo-convert/LICENSE`（GNU GPL v3）
- 对应源码：同目录的 `main.go`、`go.mod`、`go.sum`，以及上面的 Mihomo 源码包
- 构建方法：`core/engine/mihomo-convert/NOTICE.md`

如需 GPL-3.0 组件的完整对应源码（包括 `go.sum` 列出的 Go 模块），可以联系权利人
索取；App 内已附带上述源码。

## Node.js 22 及其依赖库

App 自带 nodejs.org 官方发布的 Node.js 22 运行时（单个程序，已静态包含
OpenSSL、ICU、libuv、c-ares、nghttp2、nghttp3、ngtcp2、brotli、zstd、simdjson、
simdutf、uvwasi、SQLite 等），MIT 许可。

- 程序：`node`
- Node.js 及其所含组件的许可证全文：`ThirdPartyNotices/node-LICENSE`
- SQLite 属于公共领域。

## npm 依赖

- yaml 2.9.1（ISC）：`core/node_modules/yaml/LICENSE`
- jsonc-parser 3.3.1（MIT）：`core/node_modules/jsonc-parser/LICENSE.md`

## 不随 App 分发的软件

Claude Code 插件与命令行程序、Visual Studio Code、Firefox 以及 Clash 客户端都不
包含在 CC Care 中，由用户自行从官方渠道取得，按各自的许可条款使用。
