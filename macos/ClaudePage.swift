import AppKit
import SwiftUI

// The Claude tab: web chat, the account, programs and launch paths. The
// overview is the only page that offers "打开 Claude 网页版"; subpages start
// with their back row. Each function lives in exactly one place: window
// management and connection mode in the Firefox page, browser measurements in
// the connection tab's checks.
struct OrcaIntegrationIssue:Identifiable {
    let code:String
    let severity:String
    let title:String
    let detail:String
    var id:String { code + ":" + title }
    init?(_ raw:[String:Any]) {
        guard let title=raw["title"] as? String,!title.isEmpty else {return nil}
        self.code=raw["code"] as? String ?? ""
        self.severity=raw["severity"] as? String ?? "warn"
        self.title=title
        self.detail=raw["detail"] as? String ?? ""
    }
}

struct OrcaIntegrationStatus {
    let environment:String
    let installed:Bool
    let running:Bool
    let runningPids:[Int]
    let pinnedCommand:String
    let pinnedLauncherReady:Bool
    let activeCommand:String
    let activeLauncherReady:Bool
    let profileId:String
    let schemaSupported:Bool
    let hashValid:Bool
    let canAutoApply:Bool
    let reason:String
    let binding:String
    let boundEnvironment:String
    let claudeCommand:String
    let usagePollingDisabled:Bool
    let permissionsSafe:Bool
    let effectiveClaudePermission:String
    let hasSkipPermissionsArg:Bool
    let configDirClean:Bool
    let ready:Bool
    let issues:[OrcaIntegrationIssue]

    init?(_ raw:[String:Any]) {
        self.environment=raw["environment"] as? String ?? ""
        self.installed=raw["installed"] as? Bool ?? false
        self.running=raw["running"] as? Bool ?? false
        self.runningPids=(raw["runningPids"] as? [NSNumber])?.map{$0.intValue} ?? []
        self.pinnedCommand=raw["pinnedCommand"] as? String ?? ""
        self.pinnedLauncherReady=raw["pinnedLauncherReady"] as? Bool ?? false
        self.activeCommand=raw["activeCommand"] as? String ?? ""
        self.activeLauncherReady=raw["activeLauncherReady"] as? Bool ?? false
        self.profileId=raw["profileId"] as? String ?? ""
        self.schemaSupported=raw["schemaSupported"] as? Bool ?? false
        self.hashValid=raw["hashValid"] as? Bool ?? false
        self.canAutoApply=raw["canAutoApply"] as? Bool ?? false
        self.reason=raw["reason"] as? String ?? ""
        self.binding=raw["binding"] as? String ?? "unknown"
        self.boundEnvironment=raw["boundEnvironment"] as? String ?? ""
        self.claudeCommand=raw["claudeCommand"] as? String ?? ""
        self.usagePollingDisabled=raw["usagePollingDisabled"] as? Bool ?? false
        self.permissionsSafe=raw["permissionsSafe"] as? Bool ?? false
        self.effectiveClaudePermission=raw["effectiveClaudePermission"] as? String ?? "unknown"
        self.hasSkipPermissionsArg=raw["hasSkipPermissionsArg"] as? Bool ?? false
        self.configDirClean=raw["configDirClean"] as? Bool ?? true
        self.ready=raw["ready"] as? Bool ?? false
        self.issues=(raw["issues"] as? [[String:Any]] ?? []).compactMap(OrcaIntegrationIssue.init)
    }

    var bindingTitle:String {
        switch binding {
        case "pinned-current": return "已固定绑定当前环境"
        case "active-follow": return "自动跟随当前活跃环境"
        case "pinned-other": return boundEnvironment.isEmpty ? "指向其他 CC Care 环境":"指向其他环境（\(boundEnvironment)）"
        case "custom": return "指向其他自定义命令"
        case "empty": return "尚未配置（仍走本机默认 claude）"
        default: return "尚未读取"
        }
    }
    var commandBound:Bool { binding=="pinned-current" || binding=="active-follow" }
}

extension Controller {
    static func cindyPluginURL(in bundle:Bundle = .main)->URL? {
        guard let url=bundle.url(forResource:"CC-Care-Claude",withExtension:"cindy",subdirectory:"Integrations"),
              let values=try? url.resourceValues(forKeys:[.isRegularFileKey,.isSymbolicLinkKey]),
              values.isRegularFile == true,values.isSymbolicLink != true else {return nil}
        return url
    }
    func installedCindyAppURL(for plugin:URL)->URL? {
        let workspace=NSWorkspace.shared
        let identifiers=["com.xd.cindy","com.xd.cindycn","com.xd.cindydev"]
        if let selected=workspace.urlForApplication(toOpen:plugin),let id=Bundle(url:selected)?.bundleIdentifier,
           identifiers.contains(id) {return selected}
        return identifiers.lazy.compactMap {workspace.urlForApplication(withBundleIdentifier:$0)}.first
    }
    func revealCindyPlugin() {
        guard let plugin=Self.cindyPluginURL() else {showToast("安装包缺少随附的 Cindy 插件");return}
        NSWorkspace.shared.activateFileViewerSelecting([plugin])
    }
    func openCindyPlugin() {
        let installed=URL(fileURLWithPath:"/Applications/CC Care.app",isDirectory:true)
        guard Bundle.main.bundleURL.resolvingSymlinksInPath().path == installed.resolvingSymlinksInPath().path else {
            showToast("请先将 CC Care 拖到「应用程序」，从那里打开后再安装 Cindy 插件")
            return
        }
        guard let plugin=Self.cindyPluginURL() else {showToast("安装包缺少随附的 Cindy 插件");return}
        guard let app=installedCindyAppURL(for:plugin) else {
            showToast("请先安装 Cindy，再从本地导入这个插件")
            NSWorkspace.shared.activateFileViewerSelecting([plugin])
            return
        }
        let config=NSWorkspace.OpenConfiguration()
        config.activates=true
        NSWorkspace.shared.open([plugin],withApplicationAt:app,configuration:config) { _,error in
            Task { @MainActor in
                if error != nil {
                    self.showToast("未能在 Cindy 打开插件。请在 Cindy 的插件页从文件安装")
                    NSWorkspace.shared.activateFileViewerSelecting([plugin])
                } else {
                    self.showToast("已将插件交给 Cindy，请在 Cindy 确认安装")
                }
            }
        }
    }
}

struct CindyPluginInstallActions:View {
    @EnvironmentObject var m:Controller
    var body:some View {
        let plugin=Controller.cindyPluginURL()
        VStack(alignment:.leading,spacing:8) {
            CareFlow(spacing:8) {
                Button("打开 Cindy 确认安装",systemImage:"arrow.up.forward.app"){m.openCindyPlugin()}
                    .buttonStyle(.carePrimarySmall).disabled(plugin == nil)
                Button("在访达中显示插件",systemImage:"folder"){m.revealCindyPlugin()}
                    .buttonStyle(.careQuietSmall).disabled(plugin == nil)
            }
            Text("Cindy 没有弹出窗口时，打开「插件 → 从文件安装」，选中 CC-Care-Claude.cindy。")
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
        }
    }
}

struct CindyIntegrationCard:View {
    var body:some View {
        CareGroup(title:"接入 Cindy",detail:"在 Cindy 的原生聊天中使用 CC Care 的 Claude") {
            HStack(alignment:.top,spacing:10) {
                Image(systemName:"sparkles").font(.callout).foregroundStyle(CareTone.active.color)
                    .frame(width:22).padding(.top,2).accessibilityHidden(true)
                VStack(alignment:.leading,spacing:8) {
                    VStack(alignment:.leading,spacing:2) {
                        Text("CC Care · Claude").font(.callout.weight(.semibold))
                        Text("在 Cindy 确认安装后，新建本机任务，从聊天框下方选模型。可在插件设置里检查登录和保护状态。")
                            .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                    }
                    CindyPluginInstallActions()
                }.frame(maxWidth:.infinity,alignment:.leading)
            }.padding(.horizontal,CareMetrics.rowInset).padding(.vertical,12)
        }
    }
}

struct UltraMateSetupView: View {
    @EnvironmentObject private var m: Controller

    private let resources = "/Applications/CC Care.app/Contents/Resources"
    private var ultraMateURL: URL? {
        NSWorkspace.shared.urlForApplication(withBundleIdentifier: "cc.skylance.ultramate")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("固定环境 · \(m.env)").font(.callout.weight(.semibold))
            Text("在 UltraMate 的「设置 → 设备与 Agent」选择本机，点「添加自定义 Agent → 识别本地命令」。")
            copyRow("命令路径", value: resources + "/node")
            Text("展开「手动调整参数与环境变量」，在「启动参数」用「添加行」凑齐 4 行，按顺序逐项粘贴，然后点「一键添加」。")
            CareFlow(spacing:8) {
                copyRow("第 0 行 · 脚本路径", value: resources + "/core/bin/cac.cjs")
                copyRow("第 1 行 · acp", value: "acp")
                copyRow("第 2 行 · --env", value: "--env")
                copyRow("第 3 行 · 环境编号", value: m.env)
            }
            Text("添加后，在新对话中选择刚添加的 Agent。发送前，请在 CC Care 登录这个环境的 Claude 并等 Guard 通过出口检查。")
            if let url = ultraMateURL {
                Button("打开 UltraMate", systemImage: "arrow.up.forward.app") {
                    if !NSWorkspace.shared.open(url) { m.showToast("无法打开 UltraMate") }
                }.buttonStyle(.carePrimarySmall)
            } else {
                Text("这台 Mac 尚未找到 UltraMate。")
            }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
    }

