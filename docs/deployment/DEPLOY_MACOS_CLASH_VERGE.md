# 在另一台 Mac 上部署 CAC Managed

适用：Node.js 22+、本地 VSCode 官方 Claude Code 插件、使用 Mihomo 的 Clash Verge / Verge Rev 或 Clash Party。桌面预览 0.10.0 名称为 CC Care，不是上游正式版。先读本文件、AGENTS.md 和[后台运行与客户端切换](../../macos/后台运行与Clash客户端.md)。

以下保留历史文件名与 `cac` 命令。新增 Party 路线必须先明确客户端，读取它自己的控制接口与当前订阅关联的 JavaScript 覆写；不能沿用 Verge 的路径或凭据。写入后在所选客户端手动重载并核对实际链路。客户端切换先关闭专用会话、停止 Guard，并恢复和重载旧部署。GUI 可退出，已部署后台与所选 Clash 核心仍需运行。

## 1. 获取与安装

可传输整个源码目录（不要传 node_modules、dist 中无关包或本机私密配置），在目标 Mac 运行：

```sh
npm ci --ignore-scripts
node bin/cac.cjs doctor
```

也可复制 `dist/claude-cac-2.0.0-preview.5.tgz` 及 `.sha256`，在相同目录核对并安装：

```sh
shasum -a 256 -c claude-cac-2.0.0-preview.5.tgz.sha256
npm install -g --ignore-scripts ./claude-cac-2.0.0-preview.5.tgz
cac doctor
```

本文件后续使用 `cac`；源码方式可用 `node bin/cac.cjs` 替代。安装本身不改系统代理、账号、Clash、VSCode 或 shell PATH。

2026-10-24 源码修订：Guard LaunchAgent 明确使用 `ProcessType=Interactive` 和真实 Node 可执行路径，避免按普通后台任务调度需要即时响应的保护服务。已有安装不会自动更新；更新时先停服务，再重新 deploy plan/apply/start。另一台 Mac 的旧 Python Guard 已通过独立修复脚本恢复，修复记录在源码目录之外的 `../support/GUARD后台修复说明.md`，不能混当 CAC 全套目标机验收。旧安装包和已构建的 App 不会自动包含此源码修订，使用前核对打包日期。

preview.4 新增 [本机 VSCode 插件宿主加固](../protection/VSCODE_PROTECTION.md)。需要覆盖插件自身标识与遥测时，应在完成后端隐私验证后执行 `vscode harden/open`，不能仅设置原窗口 wrapper 就宣布完成。本模式仍属实验性，本机真实激活/面板创建已通过，账号与完整交互仍待验收。需要保护 OAuth 时，先按 [BROWSER_LOGIN.md](../protection/BROWSER_LOGIN.md) 配置专用浏览器，再 harden。选择此模式时，普通 VSCode settings 无须修改，先仅部署真实 Verge 脚本和服务，再由 harden 创建专用设置。

部署过程中需要用户提供的是这台电脑上要固定的**具体节点名称和预期国家代码**。不要根据旗帜、节点排序或本文 US 示例猜测用户选择。安装 Claude/VSCode、获取网络节点和登录账号由目标机环境提供。

新版加入 DNS、IPv6 与 TUN 分层保护，先读 [NETWORK_PROTECTION.md](../protection/NETWORK_PROTECTION.md)。选择 preserve/strict/fallback 后，在部署命令追加 `--network-policy '/actual/path/to/policy.json'`，并同时提供持久脚本。重视 DNS 出口一致性时推荐 strict 示例；系统 IPv6 Off、活动服务 DNS 和浏览器仍须单独处理与验收，不能只开 TUN 就当作完成。

## 2. 确认目标机环境

`cac doctor` 是只读检测，会输出内核版本、候选配置路径和当前用户控制 socket；不打印 controller secret。确认实际使用的是 Verge 还是 Verge Rev，使用实际活动配置及持久扩展脚本。

检查并保留现有 CAC/Guard、Claude hooks、VSCode wrapper、普通订阅和分流。已有配置冲突时先研究归属，不能覆盖别人的启动器。Managed 环境的 `.claude` 目录独立，不复制另一台电脑的账号或凭证。

从当前控制器查询 `/proxies`，找到目标具体叶子。Selector 可作路由根，但最终叶子必须明确；自动组和隐藏的 dialer 链在本版会被拒绝。端口不是固定要求，以下 `17899/17900` 仅示例，必须先查占用。

如 controller 需要鉴权，可从实际配置复制单个 secret 至私有文件：

```sh
cac secret import --from '/absolute/path/to/active-config.yaml' --to "$HOME/.cac/secrets/controller"
```

