import SwiftUI

// Confirm a one-way desktop upgrade. The runtime checks session admission and resets native state.

struct BackendMigrationPlan:Equatable {
    struct Impact:Equatable,Identifiable {let id:Int;let kind:String;let detail:String}
    let environment:String, backend:String, configured:Bool
    let runtimeAvailable:Bool, imageReady:Bool, runtimeContext:String, runtimeReason:String, claudeVersion:String
    let vzSupported:Bool, vzAvailable:Bool, vzPrepared:Bool, vzNeedsRebuild:Bool, vzBaseImageReady:Bool
    let panelVersion:String?, panelReady:Bool
    let impacts:[Impact]
    let nativeAccount:String
    init?(_ v:[String:Any]) {
        guard let environment=v["environment"] as? String,let backend=v["backend"] as? String else{return nil}
        self.environment=environment;self.backend=backend;configured=v["configured"] as? Bool==true
        let r=v["runtime"] as? [String:Any] ?? [:]
        runtimeAvailable=r["available"] as? Bool==true;imageReady=r["imageReady"] as? Bool==true && (r["claudeBinaryReady"] as? Bool ?? true)
        runtimeContext=r["context"] as? String ?? "";runtimeReason=r["reason"] as? String ?? "";claudeVersion=r["claudeVersion"] as? String ?? ""
        let vz=v["vz"] as? [String:Any] ?? [:]
        vzSupported=vz["supported"] as? Bool==true
        vzAvailable=vz["available"] as? Bool==true
        vzPrepared=vz["prepared"] as? Bool==true
        vzNeedsRebuild=vz["needsRebuild"] as? Bool==true
        vzBaseImageReady=vz["baseImageReady"] as? Bool==true
        let p=v["panel"] as? [String:Any];panelVersion=p?["version"] as? String;panelReady=p?["ready"] as? Bool==true
        impacts=(v["impacts"] as? [[String:Any]] ?? []).enumerated().compactMap{i,item in (item["kind"] as? String).map{Impact(id:i,kind:$0,detail:item["detail"] as? String ?? "")}}
        let account=v["nativeAccount"] as? [String:Any]
        nativeAccount=(account?["state"] as? String)=="saved" ? (account?["maskedEmail"] as? String ?? ""):""
    }
    var runtimeTitle:String {
        if runtimeContext=="embedded-vz" {return "内置 Apple 虚拟机"}
        if runtimeContext=="orbstack" {return "OrbStack"}
        if runtimeContext=="desktop-linux" {return "Docker Desktop"}
        return vzSupported ? "内置 Apple 虚拟机":"隔离引擎"
    }
    /// Grouped, plain-language consequences for this environment's own settings and projects.
    var impactLines:[(icon:String,title:String,detail:String)] {
        var out:[(icon:String,title:String,detail:String)]=[]
        let mcp=impacts.filter{$0.kind=="mcp-stdio"}.map(\.detail)
        if !mcp.isEmpty {out.append(("puzzlepiece.extension","本机命令启动的 MCP 服务器："+mcp.joined(separator:"、"),"容器里没有 Node/npm 和 Mac 程序，用 npx 或本机路径启动的 MCP 服务器会启动失败。HTTP 类型的 MCP 不受影响。"))}
        if impacts.contains(where:{$0.kind=="mcp-unknown"}) {out.append(("questionmark.circle","没能读完 MCP 设置","有的设置文件读不了（格式或权限不对），升级后请在容器终端里用 /mcp 核对一次。"))}
        if let hooks=impacts.first(where:{$0.kind=="hooks"}) {out.append(("terminal","\(hooks.detail) 个命令类 hooks","hooks 在 Linux 容器里运行，写死 Mac 路径或调用 Mac 程序的会失败。"))}
        let home=impacts.filter{$0.kind=="home-folder"}.map(\.detail)
        if !home.isEmpty {out.append(("house","主目录本身作为项目："+home.joined(separator:"、"),"主目录不会挂进容器，从这里打开时里面看不到文件。请改从具体的项目文件夹打开。"))}
        let forbidden=impacts.filter{$0.kind=="forbidden-folder"}.map(\.detail)
        if !forbidden.isEmpty {out.append(("lock","不能挂进容器的文件夹："+forbidden.joined(separator:"、"),"系统、凭据或 CC Care 自己的文件夹不会挂进容器，这些项目在容器里打不开。"))}
        let ssh=impacts.filter{$0.kind=="ssh-remote"}.map(\.detail)
        if !ssh.isEmpty {out.append(("network","用 SSH 地址的 git 仓库："+ssh.joined(separator:"、"),"容器只能访问 HTTPS（443）网站，git push/pull 请改用 HTTPS 地址。"))}
        return out
    }
}

