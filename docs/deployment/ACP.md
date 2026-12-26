# ACP 协议验证工具

日常在 ADE 里使用受管 Claude，请见[受管 ACP 接入](ACP-managed.md)。本文只说明显式开发入口。

本阶段提供标准 ACP v1 的独立本地入口和官方 Claude Agent Adapter 接入路径，验证协议与合成 SDK CLI 的互通；**尚未验收 CC Care 真实受管容器启动、模型调用或账号认证**。不是模型 API 代理，不自动发现在用环境，不复制账号资料，不改现有 Guard、网络、身份和权限边界。

## 开发验证：不需要真实账号

在独立云端/开发副本、临时项目目录中：

```sh
npm run test:acp
node bin/cc-care-acp.cjs --help
```

仅使用合成 Agent/CLI，覆盖会话、消息、授权选择和退出清理。官方 Adapter 合成集成测试另行启用：在独立临时目录安装经过核对的 `@agentclientprotocol/claude-agent-acp@0.119.2`（例如 `npm install --ignore-scripts --omit=optional @agentclientprotocol/claude-agent-acp@0.119.2`），然后在开发副本设置 `ACP_UPSTREAM_BIN` 为该包 `dist/index.js` 的绝对路径并运行 `npm run test:acp:upstream`。未指定此路径则明确跳过，不自动下载或调用模型。测试用的是合成可执行文件而不是用户的 Claude。

## 启动入口

开发者明确受信任的本地 ACP Agent：

```sh
cc-care-acp --agent /absolute/path/to/trusted-acp-agent --workspace /absolute/path/to/disposable-project --
```

官方 Adapter 配合一个已经授权、明确指定的 Claude CLI 启动程序（开发测试必须替换为合成 CLI）：

```sh
cc-care-acp --adapter /absolute/path/to/trusted-claude-agent-acp \
  --claude-executable /absolute/path/to/explicit-claude-executable \
  --workspace /absolute/path/to/disposable-project --
```

也可从源码使用 `node bin/cac.cjs acp ...`。不通过 shell 执行；独立临时 HOME、有限环境变量。Adapter 模式只向受信任的 Adapter 设置官方支持的 `CLAUDE_CODE_EXECUTABLE`，不会自动寻找登录资料或回退至其他 CLI。**没有验证任意实际传入的可执行程序的内部行为**，因此请使用可信官方组件。应用自身不读取账号，但所选程序可能有正常系统权限并进行其官方认证状态检查。测试不调用真实账号。

- `restricted-v1`（默认）：只允许本预览支持的 ACP v1 方法；固定授权目录内的文本会话、同一会话多轮、权限请求与取消、已宣告的受支持模型相关选项；不允许客户端注入 MCP、文件/终端回调、认证、权限模式、跨会话请求或任意扩展。非法输入或协议错误关闭进程，不在日志输出消息正文。非关键可选通知可能被丢弃，不宣称完整 schema 验证或全部 ACP 功能。
- `--mode transparent`：仅供明确选择受信任 ACP Agent 的开发者使用，透传全部协议，不提供上述策略；Adapter 模式不允许降级为 transparent。
- **这两种模式都不是操作系统文件系统或网络沙箱**。可信后端自身仍可能具备系统权限；只检查输入目录、协议请求与退出进程组，不保证阻止任意恶意可执行文件、路径 TOCTOU 或脱离进程组的守护进程。正式受管容器及工具回调继续依赖独立验证的 CC Care 权限机制。

## 客户端与受管能力验收门槛

- [通用 ADE 自定义 Agent 开发配置](../../examples/acp-ade/README.md)使用合成 Agent，适用于有标准 ACP 接入入口的客户端。
- [Cindy 独立插件开发示例](../../examples/cindy-acp/README.md)只运行明确配置的本地受限模式，不自动发现或切换账号。用户安装前仍需在专用 Cindy 测试实例中验收。
- 真实受管模式须使用明确获准的独立运行环境和固定会话归属，保留现有租约/Guard/权限检查，不静默回退或扩张宿主机桥权限。需在独立 Mac/容器验证主机与容器 cwd、会话恢复、外部调用及权限边界；在专门获准的测试身份可用前，不以生产账号替代。
- 目前不支持跨进程历史恢复、客户端文件目录编辑/终端回调、任意 MCP、远程 Cindy、生产账号管理及完整原生 ADE 功能。实际 UltraMate/Cindy GUI 尚未安装或运行。

## 验证证据

初始阶段基线 `21ee8a1`：5 个入口测试全部通过；官方 Adapter `initialize` 返回 v1，未认证或发模型请求。原有容器 CLI 与桌面分发回归：7 通过、4 失败、1 跳过，未修改基线在相同 Linux 云端复现同一组失败/跳过，没有修改旧测试或弱化断言。

后续阶段在同一独立 Linux 云端使用合成 Agent、合成 Claude CLI 与官方 Adapter 0.119.2 完成。最终重复验收（2026-12-26）：

| 验收 | 结果 |
|---|---|
| `npm run test:acp` | 52/52 通过，0 失败、0 跳过；包括协议策略、配置选择、Cindy 开发示例及子进程回收 |
| `npm run test:acp:upstream`（指定独立安装的 Adapter） | 5/5 通过，0 失败、0 跳过；官方直接连接、透传、受限、显式 Adapter 入口以及无效参数矩阵 |
| 官方 Adapter 实际协议链路 | 在合成 CLI 中观察到 `set_model`，同一会话两轮合成请求均返回预期结果和 `end_turn` |
| 包含文件验证 | npm dry-run 包包含三个 ACP runtime 模块、CLI、文档及开发示例，不包含 `config.local.json` |

多轮独立审查与修复覆盖：非法路径/MCP 请求退出卡住、后端或前端管道断开、后端退出但子进程仍持有描述符、不完整或畸形消息、错误响应附加数据、未经宣告的模型选择及错误的回执值。每个已发现问题都增加或运行合成回归。没有真实账号、模型调用、已安装 ADE 或正在运行的生产程序参与测试。

参考：[ACP v1](https://agentclientprotocol.com/protocol/v1/overview)、[官方社区 Adapter](https://github.com/agentclientprotocol/claude-agent-acp)、[会话配置选项](https://agentclientprotocol.com/protocol/v1/session-config-options)。
