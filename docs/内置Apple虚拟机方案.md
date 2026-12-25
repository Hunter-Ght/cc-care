# CC Care 容器后端第三期：内置 Apple Virtualization 轻量虚拟机方案（P3-1）

日期：2026-12-22  
适用范围：macOS（Apple Silicon，macOS 14+），承接 [容器后端设计.md](容器后端设计.md) 第一/二期、[隔离容器主力化迭代方案.md](隔离容器主力化迭代方案.md)（0.37.0 V1 镜像与 Claude 程序解耦）与 [容器宿主机执行桥方案.md](容器宿主机执行桥方案.md)。  
状态：设计方案（供评审与分工作包排期，暂未开发）。

---

## 一、背景与设计目标

0.37.0 已将隔离容器确立为 macOS 新环境的主力模式，并将 Linux 版 Claude 二进制从镜像中解耦，同时补齐了宿主机受控执行桥、附加共享目录与 Git Worktree 支持。但当前容器后端仍存在三个结构性痛点：

1. **外部软件硬依赖**：用户必须自行安装并常驻 OrbStack 或 Docker Desktop，首次使用门槛高；商业版也无法向非技术用户提供开箱即用的体验。
2. **内核指纹特征残留**：在 OrbStack 下运行的容器内执行 `uname -r` 可见 `6.x.x-orbstack` 内核版本串，暴露了第三方容器虚拟机环境特征。
3. **不能走「每环境一台桌面 VM」的重路线**：CC Care 的核心场景是「单台 Mac 上同时运行 2–5 个独立隔离环境 + 高频 Cindy 并发任务 / Orca 多窗口」。若直接照搬 Claude-Cage 的「1 环境 = 1 台独立 Debian VM（每台 2–8 GiB 内存）」，3 个环境并行就会吃掉 6–12 GiB 内存，且每次冷启动要等整台虚拟机引导。

### 核心目标（五条硬标准）
1. **免装 OrbStack / Docker Desktop**：CC Care 内置轻量虚拟化引擎，首次点击“准备内置虚拟机”即可使用，彻底摆脱第三方容器软件依赖。
2. **纯原生 Debian 内核**：彻底消除 `orbstack` 内核版本串（`uname -r` 为标准 Debian arm64 内核，例如 `6.12.x-arm64`）。
3. **极省内存 + 亚秒级会话启动**：无论同时开启 1 个还是 5 个独立环境，整台 Mac 永远只运行 **1 台无头共享轻量 Linux VM**，空载内存 ~200–300 MB，新开终端/Cindy 会话耗时与当前容器相当（< 1 秒）。
4. **100% 沿用现有设备指纹与登录态（平滑无损迁移）**：从 OrbStack 切换到内置虚拟机时，**不更换 `strict/identity.json`（主机名、MAC、machine-id、Linux 用户名），不要求重新登录 `.credentials.json`**，所有现有环境配置、附加目录与宿主机执行桥配置原样继承。
5. **不推翻现有隔离架构，后端可插拔**：保留现有 `strict-container.cjs` 的容器编排、隔离自检、单端口边车（`egress` / `ide-bridge` / `host-bridge`）和 V1 只读二进制挂载；将容器运行时抽象为可插拔后端（`embedded-vz` 默认首选，`orbstack` / `docker-desktop` 保留兼容，未来可接入 macOS 26 `apple/container`）。

---

## 二、架构选型对比（为什么选单台共享 VZ VM + 容器引擎）

先对比业界与苹果生态的三条主流虚拟化路线（已对照调研 `Claude-Cage v0.2.8` 源码 `internal/vm/lima.go`、`internal/cage/resources.go`、`internal/cage/resource_limits.go`）：

