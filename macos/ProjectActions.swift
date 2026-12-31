import SwiftUI
import AppKit
import Combine

struct PreparedTerminal:Decodable {let commandFile:String;let requestId:String;let environment:String;let project:String;let handoffOnly:Bool;let purpose:String?}
@MainActor extension Controller {
    var projectAvailable:Bool {var directory:ObjCBool=false;return !project.isEmpty && FileManager.default.fileExists(atPath:project,isDirectory:&directory) && directory.boolValue}
    var terminalAvailable:Bool {configurationCanLaunch && projectAvailable && (isContainerBackend || FileManager.default.isExecutableFile(atPath:binary))}
    var selectedProjectName:String {URL(fileURLWithPath:project).lastPathComponent}
    var currentProjectPinned:Bool {projects.first(where:{$0.path==project})?.pinned == true}
    // A selection is launchable immediately, even before it has ever been opened.
    // Keep it visible without inventing a successful launch or changing history.
    var workbenchProjectRecords:[ProjectRecord] {
        let ordered=projects.filter(\.pinned)+projects.filter{!$0.pinned}
        guard let selected=try? ProjectStore.normalizedPath(project),!ordered.contains(where:{$0.path==selected}) else{return ordered}
        return [ProjectRecord(path:selected,lastOpened:nil,pinned:false,preferredMode:.vscode)]+ordered
    }
    func reloadProjects() {
        // The saved selection is also an explicit prior user choice. Retain it
        // when upgrading from a version that kept it outside the project index.
        if !project.isEmpty {try? projectStore.add(profile:env,path:project)}
        projects=projectStore.list(profile:env)
    }
    func recordProject(_ path:String,mode:ProjectMode) {
        do{_ = try projectStore.remember(profile:env,path:path,mode:mode);reloadProjects()}catch{progress="项目已交给启动器，但最近项目列表没有保存成功。"}
    }
    @discardableResult func selectProject(_ path:String)->Bool {
        guard !busy else{return false}
        do {
            let record=try projectStore.add(profile:env,path:path)
            project=record.path;save();reloadProjects();return true
        } catch {failed=true;progress="项目没有添加成功，原列表保留。";output=error.localizedDescription;return false}
    }
    func chooseProject() {
        guard !busy else{return};let panel=NSOpenPanel();panel.canChooseDirectories=true;panel.canChooseFiles=false;panel.allowsMultipleSelection=false;panel.prompt="添加项目";panel.message="选好后就会保留在这个环境的项目列表里，不会移动或复制文件。"
        if panel.runModal() == .OK,let url=panel.url {selectProject(url.path)}
    }
    func pinProject(_ path:String) {
        guard !busy else{return};do{let isPinned=projects.first(where:{$0.path==path})?.pinned == true;try projectStore.setPinned(profile:env,path:path,pinned:!isPinned);reloadProjects();showToast(isPinned ? "已取消固定":"已固定项目",icon:isPinned ? "pin.slash.fill":"pin.fill")}catch{progress="固定项目没有保存成功，请查看详情。";output=error.localizedDescription}
    }
    func forgetProject(_ path:String) {guard !busy else{return};do{try projectStore.forget(profile:env,path:path);if (try? ProjectStore.normalizedPath(project)) == (try? ProjectStore.normalizedPath(path)) {project="";save()};projects=projectStore.list(profile:env)}catch{progress="没有修改项目列表。"}}
    func openProjectTerminal() {
        guard !busy else{return};guard terminalAvailable else {if !configurationCanLaunch {openSetupJourney()};progress=launchBlockReason;return}
        let value=["env":env,"project":project]
        guard let bytes=try? JSONSerialization.data(withJSONObject:value),let json=String(data:bytes,encoding:.utf8) else{return}
        run(["desktop","terminal-open",json])
    }
    func openPreparedTerminal(_ raw:String,forLogin:Bool=false) {
        guard let bytes=raw.data(using:.utf8),let request=try? JSONDecoder().decode(PreparedTerminal.self,from:bytes),request.environment==env,request.handoffOnly,(!forLogin || request.purpose=="login") else{failed=true;progress="命令行启动信息不完整，已停止。";return}
        let command=URL(fileURLWithPath:request.commandFile).standardizedFileURL
        let allowed=URL(fileURLWithPath:NSHomeDirectory()+"/.cac/envs/"+env+"/terminal-requests").standardizedFileURL.path+"/"
        let attributes=try? FileManager.default.attributesOfItem(atPath:command.path)
        guard request.requestId.range(of:"^[a-f0-9]{40}$",options:.regularExpression) != nil,
              command.path==allowed+request.requestId+".command",command.resolvingSymlinksInPath().path==command.path,
              attributes?[.type] as? FileAttributeType == .typeRegular,
              attributes?[.ownerAccountID] as? UInt == UInt(getuid()),
              let permissions=attributes?[.posixPermissions] as? UInt,permissions & 0o077 == 0,
              FileManager.default.isExecutableFile(atPath:command.path),
              let app=NSWorkspace.shared.urlForApplication(withBundleIdentifier:"com.apple.Terminal") else{failed=true;progress="无法确认专用终端启动文件或 Terminal 应用，已停止。";return}
        busy=true;cancellable=false
        NSWorkspace.shared.open([command],withApplicationAt:app,configuration:NSWorkspace.OpenConfiguration()){[weak self] _,error in
            Task{@MainActor in self?.finishTerminalHandoff(request,error:error,forLogin:forLogin)}
        }
    }
    func finishTerminalHandoff(_ request:PreparedTerminal,error:Error?,forLogin:Bool=false) {
        guard request.environment==env else{return}
        busy=false
        if error != nil {failed=true;progress="终端没有打开，请检查 Terminal 是否可用。";return}
        if forLogin {
            accountStatus=nil;accountPreview=nil
            progress="已交给专用登录命令行。完成后请回到账号卡片，重新检查并确认账号。"
            resultSummary="这里只打开受保护的 Claude 登录；没有自动登录或确认绑定。退出命令后，普通 shell 不属于受保护会话。"
        } else {
            recordProject(request.project,mode:.cli)
            progress="已交给终端，请在新窗口查看 Claude 启动结果。"
            resultSummary="终端已请求打开所选项目。退出 Claude 后，不要把窗口中的普通 shell 当作受保护会话。"
        }
        run(["desktop","dashboard",env])
    }
}