已有目标文件时此命令拒绝覆盖。不要把 secret 写入仓库、聊天或命令行参数。若当前 Unix socket 无需鉴权，可省略 `--secret-file`。

## 3. 创建环境

用目标电脑真实值替换下面的节点、国家和 UID。请勿原样执行占位符：

```sh
cac env create work \
  --node '用户选择的具体叶子名称' \
  --country US \
  --controller-socket '/var/run/clash-verge-service/users/LOCAL_UID/verge-mihomo.sock' \
  --secret-file "$HOME/.cac/secrets/controller" \
  --upstream http://127.0.0.1:17899 \
  --guard-port 17900
```

HTTP 控制器可改用 `--controller http://127.0.0.1:实际端口`。受保护模式必须提供可用控制接口，不能只检测 mixed-port 后宣称节点固定。

VSCode 默认使用插件配套 binary；终端使用需要指定 `--binary /absolute/path/to/claude`。如果希望 CAC 下载和管理版本：

```sh
cac claude install latest
cac claude ls
cac claude pin 实际安装版本 --env work
```

绑定 managed 版本会同时影响插件后端，因此须验证插件协议兼容；若希望保留 bundled 策略，可在创建时使用 `--binary`，将其仅用作终端的后备路径。首次登录在目标机受保护的 Claude 会话中由用户完成。

已有旧 CAC 环境可用相同名称创建 managed 配置：保留原有 `.claude/settings.json` 和身份文件，不自动迁移旧代理策略、Hook 或登录资料。先用 `cac env show work` 检查，敏感代理凭证会脱敏。

高级参数通过编辑 `managed.json` 或 `env import NAME --file profile.json` 创建。导入仅针对尚无 managed 配置的环境；模板中的绝对路径必须替换。修改配置后需停止并重新启动 Guard，不支持热重载；旧服务的配置指纹与新启动器不符时会拒绝启动。

## 4. 接入 Verge 持久脚本和 VSCode

在 Verge 中确认**实际关联且启用的全局/订阅扩展脚本**。如果还没有脚本，先通过 Verge 的扩展配置功能创建并启用，找到真实文件路径。命令只修改指定脚本，不会把随意创建的文件自动注册到 Verge。

VSCode 请选实际 Profile 的 settings.json。默认位置仅供参考：`~/Library/Application Support/Code/User/settings.json`。预览：

```sh
cac deploy plan --env work \
  --settings "$HOME/Library/Application Support/Code/User/settings.json" \
  --script '/absolute/path/to/active-persistent-script.js' \
  --service
```

确认选中的文件正确后应用同一组参数：

```sh
cac deploy apply --env work \
  --settings "$HOME/Library/Application Support/Code/User/settings.json" \
  --script '/absolute/path/to/active-persistent-script.js' \
  --service
```

输出包含部署 ID，应记录。备份日志在 `~/.cac/deployments/`，权限限制为本用户。VSCode JSONC 注释、其他键及环境变量保留；已有其他 wrapper 时默认拒绝，只有明确迁移其功能后才使用 `--replace-wrapper`。

脚本会保留原 `main`，再添加 `cac-work` 专用入站。端口或名称冲突会拒绝配置，不覆盖冲突项。重新加载 Verge 当前配置，保持 Rule 模式和 TUN 开启，确认没有配置错误。随后：

```sh
cac guard check --env work
cac guard start --env work
cac guard status --env work
cac doctor --live
```

`guard check` 做一次真实 HTTPS 出口探测和连接链核对，不发 Claude prompt。`start` 加载用户 launchd 服务；初始验证失败时服务保持阻断并重试。`deploy apply` 成功只表示文件已落盘，不能当作服务或网络已经通过验收。

默认每 5 秒校验，结果有效期 15 秒；控制器、连接和探测有独立超时。检测和关闭不是瞬时完成，报告实际时间边界。不会把旧成功缓存当成重启后的放行凭据。

配置完成后重载 VSCode 窗口，从 Claude Code 面板发起真实请求。终端可运行：

```sh
cac run --env work -- --version
cac run --env work
```

也可以直接使用 `~/.cac/envs/work/bin/claude`；命令不会改写全局 `claude` 或 PATH。环境适配器和后台服务引用私有的版本化运行快照，因此不依赖源码目录永久留在原位置。Node 可执行文件仍需保留；更换/删除 nvm 中该 Node 版本前先升级部署服务。

## 5. 开发流量

如需 UUID/主机名/MAC 隐私保护，必须完成 [DEVICE_PRIVACY.md](../protection/DEVICE_PRIVACY.md) 的实际 binary 验证与启用流程。终端和插件使用不同 binary 时分别验证；重开插件会话，真实登录和模型请求仍需单独验收。网络验收不能替代设备指纹验收。

