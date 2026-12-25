# 借鉴 Claude Cage 的学习方案（交给执行者落地）

日期：2026-12-21。对照对象：Claude Cage 0.2.8，仓库 github.com/Lee-xeo/Claude-Cage，
commit `1e67196ade5c015f10bd75ecf5ded556dbeee9cd`（下文 Cage 路径都相对这个仓库）。
CC Care 现状以本仓库 `AGENTS.md` 和分支 `feat/strict-container-backend` 为准，先读
`docs/容器后端设计.md`。

## 〇、给执行者的规则（必须遵守）

1. **先读 `AGENTS.md`**。里面每一条都是用户做过的决定或事故教训，和本方案冲突时以 AGENTS.md 为准，
   并在交付说明里指出冲突，不要自行改规则。
2. **身份层永远失败即关闭**：最终出口节点、国家、区域、账号、设备身份不自动更换、不回退直连、
   不因检测失败就放行。本方案里所有“自动”都只发生在中转层或显示层。
3. **许可证**：Cage 根目录是 MIT（Copyright Sylvain Zimmer / Claude Cage contributors），
   `shared/guestidentity` 是 Apache-2.0，`internal/exitpolicy/data` 的网段库是 MIT（Yifan Gao）。
   可以移植思路和数据，但要在 `THIRD_PARTY_NOTICES.md` 写明来源、commit 和许可证，并把许可证全文随文件
   一起放进来（参照已有的 `runtime/guest-identity/`）。**不得复制任何 GPL 代码**（Mihomo、Lima 以外的 GPL
   部分），Mihomo 只作为独立程序使用。
4. 不新增“本机暴露检查”页面、按钮或命令（用户明确排除过）。容器自检只能扩展已有的 `strict-container.selfTest`。
5. 不给容器运行环境加版本门槛（用户要求严格模式重实用）。
6. 每一项都要有单元测试；涉及真机的（OrbStack、真实 Guard、真实登录）在交付说明里单独写“已验证 / 未验证”，
   不能用模拟测试冒充真机验收。测试按 AGENTS.md 的方式在干净环境里跑（`env -i`、新的 CAC_HOME）。
7. 不提交到 main、不发布。每个工作包一个分支或一个提交，说明写清改了什么、怎么验证的。

## 一、总体判断

Cage 和 CC Care 的目标一样（安全地用 Claude，少被关联），路线不同：
- Cage：一台轻量 Debian 虚拟机装下一切（Claude Code、Claude Desktop、Firefox、编辑器、终端），
  Mac 只负责显示；网络在虚拟机外面统一接管。
- CC Care：Mac 原生工作流（用户自己的终端、VSCode、Cindy），每个环境独立账号、独立出口，Guard 逐请求把关。

所以要学的是 Cage 在**隔离细节、网络中转、检查与诊断**上的打磨，不学它“把整个工作台搬进虚拟机”
和“一个环境多个账号”的产品形态。

## 二、要学的（按优先级）

### P0：容器后端上线前必须补的安全细节

