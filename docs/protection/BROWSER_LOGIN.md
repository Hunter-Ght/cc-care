> 当前桌面名称为 **CC Care**（0.11.0），旧的 `cac` 命令和 `~/.cac` 目录保持兼容。日常操作、退出界面与 Verge / Party 切换见[使用说明](../../macos/使用说明.md)和[后台运行说明](../../macos/后台运行与Clash客户端.md)。以下保留各模块的版本历史及其验证边界。

0.26.1：CLI 登录会通过受管启动器打开本环境的专用 Firefox。浏览器不会继承 Claude CLI 的进程限制、隐私命令替身或认证环境；CLI 的控制口限制和 Firefox 自身的沙箱都保留。默认浏览器不需要更换。若遇到旧版等待登录的窗口，请更新后关闭旧 CLI，再从 CC Care 打开新的 CLI，重新发起登录；不要复用旧授权链接。

“程序保护核对未通过”与“出口检查未通过”是不同问题：前者检查专用程序的身份和设置，详情会说明具体程序。不要因为这个提示随意切换节点或重置账号。

> 0.9 地区保护已单独加入：按出口 IP 取得具体时区，三个入口统一英文，拒绝受控接口的精确定位。升级后需要重新准备。详细操作与边界见[时区、语言和定位](../../macos/时区语言与定位.md)。真实登录、完整请求载荷和原生定位并未由这些本地检查证明。

# 专用浏览器与 OAuth

当前操作见 [专用浏览器与登录](../../macos/专用浏览器与登录.md)。0.7 增加专用网页版入口、本机实际读数检查和已支持 CLI 的 URL 打开转交；登录由原 CLI / 插件会话发起。旧环境必须重新检查程序、准备插件并更新部署快照。

以下是 preview.5 的历史实现记录，其中“CLI 登录尚未接管”描述该历史版本，不代表 0.7。0.7 的支持范围和证据以最新说明和 evidence/desktop-0.7-acceptance.json 为准。

# OAuth 登录浏览器

版本：2.0.0-preview.5。2026-10-23。

OAuth 页面能通过浏览器读取屏幕、时区、字体及图形等特征。普通网页一般不能直接读取 macOS 硬件 UUID 或 MAC 地址；网页指纹与 CLI 的系统标识不是同一种数据。独立资料目录隔离 Cookie/站点存储，但不自动隐藏浏览器指纹。同一个 Claude 账号在授权后仍然是同一个账号。

本版增加可选的专用 Firefox 登录入口，并接入已研究的本地 VSCode 插件 `env.openExternal` 路径。继续使用本地 VSCode 和 Clash Verge；无须另外启动一个 sing-box TUN 或自己编写 Electron 浏览器。

## 实现

- 每个 CAC 环境有自己的 `login-browser/profile` 和 HOME，不导入日常浏览器资料，不修改默认浏览器。
- 新环境默认标准隐私，保留字体限制，使用原生渲染。增强隐私使用 Firefox 的 FPP（有出口地区）或 RFP（无出口地区）和窗口灰边。两种模式都关闭 WebRTC，设置 Strict 内容保护。不是自行编造 UUID、Canvas 或浏览器 UA。防指纹可能影响登录页面；出错时记录兼容性问题，不自动关闭保护。
- 固定 HTTP/HTTPS 代理到该环境的 Guard；启动前检查 Guard 新鲜状态。设置不直接回退、禁止通道代理绕过、关闭浏览器 DoH、预测解析/预连接、HTTP/3，禁用浏览器 DNS 的 IPv6 查询。后者不等于关闭系统 IPv6，也不是 OS 防火墙。
- 本地 OAuth 回调保留 localhost、127.0.0.1、::1 直连例外。没有添加整个局域网或私有网段例外。浏览器可以访问本机服务，因此不能声称所有浏览器请求都经过代理。
- 启用适配后，Claude 插件的外部 HTTPS 链接统一交给专用浏览器；非 HTTPS 或带凭据/非 443 端口的入口拒绝。网页内的 SSO/授权跳转由 Firefox 正常处理。该入口校验不是浏览器内所有导航的域名白名单。
- 已配置专用入口后，配置无效、Guard 未就绪或专用浏览器启动报错时不降级到默认浏览器。未配置 `browser` 的旧环境仍沿用原先外部浏览器路径，必须按下方接入。
- 传递原始 OAuth 参数，不记录 URL、授权码或令牌到 CAC 的配置/部署日志。浏览器自己仍会保存站点数据和可能包含授权链接的历史；应把整个目录视为私人登录资料，不能打包交接。
- 进程启动成功不等于网页加载或授权成功。0.25.3 起，打开网页、OAuth 链接和再次检查可复用已核对的同环境专用浏览器；旧版启动的窗口需重开一次。修改设置/回滚前仍要退出相关专用窗口。