struct BackgroundRecoveryEvent:Identifiable,Equatable {
    let at:String,phase:String,reasonCode:String
    var id:String {at+phase+reasonCode}
    init?(_ value:[String:Any]) {
        guard let at=value["at"] as? String,let phase=value["phase"] as? String,let code=value["reasonCode"] as? String,
              ["checking","ready","rechecking","retrying","waiting-network","blocked","stopped"].contains(phase),
              ["initial-check","verified-fixed-route","protection-failure","observation-gap","wrong-country","region-change","route-or-integrity","node-verification","network-unavailable","network-changed","route-expired","transit-refresh","explicit-stop","connection-check"].contains(code) else{return nil}
        self.at=at;self.phase=phase;reasonCode=code
    }
    var label:String {
        switch reasonCode {
        case "verified-fixed-route":return "连接检查通过，已恢复"
        case "observation-gap":return "休眠或检查中断后，暂停旧连接并重新检查"
        case "network-unavailable":return "原网络不可用，等待恢复"
        case "network-changed":return "网络发生变化，重新检查出口节点"
        case "route-expired":return "旧出口记录过期，重新检查"
        case "transit-refresh":return "暂停旧连接，核对新中转到固定出口"
        case "protection-failure":return "程序保护校验失败，需要处理"
        case "wrong-country":return "出口国家不符，连接已阻断"
        case "region-change":return "出口地区与正在运行的窗口不一致，需要处理"
        case "route-or-integrity":return "连接路径或设置校验未通过"
        case "node-verification":return "保存的节点未通过检查"
        case "explicit-stop":return "保护已停止"
        case "initial-check":return "开始检查专用连接"
        default:return "连接检查未完成，保护继续重试"
        }
    }
}
struct ProtectionSummary {
    let title:String
    let detail:String
    let symbol:String
    let kind:String
    var passed:Bool {kind=="ready"}
}
@MainActor extension Controller {
    func parseStatusDate(_ value:Any?)->Date? {
        if let number=value as? Double {return Date(timeIntervalSince1970:number/1000)}
        guard let string=value as? String else{return nil}
        let formatter=ISO8601DateFormatter();formatter.formatOptions=[.withInternetDateTime,.withFractionalSeconds]
        return formatter.date(from:string) ?? ISO8601DateFormatter().date(from:string)
    }
    func statusFailureDetail()->String {
        let reason=guardReason.lowercased()
        // A checking service's certificate is not evidence about the node or exit.
        if checkCertificateStage != nil || reason.contains("https 证书校验未通过") {return "检测服务的 HTTPS 证书在这台 Mac 上校验未通过，备用检测网站也没有成功。这不代表节点或出口有问题，Claude 的连接暂时拦住。请在“连接与保护 · 检查”里运行证书诊断，查看是 Mac 时间、系统证书还是网络在拦截 HTTPS。"}
        if let code=nodeDiagnosisCode,let title=nodeDiagnosisTitle,!code.isEmpty {
            let hopText=nodeDiagnosisHop=="transit" ? "中转节点":nodeDiagnosisHop=="exit" ? "出口节点":nodeDiagnosisHop=="single" ? "节点":"节点链路"
            let tip=nodeDiagnosisSuggestion.map{" "+$0} ?? ""
            return "[\(code)] \(hopText)\(title)。\(tip)"
        }
        if reason.contains("timeout") || reason.contains("expired") || reason.contains("no fresh") {return "暂未取得有效的检查结果，Claude 的连接已拦住。保护会继续检查；可点击刷新查看最新状态。"}
        if reason.contains("country") {return "实际出口国家与设置不符，Claude 的连接已拦住。请核对选定节点和预期国家。"}
        if reason.contains("active region") || reason.contains("timezone") {return "出口或地区记录发生变化。请先保存工作并退出专用窗口，再点“重新检查连接”。"}
        if reason.contains("source") || reason.contains("过期") {return "节点来源或检查记录已失效，请查看详情后重新检查。"}
        // Guard names the hop that the bound physical interface cannot reach; its text already says what to do.
        if guardReason.contains("连不上") {return guardReason.replacingOccurrences(of:"Validation failed: ",with:"")}
        if reason.contains("did not expose the actual connection") || reason.contains("unverifiable route") {return "这次检查没有从控制接口读到对应连接记录，暂时无法证明请求经过了保存的节点。保护没有放行，也没有自动换节点。可以先重新检查，连续失败时点“更换节点”选择其他出口。"}
        return "保护未能确认出口节点，Claude 的连接已拦住。保护会继续检查，具体原因可在保护详情中查看。"
    }
    func protectionSummary(_ date:Date)->ProtectionSummary {
        if journeyNeedsAttention {return .init(title:journeyTitle,detail:journeyDetail,symbol:"arrow.triangle.2.circlepath",kind:"setup")}
        if backgroundFresh(date) {return .init(title:"连接检查通过",detail:"当前记录有效，来自正在运行的后台保护。",symbol:"checkmark.shield.fill",kind:"ready")}
        if foregroundRefreshPending {return .init(title:"正在更新保护状态",detail:"正在读取保护的最新结果，暂不沿用离开前的显示。",symbol:"arrow.clockwise",kind:"unknown")}
        guard let observed=backgroundObservedAt,date.timeIntervalSince(observed)>=0,date.timeIntervalSince(observed)<15 else {
            return .init(title:statusRefreshing ? "正在更新保护状态":"保护状态待刷新",detail:"界面暂未取得最新结果。保护独立运行，不能据旧显示判断连接是否失败。",symbol:"arrow.clockwise",kind:"unknown")
        }
        if backgroundLoaded==false || backgroundRunning==false {return .init(title:"保护未运行",detail:"启动保护并检查连接后，再使用 Claude。",symbol:"pause.circle",kind:"stopped")}
        if backgroundPID==nil || backgroundPID != observedGuardPID || backgroundRunning != true {return .init(title:"暂时无法确认保护状态",detail:"未取得与保护进程一致的状态。请刷新；无需通过切换页面重新检查。",symbol:"questionmark.shield",kind:"unknown")}
        if guardState=="blocked",protectionObservation?.state=="blocked" {return .init(title:"程序保护检查未通过",detail:protectionObservation?.reason ?? "专用程序的身份或设置未能确认，请查看保护详情。",symbol:"exclamationmark.shield.fill",kind:"blocked")}
        if guardState=="blocked" {
            if recoveryPhase=="waiting-network" || privateNetworkKind=="interface-unavailable" {return .init(title:"网络暂时不可用，等待恢复",detail:"Claude 的连接已暂停。原网卡恢复后，保护会重新检查出口节点；通过后自动恢复。",symbol:"wifi.slash",kind:"recovering")}
            if protectionObservation?.state=="rechecking" || recoveryReasonCode=="observation-gap" || guardReason.contains("休眠") {return .init(title:"休眠后正在重新检查",detail:"旧连接已暂停。保护正在检查程序、账号和出口节点，通过后自动恢复。",symbol:"arrow.triangle.2.circlepath",kind:"recovering")}
            if recoveryReasonCode=="transit-refresh" {return .init(title:"正在验证中转和固定出口",detail:"Claude 的连接已暂停。确认走原来的 VPS 和出口 IP 后会自动恢复。",symbol:"arrow.triangle.2.circlepath",kind:"recovering")}
            if recoveryPhase=="rechecking" || guardReason=="Validation expired" {return .init(title:"正在重新检查连接",detail:"旧检查已经失效，Claude 的连接暂时暂停。保护会继续检查，无需保持界面在前台。",symbol:"arrow.triangle.2.circlepath",kind:"recovering")}
            if recoveryPhase=="retrying" {
                let waitSuffix:String = {
                    guard let next=nextRecheckAt else {return ""}
                    let sec=Int(ceil(next.timeIntervalSince(date)))
                    return sec>0 ? "约 \(sec) 秒后自动复检，或点“立即重试”。":""
                }()
                let diagNote = nodeDiagnosisCode != nil ? statusFailureDetail()+" ":""
                return .init(title:"连接暂时中断，保护正在等待重试",detail:diagNote+waitSuffix+"Claude 的连接保持暂停，仍使用保存的出口节点，不会改走直连。",symbol:"arrow.clockwise",kind:"recovering")
            }
        }
        if guardState=="blocked" {return .init(title:"本次连接检查未通过",detail:statusFailureDetail(),symbol:"exclamationmark.shield.fill",kind:"blocked")}
        if guardState=="ready" || guardState=="expired" {return .init(title:"检查记录已过期，等待更新",detail:"保护仍在运行，但上次通过的记录已过期，暂不能显示通过。",symbol:"clock.arrow.circlepath",kind:"expired")}
        if ["starting","checking"].contains(guardState) {return .init(title:"保护正在检查连接",detail:"检查通过后会自动更新，Claude 的连接暂时不能使用。",symbol:"arrow.triangle.2.circlepath",kind:"checking")}
        return .init(title:"暂时无法读取连接状态",detail:"刷新只读取本机的保护状态，不会切换节点或修改网络。",symbol:"questionmark.shield",kind:"unknown")
    }
}