| 对比维度 | **方案 A：内置单台共享轻量 Apple VZ VM + 容器引擎（推荐）**<br>（等价于“CC Care 自带极简内置版 OrbStack”） | **方案 B：每环境一台独立轻量无头 VZ VM**<br>（类 Claude-Cage 路线） | **方案 C：macOS 26 原生 `apple/container`**<br>（Apple Containerization micro-VM） |
|---|---|---|---|
| **实例拓扑** | 整机 **1 台无头 Debian VZ VM**（内嵌 `containerd`/`nerdctl` 或精简 `dockerd`），各环境在 VM 内跑独立 Linux 容器 | 每个环境各自启停 1 台独立 Debian VZ VM，通过 SSH/vsock 跑 `claude` | 每个容器直接由系统起一个独立极轻量 Linux micro-VM |
| **多环境内存占用**<br>（3–5 个环境并行） | **最省：约 0.8–1.5 GiB 总计**<br>底座空载 ~200–300 MB，每增 1 环境只多 1 个 `claude` 进程 | **线性翻倍：2–4+ GiB**（若含桌面如 Cage 则 6–12 GiB） | **极省：每容器几十 MB 底座** |
| **新会话冷启动** | **极快（< 0.5–1 秒）**，VM 常驻后台按需拉起容器 | **较慢（3–6 秒）**，每次开新环境需引导内核与 systemd | **快（< 1 秒）** |
| **系统版本兼容** | **macOS 14+（Apple Silicon）全兼容** | **macOS 14+ 全兼容** | **仅限 macOS 26+（硬伤）**，老系统商业版用户不可用 |
| **现有隔离代码复用** | **> 90% 复用**：现有 `egress`/`ide-bridge`/`host-bridge`/V1 二进制挂载/自检几乎原样工作 | **需推倒重写**：容器网络、边车、数据卷全部改写为 VM/vsock 模型 | **中等改造**：需重写内部网络与边车编排 |
| **OrbStack 设备指纹继承** | **100% 原样继承**（`identity.json` 与 `.credentials.json` 零变动） | 需处理 VM 级 `vz-identifier` 与内核层差异迁移 | 可继承应用层身份 |
| **环境间隔离强度** | 容器级强隔离（独立 net/pid/mnt/uts/ipc Namespace + 独立内部网桥 + 独立身份/凭据），对 Anthropic 服务端与多台物理机等价 | 硬件/内核级隔离（不共享 Linux 内核） | 硬件/内核级隔离 |

**选型结论**：CC Care 的终端、专用 VSCode、Cindy、专用 Firefox 全部运行在 Mac 原生，Linux 侧只需承载轻量无头 `claude` 二进制，因此 **方案 A 是内存、启动速度、兼容性、研发成本与安全隔离的最优解**。同时通过后端抽象层 `runtime/strict-runtime-backend.cjs`，把 `embedded-vz` 设为默认引擎，保留 `orbstack` / `docker-desktop` 兼容，并为未来 macOS 26 普及后平滑接入 `apple/container` 留好接口。

---

## 三、方案 A 核心技术架构

```mermaid
flowchart LR
  subgraph Host["macOS 宿主机 (CC Care)"]
    CLI["bin/claude (终端 / Cindy / VSCode)"]
    Guard["环境 A Guard (127.0.0.1:P_a)"]
    GuardB["环境 B Guard (127.0.0.1:P_b)"]
    Gates["单会话 Gate (IDE WS / Host Bridge MCP)"]
    Engine["cccare-vz-helper (Apple Virtualization.framework)"]
    Store["~/.cac/software/claude-code-linux (只读)"]
  end

  subgraph VM["单台共享无头 Debian VZ VM (无直连外网网卡)"]
    DockerAPI["containerd / 精简 dockerd (via vsock)"]
    subgraph EnvA["环境 A 内部隔离网桥 (internal)"]
      WorkA["Workload A (hostname-A / MAC-A / user-A)"]
      EgA["egress-A (vsock -> Guard A)"]
      HbA["host-bridge-A (vsock -> Host Gate A)"]
    end
    subgraph EnvB["环境 B 内部隔离网桥 (internal)"]
      WorkB["Workload B (hostname-B / MAC-B / user-B)"]
      EgB["egress-B (vsock -> Guard B)"]
    end
  end

  CLI -->|"vsock 容器 API"| DockerAPI
  Store -->|"VirtioFS (ro)"| WorkA
  Store -->|"VirtioFS (ro)"| WorkB
  WorkA --> EgA
  EgA -->|"Virtio vsock (无外网)"| Guard
  WorkA --> HbA
  HbA -->|"Virtio vsock (Bearer 鉴权)"| Gates
  WorkB --> EgB
  EgB -->|"Virtio vsock (无外网)"| GuardB
```

