# Claude Code 新版（2.1.340+ / Opus 5.6）适配方案

调研日期：2026-12-21。证据来自本机对官方发布的下载与实测，未改动任何环境。

## 一、实测事实

| 版本 | Bun | CC Care 隐私预加载 | 程序代码是否明文可读 | 认识 Opus 5.6 |
|---|---|---|---|---|
| 2.1.321（当前内置） | 1.4.4 | 生效 | 是 | 否 |
| 2.1.330 | 1.4.4 | 生效 | 是 | 否 |
| 2.1.340 | 1.4.6 | **不生效** | 否 | 否 |
| 2.1.352（稳定通道） | 1.5.0 | 不生效 | 否（新打包格式） | 否 |
| 2.1.354（最新） | 1.5.0 | 不生效 | 否 | **是** |

- 测法：`BUN_OPTIONS=--preload=<脚本>` / `NODE_OPTIONS`，运行 `claude mcp list`。2.1.340 起各种写法都不再加载；`BUN_BE_BUN` 也失效。所有文件的 SHA256 都与官方清单一致，签名 Team ID 仍为 Q6L2SF6YDW（hardened runtime，没有 allow-dyld-environment-variables，DYLD 注入同样不可行）。
- 钥匙串命名没变：用假的 `security` 观察，2.1.321 与 2.1.354 读取的都是 `Claude Code-credentials-<hash>` 和 `Claude Code-<hash>`。
- 2.1.354 插件入口改为 `start.js`：它用 V8 代码缓存加载 `extension.js`，并会往插件目录里写 `extension.<electron>-<node>-<arch>.compiled`。
- 新插件新用到约 40 个 VSCode 接口（含 `extensions.installExtension`），9 个新设置（都是界面类），面板新增 `monaco.js`、`diagram.js`、`math.js`、`newLook.css`。官方面板自己加了删除 RTCPeerConnection 的脚本。
- 新程序把字符串首尾相连打包，按文字扫描得到的环境变量名和设置文件名都是乱码。现有应用内审核的静态比对（钥匙串、设置来源、外部程序、环境变量）对新程序已不可靠。

## 二、预加载失效会丢失什么

预加载（privacy-hook）在 Claude 进程内替换这些：`os.hostname`、`os.networkInterfaces`（网卡/局域网 IP/MAC）、`os.userInfo`、读取机器 ID 文件、`Bun.file`、child_process 包装（设备命令改道），区域 Intl 适配，进程内遥测拦截，账号观察器加载顺序，浏览器转交钩子。

不依赖预加载、新版仍然有效的：
- Guard 网络保护（固定出口、国家、链路、完整性检查），以及 Guard 层的遥测目的地拦截。
- 账号与配置隔离（CLAUDE_CONFIG_DIR / CLAUDE_SECURESTORAGE_CONFIG_DIR / USER 固定）、钥匙串命名空间。
- 区域的 TZ / LANG / LC_ALL 环境变量（Intl 细节需要动态验证）。
- PATH 设备命令替身（ioreg、hostname、sysctl……；只在 Claude 用裸命令名调用时生效）。
- `BROWSER` 浏览器转交（需验证新版仍遵守，并用 Seatbelt 禁止 `/usr/bin/open`，防止退回默认浏览器）。
- 控制器访问拒绝的 Seatbelt 沙箱、遥测环境变量开关。
- CLI 容器隔离（Linux 容器）本来就不靠预加载，设备信息由容器隔离。

不可行、拒绝的方案：重签或修改官方程序再注入（破坏 Anthropic 签名这个信任根，违反“不改官方程序”的规则）；从程序里抽出 JS 用自带 Bun 运行（代码已不是明文，而且等于改官方程序）。

### 设备信息在 Claude 里的实际用途（读自 2.1.330，最后一个明文可读的版本）