extension Controller {
    /// The workbench tag, the runtime page and the banner open this sheet; it reads a plan first.
    func openBackendMigration() {
        guard configured,!busy,!currentEnvironmentArchived,setupRun==nil else{return}
        backendMigrationPlan=nil;backendMigrationError="";backendMigrationRemoveLogin=true
        backendMigrationSheet=true
        readBackendMigrationPlan()
    }
    func readBackendMigrationPlan() {
        let selected=env
        let projects=workbenchProjectRecords.map(\.path)
        guard let bytes=try? JSONSerialization.data(withJSONObject:["env":selected,"projects":projects] as [String:Any]),let json=String(data:bytes,encoding:.utf8) else{return}
        backendMigrationReading=true
        readInBackground(["desktop","backend-migrate-plan",json],timeout:30) {text in
            guard self.env==selected else{return}
            self.backendMigrationReading=false
            guard let text,let data=text.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] else {self.backendMigrationError="没有读到这个环境的升级检查，请重试。";return}
            if let error=value["error"] as? String {self.backendMigrationError=error;return}
            guard let plan=BackendMigrationPlan(value),plan.environment==selected else {self.backendMigrationError="升级检查结果无法识别，请重试。";return}
            self.backendMigrationPlan=plan
        }
    }
    var backendMigrationBlocker:String? {
        guard let plan=backendMigrationPlan,plan.environment==env else {return backendMigrationReading ? "正在检查…":nil}
        if plan.backend=="container" {return "这个环境已经在隔离容器里运行。"}
        if !plan.runtimeAvailable {
            return plan.vzSupported && plan.vzAvailable
                ? "请先准备内置 Apple 虚拟机（全机一次），准备好后即可开始升级。"
                : "请先在「设置与帮助 › 隔离容器软件」准备内置 Apple 虚拟机，再点“重新检查”。"
        }
        if !plan.imageReady {return "还需要先准备隔离容器镜像（所有环境共用，只需一次）。"}
        if !dedicatedEngine && workbenchCanStop {return "这个环境使用外部 Clash，请先停止保护，再升级。"}
        return nil
    }
    /// The sheet's final button.
    func startBackendMigration() {
        guard backendMigrationBlocker==nil,let plan=backendMigrationPlan,plan.environment==env,!busy,setupRun==nil else{return}
        backendMigrationSheet=false
        backendMigrationFollowUps=(backendMigrationRemoveLogin ? ["login-remove"]:[])+["login"]
        guard dedicatedEngine else {
            // External Clash mode keeps step-by-step confirmation: change the backend, then prepare as usual.
            backendMigrationFollowUps=backendMigrationRemoveLogin ? ["login-remove"]:[];resultSummary="已改为隔离容器。请继续准备专用程序、写入 Clash 并重新加载，再在“账号与登录”里登录 Claude。"
            run(["desktop","strict-backend-set",backendSwitchJSON("container")]);return
        }
        let stop=workbenchCanStop
        setupRunSaveKind = .backend
        beginSetupRunRecord(stop:stop,save:true)
        if stop {setupRun = .stop;run(["guard","stop","--env",env])} else {applyBackendInRun()}
    }
    func backendSwitchJSON(_ backend:String)->String {
        (try? JSONSerialization.data(withJSONObject:["env":env,"backend":backend])).flatMap{String(data:$0,encoding:.utf8)} ?? ""
    }
    func applyBackendInRun() {
        setupRun = .save
        run(["desktop","strict-backend-set",backendSwitchJSON("container")])
    }
    var backendFollowUpsDue:Bool {!backendMigrationFollowUps.isEmpty && !busy && setupRun==nil && ((setupRunSaveKind == .backend && setupRunRecord?.environment==env && setupRunRecord?.finished==true) || (!dedicatedEngine && claudeBackend=="container"))}
    /// After the run finished: the optional follow-ups chosen in the sheet, one at a time.
    func continueBackendFollowUps() {
        guard backendFollowUpsDue else{return}
        let next=backendMigrationFollowUps.removeFirst()
        switch next {
        case "login-remove":run(["desktop","native-login-remove-plan",env])
        case "login":
            backendMigrationFollowUps=[]
            showToast("已升级到隔离容器。最后一步：在容器里登录 Claude",icon:"shippingbox.fill")
            requestAccountLoginTerminal()
        default:continueBackendFollowUps()
        }
    }
    /// Results of the follow-up commands. Returns true when it started the next command itself.
    @discardableResult func consumeBackendMigrationResult(_ args:[String],_ json:String)->Bool {
        guard args.first=="desktop",let action=args.dropFirst().first else{return false}
        if action=="native-login-remove-plan" {
            guard let data=json.data(using:.utf8),let plan=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any],plan["environment"] as? String==env else{return false}
            let items=plan["items"] as? [[String:Any]] ?? []
            guard items.contains(where:{$0["present"] as? Bool==true}) else {resultSummary="本机钥匙串里没有这个环境的旧登录条目。";continueBackendFollowUps();return true}
            guard let bytes=try? JSONSerialization.data(withJSONObject:["env":env,"plan":plan] as [String:Any]),let input=String(data:bytes,encoding:.utf8) else{return false}
            run(["desktop","native-login-remove-apply",input]);return true
        }
        if action=="native-login-remove-apply" {resultSummary="已删除这个环境在本机钥匙串里的旧 Claude Code 登录条目。";continueBackendFollowUps();return true}
        return false
    }
    // MARK: Legacy-mode banner

    private var legacyBannerKey:String {"legacyModeBannerSnooze."+env}
    var legacyBannerVisible:Bool {
        guard configured,!currentEnvironmentArchived,claudeBackend=="native",hasChecked else{return false}
        _ = legacyBannerRevision
        if let until=defaults.object(forKey:legacyBannerKey) as? Date,until>Date() {return false}
        return true
    }
    func snoozeLegacyBanner() {defaults.set(Date().addingTimeInterval(30*24*3600),forKey:legacyBannerKey);legacyBannerRevision += 1}
    /// Other configured environments that still run Claude on the Mac, for the sheet's batch hint.
    var otherLegacyEnvironments:[IndependentEnvironment] {environmentCatalog.filter{$0.environment != env && $0.configured && !$0.archived && $0.claudeBackend=="native"}}
}