### 3.1 虚拟化底座选型（零 GPL 红线）

严格遵守 `AGENTS.md` 的第三方许可约束：**禁止引入任何 GPL 源码**，仅允许 MIT / Apache-2.0 组件或独立可执行程序。

候选虚拟化引导器对比：
1. **首选：`vfkit`（Apache-2.0，Go + Apple Virtualization.framework）或自研精简 Swift `cccare-vz-helper`（原生直接调用 `Virtualization.framework`）**：
   - **推荐自研极简 Swift `cccare-vz-helper`（~400–600 行 Swift，零外部依赖）**：
     - CC Care 自身就是原生 Swift/macOS App，直接用 Apple 官方 `Virtualization.framework`（`VZVirtualMachineConfiguration`、`VZLinuxBootLoader`、`VZVirtioFileSystemDeviceConfiguration`、`VZVirtioSocketDeviceConfiguration`、`VZVirtioBlockDeviceConfiguration`、`VZVirtioMemoryBalloonDeviceConfiguration`）编译成独立 helper 二进制，**无需内嵌庞大的 Lima 及其 30+ Go 依赖，体积仅 ~1–2 MB**！
     - 天然支持 Apple 原生 `VZDiskImageStorageDeviceAttachment`（APFS 稀疏镜像）、VirtioFS 动态/静态目录共享、Virtio `vsock` 多路复用（宿主机与 Guest 直接字节流通信，**连 VM 网卡都不需要分配宿主机 NAT IP**！）。
     - 许可证完全自主，无第三方升级维护负担，与现有 `NetworkHelper.swift` 的打包签名路径一致。
   - **备选参考**：若需快速验证原型，也可参考 `Lima`（Apache-2.0，见 `Claude-Cage/internal/limaembed`）或 `vfkit`（Apache-2.0）对 Linux kernel + initrd 启动参数与 `vz` 生命周期的坑点处理。

### 3.2 VM 镜像、内核与容器运行时（与 V1 解耦协同）

- **内核与根文件系统**：
  - 使用官方固定版本的 **Debian 13 (`trixie`) arm64 标准内核 (`vmlinuz`) + 精简 `initrd` + 最小 `rootfs`（~120–180 MB 压缩包）**，构建配方公开可审计，发布清单强制 **SHA-512 校验**（可由 CC Care 维护固定校验和清单，支持慢网本地文件导入，复用 0.37.0 V2 的校验思路）。
  - `uname -r` 为标准官方 Debian 内核版本串（如 `6.12.x-arm64`），**完全不含 `orbstack`、`lima`、`docker` 或 `cccare` 字样**。
- **VM 内容器运行时**：
  - 优先内置精简 **`dockerd`（Apache-2.0，Moby/Docker Engine）** 或 **`containerd` + `nerdctl`（Apache-2.0）**：
    - 推荐 **`dockerd`（仅开 Unix socket，经 `vsock` 暴露给宿主机 `strict-container.cjs`）**，理由：100% 兼容现有的 `docker --host unix://<vsock-proxy.sock>` 命令、`--internal` 网桥、`--mac-address`、`--mount`、`--cap-drop ALL`、`--read-only` 与全部 95+ 项现有单测，**无需为 `nerdctl` 踩网络别名/卷初始化/参数差异的坑**！
  - **镜像分层协同 V1**：工作负载基础镜像仍复用当前的无 Claude 精简镜像 `cccare-strict:6`（只含 Debian locales/tzdata/git/socat），在 VM 首次启动时内置预装或本地构建一次；Linux 版 `claude` 二进制继续由宿主机 `~/.cac/software/claude-code-linux/<v>/<arch>/claude` 经 VirtioFS 只读挂进 VM 再只读挂进容器。

