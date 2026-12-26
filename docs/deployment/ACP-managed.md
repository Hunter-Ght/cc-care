# 从 Cindy 或其他 ACP 客户端使用 CC Care 的 Claude

## 在 Cindy 新建任务

1. 在 Mac 的「应用程序」目录安装支持 ACP 的 CC Care。在 CC Care 准备隔离容器与 Linux Claude，完成登录并启动这个环境的 Guard。
2. 在 CC Care 工作台选择「接入 Cindy → 打开 Cindy 确认安装」，在 Cindy 确认安装。插件已经随 DMG 提供。也可以点「在访达中显示插件」，再从 Cindy 的插件页选择「从文件安装」并导入 `CC-Care-Claude.cindy`。
3. 在 Cindy 的「CC Care」插件设置中检查本地登录与保护状态。如果同时运行多个环境，选定新任务使用的环境并保存。
4. 打开一个本机项目，新建任务，在聊天框下方的模型选择器打开「CC Care · Claude」，选择想用的模型。文字、图片、流式回复和 Claude 请求的工具确认都在原聊天窗口。

Cindy 插件默认只在有唯一运行 Guard 的 Claude 环境时自动选择。明确选定的环境失去保护时，任务会报错，即使另一环境仍在运行。更改插件中的环境选择只作用于之后新建的任务。同一个 ACP 会话会记录环境名称与项目目录，恢复时沿用原环境，账号变化时会拒绝继续。Guard 未就绪时会拒绝开始，账号登录和修复仍在 CC Care 完成。

## 模型目录与联网边界

聊天框下方使用 App 随包提供的模型目录。目录刷新和选择模型都不访问 Anthropic、不启动容器，也不读取或轮询 `/usage`。插件设置中的环境状态通过本机 Guard 状态和离线登录检查取得，只显示就绪结果和环境名称。

目录列出程序支持提交的选项，实际访问权限取决于 Claude 账号、组织和程序版本。发送消息时，CC Care 先核对该会话的账号与 Guard，再向容器内 Claude 传递所选型号。选择 Claude Default 时，沿用受管 Claude 的默认模型。

## UltraMate 与其他支持 ACP 的客户端

在 CC Care 工作台点「接入 UltraMate」。在 UltraMate 1.0.14 中，打开「设置 → 设备与 Agent」，选择本机，再点「添加自定义 Agent → 识别本地命令」。复制 CC Care 提供的命令路径，展开「手动调整参数与环境变量」，用「添加行」建满四行，再从 CC Care 逐项复制，每行填一个值。直接点「一键添加」。添加后，在本机新对话选择该 Agent。

其他客户端使用 ACP stdio。命令字段填写 `/Applications/CC Care.app/Contents/Resources/node`，参数按以下顺序传入。路径是一个完整参数，保留空格。

```text
/Applications/CC Care.app/Contents/Resources/core/bin/cac.cjs
acp
--env
<环境短名称>
```

保留客户端的逐项工具确认。可用 `cac acp version` 核对安装的本机 CLI 是否有此入口。通用 ACP v1 客户端可以开启任务并在连接中续聊。重连后的继续需要客户端支持 ACP 的 `session/resume` 扩展，例如具备该接口的 Cindy。

## 首版范围

本机项目、文字和直接附加的图片、流式回复、Claude 发起的逐次工具确认、取消，以及同一账号和项目下的 ACP 会话续接。已审核的容器 Claude 仍负责本轮实际执行。支持 Claude 默认模型、Sonnet / Opus / Haiku 系列和指定版本，沿用 Claude 的默认权限模式，保留现有 Guard 和容器准入。ADE 提供的 MCP 配置不会注入容器。宿主命令桥、跨机工作区和额度面板需单独集成与验收。第三方客户端可通过 `--env` 固定目标，Cindy 插件设置的默认环境也能通过 `cc-care-acp select NAME` 或 `cc-care-acp select --auto` 调整。

## 已有 Cindy 任务的迁移方案

已有定制引擎和定时任务继续用原绑定。将来支持迁移时，先预览原任务的环境、项目、Claude 原生会话 ID 和转录归属。通过检查且任务空闲后，用户可在保留原任务记录的情况下显式确认切换。定时任务分别确认其执行设备和目标环境。无法核对原会话时，可让用户保留原任务，或自行选择只迁移上下文摘要并开启新会话。首版不会修改现有任务和调度配置。

## 开发测试

`npm run test:acp` 检查受管入口、开发代理、插件桥接和协议回归。[独立 ACP 开发验证工具](ACP.md)可用显式的测试程序验证官方适配器，无需操作真实账号或启动受管环境。
