<div align="center">

<img src="docs/images/hero-banner.png" alt="CC Care：原生 Apple 隔离容器、固定出口与多客户端接入" width="100%" />

<p><strong>在你习惯的客户端里使用 Claude Code，由 CC Care 管理账号、隔离环境和固定出口。</strong></p>

[![GitHub 发行](https://img.shields.io/github/v/release/Hunter-Ght/cc-care?label=Release&color=0F6E66&style=flat-square)](https://github.com/Hunter-Ght/cc-care/releases/latest)
[![macOS 15+ · Apple Silicon](https://img.shields.io/badge/macOS%2015%2B-Apple%20Silicon-253449?logo=apple&style=flat-square)](#系统要求)
[![CI](https://img.shields.io/github/actions/workflow/status/Hunter-Ght/cc-care/ci.yml?branch=main&label=CI&style=flat-square)](https://github.com/Hunter-Ght/cc-care/actions/workflows/ci.yml)
[![GPL-3.0](https://img.shields.io/badge/License-GPL--3.0-0F6E66?style=flat-square)](LICENSE)

[**下载安装包**](https://github.com/Hunter-Ght/cc-care/releases/latest) · [界面一览](#界面一览) · [客户端接入](#客户端接入) · [快速开始](#快速开始) · [隔离与网络](#隔离与网络)

</div>

## 界面一览

<div align="center">
  <a href="docs/images/app-showcase.png"><img src="docs/images/app-showcase.png" alt="CC Care 原生 macOS 工作台：左侧环境列表、出口状态、客户端卡片和项目入口" width="100%" /></a>
  <br/>
  <sub>工作台示意。左侧切换环境，中间查看出口状态，下方打开项目或客户端。</sub>
</div>

工作台的「打开方式」可以按自己的习惯精简。右键卡片选「从工作台隐藏」，需要时从「管理快捷入口」逐项恢复或恢复全部。首页的显示偏好保存在这台 Mac，客户端和环境配置仍可在原页面管理。

## 客户端接入

每个环境单独保存 Claude Code 登录资料、Linux 设备身份和固定出口。终端、IDE 和聊天客户端可以使用同一个受管环境，网页聊天和授权由专用 Firefox 处理。

<div align="center">
  <a href="docs/images/ecosystem-isolation.png"><img src="docs/images/ecosystem-isolation.png" alt="三组独立环境与终端、VS Code、Orca、Cindy、Firefox 接入示意" width="100%" /></a>
  <br/>
  <sub>图中展示基础接入方式。新版 Cindy 可直接安装随包插件，UltraMate 也可通过 ACP 接入。</sub>
</div>

| 客户端 | 从哪里开始 | 接入后的体验 |
| --- | --- | --- |
| **Cindy** | 工作台 →「接入 Cindy」→「打开 Cindy 确认安装」 | 新建本机任务，在聊天框下方选 **CC Care · Claude** 和模型。支持文字、图片、流式回复和工具确认。[接入指南](docs/deployment/ACP-managed.md#在-cindy-新建任务) |
| **Orca** | 工作台 →「接入 Orca」 | 在 Orca 原生 Chat 或终端使用受管 Claude，向导可检查宿主用量轮询。[接入指南](docs/deployment/ORCA.md) |
| **UltraMate / 其他 ACP 客户端** | 工作台 →「接入 UltraMate」，复制本机 Agent 的命令和参数 | 使用客户端自己的聊天界面。重连续聊取决于客户端是否支持 ACP 会话恢复。[命令与参数](docs/deployment/ACP-managed.md#ultramate-与其他支持-acp-的客户端) |
| **终端** | 工作台 →「终端 CLI」 | 用所选环境打开项目，适合命令行和脚本。 |
| **VS Code** | 从工作台项目列表打开专用窗口 | 使用独立的数据和扩展目录。[专用 VS Code](docs/protection/VSCODE_PROTECTION.md) |
| **Firefox** | 工作台 →「Claude 网页版」，或从 CC Care 发起登录 | 使用独立的浏览器资料和受管代理。[专用浏览器](docs/protection/BROWSER_LOGIN.md) |
| **T3 Code** | 先用 `cac t3 status` 查看，再按需执行 `cac t3 sync` | 为可用环境生成单独的 Claude 实例，保留现有实例。 |

> [!TIP]
> **Cindy 只需一个 DMG。** 从 CC Care 0.37.20 起，插件随 App 提供，安装由 Cindy 确认。没有弹出窗口时，可以用 Cindy 的「插件 → 从文件安装」选择同一个 `.cindy` 文件。

受管入口、插件打包、工具确认和取消已通过回归验证。Cindy 与 UltraMate 的真实账号端到端对话仍待实机验收。[ACP 范围和验证方式](docs/deployment/ACP-managed.md#首版范围)

## 快速开始

### 系统要求

**Apple Silicon Mac**，运行 **macOS 15 或更新版本**。准备一个可用的代理来源，支持订阅、节点分享链接、Clash 配置或静态 ISP 代理。按需安装你要用的客户端。仓库还维护[实验性 Windows 预览](windows-app/)。

### 安装与设置

1. 从 [GitHub Releases](https://github.com/Hunter-Ght/cc-care/releases/latest) 下载 macOS arm64 的 DMG，将 **CC Care.app** 拖入「应用程序」。可用同名 `.sha256` 文件校验下载。
2. 在首次设置中选择固定出口，点 **「一键准备并启动」**。CC Care 准备内置 Apple 虚拟机和 Linux 版 Claude，并核验保护链路。
3. 通过专用 Firefox 完成 Claude 登录。保护就绪后，从工作台打开终端、专用 VS Code 或网页版，也可以按上表接入自己的聊天客户端。

## 隔离与网络

<div align="center">
  <a href="docs/images/architecture.png"><img src="docs/images/architecture.png" alt="CC Care 四层隔离架构：宿主客户端、Apple 虚拟机、Guard 与受控宿主桥、专用代理和固定最终出口" width="100%" /></a>
  <br/>
  <sub>图中以定制版 Cindy 为例。随包 Cindy 插件与 UltraMate 的受管 ACP 边界见上方接入指南。</sub>
</div>

- **隔离执行。** 内置 Apple 虚拟机在正常运行时没有虚拟网卡。Linux 版 Claude 经 SHA-256 核验，以只读方式挂载。内置模式无需额外安装 Docker Desktop 或 OrbStack。
- **固定出口。** Guard 验证失败时阻断受管连接。显式两跳模式下，第一跳中转池可切换，最终出口仍固定为同一个节点。可按需开启静态 IP 漂移锁定。
- **环境分开保存。** 每个环境拥有独立的登录资料、Linux 设备身份和专用浏览器资料。CC Care 的受管连接无需更改日常使用的系统代理。
- **按入口授权。** 符合规则的本机会话可使用受控本机能力桥。桥接执行的 Mac 命令使用宿主机网络。ACP 首版使用容器工具与客户端交互，宿主机命令桥和跨机工作区需单独集成。

[网络保护](docs/protection/NETWORK_PROTECTION.md) · [容器后端设计](docs/容器后端设计.md) · [宿主机执行桥](docs/容器宿主机执行桥方案.md) · [验证记录](docs/verification/README.md)

## 源码构建

<details>
<summary><strong>展开 App 构建与 DMG 打包</strong></summary>

构建需要 **Node.js 22+**、**Xcode Command Line Tools**、**Python 3**。首次构建转换助手还需要 **Go 1.26.8**，可用 `CAC_GO` 指定。

```bash
git clone https://github.com/Hunter-Ght/cc-care.git
cd cc-care
npm ci --ignore-scripts
npm run check
npm test

bash scripts/build-mac-app.sh
node scripts/verify-mac-bundle.cjs "dist/CC Care.app"

# 可选，先按构建指南准备 .build/dmg-tools
bash scripts/package-mac-app.sh
```

构建脚本会准备并校验固定版本的 Node 与代理引擎，生成随 App 分发的 Cindy 插件，并为本地 App 签名。详细步骤见[构建指南](scripts/AGENTS.md)。

</details>

## 参与贡献

欢迎补充客户端接入、SwiftUI 体验、网络恢复用例和 Windows 实机验证。开始前请阅读[贡献指南](CONTRIBUTING.md)与[开发规则](AGENTS.md)。安全问题请按[安全策略](SECURITY.md)提交。

[文档总览](docs/README.md) · [更新记录](CHANGELOG.md) · [ACP 开发验证工具](docs/deployment/ACP.md)

CC Care 以 [GPL-3.0](LICENSE) 开源，源自 [cac](https://github.com/nmhjklnm/cac) 1.5.7，参考了 [Claude Cage](https://github.com/Lee-xeo/Claude-Cage)，使用 [Mihomo](https://github.com/MetaCubeX/mihomo) 作为独立代理进程。组件来源及许可见 [UPSTREAM](UPSTREAM.md) 和 [第三方许可](THIRD_PARTY_NOTICES.md)。