    private func copyRow(_ label: String, value: String) -> some View {
        Button("复制 " + label, systemImage: "doc.on.doc") {
            NSPasteboard.general.clearContents()
            if NSPasteboard.general.setString(value, forType: .string) {
                m.showToast("已复制 " + label)
            }
        }.buttonStyle(.careQuietSmall)
    }
}

extension Controller {
    static func shellQuotedOrcaCommand(_ path:String)->String {
        guard path.rangeOfCharacter(from:CharacterSet.whitespaces.union(CharacterSet(charactersIn:"\"'\\"))) != nil else {return path}
        let escaped=path.replacingOccurrences(of:"\\",with:"\\\\").replacingOccurrences(of:"\"",with:"\\\"")
        return "\"\(escaped)\""
    }
    private func cacBaseURL(in home:URL? = nil)->URL {
        if let home {
            return home.appending(path:".cac")
        } else if let custom=ProcessInfo.processInfo.environment["CAC_HOME"],custom.hasPrefix("/") {
            return URL(fileURLWithPath:custom,isDirectory:true)
        } else {
            return FileManager.default.homeDirectoryForCurrentUser.appending(path:".cac")
        }
    }
    func orcaLauncher(in home:URL? = nil)->URL? {
        guard isContainerBackend,configured,!currentEnvironmentArchived,
              env.range(of:#"\A[a-zA-Z0-9_-]{1,64}\z"#,options:.regularExpression) != nil else {return nil}
        let launcher=cacBaseURL(in:home).appending(path:"envs/\(env)/bin/claude")
        guard (try? launcher.resourceValues(forKeys:[.isRegularFileKey]).isRegularFile)==true,
              FileManager.default.isExecutableFile(atPath:launcher.path) else {return nil}
        return launcher
    }
    func orcaCommandString(in home:URL? = nil)->String? {
        orcaLauncher(in:home).map {Self.shellQuotedOrcaCommand($0.path)}
    }
    func orcaActiveCommandString(in home:URL? = nil)->String {
        let launcher=cacBaseURL(in:home).appending(path:"bin/claude-active")
        return Self.shellQuotedOrcaCommand(launcher.path)
    }
    @discardableResult func copyOrcaCommand(in home:URL? = nil)->Bool {
        guard let command=orcaCommandString(in:home) else {
            showToast("启动器尚未准备，请先完成当前环境设置")
            return false
        }
        NSPasteboard.general.clearContents()
        guard NSPasteboard.general.setString(command,forType:.string) else {return false}
        showToast("已复制当前环境的 Orca 启动器命令")
        return true
    }
    @discardableResult func copyOrcaTextCommand(_ command:String,label:String="已复制 Orca 启动器命令")->Bool {
        guard !command.isEmpty else {return false}
        NSPasteboard.general.clearContents()
        guard NSPasteboard.general.setString(command,forType:.string) else {return false}
        showToast(label)
        return true
    }
    func installedOrcaAppURL()->URL? {
        for bundleID in ["com.stablyai.orca","com.stablyai.orca.dev"] {
            if let url=NSWorkspace.shared.urlForApplication(withBundleIdentifier:bundleID) {return url}
        }
        let fallback="/Applications/Orca.app"
        var isDir:ObjCBool=false
        if FileManager.default.fileExists(atPath:fallback,isDirectory:&isDir),isDir.boolValue {
            return URL(fileURLWithPath:fallback,isDirectory:true)
        }
        return nil
    }
    func runningOrcaApps()->[NSRunningApplication] {
        ["com.stablyai.orca","com.stablyai.orca.dev"].flatMap {
            NSRunningApplication.runningApplications(withBundleIdentifier:$0)
        }.filter {!$0.isTerminated}
    }
    func openOrcaApp() {
        guard let url=installedOrcaAppURL() else {
            showToast("未在应用程序中找到 Orca，请先安装或手动打开 Orca")
            return
        }
        let cfg=NSWorkspace.OpenConfiguration()
        cfg.activates=true
        NSWorkspace.shared.openApplication(at:url,configuration:cfg) { _,error in
            if let error {
                Task { @MainActor in self.showToast("无法打开 Orca：\(error.localizedDescription)") }
            }
        }
    }
    func refreshOrcaStatusInBackground(force:Bool=false) {
        guard isContainerBackend,!orcaStatusChecking else {return}
        if !force,let last=orcaCheckedAt,Date().timeIntervalSince(last)>=0,Date().timeIntervalSince(last)<15 {return}
        let selected=env;orcaStatusChecking=true
        readInBackground(["desktop","orca-status",selected],timeout:10) {json in
            self.orcaStatusChecking=false
            guard let json,self.env==selected,
                  let data=json.data(using:.utf8),
                  let raw=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any],
                  let parsed=OrcaIntegrationStatus(raw) else {return}
            self.orcaStatus=parsed
            self.orcaCheckedAt=Date()
        }
    }
    func openOrcaSetup() {
        guard isContainerBackend,!currentEnvironmentArchived else {return}
        orcaApplyError=""
        orcaApplyNotice=""
        orcaApplyChanges=[]
        orcaSetupSheet=true
        refreshStrictStatusInBackground()
        refreshOrcaStatusInBackground(force:true)
    }
    func ensureAndCopyOrcaActiveCommand() {
        guard isContainerBackend,!orcaApplying else {return}
        orcaApplyError=""
        Task {
            let res=await runDesktopCoreBackground(["desktop","orca-active-launcher"])
            if res.code==0,let data=res.stdout.data(using:.utf8),
               let obj=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any],
               let cmd=obj["command"] as? String,!cmd.isEmpty {
                copyOrcaTextCommand(cmd,label:"已生成并复制「跟随当前活跃环境」启动器命令")
                refreshOrcaStatusInBackground(force:true)
            } else {
                let fallback=orcaActiveCommandString()
                copyOrcaTextCommand(fallback,label:"已复制「跟随当前活跃环境」启动器路径")
            }
        }
    }
    func applyOrcaIntegration(mode:String,safePermissions:Bool,quitRunningFirst:Bool,reopenAfter:Bool) {
        guard isContainerBackend,!orcaApplying,!busy else {return}
        let selected=env
        orcaApplying=true
        orcaApplyError=""
        orcaApplyNotice=""
        orcaApplyChanges=[]
        Task {
            defer { orcaApplying=false }
            var hadRunningApp=false
            if quitRunningFirst {
                let apps=runningOrcaApps()
                if !apps.isEmpty {
                    hadRunningApp=true
                    orcaApplyNotice="正在等待 Orca 安全退出…"
                    for app in apps { app.terminate() }
                }
                let deadline=Date().addingTimeInterval(8)
                while Date()<deadline {
                    let appsLeft=runningOrcaApps()
                    if appsLeft.isEmpty {
                        let chk=await runDesktopCoreBackground(["desktop","orca-status",selected],timeout:5)
                        if chk.code==0,let d=chk.stdout.data(using:.utf8),
                           let raw=(try? JSONSerialization.jsonObject(with:d)) as? [String:Any],
                           let st=OrcaIntegrationStatus(raw),!st.running {
                            break
                        }
                    }
                    try? await Task.sleep(for:.milliseconds(250))
                }
            }
            orcaApplyNotice="正在备份并安全写入 Orca 配置…"
            let payload:[String:Any]=[
                "env":selected,
                "mode":mode=="active" ? "active":"pinned",
                "safePermissions":safePermissions
            ]
            guard let jsonData=try? JSONSerialization.data(withJSONObject:payload),
                  let jsonStr=String(data:jsonData,encoding:.utf8) else {
                orcaApplyError="无法组装配置请求。"
                orcaApplyNotice=""
                return
            }
            let res=await runDesktopCoreBackground(["desktop","orca-apply",jsonStr],timeout:15)
            guard env==selected else {return}
            if res.code != 0 {
                let msg=res.stderr.replacingOccurrences(of:"CAC: ",with:"").trimmingCharacters(in:.whitespacesAndNewlines)
                orcaApplyError=msg.isEmpty ? "写入 Orca 配置失败，原始配置未改动。":msg
                orcaApplyNotice=""
                refreshOrcaStatusInBackground(force:true)
                return
            }
            if let data=res.stdout.data(using:.utf8),let obj=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] {
                if let stRaw=obj["status"] as? [String:Any],let st=OrcaIntegrationStatus(stRaw) {
                    orcaStatus=st
                    orcaCheckedAt=Date()
                }
                let changes=obj["changes"] as? [String] ?? []
                orcaApplyChanges=changes
                let already=obj["alreadyConfigured"] as? Bool ?? false
                if already {
                    orcaApplyNotice="Orca 已经按当前选项配置完成，无需改动。"
                    showToast("Orca 已是安全配置状态")
                } else {
                    let backup=(obj["backupPath"] as? String).map {URL(fileURLWithPath:$0).lastPathComponent} ?? ""
                    orcaApplyNotice=backup.isEmpty ? "已安全写入 Orca 配置。":"已安全写入 Orca 配置，原数据库已自动备份（\(backup)）。"
                    showToast("已一键安全接入 Orca")
                }
                if reopenAfter && (hadRunningApp || installedOrcaAppURL() != nil) {
                    openOrcaApp()
                }
            } else {
                orcaApplyNotice="已写入 Orca 配置。"
                refreshOrcaStatusInBackground(force:true)
            }
        }
    }
}

