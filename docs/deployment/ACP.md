# ACP 接入（实验性开发预览）

本阶段验证 ACP 客户端与受信任的本地 ACP Agent 之间的传输和启动生命周期；**不是已经接通 CC Care 受管 Claude 的正式功能**，也不是模型 API 代理。不访问、复制或修改旧版 CC Care、正在运行的工作环境、账号或凭据。

## 无账号开发验证

在独立云端/开发副本、临时项目目录中：

```sh
node --test test/acp-entry.test.cjs
node bin/cc-care-acp.cjs --help
```

测试包含合成 ACP Agent；不需要真实模型、登录或修改已安装的软件。

通用入口（仅可信可执行程序；路径必须由开发者主动选择）：

```sh
cc-care-acp --agent /absolute/path/to/trusted-acp-agent --workspace /absolute/path/to/test-project --
```

也可从源码使用 `node bin/cac.cjs acp ...`。使用参数数组执行，不经过 shell。标准输出专用于 ACP；调用方不得混入日志。子进程使用独立临时 HOME 和有限的环境变量。**这不是操作系统沙箱**：被选中的可执行程序仍具有自身进程的系统权限，ACP 客户端可能另行处理文件与终端回调。仅在可信、独立测试环境中运行，不能依赖此入口隔离不可信代码。

## 正式受管能力的验收门槛

优先评估 [Claude Agent ACP](https://github.com/agentclientprotocol/claude-agent-acp) 的受支持官方 SDK 连接方式和 [ACP v1](https://agentclientprotocol.com/protocol/v1/overview)。受管模式必须单独实现、测试，并在验收前保持不可用。不得默认使用现有 `~/.cac` 或改动原生运行时保护。

- 使用明确授权的独立运行环境和固定会话归属，拒绝隐式回退；不传输登录令牌、不改变现有 Guard 和权限边界。
- 在同一独立测试工作目录上验证 ACP 的初始化、会话新建、流式响应、取消、权限拒绝、后端退出和恢复。
- 文件/终端回调必须由可信主体执行且经过原有权限检查；远端 ADE、未知调用方不能获得新的宿主机访问能力。
- 验证主机路径与容器路径转换、应用状态和会话恢复；不同环境的会话不能互相读取。
- 先用模拟后端和无真实账号的隔离测试验证上述边界，再用专门获准的测试身份验证正式连接。不使用任何用户生产账号。

UltraMate 等 ACP 客户端应先用自定义 Agent 指向测试 CLI；Cindy 插件应保持为独立接入层。两者的真实 GUI、远程执行、模型选择和恢复仍待在专用测试环境验证，不能由协议夹具测试推断。

## 本轮实际验证（2026-12-26，Linux 云端开发副本）

- `node --test test/acp-entry.test.cjs`：5 项通过，0 跳过（合成后端，非真实模型）。包括前端断开后的清理及指向根目录的符号链接拒绝。
- `npm run check`：通过。
- 官方 `@agentclientprotocol/claude-agent-acp@0.119.2`：独立临时目录安装，经过新入口执行 `initialize`，返回 ACP v1 与 Agent 版本，进程正常退出。没有发起 `session/new`、模型调用或登录。
- Cindy 插件示例：开发端配置检测、拒绝不支持的启动标志、字节传输、经网关连接合成 Agent 的 `initialize` 已验证；未安装真实 Cindy。
- 额外回归：原有容器 CLI 与桌面分发测试 7 通过、4 失败、1 跳过；未修改的 21ee8a1 基线在相同 Linux 云端也复现相同 4 项失败、1 跳过。未修改这些旧测试或弱化断言。
- 未验证：受管容器真正启动、模型调用/认证和真实 ADE GUI、Mac 安装及跨环境恢复。