- `os.hostname()`、`ioreg … IOPlatformUUID`（以裸命令名调用，PATH 替身能接住）、machine-id、`os.userInfo().username`：主要在 OpenTelemetry 资源检测里（host.name / host.id / process.owner），只在启用 OTEL 遥测时上报。CC Care 用环境变量关闭了它（OTEL_SDK_DISABLED、各导出器设为 none），不依赖预加载。
- 主机名还会写进本地的各种“同意记录”文件（不上传），并用主机名前缀给本机起设备名（`dev-…`，用于远程或设备连接类功能，使用这些功能时可能上传）。
- `os.networkInterfaces()` 的 MAC 只用来判断是不是在谷歌云上（本地判断）。
- 普通对话请求里没有看到这些字段。用户名本来就会通过项目路径（/Users/<名字>）进入系统提示，新旧版本一样挡不住。

预加载失效后真正少掉的：进程内拦截 `api.anthropic.com/api/event_logging`（和对话 API 同一个域名，Guard 只看得到域名、看不到路径），之后只能依靠官方的 DISABLE_TELEMETRY 开关；同时也无法再从代码确认上述用途在新版里没有变化，新增的遥测目的地也无法靠扫描发现。

因此新版档第一期就要带上：Seatbelt 拒绝式加固（禁止直接执行 /usr/sbin/ioreg、system_profiler 等真实路径，只能走替身；研究拒绝 kern.uuid、硬件序列号等 sysctl 读取），用测试账号观察新版实际连接的域名，远程或设备连接类功能默认关闭。

## 三、推荐架构：按程序“代际”分两档保护

在 `program-catalog` 里给每个版本标注能力，而不是只给一个版本号：

```
classic（≤2.1.330）：preload: true,  plainSource: true  → 完整设备信息保护（现状）
sealed （≥2.1.340）：preload: false, plainSource: false → 网络与账号保护
```

所有判断都读能力，不再用 `privacy.mode === 'verified'` 一刀切：
- `privacy.cjs`：classic 走现有的 `verified`；sealed 新增一种 attestation（`sealed`），明确断言预加载**不会**生效（以免误以为在保护），并动态验证：钥匙串命名（假 security）、PATH 设备命令替身、BROWSER 转交、只写自己的配置目录（离线文件验证）、TZ/LANG 生效。
- 依赖设备保护的地方（如 `inspect`、启动门槛）按能力放行；界面明确标出这个环境是哪一档。
- 老环境不会被自动换档：App 更新不切换程序版本（现有规则），换档走现有的“程序版本切换”预览，需要停止专用窗口，并可以回退。

### 各模块改动

1. `vscode.cjs`：`auditSource` 接受入口 `./start.js`。专用副本继续把 main 改成 `cac-entry.cjs`，由 `vscode-host` 直接加载 `extension.js`（哈希固定）。**`start.js` 永远不执行**，否则它会往密封目录写缓存文件，完整性检查会拒绝；新文件由 treeHash 覆盖。代价是没有代码缓存，启动会慢一些，需要实测。不自己做 V8 缓存（V8 不校验缓存内容，等于多一个代码注入点）。
2. `vscode-facade.cjs`：拦截 `extensions.installExtension`（专用 VSCode 不能装别的插件），逐个审核其余新接口（`env.asExternalUri`、终端事件、`workspace.updateWorkspaceFolders` 等）。
3. `auth-policy.cjs`：继承的 `CLAUDE_*` 变量从“已知风险名单剥离”改为“默认剥离，只放行白名单”。新程序没法再靠扫描发现新变量，这样以后的版本也安全。
4. `launch.cjs` 的 Seatbelt（sealed 档）：禁止执行 `/usr/bin/open`、`osascript`，堵住“预加载没了、改用默认浏览器”的退路。第二阶段研究用 `sysctl-read`、`iokit-open` 之类的拒绝规则替代部分改写（只能拒绝、不能伪装，要验证不会让 Claude 崩溃）。
5. `program-review.cjs`：对不能明文读取的程序，用动态检查替代静态比对（钥匙串用假 security；环境变量交给第 3 条的默认剥离）。第一版先不开放 sealed 程序的应用内审核，新版本只通过 CC Care 发版内置。
6. `environment-credentials.cjs` / `accountVersions`：动态确认命名一致后加入新版本。
7. `strict-container`：Linux 镜像固定到同一版本。
8. 界面：在程序版本页分成“完整设备保护（经典）”和“网络与账号保护（新版，支持最新模型）”两档。切到新档前确认说明会少保护什么；需要完整设备隔离的，提示改用 CLI 容器隔离。