struct LegacyModeBanner:View {
    @EnvironmentObject var m:Controller
    var body:some View {
        if m.legacyBannerVisible {
            CareBanner(title:"这个环境还在旧模式",detail:"Claude 直接在这台 Mac 上运行，只能用 Claude Code 2.1.321 及更早版本；新版在 Mac 上能读到真实主机名和网卡地址。升级后终端、Cindy 和 VSCode 面板都进这个环境自己的隔离容器，需要在容器里重新登录一次。",tone:.attention) {
                Button("30 天内不再提示"){m.snoozeLegacyBanner()}.buttonStyle(.careQuiet)
                Button("升级到隔离容器…"){m.openBackendMigration()}.buttonStyle(.carePrimary).disabled(m.busy)
            }
        }
    }
}

struct BackendMigrationSheet:View {
    @EnvironmentObject var m:Controller
    var openEnvironment:(String)->Void
    var body:some View {
        CareSheet(title:"把“"+m.configurationTitle+"”升级到隔离容器",lead:"升级后这个环境的终端、Cindy 和专用 VSCode 面板都在它自己的 Linux 隔离容器里运行 Claude，只能经过这个环境的后台保护联网。节点、出口、项目和对话记录都保留。",width:600) {
            ScrollView {
                VStack(alignment:.leading,spacing:14) {
                    if !m.backendMigrationError.isEmpty {CareBanner("没有完成升级检查",detail:m.backendMigrationError,tone:.danger)}
                    if let plan=m.backendMigrationPlan,plan.environment==m.env {
                        CareGroup(title:"准备情况",trailing:{Button("重新检查"){m.readBackendMigrationPlan()}.disabled(m.backendMigrationReading)}) {
                            CareStatusRow("隔离引擎",plan.runtimeAvailable ? plan.runtimeTitle+" 已就绪":(plan.vzSupported && plan.vzAvailable ? (plan.vzNeedsRebuild ? "内置 Apple 虚拟机需要更新（约 2 分钟）":plan.vzBaseImageReady ? "Debian 13 镜像已就绪，点击初始化内置虚拟机":"需要准备内置 Apple 虚拟机（首次下载约 230 MB，全机一次）"):(plan.runtimeReason.isEmpty ? "内置 Apple 虚拟机尚未准备":plan.runtimeReason)),ready:plan.runtimeAvailable,unknown:false) {
                                if !plan.runtimeAvailable && plan.vzSupported && plan.vzAvailable {
                                    Button(plan.vzNeedsRebuild ? "更新内置虚拟机…":"准备内置虚拟机…"){m.backendMigrationSheet=false;m.prepareEmbeddedVZ()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                                }
                            }
                            CareDivider()
                            CareStatusRow("隔离容器镜像与程序",plan.imageReady ? "已准备 · Claude Code "+plan.claudeVersion+"（Linux）":"还没有准备好（镜像和 Linux 版 Claude，约 200 MB，所有环境共用）",ready:plan.imageReady,unknown:false) {
                                if plan.runtimeAvailable && !plan.imageReady {Button("准备程序与镜像…"){m.backendMigrationSheet=false;m.prepareStrictImage()}.buttonStyle(.carePrimarySmall).disabled(m.busy)}
                            }
                            if !m.strictBuildProgress.isEmpty && m.busy {
                                CareDivider()
                                CareDownloadProgressBar(title:m.strictBuildProgress,fraction:m.strictBuildFraction,active:m.busy)
                                    .padding(.horizontal,CareMetrics.rowInset).padding(.vertical,10)
                            }
                            if let version=plan.panelVersion {
                                CareDivider()
                                CareStatusRow("VSCode 面板",plan.panelReady ? version+" 已下载，升级时一并换上":"新版面板 "+version+" 还没下载；不影响升级，之后可在“Claude Code 版本”下载",ready:plan.panelReady,unknown:false)
                            }
                        }
                        CareGroup(title:"会依次自动完成") {
                            CareSteps(steps:(m.workbenchCanStop ? [("停止保护","停止这个环境的后台保护，再确认所有会话都已退出")]:[])+[
                                ("改为隔离容器","之后新打开的终端、Cindy 和 VSCode 面板都进容器"),
                                ("准备专用程序","专用 VSCode 面板和 Firefox"),
                                ("写入后台设置并启动保护","检查实际出口和选的一致"),
                                ("在容器里登录 Claude","最后打开登录终端，授权页在这个环境的专用 Firefox 里打开")])
                        }
                        let lines=plan.impactLines
                        if !lines.isEmpty {
                            CareGroup(title:"升级后需要留意",detail:"只读取了设置名称和项目地址，没有读取密钥") {
                                ForEach(Array(lines.enumerated()),id:\.offset) {i,line in
                                    if i>0 {CareDivider()}
                                    CareItemRow(icon:line.icon,title:line.title,detail:line.detail,tone:.attention)
                                }
                            }
                        }
                        CareGroup(title:"登录与旧数据") {
                            CareText("登录不会迁移：容器里的 Claude 显示为 Linux，登录保存在这个环境资料目录的 .credentials.json，不用 Mac 钥匙串。"+(plan.nativeAccount.isEmpty ? "":"之前在本机登录的是 "+plan.nativeAccount+"，在容器里可以登录同一个账号。"))
                            CareText("升级会在新数据卷上生成新的 Linux 设备身份，归档旧客户端状态并清除当前容器可见的旧登录。保留项目和对话记录。如果存在此环境的旧容器数据卷，升级时会清理。")
                            CareDivider()
                            Toggle(isOn:$m.backendMigrationRemoveLogin) {
                                VStack(alignment:.leading,spacing:2) {
                                    Text("升级后删除本机钥匙串里的旧登录条目").font(.callout)
                                    Text("只删除这个环境自己的两个条目，不读取其中内容，也不备份。").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                                }
                            }.toggleStyle(.checkbox).padding(.horizontal,CareMetrics.rowInset).padding(.vertical,6)
                        }
                        let others=m.otherLegacyEnvironments
                        if !others.isEmpty {
                            CareGroup(title:"其他还在旧模式的环境",detail:"每个环境单独升级、单独登录，避免几个账号同时断开") {
                                ForEach(Array(others.enumerated()),id:\.element.id) {i,item in
                                    if i>0 {CareDivider()}
                                    CareItemRow(icon:"desktopcomputer",title:item.label,detail:item.savedAccount.isEmpty ? "":"记录的账号："+item.savedAccount) {
                                        Button("切换过去"){m.backendMigrationSheet=false;openEnvironment(item.environment)}.disabled(m.busy)
                                    }
                                }
                            }
                        }
                        CareText("升级前请结束这个环境所有 Claude 命令行和 Cindy 任务（包括正在运行的定时任务），退出专用 VSCode 和 Firefox。")
                    } else if m.backendMigrationError.isEmpty {
                        HStack(spacing:10){ProgressView().controlSize(.small);Text("正在检查这个环境…").font(.callout).foregroundStyle(.secondary)}.padding(.vertical,20)
                    }
                }
            }.frame(maxHeight:520)
        } footer: {
            Button("取消"){m.backendMigrationSheet=false}.buttonStyle(.careQuiet).keyboardShortcut(.cancelAction)
            Spacer()
            if let blocker=m.backendMigrationBlocker {Text(blocker).font(.caption).foregroundStyle(.secondary).lineLimit(2).frame(maxWidth:260,alignment:.trailing)}
            Button("开始升级"){m.startBackendMigration()}.buttonStyle(.carePrimary).keyboardShortcut(.defaultAction).disabled(m.backendMigrationBlocker != nil || m.busy)
        }
    }
}

/// First setup of a container environment: the built-in Apple VM and Linux Claude are part of the
/// setup page, and logging in inside the container is its last step.
struct FirstSetupContainerCard:View {
    @EnvironmentObject var m:Controller
    let finished:Bool
    var body:some View {
        if m.isContainerBackend {
            let s=m.strictStatus
            let vz=s?.vz ?? .empty
            let usingVZ = s?.context == "embedded-vz"
            let boundToLegacy = s.map{!$0.context.isEmpty && $0.context != "embedded-vz"} ?? false
            let legacyHasUnverifiedSessions = s?.available != true && boundToLegacy && (s?.sessionCount ?? 0) > 0
            let canMigrateToReadyVZ = s?.available != true && boundToLegacy && (s?.sessionCount ?? 0) == 0 && vz.supported && vz.migrationReady
            let engineReady = s?.available == true && (!usingVZ || !vz.needsRebuild)
            let engineStepTitle = (s?.available == true && !usingVZ) ? s!.runtimeTitle : "内置虚拟机"
            let engineStepDetail:String = {
                guard let s else {return ""}
                if !s.available {return legacyHasUnverifiedSessions ? "需先核对旧会话":canMigrateToReadyVZ ? "内置虚拟机已就绪":vz.prepared && !vz.migrationReady ? "镜像待核对":"约 230 MB"}
                if usingVZ {return vz.needsRebuild ? "有组件更新":"内置 Apple 虚拟机"}
                return "当前使用 \(s.runtimeTitle)"
            }()
            if !finished || s?.containerReady != true || (usingVZ && vz.needsRebuild) {
                CareGroup(title:"隔离容器引擎（全机准备一次）",detail:usingVZ || s?.available != true ? "内置 Apple 虚拟机 · 不用另装第三方容器软件":"当前使用 \(s?.runtimeTitle ?? "容器引擎")",trailing:{Button("重新检查"){m.refreshStrictStatusInBackground(force:true)}.disabled(m.busy || m.strictChecking)}) {
                    CareStepTrack(steps:[
                        .init(id:"vz",title:engineStepTitle,done:engineReady,detail:engineStepDetail),
                        .init(id:"img",title:"系统镜像",done:s?.imageReady==true,detail:s?.imageReady==true ? "已核对":"随虚拟机就绪"),
                        .init(id:"cli",title:"Linux 版 Claude",done:s?.claudeBinaryReady==true,detail:s?.claudeBinaryReady==true ? s!.claudeVersion:"约 200 MB")
                    ],running:m.busy && !m.strictBuildProgress.isEmpty)
                    CareDivider()
                    if s == nil {
                        CareStatusRow("隔离引擎",m.strictChecking ? "正在检查内置 Apple 虚拟机…":"尚未检查",ready:false,unknown:true) {
                            Button("检查状态"){m.refreshStrictStatusInBackground(force:true)}.buttonStyle(.carePrimarySmall).disabled(m.busy || m.strictChecking)
                        }
                    } else if let s,legacyHasUnverifiedSessions {
                        CareStatusRow(
                            s.runtimeTitle+"未运行",
                            "这个环境在 \(s.runtimeTitle) 里仍有未核对的旧会话记录，请先打开 \(s.runtimeTitle) 核对或停止遗留容器，再点“重新检查”。",
                            ready:false,
                            unknown:false
                        ) {
                            Button("重新检查"){m.refreshStrictStatusInBackground(force:true)}.buttonStyle(.carePrimarySmall).disabled(m.busy || m.strictChecking)
                        }
                    } else if let s,canMigrateToReadyVZ {
                        CareStatusRow(
                            s.runtimeTitle+"未运行",
                            "内置 Apple 虚拟机已就绪，可直接一键切换到内置虚拟机（保留宿主机设备身份与登录），或手动打开 \(s.runtimeTitle) 后重试。",
                            ready:false,
                            unknown:false
                        ) {
                            Button("切换到内置虚拟机…"){m.migrateEnvToEmbeddedVZ()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                        }
                    } else if let s,!engineReady {
                        CareStatusRow(
                            "内置虚拟机",
                            vz.supported && vz.available
                                ? (vz.needsRebuild ? "组件有更新，约 2 分钟，保留设备身份与登录":(vz.prepared && !vz.migrationReady && !vz.migrationReason.isEmpty) ? vz.migrationReason:vz.baseImageReady ? "Debian 13 镜像已就绪，点击即可初始化":"尚未准备（下载官方 Debian 13 镜像约 230 MB，支持断点续传）")
                                : (s.reason.isEmpty ? "当前 Mac 暂不支持内置 Apple 虚拟机":s.reason),
                            ready:false,
                            unknown:false
                        ) {
                            if vz.supported && vz.available {
                                HStack(spacing:6) {
                                    Button("导入镜像…"){m.importEmbeddedVZImage()}.buttonStyle(.careQuietSmall).disabled(m.busy)
                                    Button(vz.needsRebuild ? "更新内置虚拟机…":"准备内置虚拟机…"){m.prepareEmbeddedVZ()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                                }
                            }
                        }
                    } else if let s,!s.containerReady {
                        CareStatusRow(
                            "Linux 版 Claude",
                            s.imageReady
                                ? "系统镜像已就绪，还缺 Linux 版 Claude 程序（约 200 MB）"
                                : "还需要核对隔离系统镜像与 Linux 版 Claude 程序",
                            ready:false,
                            unknown:false
                        ) {
                            HStack(spacing:6) {
                                if s.imageReady && !s.claudeBinaryReady {
                                    Button("从文件导入…"){m.importContainerClaude()}.buttonStyle(.careQuietSmall).disabled(m.busy)
                                }
                                Button(s.imageReady ? "下载程序…":"准备镜像与程序…"){m.prepareStrictImage()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                            }
                        }
                    } else if let s {
                        CareStatusRow("已就绪",s.runtimeTitle+" · Claude Code "+s.claudeVersion+"（Linux）",ready:true,unknown:false)
                    }
                    if !m.strictBuildProgress.isEmpty {
                        CareDivider()
                        CareDownloadProgressBar(title:m.strictBuildProgress,fraction:m.strictBuildFraction,active:m.busy)
                            .padding(.horizontal,CareMetrics.rowInset).padding(.vertical,10)
                    }
                    CareText("内置虚拟机与 Linux 版 Claude 在所有环境间共用，只需准备一次；准备好前可以照常继续下面的节点和保护设置。")
                }.onAppear {if m.strictStatus==nil {m.refreshStrictStatusInBackground(force:true)}}
            }
            if finished,s?.containerReady==true,m.currentAccountStatus?.maskedEmail.isEmpty != false {
                CareBanner(title:"最后一步：在隔离容器里登录 Claude",detail:"登录保存在这个环境资料目录的 .credentials.json，终端、Cindy、Orca 和 VSCode 面板共用。授权页只在这个环境的专用 Firefox 打开。",tone:.active) {
                    Button("登录 Claude…",systemImage:"terminal"){m.requestAccountLoginTerminal()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                }
            }
        }
    }
}
