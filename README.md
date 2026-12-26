<div align="center">

<img src="docs/images/hero-banner.png" alt="CC Care — 把 Claude Code 关进原生 Apple 断网容器" width="100%" />

<br/>

[![Latest Release](https://img.shields.io/github/v/release/Hunter-Ght/cc-care?label=%E6%9C%80%E6%96%B0%E5%8F%91%E8%A1%8C&color=0F6E66&style=flat-square)](https://github.com/Hunter-Ght/cc-care/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/Hunter-Ght/cc-care/total?label=%E4%B8%8B%E8%BD%BD%E9%87%8F&color=2463B5&style=flat-square)](https://github.com/Hunter-Ght/cc-care/releases)
[![Platform](https://img.shields.io/badge/macOS-15%2B%20Apple%20Silicon-16181D?logo=apple&style=flat-square)](#系统要求)
[![CI](https://img.shields.io/github/actions/workflow/status/Hunter-Ght/cc-care/ci.yml?branch=main&label=CI&style=flat-square)](https://github.com/Hunter-Ght/cc-care/actions/workflows/ci.yml)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-0F6E66?style=flat-square)](LICENSE)
[![PRs Welcome](https://img.shields.io/badge/PRs-Welcome-10B981?style=flat-square)](CONTRIBUTING.md)

<p>
  <a href="https://github.com/Hunter-Ght/cc-care/releases/latest"><b>⬇️ 下载最新 macOS 安装包</b></a>
  &nbsp;·&nbsp;
  <a href="#界面一览">界面一览</a>
  &nbsp;·&nbsp;
  <a href="#核心特性">核心特性</a>
  &nbsp;·&nbsp;
  <a href="#核心隔离架构">隔离架构</a>
  &nbsp;·&nbsp;
  <a href="#多环境隔离与全客户端生态">客户端生态</a>
  &nbsp;·&nbsp;
  <a href="#快速开始">快速上手</a>
  &nbsp;·&nbsp;
  <a href="#欢迎一起共建">参与共建</a>
</p>

</div>

---

**CC Care** 是一款面向 macOS（Apple Silicon）的开源原生桌面应用与 CLI 工具（同仓附带实验性 Windows 预览壳）。  
它直接基于 macOS 原生 `Virtualization.framework` 运行**无网卡隔离 Linux 容器**，搭配 **Fail-Closed 后台守卫（Guard）** 与**受控宿主机执行桥**，让你在同一台 Mac 上安全、丝滑地使用 **终端 CLI、VSCode、Orca、定制版 Cindy 与专用 Firefox**。

---

## 界面一览

<div align="center">
  <img src="docs/images/app-showcase.png" alt="CC Care 原生 macOS SwiftUI 工作台界面预览" width="100%" />
  <br/>
  <sub>原生 SwiftUI 浅色工作台：实时多跳链路拓扑、一键启动各客户端、隔离容器指纹与宿主机桥状态一目了然（图中为脱敏示意界面）</sub>
</div>

---

## 为什么选择 CC Care？

用 Claude Code 时，单纯开全局代理或手搓 Docker 常常陷入两难：**要么配置粗糙容易直连/串号/触发风控，要么隔离太死导致本机 `brew`、`git` 和 IDE 根本没法顺手开发。**

| 能力维度 | 普通全局代理 / Clash TUN | 手动拼装 Docker | **CC Care** |
|---|:---:|:---:|:---|
| **防直连与出口锁定** | ⚠️ 休眠/切网/规则漏网易直连 | ⚠️ 易继承宿主机默认路由 | ✅ **无网卡 Apple VM + Fail-Closed Guard**，出口异常即硬阻断，**零 `DIRECT` 回退** |
| **一账号一独立身份** | ❌ 多号共用 Mac 钥匙串与指纹 | ⚠️ 需手工维护 MAC/主机名/卷 | ✅ **一环境一独立 Linux 身份**（主机名 / MAC / `machine-id` / `.credentials.json`），支持一键换机清痕 |
| **不动整台电脑网络** | ❌ 改系统代理/TUN 影响日常软件 | ⚠️ 需手工拆规则 | ✅ **不改系统全局代理**，日常浏览器、办公软件和 Clash Party / Verge 照常共存 |
| **本机开发手感** | ✅ 原生手感但无隔离 | ❌ 缺本机 `brew`/工具链，IDE 难连 | ✅ **受控宿主机执行桥**，容器内安全用本机项目、Homebrew、`git`/worktree，同时锁死 `.git/hooks` 与凭据 |
| **多客户端与防误伤** | ❌ 易被宿主后台额度轮询连带触发 | ❌ 基本只能跑命令行 | ✅ 一站式接入 **终端 / VSCode / Orca（一键体检关轮询）/ 定制 Cindy / 专用 Firefox** |

---

## 核心特性

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🖥️ 内置 Apple Virtualization 断网容器</h3>
      <ul>
        <li>直接调用 macOS 原生 <code>Virtualization.framework</code>（零 GPL 虚拟机依赖），<b>免装 Docker Desktop / OrbStack</b>（亦支持既有 OrbStack 无损迁移）。</li>
        <li>正常运行时虚拟机<b>零虚拟网卡（<code>networkDevices = []</code>）</b>，从底层断绝绕过代理直连的可能。</li>
        <li>Linux 版 Claude 二进制存于镜像之外，每次启动严格校验 SHA-256 后以只读方式挂载，缺失或篡改即拒绝启动。</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>🛡️ Fail-Closed 固定出口与灵活线路</h3>
      <ul>
        <li><b>绝不自动切换最终出口，绝不回退 <code>DIRECT</code></b>；出口国家需双服务商交叉一致核验，支持节点级<b>静态出口 IP 漂移锁定</b>（仅存 HMAC 摘要）。</li>
        <li>支持订阅链接、主流分享链接、Clash Verge / Party 导入，以及<b>直接粘贴 <code>IP:端口:账号:密码</code> 快捷添加静态 ISP 住宅代理</b>。</li>
        <li>支持<b>显式两跳专线</b>：第一跳中转池可自动容灾测速，最终落地出口永远锁定单一节点；出口网卡限定 <code>en*</code>/<code>ppp*</code>，绝不误穿 <code>utun*</code>。</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🪪 一环境一身份 &amp; 遥测防护</h3>
      <ul>
        <li>严格执行 <b>1 环境 = 1 账号 = 1 固定出口 = 1 独立 Linux 身份</b>，每个环境独立生成自然的 hostname、本地管理 MAC、<code>machine-id</code> 与 <code>0600 .credentials.json</code>。</li>
        <li>换号时支持<b>一键轮换容器设备身份</b>并可选连带清理 <code>.claude.json</code> 与登录态，彻底切断旧环境残留。</li>
        <li>默认关闭非必要遥测与错误上报，支持按环境单独开关 <code>/usage</code>；接入 Orca 时自动体检并防呆关闭宿主后台 <code>/api/oauth/usage</code> 轮询。</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>🔧 受控宿主机桥：安全与效率兼得</h3>
      <ul>
        <li>仅对白名单校验通过的本地会话（终端、专用 VSCode、Orca 原生 Chat、定制 Cindy）提供 <code>local_workspace</code>，自动否决远端或未知调用方。</li>
        <li>自动补齐 Homebrew 与常见 macOS 工具链 <code>PATH</code>，自动注入精确 <code>safe.directory</code> 兼容 <code>git</code> 与 linked worktree。</li>
        <li>自动只读锁定 <code>.git/hooks</code>、<code>.git/config</code>、<code>.envrc</code>、<code>.vscode/*</code>、<code>.claude/settings*</code>，硬拦截 <code>.ssh</code> / <code>.aws</code> / <code>Keychain</code> 等凭据路径。</li>
      </ul>
    </td>
  </tr>
</table>

---

## 核心隔离架构

<div align="center">
  <img src="docs/images/architecture.png" alt="CC Care 四层安全隔离与流量架构图" width="100%" />
</div>

<details>
<summary><b>展开查看关键安全工程细节（vsock / VirtioFS / 防泄漏红线）</b></summary>
<br/>

- **无网卡虚拟机 + 受限 `vsock`**：正常运行时 VM `networkDevices = []`，仅白名单回环端口经由 Virtio `vsock` 转发给隔离 `socat` 边车；工作容器内从不注入 `host.docker.internal`。
- **零 `SIGBUS` VirtioFS 槽位管理**：已校验的 Linux Claude 缓存于 VM 本地盘；动态项目目录通过独立 `slot-0..15` VirtioFS 槽位按锁挂载，绝不原地覆盖活跃 share，避免运行中容器出现 `SIGBUS` / `ESTALE`。
- **OAuth 登录回调单次桥接**：容器内触发登录时自动交由本环境专用 Firefox 打开授权页，若使用 `localhost` 回调，则通过 `docker exec -i socat` 建立一次性状态校验桥接（零 `-p` 宿主机端口暴露）。
- **完整设计文档**：详见 [内置 Apple 虚拟机方案](docs/内置Apple虚拟机方案.md)、[容器后端设计](docs/容器后端设计.md)、[容器宿主机执行桥方案](docs/容器宿主机执行桥方案.md) 与 [AGENTS.md](AGENTS.md)。

</details>

---

## 多环境隔离与全客户端生态

<div align="center">
  <img src="docs/images/ecosystem-isolation.png" alt="CC Care 多环境硬隔离与 5 大客户端接入生态" width="100%" />
</div>

| 客户端 | 版本要求 | 接入方式与特性 |
|---|---|---|
| **终端 CLI** | 内置即用 | 工作台一键打开，或直接调用 `~/.cac/envs/<env>/bin/claude`；另提供 `~/.cac/bin/claude-active` 自动跟随当前唯一活动环境（0 个或多个活动 Guard 均 fail-closed 拒绝） |
| **VSCode** | 常规官方版即可 | 工作台一键启动专用窗口，使用独立 `--user-data-dir` / `--extensions-dir`、加固 Electron 网络参数与白名单鉴权 IDE 桥，**完全不修改你日常使用的 VSCode** |
| **Orca** | 常规官方版即可 | 内置**实时只读体检 + 一键离线接入**：自动退出 Orca → 备份配置库 → 关宿主额度轮询、收紧权限、绑定 CC Care 启动器 → 重开 Orca；原生 Chat 与终端全兼容（详见 [Orca 接入指南](docs/deployment/ORCA.md)） |
| **Cindy** | **[Hunter-Ght/cindy](https://github.com/Hunter-Ght/cindy)** 公开定制分支 | 对接作者公开维护的定制版 Cindy 分支（基于 `makecindy/cindy` 适配 CC Care 受管环境选择与 fail-closed 启动器）；欢迎直接前往该公开仓库一起改进 Cindy 侧联动 |
| **Firefox** | 常规官方版即可 | 一键打开 Claude 网页版或由容器登录自动唤起；仅使用 CC Care 托管的独立资料，固定经由 Guard 代理，禁用 WebRTC / HTTP3 / 直连回退，不触碰日常浏览器 |

---

## 快速开始

### 系统要求

- **macOS**：Apple Silicon Mac（M1 及以上），macOS 15 或更新版本。
- **网络节点**：任意可用代理（订阅链接、节点分享链接、Clash 配置，或 `IP:端口:账号:密码` 静态 ISP 代理）。
- **本地工具**：按需安装常规版 VSCode / Firefox / Orca，或定制版 [Hunter-Ght/cindy](https://github.com/Hunter-Ght/cindy)。
- **Windows（实验性预览）**：`windows-app/`（Tauri 2）与 `windows-native/` 保留在同一主线仓库中，共用 `runtime/` 并按平台能力严格 fail-closed 门禁，欢迎 Windows 开发者一起完善。

### 方式一：下载安装包（推荐）

前往 **[GitHub Releases](https://github.com/Hunter-Ght/cc-care/releases/latest)** 下载最新的 `CC-Care-<版本>-macOS-arm64.dmg`（附 `.sha256` 校验文件）：

1. **安装应用**：打开 DMG，将 **CC Care.app** 拖入「应用程序」文件夹。  
   > 开源版采用本地 ad-hoc 签名、未经 Apple 公证，首次打开请在访达中**右键 →「打开」**。
2. **走完 3 步首次向导**：`导入/选择固定出口节点` → `一键准备内置 Apple 虚拟机与 Linux Claude` → `检查连接`。
3. **开始使用**：在工作台选定项目，直接点击 **容器终端 / 专用 VSCode / Claude 网页版**，或在「Claude 与账号」页点击 **一键接入 Orca**。

### 方式二：从源码构建

<details>
<summary><b>展开查看源码构建、完整性校验与 DMG 打包命令</b></summary>
<br/>

需要 **Node.js 22+**、**Xcode Command Line Tools**、**Python 3**，以及 **Go 1.26.8**（首次构建 `cccare-convert` 助手时需要，可用 `CAC_GO` 指定路径）：

```bash
git clone https://github.com/Hunter-Ght/cc-care.git
cd cc-care

# 1. 安装开发依赖并运行语法检查与单元测试
npm ci --ignore-scripts
npm run check
npm test

# 2. 构建 macOS App（首次会自动拉取并按 SHA-256 校验官方 Node 22 与 Mihomo）
bash scripts/build-mac-app.sh

# 3. 校验生成的 App 包完整性与签名
node scripts/verify-mac-bundle.cjs "dist/CC Care.app"

# 4. 可选：打包 DMG（需先安装 scripts/macos-packaging-requirements.txt 到 .build/dmg-tools）
bash scripts/package-mac-app.sh
```

> 提示：如果在运行中的 CC Care 受管终端里跑测试或构建，请先清理继承环境（`env -i PATH="$PATH" HOME="$HOME"` 且使用临时 `CAC_HOME`），详见 [AGENTS.md](AGENTS.md) 与 [scripts/AGENTS.md](scripts/AGENTS.md)。

</details>

---

## 欢迎一起共建

> [!TIP]
> **对人类开发者与 AI 编程助手（Claude Code / Codex 等）同样友好！**  
> 仓库自带精炼的 **[AGENTS.md](AGENTS.md)**（架构地图 + 不可妥协的安全红线）与 **1000+ 项自动化回归测试 + macOS Swift / Windows CI**，提 PR 前机器自动守门，帮你又快又稳地贡献代码。

目前特别欢迎的 PR 方向：

| 方向 | 具体内容 |
|---|---|
| **🪟 Windows 桌面端完善** | 推进 `windows-app/`（Tauri 2）与 `windows-native/` 的实机体验与保护验收 |
| **🔌 更多 AI 客户端接入** | 为 Cursor、OpenCode、Zed 等工具补充受管启动器、只读体检与一键接入 |
| **✨ SwiftUI 交互与国际化** | 更细腻的轻量动效、引导体验优化与多语言界面支持 |
| **🌐 网络诊断与节点协议** | 扩展代理导入格式、弱网/换网恢复用例与端到端回归测试 |
| **🤝 定制版 Cindy 联动** | 同步前往 [Hunter-Ght/cindy](https://github.com/Hunter-Ght/cindy) 共建 Cindy 侧受管环境体验 |
- [Cindy / UltraMate 的受管 ACP 接入](docs/deployment/ACP-managed.md) · [ACP 开发验证工具](docs/deployment/ACP.md)

欢迎先阅读 [贡献指南（CONTRIBUTING.md）](CONTRIBUTING.md)；如发现可能造成 IP 或凭据泄露的安全漏洞，请通过 [安全策略（SECURITY.md）](SECURITY.md) 私下反馈。

---

## 安全边界说明

> [!NOTE]
> **CC Care 追求可验证的工程边界，不夸大宣传：**
> - **保护范围**：隔离容器后端下，受管 Claude 运行在无网卡 Linux VM 中，所有受管请求强制经过 Guard 固定出口校验；专用 Firefox 与专用 VSCode 使用独立配置目录与受管代理，互不串号。
> - **明确边界**：CC Care 不是全系统防火墙；通过受控宿主机桥在 Mac 上显式执行的本机 Shell 命令仍走宿主机网络；本地隔离无法控制 Anthropic 服务端策略，也不能撤回历史上已被服务端关联的账号记录。
> - 详细边界与测试证据见 [文档总索引（docs/README.md）](docs/README.md)。

<details>
<summary><b>展开查看仓库目录结构</b></summary>
<br/>

| 目录 / 文件 | 说明 |
|---|---|
| `macos/` | 原生 SwiftUI 桌面应用（`CC Care.app`）、`VZHelper.swift`、`NetworkHelper.swift` 与内置帮助 |
| `runtime/`、`bin/` | Guard 守卫、Apple VM 容器运行时、宿主机执行桥、Orca 接入、专用浏览器/VSCode 与 CLI 入口 |
| `windows-app/`、`windows-native/` | 实验性 Windows 桌面壳（Tauri 2）与 Go 原生助手 |
| `scripts/`、`test/` | 引擎拉取校验、构建打包、App 完整性校验与 1000+ 自动化测试 |
| `vendor/` | 第三方 GPL 代理引擎的固定校验清单与对应源码（二进制由 `scripts/fetch-engines.sh` 按哈希拉取/构建） |
| `docs/` | 架构设计、安全保护边界、接入部署、视觉素材与验证记录 |
| `legacy/` | 上游旧版历史参考与兼容脚手架（不参与受管主流程） |
| [AGENTS.md](AGENTS.md) | 面向人类与 AI 贡献者的架构约束与安全红线 |

> 兼容性说明：为保留老用户的已有环境配置、设备身份与后台服务，内部数据目录 `~/.cac`、`CAC_*` 环境变量、`cac` 命令和 `local.cac.desktop` 标识保持稳定不变。

</details>

---

## 开源协议与致谢

- 本项目以 **GNU General Public License v3.0（GPL-3.0）** 开源，全文见 [LICENSE](LICENSE)。
- 最初衍生自开源项目 [nmhjklnm/cac](https://github.com/nmhjklnm/cac) 1.5.7（MIT），并移植/借鉴了 [Claude Cage](https://github.com/Lee-xeo/Claude-Cage)（Apache-2.0 / MIT）的设备身份生成与挂载保护规则，使用 [Mihomo](https://github.com/MetaCubeX/mihomo)（GPL-3.0）作为独立子进程代理核心。
- 完整上游来源与第三方组件许可清单见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 和 [UPSTREAM.md](UPSTREAM.md)。