### 3.3 网络架构：物理级“零直连外网” + Virtio `vsock` 边车

这是相比 OrbStack **安全性跃升最大** 的一环：

1. **共享 VM 本身不配置 `VZNATNetworkDeviceAttachment`（无宿主机 NAT 网卡）**：
   - 共享 VM 只有 `lo` 与内部 Docker bridge，**从虚拟硬件层就没有直连宿主机 LAN、Clash TUN、公网 IP 或 UDP/DNS 的网卡**！
   - 即便容器引擎配置出错，VM 里的任何进程物理上也无法绕过 Guard 联网。
2. **所有合法流量全部走 Virtio `vsock` 精确点对点转发**：
   - **控制面**：宿主机 `cccare-vz-helper` 将本机私有 `0600` Unix socket `~/.cac/vz/docker.sock` 经 `vsock` 固定端口（如 `vsock:2375`）转发到 VM 内 `dockerd` Unix socket。
   - **每环境出口（`egress`）**：宿主机侧按需在 `cccare-vz-helper` 为已启动的环境注册 `vsock` 端口映射（只允许转发到已验证的 `127.0.0.1:<env.guardPort>`），VM 内的 `egress-<env>` 无特权边车只需 `socat TCP-LISTEN:3128 -> VSOCK-CONNECT:2:<port>`，**彻底消灭 `host.docker.internal` 与 Docker 默认 `bridge` 网卡**！
   - **单会话桥接（`ide-bridge` / `host-bridge`）**：同样通过按会话动态分配并鉴权的 `vsock` 端口映射到宿主机回环 Gate（保留 Bearer 令牌与 WebSocket 令牌校验，会话退出立即撤销 `vsock` 映射并销毁边车）。
3. **与 P3-2（以太网帧级 gvisor 网络栈）的演进关系**：
   - 在上述无 NAT 网卡 + `vsock` 架构下，容器已经完全无法发起直连 IP / UDP / DNS / IPv6，且复用现有全部 Guard 校验逻辑。
   - 后续若需进一步支持「原生协议级代理（非仅 HTTP CONNECT）」或让容器内看到完整虚拟网卡栈而不依赖 `HTTP_PROXY` 环境变量，可在 VM 上挂载 `VZFileHandleNetworkDeviceAttachment`（纯以太网帧 socketpair）并在宿主机接入 `gvisor` 网络栈（P3-2），与本方案底座完全兼容、无需推倒重来。

### 3.4 文件系统共享（VirtioFS 最小挂载面）

严禁像 Docker Desktop / OrbStack 那样把宿主机 `/Users` 整棵树直接通过 VirtioFS 暴露进共享 VM：

- **动态按需挂载 / 精确目录白名单**：
  - `Virtualization.framework`（macOS 13+）支持 `VZMultipleDirectoryShare`，且允许在 VM 运行时动态增删分享目录（或按环境白名单管理共享表）。
  - 仅挂载三类经过 `forbiddenMount` 审计的精确路径：
    1. 只读共享：`~/.cac/software/claude-code-linux`（仅此子目录，不含其他 `.cac` 数据）；
    2. 按需挂载的工作目录与已授权的 `extraMounts`、linked git worktree `commondir`、只读技能/配置路径；
    3. 当前运行环境的 `envs/<n>/claude-config`（挂载到独立前缀，由容器层只暴露给对应环境的容器，绝不跨环境可见）。
  - 宿主机 `/`、`$HOME` 本体、`/System`、`/Applications`、`~/.ssh`、`~/.aws`、钥匙串、TCC、以及未运行的环境目录**在 VirtioFS 层根本不可见**（双重保险：VirtioFS 层隔离 + 容器 `assertWorkload` 隔离）。
  - 注意：`VirtioFS` 的目录名/路径与 macOS 同路径映射，配合 `strict/run/` 临时 MCP 配置文件与 `passwd`/`group` 覆盖文件（独立目录 `~/.cac/vz/mounts/<env>/` 只读传入），保持 Cindy/VSCode 路径 100% 一致。

