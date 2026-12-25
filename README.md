# CC Care

**把 Claude Code 关进原生 Apple 断网 Linux 容器里：一环境、一账号、一固定出口、一独立设备身份——既防直连和环境串号，又不牺牲本机开发手感。**

[![Platform](https://img.shields.io/badge/macOS-15%2B%20Apple%20Silicon-black?logo=apple)](#系统要求)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js)](#方式二从源码构建)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

CC Care 是一款面向 macOS（Apple Silicon）的开源桌面应用与 CLI 工具（同时在同一仓库包含实验性 Windows 预览壳）。它使用 macOS 原生 `Virtualization.framework` 运行无网卡隔离 Linux 容器，搭配 **Fail-Closed 后台守卫（Guard）** 与**受控宿主机执行桥**，让你在同一台 Mac 上安全、顺畅地使用终端、VSCode、Orca、定制版 Cindy 与专用 Firefox。

---

## 为什么做 CC Care？

使用 Claude Code 时，单纯依赖全局代理或手动 Docker 往往会遇到两难：**要么配置粗糙容易直连/串号/触发风控，要么隔离太死导致本机 `git`、`brew` 和 IDE 难用。**

| 能力维度 | 普通全局代理 / Clash TUN | 手动拼装 Docker | CC Care |
|---|---|---|---|
| **防直连与出口锁定** | 规则漏网、休眠或切网时易静默直连 | 容器易继承宿主路由或直连 | **无网卡 Apple VM + Fail-Closed Guard**，出口国家/链条/静态 IP 任一异常即硬阻断，绝不回退 `DIRECT` |
| **一账号一独立身份** | 多号共用同一 Mac 钥匙串与硬件指纹 | 需手动维护 hostname/MAC/卷 | **一环境一独立 Linux 身份**（主机名 / MAC / `machine-id` / `.credentials.json`），支持一键轮换与彻底清理 |
| **不影响日常上网** | 改系统代理/TUN 容易连带影响日常软件 | 需手工分流 | **不动系统全局代理**，日常浏览器、办公软件与 Clash Party / Verge 照常使用 |
| **本机开发体验** | 原生体验但无隔离 | 缺本机 `brew` / 工具链，IDE 难联调 | **受控宿主机执行桥**，容器内可安全调用本机工作区文件、Homebrew、`git`/worktree 与构建测试 |
| **多客户端生态** | 各自为战，易被后台额度轮询误伤 | 几乎只能用终端 | 一站式支持 **终端 / 专用 VSCode / Orca（一键接入）/ 定制 Cindy / 专用 Firefox** |

---

## 核心架构

```mermaid
flowchart LR
    subgraph Host["macOS 宿主机（不动日常网络与系统应用）"]
        Entry["入口：终端 / 专用 VSCode / Orca / 定制 Cindy"]
        FF["专用 Firefox（独立资料 · 固定 Guard 代理）"]
        Guard["Fail-Closed Guard（出口国家双校验 · 链路监控 · 静态 IP 锁）"]
        Bridge["受控宿主机执行桥（白名单调用 · 自动保护 .git/hooks 与凭据）"]
        Core["内置专用代理核心 Mihomo（固定最终出口 / 两跳专线 / 静态 ISP）"]
    end

    subgraph VM["内置 Apple Virtualization VM（正常启动无网卡 · 零 GPL 虚拟机依赖）"]
        Container["隔离 Linux 容器（独立 hostname / MAC / machine-id / 凭据）"]
        Claude["外部 SHA-256 校验的只读 Linux Claude 二进制"]
        Sidecar["受限 vsock 转发边车（仅允许回环 Guard / Bridge 端口）"]
    end

    Entry -->|"绑定环境启动器"| Container
    Claude --- Container
    Container -->|"仅经由容器内网 + vsock"| Sidecar
    Sidecar -->|"HTTPS CONNECT"| Guard
    Sidecar -->|"MCP 受控文件/命令"| Bridge
    FF -->|"仅经由 Guard"| Guard
    Guard -->|"物理网卡 en* / ppp*（绝不误走 utun*）"| Core
    Core -->|"单一固定最终出口节点"| Net["外部网络"]
```

---

## 核心特性

### 1. 内置 Apple Virtualization 断网容器（零外部虚拟机依赖）
- 直接基于 macOS 原生 `Virtualization.framework`（[macos/VZHelper.swift](macos/VZHelper.swift)），**无需安装 Docker Desktop 或 OrbStack**（同时也支持已有 OrbStack 环境无损迁移）。
- 正常运行模式下虚拟机**不挂载任何网卡（`networkDevices = []`）**，所有受管请求仅通过白名单 `vsock` 隧道交由宿主机 Guard 逐条放行。
- Linux 版 Claude Code 二进制存放在镜像之外，每次启动严格校验 SHA-256 后以只读方式挂载进工作容器，缺失或篡改即拒绝启动。

### 2. Fail-Closed 固定出口与灵活线路
- **零自动切换最终出口、零 `DIRECT` 回退**：出口国家需经双服务商交叉一致核验；支持按节点开启**静态出口 IP 漂移锁定**（仅本地保存 HMAC 摘要，IP 漂移即硬阻断等待人工确认）。
- **多种代理接入方式**：支持订阅链接、主流分享链接、Clash Verge / Clash Party 节点导入，以及 **静态 ISP / 住宅代理快捷添加（直接粘贴 `IP:端口:账号:密码`）**。
- **显式两跳专线**：支持「机场中转池（第一跳可故障转移）→ 固定自建/静态落地节点（最终出口严格锁定）」，出口网卡严格限定为物理/拨号接口（`en*` / `ppp*`），防止静默穿透宿主 TUN。

### 3. 一环境一独立设备身份 & 遥测防护
- 严格遵守 **1 环境 = 1 账号 = 1 固定出口 = 1 独立 Linux 设备身份**。
- 每个环境自动生成自然的 Linux 主机名、本地管理 MAC 地址、随机 `machine-id` 和独立凭据目录；更换账号时支持**一键轮换设备身份**并可选连带清理 `.claude.json` 与登录态。
- 默认关闭非必要遥测与错误上报，并可按环境单独开关 `/usage` 用量查询；接入 Orca 时自动体检并防呆关闭宿主后台 `/api/oauth/usage` 轮询。

### 4. 安全与效率兼得的受控宿主机桥
- 在严格校验的本地客户端（终端、专用 VSCode、Orca 原生 Chat、定制 Cindy）下，容器内的 Claude 可通过受控 MCP 桥安全操作工作区文件并执行本机开发命令（自动补齐 Homebrew 与常见工具链 `PATH`，兼容 `git` 与 linked worktree）。
- 自动拦截系统目录及 `.ssh` / `.aws` / `.kube` / Keychain 等敏感凭据目录；自动只读保护项目内 `.git/hooks`、`.git/config`、`.envrc`、`.vscode/*`、`.claude/settings*`、`.mcp.json` 等宿主机自动执行文件。

---

## 全客户端生态接入

| 客户端 | 接入方式 | 说明 |
|---|---|---|
| **终端 CLI** | App 工作台一键打开，或直接运行 `~/.cac/envs/<env>/bin/claude` | 绑定单一环境；也提供 `~/.cac/bin/claude-active` 自动跟随当前唯一活动环境（0 个或多个活动 Guard 时均 fail-closed 拒绝） |
| **VSCode** | App 工作台一键打开 | 独立 `--user-data-dir` 与 `--extensions-dir`、加固 Electron 网络参数、白名单鉴权 IDE 桥接；**不修改你日常使用的 VSCode** |
| **Orca** | CC Care 内置「实时只读体检 + 一键离线接入」 | 自动安全退出 Orca → 备份配置库 → 关闭宿主额度轮询、绑定 CC Care 启动器、收紧权限 → 重开 Orca；兼容原生 Chat（含内联可视化插件与快速 `--version` 探测）和终端。详见 [Orca 接入指南](docs/deployment/ORCA.md) |
| **Cindy** | 对接公开定制分支 **[Hunter-Ght/cindy](https://github.com/Hunter-Ght/cindy)** | CC Care 的 Cindy 接入基于作者公开维护的 [Hunter-Ght/cindy](https://github.com/Hunter-Ght/cindy) 定制分支（在 `makecindy/cindy` 基础上适配受管环境选择与 fail-closed 启动器）；如需一起定制或改进 Cindy 侧集成，欢迎直接前往该公开仓库提交 PR |
| **专用 Firefox** | App 内一键打开 Claude 网页版，或由容器登录流程自动唤起 | 仅使用 CC Care 托管的独立 Firefox 资料，固定走 Guard 代理并关闭 WebRTC / HTTP3 / 代理直连回退，支持容器 OAuth 回调单次安全桥接 |

---

## 系统要求

- **日常使用（macOS）**：Apple Silicon Mac（M1 及以上），macOS 15 或更新版本。
- **按需安装的本地工具**：如使用对应入口，安装常规版 VSCode、Firefox、Orca 或定制版 [Hunter-Ght/cindy](https://github.com/Hunter-Ght/cindy) 即可。
- **网络节点**：任意可用代理节点（订阅链接、节点分享链接、Clash 配置，或 `IP:端口:账号:密码` 静态代理）。
- **Windows（实验性预览）**：`windows-app/` 与 `windows-native/` 保留在同一主线仓库中，共用 `runtime/` 并通过 `runtime/platform/support.cjs` 严格按平台能力 fail-closed 门禁，欢迎 Windows 开发者一起完善。

---

## 快速开始

### 方式一：下载预编译安装包（推荐）

前往 [GitHub Releases](https://github.com/Hunter-Ght/cc-care/releases) 下载最新的 `CC-Care-<版本>-macOS-arm64.dmg`：

1. 将 `CC Care.app` 拖入「应用程序」文件夹（开源版使用本地 ad-hoc 签名、未经过 Apple 公证，首次打开请在访达中右键 →「打开」）。
2. 按首次设置向导走完三步：**导入/选择节点 → 准备内置 Apple 虚拟机与 Linux Claude → 检查连接**。
3. 在工作台选择项目，直接点击 **终端** / **VSCode** / **Claude 网页版**，或在「Claude 与账号」页一键接入 **Orca**。

### 方式二：从源码构建

需要 **Node.js 22+**、**Xcode Command Line Tools**、**Python 3**，以及 **Go 1.26.8**（首次构建 `cccare-convert` 助手时需要，可用 `CAC_GO` 指定路径）：

```bash
git clone https://github.com/Hunter-Ght/cc-care.git
cd cc-care

# 1. 安装开发依赖并运行语法与单元测试
npm ci --ignore-scripts
npm run check
npm test

# 2. 构建 macOS App（首次构建会自动拉取并按 SHA-256 校验官方 Node 22 与 Mihomo）
bash scripts/build-mac-app.sh

# 3. 校验生成的 App 包完整性与签名
node scripts/verify-mac-bundle.cjs "dist/CC Care.app"

# 4. 可选：打包 DMG（需先安装 scripts/macos-packaging-requirements.txt 到 .build/dmg-tools）
bash scripts/package-mac-app.sh
```

> 提示：如果在运行中的 CC Care 受管终端里跑测试或构建，请先用干净环境（清空 `CAC_*`、`NODE_OPTIONS`、`BUN_OPTIONS` 并使用临时 `CAC_HOME`），详见 [AGENTS.md](AGENTS.md) 与 [scripts/AGENTS.md](scripts/AGENTS.md)。

---

## 欢迎一起共建

CC Care 现已彻底开源，非常欢迎社区开发者一起迭代！无论你是手动开发，还是使用 Claude Code / Codex 等 AI 编程工具协作，仓库都已经为你准备好了完善的护栏：

- **[AGENTS.md](AGENTS.md)**：精炼的核心架构地图与不可妥协的安全隔离红线（提 PR 前强烈建议先读一遍）；
- **1000+ 项自动化回归测试 + GitHub Actions CI**：覆盖 Guard 状态机、容器隔离、宿主机执行桥、Orca 接入、Swift 类型检查与 UI 状态机测试，让你放心地改代码。

**当前特别欢迎的贡献方向：**
- **Windows 桌面端适配与实机验证**：完善 `windows-app/`（Tauri 2）与 `windows-native/` 的实机体验与保护能力；
- **更多 AI 客户端无缝接入**：如 Cursor、OpenCode、Zed 或其他 IDE / Agent 工具的受管启动器与体检适配；
- **SwiftUI 界面与动效打磨**：更直观的引导流程、轻量动效与多语言支持；
- **网络诊断与节点协议**：更多代理导入格式、网络异常恢复场景与端到端测试用例；
- **定制版 Cindy 联动改进**：欢迎同步在 [Hunter-Ght/cindy](https://github.com/Hunter-Ght/cindy) 参与改进。

请阅读 [贡献指南（CONTRIBUTING.md）](CONTRIBUTING.md) 开始你的第一个 PR；如发现可能造成 IP / 凭据泄露的安全漏洞，请先参阅 [安全策略（SECURITY.md）](SECURITY.md) 私下反馈。

---

## 安全边界说明（实话实说）

CC Care 追求的是**可验证的工程边界**，而不是夸大宣传：

- **它保护什么**：在隔离容器后端下，受管 Claude 进程运行在无网卡 Linux 虚拟机中，所有受管网络请求必须经过 Guard 的固定最终出口校验；专用 Firefox 与专用 VSCode 使用独立配置目录与受管代理，互不串号。
- **它不承诺什么**：CC Care 不是全系统防火墙；通过受控宿主机桥在 Mac 上显式执行的本机 Shell 命令仍使用宿主机网络；本地隔离无法控制 Anthropic 服务端策略，也不能撤回历史已被服务端关联的账号记录。
- 详细边界与测试证据见 [docs/README.md](docs/README.md) 中的 `protection/` 与 `verification/` 文档。

---

## 仓库结构

| 目录 / 文件 | 说明 |
|---|---|
| `macos/` | 原生 SwiftUI 桌面应用（`CC Care.app`）、`VZHelper.swift`、`NetworkHelper.swift` 与内置帮助 |
| `runtime/`、`bin/` | Guard 守卫、Apple VM 容器运行时、宿主机执行桥、Orca 接入、专用浏览器/VSCode 与 CLI 入口 |
| `windows-app/`、`windows-native/` | 实验性 Windows 桌面壳（Tauri 2）与 Go 原生助手 |
| `scripts/`、`test/` | 引擎拉取校验、构建打包、App 完整性校验与 1000+ 自动化测试 |
| `vendor/` | 第三方 GPL 代理引擎的固定校验清单与对应源码（二进制由 `scripts/fetch-engines.sh` 按哈希拉取/构建） |
| [docs/](docs/README.md) | 架构设计、安全保护边界、接入部署与验证记录 |
| [AGENTS.md](AGENTS.md) | 面向人类与 AI 贡献者的架构约束与安全红线 |

> 兼容性说明：为保留老用户的已有环境配置、设备身份与后台服务，内部数据目录 `~/.cac`、`CAC_*` 环境变量、`cac` 命令和 `local.cac.desktop` 标识保持稳定不变。

---

## 开源协议与致谢

- 本项目以 **GNU General Public License v3.0（GPL-3.0）** 开源，全文见 [LICENSE](LICENSE)。
- 最初衍生自开源项目 [nmhjklnm/cac](https://github.com/nmhjklnm/cac) 1.5.7（MIT），并移植/借鉴了 [Claude Cage](https://github.com/Lee-xeo/Claude-Cage)（Apache-2.0 / MIT）的设备身份生成与挂载保护规则，使用 [Mihomo](https://github.com/MetaCubeX/mihomo)（GPL-3.0）作为独立子进程代理核心。
- 完整上游来源与第三方组件许可清单见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 和 [UPSTREAM.md](UPSTREAM.md)。