extension MainView {
    var claudeHub:some View {
        VStack(alignment:.leading,spacing:CareMetrics.pageSpacing) {
            switch claudeTab {
            case "账号与登录":
                subpage(.claude,"账号与登录",lead:"登录和查看“"+m.configurationTitle+"”的 Claude 账号。终端、Cindy 和专用 VSCode 共用这一份登录与历史，切换环境时保留。") {accountManagementCard;projectIsolationCard}
            case "运行环境":
                subpage(.claude,"运行环境",lead:m.isContainerBackend ? "“"+m.configurationTitle+"”的 Claude 运行在它自己的 Linux 隔离容器里。这里管理容器状态、设备身份、隔离自检和容器数据。":"“"+m.configurationTitle+"”的 Claude 仍直接运行在这台 Mac 上（旧模式）。") {RuntimeEnvironmentPanel(openAccount:{claudeTab="账号与登录"},openSoftware:{jump(.settings,tab:"严格模式")}).environmentObject(m)}
            case "插件与设备保护":
                subpage(.claude,"插件与设备保护",lead:m.isContainerBackend ? "专用 VSCode 使用独立插件副本，面板里的 Claude 在隔离容器运行；设备信息由容器隔离，不需要 Mac 上的设备信息保护。":"使用本机 VSCode 和独立插件副本，不修改日常 VSCode 中的官方插件。") {claude}
            case "浏览器设置":
                subpage(.claude,"浏览器设置",lead:"官方 Firefox 使用独立资料目录，并固定通过 CC Care 连接。日常浏览器和默认浏览器设置保留。") {browser}
            case "登录与网页版":
                subpage(.claude,"登录与网页版",lead:"VSCode 和终端共用这个环境的 Claude 登录；网页版在专用 Firefox 里单独登录。") {login}
            case "程序版本":
                subpage(.claude,"程序版本",lead:m.isContainerBackend ? "容器里的 Linux 版 Claude 与可选的 VSCode 面板插件均经 SHA-256 核验；账号、对话与节点保持原样。":"专用 VSCode 插件和 CLI 成套管理。下载和审核都不会替换正在使用的程序；切换前先预览。") {
                    if m.isContainerBackend {
                        containerVersionCard
                        containerPanelCard
                        CareGroup {
                            CareMore("旧原生模式的历史版本（容器模式无需使用）") {
                                programVersionsCard
                                managedExtensionCard
                            }
                        }
                    } else {
                        programVersionsCard
                        managedExtensionCard
                        containerPanelCard
                    }
                    programStorageGroup
                }
            default:claudeOverview
            }
        }
    }

    // MARK: Overview

    var accountValue:(String,Bool) {
        guard let status=m.currentAccountStatus else {return (m.accountDisplay,false)}
        return (m.accountDisplay,["unbound","match","mismatch"].contains(status.state))
    }
    var claudeOverview:some View {
        VStack(alignment:.leading,spacing:CareMetrics.pageSpacing) {
            claudeAttention
            CareGroup(title:"网页版",detail:"使用这个环境的专用 Firefox，保留网页登录状态") {
                CareRow("Claude 网页版",m.browserWebCanLaunch ? "用这个环境的专用 Firefox 打开，已有窗口会复用":"尚不能打开："+m.browserWebBlockReason,tone:m.browserWebCanLaunch ? nil:.orange) {
                    HStack(spacing:8) {
                        if m.browserWebOpening && m.busy {ProgressView().controlSize(.small)}
                        if !m.browserWebCanLaunch {Button("完成浏览器设置"){m.openSetupJourney()}}
                        Button("打开 Claude 网页版",systemImage:"globe"){m.openClaudeWeb()}.buttonStyle(.carePrimarySmall).disabled(m.busy || !m.browserWebCanLaunch)
                    }
                }
            }
            CareGroup(title:"账号",detail:"终端、Orca、Cindy 和专用 VSCode 共用登录；网页版单独登录") {
                CareNavRow(title:"Claude Code 账号",icon:"person.crop.circle",value:accountValue.0,detail:m.isContainerBackend ? "登录、重新登录都在这里，在隔离容器里完成":"",warning:m.currentAccountStatus==nil){claudeTab="账号与登录"}
                CareDivider()
                CareNavRow(title:"用量查询等请求（/usage）",icon:"gauge.with.dots.needle.bottom.50percent",value:!m.hasChecked ? "尚未检查":m.nonessentialAllowed ? "已放行":"默认拦截（防 429）",detail:"控制 /usage、订阅余量等非必要后台请求"){claudeTab="账号与登录"}
                CareDivider()
                CareNavRow(title:"登录帮助",icon:"questionmark.circle",detail:"登录窗口没弹出、粘贴授权链接、网页检测说明"){claudeTab="登录与网页版"}
            }.careFootnote("网页版在专用 Firefox 中单独登录；不会把网页登录当作 CLI 已登录。")
            CindyIntegrationCard().environmentObject(m)
            if m.isContainerBackend && !m.currentEnvironmentArchived {
                orcaIntegrationCard
                CareGroup(title: "接入 UltraMate", detail: "通过本机 ACP 使用当前环境的 Claude") {
                    UltraMateSetupView().environmentObject(m).padding(12)
                }
            }
            CareGroup(title:"程序与打开方式",detail:"运行位置、专用插件、Claude 程序、Firefox，以及 VSCode、终端和网页版三条路径",trailing:{Button("重新读取结果"){m.run(["desktop","dashboard",m.env])}.controlSize(.small).disabled(m.busy)}) {
                CareNavRow(title:"运行环境与设备身份",icon:"cube.box",value:m.isContainerBackend ? "隔离容器":m.claudeBackend=="native" ? "旧模式（本机）":"尚未读取",warning:m.claudeBackend=="native" && m.configured){claudeTab="运行环境"}
                CareDivider()
                CareNavRow(title:"Claude Code 版本",icon:"shippingbox",value:m.vscodeState,warning:!m.vscodeReady && !m.vscodeOptional && m.hasChecked){claudeTab="程序版本"}
                CareDivider()
                CareNavRow(title:m.isContainerBackend ? "专用插件与安全设置":"插件与设备信息保护",icon:"lock.shield",value:m.isContainerBackend ? m.vscodeState:m.privacyState,warning:m.isContainerBackend ? (!m.vscodeReady && !m.vscodeOptional && m.hasChecked):(!m.privacyReady && m.hasChecked)){claudeTab="插件与设备保护"}
                CareDivider()
                CareNavRow(title:"专用 Firefox",icon:"globe",value:m.browserState,warning:!m.browserReady && m.hasChecked){claudeTab="浏览器设置"}
                CareDivider()
                launchPathRows
            }
            navFooter("VSCode 内置浏览器不是专用 Firefox；网页聊天和授权请用上方“打开 Claude 网页版”。")
        }
    }
    private var orcaIntegrationCard:some View {
        let launcherReady=m.orcaLauncher() != nil
        let orcaDetected=m.installedOrcaAppURL() != nil
        let st=m.orcaStatus
        let cardTone:CareTone = {
            if let st {
                if st.ready {return .good}
                if !st.usagePollingDisabled || !st.configDirClean {return .attention}
            }
            return launcherReady ? .good:.attention
        }()
        let cardDetail:String = {
            if let st {
                if st.ready {
                    return "\(st.bindingTitle) · 用量轮询已关闭 · 权限安全，可直接在 Orca 新建 Chat 或终端。"
                }
                if let first=st.issues.first {
                    return "\(first.title)。点击“一键接入…”可直接备份并安全修正。"
                }
            }
            if !launcherReady {
                return "先完成当前环境的设置，生成专用启动器后即可接入 Orca。"
            }
            return orcaDetected
                ? "已检测到本机 Orca，支持实时体检与一键安全接入（自动关闭用量轮询并备份原配置）。"
                : "专用启动器已就绪，点击“一键接入…”查看配置向导或复制命令。"
        }()
        return CareGroup(title:"接入 Orca",detail:"在 Orca 原生 Chat 与终端里直接调用隔离容器里的 Claude") {
            CareItemRow(
                icon:"arrow.up.forward.app",
                title:"当前环境：\(m.configurationTitle)",
                detail:cardDetail,
                tone:cardTone
            ) {
                Button("复制命令",systemImage:"doc.on.doc"){m.copyOrcaCommand()}.disabled(!launcherReady)
                Button(st?.ready==true ? "接入状态…":"一键接入…",systemImage:st?.ready==true ? "checkmark.shield":"bolt.fill"){m.openOrcaSetup()}.buttonStyle(.carePrimarySmall)
            }
        }.onAppear {
            m.refreshStrictStatusInBackground()
            m.refreshOrcaStatusInBackground()
        }
    }

    @ViewBuilder var claudeAttention:some View {
        if m.pluginUpdatePending {
            CareBanner(title:"插件安装文件已准备，保护尚未更换",detail:DesktopText.closeWindowsFirst+"然后预览保存程序更改，再重新准备专用程序。",tone:.attention) {
                Button("取消这次程序更改"){m.discardPluginDraft()}.disabled(m.busy)
                Button("预览并保存程序更改"){m.openChangeFlow()}.buttonStyle(.carePrimarySmall)
            }
        }
        if m.protectionObservation?.state=="blocked" {
            CareBanner(title:"程序保护检查未通过",detail:m.protectionObservation?.reason ?? "专用程序的身份或设置未能确认。",tone:.danger) {
                if m.browserProtectionNeedsRecheck {Button("重新启动并检查"){m.requestBrowserProtectionRecheck()}}
                Button("停止保护…"){m.requestProtectionStop()}.disabled(m.busy)
                Button("查看并修复"){m.openChangeFlow()}.buttonStyle(.carePrimarySmall)
            }
        }
        if !m.protectionRepairID.isEmpty {
            CareBanner(title:"修复准备已生成",detail:(m.protectionRepairChanges+["不会关闭你的程序、重置账号或改动 Clash。",DesktopText.closeWindowsFirst]).joined(separator:"\n"),tone:.attention) {
                Button("停止保护…"){m.requestProtectionStop()}.disabled(m.busy)
                Button("继续准备专用程序"){m.openChangeFlow()}
                Button("保存修复准备"){m.request(["desktop","protection-repair-apply",m.env,m.protectionRepairID])}.buttonStyle(.carePrimarySmall)
            }
        }
    }

