> 当前桌面名称为 **CC Care**（0.11.0），旧的 `cac` 命令和 `~/.cac` 目录保持兼容。日常操作、退出界面与 Verge / Party 切换见[使用说明](../../macos/使用说明.md)和[后台运行说明](../../macos/后台运行与Clash客户端.md)。以下保留各模块的版本历史及其验证边界。

# DNS、IPv6 与 TUN：交接经验的融合

版本：2.0.0-preview.2，2026-10-22。结合用户提供的「Claude-Guard-朋友交接包」重新实现，保留 Clash Verge 作为目标客户端。不复制交接包中的账号、节点、端口、浏览器或旧运行时。

## 保护目标分别验收

| 层次 | 本版能做什么 | 不能据此推断什么 |
| --- | --- | --- |
| Claude HTTP 出口 | Guard 核对真实 CONNECT 链及出口国家 | HTTP 出口正确不代表系统 DNS 无旁路 |
| Mihomo DNS | 显式 DoH 绑定固定节点、配置回退策略 | DoH 加密或 DNS 服务商国别不证明代理路径正确 |
| TUN DNS 接管 | 覆写保留并加入 UDP/TCP 53；检查最终配置与可见 API | macOS 发往局域网路由器的 DNS 不一定被 TUN 接管 |
| IPv6 | 同时关闭顶层 ipv6 和 dns.ipv6，运行中检查顶层及生成文件 | 这不等于 macOS 网络服务已关闭 IPv6，或原始 IPv6 socket 被防火墙拦住 |
| 浏览器 | 部署清单要求独立检查 DoH、QUIC/WebRTC | 普通浏览器及 OAuth 外部窗口不自动受 Guard 保护 |

`cac doctor` / Guard ready 不会输出“整机无 DNS 泄漏”。新版 Guard 状态分别标注 DNS 路径和系统 IPv6 未验证。

## 选择 DNS 策略

- `preserve`：保留现有 nameserver、回退和公司域名解析；可独立关闭 Mihomo/DNS IPv6。不会宣称全部 DNS 经固定节点。
- `strict`：公网主 DoH 指定 CAC 固定叶子或明确的手动 Selector；不配置备用，节点失效时公网解析可能失败。
- `fallback`：同样绑定主 DoH，开启 `fallback-lazy-query`，仅主解析失败后允许显式的 DIRECT DoH 备用。可能披露备用域名或在检测站看到国内解析器，不称为严格无回退。

**节点备用与 DNS 备用是两回事。** 本版仍不自动增加备用出口节点。

推荐重视 DNS 出口一致性的目标机使用 strict 模板；需要现有公司/国内分流时先审查，或选择 preserve。不会在未选择策略时修改系统 DNS。

三个模板：`examples/network-policy.strict.example.json`、`examples/network-policy.fallback.example.json`、`examples/network-policy.preserve.example.json`。复制到目标机私有文件后，按现场情况修改：

1. `runtimeConfigFile` 必须是该控制器实际使用的**最终生成配置**，不能填脚本源或未启用的候选 YAML。
2. `dns.port` 查明 UDP 与 TCP 都未冲突；不照抄示例 1053。
3. `enhancedMode` 明确采用 fake-ip 或 redir-host。已有 fake-ip-filter、nameserver-policy、proxy-server-nameserver-policy 时默认拒绝，只有逐项审查后才允许 `replacePolicies: true`。不要为此覆盖整个用户配置。
4. 主 DoH 使用 IPv4 HTTPS 端点，节点名由环境的 `routeRoot/expectedNode` 自动附加并正确编码；不关闭证书检查。
5. `bootstrap` 与 `nodeBootstrap` 明确选择实际可达解析器。模板的引导查询可能 DIRECT，解析节点主机名仍可能披露给该解析器，必须保留 `acknowledgeBootstrapExposure` 的明确确认。strict 只约束所配置的公网主解析，无“所有 DNS 都出境”的承诺。
6. fallback 模式额外要求 `acknowledgeFallbackExposure: true`；不暗中删除用户已选择的国内回退，也不默认加回退。

DNS 为 Mihomo 全局配置，不能让两个环境各自静默抢占它。最多一个 managed 环境拥有非 preserve DNS 策略；其他环境可以共享其机器级 DNS，但这意味着 DNS 出口由拥有者决定，不能宣称随每个 Claude 环境独立切换。

## 增量部署与恢复

先停止受影响的 Guard 服务，把选好的策略与持久脚本一起预览：

```sh
cac guard stop --env work
cac deploy plan --env work \
  --script '/actual/path/to/persistent-verge-script.js' \
  --network-policy '/actual/path/to/chosen-network-policy.json' \
  --service
```

核对文件来源和预计变更后，把 plan 改成 apply。保存部署 ID；脚本区块、managed.json 和服务更新均有原始内容备份。命令不会更改 macOS 系统 DNS、IPv6 或浏览器设置。

在 Verge 中重新生成/加载配置，并在实际应用设置中同步 DNS 劫持的 UDP/TCP 项。交接包记录过 Party 应用设置覆盖脚本的情况；不能假定 Verge 的界面和执行顺序相同，必须检查目标版本的最终 YAML 与 API。

```sh
cac network audit --env work --live
cac guard start --env work
cac guard status --env work
```