**P0-1 共享项目里“会被 Mac 自动执行”的文件保护**
- Cage：`internal/guard/guard.go` 的 `Defaults` 列出约 50 个会被本机程序自动执行或读取命令的文件
  （.envrc、.vscode/tasks.json|settings.json|launch.json|mcp.json、.devcontainer、.idea/runConfigurations、
  .claude/settings*.json、.mcp.json、.cursor/*、.codex/config.toml、.gemini/settings.json、pre-commit/
  lefthook/husky/.githooks、mise、.yarnrc.yml、.pnpmfile.cjs、.npmrc、.cargo/config*、.lfsconfig），
  虚拟机写这些文件前弹窗询问。`internal/mounts/safety.go` 不允许把 `.git`、`.hg` 本身或裸仓库作为可写共享。
- 为什么必须：容器后端把项目可写挂进容器。容器里的 Claude 只要写一个 `.git/hooks/post-checkout`
  或 `.envrc`，用户下次在 Mac 上 git checkout 或进入目录时就会在 Mac 上执行，相当于逃出容器。
- CC Care 要做：
  1. 项目里存在 `.git` 时，额外把 `.git/hooks` 和 `.git/config` 只读覆盖挂载（docker 允许在可写挂载里再挂只读子路径）。
     `.git` 其余部分保持可写，保证 commit 能用。worktree 的 `.git` 是文件时，解析它指向的 gitdir，同样处理。
  2. 移植 Cage 的清单作为 `runtime/host-exec-files.cjs`：会话开始前记录这些路径的存在与哈希，会话结束后比较；
     有新增或变化时，在 App 和 `cac` 输出里明确提示“容器修改了会在 Mac 上自动运行的文件”，列出路径，
     并提供查看差异。Docker 无法逐次询问写入，所以 CC Care 用“只读覆盖 + 事后提示”代替弹窗。
     已存在的清单文件可以直接只读覆盖挂载（用户可在设置里关掉某一项）。
  3. 复用现有 `git-guard.cjs` 的解析能力检查 `core.hooksPath` 等执行入口。
- 验收：单测覆盖清单匹配、worktree、只读覆盖参数通过 `assertWorkload`；OrbStack 真机上确认容器内写 `.git/hooks/x` 失败、
  `git commit` 成功。

**P0-2 容器内的用户名和资料目录不要用固定的 `claude`**
- Cage：`internal/guestprofile/profile.go` 为每个环境随机生成自然的 Linux 账户名（常见名字加两位数字，如 `alex73`），
  主目录 `/home/<账户>`，保留名单排除系统账户。
- CC Care 现状：`runtime/strict/Dockerfile` 固定 `useradd -u 1000 claude`，`/home/claude`。用户名会出现在进程属主、
  shell 提示、OpenTelemetry 资源字段，是所有 CC Care 用户共用的指纹。
- 要做：镜像里不建固定用户；workload 启动时以 `--user 1000:1000` 运行，并通过只读挂载的 `/etc/passwd`、`/etc/group`
  片段（每环境生成，放在 `envs/<n>/strict/`）提供随机用户名和主目录。名字生成并入 `guest-identity.cjs`，
  同样只生成一次、随身份轮换。数据卷挂到 `/home/<账户>`。
- 同时研究：`CLAUDE_CONFIG_DIR` 目前是 Mac 上的真实路径（含 Mac 用户名和 `.cac/envs/env-…`）。Cindy 读取会话记录只依赖
  工作目录，不依赖资料目录在容器里的位置，所以可以把资料目录挂到容器里的 `/home/<账户>/.claude`。先验证 Cindy 的会话记录、
  VSCode 面板历史在这种挂载下仍能读到，再改。

**P0-3 容器后端的登录转交**
- Cage：登录在虚拟机里的 Firefox 完成，所以 Claude 的 localhost 回调能连上；文档专门写了“复制到本机浏览器会连不到
  localhost”和“粘贴授权码”的备用流程（`docs/guide/troubleshooting.md` 的“网页登录成功，Claude Code 还在等待”）。
- CC Care 现状：专用 Firefox 在 Mac 上，容器内 Claude 监听的回调端口 Mac 访问不到。
- 要做（选一种，推荐 a）：
  a. 走官方“手动粘贴授权码”流程：容器终端里 `/login` 给出链接，CC Care 识别链接后用专用 Firefox 打开（复用
     browser-broker 的校验与区域门槛），用户把页面上的授权码粘回终端。界面给清楚的引导。
  b. 回调转发：登录期间在 egress 网络上临时转发一个回调端口到 Mac。复杂，且要证明不会成为额外出口，暂不做。
- 不在容器里装 Firefox（见“不学”）。

### P1：网络与中转（用户点名要学）

**P1-1 中转池：中转可以多选并自动切换，最终出口始终固定**
- Cage：`docs/guide/network.md` 的“通过中转连接住宅出口”。非出口的每一跳可选 1 个节点、多个节点（上限 300）或整份订阅，
  模式为“断线顺延”（有优先顺序）或“最低延迟”；最终出口锁定单个节点，对外 IP 不变；组内全部不可用时网络关闭，不直连回退；
  订阅更新删掉部分中转节点时自动清理，全部删掉或出口被删时拒绝更新并保留原配置；界面实时标出当前生效的中转节点。
- CC Care 现状：两跳、中转单个节点；0.36.23 有“中转刷新/自动跟随”。AGENTS.md 写着隐藏链路、多跳、故障切换不支持——
  **这一项需要用户确认后才能做**（用户已表示想学，但规则要正式改）。
- 要做：中转一跳生成 Mihomo `fallback`/`url-test` 组（只用于中转），最终出口仍是单节点 selector；Guard 的链路证据改为“中转属于
  已审核的池 + 最终出口固定”。预览列出池内全部节点，计划绑定每个节点的来源哈希。
- 验收：本地两跳线测（现有 wire 测试框架）证明切换中转时最终出口 IP 不变、全部中转断开时 Guard 拒绝。

**P1-2 节点连接失败的分步错误码**
- Cage：`docs/guide/network.md` 的“节点连不上时提示里的代码”，从核心日志归纳出约 25 个代码：
  `node.bind.*`（网卡）、`node.resolve.*`（域名解析）、`node.connect.*`（拒绝/超时/不可达/重置）、
  `node.handshake.*`（reality、ech、certificate、not-tls、rejected、http-302、timeout、closed、tls、host-key）、
  `node.forward.closed`（接受连接但不转发，推断得出）。两跳时说明是中转还是出口。
- CC Care 现状：有 `CC_ENGINE_OUTER_UNREACHABLE`、证书失败记录、source-dns 诊断，但没有统一的分步代码表。
- 要做：`runtime/node-diagnose.cjs` 读取私有核心日志（只取固定模式，不保存原文、不含地址和凭据），输出代码和建议；界面和
  `desktop ready` 失败信息使用同一张表。代码文本写进帮助文档。

**P1-3 订阅导入的细节**
- 跳过订阅里的“信息占位节点”（剩余流量、到期时间等，地址 `8.8.8.8:8`），在导入结果里标为“订阅信息占位节点”。
- 顶层 `hosts` 里匹配节点服务器的映射只用于该来源的节点解析（Clash 里快、导入后超时的常见原因）。
- 旧字段 `ws-path`、`ws-headers` 转换为 `ws-opts`；VLESS/VMess 的 `uid` 写法补成 `uuid`（已有 `uuid` 时不改）。
- 本地客户端自动发现扩展：Clash Neo、Nyanpasu、FlClash、ClashX Meta、Surge（`[Proxy]`、本地 `#!include`、
  `underlying-proxy` 转代理链）、Quantumult X（VLESS WS/WSS）。加密私有格式只标出“不能直接导入”和原因，不解密。
- SSH 节点（自己的 VPS 直接当出口，`type: ssh`，私钥必须内联，建议固定 `host-key`）：核对 node-policy 和 node-schema 是否
  已允许；允许时在界面上提供“手动 SSH 节点”。
- 参考 Cage `internal/proxyimport/`（只看思路，Cage 是 Go，CC Care 用自己的 JS 实现）。

**P1-4 出口 IP 检测与地理位置的多服务回退**
- Cage：出口 IP 依次查 icanhazip、checkip.amazonaws、akamai、1.1.1.1/cdn-cgi/trace、ipify、geojs，前一个失败立刻换下一个；
  位置依次查 ipwho.is、IP.SB、ipwhois.app、GeoJS、ipapi.co，可选 ipinfo.io、IP2Location.io；不同来源国家不一致时列出两次结果。
- CC Care 现状：Guard 出口探测有 1 个后备（1.1.1.1 trace）。
- 要做：扩展后备列表（全部经本环境 Guard、验证 TLS、`tls-trust` 统一信任），记录每个服务的耗时与失败类别（固定标识，
  不存 IP 原文）。**错误国家仍是证据，绝不触发换服务重试**（AGENTS.md 0.32.6）。

**P1-5 中国大陆出口网段库（额外一层）**
- Cage：`internal/exitpolicy/`，内嵌 6204 条大陆 IPv4 网段（MIT），命中即拒绝，静态 IP 和“不限地区”都不能豁免。
- CC Care 已经要求出口国家等于预期国家，比它严格；网段库作为地理服务出错时的额外保险：命中大陆网段直接拒绝，
  即使地理服务说是别的国家。网段库带来源和哈希，随版本更新。

**P1-6 按节点记住的“IP 变化规则”**
- Cage：每个最终出口节点保存自己的基准：静态 IP，或动态 IP 允许同城/同州省/同国家/不限；切换节点自动恢复该节点的规则；
  同一节点意外换 IP 时暂停外网，需用户确认。
- CC Care 现状：国家固定、48 小时出口变化提示（不拦截）。
- 要做：可选的“静态 IP”模式（默认关闭）：开启后该环境出口 IP 变化即 Guard 拒绝并提示确认，确认后更新基准；
  只保存 HMAC 后的 IP（沿用 exit-history 的私钥），界面只显示打码 IP。

**P1-7 失败后的复检节奏**
- Cage：自动完整复检 15 秒后首次尝试，之后 30/60/120/240 秒，再之后每 300 秒；状态栏显示剩余等待时间或原因；
  人为暂停不自动恢复。
- CC Care 现状：0.28 有安全恢复，但用户看不到“下一次复检在什么时候、为什么在等”。要做：统一退避表，live-status 带上
  `nextRecheckAt` 和等待原因，界面显示。

### P2：容器与身份的完善

**P2-1 一键换机**
- Cage：快速换机（保留系统盘与账户，轮换主机名、UUID、MAC、machine-id、SSH 主机密钥等，可勾选清理浏览器资料、
  Claude 资料、编辑器状态）和彻底换新机（从基础镜像重建）；先建新、验证就绪、再删旧，失败回滚；换机后建议换出口节点。
- CC Care：已有 `cac strict identity --rotate`。要做：界面入口；可选同时清理容器数据卷；换机说明里提醒“同一个账号在新设备上
  登录仍会被关联，换机适合配合换账号和换出口”。

**P2-2 容器自检项补充**（只扩展已有 selfTest，不做新页面）
- Cage 的关键检查：DNS 解析器只指向环境内部；到公共 DNS 的 UDP/53、TCP/53、DoT/853 直连不通；全局 IPv6 地址为零；
  链路本地元数据地址（169.254.169.254）不通；Mac 上已配置的代理端口不通。缺少探针结果显示“未知”，不算通过。
- 把这些加入 `SELFTEST_SCRIPT` 的固定 CHECK 列表（遵守 0.35 的写法限制：不用 `${`、不依赖额外软件包）。

**P2-3 诊断包**
- Cage：`internal/diagnostics/` 导出时只接受固定名称的文件和显式的元数据，宿主与客机用同一套脱敏规则，
  包含分阶段日志、最近一次安全报告和清单文件。
- CC Care：已有脱敏诊断。对照补齐：分阶段时间线（操作锁等待、网卡查询、出口检测、续期、恢复等待）、固定服务标识。

**P2-4 小而值得做的可靠性细节**
- 原子替换后同步目录（`internal/durable/`）：CC Care 的 `cfg.atomic` / `io.write` 补 `fsync` 文件和所在目录，防断电丢配置。
- Agent 工作时阻止 Mac 睡眠（`internal/keepawake/`）：有容器会话或 Cindy 任务在跑时用 `caffeinate -i` 风格的断言阻止空闲睡眠，
  电池低于 20% 时放开。默认关闭，设置里开启。

### P3：以后再做

**P3-1 内置虚拟机（容器后端第三期）**：Cage 用 Lima + Apple Virtualization（`internal/limaembed`、`internal/vm`），
免装 OrbStack、Debian 内核（没有 `orbstack` 版本串）。Lima 是 Apache-2.0，可以随附；做之前单独出方案，包括镜像来源校验、
磁盘位置、资源设置和与现有 egress/Guard 的对接。

**P3-2 容器网络改为“只交换以太网帧”**：Cage 的容器模式（`internal/containerenv/network.go`）不给容器任何网卡，
宿主用 gvisor 网络栈处理帧，UDP/DNS/IPv6 都在宿主侧裁决。比 CC Care 的 egress 容器更彻底，但工作量大，
待 P3-1 时一并评估。

**P3-3 Claude 额度显示**：Cage 通过环境内官方 Claude Code 查询五小时、七天额度，默认打开账号页时查询，可改为仅手动。
CC Care 可在账号页只读显示（沿用 0.32.3 后台账号读取的节流规则），不做自动换号。

## 三、不学的（以及原因）

| Cage 的做法 | 不学的原因 |
|---|---|
| 一个环境里放多个 Claude 账号、按额度自动分配、额度用尽自动换号接续同一会话 | 与 CC Care“一个环境一个账号一个出口”的隔离原则相反，多个账号共用一台设备和一个出口最容易被关联 |
| 所有账号共用一条出口 | 同上 |
| 把 Firefox、编辑器（code-server）、Claude Desktop、noVNC 远程画面全部搬进虚拟机 | CC Care 的核心是用户自己的终端、VSCode 和 Cindy；整套工作台重做成本极高，也会失去 Cindy 接入 |
| 手机配对、远程浏览器、自建中继、Tailscale 私网 | 不在 CC Care 范围内，并且每一项都会新增入口和攻击面 |
| SSH 部署到云端 VPS 当工作环境 | 范围外 |
| 插件市场（MCP + 页面扩展）、主机能力插件 | Cindy 已承担这部分；CC Care 不做第二个插件平台 |
| 手动选择 VPN 隧道（utun）作为节点出口网卡 | CC Care 规定出口网卡只能是 en/ppp；本机常开 Clash TUN，选 utun 会让流量混进日常代理，无法证明路径（见 0.36.15 事故） |
| 代理链里出口也能用组、整份订阅做出口 | 最终出口必须单节点固定，Cage 自己也是这样，CC Care 维持 |
| 公共 DNS 备用（失败时发给 Google DNS） | 默认关闭，等于把查询给第二家服务商；CC Care 不加 |
| 安装与下载的“curl 最高 TLS 1.2 兼容模式” | 针对它在虚拟机里下载工具链的问题，CC Care 没有这条路径 |
| 浏览器内的 Cookie 编辑、密码保险箱、收藏管理 | 专用 Firefox 只用于登录与官网，不做通用浏览器管理 |
| 上传附件的元数据清理 | CC Care 不经手附件 |
| Windows 的 NTLM 泄露文件清单（.lnk、.url、desktop.ini 等） | 只在 Windows 版做容器后端时再引入（届时直接加入 P0-1 的清单） |
| 多语言 README 和官网文档体系 | 非技术项 |

## 四、需要用户确认的决定

1. P1-1 中转池是否正式放开（要改 AGENTS.md 中“多跳与故障切换不支持”的规则，仅限中转层）。
2. P1-6“静态 IP”模式做成可选（默认关）还是新环境默认开。
3. P0-3 登录先用“粘贴授权码”，是否接受。
4. 新建环境默认运行位置改为容器的时间点（建议：第二期界面和纯容器环境完成、并有一位用户真机验收后）。

## 五、建议的落地顺序

1. P0-1、P0-2、P0-3（容器后端可交付的前提）。
2. P1-2、P1-4、P1-7（诊断与稳定性，改动小、收益大）。
3. P1-3、P1-5。
4. 用户确认后做 P1-1、P1-6。
5. P2 各项。
6. P3 单独立项。

每个工作包交付：改动文件清单、测试命令与结果、真机已验证 / 未验证、对 AGENTS.md 的增补（写在对应版本节下）。