    // MARK: Account

    var accountManagementCard:some View {
        VStack(alignment:.leading,spacing:CareMetrics.pageSpacing) {
            CareGroup(title:"Claude Code 账号",detail:"显示本地登录账号；自行更换账号后可直接使用",trailing:{Button("刷新账号",systemImage:"person.crop.circle.badge.magnifyingglass"){m.inspectAccount()}.controlSize(.small).disabled(m.busy || !m.configured || m.currentEnvironmentArchived)}) {
                CareItemRow(icon:"person.badge.key",title:m.currentAccountStatus?.maskedEmail.isEmpty==false ? "重新登录或更换账号":"登录 Claude",detail:m.isContainerBackend ? "在这个环境的隔离容器里登录。授权页只在专用 Firefox 打开，终端里也会显示可复制的链接。先退出这个环境已打开的专用 VSCode 和 Firefox。":"在这台 Mac 上运行这个环境的 Claude 登录（旧模式）。授权页在专用 Firefox 打开。先退出这个环境已打开的 Claude 终端、VSCode 和 Firefox。") {
                    Button(m.currentAccountStatus?.maskedEmail.isEmpty==false ? "重新登录…":"登录 Claude…",systemImage:"terminal"){m.requestAccountLoginTerminal()}.buttonStyle(.carePrimary).disabled(m.busy || !m.configured || m.currentEnvironmentArchived)
                }
                CareDivider()
                CareRow("读取结果",m.accountSummary,tone:m.currentAccountStatus?.maskedEmail.isEmpty==false ? .careAccent:nil)
                CareDivider()
                CareRow("凭据来源",(m.currentAccountStatus?.credentialSource=="credentials-file" || (m.currentAccountStatus?.credentialSource.isEmpty != false && m.isContainerBackend)) ? "容器凭据文件（.credentials.json，0600）":"macOS 钥匙串")
                if let status=m.currentAccountStatus {
                    if !status.maskedEmail.isEmpty {CareDivider();CareRow("当前本地账号",status.displayEmail.isEmpty ? status.maskedEmail:status.displayEmail)}
                    if status.state=="unavailable",!status.lastMaskedEmail.isEmpty {CareDivider();CareRow("上次读到的账号",status.lastMaskedEmail)}
                    if !status.checkedAt.isEmpty {CareDivider();CareRow("本次读取",status.checkedAt)}
                    if !status.reason.isEmpty {CareText(status.reason)}
                } else {CareText("每套环境保留自己的登录。登录后切走再回来可以继续使用；自己更换账号后也可以直接使用。环境名称本身不代表账号。")}
                CareDivider()
                CareMore("检查范围") {
                    note("检查读取的是本地登录资料，不验证服务器是否仍接受令牌，也不确认账号是否过期。账号变化或读取失败不会阻止使用。")
                }
            }.id("account-management")
            CareGroup(title:"专用 Firefox 网页账号",detail:"和 Claude Code 可以是不同账号") {
                CareRow("网页账号","请在专用 Firefox 内查看")
                CareText("这里不会把 Cookie 或浏览器已登录当作 CLI、插件已登录。需要授权时请在这个环境的专用 Firefox 中确认账号。")
            }
            nonessentialRequestsGroup
        }
    }
    var nonessentialRequestsGroup:some View {
        CareGroup(title:"用量查询等请求（/usage）",detail:"Claude 的非必要请求：/usage、订阅余量、插件目录") {
            CareRow("当前",!m.hasChecked ? "尚未检查":m.nonessentialAllowed ? "允许，经后台保护发出":"阻止（默认）",help:"Claude 把用量查询、订阅余量、插件目录等归为非必要请求。阻止时，第一条消息之前 /usage 读不到。允许后这些请求经这个环境的后台保护发出。受管连接会拦截已知遥测地址。默认阻止可减少后台频繁调用 /api/oauth/usage 触发 429 限流；第一条消息后仍可从正常响应头获取余量。开启后请避免同时使用 CodexBar 或 OpenUsage 等第三方用量轮询工具。更改前请先保存工作，退出这个环境打开的 Claude 终端、VSCode 和 Firefox，再停止保护。保存后按提示重新准备、写入后台设置并启动保护。") {
                VStack(alignment:.trailing,spacing:3) {
                    Toggle("允许非必要请求",isOn:Binding(
                        get:{m.nonessentialAllowed},
                        set:{allow in m.request(["privacy","requests",allow ? "allow":"block","--env",m.env])}
                    )).toggleStyle(.switch).labelsHidden().accessibilityLabel("允许非必要请求").disabled(m.busy || !m.hasChecked)
                    Text("改动后需要重新准备并重启保护").font(.caption).foregroundStyle(.secondary)
                }
            }
            CareDivider()
            CareText("默认阻止这些请求可减少后台频繁请求 /api/oauth/usage 触发 429 限流；第一条消息后仍可从正常响应头看到余量。允许后它们经这个环境的后台保护发出，遥测与错误上报始终关闭。")
        }
    }

    // MARK: Plugin and device information