启用网络策略后，Guard 每次路由校验都会检查核心 IPv6 与生成配置，若出现追加的回退、DNS 策略、IPv6 重新开启或丢失 TCP 劫持项则拒绝受管连接。若 API 不暴露 DNS 完整字段，生成文件只能证明文件层符合预期，仍需下面的真实路径诊断。文件与控制器是否属于同一实例由目标部署 Agent 核对，不能拿另一个进程的配置文件证明当前实例正确。

恢复：先停止服务，`cac rollback 部署ID`，重新加载 Verge，再按恢复后的配置启动。配置在部署后被修改的冲突仍会保守拒绝覆盖；系统/浏览器的手动变更须按其单独记录恢复。

## DNS 路径诊断

```sh
cac dns check --env work
# 只有已查明系统实际解析器 IP 时再测试这个显式端点：
cac dns check --env work --system-dns 目标机实际解析器IP
```

命令先通过专用入站核对 HTTP 出口，再对 `whoami.cloudflare TXT CH` 进行 UDP/TCP 查询，在内存比较 DNS 请求源与 HTTP 出口，只输出 same_exit / different_exit / unconfirmed，不打印公网 IP。

默认覆盖本地 Mihomo resolver 的 UDP/TCP。指定系统解析器后额外查询该端点；**这仍是显式端点诊断，不是 macOS 系统解析 API 全覆盖**，也不能证明所有 TUN 路径。未配置 DNS 策略、主解析失败、地区不符或返回不可确认结果时命令失败。该固定诊断名可能受缓存影响，结果明确标注缓存、浏览器和故障回退均未全面验证。

目标机还要用新随机域名避开缓存，对照系统解析、浏览器的实际安全 DNS 设置及必要的受限抓包，核对物理网卡 DNS/DoH 路径。抓包可能含隐私，不发布完整流量。正常和故障两条路径都要测，不能只看解析器国家标签。

## macOS 系统 IPv6 与 DNS

只读检查：

```sh
cac network system
cac doctor --system-network
```

按网络服务报告 IPv6 模式、显式 DNS 是公网/局域网/loopback 类别，提示是否存在非链路本地 IPv6 地址。自动 DNS 的实际解析器仍需在目标机查看 `scutil --dns`；没有显式 DNS 不表示没有 DHCP/其他 VPN 解析器。工具不会自动把所有网络服务关闭 IPv6。

另一台 Mac 若选择系统级关闭 IPv6：

1. 先确认活动 Wi-Fi/以太网服务，并私下记录旧 IPv6 模式、地址/路由和 DNS 列表；保存恢复方法。
2. 在该服务的 TCP/IP 设置中关闭 IPv6（如果版本提供此选项）。**仅本地链路不等于 Off**；如果 UI 没有 Off，可由目标机部署流程对明确服务执行 `networksetup -setv6off '实际服务名'`，记录执行结果。此命令仅供已选择此变更的目标机使用，本轮未执行。
3. 恢复原来 Automatic 用 `networksetup -setv6automatic '实际服务名'`；原来 Link-local only 用 `networksetup -setv6linklocal '实际服务名'`；原来 Manual 必须记录并按原 IPv6 地址、前缀和路由恢复，不能统一改 Automatic。
4. 再读服务设置和实际接口；睡眠/换网/新网络服务、DHCP 变化后重新检查。

系统 DNS 指向局域网路由器时，不能仅依靠 `dns-hijack` 就宣布受控。由目标机按用户选择的架构，通过系统设置增量调整**活动服务**的 DNS，并保留旧值和恢复步骤。不自动把系统 DNS 指向未实际监听的 localhost:53；Mihomo 1053 端口不能直接当作 macOS 系统 DNS 地址填写。

## 浏览器与 WebRTC

普通 Chrome 的安全 DNS、代理和 WebRTC 是独立路径。登录使用的外部浏览器也要查，不能因为 VSCode 后端正确就忽略它。专用浏览器方案应使用独立 profile、经核验的代理与 DNS设置，再测 QUIC/WebRTC 和重启持久化。preview.5 已增加可选的专用 Firefox 启动器，见 [BROWSER_LOGIN.md](BROWSER_LOGIN.md) 和 [使用指南](../archive/使用指南-从Clash到OAuth.md)。不需要安装 WebRTC 拦截扩展；设置仅作用于专用资料，真实 OAuth 和浏览器全部网络路径仍待验收。不将内网/mDNS 候选单独判为公网泄漏，不更改普通浏览器资料。

## 已有证据与来源

新增自动测试检查策略拒绝路径、保留/回退/strict、IPv6 双层开关、应用覆盖漂移、全局 DNS 所有权、部署回滚、DNS UDP/TCP 与有界超时。独立 Mihomo 测试检查生成配置结构；本地模拟解析器验证主成功不访问备用、SERVFAIL 后才启用备用、strict 失败不回退、IPv6 关闭时 AAAA 无结果。测试中将 DoH 传输替换成本地 UDP 以注入确定故障，不代表真实公网 DoH、TUN 或目标机 DNS 已验收。

参考交接包：`references/dns.md`、`references/clash.md`、`references/entrypoints.md`、`references/tested.md` 和完整教程。经验重新实现为 CAC 模块及测试，未直接打包旧 Guard 代码。

官方依据：[Mihomo DNS](https://wiki.metacubex.one/config/dns/)、[TUN DNS hijack](https://wiki.metacubex.one/config/inbound/tun/#dns-hijack)。
