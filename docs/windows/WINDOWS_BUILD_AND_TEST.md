# CC Care Windows 版：构建、验收与进度

Windows 版和 Mac 版在同一个 main 分支上，共用一套核心（`runtime/`）。
系统相关的部分放在 `runtime/platform/`，每项功能在各平台能不能用，统一记在
`runtime/platform/support.cjs`：

- **可用**：已在该系统的真机上验收。
- **预览**：代码已完成、自动测试通过，还没在真机上验收。
- **暂不支持**：后台直接拒绝，界面上不提供入口。

只要发售所需的核心功能（环境管理、出口节点、后台保护、打开 Claude、激活）
还有一项不是“可用”，Windows 安装包就只能打成**预览版**：文件名带 `-preview`，
App 顶部会显示提示。预览版不能销售或公开发布。

## 当前进度

| 功能 | Windows | 说明 |
|---|---|---|
| 环境管理 | 预览 | 进程身份、私有文件、会话检查已接入 Windows 组件 |
| 出口节点与订阅 | 预览 | 内置 Mihomo 由仓库源码编译；网卡只信任 Windows 组件给出的结果 |
| 后台保护与出口核验 | 预览 | `guard serve` 在 Job 对象中运行；停止时先请 Guard 自己清理再退出 |
| 开发下载加速 | 预览 | 只支持“本机网络”通道（Windows 没有沙箱挡住中转监听口） |
| 商业版激活 | 预览 | 与 Mac 同一套兑换码、租约和激活服务（Rust 实现） |
| 在终端打开 Claude | 暂不支持 | 等待下面两项 |
| 专用 Firefox | 暂不支持 | 同上 |
| 严控模式 / 严格容器 | 暂不支持 | 见“后续计划” |

### 打开 Claude 之前还缺的两块

这两块都需要在 Windows 电脑上实际运行 `claude.exe` 才能做和验证：

1. **设备信息保护的离线核验**：Mac 上每个 Claude 程序都要先离线跑一遍核验脚本
   （`scripts/verify-native-privacy.cjs` 等），证明隐私替换在这个程序里生效。
   Windows 需要对应的核验流程。
2. **浏览器交接**：Claude 登录时会打开浏览器。Mac 上由专用 Firefox 接手；
   Windows 上没有之前，登录会打开日常浏览器、不经过保护线路，所以先不放行。

### Gemini 原方案中撤下的部分

按程序设置 WFP 规则的“严控防旁路”已撤下，不再构建、不再提供入口：

- 只管 `claude.exe` 一个程序，Claude 启动的 bash、git、curl 等不受限制；
- 规则按程序路径生效，会连带断掉日常用的 Firefox；
- 控制管道对所有登录用户开放，同一个用户的程序就能解除规则。

`windows-native/cmd/cccare-wfp-service` 的代码暂时保留，供以后“专用账户 + 系统服务”
方案参考调用 WFP 的部分。

## 后续计划

1. Windows 版设备信息保护核验和浏览器交接（需要 Windows 电脑）。
2. 严格容器模式：沿用 Mac 的设计，OrbStack 换成 Docker Desktop，镜像换成 x64 版 Claude。
3. 严控模式：Claude 在专用 Windows 本机账户下运行，由 CC Care 的系统服务按账户设 WFP 规则，
   只放行 Guard 端口，同一用户的程序改不了。安装时需要一次管理员授权。

## 构建

需要：Node.js 22 x64、固定版本 Go 1.26.8（用 `CAC_GO` 指定）、Rust 与 MSVC 生成工具（Tauri 2）。
不再需要下载 Mihomo 的 Windows 版：构建脚本用仓库里已核对哈希的 Mihomo 1.19.32 源码自己编译，
并把源码包、许可证随 App 一起分发。

```powershell
$env:CAC_GO = "C:\go1.26.8\bin\go.exe"
.\scripts\windows\build-win-app.ps1 -NodeExe "C:\Program Files\nodejs\node.exe"
```

只想检查打包内容（在 Mac 或 Linux 上也能跑，Go 交叉编译）：

```sh
CAC_GO=$PWD/.build/toolchains/go1.26.8/bin/go node scripts/windows/stage-win-core.cjs /tmp/win-stage
```

输出目录里的 `windows-build.json` 写明了这次构建是 `preview` 还是 `release`。

## 自动测试

GitHub Actions 的 `windows` 任务在真实的 Windows 虚拟机上运行：

- `test/windows-native.test.cjs`：进程身份、命令行解析、NTFS 权限（ACL）保护与拒绝、
  创建环境、网卡列表；
- `test/windows-platform.test.cjs`、`test/platform-support.test.cjs`；
- 交叉检查 `stage-win-core.cjs`。

这些只证明系统接口用对了，不等于代理、Claude、安装包或真实网络的验收。

## 真机验收清单（预览版 → 可用）

每项通过后，把 `support.cjs` 里对应功能的 `win32` 改成 `available`，并记录日期和机器。

1. **环境管理**：安装后新建环境、改名、归档、恢复；重启电脑后状态正确。
2. **出口节点**：导入订阅，选节点，网卡列表只出现真实的以太网或 Wi-Fi（开着 Clash TUN 时也一样）。
3. **后台保护**：启动保护到“已核验”；拔网线或换 Wi-Fi 后被拦截并能恢复；停止保护后
   任务管理器里没有残留的 `mihomo.exe` 和 `node.exe`。
4. **激活**：用一个兑换码激活，断网后重开 App 仍然有效；移除授权后释放名额。
5. **打开 Claude**（完成上面两块之后）：终端打开 Claude，登录走专用浏览器，
   用 `scripts/windows/verify-win-dns-leak.ps1` 确认没有经系统 DNS 查询。
