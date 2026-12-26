# 从 Cindy 或其他 ACP 客户端使用 CC Care 的 Claude

## 在 Cindy 新建任务

1. 在 Mac 的「应用程序」目录安装支持 ACP 的 CC Care。在 CC Care 准备隔离容器与 Linux Claude，完成登录并启动这个环境的 Guard。
2. 在 CC Care 工作台选择「接入 Cindy → 在 Cindy 中安装」，在 Cindy 确认安装。插件已经随 DMG 提供。也可以点「在访达中显示」，再从 Cindy 的插件页选择「从文件安装」并导入 `CC-Care-Claude.cindy`。
3. 如果同时使用多个 CC Care 环境，在 Cindy 的「CC Care」插件设置中选定新任务使用的环境并保存。
4. 打开一个本机项目，新建任务，在模型或执行引擎选择器选「CC Care · Claude」。文字、图片、流式回复和 Claude 请求的工具确认都在原聊天窗口。

Cindy 插件默认只在有唯一运行 Guard 的 Claude 环境时自动选择。明确选定的环境失去保护时，任务会报错，即使另一环境仍在运行。更改插件中的环境选择只作用于之后新建的任务。同一个 ACP 会话会记录环境名称与项目目录，恢复时沿用原环境，账号变化时会拒绝继续。Guard 未就绪时会拒绝开始，账号登录和修复仍在 CC Care 完成。

## UltraMate 与其他支持 ACP 的客户端

添加自定义本机 Agent，传输选 stdio。命令和参数分别填入各自字段，路径中的空格保留原样。

- 命令：`/Applications/CC Care.app/Contents/Resources/node`
- 参数：`/Applications/CC Care.app/Contents/Resources/core/bin/cac.cjs`、`acp`、`--env`、环境短名称

保留客户端的逐项工具确认。可用 `cac acp version` 核对安装的本机 CLI 是否有此入口。通用 ACP v1 客户端可以开启任务并在连接中续聊。重连后的继续需要客户端支持 ACP 的 `session/resume` 扩展，例如具备该接口的 Cindy。

## 首版范围

本机项目、文字和直接附加的图片、流式回复、Claude 发起的逐次工具确认、取消，以及同一账号和项目下的 ACP 会话续接。已审核的容器 Claude 仍负责本轮实际执行。支持 Claude 默认模型及明确选择 Sonnet、Opus、Haiku，沿用 Claude 的默认权限模式，保留现有 Guard 和容器准入。ADE 提供的 MCP 配置不会注入容器。宿主命令桥、跨机工作区和额度面板需单独集成与验收。第三方客户端可通过 `--env` 固定目标，Cindy 插件设置的默认环境也能通过 `cc-care-acp select NAME` 或 `cc-care-acp select --auto` 调整。

## 已有 Cindy 任务的迁移方案

已有定制引擎和定时任务继续用原绑定。将来支持迁移时，先预览原任务的环境、项目、Claude 原生会话 ID 和转录归属。通过检查且任务空闲后，用户可在保留原任务记录的情况下显式确认切换。定时任务分别确认其执行设备和目标环境。无法核对原会话时，可让用户保留原任务，或自行选择只迁移上下文摘要并开启新会话。首版不会修改现有任务和调度配置。

## 开发测试

`npm run test:acp` 检查受管入口、开发代理、插件桥接和协议回归。[独立 ACP 开发验证工具](ACP.md)可用显式的测试程序验证官方适配器，无需操作真实账号或启动受管环境。