    // Also used by the setup journey's software step.
    var managedExtensionCard:some View {
        CareGroup(title:"插件与 CLI 安装文件",detail:"下载配套的已验证版本；日常 VSCode 和系统 CLI 不受影响") {
            let report=m.managedExtension
            CareStatusRow("安装文件",report?.ready==true ? "\(report?.version ?? "") 已准备并检查":report?.cached==true ? "之前下载的文件没有通过检查，需要重新准备":report?.preparing==true ? "有未结束的准备记录，可以重试":"尚未准备",ready:report?.ready==true,unknown:report==nil) {
                Button(m.pluginInstallFailed ? "重试下载配套程序":report?.ready==true ? "选用这套程序":"下载配套程序"){m.prepareManagedExtension()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
            }
            CareRow("网速慢时","可以导入从别的电脑拷来的 .vsix 文件") {Button("从本地文件导入…"){m.importExtensionFile()}.disabled(m.busy)}
            if !m.pluginInstallProgress.isEmpty {CareText((m.busy ? "⏳ ":"")+m.pluginInstallProgress)}
            if report?.ready==true {CareText("这只代表安装文件已检查，还需要程序检查、准备专用程序和写入后台设置。")}
            else {CareText("CC Care 会下载指定版本并检查文件。未知版本无法直接使用：保护需要适配具体程序内容，不能只靠版本号猜测。成功后才替换旧文件。")}
            if !m.detectedUnsupportedVersions.isEmpty {CareText("日常 VSCode 中检测到 "+m.detectedUnsupportedVersions.joined(separator:"、")+"，尚未适配。无需卸载；专用窗口会使用单独准备的版本。")}
            CareDivider()
            CareMore("版本、来源和安装位置") {
                CareMoreAction("检查已准备的安装文件") {action("检查",["desktop","extension-status"])}
                note("来源：Anthropic 发布的 VSCode 插件包（Visual Studio Marketplace）。下载后会检查已适配的内容。")
                Text(report?.source ?? "https://marketplace.visualstudio.com/items?itemName=anthropic.claude-code").font(.caption).foregroundStyle(.secondary).textSelection(.enabled).fixedSize(horizontal:false,vertical:true)
                note("推荐版本随 CC Care 的兼容检查更新。已有环境可在下方查看和切换配套版本；尚未验证的新版本会说明原因。")
                if let report,report.ready {Text(m.clean(report.extensionPath)).font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)}
                note("安装文件准备完成后，新配置会同时使用对应的插件和 Claude 程序。已有配置必须预览保存，不会自动更换正在使用的程序。")
            }
        }
    }
    /// Newer plugin interface used only by container environments (the Claude it talks to runs in the container).
    /// Container environments: the Linux Claude program is stored outside the image and mounted read-only.
    var containerVersionCard:some View {
        CareGroup(title:"容器里的 Claude Code",detail:"Linux 版程序单独保存，只读挂进容器") {
            let s=m.strictStatus
            CareStatusRow("版本",s.map{$0.containerReady ? $0.claudeVersion+"（Linux）":$0.imageReady ? $0.claudeVersion+"（Linux，程序还没下载）":$0.available ? "镜像还没有准备":"容器软件没有运行"} ?? "尚未检查",ready:s?.containerReady==true,unknown:s==nil) {
                Button("隔离容器软件与镜像"){jump(.settings,tab:"严格模式")}
            }
            CareText("容器里的 Claude 只用 CC Care 审核过的版本，不会自己更新。程序和镜像分开保存，换版本只需下载约 200 MB 的程序，不用重建镜像；各环境的登录和对话保留。")
        }.onAppear {if m.strictStatus==nil {m.refreshStrictStatusInBackground(force:true)}}
    }
    @ViewBuilder var containerPanelCard:some View {
        if let report=m.containerPanelExtension {
            CareGroup(title:"隔离容器用的 VSCode 插件",detail:"\(report.version) · 和容器里的 Claude 同代，支持最新模型") {
                CareStatusRow("安装文件",report.ready ? "\(report.version) 已准备并核对":report.cached ? "之前的文件没有通过核对，需要重新下载或导入":report.preparing ? "有未结束的下载，可以重试":"尚未准备",ready:report.ready,unknown:false) {
                    if !report.ready {Button("下载（约 170 MB）"){m.downloadContainerPanel()}.buttonStyle(.carePrimarySmall).disabled(m.busy)}
                }
                CareRow("网速慢时","在网速快的电脑上下载 .vsix，拷过来导入") {Button("从本地文件导入…"){m.importExtensionFile()}.disabled(m.busy)}
                if !m.pluginInstallProgress.isEmpty {CareText((m.busy ? "⏳ ":"")+m.pluginInstallProgress)}
                CareText(m.isContainerBackend ? (report.ready ? "准备 VSCode 面板时会优先用这个版本。已经准备过旧版面板的，退出专用窗口后重新准备即可换成新界面。":"准备好后，VSCode 面板会用这个版本的界面；Claude 本身在隔离容器里运行。没有它时面板用 2.1.321 的界面。"):"只用于隔离容器环境：它自带的 Mac 版程序 CC Care 不会运行。本机原生环境继续使用上方的版本。")
                CareDivider()
                CareMore("从哪里下载 .vsix") {
                    note("在网速快的电脑上用浏览器打开下面的地址，会下载一个 .vsix 文件（约 170 MB，微软官方地址）。用 AirDrop、U 盘等方式拷到这台 Mac，再点「从本地文件导入…」。")
                    Text("https://marketplace.visualstudio.com/_apis/public/gallery/publishers/anthropic/vsextensions/claude-code/\(report.version)/vspackage?targetPlatform=darwin-arm64").font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled).fixedSize(horizontal:false,vertical:true)
                    note("文件不用改名，也不要解压。CC Care 会核对文件内容，只接受和内置校验值完全一致的文件，来源不影响安全性。")
                }
            }
        }
    }
    func pathRow(_ title:String,_ key:ReferenceWritableKeyPath<Controller,String>,directory:Bool=false,app:Bool=false)->some View {
        CareRow(title,m[keyPath:key].isEmpty ? "尚未选择":m.clean(m[keyPath:key]),tone:m[keyPath:key].isEmpty ? .orange:nil) {
            Button("更改…"){if app {m.appBinary(key)} else {m.choose(key,directory:directory)}}
        }
    }
    var claude:some View {
        VStack(alignment:.leading,spacing:CareMetrics.pageSpacing) {
            CareGroup(title:"插件检查与手动准备",detail:"检查专用窗口里的 Claude 插件副本") {
                CareStatusRow("专用插件",m.vscodeState,ready:m.vscodeReady,unknown:!m.hasChecked) {action("检查",["vscode","audit","--env",m.env])}
                CareDivider()
                CareMore("高级：插件文件夹与手动准备") {
                    field("官方 Claude 插件文件夹",\.extensionPath,directory:true)
                    CareMoreAction("预览插件准备，不写入任何文件") {action("预览",["vscode","harden","--env",m.env,"--extension",m.extensionPath])}
                    CareMoreAction("准备或更新插件。操作前退出专用 VSCode 和 Firefox，并停止保护；未知版本会停止，不能跳过内容检查") {action("准备或更新…",["vscode","harden","--env",m.env,"--extension",m.extensionPath,"--apply"],write:true)}
                    note("保护针对 Claude 插件、聊天面板和后台保护。聊天面板会检查时区、语言、定位及 WebRTC；失败时不加载。VSCode 内置浏览器和普通开发终端不属于这一范围。")
                }
            }
            if !m.isContainerBackend {
            CareGroup(title:"设备信息保护",detail:"首次设置会自动执行；程序更新后可能需要重新检查") {
                pathRow("Claude 程序",\.binary)
                CareDivider()
                CareStatusRow("保护状态",m.privacyState,ready:m.privacyReady,unknown:!m.hasChecked) {action("检查这个程序",["privacy","verify","--env",m.env,"--binary",m.binary])}
                CareDivider()
                CareMore("启用设备信息保护、检查记录与手动路径") {
                    CareMoreAction("启用设备信息保护（写入这个环境的保护设置）") {action("启用…",["privacy","enable","--env",m.env,"--binary",m.binary],write:true)}
                    CareMoreAction("查看这个程序的检查记录") {action("查看",["privacy","status","--env",m.env])}
                    field("手动填写 Claude 程序位置",\.binary)
                    note("检查通过只代表支持的保护项有效。")
                }
            }
            }
            CareGroup(title:"用量查询等请求") {
                CareNavRow(title:"/usage 与订阅余量策略",icon:"gauge.with.dots.needle.bottom.50percent",value:!m.hasChecked ? "尚未检查":m.nonessentialAllowed ? "允许":"默认阻止",detail:"已整合至「账号与登录」页面统一管理"){claudeTab="账号与登录"}
            }
            if !m.isContainerBackend {cliNetworkSandboxGroup}
            gitGuardGroup
        }
    }

    var cliNetworkSandboxGroup:some View {
        let isStrict=m.cliNetworkSandboxMode=="strict"
        let nextMode=isStrict ? "standard":"strict"
        let payload=(try? String(data:JSONSerialization.data(withJSONObject:["env":m.env,"mode":nextMode]),encoding:.utf8)) ?? ""
        return CareGroup(title:"CLI 内核级防旁路网络沙箱",detail:"在 macOS Seatbelt 内核层阻断 Claude（命令行和专用 VSCode 里的 Claude 面板）及其子进程直连外部 IP") {
            CareRow("当前策略",!m.hasChecked ? "尚未检查":isStrict ? "严控防旁路（内核级禁直连）":"标准沙箱（仅锁定代理控制口）",tone:isStrict ? accent:nil,help:"开启严控防旁路后，macOS 内核沙箱会拒绝 Claude 命令行、专用 VSCode 里的 Claude 面板及它们的子进程直接连往任何公网／局域网 IP（含 TCP 与 UDP），只允许访问本机 Guard 和本地回环服务（开发加速端口除外）；不影响 VSCode 封印，下次启动 Claude 时生效。若需要在终端内直连 SSH，可随时切回标准沙箱。") {
                action(isStrict ? "切回标准沙箱…":"开启严控防旁路…",["desktop","cli-network-sandbox-set",payload],write:true).disabled(!m.configured || payload.isEmpty)
            }
            CareDivider()
            CareText("无需虚拟机、零额外内存开销。即使底层原生依赖忽略 HTTP_PROXY，内核也会直接拦截外部 TCP／UDP 直连；不改动节点或账号，不影响运行中的后台保护。")
        }
    }

    var gitGuardGroup:some View {
        CareGroup(title:"项目 .git 投毒检查",detail:"只读扫描当前项目，防提示词注入篡改 .git/config 或埋入可执行 Hook") {
            CareRow("检查目录",m.project.isEmpty ? "尚未选择项目（回工作台选择后可查）":m.project) {
                action("扫描当前项目",["desktop","git-guard-inspect",m.project]).disabled(m.project.isEmpty)
            }
            if !m.gitGuardSummary.isEmpty {
                CareDivider()
                CareText(m.gitGuardSummary)
            }
            ForEach(Array(m.gitGuardFindings.enumerated()),id:\.offset) {_,item in
                let kind=item["kind"] as? String ?? ""
                let key=item["key"] as? String ?? ""
                let detail=item["detail"] as? String ?? key
                let isRegularHook = kind=="hook" && (item["symlink"] as? Bool != true) && !key.isEmpty && key != ".git/hooks"
                let qPayload=(try? String(data:JSONSerialization.data(withJSONObject:["env":m.env,"project":m.project,"hook":key]),encoding:.utf8)) ?? ""
                CareDivider()
                CareRow(key,detail,tone:.orange) {
                    if isRegularHook,!qPayload.isEmpty {
                        action("隔离此 Hook…",["desktop","git-guard-quarantine",qPayload],write:true)
                    }
                }
            }
        }
    }

    // MARK: Firefox

    var browser:some View {
        VStack(alignment:.leading,spacing:CareMetrics.pageSpacing) {
            CareGroup(title:"Firefox 程序",detail:"使用官方 Firefox") {
                pathRow("程序位置",\.firefox,app:true)
                CareDivider()
                CareMore("安装官方 Firefox、手动填写位置") {
                    CareMoreAction("还没有安装官方 Firefox") {Button("安装官方 Firefox…"){m.browse("https://www.mozilla.org/firefox/new/")}}
                    field("手动填写 Firefox 程序位置",\.firefox)
                }
                CareDivider()
                HStack(spacing:8) {
                    Text("更改后退出专用窗口、停止保护，再重新准备 VSCode 插件。").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                    Spacer(minLength:8)
                    action("预览 Firefox 设置",["browser","configure","--env",m.env,"--binary",m.firefox]).buttonStyle(.careQuietSmall)
                    action("保存 Firefox 设置…",["browser","configure","--env",m.env,"--binary",m.firefox,"--apply"],write:true).buttonStyle(.carePrimarySmall)
                }.padding(.horizontal,CareMetrics.rowInset).padding(.vertical,10)
            }
            CareGroup(title:"已固定的保护",detail:"由 CC Care 写入专用 Firefox，不能在这里修改") {
                CareStatusRow("WebRTC","关闭",ready:true,unknown:false)
                CareDivider()
                CareStatusRow("DoH 与遥测","浏览器 DoH 和部分遥测已关闭",ready:true,unknown:false)
                CareDivider()
                CareStatusRow("网页定位","拒绝",ready:true,unknown:false)
                CareDivider()
                // The scoped hCaptcha Canvas exception exists only under enhanced privacy with an exit region.
                if m.browserFingerprintMode=="strict" {
                    CareStatusRow("验证码兼容","仅 Claude 页面里的 hCaptcha 可读取经过扰动的 Canvas 图像；不能保证验证码或授权一定成功",ready:true,unknown:false).help("增强隐私且启用出口地区时生效；其他站点不获得例外。标准隐私使用原生渲染，不需要这个例外。")
                    CareDivider()
                }
                CareNavRow(title:"时区与语言",icon:"globe.asia.australia",value:"跟随这个环境的出口"){jump(.connection)}
            }.careFootnote("这是写入的配置；实际读数用“连接与保护”中的浏览器实测确认。")
            CareGroup(title:"窗口",detail:"已有专用 Firefox 时会复用原窗口，不另起一套资料") {
                CareRow("状态",m.browserState)
                CareDivider()
                HStack(spacing:8) {
                    Text("打开空白页也要求连接检查通过").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                    Spacer(minLength:8)
                    action("查看状态",["desktop","browser-status",m.env]).disabled(!m.configured)
                    action("打开空白页",["desktop","browser-blank",m.env])
                    action("退出专用 Firefox…",["desktop","browser-close",m.env],write:true).disabled(!m.configured)
                }.controlSize(.small).padding(.horizontal,CareMetrics.rowInset).padding(.vertical,10)
                CareDivider()
                CareNavRow(title:"浏览器检查",icon:"checkmark.shield",value:m.browserCheckOutput.isEmpty ? "尚未检查":"查看结果",detail:"在“连接与保护 · 检查”查看资料目录、渲染一致性与地区读数"){jump(.connection)}
            }
            firefoxUpdatesGroup
            browserFingerprintGroup
            browserTransportGroup
            navFooter("测试网页、Claude 网页版和登录授权请在专用 Firefox 中打开。VSCode 内置浏览器的检测结果不能代替这里的浏览器检查。")
        }
    }
    /// CC Care turns Firefox's automatic updates off by default (an update replaces the browser program and pauses
    /// protection). On macOS the switch is a preference of the dedicated profile (never the everyday Firefox);
    /// it is written while the dedicated browser is closed and applied again at every launch.
    var firefoxUpdatesGroup:some View {
        let info=m.firefoxUpdates
        return CareGroup(title:"Firefox 自动更新",detail:"只管 CC Care 的专用 Firefox，不影响你日常使用的 Firefox。修改时需要先关闭专用 Firefox") {
            if let info {
                CareRow("当前状态",firefoxUpdatesTitle(info),tone:info.off ? accent:nil,help:"自动更新会替换浏览器程序，保护会因此暂停并要求恢复。默认关闭，每次启动专用 Firefox 前都会确认一次；需要时可以随时恢复。") {
                    if info.canChange {
                        Toggle("Firefox 自动更新",isOn:Binding(
                            get:{!info.off},
                            set:{on in m.request(["desktop",on ? "firefox-update-enable":"firefox-update-disable",m.env])}
                        )).toggleStyle(.switch).labelsHidden().accessibilityLabel("Firefox 自动更新").disabled(m.busy)
                    }
                }
                if let version=info.pendingVersion {
                    CareDivider()
                    CareRow("已经下载好的更新",(version.isEmpty ? "一个新版本":"Firefox "+version)+"，下次重启 Firefox 时会装上",help:"关闭自动更新只管以后的更新；这个已经下载好的更新仍会生效。生效后保护会暂停，请点“恢复保护”。")
                }
                if info.canChange && info.state=="partial" {
                    CareDivider()
                    HStack(spacing:8) {
                        action("关闭自动更新",["desktop","firefox-update-disable",m.env],write:true).buttonStyle(.carePrimarySmall)
                        Spacer(minLength:8)
                    }.padding(CareMetrics.rowInset)
                }
                navFooter("需要更新 Firefox 时，在 Firefox 里手动更新，再回到这里点“恢复保护”。不改动 Firefox 程序本身，不需要管理员密码，也不影响你的登录资料。")
            } else {
                CareRow("当前状态","尚未读取",help:"设置好专用 Firefox 后会显示。")
            }
        }
    }
    func firefoxUpdatesTitle(_ info:FirefoxUpdates)->String {
        switch info.state {
        case "off":return "已关闭（默认）"
        case "on":return info.choice=="allow" ? "已开启（你选择保持自动更新）":"开启中；下次启动专用 Firefox 前会自动关闭"
        case "partial":return "只关闭了一部分，可以点“关闭自动更新”补齐"
        case "locked":return "由这台 Mac 的管理策略决定，CC Care 不会改动"
        case "unsupported":return info.reason ?? "Firefox 不在“应用程序”文件夹里，暂时无法管理它的更新"
        default:return info.reason ?? "暂时无法读取"
        }
    }
    var browserFingerprintGroup:some View {
        CareGroup(title:"Firefox 隐私模式",detail:"每个环境单独保存，和 Claude 运行在隔离容器还是本机无关。") {
            CareRow("已选模式",m.browserFingerprintMode=="natural" ? "标准隐私" : m.browserFingerprintMode=="strict" ? "增强隐私" : "尚未读取")
            CareDivider()
            CareText("标准隐私使用原生渲染并限制字体可见性，网页能读取更多设备特征。增强隐私增加画布保护和窗口灰边，部分网站可能显示异常。")
            CareDivider()
            CareMore("需要系统级隔离？") {
                note("独立 Firefox 资料可分开登录和网站存储，但仍共用这台 Mac。若要分开系统文件和钥匙串，可在 macOS 系统设置的“用户与群组”中添加标准用户，登录后单独配置 CC Care。")
                Button("打开 macOS 用户与群组…"){m.browse("x-apple.systempreferences:com.apple.Users-Groups-Settings.extension")}.controlSize(.small)
                note("使用虚拟机时，请在受支持的独立系统内重新设置，不要共用浏览器资料目录。")
            }
            CareDivider()
            CareMore("更换隐私模式") {
                CareOptionCards(options:[
                    CareOption(id:"natural",title:"标准隐私",icon:"globe",caption:"原生渲染，网页兼容最好",badge:"默认"),
                    CareOption(id:"strict",title:"增强隐私",icon:"eye.slash",caption:"画布保护和窗口灰边，部分网站可能异常")
                ],selected:m.browserFingerprintChoice) {m.browserFingerprintChoice=$0}
                    .padding(.horizontal,-CareMetrics.rowInset)
                    .onChange(of:m.browserFingerprintChoice) {_,_ in m.browserFingerprintPlan="";m.browserFingerprintPreview=""}
                HStack(spacing:10) {
                    action("预览切换",["desktop","browser-fingerprint-plan",m.env,m.browserFingerprintChoice]).disabled(!m.browserReady || m.browserFingerprintMode.isEmpty || m.browserFingerprintChoice==m.browserFingerprintMode)
                    Spacer(minLength:0)
                }
                if !m.browserFingerprintPreview.isEmpty {note(m.browserFingerprintPreview)}
                note("先退出这个专用 Firefox，再保存；下次打开时生效。不用停止保护或退出 VSCode，不会清除 Cookie、账号或节点。")
                HStack(spacing:8) {
                    action("退出专用 Firefox…",["desktop","browser-close",m.env],write:true).buttonStyle(.careQuietSmall)
                    Spacer(minLength:8)
                    action("保存隐私模式",["desktop","browser-fingerprint-apply",m.env,m.browserFingerprintPlan],write:true).buttonStyle(.carePrimarySmall).disabled(m.browserFingerprintPlan.isEmpty)
                }
            }
        }
    }
    var browserTransportGroup:some View {
        CareGroup(title:"高级：连接方式",detail:"一般不用改；只影响这个环境的专用 Firefox") {
            CareRow("正在使用",m.browserTransportMode=="standard" ? "标准连接（可协商 HTTP/2）":"兼容连接（HTTP/1.1，推荐）",help:"默认使用兼容连接，避开当前链路上首次加载大量资源时的卡顿。部分网站可能加载得慢一些；不能保证将来所有网页始终兼容。")
            CareDivider()
            CareMore("更换连接方式") {
                HStack(spacing:10) {
                    CareSegmented(title:"连接方式",options:[("compatible","兼容 HTTP/1.1（推荐）"),("standard","标准 HTTP/2")],selected:m.browserTransportChoice,width:300) {m.browserTransportChoice=$0}
                        .onChange(of:m.browserTransportChoice) {_,_ in m.browserTransportPlan="";m.browserTransportPreview=""}
                    action("预览切换",["desktop","browser-transport-plan",m.env,m.browserTransportChoice]).disabled(!m.configured || m.browserTransportChoice==m.browserTransportMode)
                    Spacer(minLength:0)
                }
                if !m.browserTransportPreview.isEmpty {note(m.browserTransportPreview)}
                note("先退出这个专用 Firefox，再保存；下次打开时生效。不用停止保护或退出 VSCode，不会清除 Cookie、账号、指纹或节点。")
                HStack(spacing:8) {
                    action("退出专用 Firefox…",["desktop","browser-close",m.env],write:true).buttonStyle(.careQuietSmall)
                    Spacer(minLength:8)
                    action("保存连接方式",["desktop","browser-transport-apply",m.env,m.browserTransportPlan],write:true).buttonStyle(.carePrimarySmall).disabled(m.browserTransportPlan.isEmpty)
                }
            }
        }
    }

    // MARK: Login help

    var login:some View {
        VStack(alignment:.leading,spacing:CareMetrics.pageSpacing) {
            CareGroup(title:"在 VSCode 或命令行里登录",detail:"先从 CC Care 打开对应的 Claude；普通终端里的 claude 不受接管",trailing:{Button("回工作台打开项目"){navigate(.work)}.controlSize(.small)}) {
                CareSteps(steps:[
                    ("在 Claude 中发起登录",m.isContainerBackend ? "最简单：在“账号与登录”点“登录 Claude…”。也可以在 CC Care 打开的终端里输入 /login，或在专用 VSCode 的 Claude 面板点击登录；它们都在这个环境的隔离容器里运行。":"VSCode：在 CC Care 专用窗口的 Claude 面板点击登录。CLI：使用 CC Care 启动器，按提示登录或输入 /login。"),
                    ("在专用 Firefox 完成授权","适配路径会把原始授权链接交给专用 Firefox。未配置浏览器、版本不支持或保护未就绪时停止，不回退系统默认浏览器。"),
                    ("回到发起登录的会话","保留原 CLI / VSCode 窗口，等待回调；页面如给出一次性代码，只粘贴回原会话。浏览器打开不代表登录成功。")])
            }
            CareBanner("登录请用专用 Firefox",detail:"VSCode 的内置浏览器没有获得同样的保护，不要在里面完成 Claude 授权。网页登录与 CLI / VSCode 登录分别保存。",tone:.attention)
            CareGroup(title:"登录窗口没有自动打开",detail:"把原会话生成的授权链接交给专用浏览器") {
                CareText("在原 Claude 会话复制它刚生成的完整授权链接。这里不生成授权请求，也不接收验证码或令牌。")
                HStack {SecureField("粘贴原会话生成的完整 HTTPS 授权链接",text:$m.loginURL);Button("用专用 Firefox 打开"){m.openLogin()}.buttonStyle(.carePrimary).disabled(m.loginURL.isEmpty)}.padding(.horizontal,CareMetrics.rowInset)
                CareText("链接不写入 CC Care 配置或任务记录。邮件验证链接如落入日常浏览器，请复制链接到这里；不要把验证码贴到 CC Care。")
                CareDivider()
                CareNavRow(title:"专用 Firefox",icon:"globe",value:m.browserState,detail:"程序位置、保护设置、连接方式和窗口"){jump(.claude,tab:"浏览器设置")}
            }
            CareGroup(title:"网页检测说明",detail:"保护状态和浏览器实测是两份独立检查，不能互相替代") {
                if !m.browserCheckOutput.isEmpty {CareMore("查看最近一次浏览器实测") {browserMeasurementCard};CareDivider()}
                CareMore("检测网站查不到 IP，代表什么？") {
                    note("不代表更安全。网站只要收到你的请求，就能看到这次连接的出口 IP；页面显示不出来，也可能是它调用的检测接口失败。")
                    note("专用 Firefox 关闭了 WebRTC 和网页定位。这些检测拿不到读数符合设置，但普通 HTTPS 出口 IP 仍然应当能被网站看到。")
                    note("当前代理只接受以域名访问的 HTTPS 请求，不支持直接访问数字 IP 或其他目标端口。依赖这些方式的检测可能显示失败；这不应中断其他正常连接。不要为了让检测页全绿而停止保护。")
                    note("某些检测页面会自动请求 Claude 网站。需要遵守节点的测试限制时，不要直接打开这类页面。")
                }
            }
        }
    }
}


