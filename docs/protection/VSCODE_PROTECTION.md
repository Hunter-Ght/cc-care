> 当前桌面名称为 **CC Care**（0.11.0），旧的 `cac` 命令和 `~/.cac` 目录保持兼容。日常操作、退出界面与 Verge / Party 切换见[使用说明](../../macos/使用说明.md)和[后台运行说明](../../macos/后台运行与Clash客户端.md)。以下保留各模块的版本历史及其验证边界。

> **0.19.7 更新：** 专用 Claude 聊天面板在加载前显式关闭 WebRTC，检查失败则停止加载；面板实际执行并取得 VSCode 通信接口后，才写入 `host.webviewProtection` 读数。这个范围只属于 Claude 面板，**VSCode 的通用内置浏览器没有获得专用 Firefox 的保护**。OAuth 和 Claude 网页版继续使用专用 Firefox。升级后需关闭旧专用窗口，在 App 中重新准备并更新后台；不会清除账号、节点或配置。详见[本次升级说明](../../macos/0.19.7面板保护与浏览器使用.md)。

> 0.9 地区保护已单独加入：按出口 IP 取得具体时区，三个入口统一英文，拒绝受控接口的精确定位。升级后需要重新准备。详细操作与边界见[时区、语言和定位](../../macos/时区语言与定位.md)。真实登录、完整请求载荷和原生定位并未由这些本地检查证明。

# 本机 VSCode 插件加固

版本：2.0.0-preview.5。日期：2026-10-23。

**这是新增的实验性模式，目标是补齐插件自身比 CLI 多出的身份与遥测路径。已通过模块测试和真实源码契约测试；本机 VSCode 1.140.0 已通过真实插件激活、面板创建和宿主自检；登录、聊天及完整界面功能仍未验收，不能宣布整个插件已达到 CLI 的已验证程度。** 原有 `vscode configure` 仅接入后端包装器，不自动启用本模式。

## 研究结果

研究本机插件 2.1.296 / 2.1.304 的 `extension.js`：

- 扩展宿主调用 `vscode.env.machineId`，参与实验缓存及登录状态缓存的区分。
- 插件有直接事件发送路径，向 `api.anthropic.com/api/event_logging/v2/batch` 发 POST，将 VSCode machineId 放进事件的 session_id。路径存在不等于已观察到当前用户实际发送。
- 该路径检查 `vscode.env.isTelemetryEnabled`、`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`、`DISABLE_TELEMETRY` 和 `DO_NOT_TRACK`；仅给后端设置这些变量不足以覆盖父扩展宿主。
- 正式聊天面板已有 `default-src 'none'` 等 CSP；并非默认允许任意联网的网页。新增规则明确禁止 connect，并保持本地资源、脚本和样式约束。

依据是目标版本的完整内容摘要，不能根据版本号或函数名字泛化。`evidence/vscode-extension-*.json` 记录真实代码函数在 VM/API 测试工具中的调用结果：对照组调用测试发送函数 1 次，受保护组 0 次；没有向公网发送。

## 实现与边界

仍运行本机 VSCode，不需要容器或虚拟机。使用独立 `--user-data-dir` 和 `--extensions-dir`，避免普通 VSCode 进程接管受保护窗口的环境；只复制所选插件程序文件，不复制原编辑器的账号、会话、插件存储或设置。

1. 原始插件目录不改动。私人副本仅把 manifest 入口换成 CAC 自有加载器；原版 `extension.js` 和 webview 代码保持原字节。副本不打包进 CAC 分发，也不宣称官方签名验证。
2. 在加载 Claude 插件前启用与 CLI 相同的 JavaScript/选定命令指纹 Hook。只有 Claude 模块收到 VSCode API facade；machineId 取同一 CAC 环境的 machine-id，sessionId 每次宿主启动新建；原 VSCode API 对象不改写。
3. facade 固定 `isTelemetryEnabled=false`，固定后端 wrapper、配置目录及关闭遥测的变量。扩展宿主本身也设置关闭遥测变量；继承给后端的配置仍由后端验证器约束。
4. 面板和侧栏 HTML 增加第二条 CSP，禁止 connect，限制图片/媒体到 VSCode 资源来源及 data/blob；与原 CSP 取交集，不放宽原脚本权限。保留 postMessage 的宿主通信。
5. 私有设置关闭扩展自动更新、检查更新、VSCode 自动更新和遥测。每次打开和激活检查插件全树摘要、入口、策略、wrapper、CAC 实现与配置摘要、实际 binary 验证记录。配置或程序漂移时拒绝，不回退原插件。
6. Guard 模式在打开窗口和插件激活前都检查新鲜状态。网络承诺仍限于受管代理流量，与 CLI 一样不等于 OS 防火墙。插件宿主不是对恶意扩展或恶意同用户程序的安全边界。

加固模式固定使用原生聊天面板，并拒绝插件的两个旧终端启动命令：研究发现旧终端路径会从 PATH 查找 Claude，不能假设它也经过 native wrapper。需要终端时请使用该环境生成的 CAC CLI 启动器。普通开发终端和用户主动执行的任意 shell 命令不因此变成强制受管路径。