默认所有经过 Guard 的域名 HTTPS 都使用固定出口。原始 MySQL/Redis 等 socket 不由 HTTP 代理强制管理；git、curl、MCP 等是否读代理变量因实现而异，必须实测。

若公司 HTTPS 域名必须走普通 Clash 规则，可在该环境 `managed.json` 添加：

```json
{
  "rulesHostSuffixes": ["corp.example.com"],
  "rulesUpstream": "http://127.0.0.1:实际普通规则端口"
}
```

上面是字段示例，不是完整文件，不要覆盖整个 managed.json。仅填写用户明确授权的实际域名；Claude/Anthropic 域名不可加入例外。域名匹配有边界，不匹配 `evilcorp.example.com` 对 `corp.example.com` 的兄弟域名。开发通道与 Guard 保护通道独立，后者阻断时允许前者保持连接。

本版仅支持域名的 HTTPS CONNECT、443 端口；明文 HTTP、IP 目标和其他 CONNECT 端口会拒绝。不要通过扩大 NO_PROXY 来规避保护。严格系统出站限制、外部 OAuth 浏览器隔离、自动主备与远程插件后端均未实现。

## 6. 目标机验收清单

记录每项的通过/失败/未测、版本和时间，保存不含密钥的 `doctor --live` 输出：

- Guard 从阻断状态启动，探测通过后 ready；版本、预期节点与实际链路对应。
- 终端 Claude 和 VSCode 面板各发起一次真实请求；插件流式响应、取消、工具权限、历史会话和恢复正常。
- 设备指纹保护需求必须完成 docs/protection/DEVICE_PRIVACY.md：对实际选中的每份 binary 验证并启用，检查新会话的加载记录；升级后无有效验证时拒绝启动。--help 自检不替代真实模型请求中设备信息的限定审计。
- 两环境/窗口并发，切换终端环境不改变另一个窗口的出口。每个环境有独立端口和对应的专用 listener。
- TUN 开启时 DNS/fake-IP、IPv6及实际链路符合预期；不能用本地 mock 的结果替代。
- 执行 `cac network audit --env work --live` 与 `cac dns check --env work`；额外核对 macOS 活动服务 IPv6、系统解析器及浏览器 DoH，按网络保护文档验证备用和重生成后持久化。只匹配某个诊断请求不等于所有 DNS 无旁路。
- 控制器失联、入口失效、Guard 停止、节点不符时拒绝新保护连接，已有受管隧道在检测到异常后关闭。
- 恢复网络后先验证再放行；睡眠唤醒和换网后无静默直连。
- 正常 git、数据库、MCP 和授权开发域名不受意外影响。
- 不擅自切普通全局节点做故障测试；使用专用受控 Selector 或隔离配置，不影响其他应用。
- 更新与回滚按下一节实测。

上述验收之前不得称“另一台 Mac 部署完成”或“全网络无泄漏”。

## 7. 更新、回滚和撤销

更新前保存部署 ID、运行版本与诊断报告。停止受影响环境的服务，安装新包，再使用原来的具体目标文件参数执行 deploy plan/apply，重新加载 Verge、启动服务并验收：

```sh
cac guard stop --env work
# 安装新包并执行 deploy plan/apply
cac guard start --env work
cac guard status --env work
```

旧 release 快照保留，不依靠 npm 全局目录作为回滚副本。恢复某次部署：

```sh
cac guard stop --env work
cac rollback 部署ID
```

按逆时间顺序回滚，重新加载 Verge。若恢复后仍存在旧 service plist，可再 `cac guard start --env work`；若该次部署创建了服务，回滚会删除其 plist，此时不应再启动。新接入的首次部署回滚后，原有 VSCode/脚本内容恢复，环境和账号资料保留。

回滚保留后来修改的无关 VSCode 键及脚本代码；若 CAC 管理的键或区块本身被改动，会先拒绝，不能强行覆盖。执行到一半崩溃时检查私有部署日志和 deployment.lock 中 PID；确认进程已经退出并核查已写文件后再处理锁与恢复。不要自动删锁后重跑。

停止全部本项目服务、回滚相关部署后，可卸载 npm 包。账号会话、私有 release 和备份不会自动删除。配置变化导致 Guard 指纹不符时，应更新并重启，而不是关闭保护继续使用。

## 8. 给目标机 Codex 的任务

在本仓库中读取 AGENTS.md 与本说明，检测这台 Mac 的 Clash Verge/Mihomo、VSCode Profile 和现有保护部署；确定用户选择的具体出口和国家，按计划增量部署，保留全部原有数据。完成真实终端、插件、TUN 和故障验收，输出脱敏报告及回滚 ID。不能完成的项目明确标未测，不用模拟通过替代。
