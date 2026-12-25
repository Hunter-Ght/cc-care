## 改动说明

<!-- 简述本 PR 解决的问题、改动动机与核心设计 -->

## 安全边界自查（参考 AGENTS.md）

- [ ] 未引入自动切换最终出口节点、`DIRECT` 回退或绕过 Guard 校验的逻辑
- [ ] 未放宽容器挂载黑名单、未传递宿主机代理/凭据环境变量、未削弱自动执行文件保护
- [ ] 未打印或记录节点密码、订阅链接、OAuth 令牌或控制端密钥
- [ ] 新增的 `runtime/*.cjs` 已登记到 `scripts/desktop-distribution-files.json`（如适用）
- [ ] 新增的 CLI 参数已登记到 `bin/cac.cjs`（如适用）

## 验证情况

### 已验证
- [ ] `npm run check`
- [ ] `npm test`（附结果与新增测试项）
- [ ] `xcrun swiftc -typecheck`（如改动 `macos/*.swift`）

### 未验证
<!-- 如实列出尚未在真实环境（真实 Apple VM / 真实网络 / 真实 GUI 登录态等）验证的部分 -->
