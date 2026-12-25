> 当前桌面名称为 **CC Care**（0.11.0），旧的 `cac` 命令和 `~/.cac` 目录保持兼容。日常操作、退出界面与 Verge / Party 切换见[使用说明](../../macos/使用说明.md)和[后台运行说明](../../macos/后台运行与Clash客户端.md)。以下保留各模块的版本历史及其验证边界。

> 0.9 地区保护已单独加入：按出口 IP 取得具体时区，三个入口统一英文，拒绝受控接口的精确定位。升级后需要重新准备。详细操作与边界见[时区、语言和定位](../../macos/时区语言与定位.md)。真实登录、完整请求载荷和原生定位并未由这些本地检查证明。

# VSCode 与终端的设备指纹保护

版本：2.0.0-preview.5。更新日期：2026-10-23。

本文件描述 CLI 与插件后端的保护。preview.4 另增插件宿主加固，见 [VSCODE_PROTECTION.md](VSCODE_PROTECTION.md)；本机已通过真实插件激活/面板创建，真实账号请求仍未验收；不要混淆这些验证层次。preview.5 另提供 [专用登录浏览器](BROWSER_LOGIN.md)。

## 为什么此前没有生效保证

CLI 和 VSCode 面板最终都运行 Claude 后端。原 CAC 通过 shell wrapper 注入 PATH、Node/Bun 预加载和配置目录；只把一个代理配置交给 VSCode 不会自动建立相同的注入路径。preview.2 为避免假报，把未验证的 hook 默认关闭，因此有独立身份文件不等于后端实际读到了它们。

本轮发现一个可复现问题：在本机插件携带的 Claude 2.1.304 中，`BUN_OPTIONS=--preload "路径"` 会被忽略，`--help` 仍正常退出；不带引号的空格路径又会被截断。新版使用本用户私有、无空格的临时引导文件，通过字面量 require 加载真实 Hook，退出后清理；真实安装包的含空格私有快照也单独验收。不能用退出码或变量存在替代加载证据；这个结论限于实际测试版本，不泛化到所有 Bun。

新运行时统一了两种启动入口，按实际二进制与 hook 内容校验验证记录，并在预加载时进行自检。不要再手动设置 `hooksVerified: true`，这个旧字段现在会被拒绝。

当前交付目标是**VSCode 启动的 Claude 后端与同环境 CAC CLI 使用相同保护**：身份文件、配置目录、代理策略、遥测策略和二进制验证规则共用。两者可以使用不同的 Claude binary，但每个实际 binary 都必须单独验证。这个目标不把 CLI 定义为完美隔离，也不扩展到整个 VSCode 宿主。

部署生成的两个启动器均固定导出部署时的绝对 `CAC_HOME`，不依赖 GUI 继承终端环境变量。自定义目录、含空格目录或从另一套 CAC 环境启动 VSCode 时，不会因此误读默认配置。已有部署需要重新 `deploy plan/apply` 更新启动器，再打开新会话。

## 已实现的范围

| 目标 | 实现 | 验证边界 |
| --- | --- | --- |
| 主机名 | 替换 Node/Bun `os.hostname()`；处理 hostname、选定 scutil/sysctl 查询 | 不修改 macOS 主机名；原生系统调用不在范围内 |
| MAC | 替换 `os.networkInterfaces()` 中非零、非内部接口 MAC；只读 ifconfig 输出替换 | IP 地址保留；不改变实体网卡 MAC，不拦截所有原生网络接口 API |
| UUID | 拦截选定 ioreg/system_profiler 查询，包括 child_process、Bun.spawn/spawnSync、PATH shim；绝对命令路径也处理 | 覆盖所列命令/API，不宣称拦住任意 IOKit/FFI 调用 |
| machine-id | 同步、回调、Promise 的选定文件读取接口 | 属于 JavaScript 文件 API，不是文件系统虚拟化 |
| 遥测 | 强制关闭非必要遥测等变量；拦截显式 telemetry 域名及已知 event_logging URL 的 fetch/HTTP(S)/DNS/socket；Guard 额外拒绝相应 CONNECT | 不做 TLS 解密；共享 API 里的未知遥测字段、服务端账号关联和新增未知域名没有完整审计 |
| 配置隔离 | 独立 CLAUDE_CONFIG_DIR、固定环境身份、终端与插件统一启动 | 不隔离整个 VSCode 宿主、macOS 钥匙串或外部 OAuth 浏览器 |

不启用 TLS MITM、关闭证书校验、伪造健康检查成功、替换整个机器身份或修改用户真实 Git 配置。身份仅作用于选定的受管进程路径；子进程继承预加载可能影响其看到的设备信息，需验收项目开发工具兼容性。