### 3.5 内存与磁盘资源预算（高频多环境友好）

- **内存预算（单 VM 共享）**：
  - VM 配置上限默认：`min(4 GiB, max(2 GiB, floor(HostRAM / 4)))`（用户可在「设置与帮助 › 隔离容器软件」手动调整 1–8 GiB，下限 1 GiB）。
  - Linux Guest 实际按需分配物理页，无桌面无浏览器，**空载仅占 ~200–300 MB 物理内存**；同时跑 3–5 个 `claude` CLI 会话通常总计仅 0.8–1.5 GiB。
  - **空闲自动停机（Idle Auto-Stop）**：当所有环境都没有活跃容器会话超过 **10 分钟**（可配置或关闭）时，`cccare-vz-helper` 优雅关闭共享 VM（ACPI poweroff），物理内存立刻回落到 **0 MB**；下一次启动任意环境会话时自动拉起 VM（冷启动 ~1.5–2.5 秒），**完全不影响宿主机后台 Guard 的持续运行**。
  - **不盲目开启激进内存气球回收**：吸取 `Claude-Cage #1727` 在 Apple Silicon `vz` 上气球回收反增 RSS 的实测教训，默认以合理的 VM 内存上限 + Guest 内轻度 `zram`（256–512 MB）+ 空闲自动关机控内存，待实测确认后再决定是否启用 `VZVirtioTraditionalMemoryBalloonDevice`。
- **磁盘预算**：
  - 根系统盘（只读 squashfs / ext4 镜像）：~180–250 MB（所有环境共用一份）。
  - 可写数据盘（存放 `cccare-strict:6` 镜像层与各环境容器 home 卷）：使用 APFS 稀疏文件（`ftruncate` sparse `raw` 或 macOS 26 `asif`），逻辑上限默认 16 GiB（可扩至 64 GiB），**实际初始仅占 ~300–500 MB**，支持定期 `fstrim` 回收空间。
  - 路径固定在 `~/.cac/vz/`（权限 `0700`），完全纳入 `runtime/storage.cjs` 空间统计与清理管理。

---

## 四、设备指纹与 OrbStack 无损平滑迁移（核心关切）

用户最关心的问题：**“从 OrbStack 换到内置 Apple VZ 后，已经在用的环境和账号会不会改设备指纹、要重装重登？”**

**答案：不会。设计上保证 100% 无损继承：**

| 设备身份 / 状态要素 | OrbStack 下存储位置 | 切换到 `embedded-vz` 后 | 是否变化？ |
|---|---|---|---|
| 主机名 (`hostname`) | `envs/<n>/strict/identity.json` | 直接读取同一文件 | **完全不变** |
| 网卡 MAC (`mac`) | `envs/<n>/strict/identity.json` | 直接读取同一文件传给容器 `--mac-address` | **完全不变** |
| `/etc/machine-id` | `envs/<n>/strict/identity.json` | 直接只读挂载同一文件 | **完全不变** |
| 容器 Linux 用户名 | `envs/<n>/strict/identity.json` | 直接读取同一文件生成 `/etc/passwd` | **完全不变** |
| Claude 登录态与历史 | `envs/<n>/claude-config/.credentials.json` & `.claude.json` | 直接挂载同一宿主机目录到 `/home/<user>/.claude` | **完全不变，免重新登录** |
| 宿主机执行桥 / 附加目录 | `envs/<n>/strict/host-bridge.json` & `extra-mounts.json` | 直接读取同一配置 | **完全不变** |
| 出口 IP / 时区 / 语言 | Guard + `region.cjs` | 完全独立于容器引擎 | **完全不变** |
| Linux 内核版本串 (`uname -r`) | `6.10.x-orbstack` | `6.12.x-arm64`（标准 Debian 内核） | **正向优化**（去掉第三方虚拟化特征串） |
| 容器 home 数据卷（`~/.cache`、`~/.gitconfig`） | OrbStack 内部命名卷 | 可选导出 `tar` 导入到新 VM 数据卷，或按 uid 1000 模板重新初始化（不影响登录与会话历史） | 仅缓存层，可无感迁移 |