// One status decision for the viewed environment. The workbench card, header
// pill and sidebar dot all read this; none of them is proof of route readiness.
enum CareTone {case good, attention, danger, active, neutral}
enum CareStatusAction {case continueSetup, enable, reviewBackgroundUpdate, reprepareAndStart, reviewChanges, viewProtection, restore, recheckBrowser, recheckGuard}
struct WorkbenchStatus {
    let tone:CareTone
    let pill:String
    let title:String
    let detail:String
    var action:CareStatusAction? = nil
    var actionTitle:String = ""
}
@MainActor extension Controller {
    func workbenchStatus(_ date:Date)->WorkbenchStatus {
        if currentEnvironmentArchived {return .init(tone:.neutral,pill:"已归档",title:"这个环境已归档",detail:"资料仍保留。恢复后再继续使用。",action:.restore,actionTitle:"恢复环境…")}
        if !configured {return .init(tone:.attention,pill:"待完成设置",title:journeyTitle,detail:journeyDetail,action:.continueSetup,actionTitle:discoveryComplete ? "继续设置":"开始设置")}
        if setupEvidence?.backgroundRuntimeCurrent==false {return .init(tone:.attention,pill:"需处理",title:"CC Care 已更新，需要重新启动保护",detail:dedicatedEngine ? "保护还在用旧程序。先保存工作，退出专用窗口，再点右边的按钮：会自动重新准备并启动，节点和账号保留。":"保护还在用旧程序。先保存工作，退出专用窗口并停止保护，再查看更新；节点和账号保留。",action:.reviewBackgroundUpdate,actionTitle:dedicatedEngine ? "更新并重新启动…":"查看更新")}
        if hasConfigurationDraft {return .init(tone:.attention,pill:"需处理",title:"有 \(configurationChanges.count) 项修改尚未生效",detail:"草稿已保存；正在运行的仍是原设置。",action:.reviewChanges,actionTitle:"查看并保存")}
        if pluginUpdatePending {return .init(tone:.attention,pill:"需处理",title:"插件更新待保存",detail:launchBlockReason,action:.reviewChanges,actionTitle:"查看并保存")}
        if dedicatedEngine && !hasUnfinishedPreparation && setupEvidence?.interrupted != true && ["prepare","deploy"].contains(changeFlowPhase) {
            let isDeploy = changeFlowPhase=="deploy"
            return .init(tone:.attention,pill:"需处理",title:isDeploy ? "程序已准备，需写入后台设置并启动":"需要重新准备专用程序",detail:isDeploy ? "确认后自动写入后台设置并启动保护，节点、账号和设备身份保留。":"环境配置或专用程序校验已变化，需重新准备专用程序、写入后台设置并启动保护；节点、账号和设备身份保留。",action:.reprepareAndStart,actionTitle:isDeploy ? "写入并启动…":(workbenchCanStop ? "重新准备并启动…":"准备并启动…"))
        }
        if journeyNeedsAttention {return .init(tone:.attention,pill:"需处理",title:journeyTitle,detail:journeyDetail,action:.continueSetup,actionTitle:"继续设置")}
        let summary=protectionSummary(date)
        switch summary.kind {
        case "ready":
            return .init(tone:.good,pill:"保护中",title:"保护中",detail:savedNode.isEmpty ? summary.detail:"出口节点 "+savedNode+(savedCountry.isEmpty ? "":" · "+savedCountry)+" · 检查通过")
        case "checking":return .init(tone:.active,pill:"检查中",title:summary.title,detail:summary.detail)
        case "recovering":
            if recoveryPhase=="retrying" && backgroundRunning==true {
                return .init(tone:.active,pill:"恢复中",title:summary.title,detail:summary.detail,action:.recheckGuard,actionTitle:"立即重试")
            }
            return .init(tone:.active,pill:"恢复中",title:summary.title,detail:summary.detail)
        case "blocked":
            if browserProgramNeedsRecovery {return .init(tone:.danger,pill:"已暂停",title:"Firefox 更新后需要恢复保护",detail:"保存专用浏览器中的内容，然后点击恢复。CLI、VSCode、账号和节点都保留。",action:.recheckBrowser,actionTitle:"恢复保护…")}
            if browserProtectionNeedsRecheck {return .init(tone:.danger,pill:"已暂停",title:"浏览器保护需要重新检查",detail:"先退出这个环境的专用 Firefox，再点“重新启动并检查”。会短暂中断专用连接；账号、浏览器资料和节点保留。",action:.recheckBrowser,actionTitle:"重新启动并检查")}
            return .init(tone:.danger,pill:"已暂停",title:summary.title,detail:summary.detail,action:.viewProtection,actionTitle:"查看原因")
        case "stopped":
            if let other=otherRunningEnvironments.first {return .init(tone:.neutral,pill:"未运行",title:"这个环境没有在运行",detail:"正在使用「"+other.label+"」。切换前会检查它的窗口和保护，不会强制关闭。",action:.enable,actionTitle:"切换到这个环境")}
            return .init(tone:.neutral,pill:"未运行",title:"保护未运行",detail:"直接打开项目也会先启动保护并检查连接。",action:.enable,actionTitle:"启动保护")
        default:return .init(tone:.neutral,pill:"待刷新",title:summary.title,detail:summary.detail)
        }
    }
    var workbenchCanStop:Bool {configured && !currentEnvironmentArchived && viewedBackgroundLoaded}
    var workbenchShowsWeb:Bool {configured && !currentEnvironmentArchived}
    // The inline confirmation in the workbench replaces the alert for this one action.
    func confirmProtectionStop() {
        guard configured,!busy else{return}
        run(["guard","stop","--env",env])
    }
    func openProject(_ path:String,terminal:Bool) {
        guard !busy else{return}
        guard selectProject(path) else{return}
        if terminal {openProjectTerminal()} else {openWorkspace()}
    }
}

