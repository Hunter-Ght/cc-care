# 贡献指南（Contributing）

欢迎为 **CC Care** 提交 Issue、Bug 修复、新功能或文档改进！

CC Care 是一款**安全与隔离优先**的桌面工具。为了让社区协作高效且不破坏既有安全边界，提 PR 前请花 2 分钟浏览下面的约定。

---

## 1. 开发前必读

请先阅读仓库根目录的 **[AGENTS.md](AGENTS.md)**，其中完整列出了 CC Care 不可妥协的安全与架构红线，例如：

- **Fail-Closed**：绝不自动切换最终出口节点，绝不回退 `DIRECT`，绝不跳过校验；
- **一环境一身份**：严格隔离账号、出口、容器设备身份和配置文件，绝不读取/复制宿主机个人敏感凭据目录；
- **不削弱防护**：不引入 `bypassPermissions`、浏览器 MITM、伪造健康检查或静默全局网络修改；
- **清单与参数登记**：每新增一个 `runtime/*.cjs` 文件，必须登记到 `scripts/desktop-distribution-files.json`；每新增一个 CLI 选项，必须在 `bin/cac.cjs` 的 `parse()` 白名单里登记；
- **许可证合规**：保留第三方版权声明于 `THIRD_PARTY_NOTICES.md`，不将 GPL 代码直接混入非独立进程代码边界。

---

## 2. 本地开发环境（3 分钟跑通）

环境要求：macOS 15+（Apple Silicon）、Node.js 22+、Xcode Command Line Tools。

```bash
git clone https://github.com/Hunter-Ght/cc-care.git
cd cc-care
npm ci --ignore-scripts
```

### 运行检查与测试

如果你是在运行中的 CC Care 受管终端里开发，请使用干净环境执行测试，避免继承当前环境的 `CAC_*` / `NODE_OPTIONS`：

```bash
npm run check
env -i PATH="$PATH" HOME="$HOME" npm test
```

### 修改了 SwiftUI (`macos/*.swift`) 时

请至少通过本机类型检查和 UI 状态机验证脚本（CI 也会自动运行相同检查）：

```bash
APP_SWIFT=(macos/CAC.swift macos/Controller.swift macos/AppUpdate.swift macos/AutoStart.swift macos/DesktopViews.swift macos/Workbench.swift macos/ProjectStore.swift macos/ProjectActions.swift macos/DesktopText.swift macos/LocalData.swift macos/BrowserReport.swift macos/NetworkPage.swift macos/RegionReport.swift macos/RuntimeStore.swift macos/ProductNavigation.swift macos/RecoveryHub.swift macos/ChangeFlow.swift macos/ScriptPreview.swift macos/ClashSetup.swift macos/ISPSource.swift macos/TransitImport.swift macos/Subscriptions.swift macos/ProtectionReport.swift macos/ConnectionPage.swift macos/RouteEditor.swift macos/DesignKit.swift macos/ClaudePage.swift macos/EnvironmentDeletion.swift macos/StrictMode.swift macos/BackendMigration.swift macos/AppRouting.swift macos/ToolExits.swift macos/SpeedTools.swift macos/ProgramReview.swift)
xcrun swiftc -typecheck -target arm64-apple-macosx14.0 -parse-as-library "${APP_SWIFT[@]}" -framework SwiftUI -framework AppKit
xcrun swiftc -typecheck -target arm64-apple-macosx14.0 macos/NetworkHelper.swift
xcrun swiftc -typecheck -target arm64-apple-macosx14.0 macos/VZHelper.swift -framework Virtualization -framework Foundation
```

### 构建完整 `.app`（可选）

```bash
bash scripts/build-mac-app.sh
node scripts/verify-mac-bundle.cjs "dist/CC Care.app"
```

更多构建与打包细节见 [scripts/AGENTS.md](scripts/AGENTS.md)。

---

## 3. 提交 PR 的规范

1. 从 `main` 切出独立特性/修复分支，保持改动聚焦单一主题；
2. 涉及逻辑或安全边界的改动，请同步补充 `test/*.test.cjs` 回归测试；
3. 在 PR 描述中**如实区分「已验证」与「未验证」**：
   - 跳过的测试不算通过；
   - 单元测试或模拟桩通过，不等同于真实 Apple VM / 真实网络 / 真实 GUI 登录态验收；
4. 欢迎使用 AI 编程助手（如 Claude Code、Codex 等）辅助开发，但提交前请亲自审阅 diff 并跑通本地测试与安全红线核对。

---

## 4. 关联项目：定制版 Cindy

如果你要改进 CC Care 与 Cindy 的联动体验，Cindy 侧的公开定制仓库位于：
**[https://github.com/Hunter-Ght/cindy](https://github.com/Hunter-Ght/cindy)**
