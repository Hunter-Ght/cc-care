# CC Care 文档目录

专题文档集中在本目录：`protection/` 是保护机制，`deployment/` 是接入部署，`verification/` 保留已测与未测的历史证据。`macos/` 保留使用说明和按版本的专题，其中一部分会打包进 App 帮助。下面按用途列出。

## 使用

| 文档 | 内容 |
|---|---|
| [使用说明](../macos/使用说明.md) | 日常使用、升级 |
| [新 Mac 先读这个](../macos/新Mac先读这个.md) | 全新 Mac 的准备 |
| [界面使用指南](../macos/界面使用.md) | 各页面在哪、做什么 |
| [后台运行与 Clash 客户端](../macos/后台运行与Clash客户端.md) | 关窗口 / 退出 / 停止保护的区别，客户端切换 |
| [内置专用代理](../macos/内置专用代理怎么用-0.22.md) | 默认连接方式 |
| [直接添加订阅](../macos/直接添加订阅怎么用-0.23.md)、[节点导入与 UDP](../macos/节点导入与UDP支持-0.24.md)、[节点协议与域名](../macos/节点协议与域名接入-0.26.md) | 导入节点 |
| [两跳中转](../macos/两跳中转怎么用-0.31.md) | 机场节点 → 自己的 VPS |
| [独立环境](../macos/独立环境怎么用-0.20.md)、[账号与工作资料隔离](../macos/账号与工作资料隔离-0.21.md)、[账号保存切换与删除](../macos/账号保存切换与删除-0.29.md) | 环境与账号 |
| [专用浏览器与登录](../macos/专用浏览器与登录.md)、[打开 Claude 网页版](../macos/打开Claude网页版-0.27.1.md) | Firefox 与 OAuth |
| [时区、语言与定位](../macos/时区语言与定位.md) | 地区保护 |
| [本地资料与恢复](../macos/本地资料与恢复.md)、[迁移资料](../macos/迁移资料.md) | 清理、备份、导入导出 |
| [Claude Code 版本与更新](../macos/Claude-Code版本与更新-0.32.4.md)、[订阅与插件下载](../macos/订阅与插件下载-0.30.3.md) | 程序版本 |
| [在 Orca 使用 CC Care 的 Claude](deployment/ORCA.md) | 本机终端与原生 Chat 接入 |
| [在 Cindy 或 UltraMate 使用 CC Care 的 Claude](deployment/ACP-managed.md) | 受管 ACP 与 Cindy 执行引擎插件 |
| [ACP 接入（实验性开发预览）](deployment/ACP.md) | 通用 ACP 传输、独立测试与受管接入验收 |
| [普通订阅接入 Clash Party / Verge](../macos/普通订阅接入-ClashParty与Verge.md) | 外部 Clash 兼容模式 |

## 保护机制与边界

| 文档 | 内容 |
|---|---|
| [网络保护](protection/NETWORK_PROTECTION.md) | DNS / IPv6 策略与验收 |
| [设备信息保护](protection/DEVICE_PRIVACY.md) | UUID、主机名、MAC 等指纹保护及证据范围 |
| [VSCode 插件保护](protection/VSCODE_PROTECTION.md) | 专用插件宿主加固 |
| [专用浏览器登录](protection/BROWSER_LOGIN.md) | Firefox 设计 |
| [环境暴露面检查](环境暴露面检查设计.md) | 容器隔离自检、出口网络类型、字体特征（只看环境自己，只提示） |
| [严格模式设计](严格模式设计.md) | 实验功能：只能经过 Guard 联网的 Linux 容器 |
| [容器后端设计](容器后端设计.md)、[容器宿主机执行桥方案](容器宿主机执行桥方案.md) | 隔离容器主力架构、宿主机受控执行桥、附加共享目录与 Worktree |
| [内置 Apple 虚拟机方案](内置Apple虚拟机方案.md) | 第三期规划（P3-1）：单台共享轻量 Apple VZ 虚拟机、免装 OrbStack 与无损指纹迁移 |
| [0.17 安全评估](../macos/0.17安全评估与接入说明.md) | 不做隐式全局改动的原则 |
| [保护检查与修复](../macos/保护检查与修复-0.25.md)、[休眠与网络恢复](../macos/休眠与网络恢复-0.28.md) | 检查、失败与恢复 |

## 开发与发布

| 文档 | 内容 |
|---|---|
| [AGENTS.md](../AGENTS.md) | 架构、通用开发与安全约束（改代码前必读）；历史逐版本备忘归档见 [archive/AGENTS-version-history.md](archive/AGENTS-version-history.md) |
| [验证记录](verification/README.md) | 已测与未测的证据 |
| [CHANGELOG.md](../CHANGELOG.md) | 版本记录 |
| [构建与签名](../macos/本地签名与分发.md) | ad-hoc 签名、UI-only 构建、DMG |
| [实现说明](../macos/IMPLEMENTATION.md) | 桌面端实现 |
| [UPSTREAM.md](../UPSTREAM.md)、[第三方许可](../THIRD_PARTY_NOTICES.md) | 来源与许可 |

## 故障复盘

[后台误断复盘 0.28.1](../macos/后台误断复盘-0.28.1.md)、[环境状态误判与进程复用 0.33.3](../macos/环境状态误判与进程复用-0.33.3.md)、[两跳连接失败排查](../macos/两跳连接失败排查-2026-10-30.md)、[授权页偶发加载失败](../macos/授权页偶发加载失败排查-0.25.7.md)、[Party 断网复盘](../macos/Party断网复盘与CC-Care接入升级方案.md)、[Party TUN 故障预案](../macos/Party-TUN故障定位与修复预案-2026-10-25.md)、[CLI 登录转交核对](../macos/CLI登录转交核对-2026-10-24.md)、[VSCode 登录路由核对](../macos/VSCode登录路由核对-2026-10-24.md)。

## 归档

- [docs/archive](archive/)：早期方案与使用指南（基于外部 Clash 的旧流程）。
- [legacy/](../legacy/)：原 cac 1.5.7 的文档站和资料，仅供参考，命令和保护声明不适用于 CC Care。
- [上游 README](../legacy/README.upstream.md)：原 cac 的 README。