extension MainView {
    var programVersionsCard:some View {
        VStack(alignment:.leading,spacing:CareMetrics.pageSpacing) {
            let refresh=Button("刷新",systemImage:"arrow.clockwise"){m.refreshProgramVersions()}.controlSize(.small)
            if let v=m.programVersions,v.environment==m.env {
                CareGroup(title:"正在使用",detail:"专用 VSCode 插件和 CLI 成套管理；账号、会话与节点保持原样",trailing:{refresh}) {
                    CareRow("VSCode 插件",v.extensionVersion)
                    CareDivider();CareRow("专用 CLI",v.cliVersion,help:v.paired ? "两个入口使用同一版本的程序，共用本环境的 Claude Code 登录资料。":"程序配套关系尚未确认，请重新准备配套版本。")
                    CareDivider();CareRow("更新方式","由 CC Care 管理，不在专用 VSCode 中自动更新")
                    if !v.reason.isEmpty {CareDivider();CareText(v.reason)}
                }
                ProgramReviewSection(m:m)
                CareGroup(title:"可用版本",detail:"CC Care 内置审核过的，以及在这台 Mac 上审核通过的") {
                    ForEach(Array(v.choices.enumerated()),id:\.element.id) {index,choice in
                        if index>0 {CareDivider()}
                        CareItemRow(icon:"shippingbox",title:choice.version+(choice.recommended ? " · 推荐":" · 保留版本")+(choice.reviewedLocally ? " · 本机审核":""),detail:choice.ready ? "安装文件已准备":"尚未下载") {
                            if !choice.ready {Button("下载这套程序"){m.downloadProgramVersion(choice.version)}}
                            else if v.extensionVersion==choice.version && v.paired {Text("正在使用").font(.caption).foregroundStyle(.secondary)}
                            else {Button("预览切换"){m.previewProgramVersion(choice.version)}.disabled(!m.programVersionCanChange)}
                        }
                    }
                    if !v.rollback.isEmpty {
                        if !v.choices.isEmpty {CareDivider()}
                        CareMore("恢复以前的程序版本") {
                            note("只恢复插件和 CLI，再重新准备保护。本版本未完成的准备会结束；账号、会话和节点保留。旧程序不一定能读取所有新版会话格式。")
                            ForEach(v.rollback) {old in CareMoreAction("旧版本 "+old.version) {Button("预览恢复"){m.previewProgramVersion(rollback:old.id)}.disabled(!m.programVersionCanRollback)}}
                        }
                    }
                    if !m.programVersionCanChange {CareDivider();CareText("先完成或放弃当前未保存的设置，再切换程序版本。")}
                }
                if let plan=m.programVersionPlan,plan.environment==m.env {
                    CarePanel(highlighted:true) {
                        Text((plan.rollback ? "准备恢复：":"准备切换：")+plan.from+" → "+plan.to).font(.callout.weight(.semibold))
                        note("请先保存工作，退出这个环境打开的 Claude 终端、VSCode 和 Firefox，再停止保护。保存后继续检查程序和后台保护；当前账号、Cookie、会话及指纹不会被替换。")
                        if !v.blockers.isEmpty {note(v.blockers.joined(separator:"\n"))}
                        HStack(spacing:8) {
                            Button("取消"){m.programVersionPlan=nil}
                            Button("停止保护…"){m.requestProtectionStop()}.disabled(m.busy)
                            Spacer(minLength:8)
                            Button("保存版本并准备专用程序…"){m.applyProgramVersion()}.buttonStyle(.carePrimary)
                        }
                    }
                }
            } else {
                CareGroup(title:"正在使用",detail:"专用 VSCode 插件和 CLI 成套管理",trailing:{refresh}) {
                    CareText("查看本环境实际使用的插件和 CLI 版本。下载文件不会立即替换正在使用的程序。")
                }
            }
        }.disabled(m.busy).onAppear {if m.programVersions==nil && !m.busy && !m.programVersionReadAttempted {m.refreshProgramVersions()}}
        .onChange(of:m.busy) {_,running in if !running && claudeTab=="程序版本" && m.programVersions==nil && !m.programVersionReadAttempted {m.refreshProgramVersions()}}
    }
    var programStorageGroup:some View {
        CareGroup {
            CareNavRow(title:"程序与存储",icon:"internaldrive",detail:"查看占用、使用关系并清理未使用的安装文件"){jump(page:"程序与存储")}
        }
    }
}

