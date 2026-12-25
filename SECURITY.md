# 安全策略（Security Policy）

感谢你帮助提升 **CC Care** 的安全性。

## 如何报告安全漏洞

如果你发现了以下任一类高危问题，**请不要直接提交公开 Issue**：

- 容器网络逃逸、Guard 绕过或静默直连（`DIRECT`）漏洞；
- 跨环境凭据、设备身份或浏览器资料串号/泄露；
- 宿主机执行桥越权访问敏感目录（如 `.ssh`、Keychain、其他环境数据）或自动执行文件保护绕过；
- 安装包校验、签名验证或更新替换流程中的提权/篡改漏洞。

请通过 GitHub 仓库的 **Security → Advisories → Report a vulnerability**（私有安全通告）提交报告，包含：

1. 复现步骤与受影响版本/提交号；
2. 实际观察到的行为与预期安全边界的差异；
3. 如有修复建议或 PoC（请勿附带任何真实账号令牌、节点密码或隐私数据）。

## 保护范围说明

CC Care 的详细安全边界、已知限制与验收标准记录在以下文档中：

- [网络保护](docs/protection/NETWORK_PROTECTION.md)
- [设备信息保护](docs/protection/DEVICE_PRIVACY.md)
- [VSCode 插件保护](docs/protection/VSCODE_PROTECTION.md)
- [专用浏览器登录](docs/protection/BROWSER_LOGIN.md)
- [容器后端设计](docs/容器后端设计.md) 与 [内置 Apple 虚拟机方案](docs/内置Apple虚拟机方案.md)