### 老用户

- 2.1.304 / 2.1.314 / 2.1.321 继续完整支持，原来的环境什么都不变。
- 可选：把经典档推荐版本升到最后一个支持预加载的版本（2.1.331–2.1.339 之间，需要二分查找后审核）。
- 可选桥接：2.1.321 支持 `ANTHROPIC_DEFAULT_OPUS_MODEL`。CC Care 可以按环境注入，让老程序的 “opus” 指向 `claude-opus-5-6`。需要用真实账号验证可用性、上下文和思考设置，没验证前不要宣传。

### 修订（同日）：沙箱补不了主机名和 MAC，新版档改为“隔离后端”

Seatbelt 只能允许或拒绝，不能返回假值：
- UUID：可以。Claude 通过 `ioreg` 命令读取，替身返回假值，同时禁止直接执行 /usr/sbin/ioreg。
- 主机名：不行。gethostname 读的是内核，拒绝会出错，也伪造不了。
- 网卡 MAC：不行。来自 getifaddrs，拒绝会影响联网，也伪造不了。

参考 Claude Cage（github.com/Lee-xeo/Claude-Cage，MIT，0.2.8）：它在 Mac 上用 Lima 加 Apple Virtualization 跑一台 Debian 虚拟机，Claude Code 的 Linux 版装在里面（npm 最新版，不逐版本审核）。主机名（真实型号库加随机后缀）、UUID、MAC、machine-id 都是这台虚拟机自己的，可以一键换机轮换。浏览器、编辑器、终端都在虚拟机里，用的是它自己的工作台，不用 Mac 上的 VSCode。

结论：只有虚拟化能真正解决新版 Claude 的设备指纹问题，而且不依赖 Claude 的内部实现，以后的版本也能用。CC Care 吸收这个思路，不整体迁移：
- 经典档（≤2.1.330）不变。
- 新版档 = 隔离后端：每个环境一个 Linux 容器或虚拟机，运行 Linux 版 Claude Code，有独立的主机名、MAC、machine-id 和 UUID；Guard 仍是唯一出口（沿用现有 egress 设计）。
- 运行时：先复用现有的 CLI 容器隔离（OrbStack/Docker，已经按环境设置主机名和 MAC），再内置 Apple Virtualization，免去另外安装。
- VSCode 面板：插件继续跑在 Mac 的 VSCode 里（运行在 VSCode 的 Node 中，现有门面和钩子对它仍然有效）；CC Care 的 wrapper 改为在隔离机里启动 Linux 版 Claude，项目挂载到相同路径。最大的未知数是插件与 CLI 之间的 IDE 本机连接，需要先做原型。
- 可以借用 Cage 的现成成果（保留 MIT 版权声明）：主机名型号库、一键换机和身份轮换、身份检查项。

## 四、分阶段

1. 核心 preview.89：双档基础架构、VSCode 入口适配、接口拦截、变量默认剥离、Seatbelt 禁止默认浏览器和直接读取设备信息的命令、新版实际连接域名的观察、内置 2.1.354（或之后的稳定版）作为 sealed 档。经典档不变。全部验证器（含真实 VSCode 面板）在普通终端跑通。
2. 之后：sysctl / IOKit 级别的拒绝规则（需验证不让 Claude 崩溃）；sealed 程序的应用内动态审核；经典档最后一版的二分与审核。

## 五、需要产品决定的

1. 是否接受新档“设备信息不再伪装”的保护边界（不接受就只能停在经典档，用不了新模型）。
2. 新建环境默认用哪一档。
3. 是否做老程序的 Opus 5.6 桥接。