## 在目标 Mac 上启用

先安装新版，并按部署文档配置 Guard 与 VSCode wrapper。找到 VSCode 当前扩展**实际携带**的 Claude 二进制，不复制本机路径或只按旧目录猜测。若终端使用不同 Claude，也要对那一份分别验证。

```sh
cac privacy verify --env work --binary '/absolute/path/to/actual/claude'
cac privacy status --env work
```

验证器在临时 HOME、临时配置目录及 macOS 禁网沙箱中只执行 `--help`，不发 prompt、不登录，不使用真实账号目录。输出仅包含真假结果、内容摘要和读取计数，不包含真实 UUID/MAC/主机名。沙箱不可用或未加载、自检失败时不生成成功记录，也不会自动取消沙箱重试。

如果部署 Agent 自身的外层沙箱拒绝 `sandbox-exec` 创建子沙箱，应通过该 Agent 的正常执行审批机制运行同一个验证命令，保留内部 `(deny network*)` 和临时 HOME。不能删掉网络沙箱后把结果记为禁网测试通过。

成功后启用：

```sh
cac guard stop --env work
cac privacy enable --env work --binary '/absolute/path/to/actual/claude'
# 使用原来已核对的目标文件参数重新 deploy plan/apply，更新版本化运行快照。
cac guard start --env work
cac privacy status --env work
```

`enable` 保存此前 managed 配置备份，只将本环境切到 verified 隐私模式及 paranoid 遥测策略；身份和会话不清理。这个策略会影响部分非必要功能，真实插件及开发工具应验收。原来的 Guard 配置指纹会变化，需按上述流程重启。使用新窗口/新会话使插件调用新的启动器。

隐私模式只在目标机验证后开启，不在打包时默认把未测二进制标为已验证。目标机部署 Agent 应把本节作为设备指纹保护的必验项；不能仅完成网络配置就宣布所有保护都已启用。

每次受保护启动均校验实际选中 binary 的 SHA256、当前 hook/启动实现摘要及环境身份摘要。版本更新、身份改变或实现升级后记录失效，启动会拒绝，需重新 `privacy verify`。不会默默禁用 hook 或切换其他 binary。校验记录是本用户维护的状态，不是对恶意本机用户的安全边界。

需要撤销隐私注入时：

```sh
cac guard stop --env work
cac privacy disable --env work
cac guard start --env work
```

只关闭本环境的隐私注入并恢复此前遥测模式，保留账号、身份和验证文件。其他后来改动的配置不整体回滚。仍应重开 Claude 会话。

## 已完成的真实原生验证

本机 macOS arm64 上，VSCode 扩展携带的 Claude **2.1.296、2.1.304** 均通过：

- Bun 预加载确实运行；同一原生进程中的主机名、MAC、machine-id 自检。
- Node child_process 和 Bun.spawnSync 选定 ioreg 路径的 UUID 自检。
- 实际部署生成的终端和 VSCode shell wrapper，使用私有运行快照，在不继承 CAC_HOME 的环境中分别于禁网沙箱执行真实 binary 的 `--help`；两条路径均有加载及自检记录。
- 临时配置路径含空格；无真实登录、网络访问或系统设置修改。

证据见 `evidence/native-privacy-2.1.296.json`、`evidence/native-privacy-2.1.304.json`。

这些测试中的 `applicationReads` 为零：帮助命令没有触发真实业务对设备字段的读取。**自检证明 API 与命令的拦截生效，不等于已审计登录后每条模型请求。** `vscode-run` 指包装器启动协议测试，不是打开真实 VSCode 面板完成登录验收；字段 `vscodeHostProtected:false` 明确保留这个边界。

可复现的离线测试：

```sh
node scripts/verify-native-privacy.cjs '/absolute/path/to/actual/claude'
```

## 仍不能称“完美保护”

JavaScript hook 无法证明任意原生系统调用、扩展宿主、钥匙串、外部浏览器和同账号服务器端关联都被隔离。不同 Claude/Bun 版本也可能新增读取路径或改变预加载行为。目标 Mac 应用真实账号测试插件和终端，并针对关心的网络请求/设备读取做限定审计；未做这些不能标为完成。

保护真实全系统硬件读取通常需要更强的操作系统或虚拟机隔离，会改变 VSCode/文件访问和开发工作流，不能靠把一个布尔值改成 true 达到。这里交付的是可验证、失败会拒绝的进程级隐私适配，而非不可兑现的“所有指纹都不存在”。