### 迁移交互约束（遵循 `AGENTS.md` 安全规则）
- **绝不静默切换运行时**：老环境在 `strict/state.json` 里记录了原运行时（`contexts: ['orbstack']`）。升级带内置 VM 的新版 App 后，老环境继续用 OrbStack 正常工作；用户在「隔离容器软件」或「运行环境」页面**显式点击「切换到内置虚拟机…」**（走一次确认流程：检查无运行中容器 → 迁移可选的 home 卷缓存 → 改写运行时绑定 → 自检验证）才完成切换。
- **新环境默认使用 `embedded-vz`**：全新安装 CC Care 的 Mac 无需装 OrbStack 即可直接完成首次设置。

---

## 五、打包体积、Entitlements 与签名策略（关键坑点）

1. **虚拟化权限（Entitlement）**：
   - 调用 `Virtualization.framework` 的进程二进制（`Contents/Resources/cccare-vz-helper`）**必须**携带 entitlement：`com.apple.security.virtualization = true`。
   - **本地 ad-hoc 签名实测验证（WP1 首要技术 spike）**：Apple Silicon macOS 允许对携带 `com.apple.security.virtualization` 的本地 ad-hoc 签名二进制运行 `Virtualization.framework`（`codesign --force --sign - --entitlements macos/vz-helper.entitlements`）；需在 WP1 第一步在真实目标 Mac 上实测 ad-hoc 签名 + Gatekeeper 首次放行后的可用性，并同步更新 `scripts/sign-mac-app.sh` 与 `scripts/verify-mac-bundle.cjs`（在生成资源清单前签名 `cccare-vz-helper` 并校验其 entitlements）。
2. **控制 DMG 体积（不塞大镜像）**：
   - `CC Care.app` 只随包内置编译好的 `cccare-vz-helper`（~1–2 MB）和固定校验和清单（JSON）；
   - Debian 内核 + rootfs（~180 MB 压缩包）与 Linux Claude 二进制（~200 MB）都在用户首次点击「准备内置虚拟机」时经 HTTPS 校验下载（遵守 `download` TLS 信任作用域，不跳过校验，支持「从本地文件导入…」给慢网 Mac 使用）。
   - 结果：`CC-Care-<version>-macOS-arm64.dmg` 保持在 **~72 MB** 左右，不膨胀。

---

## 六、安全边界与不变量核对

对照 `AGENTS.md` 逐项确认：
- **零外网逃逸**：共享 VM 不挂 `VZNAT` 网卡，所有网络出站仅经 `vsock` 指向已校验的本环境 Guard；自检脚本（16 项 `SELFTEST_NAMES`）全部在 `embedded-vz` 中跑通并作为就绪证据。
- **单端口无特权边车不变**：`egress`、`ide-bridge`、`host-bridge` 均保持 `--read-only --cap-drop ALL --security-opt no-new-privileges --user 1000:1000`。
- **宿主机执行桥策略不变**：Fail-Closed 白名单、15s SSE 保活、前后台进程组清理、全模式尊重项目外读写开关。
- **权限最小化**：`~/.cac/vz/` 目录 `0700`、socket `0600`、磁盘镜像与元数据均走 `local-data-fs.cjs` 原子写 + `fsync`；`cccare-vz-helper` 仅由当前用户运行，无需 root/sudo，不安装任何系统内核扩展（kext）或 `launchd` root daemon。
- **零 GPL**：全部组件使用 Swift/Apple SDK + Apache-2.0 / MIT，来源与许可记入 `THIRD_PARTY_NOTICES.md`。