/// Guided & one-click setup sheet for connecting a container environment's dedicated Claude launcher to Orca.
/// Reads Orca's profile-state.db strictly read-only for live diagnostics, and only writes when Orca is
/// fully closed (with automatic backup, SHA-256 content_hash verification, and revision CAS fencing).
struct OrcaSetupSheet:View {
    var openRuntime:()->Void
    var openAccount:()->Void
    @EnvironmentObject var m:Controller
    @State private var copiedPinned=false
    @State private var copiedActive=false
    @State private var bindingMode="pinned"
    @State private var safePermissions=true
    @State private var reopenAfterApply=true

    var body:some View {
        let guardStatus=m.protectionSummary(Date())
        let guardReady=guardStatus.kind=="ready" && !m.backgroundNeedsUpdate
        let accountReady=m.currentAccountStatus.map{["unbound","match","mismatch"].contains($0.state)} ?? false
        let accountUnknown=m.currentAccountStatus==nil
        let pinnedCommand=m.orcaCommandString()
        let activeCommand=m.orcaActiveCommandString()
        let bridge=m.strictStatus?.hostBridge
        let orcaInstalled=m.installedOrcaAppURL() != nil
        let st=m.orcaStatus
        let canClickApply=(st?.canAutoApply == true) && (bindingMode=="active" || pinnedCommand != nil) && !m.orcaApplying && !m.busy

        CareSheet(
            title:"把“\(m.configurationTitle)”接入 Orca",
            lead:"不用修改 Orca 客户端。CC Care 可实时体检本机 Orca 配置，并在退出 Orca 后自动备份并一键写入安全配置（含关闭本机用量轮询）。",
            width:650
        ) {
            ScrollView {
                VStack(alignment:.leading,spacing:14) {
                    CareGroup(title:"接入前准备",detail:"实时状态，缺项可直接点按钮处理") {
                        CareStatusRow(
                            "Guard 保护",
                            m.backgroundNeedsUpdate ? "后台仍是旧程序，请先更新":guardStatus.title,
                            ready:guardReady,
                            unknown:guardStatus.kind=="unknown" && !m.backgroundNeedsUpdate
                        ) {
                            if m.backgroundNeedsUpdate {
                                Button("更新后台…"){m.orcaSetupSheet=false;m.request(["desktop-update"])}.disabled(m.busy)
                            } else if guardStatus.kind != "ready" {
                                Button("启动并检查"){m.orcaSetupSheet=false;m.run(["desktop","ready",m.env])}.disabled(m.busy || !m.configured)
                            }
                        }
                        CareDivider()
                        CareStatusRow(
                            "Claude 账号",
                            accountReady ? m.accountDisplay:(accountUnknown ? "尚未读取（请确认已在本环境登录）":"尚未登录当前环境的 Claude Code"),
                            ready:accountReady,
                            unknown:accountUnknown
                        ) {
                            if !accountReady {
                                Button("去登录…"){
                                    m.orcaSetupSheet=false
                                    if m.configured {m.requestAccountLoginTerminal()} else {openAccount()}
                                }.disabled(m.busy)
                            } else {
                                Button("账号管理"){openAccount()}
                            }
                        }
                        CareDivider()
                        CareRow("本机能力桥接",bridge.map{"\($0.tier.title) · \($0.tier.caption)"} ?? "尚未读取") {
                            Button("调整档位"){openRuntime()}
                        }
                    }

                    CareGroup(title:"本机 Orca 实时体检",detail:"只读检测 Orca 当前设置，不改动任何文件",trailing:{
                        Button("重新体检"){m.refreshOrcaStatusInBackground(force:true)}
                            .controlSize(.small)
                            .disabled(m.orcaStatusChecking || m.orcaApplying)
                    }) {
                        if let st {
                            if !st.schemaSupported {
                                CareRow("读取状态",st.reason.isEmpty ? "暂无法识别当前 Orca 配置库格式，请使用下方手动步骤":st.reason,tone:.orange)
                            } else {
                                CareStatusRow("用量轮询（防风控）",st.usagePollingDisabled ? "已关闭（不会绕过 Guard 轮询 /api/oauth/usage）":"当前为开启状态，会从本机直连轮询用量（必须关闭）",ready:st.usagePollingDisabled,unknown:false)
                                CareDivider()
                                CareStatusRow("Claude 启动命令",st.bindingTitle,ready:st.commandBound,unknown:false)
                                CareDivider()
                                CareStatusRow("Claude 权限模式",st.permissionsSafe ? "安全模式（\(st.effectiveClaudePermission)）":"当前为 Full access 或含 --dangerously-skip-permissions（建议改为 Ask）",ready:st.permissionsSafe,unknown:false)
                                CareDivider()
                                CareStatusRow("凭据目录隔离",st.configDirClean ? "干净（未把 CC Care 凭据目录交给 Orca）":"Orca 的 CLAUDE_CONFIG_DIR 指向了 CC Care 内部目录（需清除）",ready:st.configDirClean,unknown:false)
                                if st.running {
                                    CareDivider()
                                    CareRow("Orca 运行状态","正在运行（写入前需先安全退出，CC Care 可帮你自动退出并在写完后重开）",tone:.orange)
                                }
                            }
                        } else {
                            CareRow("正在检测本机 Orca…",m.orcaStatusChecking ? "正在只读核对 Orca 配置…":"尚未读取到 Orca 配置状态")
                        }
                    }

                    CareGroup(title:"一键安全接入（推荐）",detail:"自动备份原数据库、关闭本机用量轮询并绑定启动器，仅修改这几项") {
                        VStack(alignment:.leading,spacing:10) {
                            Picker("绑定方式",selection:$bindingMode) {
                                Text("固定绑定「\(m.configurationTitle)」（推荐）").tag("pinned")
                                Text("自动跟随当前活跃环境（切环境免再改）").tag("active")
                            }
                            .pickerStyle(.segmented)

                            Text(bindingMode=="active"
                                 ? "无感模式：Orca 只需配置一次（~/.cac/bin/claude-active），以后你在 CC Care 切换环境时 Orca 自动跟着走。严格 fail-closed：未开 Guard 或同时开多个 Guard 时自动拒绝启动，绝不回退普通 claude。换环境后请在 Orca 新开对话，不要续聊旧账号会话。"
                                 : "严格 1:1 绑定：Orca 始终固定使用「\(m.configurationTitle)」的专用启动器。该环境 Guard 停止时直接拒绝启动，彻底杜绝多账号串号。")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .fixedSize(horizontal:false,vertical:true)

                            Toggle("同时将 Orca 的 Claude 权限设为 Ask（关闭自动 --dangerously-skip-permissions）",isOn:$safePermissions)
                                .font(.caption)
                            if orcaInstalled {
                                Toggle("写入完成后自动打开 Orca",isOn:$reopenAfterApply)
                                    .font(.caption)
                            }

                            HStack(spacing:10) {
                                Button {
                                    m.applyOrcaIntegration(
                                        mode:bindingMode,
                                        safePermissions:safePermissions,
                                        quitRunningFirst:st?.running == true,
                                        reopenAfter:reopenAfterApply
                                    )
                                } label: {
                                    if m.orcaApplying {
                                        ProgressView().controlSize(.small)
                                    } else {
                                        Label(st?.running==true ? "退出 Orca 并一键接入":"一键写入 Orca 配置",systemImage:"bolt.fill")
                                    }
                                }
                                .buttonStyle(.carePrimary)
                                .disabled(!canClickApply)

                                if st?.canAutoApply != true {
                                    Text("当前无法自动写入，请展开下方手动步骤。")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                            }

                            if !m.orcaApplyNotice.isEmpty {
                                Text(m.orcaApplyNotice)
                                    .font(.caption)
                                    .foregroundStyle(CareTone.good.color)
                                    .fixedSize(horizontal:false,vertical:true)
                            }
                            if !m.orcaApplyChanges.isEmpty {
                                VStack(alignment:.leading,spacing:3) {
                                    ForEach(m.orcaApplyChanges,id:\.self) { item in
                                        Text("• \(item)")
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                            .fixedSize(horizontal:false,vertical:true)
                                    }
                                }
                            }
                            if !m.orcaApplyError.isEmpty {
                                Text(m.orcaApplyError)
                                    .font(.caption)
                                    .foregroundStyle(CareTone.attention.color)
                                    .fixedSize(horizontal:false,vertical:true)
                            }
                        }
                        .padding(.horizontal,CareMetrics.rowInset).padding(.vertical,11)
                    }

                    CareGroup(title:"手动配置步骤与命令复制",detail:"如果你更习惯自己改 Orca 设置，或 Orca 未来改了存储格式") {
                        CareMore("展开手动配置步骤（3 步）") {
                            VStack(alignment:.leading,spacing:10) {
                                stepHeader(1,"在 Orca 关闭用量轮询（必做防风控）",tone:.attention)
                                Text("路径：Orca → Settings → Accounts → Claude → 关闭「Claude usage polling」（不要把 CC Care 凭据目录交给 Orca 账号管理）。")
                                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)

                                stepHeader(2,"把专用启动器填进 Orca 的 Claude Command，并调整 Permissions",tone:.good)
                                Text("路径：Orca → Settings → Agents → Claude → Command 粘贴下方命令；并将同页 Permissions 从 Full access 改为 Ask / Accept edits / Auto（新版本 Orca 的权限在这里设置，不在 Arguments 里）。")
                                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)

                                if let pinnedCommand {
                                    commandCopyBox(title:"当前环境固定启动器（推荐）",command:pinnedCommand,copied:copiedPinned) {
                                        if m.copyOrcaCommand() {
                                            copiedPinned=true
                                            Task { try? await Task.sleep(for:.seconds(2)); copiedPinned=false }
                                        }
                                    }
                                }
                                commandCopyBox(title:"自动跟随当前活跃环境启动器（无感切环境）",command:activeCommand,copied:copiedActive) {
                                    m.ensureAndCopyOrcaActiveCommand()
                                    copiedActive=true
                                    Task { try? await Task.sleep(for:.seconds(2)); copiedActive=false }
                                }

                                stepHeader(3,"在 Orca 新建本机项目 Chat 或终端",tone:.good)
                                Text("新建本机 Chat 后，CC Care 会自动启用 local_workspace 宿主机工具桥（支持文件、Git/Worktree、Homebrew 工具链）并保持模型流量完全走隔离容器与 Guard 固定出口。")
                                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                            }
                        }
                    }
                }
                .padding(.vertical,2)
            }
            .frame(maxHeight:560)
        } footer: {
            Button("关闭"){m.orcaSetupSheet=false}.buttonStyle(.careQuiet).keyboardShortcut(.cancelAction)
            Spacer()
            if orcaInstalled {
                Button("打开 Orca",systemImage:"arrow.up.forward.app"){m.openOrcaApp()}.buttonStyle(.carePrimary)
            } else {
                Text("未在应用程序中检测到 Orca").font(.caption).foregroundStyle(.secondary)
                Button("复制命令",systemImage:"doc.on.doc") {
                    if m.copyOrcaCommand() {
                        copiedPinned=true
                        Task { try? await Task.sleep(for:.seconds(2)); copiedPinned=false }
                    }
                }.buttonStyle(.carePrimary).disabled(pinnedCommand==nil)
            }
        }
        .onAppear {
            if let st,st.binding=="active-follow" {bindingMode="active"}
        }
    }

    private func commandCopyBox(title:String,command:String,copied:Bool,action:@escaping ()->Void)->some View {
        VStack(alignment:.leading,spacing:4) {
            Text(title).font(.caption.weight(.medium)).foregroundStyle(.secondary)
            HStack(alignment:.center,spacing:10) {
                Text(command)
                    .font(.system(.caption,design:.monospaced))
                    .foregroundStyle(Color.careInk)
                    .textSelection(.enabled)
                    .fixedSize(horizontal:false,vertical:true)
                    .frame(maxWidth:.infinity,alignment:.leading)
                Button(action:action) {
                    Label(copied ? "已复制":"复制",systemImage:copied ? "checkmark":"doc.on.doc")
                }
                .buttonStyle(.careQuietSmall)
            }
            .padding(9)
            .background(Color.careCanvas,in:RoundedRectangle(cornerRadius:8,style:.continuous))
            .overlay(RoundedRectangle(cornerRadius:8,style:.continuous).strokeBorder(Color.careHairline,lineWidth:1))
        }
    }

    private func stepHeader(_ number:Int,_ title:String,tone:CareTone)->some View {
        HStack(spacing:8) {
            Text("\(number)")
                .font(.caption.weight(.bold))
                .foregroundStyle(tone.color)
                .frame(width:20,height:20)
                .background(tone.color.opacity(0.12),in:Circle())
            Text(title)
                .font(.callout.weight(.semibold))
                .foregroundStyle(Color.careInk)
                .fixedSize(horizontal:false,vertical:true)
        }
    }
}
