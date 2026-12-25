# 在 Orca 使用 CC Care 的 Claude

先在 CC Care 准备好目标环境的容器、专用 Firefox 和 Guard。账号登录在 CC Care 的专用浏览器完成。在工作台项目区点 **「接入 Orca…」**，或在 **「Claude 与账号」** 页打开 **「接入 Orca」** 向导，可一站式检查 Guard / 账号 / 本机能力桥接状态，自动按需加引号复制启动器命令，并一键切到 Orca。

1. 在 Orca 的 **Settings → Accounts → Claude** 关闭 **Claude usage polling**（部分版本叫 **Check Claude usage**），避免 Orca 从宿主机绕过 Guard 频繁刷 `/api/oauth/usage` 触发 429 限流。不要把 CC Care 的凭据目录交给 Orca 账号管理。
2. 在 **Settings → Agents → Claude → Command** 粘贴从 CC Care 复制的启动器命令（默认位置形如 `/Users/<用户名>/.cac/envs/<环境ID>/bin/claude`；若路径含空格，CC Care 复制时会自动包好双引号）。移除预填的 `--dangerously-skip-permissions`，并保留普通权限模式。
3. 在 Orca 选本机工作目录，新开 Claude 原生 Chat 或终端。Guard 暂停或还未核验出口时，启动会被拒绝，不会直连。

Orca 原生 Chat 使用双向 `stream-json`。启用本机能力桥接的 CC Care 环境会为符合条件的本机 Chat 提供 `local_workspace`。远程工作目录、严格 MCP 隔离、已禁用 Bash 或登录会话会关闭桥接，Claude 的环境入口仍按原规则核验。每个环境拥有独立启动器，切换 CC Care 环境时按需在 Orca 换成对应路径，避免多项目串号。
