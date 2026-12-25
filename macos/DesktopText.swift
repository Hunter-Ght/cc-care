import Foundation

struct SoftwareItem: Identifiable {
    let id: String
    let title: String
    let detail: String
    let ready: Bool
}
struct FileChange: Identifiable {
    let path: String
    let kind: String
    let action: String
    var id: String { path }
    var title: String {
        switch kind {case "script": return "Clash 的 CC Care 专用入口";case "client-registration":return "Clash 当前订阅的接入关联";case "service": return "后台保护的启动设置";case "settings": return "专用 VSCode 的设置";case "profile": return "这套配置的网络设置";default: return path.hasSuffix(".js") ? "CC Care 接入脚本":"Claude 启动器"}
    }
}
enum DesktopText {
    /// For a confirmed setup/update run. Claude in a terminal or a local host (Cindy) only uses Guard's
    /// proxy inlet: while Guard is stopped its requests fail, they never take another route.
    static let runKeepsClaudeTasks = "请先保存工作，退出这个环境打开的 VSCode 和 Firefox；它们还开着时不会继续，也不会替你关闭。终端和 Cindy 里正在运行的 Claude 不用退出：更新期间它们会暂停联网约一分钟，只会连不上，不会改走其他线路；更新完成后，新开任务以及重新唤醒（或停止旧容器后续聊）的原有 Cindy 任务都会自动使用新版本。"
    static let closeWindowsFirst = "请先保存工作，退出这个环境打开的 Claude 终端、VSCode 和 Firefox，再停止保护。账号、节点和已完成的准备都会保留。"
    static func hasNextStep(_ args:[String]) -> Bool {
        ["desktop program-version-apply","desktop deployment-apply","desktop profile-update-apply","desktop open-workspace","desktop ready","desktop region-enable","desktop system-apply","desktop remove-apply","desktop data-apply","guard stop","browser configure","vscode harden"].contains(args.prefix(2).joined(separator:" ")) || args.first=="rollback"
    }
    static func title(_ args: [String]) -> String {
        let key = args.prefix(2).joined(separator: " ")
        let titles = [
            "desktop storage-scan":"扫描程序与存储", "desktop storage-plan":"预览存储清理", "desktop storage-apply":"清理所选存储",
            "desktop app-update-check":"检查程序更新", "desktop app-update-download":"下载并校验安装包", "desktop app-update-stage":"准备新版 App", "desktop app-update-cache":"读取安装包缓存", "desktop app-update-cleanup":"清理安装包缓存",
            "desktop program-versions":"查看 Claude Code 版本", "desktop program-review-run":"审核 Claude Code 新版本", "desktop program-review-check":"查询官方最新版本", "desktop program-version-plan":"预览程序版本切换", "desktop program-version-apply":"保存配套程序版本",
            "desktop protection-repair-plan":"预览保护修复", "desktop protection-repair-apply":"保存保护修复准备", "desktop service-transport-check":"检查 Claude 服务连通性", "desktop exit-profile-check":"查询出口网络类型", "desktop exit-profile":"读取出口网络类型", "desktop tls-diagnose":"证书诊断", "desktop node-certificate-trust":"信任这个节点", "desktop node-certificate-untrust":"撤销对节点的信任", "desktop region-language-plan":"预览专用语言设置", "desktop region-language-apply":"保存专用语言设置", "desktop protection-dns-check":"检查专用 DNS", "desktop exit-history":"读取出口变化记录", "desktop exit-ip-lock-status":"读取静态 IP 锁状态", "desktop exit-ip-lock-set":"设置节点静态 IP 锁", "desktop exit-ip-lock-confirm":"确认更新静态 IP 基准",
            "desktop private-engine-sources":"读取本机节点列表", "desktop private-engine-source":"读取节点文件", "desktop private-transit-sources":"读取中转节点列表", "desktop private-transit-source":"读取中转节点文件", "desktop private-engine-info":"检查内置代理与物理接口", "desktop private-engine-plan":"预览内置代理设置", "desktop private-engine-apply":"保存内置代理设置",
            "desktop subscription-add":"读取并保存订阅", "desktop subscription-update":"更新订阅节点列表", "desktop subscription-list":"读取已保存的订阅", "desktop subscription-policy":"保存订阅定时检查设置", "desktop subscription-refresh-due":"检查到期订阅更新",
            "desktop private-manual-node-list":"读取已保存的静态代理", "desktop private-manual-node-add":"保存静态代理", "desktop private-manual-node-remove":"删除静态代理",
            "desktop private-node-probe":"测速节点延迟与丢包", "desktop transit-health":"检测中转入口健康", "desktop transit-policy-set":"保存中转自动跟进设置", "desktop transit-refresh-plan":"预览中转入口刷新", "desktop transit-refresh-apply":"保存中转入口刷新", "desktop dev-acceleration-apply":"保存开发下载加速设置",
            "desktop discover":"检查本机软件", "desktop profile":"读取这套配置", "desktop draft":"准备新的配置", "desktop dashboard":"检查当前设置", "desktop live-status":"刷新保护状态",
            "desktop private-engine-review":"查看内置代理来源更新", "desktop private-engine-refresh-plan":"预览原节点更新", "desktop private-engine-status":"读取内置 Mihomo 状态", "desktop account-login-terminal":"打开专用登录命令行", "desktop account-status":"检查本地 Claude 账号", "desktop account-plan":"预览环境使用的账号", "desktop account-apply":"确认此环境使用的账号", "desktop isolation-audit":"检查项目共享设置",
            "desktop environments":"读取独立环境", "desktop environment-create":"新建独立环境", "desktop environment-rename":"修改环境名称", "desktop environment-archive":"归档这个环境", "desktop environment-restore":"恢复这个环境", "desktop environment-delete-plan":"查看删除范围", "desktop environment-delete-apply":"彻底删除环境", "desktop environment-switch-check":"检查能否切换环境",
            "desktop workflow-start":"开始准备保护", "desktop workflow-next":"准备专用程序", "desktop workflow-list":"读取设置进度", "desktop workflow-resume":"继续上次设置", "desktop workflow-abandon":"结束这次设置流程",
            "desktop deployment-plan":"预览要写入的配置", "desktop deployment-apply":"写入刚才预览的配置", "desktop open-workspace":"检查连接并打开 VSCode", "desktop terminal-open":"准备项目命令行", "desktop strict-stop":"停止隔离容器", "desktop strict-status":"检查严格模式", "desktop strict-selftest":"检查容器隔离", "desktop strict-prepare":"准备容器隔离镜像", "desktop strict-cleanup":"清理隔离容器", "desktop strict-login-terminal":"准备隔离容器登录终端", "desktop strict-identity-rotate":"更换隔离容器设备身份", "desktop strict-backend-set":"切换 Claude 运行位置", "desktop strict-host-bridge-set":"更新本机能力桥接设置", "desktop strict-mounts-set":"更新附加共享目录", "desktop vz-status":"检查内置 Apple 虚拟机", "desktop vz-prepare":"准备内置 Apple 虚拟机", "desktop vz-rollback":"回退上一版内置虚拟机系统盘", "desktop vz-import-image":"导入 Debian 虚拟机镜像", "desktop vz-settings-set":"保存内置虚拟机资源设置", "desktop vz-start":"启动内置 Apple 虚拟机", "desktop vz-stop":"停止内置 Apple 虚拟机", "desktop vz-cleanup":"清理内置 Apple 虚拟机数据", "desktop vz-migrate-env":"切换环境到内置 Apple 虚拟机", "desktop keepawake-status":"读取防休眠设置", "desktop keepawake-set":"更新防休眠设置", "desktop ready":"启动保护并检查连接",
            "desktop isp-source-plan":"生成 ISP 覆写预览", "desktop legacy-guard-audit":"检查旧版保护迁移提示",
            "desktop clash-setup-plan":"检查 Clash 设置", "desktop clash-setup-apply":"添加 CC Care 配置",
            "desktop extension-install":"准备专用插件", "desktop extension-import":"导入插件安装文件", "desktop extension-status":"检查专用插件安装文件", "desktop nodes":"读取 Clash 节点", "guard check":"检查实际连接", "guard start":"启动保护", "guard stop":"停止保护", "guard status":"查看后台保护状态",
            "network system":"检查 Mac 的网络设置", "network audit":"检查 Clash 当前设置", "dns check":"检查 DNS 路径", "privacy verify":"检查 Claude 程序", "privacy enable":"启用设备信息保护", "privacy disable":"停用设备信息保护", "privacy status":"查看程序检查记录", "privacy requests":"更改用量查询等请求",
            "vscode harden":"准备专用 Claude 插件", "vscode audit":"检查专用插件", "vscode open":"打开专用 VSCode", "browser configure":"设置登录用 Firefox", "browser firefox-updates":"关闭 Firefox 自动更新", "desktop firefox-update-status":"读取 Firefox 自动更新设置", "desktop app-routing-status":"读取其他 AI 工具的出口规则", "desktop app-routing-plan":"预览其他 AI 工具的出口规则", "desktop app-routing-apply":"写入其他 AI 工具的出口规则", "desktop tool-exit-plan":"预览专用出口", "desktop tool-exit-apply":"保存并启动专用出口", "desktop tool-exit-start":"启动专用出口", "desktop tool-exit-stop":"停止专用出口", "desktop tool-exit-remove":"删除专用出口", "desktop tool-exit-discard":"删除未完成的专用出口", "desktop tool-exit-list":"读取专用出口", "desktop tool-exit-sources":"读取节点来源", "desktop firefox-update-disable":"关闭 Firefox 自动更新", "desktop firefox-update-enable":"恢复 Firefox 自动更新", "browser open":"打开登录链接",
            "desktop browser-transport-plan":"预览浏览器连接方式", "desktop browser-transport-apply":"保存浏览器连接方式", "desktop browser-transport-status":"读取浏览器连接方式",
            "desktop browser-fingerprint-plan":"预览浏览器隐私模式", "desktop browser-fingerprint-apply":"保存浏览器隐私模式", "desktop browser-fingerprint-status":"读取浏览器隐私模式",
            "desktop cli-network-sandbox-set":"切换 CLI 内核防旁路沙箱", "desktop cli-network-sandbox-status":"读取 CLI 网络沙箱状态",
            "desktop git-guard-inspect":"检查项目 Git 配置与 Hook", "desktop git-guard-quarantine":"隔离可疑 Git Hook",
            "desktop browser-web":"打开 Claude 网页版", "desktop browser-check":"检查专用浏览器保护", "desktop browser-protection":"检查浏览器配置", "desktop browser-status":"查看登录浏览器状态", "desktop browser-blank":"打开登录用 Firefox", "desktop browser-close":"关闭登录用 Firefox", "desktop diagnostic":"生成排查报告",
            "desktop region-check":"检查出口时区与定位策略", "desktop region-enable":"启用出口地区保护",
            "desktop history":"读取修改记录", "desktop recovery-plan":"预览中断后的恢复", "desktop recovery-apply":"恢复中断的修改", "desktop remove-plan":"预览停用 CC Care", "desktop remove-apply":"停用这套配置的 CC Care 集成",
            "desktop system-plan":"预览 Mac 网络改动", "desktop system-apply":"授权修改 Mac 网络", "desktop system-history":"读取网络备份", "desktop system-restore-plan":"预览恢复 Mac 网络",
            "desktop profile-update-plan":"预览节点等设置的修改", "desktop profile-update-apply":"保存节点等设置的修改",
            "desktop data-temp-clear":"清理中断留下的迁移临时资料", "desktop data-audit":"检查资料位置与登录来源", "desktop data-export":"导出所选资料", "desktop data-import":"导入为新备份", "desktop data-inventory":"查看本机资料", "desktop data-plan":"预览资料操作", "desktop data-apply":"执行刚才预览的资料操作"
        ]
        if args.first == "rollback" { return "恢复这次修改前的设置" }
        if args == ["desktop-setup"] { return "准备专用程序" }
        if args == ["desktop-transit-refresh"] { return "刷新两跳中转入口" }
        if args == ["desktop-dev-accel-save"] { return "保存开发下载加速设置" }
        return titles[key] ?? "处理当前操作"
    }
    static func success(_ args:[String],dedicated:Bool=false) -> String {
        switch args.prefix(2).joined(separator:" ") {
        case "desktop strict-stop":return "已确认本环境的隔离容器停止，容器中的账号资料和项目文件保留。"
        case "privacy requests":return "请求设置已保存。请重新准备专用程序、写入后台设置，再启动保护；账号、设备身份和节点保留。"
        case "desktop subscription-add":return "订阅已保存。选择具体节点，再继续准备专用程序。"
        case "desktop subscription-update":return "订阅列表已更新，正在使用的节点副本没有更换。"
        case "desktop subscription-list":return "已读取本环境保存的订阅；没有下载或更换节点。"
        case "desktop private-manual-node-list":return "已读取本环境保存的静态代理；没有更换当前连接。"
        case "desktop private-manual-node-add":return "静态代理已保存到本环境私有目录。确认出口国家与网卡后，预览并保存生效。"
        case "desktop private-manual-node-remove":return "已删除所选静态代理记录。"
        case "desktop account-login-terminal":return "登录终端已打开。请在终端完成 Claude 登录，再回这里刷新账号。"
        case "desktop account-apply":return "账号对应关系已保存。没有替你登录、退出或移动凭据；启动时仍会重新检查本地账号。"
        case "desktop environment-delete-plan":return "删除范围已准备，请确认环境名称后再删除。"
        case "desktop environment-delete-apply":return "环境的本机资料已彻底删除。其他环境和项目文件保留。"
        case "desktop environment-create":return "新的设备身份和空白资料已创建。接下来选择这个环境的连接节点，原环境保留。"
        case "desktop environment-rename":return "环境名称已修改。设备身份、节点和登录资料没有改变。"
        case "desktop environment-archive":return "环境已归档，所有资料保留。需要时可以恢复使用。"
        case "desktop environment-restore":return "环境已恢复。启动前仍会检查程序、节点和保护状态。"
        case "desktop clash-setup-plan":return "Clash 设置已检查。请查看这次要添加的内容。"
        case "desktop clash-setup-apply":return "Clash 配置已检查。接下来准备专用程序。"
        case "desktop isp-source-plan":return "ISP 覆写已生成，尚未写入 Clash。"
        case "desktop legacy-guard-audit":return "脚本只读检查已完成，请核对迁移提示。"
        case "desktop browser-transport-plan":return "浏览器连接切换已列出，请核对后保存。"
        case "desktop browser-transport-apply":return "连接方式已保存，下次打开这个环境的专用 Firefox 时生效；登录资料保留。"
        case "desktop browser-fingerprint-plan":return "浏览器隐私模式切换已列出，请核对后保存。"
        case "desktop browser-fingerprint-apply":return "隐私模式已保存，下次打开这个环境的专用 Firefox 时生效；账号与 Cookie 保留。"
        case "desktop cli-network-sandbox-set":return "CLI 内核网络沙箱策略已保存，下次启动 Claude 时生效。"
        case "desktop git-guard-inspect":return "项目 Git 配置与 Hook 只读扫描已完成。"
        case "desktop git-guard-quarantine":return "已将所选 Git Hook 移入本环境隔离区（已取消可执行权限），原仓库其他文件未改动。"
        case "desktop browser-web":return "页面已交给当前环境的专用 Firefox。已有窗口会复用；网页是否加载成功，请在浏览器中确认。"
        case "desktop browser-check":return "收到浏览器检查结果。请查看实际读数和未验收范围。"
        case "desktop region-check":return "地区检查已结束。出口绑定、进程读数和浏览器实测请分别查看。"
        case "desktop region-enable":return "出口地区保护已启用。请退出专用窗口，重新准备专用程序并写入后台设置。"
        case "desktop program-version-apply":return "插件和 CLI 的配套版本已保存。接下来重新准备专用程序，写入后台设置，再启动保护。账号、会话、指纹和节点保留。"
        case "desktop program-version-plan":return "版本切换已列出。"+closeWindowsFirst
        case "desktop program-versions":return "已读取本环境的程序版本；可用更新来自 CC Care 的兼容列表。"
        case "desktop extension-install":return "专用插件安装文件已准备。继续向导，单独检查并写入后台设置。"
        case "desktop extension-status":return "插件文件检查完成，保护状态请另外检查。"
        case "desktop discover":return "软件检查结束。缺少的项目会列在设置向导里。"
        case "desktop deployment-plan":return "改动已列出。核对后再写入配置。"
        case "desktop deployment-apply":return dedicated ? "后台启动设置已写入，无需重载 Clash。下一步点击“启动保护”。":"配置已写入。请在 Clash 重载当前配置，再检查连接。"
        case "desktop open-workspace":return "VSCode 已打开。需要登录时，在 Claude 面板点击登录。"
        case "desktop terminal-open":return "启动文件已准备，正在交给终端。请在终端查看实际结果。"
        case "desktop exit-profile-check":return "已查询出口网络类型。"
        case "desktop strict-status":return "已读取隔离容器状态。"
        case "desktop strict-selftest":return "容器隔离自检已完成，结果见隔离容器状态。"
        case "desktop strict-prepare":return "容器隔离镜像已准备好。"
        case "desktop program-review-run":return "新版本审核已结束，结果见程序版本。"
        case "desktop strict-cleanup":return "已清理这个环境的隔离容器。"
        case "desktop ready":return "连接检查通过。可以回首页打开项目。"
        case "guard stop":return "保护已停止，配置和账号已保留。若在修改设置，请回到本页的写入按钮继续；完成后再点“启动保护”。"
        case "desktop remove-apply":return dedicated ? "CC Care 内置代理集成已停用，账号资料保留，无需重载 Clash。单独修改过的 Mac DNS / IPv6 请按记录恢复。":"外部兼容集成已停用，账号资料保留。请在 Clash 重载；系统 DNS / IPv6 如有改动，请单独恢复。"
        case "browser configure":return args.contains("--apply") ? "Firefox 设置已保存。请重新准备专用 Claude 插件。":"Firefox 设置预览已生成，详情中可核对改动。"
        case "vscode harden":return args.contains("--apply") ? "专用插件已准备。接下来写入后台设置并启动保护；外部兼容模式另需核对 Clash 改动。":"插件准备预览已生成，原插件保留。"
        case "desktop system-apply":return "网络操作已结束，请核对读回结果和备份记录。"
        case "desktop data-export":return "资料已加密导出。请妥善保存文件和密码。"
        case "desktop data-import":return "已导入为一份新备份，当前资料没有改变。请先检查范围，再预览恢复。"
        case "desktop data-plan":return "范围已经列出。请核对要处理的资料，再决定是否继续。"
        case "desktop data-apply":return "资料操作已完成。已删除的备份无法恢复；其他操作的备份可在下方查看。钥匙串里的登录凭据未改动。"
        default:return title(args) + "已完成。"
        }
    }
    static func confirmation(_ args:[String]) -> String {
        if args == ["desktop-setup"] {return "将检查 Claude 程序、启用设备信息保护，并准备专用 VSCode 和 Firefox。出口节点和后台保护的改动会另外列出预览，确认后再写入。"}
        if args == ["desktop-transit-refresh"] {return "将从绑定的物理网卡查询同名中转节点的入口地址。订阅指定的解析器可能使用明文 TCP 或 UDP DNS，只接受公网 IPv4。随后将重新准备专用程序、写入后台设置并重启核验最终出口 IP 与国家。最终出口 VPS、账号与设备身份保持不变。"+runKeepsClaudeTasks}
        if args == ["desktop-dev-accel-save"] {return "将更新开发下载加速白名单，重新准备专用程序、写入后台设置并重启核验固定出口。仅所选公开代码／包仓库的精确 HTTPS(443) 域名走所选加速通道，Claude 及其他所有流量仍严格锁定在固定出口 VPS。"+runKeepsClaudeTasks}
        switch args.prefix(2).joined(separator:" ") {
        case "desktop program-review-run":return "将从微软官方插件市场下载这一版 Claude Code（约 150 MB），检查 Anthropic 签名和官方发布清单，与已审核的版本逐项对比，再运行离线隐私、账号、浏览器和面板测试。约 5–10 分钟，最后会短暂打开一个空白 VSCode 窗口。全程使用临时资料，不用你的账号，不切换正在使用的程序；通过后这一版才会出现在可选列表里。"
        case "desktop strict-stop":return "将停止这个环境的隔离容器，包括旧版或意外断开后仍在运行的容器进程。请先保存正在执行的工作；原 Cindy 任务下一条消息会自动用最新配置接续历史对话（无需新开任务），项目文件、容器中的登录资料和其他环境保留。"
        case "desktop strict-prepare":return "将在隔离容器引擎中核对基础镜像并下载官方 Linux 版 Claude Code（按内置 SHA-256 哈希核验，约 200 MB，网速慢时可本地导入）。不会修改现有环境、节点或 Clash。"
        case "desktop strict-cleanup":return "将永久删除这个环境的容器隔离数据，包括容器里的登录、会话和缓存。请先退出容器终端；有遗留任务时先用“停止隔离容器”。确认删除完成后才会显示成功。不影响原生账号、项目和其他环境。"
        case "desktop strict-login-terminal":return "将在终端启动本环境的隔离容器登录流程：检测到 Claude 官方登录链接时会自动在本环境的专用 Firefox 打开（不会使用系统默认浏览器）；如授权链接使用 localhost 回调，会启动单次本地回调桥接自动回传容器（不开放额外容器出口），也支持手动粘贴验证码。"
        case "desktop strict-identity-rotate":
            if let raw=args.dropFirst(2).first?.data(using:.utf8),
               let obj=(try? JSONSerialization.jsonObject(with:raw)) as? [String:Any] {
                let resetVolume=obj["resetVolume"] as? Bool == true
                let resetClaude=obj["resetClaudeState"] as? Bool == true
                var extras:[String]=[]
                if resetVolume {extras.append("删除容器 home 数据卷（缓存与容器内全局设置）")}
                if resetClaude {extras.append("删除容器登录凭据（.credentials.json）、设备密钥（.device-keys.json*）、账号绑定与专用 VSCode 设备标识缓存，并将 .claude.json 移出容器挂载目录归档（保留项目源码、settings.json 与对话记录）")}
                let extraText=extras.isEmpty ? "":"，同时"+extras.joined(separator:"，并")
                let note=resetClaude ? "清理后需要重新登录新的独立账号，并建议同步清理本环境专用 Firefox 数据或更换独立出口节点。请先退出该环境的所有隔离容器、专用 VSCode 和 Firefox。":"注意：仅更换设备身份不会清除原登录；如果继续登录旧账号或保留原登录资料，新身份仍可能与旧账号关联。请先退出该环境所有隔离容器。"
                return "将重新生成这个环境的隔离容器主机名、MAC、machine-id 与 Linux 用户名"+extraText+"。"+note
            }
            return "将重新生成这个环境的隔离容器主机名、MAC、machine-id 与 Linux 用户名（如选择了清卷或清理登录状态，会按勾选执行）。请先退出该环境所有隔离容器。"
        case "desktop strict-backend-set":return "更改运行位置前需要停止该环境的后台保护，并退出所有 Claude、Cindy、专用 VSCode 和 Firefox 会话。升级到隔离容器时会建立新的 Linux 设备身份，保留节点与出口配置。"
        case "desktop strict-host-bridge-set":
            if let raw=args.dropFirst(2).first?.data(using:.utf8),
               let obj=(try? JSONSerialization.jsonObject(with:raw)) as? [String:Any],
               let tier=obj["tier"] as? String {
                switch tier {
                case "isolated":
                    return "将切换为「仅容器隔离」：关闭本机能力桥接，后续新启动的会话将完全留在隔离容器内运行，无法调用本机命令或读取项目外文件（保留原生文件 Diff 与检查点回滚）。已在运行的旧 Cindy 任务在空闲退出或重启旧容器后续聊时会自动应用。"
                case "hybrid":
                    return "将切换为「混合增强（推荐）」：项目内文件继续走原生工具（完整保留 Cindy 的原生文件 Diff 视图与检查点回滚），所有命令行统一走本机受控通道（停用容器内 Bash 避免试错），并允许只读项目外文件。对新会话及重启旧容器后续聊的 Cindy 任务生效；系统目录、~/.ssh、钥匙串与 CC Care 资料始终禁止访问。"
                case "full-host":
                    return "将切换为「全本机执行」：所有文件读写与命令均走本机受控通道（注意：Cindy 的原生文件 Diff 视图与检查点回滚将不可用，Git 回滚仍正常可用）。对新会话及重启旧容器后续聊的 Cindy 任务生效；设备身份与 Anthropic 流量仍留在隔离容器与 Guard 内，系统目录、~/.ssh、钥匙串与 CC Care 资料始终禁止访问。"
                default:break
                }
            }
            return "将更新这个环境的隔离容器「本机能力」配置（strict/host-bridge.json），对之后新启动的会话生效；已在运行的旧 Cindy 任务在空闲退出或重启旧容器后续聊时，也会自动用新配置接续原对话。注意：开启「全本机执行」或主目录 ~ 自动切换后，文件改动走本机通道，Cindy 的原生文件 Diff 视图与检查点回滚将不可用；系统目录、~/.ssh、钥匙串与 CC Care 资料目录始终禁止访问。"
        case "desktop strict-mounts-set":return "将更新这个环境的隔离容器附加共享目录列表（strict/extra-mounts.json），对之后新启动的会话生效；已在运行的旧 Cindy 任务在空闲退出或重启旧容器后续聊时，也会自动用新配置接续原对话。系统目录、主目录本身、~/.ssh 与 CC Care 资料目录始终禁止共享。"
        case "desktop vz-prepare":return "将下载并按固定 SHA-512 核对官方 Debian 13（arm64）云镜像（约 230 MB），并在独立新系统盘上完成初始化、容器引擎安装、基础镜像构建与无外网开机核对；全部通过后才原子替换当前系统盘并保留上一版旧盘备份（若已有运行中的隔离容器会先拒绝，且本机侧的设备身份与 Claude 登录态始终保留，但虚拟机内部缓存卷会随新盘重置）。"
        case "desktop vz-rollback":return "将停止当前空闲的内置 Apple 虚拟机，并把系统盘、EFI 状态以及两份校验记录一起恢复到重新准备之前的上一版备份（原有本机侧设备身份与 Claude 登录态不受影响）。"
        case "desktop vz-cleanup":return "将停止内置 Apple 虚拟机并删除其系统盘与镜像缓存。各环境的容器设备身份（strict/identity.json）、Claude 登录资料（.credentials.json）和节点配置全部保留，不受影响。"
        case "desktop vz-migrate-env":return "将这个环境的容器运行时切换为「内置 Apple 虚拟机」。原有设备身份（主机名、MAC、machine-id、用户名）、Claude 登录态、本机能力桥接与附加共享目录全部 100% 保留，无需重新登录；请先退出这个环境所有运行中的隔离容器。"
        case "desktop keepawake-set":return "只修改全局防休眠开关（keepawake.json）。开启后仅在活跃的容器或命令行任务期间调用 macOS caffeinate 防止空闲休眠，电池低于 20% 时自动暂停，不影响已运行的连接或保护。"
        case "desktop exit-ip-lock-set":return "只修改当前最终出口节点的静态 IP 锁规则（默认关闭，按节点分别记住）。开启后，若同一节点在同国家下出口 IP 发生变化，Guard 会立刻暂停外网并等你确认；本地仅保存 HMAC 与脱敏 IP。"
        case "desktop exit-ip-lock-confirm":return "把刚才检测到的新出口 IP 确认为当前节点的新静态 IP 基准，并重新检查连接恢复外网。不会更换节点、账号或设备身份。"
        case "privacy requests":return "只更改这个环境是否允许用量查询、订阅余量、插件目录等请求。默认阻止可减少后台频繁调用 /api/oauth/usage 触发 429 限流；第一条消息后仍可从正常响应头获取余量。开启后请避免同时使用 CodexBar 或 OpenUsage 等第三方用量轮询工具。请先保存工作，退出这个环境打开的 Claude 终端、VSCode 和 Firefox，再停止保护。保存后需要重新准备专用程序、写入后台设置并启动保护；遥测拦截、出口节点、账号和设备身份保留。"
        case "desktop program-version-apply":return "将同时保存预览中的插件和 CLI 版本，然后重新准备专用程序。请先保存工作，退出这个环境打开的 Claude 终端、VSCode 和 Firefox，再停止保护。账号、会话、指纹和节点保留。程序切换本身不代表保护已就绪。"
        case "desktop browser-transport-apply":return "只切换已预览的专用 Firefox 连接方式。请先退出这个专用浏览器；不用停止保护或退出 VSCode。下次打开生效，账号、Cookie、设备身份、代理节点与 DNS 保留。"
        case "desktop browser-fingerprint-apply":return "只切换已预览的专用 Firefox 隐私模式。请先退出这个专用浏览器；不用停止保护或退出 VSCode。下次打开生效，独立 Profile、代理锁定、WebRTC 关闭、出口时区与账号 Cookie 全部保留。"
        case "desktop cli-network-sandbox-set":return "只修改这个环境的 CLI 内核网络沙箱策略。开启严控防旁路后，macOS 内核会在进程层拦截 Claude CLI 及子进程对所有外部 IP 的 TCP／UDP 直连，仅放行本机 Guard 与本地回环端口；不影响 VSCode 封印、账号或运行中的后台保护，下次启动命令行即生效。"
        case "desktop git-guard-quarantine":return "将把所选的可执行 Hook 文件从当前项目的 .git/hooks 移入本环境的只读隔离区（取消执行权限并保存 SHA-256 记录），防止在宿主机执行 git 时意外触发。不会修改代码文件或提交历史。"
        case "desktop protection-repair-apply":return "只执行已预览的本环境修复准备。发生改变的专用插件会保留在修复记录中，再从审阅过的安装文件重新准备。请先保存工作，退出这个环境打开的 Claude 终端、VSCode 和 Firefox，再停止保护；账号和设备身份保留，不改动 Clash。"
        case "desktop region-language-apply":return "保存已预览的专用语言策略，保留账号和节点。请先保存工作，退出这个环境打开的 Claude 终端、VSCode 和 Firefox，再停止保护。保存后需要重新准备专用程序并写入后台设置；不会改系统语言。"
        case "desktop node-certificate-trust":return "专用代理将不再核实这个机场节点的服务器证书，就像订阅里写了 skip-cert-verify。证书校验失败常见于机场使用自签证书；但如果是有人冒充节点，对方能看到代理协议里的密码，并可能把流量引到别的出口。Claude 的内容仍是端到端 HTTPS，出口国家检查和其他保护照常执行，出口不对仍会拦住。只影响这个环境的这一个节点，随时可以撤销。不确定时，先运行“证书诊断”。"
        case "desktop node-certificate-untrust":return "专用代理将重新核实这个节点的服务器证书。如果证书仍然无法验证，这个节点会连不上，届时会再次请你决定。"
        case "desktop tls-diagnose":return "分别直连和经过这个环境的节点，访问连接检查与时区查询用的 4 个服务（www.cloudflare.com、1.1.1.1、ipwho.is、ipapi.co），只检查它们的 HTTPS 证书和服务器时间。直连会让这些服务看到你当前网络的 IP。证书校验不通过的连接不发送任何请求；不读取或发送 Claude 账号、Cookie、订阅，不修改任何设置。"
        case "desktop exit-profile-check":return "通过这个环境的出口节点，向 ipinfo.io 查询出口所属的网络，再向 PeeringDB 查询网络类型。这两个第三方服务会看到出口 IP（不含账号、环境名或设备信息）。ISP 只表示运营商网络，不代表具体 IP 是住宅；连接检查没有通过时不会发出任何请求。"
        case "desktop service-transport-check":return "主动访问 claude.ai 和 api.anthropic.com，只检查无账号的 TLS/HTTP 传输。不发送 Cookie 或令牌，不登录；401/403 等响应不代表账号可用，也不代表所有网络路径已防泄漏。"
        case "desktop protection-dns-check":return "主动访问 Cloudflare 出口和 DNS 诊断地址，不访问 Claude，不修改系统 DNS。这只验证所测专用 DNS 入口，不能证明所有应用路径都没有泄漏。"
        case "desktop account-login-terminal":return "打开终端，只运行此环境的 Claude 登录。隔离容器环境在容器里登录，登录保存在环境资料目录的 .credentials.json；授权页只在这个环境的专用 Firefox 打开，也可以复制链接粘贴进去。仍经过这个环境的后台保护。不会替你输入账号或完成授权。登录会更新此环境的凭据，原对话与节点保留。"
        case "desktop account-apply":return "只把刚才预览的本地账号确认为此环境应使用的账号。不会登录、退出、刷新令牌或搬移凭据，也不会改变设备身份或节点。账号后来改变时，启动会停止并提示你重新检查。"
        case "desktop environment-create":return "创建一套新的受管设备身份，以及空白的 Claude、专用 Firefox 和 VSCode 资料。不会复制旧账号、Cookie 或身份检查记录，也不会修改原环境。"
        case "desktop environment-rename":return "只修改显示名称，内部编号、设备身份和登录资料保持不变。"
        case "desktop environment-archive":return "归档后不再启动这个环境，但会保留设备身份、节点和全部资料。请先保存工作，退出这个环境打开的 Claude 终端、VSCode 和 Firefox，再停止保护；正在使用时不能归档。"
        case "desktop environment-restore":return "把已归档的环境放回列表。不会自动启动保护、打开窗口或重新登录，原有资料保留。"
        case "desktop clash-setup-apply":return "只执行刚才预览的接入文件和订阅关联改动，并保存原文件用于恢复。若提示需要退出 Clash，请先从菜单栏完全退出；不会自动重载或切换节点。写入后重新打开 Clash，再继续准备保护。"
        case "desktop region-enable":return "为当前配置启用按出口 IP 匹配时区和语言的保护。不会修改整台 Mac 的时区或系统语言；启用后需重新准备专用程序，已打开的窗口需退出后重开。"
        case "desktop data-temp-clear":return "只删除当前配置由 CC Care 创建并能确认归属的迁移临时工作副本。它们可能是上次中断时留下的未加密资料；已验证备份、导出文件和正在使用的资料不会删除。"
        case "desktop data-apply":return "只执行刚才预览的范围。清理和恢复会先备份；删除备份不再创建副本，删除后不能恢复。遇到文件变化会停止。钥匙串与设备身份不变。"
        case "desktop deployment-apply":return "只写入刚才预览的启动器、后台保护和 Clash 配置。原有脚本内容会保留。写入后需要在 Clash 重载当前配置。"
        case "desktop system-apply":return "将修改预览中选定的 Mac 网络服务，可能影响这台电脑的其他应用。macOS 随后会要求管理员授权；原值会保存用于恢复。"
        case "desktop workflow-abandon":return "结束这次设置流程，保留已经完成的修改。需要撤销修改，请到“资料与备份”的修改记录查看。"
        case "desktop remove-apply":return "按预览停用后台保护，撤回这套配置的脚本和启动器改动。保留账号资料和设备身份；系统 DNS / IPv6 需单独恢复。"
        case "desktop profile-update-apply":return "保存刚才预览的节点、国家或端口修改，保留账号资料和设备身份。之后重新准备专用程序并写入后台设置；只有外部兼容模式才写入 Clash 配置。"
        case "guard stop":return "停止当前配置的保护。已打开的 VSCode、终端和网页版里的 Claude 会断开。账号、节点和工作资料都保留；不会恢复系统 DNS/IPv6，也不会关闭 Clash 或改动日常 TUN、系统代理。请先保存工作。修改完成后，再点“启动保护”。"
        case "desktop browser-close":return "关闭这套配置的登录用 Firefox。请先确认网页中的操作已经完成。"
        default:return "将进行“" + title(args) + "”。修改会先经过核心校验；遇到其他程序留下的冲突会停止。"
        }
    }
    static func record(_ id:String) -> String {
        guard let first=id.split(separator:"-").first,let ms=Double(first) else{return id}
        return Date(timeIntervalSince1970:ms/1000).formatted(date:.abbreviated,time:.shortened)
    }
}