// Closing a main window keeps the UI observer and menu item alive. The Guard
// remains a separate launchd service; this class never starts or stops it.
@MainActor final class CareAppLifecycle:NSObject,NSApplicationDelegate {
    weak var model:Controller?
    private var mainWindows=NSHashTable<NSWindow>.weakObjects()
    private var windowObservers:[NSObjectProtocol]=[]
    private(set) var statusMenu:CareStatusMenu?
    private var launchInBackground:Bool
    private var suppressingInitialWindow=false
    private var mainWindowRequested=false
    var openMainAction:(()->Void)?
    var menuInstalled:Bool {statusMenu?.installed==true}
    var startedInBackground:Bool {launchInBackground}
    override init() {
        let background=Self.shouldStartInBackground()
        self.launchInBackground=background
        self.suppressingInitialWindow=background
        super.init()
    }
    init(launchInBackground:Bool) {
        self.launchInBackground=launchInBackground
        self.suppressingInitialWindow=launchInBackground
        super.init()
    }
    static func shouldStartInBackground(arguments:[String]=CommandLine.arguments)->Bool {
        arguments.contains(CareAutoStart.backgroundFlag)
    }
    func applicationWillFinishLaunching(_ notification:Notification) {
        if launchInBackground && !mainWindowRequested {
            NSApp.setActivationPolicy(.accessory)
        }
    }
    func applicationDidFinishLaunching(_ notification:Notification) {
        if launchInBackground && !mainWindowRequested {
            NSApp.setActivationPolicy(.accessory)
            hideAttachedMainWindows(fade:true)
        }
        if let model {let menu=CareStatusMenu(model:model,lifecycle:self);menu.install();statusMenu=menu;model.startStatusMonitoring()}
        windowObservers.append(NSWorkspace.shared.notificationCenter.addObserver(forName:NSWorkspace.didWakeNotification,object:nil,queue:.main){[weak self] _ in Task {@MainActor in self?.model?.refreshAfterForeground()}})
        windowObservers.append(NotificationCenter.default.addObserver(forName:NSApplication.didBecomeActiveNotification,object:nil,queue:.main){[weak self] _ in Task {@MainActor in self?.model?.refreshAfterForeground()}})
    }
    func applicationShouldHandleReopen(_ sender:NSApplication,hasVisibleWindows flag:Bool)->Bool {
        if !flag {showMainWindow()}
        return true
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool {false}
    func applicationShouldTerminate(_ sender:NSApplication)->NSApplication.TerminateReply {model?.busy==true ? .terminateCancel:.terminateNow}
    func applicationWillTerminate(_ notification:Notification) {statusMenu?.remove();model?.stopStatusMonitoring()}
    private func hideAttachedMainWindows(fade:Bool) {
        for window in mainWindows.allObjects {
            if fade {window.alphaValue=0}
            window.orderOut(nil)
        }
    }
    func attach(_ window:NSWindow) {
        guard !mainWindows.contains(window) else{return}
        mainWindows.add(window)
        windowObservers.append(NotificationCenter.default.addObserver(forName:NSWindow.willCloseNotification,object:window,queue:.main){[weak self] note in
            guard let closing=note.object as? NSWindow else{return}
            Task {@MainActor in
                guard let self else{return}
                self.mainWindows.remove(closing)
                if self.mainWindows.allObjects.isEmpty {NSApp.setActivationPolicy(.accessory)}
            }
        })
        if suppressingInitialWindow && !mainWindowRequested {
            suppressingInitialWindow=false
            window.alphaValue=0
            window.orderOut(nil)
            NSApp.setActivationPolicy(.accessory)
            // SwiftUI may order the initial WindowGroup window front on the next runloop turn.
            DispatchQueue.main.async {[weak self,weak window] in
                guard let self,let window,!self.mainWindowRequested else{return}
                window.orderOut(nil)
                NSApp.setActivationPolicy(.accessory)
            }
        }
    }
    func hideToMenuBar() {
        mainWindowRequested=false
        hideAttachedMainWindows(fade:false)
        NSApp.setActivationPolicy(.accessory)
    }
    func showMainWindow() {
        mainWindowRequested=true
        suppressingInitialWindow=false
        NSApp.setActivationPolicy(.regular)
        for window in mainWindows.allObjects {
            window.alphaValue=1
            window.makeKeyAndOrderFront(nil)
        }
        if mainWindows.allObjects.isEmpty {openMainAction?()}
        NSApp.activate(ignoringOtherApps:true);model?.refreshStatusNow()
    }
    var attachedMainWindowCount:Int {mainWindows.allObjects.count}
}
struct CareWindowObserver:NSViewRepresentable {
    let lifecycle:CareAppLifecycle
    func makeNSView(context:Context)->WindowProbe {let view=WindowProbe();view.lifecycle=lifecycle;return view}
    func updateNSView(_ nsView:WindowProbe,context:Context) {if let window=nsView.window {lifecycle.attach(window)}}
    final class WindowProbe:NSView {
        weak var lifecycle:CareAppLifecycle?
        override func viewDidMoveToWindow() {super.viewDidMoveToWindow();if let window {lifecycle?.attach(window)}}
    }
}

// Menu state is copied into native NSMenuItem objects. Never host TimelineView,
// ObservableObject or a SwiftUI view graph inside the menu-tracking loop.
@MainActor final class CareStatusMenu:NSObject,NSMenuDelegate {
    private weak var model:Controller?
    private weak var lifecycle:CareAppLifecycle?
    private var statusItem:NSStatusItem?
    private let menu=NSMenu()
    private var timer:Timer?
    private var tracking=false
    private var refreshQueued=false
    private var lastSymbol=""
    private var subscription:AnyCancellable?
    private var rows:[String:NSMenuItem]=[:]
    private let showAction:(()->Void)?
    init(model:Controller,lifecycle:CareAppLifecycle,showAction:(()->Void)?=nil) {self.model=model;self.lifecycle=lifecycle;self.showAction=showAction;super.init()}
    func install() {
        guard statusItem==nil else{return}
        menu.autoenablesItems=false;menu.delegate=self
        add("profile","CC Care",nil);add("background","运行状态待刷新",nil);add("route","保护状态待刷新",nil)
        menu.addItem(.separator())
        add("show","打开工作台",#selector(openMain));add("web","打开 Claude 网页版",#selector(openWeb))
        // Fixed slots for recent projects: titles and visibility change, items never do.
        for index in 0..<Self.recentSlots {add("recent\(index)","",#selector(openRecent(_:)));rows["recent\(index)"]?.tag=index;rows["recent\(index)"]?.isHidden=true}
        menu.addItem(.separator())
        add("refresh","刷新状态",#selector(refreshStatus));add("start","启动保护",#selector(startProtection));add("setup","继续完成设置",#selector(continueSetup));add("stop","停止保护…",#selector(stopProtection))
        menu.addItem(.separator())
        add("hide","收起到菜单栏",#selector(hideMain));add("help","使用说明",#selector(openHelp));add("scope","图标表示应用在运行，保护结果看上方状态",nil)
        menu.addItem(.separator());add("quit","退出 CC Care，保留后台保护",#selector(quitApp))
        let item=NSStatusBar.system.statusItem(withLength:NSStatusItem.squareLength);statusItem=item;item.menu=menu
        item.button?.setAccessibilityLabel("CC Care")
        // Keep structural menu updates off the model's objectWillChange callback.
        subscription=model?.objectWillChange.sink {[weak self] _ in Task {@MainActor in self?.scheduleRefresh()}}
        let timer=Timer(timeInterval:3,repeats:true){[weak self] _ in Task {@MainActor in self?.refreshSnapshot()}}
        self.timer=timer;RunLoop.main.add(timer,forMode:.common);refreshSnapshot()
    }
    private func add(_ key:String,_ title:String,_ action:Selector?) {
        let row=NSMenuItem(title:title,action:action,keyEquivalent:"");row.target=self;row.isEnabled=action != nil;rows[key]=row;menu.addItem(row)
    }
    static let recentSlots=3
    private var recentPaths:[String]=[]
    private func scheduleRefresh() {
        guard !refreshQueued else{return};refreshQueued=true
        DispatchQueue.main.async {[weak self] in guard let self else{return};self.refreshQueued=false;self.refreshSnapshot()}
    }
    func refreshSnapshot() {
        guard !tracking,let model else{return}
        let status=model.protectionSummary(Date())
        rows["profile"]?.title="正在查看 · "+model.configurationTitle
        rows["background"]?.title=model.backgroundTitle(Date());rows["route"]?.title=status.title
        rows["refresh"]?.isEnabled = !model.busy && !model.statusRefreshing && model.configured
        rows["start"]?.isEnabled = !model.busy && model.configurationCanLaunch
        rows["setup"]?.isHidden = !model.journeyNeedsAttention
        rows["setup"]?.isEnabled = !model.busy
        rows["start"]?.title=model.backgroundRunning==true ? "重新检查连接":"启动保护"
        rows["stop"]?.title="停止“"+model.configurationTitle+"”的保护…"
        rows["stop"]?.isEnabled = !model.busy && model.viewedBackgroundLoaded
        rows["quit"]?.isEnabled = !model.busy
        rows["web"]?.isHidden = !model.workbenchShowsWeb
        rows["web"]?.isEnabled = !model.busy && model.browserWebCanLaunch
        // Most recently opened projects of the viewed environment.
        let recent=Array(model.projects.filter{$0.lastOpened != nil && $0.isDirectoryAvailable}.sorted{($0.lastOpened ?? .distantPast)>($1.lastOpened ?? .distantPast)}.prefix(Self.recentSlots))
        recentPaths=recent.map(\.path)
        for index in 0..<Self.recentSlots {
            guard let row=rows["recent\(index)"] else{continue}
            if index<recent.count {
                let item=recent[index]
                row.title="打开 "+item.name+(item.preferredMode == .cli ? "（终端）":"（VSCode）")
                row.isHidden=false;row.isEnabled = !model.busy && model.configurationCanLaunch
            } else {row.isHidden=true}
        }
        if lastSymbol != status.symbol {
            statusItem?.button?.image=NSImage(systemSymbolName:status.symbol,accessibilityDescription:"CC Care") ?? NSImage(systemSymbolName:"shield.lefthalf.filled",accessibilityDescription:"CC Care")
            statusItem?.button?.image?.isTemplate=true;lastSymbol=status.symbol
        }
        statusItem?.button?.toolTip="CC Care · "+status.title
    }
    func menuWillOpen(_ menu:NSMenu) {refreshSnapshot();tracking=true;model?.refreshStatusNow()}
    func menuDidClose(_ menu:NSMenu) {tracking=false;scheduleRefresh()}
    private func show() {lifecycle?.showMainWindow();if let showAction {showAction()}}
    @objc private func openMain() {model?.page="工作台";show()}
    @objc private func openWeb() {guard let model,!model.busy else{return};show();model.openClaudeWeb()}
    @objc private func openRecent(_ sender:NSMenuItem) {
        guard let model,!model.busy,model.configurationCanLaunch,recentPaths.indices.contains(sender.tag) else{return}
        let path=recentPaths[sender.tag]
        guard let item=model.projects.first(where:{$0.path==path}),item.isDirectoryAvailable else{return}
        show();model.openProject(path,terminal:item.preferredMode == .cli)
    }
    @objc private func refreshStatus() {guard model?.busy==false else{return};model?.refreshStatusNow()}
    @objc private func startProtection() {guard let model,!model.busy,model.configurationCanLaunch else{return};model.requestEnvironmentUse()}
    @objc private func continueSetup() {show();model?.openSetupJourney()}
    @objc private func stopProtection() {guard let model,!model.busy,model.configured else{return};show();model.requestProtectionStop()}
    @objc private func hideMain() {lifecycle?.hideToMenuBar()}
    @objc private func openHelp() {model?.openHelp()}
    @objc private func quitApp() {guard model?.busy==false else{return};NSApp.terminate(nil)}
    func remove() {timer?.invalidate();timer=nil;subscription=nil;if let statusItem {NSStatusBar.system.removeStatusItem(statusItem)};statusItem=nil}
    var installed:Bool {statusItem != nil}
    var nativeMenuForVerification:NSMenu {menu}
    var snapshotRouteTitle:String {rows["route"]?.title ?? ""}
    var menuItemCount:Int {menu.items.count}
    // Test hooks exercise the same native actions and freeze/unfreeze behavior.
    func invokeOpenForVerification() {openMain()}
    func invokeHideForVerification() {hideMain()}
    func invokeStopForVerification() {stopProtection()}
}