## 部署顺序

在目标 Mac 安装可信、受支持的 Firefox，先完成 Guard 环境及实际二进制隐私验证。以下 `work` 和插件路径是占位符。先关闭本环境的 VSCode 与登录浏览器，并停掉已经加载的 Guard 服务；新环境尚未加载服务时不必 stop。

```sh
cac guard stop --env work
cac browser configure --env work --binary '/Applications/Firefox.app/Contents/MacOS/firefox'
cac browser configure --env work --binary '/Applications/Firefox.app/Contents/MacOS/firefox' --apply
cac vscode harden --env work --extension '/actual/extension-directory' --apply
# 升级 CAC 后，按原来实际 script/service 参数更新部署快照，再加载服务。
cac guard start --env work
cac vscode open --env work --code '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code' -- '/absolute/project'
```

配置会改变 CAC 环境摘要，所以必须重新 harden。命令返回的部署 ID 可用于 `cac rollback ID`；先回滚后做的 harden，再回滚 browser configure，保持逆序。回滚不删除浏览器登录资料。

也提供 `cac browser open --env work` 从标准输入读取完整 HTTPS URL，避免把授权参数放进命令历史。此命令不修改操作系统 URL handler，也没有宣称接管 CLI 内部所有自动开浏览器路径。本轮接入并核对的是 VSCode 插件；CLI 登录要单独验证。

## 本机证据与边界

- 官方 Firefox 158.0.1，下载到项目外于 CAC 包的独立测试目录；签名验证通过，Mozilla TeamIdentifier `43AQ936H96`。没有安装到系统 Applications，也没有修改默认浏览器。
- `scripts/verify-browser.cjs` 启动真实 Firefox headless，使用临时 HOME/profile 和本机合成网页，没有访问 Claude 登录页。观察 WebRTC API 不可用、时区偏移为零、站点 Cookie 为空。
- 合成页面的 HTTP 请求确实经过测试代理；HTTPS CONNECT 被测试代理观察到。停止代理后，同一页面对可直连的本机 IPv4 测试服务的请求失败，该服务收到 0 次直连。localhost 回调仍可用。
- 这是指定请求路径的真实浏览器证据。没有抓取所有进程 DNS/UDP/IPv6，没有证明所有指纹表面隐藏，也没有完成真实 OAuth、验证码、SSO、邮箱链接与回调兼容性验收。
- 禁止把上述测试结果写成“完美匿名”“防封号”或“CLI/VSCode/浏览器全链路不可关联”。账号、授权关系、出口及服务端记录仍然可以关联。

复现：

```sh
node scripts/verify-browser.cjs '/absolute/Firefox.app/Contents/MacOS/firefox'
```

参考：[Mozilla 防指纹说明](https://support.mozilla.org/en-US/kb/resist-fingerprinting)、[Firefox 独立资料启动参数](https://firefox-source-docs.mozilla.org/browser/CommandLineParameters.html)、[Mozilla 代理首选项源码](https://raw.githubusercontent.com/mozilla-firefox/firefox/refs/heads/main/modules/libpref/init/StaticPrefList.yaml)、[Claude Code 官方认证说明](https://code.claude.com/docs/en/authentication)。


### 0.25.3 同环境窗口复用

冷启动使用明确资料目录的 `--new-instance`；复用时只向该目录投递随机本机检查页，不把原始 OAuth URL 放进 Firefox 命令行。新进程在私有本机检查中建立 HttpOnly、SameSite=Strict 的会话证明；复用必须带回同一证明，并通过新的网页地区读数、进程身份、Guard 与地区绑定检查，才释放目标页面。失败时不改用系统默认浏览器。

这不是开启调试服务，也不修改运行中的 user.js 或账号资料。真实 macOS Firefox GUI、两份空白资料与拒绝外网代理的复用验收通过；macOS headless 模式的复用验收未通过，不能混称通过。网站 Cookie、真实 OAuth 和真实聊天未作为自动验收。


### Desktop 0.25.5 subscription onboarding

The offline account observer must keep its clean environment when invoked from a
preloaded VSCode wrapper. A prior inheritance conflict made its read-only native
probe fail, misreporting signed-out onboarding as `CC_ACCOUNT_UNAVAILABLE`. The
fix captures the observer spawn before privacy child adapters are installed;
ordinary Claude children retain full protection and unknown/mismatched accounts
remain refused. Verify both plain/preloaded native probes and the actual vendor
subscription button-to-Firefox handoff with empty profiles and a rejecting proxy.
Those fixtures do not complete real account authorization or prove server acceptance.