---

## 七、分期实施里程碑（WP1–WP4）

| 工作包 | 核心内容 | 交付与验证门槛 |
|---|---|---|
| **WP1：底座 Spike 与 `cccare-vz-helper`** | 用 Swift 编写 `macos/VZHelper.swift`（`Virtualization.framework` 启动 pinned Debian arm64 内核 + rootfs、VirtioFS 挂载、Virtio `vsock` 端口转发、优雅关机与空闲超时）；验证 ad-hoc 签名 `com.apple.security.virtualization` 在真实 Apple Silicon Mac 可启动并运行 `dockerd`。 | 真机实测：启动耗时 < 3 秒、空载 RSS < 350 MB、`uname -r` 无 `orbstack`、`vsock` 转发连通、无外网网卡时 `curl 1.1.1.1` / UDP / DNS 全部失败。 |
| **WP2：运行时抽象层与容器全链路对接** | 抽离 `runtime/strict-runtime-backend.cjs`，将 `strict-container.cjs` 改为按后端分发（`embedded-vz` / `orbstack` / `desktop-linux`）；接入 `egress` / `ide-bridge` / `host-bridge` 的 `vsock` 转发；复用 V1 `container-cli.cjs` 只读挂载；补齐下载校验与离线文件导入。 | 全量单测 + 真实回环测试通过；真机实测 16 项 `strict-selftest` 全部通过；真实 Cindy + VSCode + 宿主机执行桥 + 终端登录对话端到端跑通。 |
| **WP3：桌面 UI、迁移向导与空间管理** | 在「隔离容器软件」页新增「内置虚拟机（推荐）」状态卡、一键准备/下载进度/离线导入、内存上限与空闲休眠设置；为现有 OrbStack 环境提供「平滑切换到内置虚拟机」确认向导（保留 `identity.json` 与 `.credentials.json`）；接入 `storage.cjs` 磁盘占用查看与清理。 | 商业版/个人版 `swiftc -typecheck` 与 `verify-strict-ui.swift` 通过；真机实测从 OrbStack 切换到 `embedded-vz` 后免重登、主机名/MAC/用户名完全不变。 |
| **WP4：加固、打包与真机多环境压测** | 更新 `scripts/build-mac-app.sh`、`scripts/sign-mac-app.sh`、`scripts/verify-mac-bundle.cjs`、`scripts/desktop-distribution-files.json`；多环境并发压测（同时开 3 个环境 + Cindy 多任务 + 休眠唤醒 + 异常杀进程防僵尸 VM 恢复）；评估是否同步推进 P3-2（gvisor 帧级代理）。 | DMG 打包校验通过；真机 3 环境并发内存、唤醒恢复与异常清理验收报告记入 `docs/verification/README.md`。 |

---

## 八、待用户拍板的 3 个小决定（动手 WP1 前确认即可）

1. **空闲自动休眠默认时长**：建议 **10 分钟无活跃容器自动关机释放内存**（下次启动约 2 秒自动拉起，Guard 不中断），也可以设为 30 分钟或默认常驻。
2. **老 OrbStack 用户的升级策略**：建议**不自动切换**，保留 OrbStack 正常使用，在设置页提供一键「平滑切换到内置虚拟机（保留指纹和登录）」，新装用户直接默认内置虚拟机。
3. **Intel Mac 是否覆盖**：当前 CC Care 仅分发 `macOS-arm64`（Apple Silicon）。本方案专注 Apple Silicon `Virtualization.framework`，不额外维护 Intel QEMU 分支（降低包体与复杂度）。
