> 实施状态：下方是最初的设计记录。0.13.0 已实现来源选择、专用出口绑定、覆写脚本生成和旧 Guard 冲突检查。实际操作请看 [isp_2 覆写脚本与迁移说明](isp_2覆写脚本与迁移说明.md)。旧 Guard 迁移仍需核对，不会自动删除旧配置。

# 专用 ISP 与机场共存：接入方案

2026-10-25。本文是下一版的设计，不表示 CC Care 0.12.0 已完成 provider 节点适配。没有修改当前 Clash、订阅、DNS、IPv6 或后台服务。

## 结论

保留机场订阅及其日常分流，另外给 CC Care 选择一个固定的 ISP 节点。把这件事设计成“额外节点来源”，而不是写死某一台电脑的 la_isp 或 isp_2。

原覆写可以继续负责导入 Sub-Store 来源和可选的策略组候选项；Claude 的专用分组、入口和 Guard 检查由 CC Care 统一生成。DNS 单独选择策略，不与导入 ISP 来源捆绑。

## 已确认的 0.12.0 缺口

检查了 runtime/desktop.cjs、guard.cjs、deploy.cjs。目前节点发现和 Guard 路径检查读取 /proxies，专用监听器直接指向 routeRoot 或 expectedNode。桌面没有完整的“provider + 具体节点”选择与生成流程。

用本机 Clash Party 附带的 Mihomo v1.19.32 做了隔离测试：临时 file provider isp_2 内只有一个虚构节点 ISP_NODE_FIXTURE；关闭 TUN、DNS 和健康检查；节点服务器为 127.0.0.1:1。没有使用真实订阅或访问任何外部网站。

结果：

- /providers/proxies 可以看到这个节点。
- /proxies 没有这个具体节点，但包含引用它的手动选择组。
- 当前 Guard 无论直接查该节点，还是沿选择组追踪到该节点，都会停止并报告 Expected route is missing。

因此，只改 provider 的名字不能完成当前版本的迁移。不能用这份测试声称真实 ISP、OAuth 或 TUN 已通过。

## 原脚本的三部分怎么处理

| 原内容 | 新职责 |
| --- | --- |
| proxy-providers.la_isp、Sub-Store 地址、缓存位置 | 对应改为 isp_2；核对这台 Mac 的实际 Sub-Store 地址和端口 |
| 给 AI、Google、YepFast-椰皮加速追加 use | 可保留，也可不添加；这只是增加候选项，不是 Claude 的固定出口 |
| claude-guard-exit、claude-guard-upstream、7898 | 迁移时核对旧服务和依赖，再由 CC Care 接管；不要叠加两套 Guard |
| config.dns、config.ipv6、tun.dns-hijack | 单独预览和迁移；不能在删旧分组时留下仍指向旧组的 DNS |

isp_2 是节点来源标识，不是其中的具体节点名。旧过滤器 ^LA_ISP-1291qp3oh9$ 不能根据 provider 改名就猜出新值。需从当前来源实际加载的节点里选择。

## CC Care 应生成什么

示意配置如下，尚不是能直接粘贴到 0.12.0 使用的完整脚本：

```yaml
proxy-groups:
  - name: cac-work-exit
    type: select
    use: [isp_2]
    filter: '^这里是转义后的实际节点全名$'

listeners:
  - name: cac-work
    type: mixed
    listen: 127.0.0.1
    port: 17899 # 这里只是现有默认值示例，实际由本地配置和冲突检测决定
    udp: false
    proxy: cac-work-exit
```

生成器需要转义节点名中的正则字符，并确认来源和分组实际恰好匹配一个节点。没有节点、多个匹配、同名冲突或出口不符合预期时停止，不选择机场备用节点或 DIRECT。

Guard 要同时理解普通节点与 provider 节点，核对来源、分组实际成员、当前选择、专用入口和连接链。不能把两个接口的节点按名字简单混在一起；不同来源同名时必须阻止含糊的绑定。

普通流量继续进入 Clash 原入口，按机场规则走；受管 Claude 的连接经过 CC Care Guard 和专用入口，固定走 ISP。AI、Google 等日常策略组的选择不会决定这条专用路径。

## DNS 必须单独说明

原脚本的 Object.assign(config.dns, ...) 修改 Clash 全局 DNS，并不是 Claude 独享的 DNS。即使其他应用的数据连接仍走机场，它们的 DNS 也可能走 ISP。因此不能把“其他流量照常走机场”说成“其他网络行为完全不变”。

原脚本保留了 DIRECT 国内 DNS fallback 和用于节点域名的 DIRECT 解析。它不是严格禁止直连 DNS 的方案；fallback 还受过滤规则影响，不能简单理解成只有主 DNS 超时才使用的备用开关。

建议界面明确区分：

1. 保留当前 Clash DNS：仅接入专用出口，不顺便改动整套日常解析策略；仍要分别检查受管连接、浏览器与系统的 DNS 路径。
2. 整个 Clash 的 DNS 经 ISP：明确展示影响范围，并选择是否允许直连备用。严格模式禁止业务 DNS 直连回退，但节点域名的初始解析仍需单独说明和核对。

第一项不能显示为“整机防 DNS 泄露已通过”；第二项也必须说明 ISP 故障可能影响其他应用的解析。不要仅为一个方便按钮就静默覆盖机场已有 nameserver-policy 或 fake-ip-filter。

## 用户操作应缩短为这些步骤

1. 选择正在用的 Clash 客户端。
2. 选择节点来源：已有普通节点／已有 provider／添加额外订阅或 Sub-Store 来源。
3. 在 isp_2 中选择实际节点，确认预期出口国家。
4. 单独选择 DNS 策略，预览新旧修改和备份。
5. 应用后按明确指引到 Clash 重载，再返回检查。

来源名、缓存路径、精确过滤器、端口和脚本管理块由程序维护。Sub-Store 来源地址仍是用户本机的实际地址，不能固定假设所有 Mac 都使用 38324。已有来源可直接复用；没有 Sub-Store 的人也可使用普通订阅或本地来源，不强制安装一整套 Sub-Store。

## 迁移顺序

先备份旧脚本和实际关联记录，识别旧 Guard 服务、7898 入口及 DNS 对旧组的引用。关闭旧专用会话，停止确认归属的旧 Guard；只迁移用户核对过的部分，保留机场订阅、规则、其他覆写、账号及设备身份。

新增 CC Care 管理块后，确保旧 DNS 引用已同步处理，再让用户重载并检查。恢复需要对应的顺序和冲突检测，不能恢复出一个 DNS 仍引用已删除分组的半成品。

原覆写的用户内容和 CC Care 管理块应有明确边界。重新部署只更新自己的块，不替换整个 main；检测到外部修改先重做预览。多个关联覆写时还需核对实际执行顺序，不凭文件名猜测。

## 实施优先级

先补 provider 发现、精确选择、专用分组生成和 Guard 核验，完成静态与隔离核心回归，再补 UI 的额外来源入口及旧 Guard 迁移预览。随后做 DNS 范围选择和恢复联动。最后才在用户指定的实际节点上验收出口；真实 Claude 请求另行授权和验收。

## 参考

- Mihomo provider 配置：https://wiki.metacubex.one/config/proxy-providers/
- Mihomo 入站配置：https://wiki.metacubex.one/config/inbound/
- Mihomo DNS 配置：https://wiki.metacubex.one/config/dns/
- 普通节点 API：https://github.com/MetaCubeX/mihomo/blob/Meta/hub/route/proxies.go
- Provider API：https://github.com/MetaCubeX/mihomo/blob/Meta/hub/route/provider.go