Hook 会修改这个专用扩展宿主进程里的部分 Node 内建 API，可能影响共宿主的内建扩展。因此专用目录只允许本次准备的 Claude 插件；不建议放入其他扩展。VSCode 主进程、内建组件、系统钥匙串和原生 API 全覆盖不在本次承诺内。外部登录浏览器需另行配置 [专用 Firefox 入口](BROWSER_LOGIN.md)。主进程遥测关闭属于配置措施，不是整机网络隔离。

当前完整内容白名单限本机研究过的 **macOS arm64 2.1.296 / 2.1.304**。Intel 包、其他版本或同版本不同内容都会拒绝，需要独立研究后增加白名单；不能手改哈希来绕过。受保护副本不会跟随普通插件自动升级，但过期版本也需维护，不能长期忽略更新。

## 在目标 Mac 部署

先完成 Guard、具体节点、DNS/IPv6 策略，以及 [DEVICE_PRIVACY.md](DEVICE_PRIVACY.md) 的实际二进制验证。升级 CAC 后旧隐私验证可能失效，需在目标机重新验证；不复制本机的验证记录。

下面路径是占位符，必须替换为实际路径。若 CLI 与插件 binary 不同，两份都要 `privacy verify`。

```sh
cac guard stop --env work
cac privacy verify --env work --binary '/actual/extension/resources/native-binary/claude'
cac privacy enable --env work --binary '/actual/extension/resources/native-binary/claude'
# 如 Guard 服务仍引用旧快照，沿用真实持久脚本/service 参数重新 deploy plan/apply。
cac vscode harden --env work --extension '/actual/extension-directory'
cac vscode harden --env work --extension '/actual/extension-directory' --apply
cac guard start --env work
cac vscode audit --env work
cac vscode open --env work \
  --code '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code' \
  -- '/absolute/project'
```

`harden` 默认只预览；`--apply` 写入私有副本、专用设置、启动器和部署日志，返回 deployment ID。`open` 不自动登录或发 prompt；只有通过此入口创建的新窗口使用本模式。普通 VSCode 窗口里原来的插件继续采用原配置，不会自动变成受保护窗口。

只支持本地文件/项目，不支持 SSH、Dev Container、Codespaces 或 Portable Mode；不要从专用窗口连接远程环境。macOS Unix socket 有路径长度限制，`CAC_HOME` 过长时应在部署前选更短的绝对目录，而不是关闭校验。

升级、修改 CAC 环境或撤销前关闭 CAC 专用窗口，确保其扩展宿主退出。不要依赖同一个已运行窗口热更新环境。回滚：

```sh
cac rollback 'harden 返回的 deployment ID'
```

回滚恢复所拥有的设置、wrapper 和状态指针，保留后来的无关设置；不删除用户会话或私有副本。损坏的副本拒绝原地“修复”，需先检查归属。停用扩展不能撤销已经修改的进程内 API，应关闭并重启该专用窗口。

## 已测与未测

- 自动测试覆盖 facade 身份稳定性、宿主 API 不改写、遥测关闭、wrapper 配置固定、面板/侧栏 CSP、本地路径限制、未知版本/符号链接拒绝、模块加载边界和普通窗口误激活拒绝。
- 两份真实插件副本覆盖内容检查、原目录不变、真实遥测函数开关、入口和 wrapper 漂移拒绝、回滚保留无关设置及再次应用。后端真实 binary 仍在临时 HOME/禁网沙箱执行 --help。
- 历史外层禁网沙箱 GUI 试运行失败：在禁止 IP 网络、允许 Unix IPC、禁止 security/open 的外层沙箱内，VSCode 1.140.0 的 Electron GPU/网络/渲染子进程出现 sandbox initialization failed，未形成面板证据。保留失败输出 `evidence/vscode-ui-2.1.304.json`；没有关闭 Electron 自身沙箱重试。
- 本机新增无外层沙箱测试：VSCode 1.140.0 + 插件 2.1.304 真实激活、面板创建与全部宿主自检通过，观察到 machineId/sessionId/CSP 适配。使用临时 HOME/配置与拒绝请求的测试 HTTP 代理，保留 Electron 自身沙箱；这不是 OS 禁网。证据 `evidence/vscode-ui-local-2.1.304.json`。没有登录或发送 prompt，面板创建不等于逐项视觉/交互验收。
- 必须在部署机器完成完整面板渲染、登录/历史/取消、开发工具兼容性、Guard 断路及 TUN/DNS 验收；结合 `vscode audit` 的 host loaded/activated、自检及读取计数，不能只看完整性检查成功。
- 未审计登录后全部请求，不保证账号不可关联，不保证所有未知遥测或任意原生读取被拦截。

复现真实源码离线测试：

```sh
node scripts/verify-vscode-extension.cjs '/actual/extension-directory'
```

GUI 脚本默认保留旧外层沙箱研究路径；加 `--local-gui` 使用本机独立窗口和拒绝转发的代理，不提供 OS 网络隔离。正式账号验收仍使用上述受保护入口。

架构参考：[VSCode 扩展宿主](https://code.visualstudio.com/api/advanced-topics/extension-host)、[独立实例命令行参数](https://code.visualstudio.com/docs/configure/command-line)、[VSCode 环境 API](https://code.visualstudio.com/api/references/vscode-api#env)。
