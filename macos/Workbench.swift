import SwiftUI
import AppKit

/// Interactive live topology bar shared by Workbench and ConnectionPage.
/// Renders real probing / verified / circuit-broken states and turns every hop
/// into a contextual diagnostic popover with direct fixes.
struct LiveRouteBar:View {
    @EnvironmentObject var m:Controller
    let now:Date
    let onNavigateConnection:()->Void
    let onOpenNodeChange:(RouteSlot)->Void
    let onOpenInterface:()->Void
    let onOpenClaude:()->Void
    @State private var selectedHop:Int? = nil

    private var transit:TransitSelection? {m.dedicatedEngine ? m.connectionBaseline.transit:nil}
    private var hops:[String] {
        let exit=m.savedNode.isEmpty ? "尚未读取节点":m.savedNode+(m.savedCountry.isEmpty ? "":" · "+m.savedCountry.uppercased())
        let local=m.dedicatedEngine && !m.connectionBaseline.interfaceName.isEmpty ? "本机 · "+m.connectionBaseline.interfaceName:"本机"
        let transitLabel:String? = transit.map { t in
            if t.isPool,let live=m.activeTransit,!live.isEmpty {return live+"（池 \(m.transitPoolTotal>0 ? m.transitPoolTotal:t.poolCount)）"}
            return t.name
        }
        // Same hop count either way: blocked-hop indices from routeState must keep their meaning.
        return [local]+(transitLabel.map{[$0]} ?? [])+[exit,m.isContainerBackend ? "Claude · 隔离容器":"Claude"]
    }
    private var exitIndex:Int {transit==nil ? 1:2}

    var body:some View {
        let state=m.routeState(now,hasTransit:transit != nil)
        CareRouteLine(hops:hops,state:state,emphasis:exitIndex) {hop in
            selectedHop=hop
        }
        .popover(isPresented:Binding(get:{selectedHop != nil},set:{if !$0 {selectedHop=nil}}),arrowEdge:.bottom) {
            if let hop=selectedHop {
                hopPopover(hop:hop,state:state)
            }
        }
    }

    @ViewBuilder private func hopPopover(hop:Int,state:CareRouteState)->some View {
        let isBlockedHop:Bool = {if case .blocked(let f)=state {return f==hop};return false}()
        VStack(alignment:.leading,spacing:12) {
            if hop == 0 {
                // 本机 / 出口网卡
                HStack(spacing:8) {
                    Image(systemName:isBlockedHop ? "wifi.exclamationmark":"network").foregroundStyle(isBlockedHop ? CareTone.danger.color:Color.careAccent)
                    Text("本机出口网卡").font(.headline)
                }
                Text(m.dedicatedEngine ? "当前绑定接口："+(m.connectionBaseline.interfaceName.isEmpty ? "尚未读取":m.connectionBaseline.interfaceName):"当前使用外部 Clash 兼容模式（"+m.proxyClientTitle+"）").font(.callout)
                if !m.privateNetworkReason.isEmpty {
                    Text(m.privateNetworkReason).font(.caption).foregroundStyle(m.privateNetworkKind=="ready" ? .secondary:CareTone.danger.color).fixedSize(horizontal:false,vertical:true)
                } else {
                    Text("内置代理只绑定这张物理网卡，不改系统代理、TUN 或日常上网。").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                }
                Divider()
                HStack(spacing:8) {
                    if m.dedicatedEngine {
                        Button("查看来源与网卡"){selectedHop=nil;onOpenInterface()}.buttonStyle(.carePrimary)
                    } else {
                        Button("查看连接与保护"){selectedHop=nil;onNavigateConnection()}.buttonStyle(.carePrimary)
                    }
                    Spacer(minLength:0)
                }
            } else if transit != nil && hop == 1 {
                // 中转节点
                HStack(spacing:8) {
                    Image(systemName:isBlockedHop ? "exclamationmark.triangle.fill":"arrow.triangle.swap").foregroundStyle(isBlockedHop ? CareTone.danger.color:Color.careAccent)
                    Text(transit?.isPool == true ? "两跳中转池":"两跳中转节点").font(.headline)
                }
                Text(transit?.name ?? "").font(.callout.weight(.semibold))
                if let live=m.activeTransit,!live.isEmpty {
                    let total = m.transitPoolTotal > 0 ? m.transitPoolTotal : (transit?.poolCount ?? 1)
                    let strat = (m.transitPoolStrategyLive ?? transit?.strategy) == "url-test" ? "最低延迟":"断线顺延"
                    Text(transit?.isPool == true ? "当前生效中转：\(live)（共 \(total) 个候选 · \(strat)）":"当前生效中转：\(live)").font(.caption.weight(.medium)).foregroundStyle(Color.careAccent)
                }
                if let badge=m.transitHealth?.summaryBadge {
                    Text("实测："+badge).font(.caption).foregroundStyle(m.transitHealth?.hasIssue == true ? Color.orange:.secondary)
                }
                Text(isBlockedHop ? m.statusFailureDetail():(m.transitHealth?.reason ?? (transit?.isPool == true ? "第一跳在中转池内自动切换，最终出口节点与 IP 始终固定；全部中转不可用时直接阻断，绝不直连回退。":"第一跳固定走这个中转，再把流量送到你的最终出口节点；断线时不会自动换出口。"))).font(.caption).foregroundStyle(isBlockedHop ? CareTone.danger.color:.secondary).fixedSize(horizontal:false,vertical:true)
                Divider()
                HStack(spacing:8) {
                    Button("刷新中转入口…"){selectedHop=nil;m.requestTransitRefresh()}.buttonStyle(.carePrimary).disabled(!m.canRequestTransitRefresh)
                    Button("更换中转节点"){selectedHop=nil;onOpenNodeChange(.transit)}.buttonStyle(.careQuiet).disabled(m.busy || m.setupRun != nil)
                    if m.protectionCanStart {Button("重新检查连接"){selectedHop=nil;m.run(["desktop","ready",m.env])}.buttonStyle(.careQuiet).disabled(m.busy)}
                    Spacer(minLength:0)
                }
            } else if hop == exitIndex {
                // 最终出口节点
                let summary=m.protectionSummary(now)
                HStack(spacing:8) {
                    Image(systemName:isBlockedHop ? "exclamationmark.shield.fill":summary.passed ? "checkmark.shield.fill":"shield").foregroundStyle(isBlockedHop ? CareTone.danger.color:summary.passed ? Color.careAccent:.secondary)
                    Text("最终出口节点").font(.headline)
                }
                VStack(alignment:.leading,spacing:4) {
                    Text((m.savedNode.isEmpty ? "尚未读取":m.savedNode)+(m.savedCountry.isEmpty ? "":" · 预期 "+m.savedCountry.uppercased())).font(.callout.weight(.semibold))
                    if let r=m.regionReport {
                        let details=[r.ipMasked,r.timezone].compactMap{$0}.joined(separator:" · ")
                        if !details.isEmpty {Text("实测出口："+details).font(.caption).foregroundStyle(.secondary)}
                    }
                    if let profile=m.exitProfile,profile.recorded {
                        Text("出口网络："+profile.summary).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                    }
                    if let at=m.guardCheckedAt {
                        Text("最近检查："+at.formatted(date:.omitted,time:.standard)).font(.caption).foregroundStyle(.tertiary)
                    }
                }
                if isBlockedHop {
                    Text(summary.detail).font(.caption).foregroundStyle(CareTone.danger.color).fixedSize(horizontal:false,vertical:true)
                }
                Divider()
                CareFlow(spacing:8) {
                    if let _=m.nodeCertificateFailure {
                        Button("证书诊断…"){selectedHop=nil;m.request(["desktop","tls-diagnose",m.env])}.buttonStyle(.careQuiet).disabled(m.busy)
                        Button("信任此节点…"){selectedHop=nil;m.request(["desktop","node-certificate-trust",m.env])}.buttonStyle(.carePrimary).disabled(m.busy)
                    } else {
                        if m.protectionCanStart {
                            Button(m.backgroundRunning==true ? "重新检查连接":"启动保护"){selectedHop=nil;m.run(m.backgroundRunning==true ? ["guard","check","--env",m.env]:["desktop","ready",m.env])}.buttonStyle(.carePrimary).disabled(m.busy)
                        }
                        Button("更换出口节点"){selectedHop=nil;onOpenNodeChange(.exit)}.buttonStyle(.careQuiet).disabled(m.busy || m.setupRun != nil)
                        Button("全部检查与详情"){selectedHop=nil;onNavigateConnection()}.buttonStyle(.careQuiet)
                    }
                }
            } else {
                // Claude
                HStack(spacing:8) {
                    Image(systemName:"macwindow").foregroundStyle(Color.careAccent)
                    Text("Claude 与专用浏览器").font(.headline)
                }
                VStack(alignment:.leading,spacing:4) {
                    if m.isContainerBackend {
                        let r=m.strictReadiness
                        HStack(spacing:6) {
                            Image(systemName:r.tone == .good || r.tone == .active ? "checkmark.shield.fill":"exclamationmark.shield").foregroundStyle(r.tone.color)
                            Text(r.title).font(.callout.weight(.semibold))
                        }
                        if let hb=m.strictStatus?.hostBridge {Text("本机能力："+hb.tier.title).font(.caption).foregroundStyle(.secondary)}
                    }
                    Text("本地账号："+m.accountDisplay).font(.callout)
                    Text("专用插件："+m.vscodeState).font(.caption).foregroundStyle(.secondary)
                    Text("专用 Firefox："+m.browserState).font(.caption).foregroundStyle(.secondary)
                }
                Divider()
                HStack(spacing:8) {
                    Button("查看 Claude 与账号"){selectedHop=nil;onOpenClaude()}.buttonStyle(.carePrimary)
                    Spacer(minLength:0)
                }
            }
        }.padding(16).frame(width:340,alignment:.leading)
    }
}

private struct WhatItMeansButton:View {
    @State private var shown=false
    var body:some View {
        Button("这代表什么？"){shown.toggle()}.buttonStyle(.plain).foregroundStyle(.careAccent).font(.caption)
            .popover(isPresented:$shown,arrowEdge:.bottom) {
                VStack(alignment:.leading,spacing:10) {
                    Text("「保护中」只说明：经过 CC Care 的 Claude 连接，最近一次连接检查通过，节点和国家与设置一致。").fixedSize(horizontal:false,vertical:true)
                    Text("不说明：账号在服务器端仍有效、整台 Mac 的流量都受保护、网页版已经登录。").foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                }.font(.callout).padding(16).frame(width:320,alignment:.leading)
            }
    }
}

enum WorkbenchShortcut: String, CaseIterable, Identifiable {
    case terminal, web, orca, ultraMate, cindy

    var id: String { rawValue }
    var title: String {
        switch self {
        case .terminal: return "终端 CLI"
        case .web: return "Claude 网页版"
        case .orca: return "Orca"
        case .ultraMate: return "UltraMate"
        case .cindy: return "Cindy"
        }
    }

    static func available(container: Bool) -> [Self] {
        container ? allCases : [.terminal, .web]
    }
}

struct WorkbenchShortcutSettings: View {
    @EnvironmentObject private var m: Controller
    let shortcuts: [WorkbenchShortcut]
    let setVisible: (WorkbenchShortcut, Bool) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("管理快捷入口").font(.headline)
            Text("显示偏好适用于这台 Mac 上的所有环境。")
                .font(.caption).foregroundStyle(.secondary)
            ForEach(shortcuts) { shortcut in
                Toggle(shortcut.title, isOn: Binding(
                    get: { m.isWorkbenchShortcutVisible(shortcut) },
                    set: { setVisible(shortcut, $0) }
                ))
                .toggleStyle(.checkbox)
            }
            Divider()
            Button("恢复全部", systemImage: "arrow.counterclockwise") { m.restoreWorkbenchShortcuts() }
                .buttonStyle(.careQuietSmall)
                .disabled(shortcuts.allSatisfy { m.isWorkbenchShortcutVisible($0) })
        }
        .padding(16)
        .frame(width: 268, alignment: .leading)
    }
}

extension MainView {
    var home:some View {
        VStack(alignment:.leading,spacing:20) {
            if m.currentEnvironmentArchived && !m.configured {CareBanner(title:"这个环境已归档",detail:"资料仍保留。恢复后再继续使用。",tone:.active,actions:{Button("恢复“"+m.configurationTitle+"”…"){m.request(["desktop","environment-restore",m.env])}})}
            if !m.configured {firstUseCard} else {
                workbenchStatusCard
                TransitHealthBanner(onOpenNodeChange:{openRouteEditor(.transit)}).environmentObject(m)
                appRoutingNote
                ForEach(m.proxyCertificateWarnings,id:\.self){warning in CareBanner(warning,tone:.attention)}
                if m.browserProtectionNeedsRecheck {browserRecoveryCard}
                LegacyModeBanner().environmentObject(m)
                workbenchTodos
                if !m.currentEnvironmentArchived {workbenchClients}
                workbenchProjects
                    .onAppear {
                        m.refreshStrictStatusInBackground()
                        if m.isContainerBackend {m.refreshOrcaStatusInBackground()}
                        m.refreshAppRoutingInBackground()
                        m.refreshTransitHealthInBackground()
                        m.refreshDueSubscriptionsInBackground()
                    }
                    .onChange(of:m.env){_,_ in
                        m.refreshStrictStatusInBackground(force:true)
                        if m.isContainerBackend {m.refreshOrcaStatusInBackground(force:true)}
                        m.refreshTransitHealthInBackground()
                        m.refreshDueSubscriptionsInBackground()
                    }
            }
        }
    }
    /// Only shown once another tool uses this environment's exit; Claude-only users never see it.
    @ViewBuilder var appRoutingNote:some View {
        if let s=m.appRouting,case let tools=s.tools(for:m.env),!tools.isEmpty {
            Button {jump(.settings,tab:"其他 AI 工具")} label: {
                HStack(spacing:6) {
                    Image(systemName:"arrow.triangle.branch").font(.caption)
                    Text(tools.joined(separator:"、")+" 也在用这个出口"+(s.covered ? "":" · 需要处理")).font(.caption)
                    Image(systemName:"chevron.right").font(.caption2)
                }.foregroundStyle(s.covered ? Color.secondary:CareTone.attention.color)
            }.buttonStyle(.plain).help("由日常 Clash 按程序转给这个环境的后台保护。停止保护时它们也会断网。")
        }
    }
    func perform(_ action:CareStatusAction) {
        switch action {
        case .continueSetup:m.openSetupJourney()
        case .enable:m.requestEnvironmentUse()
        case .reviewBackgroundUpdate:if m.dedicatedEngine {m.request(["desktop-update"])} else {m.reviewBackgroundUpdate()}
        case .reprepareAndStart:if m.dedicatedEngine {m.request(["desktop-setup"])} else {m.openSetupJourney()}
        case .reviewChanges:
            // A node change is edited and saved on its own page; other drafts keep the review flow.
            if m.dedicatedEngine && m.privateConnectionNeedsSave && !m.pluginUpdatePending {jump(.connection,tab:"更换节点")} else {m.openChangeFlow();m.previewChanges()}
        case .viewProtection:navigate(.connection)
        case .restore:m.request(["desktop","environment-restore",m.env])
        case .recheckBrowser:m.requestBrowserProtectionRecheck()
        case .recheckGuard:m.run(["guard","check","--env",m.env])
        }
    }
    var workbenchStatusCard:some View {
        CareNow {now in
            let base=m.workbenchStatus(now),run=m.visibleSetupRun
            // A confirmed run takes over the card: it opens into the checklist where it was started.
            let s=run.map{r in WorkbenchStatus(tone:r.finished ? .good:m.setupRun != nil ? .active:.danger,pill:base.pill,title:setupRunHeadline,detail:r.finished ? "实际出口已检查，可以打开项目。":m.setupRun != nil ? "每一步完成后自动继续。专用窗口没退出或出错时会停下，不会替你关闭窗口。":"已完成的步骤会保留。处理标出的问题后，从这一步继续。")} ?? base
            let color=toneColor(s.tone)
            VStack(alignment:.leading,spacing:18) {
                let heading = HStack(alignment:.center,spacing:16) {
                    CareOrb(tone:s.tone,size:46)
                    VStack(alignment:.leading,spacing:4) {
                        Text(s.title).font(.system(size:22,weight:.semibold)).tracking(-0.2).foregroundStyle(s.tone == .neutral ? Color.careInk:color).fixedSize(horizontal:false,vertical:true)
                            .contentTransition(.opacity)
                        Text(s.detail).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                    }
                }
                let actions = CareFlow(spacing:8) {
                    if run != nil {
                        if m.setupRun != nil {Button(m.busy ? (m.cancellable ? "停止":"本步完成后停止"):"不再自动继续"){if m.busy {m.cancel()} else {m.setupRun=nil}}.buttonStyle(.careQuiet)}
                        else {Button(run?.finished==true ? "完成":"收起"){withAnimation(CareMotion.snappy){m.dismissSetupRun()}}.buttonStyle(.careQuiet)}
                    } else if let act=s.action {Button(s.actionTitle){perform(act)}.buttonStyle(.carePrimary).disabled(m.busy && act != .continueSetup)}
                    if m.workbenchShowsWeb && run==nil {
                        Button{m.openClaudeWeb()}label:{Label("Claude 网页版",systemImage:"globe")}.buttonStyle(.careQuiet)
                            .disabled(!m.browserWebCanLaunch || m.busy).help(m.browserWebCanLaunch ? "":m.browserWebBlockReason)
                    }
                    if m.workbenchCanStop && !stopConfirm && run==nil {
                        Button{withAnimation(CareMotion.snappy){stopConfirm=true}}label:{Label{Text("停止保护…")}icon:{Image(systemName:"stop.fill").foregroundStyle(.red)}}.buttonStyle(.careQuiet)
                    }
                }
                ViewThatFits(in:.horizontal) {
                    HStack(spacing:16) {
                        heading.frame(minWidth:280,idealWidth:320,alignment:.leading)
                        Spacer(minLength:0)
                        actions.fixedSize(horizontal:true,vertical:false)
                    }
                    VStack(alignment:.leading,spacing:12) {heading;actions}
                        .frame(maxWidth:.infinity,alignment:.leading)
                }
                if stopConfirm && m.workbenchCanStop {
                    VStack(alignment:.leading,spacing:12) {
                        Text("停止「\(m.configurationTitle)」的保护？").font(.callout.weight(.bold))
                        Text("已打开的 VSCode、终端和网页版里的 Claude 会断开。账号、节点和工作资料都保留；不会恢复系统 DNS/IPv6。").font(.callout).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                        HStack(spacing:10) {
                            Button("取消"){withAnimation(CareMotion.snappy){stopConfirm=false}}.buttonStyle(.careQuiet)
                            Button("确认停止"){stopConfirm=false;m.confirmProtectionStop()}.buttonStyle(.careDanger).disabled(m.busy)
                        }
                    }.padding(16).frame(maxWidth:.infinity,alignment:.leading)
                        .background(Color.black.opacity(0.025),in:RoundedRectangle(cornerRadius:12,style:.continuous))
                        .overlay(RoundedRectangle(cornerRadius:12,style:.continuous).strokeBorder(Color.careHairline,lineWidth:1))
                        .transition(.opacity.combined(with:.offset(y:-6)))
                }
                if let run {
                    CareChecklist(items:setupRunItems(run),activeProgress:m.pluginInstallFraction) {item in setupRunFix(run,item)}
                        .transition(.opacity.combined(with:.offset(y:-8)))
                        .task(id:run.finished) {
                            // A finished run folds back into the route line after a moment; hovering pauses auto-fold.
                            guard run.finished else{return}
                            try? await Task.sleep(for:.seconds(3.5))
                            while statusCardHover {
                                try? await Task.sleep(for:.milliseconds(400))
                                if Task.isCancelled {return}
                            }
                            withAnimation(CareMotion.gentle) {m.dismissSetupRun()}
                        }
                }
                Rectangle().fill(Color.careHairline).frame(height:1)
                ViewThatFits(in:.horizontal) {
                    HStack(spacing:10){workbenchRoute(now:now);Spacer(minLength:12);workbenchFacts.fixedSize(horizontal:true,vertical:false)}
                    VStack(alignment:.leading,spacing:10){workbenchRoute(now:now);workbenchFacts}
                }
            }.padding(22).frame(maxWidth:.infinity,alignment:.leading)
                .onHover{statusCardHover=$0}
                .careAnimation(CareMotion.gentle,value:run==nil)
                .background(alignment:.topLeading){
                    // One soft wash in the status colour; neutral states stay plain white.
                    RadialGradient(colors:[color.opacity(s.tone == .neutral ? 0:0.09),color.opacity(0)],center:.topLeading,startRadius:0,endRadius:340)
                        .clipShape(RoundedRectangle(cornerRadius:14,style:.continuous)).careAnimation(CareMotion.gentle,value:s.tone)
                }
                .careSurface(radius:14,lifted:true)
        }.onChange(of:m.env){_,_ in stopConfirm=false}
    }
    /// The saved route as one interactive line; clicking any hop opens its diagnostic popover.
    func workbenchRoute(now:Date)->some View {
        LiveRouteBar(
            now:now,
            onNavigateConnection:{navigate(.connection)},
            onOpenNodeChange:{openRouteEditor($0)},
            onOpenInterface:{jump(.connection,tab:"来源与网卡")},
            onOpenClaude:{navigate(.claude)}
        ).environmentObject(m)
    }
    var workbenchFacts:some View {
        CareFlow(spacing:8) {
            if m.isContainerBackend {
                let tierTitle = m.strictStatus?.hostBridge.tier.title ?? "混合增强"
                statusChip("隔离容器 · "+tierTitle){openRuntimeSettings()}
                statusChip("账号 · "+m.accountDisplay){m.openAccountManagement()}
                if m.vscodeReady {
                    statusChip("VSCode 面板 · 已就绪"){jump(.claude,tab:"插件与设备保护")}
                } else {
                    statusChip("用量 /usage · "+(m.nonessentialAllowed ? "已放行":"已保护")){m.openAccountManagement()}
                }
            } else {
                statusChip("运行 · 旧模式（本机）"){openRuntimeSettings()}
                statusChip("账号 · "+m.accountDisplay){m.openAccountManagement()}
                statusChip("插件 · "+m.vscodeState){jump(.claude,tab:"插件与设备保护")}
            }
            WhatItMeansButton()
        }
    }
    /// A native environment runs Claude on the Mac itself ("旧模式"); the tag opens the upgrade.
    var legacyModeTag:some View {
        Button{m.openBackendMigration()}label:{
            HStack(spacing:6) {
                Text("旧模式").font(.callout.weight(.semibold)).foregroundStyle(CareTone.attention.color)
                Text("升级到隔离容器").font(.callout)
                Image(systemName:"arrow.up.forward").font(.caption)
            }.padding(.horizontal,10).padding(.vertical,4)
                .background(CareTone.attention.color.opacity(0.1),in:Capsule())
        }.buttonStyle(.plain).padding(.trailing,4).disabled(m.busy)
            .help("这个环境的 Claude 仍直接运行在这台 Mac 上。新版 Claude Code 在 Mac 上能读到真实主机名和网卡地址；升级后终端、Cindy 和 VSCode 面板都在这个环境自己的隔离容器里运行。")
    }
    func openRuntimeSettings() {jump(.claude,tab:"运行环境")}
    func statusChip(_ title:String,action:@escaping()->Void)->some View {
        Button(action:action){Text(title).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle).padding(.horizontal,10).padding(.vertical,5).background(Color.black.opacity(0.035),in:Capsule())}
            .buttonStyle(.plain).frame(maxWidth:210,alignment:.leading).fixedSize(horizontal:true,vertical:false)
    }
    @ViewBuilder var workbenchTodos:some View {
        if m.isAccountSignedOut {
            CareBanner(
                title:"还差一步：登录这个环境的 Claude 账号",
                detail:m.isContainerBackend ? "在隔离容器里登录一次，终端、Orca、Cindy 和专用 VSCode 共用这份登录；授权页只在本环境的专用 Firefox 打开。":"登录一次，终端和专用 VSCode 面板共用这份登录。",
                tone:.active
            ) {
                Button("登录 Claude…",systemImage:"terminal"){m.requestAccountLoginTerminal()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
            }
        } else if m.currentAccountStatus?.state == "unavailable" {
            CareBanner(title:"这次没有读到 Claude Code 账号",detail:"不影响使用。上次读取的账号仅供参考。",tone:.attention) {
                Button("查看账号"){m.openAccountManagement()}.buttonStyle(.careQuietSmall).disabled(m.busy)
            }
        }
    }
    var workbenchClients: some View {
        let shortcuts = WorkbenchShortcut.available(container: m.isContainerBackend)
        let visible = shortcuts.filter { m.isWorkbenchShortcutVisible($0) }
        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("打开方式").font(.system(size: 14, weight: .semibold)).foregroundStyle(.secondary)
                Spacer(minLength: 8)
                Button("管理快捷入口", systemImage: "slider.horizontal.3") { workbenchShortcutPopover.toggle() }
                    .buttonStyle(.careQuietSmall)
                    .popover(isPresented: $workbenchShortcutPopover, arrowEdge: .bottom) {
                        WorkbenchShortcutSettings(shortcuts: WorkbenchShortcut.allCases, setVisible: setWorkbenchShortcutVisible)
                            .environmentObject(m)
                    }
            }
            if visible.isEmpty {
                CareGroup {
                    CareItemRow(icon: "rectangle.stack", title: "当前没有显示快捷入口", detail: "可以在管理菜单中恢复需要的卡片。") {
                        Button("恢复全部") { m.restoreWorkbenchShortcuts() }
                    }
                }
            } else {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 190), spacing: 10, alignment: .top)], spacing: 10) {
                    ForEach(visible) { shortcut in
                        workbenchShortcutCard(shortcut)
                            .contextMenu {
                                Button("从工作台隐藏", systemImage: "eye.slash") {
                                    setWorkbenchShortcutVisible(shortcut, false)
                                    m.showToast("已隐藏" + shortcut.title + "，可在「管理快捷入口」恢复")
                                }
                            }
                    }
                }
            }
        }
    }

    private func setWorkbenchShortcutVisible(_ shortcut: WorkbenchShortcut, _ visible: Bool) {
        if !visible {
            if shortcut == .cindy { cindyPopover = false }
            if shortcut == .ultraMate { ultraMatePopover = false }
        }
        m.setWorkbenchShortcutVisible(shortcut, visible: visible)
    }

    @ViewBuilder private func workbenchShortcutCard(_ shortcut: WorkbenchShortcut) -> some View {
        switch shortcut {
        case .terminal:
            let topProject = m.workbenchProjectRecords.first { $0.isDirectoryAvailable }
            workbenchClientCard(
                icon:"terminal",
                title:topProject.map{"终端 · \($0.name)"} ?? "终端 CLI",
                detail:topProject != nil ? "在隔离容器里打开最近项目":"先选择一个项目文件夹",
                tone:topProject != nil && m.configurationCanLaunch ? .good:.neutral,
                disabled:m.busy || (topProject != nil && !m.configurationCanLaunch)
            ) {
                if let p=topProject {launchingProject=(p.path,"cli");m.openProject(p.path,terminal:true)}
                else {m.chooseProject()}
            }
        case .web:
            workbenchClientCard(
                icon:"globe",
                title:"Claude 网页版",
                detail:m.browserWebCanLaunch ? "专用 Firefox · 独立 Cookie":"需先完成浏览器设置",
                tone:m.browserWebCanLaunch ? .good:.attention,
                disabled:m.busy || !m.browserWebCanLaunch
            ) {m.openClaudeWeb()}
        case .orca:
            let status = m.orcaStatus
            let ready = status?.ready == true
            let subtitle = ready ? status?.bindingTitle : status?.issues.first?.title
            workbenchClientCard(
                icon:"arrow.up.forward.app",
                title:ready ? "Orca · 已接入":"接入 Orca",
                detail:subtitle ?? (m.installedOrcaAppURL() != nil ? "一键安全接入":"查看接入向导"),
                tone:ready ? .good:.active,
                disabled:false
            ) {m.openOrcaSetup()}
        case .ultraMate:
            workbenchClientCard(
                icon:"link", title:"接入 UltraMate", detail:"打开应用与复制接入参数", tone:.neutral, disabled:false
            ) {ultraMatePopover.toggle()}
            .popover(isPresented:$ultraMatePopover,arrowEdge:.bottom) {
                VStack(alignment:.leading,spacing:12) {
                    Label("接入 UltraMate",systemImage:"link").font(.headline)
                    UltraMateSetupView().environmentObject(m)
                }.padding(16).frame(width:340,alignment:.leading)
            }
        case .cindy:
            workbenchClientCard(
                icon:"sparkles", title:"接入 Cindy", detail:"安装 CC Care 随附插件", tone:.neutral, disabled:false
            ) {cindyPopover.toggle()}
            .popover(isPresented:$cindyPopover,arrowEdge:.bottom) {
                VStack(alignment:.leading,spacing:12) {
                    Label("接入 Cindy",systemImage:"sparkles").font(.headline)
                    Text("安装后，在 Cindy 新建本机任务，从聊天框下方的「CC Care · Claude」菜单选择模型。").font(.callout).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                    CindyPluginInstallActions().environmentObject(m)
                    Divider()
                    DisclosureGroup("定制版 Cindy 启动器") {
                        CareFlow(spacing:8) {
                            Button("复制当前启动器",systemImage:"doc.on.doc"){m.copyOrcaCommand();cindyPopover=false}
                                .buttonStyle(.careQuietSmall).disabled(m.orcaLauncher()==nil)
                            Button("复制 @active 启动器",systemImage:"arrow.triangle.2.circlepath"){m.ensureAndCopyOrcaActiveCommand();cindyPopover=false}
                                .buttonStyle(.careQuietSmall)
                        }.padding(.vertical,6)
                    }.font(.caption)
                }.padding(16).frame(width:330,alignment:.leading)
            }
        }
    }
    private func workbenchClientCard(icon:String,title:String,detail:String,tone:CareTone,disabled:Bool,action:@escaping()->Void)->some View {
        Button(action:action) {
            HStack(spacing:10) {
                Image(systemName:icon).font(.system(size:13,weight:.semibold))
                    .foregroundStyle(tone == .neutral ? Color.careInk:tone.color)
                    .frame(width:30,height:30)
                    .background((tone == .neutral ? Color.black:tone.color).opacity(tone == .neutral ? 0.045:0.10),in:RoundedRectangle(cornerRadius:8,style:.continuous))
                VStack(alignment:.leading,spacing:2) {
                    Text(title).font(.callout.weight(.semibold)).foregroundStyle(Color.careInk).lineLimit(1).truncationMode(.tail)
                    Text(detail).font(.caption).foregroundStyle(.secondary).lineLimit(2,reservesSpace:true).truncationMode(.tail)
                }
                Spacer(minLength:4)
                Image(systemName:"chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(.tertiary)
            }.padding(.horizontal,12).padding(.vertical,10)
                .frame(maxWidth:.infinity,alignment:.leading)
                .careSurface(radius:CareMetrics.sectionRadius)
                .careHoverRow(radius:CareMetrics.sectionRadius)
                .contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(disabled).opacity(disabled ? 0.55:1).help(title+" · "+detail)
    }
    var workbenchProjects:some View {
        let ordered=m.workbenchProjectRecords
        let visible=showAllProjects ? ordered:Array(ordered.prefix(6))
        return VStack(alignment:.leading,spacing:12) {
            CareNow {now in
                let s=m.workbenchStatus(now)
                HStack(alignment:.center,spacing:12) {
                    VStack(alignment:.leading,spacing:3) {
                        Text("项目").font(.system(size:17,weight:.semibold)).tracking(-0.2)
                        Group {
                            if !m.configurationCanLaunch {Text(m.launchBlockReason).foregroundStyle(CareTone.attention.color)}
                            else if s.tone == .danger {Text("连接已暂停，先处理上面的问题。").foregroundStyle(CareTone.danger.color)}
                            else if s.pill=="未启用" || s.pill=="未运行" {Text("打开时会先启动保护并检查连接。").foregroundStyle(.secondary)}
                            else {Text("打开前会再次检查连接，通过才启动。").foregroundStyle(.secondary)}
                        }.font(.caption).lineLimit(2).fixedSize(horizontal:false,vertical:true)
                    }
                    Spacer(minLength:8)
                    if m.claudeBackend=="native" {legacyModeTag}
                    Button("添加项目…",systemImage:"plus"){showAllProjects=false;m.chooseProject()}.buttonStyle(.careQuiet).disabled(m.busy)
                }
            }
            if m.isContainerBackend && m.strictReadiness.tone == .attention {StrictWorkbenchBar(openSettings:openRuntimeSettings).environmentObject(m)}
            VStack(spacing:0) {
                if ordered.isEmpty {
                    HStack(spacing:12) {
                        Image(systemName:"clock.arrow.circlepath").font(.title3).foregroundStyle(.tertiary)
                        Text("添加文件夹就会保留在这里，不必先启动。只记录位置，不复制项目。").font(.callout).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                        Spacer(minLength:8)
                        Button("添加项目…",systemImage:"plus"){m.chooseProject()}.buttonStyle(.careQuiet).disabled(m.busy)
                    }.padding(16)
                } else {
                    ForEach(Array(visible.enumerated()),id:\.element.id){index,item in
                        if index>0 {Divider().padding(.leading,16)}
                        workbenchProjectRow(item)
                    }
                    if ordered.count>6 {
                        Divider().padding(.leading,16)
                        Button(showAllProjects ? "收起":"显示全部 \(ordered.count) 个项目"){showAllProjects.toggle()}.buttonStyle(.plain).foregroundStyle(.careAccent).font(.callout).padding(.horizontal,16).padding(.vertical,11).frame(maxWidth:.infinity,alignment:.leading)
                    }
                }
            }.careSurface()
        }
    }
    @ViewBuilder var vscodeFixPopover:some View {
        if let fix=m.containerVSCodeFix {
            VStack(alignment:.leading,spacing:10) {
                Label(fix.title,systemImage:"chevron.left.forwardslash.chevron.right").font(.callout.weight(.semibold))
                Text(fix.detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                HStack {
                    Spacer()
                    Button("取消"){vscodeFixProject=nil}.buttonStyle(.careQuietSmall)
                    Button(fix.action){
                        vscodeFixProject=nil
                        // Let the popover close before the confirmation of the run appears.
                        DispatchQueue.main.async {
                            switch fix.fix {
                            case .update:m.request(["desktop-update"])
                            case .prepare:if m.dedicatedEngine {m.request(["desktop-setup"])} else {m.openSetupJourney()}
                            case .download:jump(.claude,tab:"程序版本")
                            }
                        }
                    }.buttonStyle(.carePrimarySmall).disabled(m.busy)
                }
            }.padding(14).frame(width:320)
        } else {
            Text("VSCode 面板已就绪，可以直接打开。").font(.callout).padding(14).frame(width:260)
        }
    }
    func workbenchProjectRow(_ item:ProjectRecord)->some View {
        let exists=item.isDirectoryAvailable
        let gate=m.busy || !m.configurationCanLaunch || !exists
        let isRowLaunching = m.busy && launchingProject?.path == item.path
        let isLaunchingVSCode = isRowLaunching && launchingProject?.mode == "vscode"
        let isLaunchingCLI = isRowLaunching && launchingProject?.mode == "cli"
        return HStack(spacing:12) {
            Image(systemName:exists ? "folder.fill":"folder.badge.questionmark").font(.system(size:14)).foregroundStyle(!exists ? Color.orange:(item.pinned || isRowLaunching) ? Color.careAccent:Color.black.opacity(0.45))
                .frame(width:32,height:32).background((!exists ? Color.orange:(item.pinned || isRowLaunching) ? Color.careAccent:Color.black).opacity(item.pinned || !exists || isRowLaunching ? 0.1:0.045),in:RoundedRectangle(cornerRadius:8,style:.continuous))
            VStack(alignment:.leading,spacing:3) {
                HStack(spacing:8) {
                    Text(item.name).font(.callout.weight(.semibold)).lineLimit(1).truncationMode(.middle)
                    if isRowLaunching {projectTag("正在打开…",color:.careAccent)}
                    else if item.path==m.project && item.lastOpened==nil {projectTag("新添加",color:.careAccent)}
                    else if item.pinned {projectTag("已固定",color:.secondary)}
                }
                if exists {Text((URL(fileURLWithPath:item.path).deletingLastPathComponent().path as NSString).abbreviatingWithTildeInPath).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)}
                else {Text("找不到文件夹").font(.caption).foregroundStyle(.orange)}
                if isRowLaunching && m.isContainerBackend {
                    HStack(spacing:6) {
                        CareSpinner(color:.careAccent,lineWidth:1.5).frame(width:10,height:10)
                        Text(m.progress.isEmpty ? "正在准备隔离容器环境…":m.progress)
                            .font(.caption2).foregroundStyle(.careAccent).lineLimit(1).truncationMode(.tail)
                            .contentTransition(.opacity)
                    }
                    .padding(.top,2)
                    .transition(.opacity.combined(with:.offset(y:-3)))
                }
            }.help(item.path);Spacer(minLength:8)
            Button{
                if m.containerVSCodeFix != nil {vscodeFixProject=item.path}
                else {launchingProject=(item.path,"vscode");m.openProject(item.path,terminal:false)}
            }label:{
                if isLaunchingVSCode {
                    HStack(spacing:6){CareSpinner(color:.white,lineWidth:1.6).frame(width:12,height:12);Text("打开中…")}
                } else {
                    Label("VSCode",systemImage:"chevron.left.forwardslash.chevron.right")
                }
            }.buttonStyle(.carePrimary).disabled(gate || !FileManager.default.isExecutableFile(atPath:m.code))
                .opacity(m.containerVSCodeFix == nil ? 1:0.55)
                .help(m.containerVSCodeFix.map{$0.title+"，点按查看处理方法"} ?? "")
                .popover(isPresented:Binding(get:{vscodeFixProject==item.path},set:{if !$0 {vscodeFixProject=nil}}),arrowEdge:.bottom){vscodeFixPopover}
            Button{launchingProject=(item.path,"cli");m.openProject(item.path,terminal:true)}label:{
                if isLaunchingCLI {
                    HStack(spacing:6){CareSpinner(color:.careAccent,lineWidth:1.6).frame(width:12,height:12);Text("打开中…")}
                } else {
                    Label("终端",systemImage:"terminal")
                }
            }.buttonStyle(.careQuiet).disabled(gate || (!m.isContainerBackend && !FileManager.default.isExecutableFile(atPath:m.binary)))
            Menu {
                Button(item.pinned ? "取消固定":"固定项目"){m.pinProject(item.path)}
                if !exists {Button("重新选择文件夹…"){m.chooseProject()}}
                Divider();Button("从列表移除"){m.forgetProject(item.path)}
            } label:{Image(systemName:"ellipsis").frame(width:24,height:26)}.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().disabled(m.busy).help("项目选项；移除记录不会删除文件")
        }.padding(.horizontal,16).padding(.vertical,11)
            .background(isRowLaunching ? Color.careAccent.opacity(0.045):Color.clear)
            .careHoverRow(selected:isRowLaunching,radius:0)
            .careAnimation(CareMotion.quick,value:isRowLaunching)
    }
    func projectTag(_ text:String,color:Color)->some View {
        Text(text).font(.caption2).foregroundStyle(color).padding(.horizontal,6).padding(.vertical,1).overlay(Capsule().stroke(color.opacity(0.35),lineWidth:1))
    }
    // First use is also the product's introduction: what it does, why it is
    // worth using and how short the setup is. Claims stay within what the
    // runtime enforces; the last line names what it does not do.
    var firstUseCard:some View {
        VStack(alignment:.leading,spacing:40) {
            ViewThatFits(in:.horizontal) {
                HStack(alignment:.center,spacing:40){welcomeIntro.frame(minWidth:380,idealWidth:380,maxWidth:.infinity,alignment:.leading);WelcomeDiagram().frame(width:348)}
                VStack(alignment:.leading,spacing:28){welcomeIntro;WelcomeDiagram().frame(maxWidth:420)}
            }
            welcomeReasons
            welcomeSteps
            Text("CC Care 管的是经过它的 Claude 连接，不是整台 Mac 的防火墙，也不保证平台无法关联账号。").font(.caption).foregroundStyle(.tertiary).fixedSize(horizontal:false,vertical:true)
        }.padding(.top,18).padding(.bottom,8)
    }
    /// Any recorded progress: software checked, a node chosen or preparation started.
    var firstUseStarted:Bool {m.discoveryComplete || m.nodeReady || m.hasUnfinishedPreparation}
    var welcomeIntro:some View {
        VStack(alignment:.leading,spacing:18) {
            CareEyebrow("第一次使用 · "+m.configurationTitle,color:.careAccent)
            Text("给 Claude Code 一条\n固定、受检查的出口").font(.system(size:36,weight:.bold)).tracking(-0.8).lineSpacing(2).foregroundStyle(Color.careInk).fixedSize(horizontal:false,vertical:true)
            Text("Claude 只从你选定的节点出去，出口不对就暂停。账号、浏览器和设备身份按环境分开保存，日常上网不受影响。").font(.system(size:15)).lineSpacing(3).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            HStack(spacing:14) {
                Button{m.openSetupJourney()}label:{HStack(spacing:6){Text(firstUseStarted ? "继续设置":"开始设置");Image(systemName:"arrow.right").font(.callout.weight(.semibold))}}.buttonStyle(.carePrimaryLarge)
                Text(firstUseStarted ? "下一步："+m.journeyTitle:"约两分钟 · 进度自动保留").font(.callout).foregroundStyle(.secondary).lineLimit(2)
            }.padding(.top,4)
            if m.hasUnfinishedPreparation {CareBanner(m.journeyTitle,detail:m.journeyDetail)}
        }
    }
    var welcomeReasons:some View {
        let reasons:[(String,String)]=[
            ("固定出口，出错即停","Claude 只走你选定的一个节点。出口国家不符或线路变化时暂停连接，不直连，也不自动换节点。"),
            ("一台 Mac，多个独立环境","每个环境有自己的 Claude 登录、专用 Firefox 和设备身份。切换环境不用退出账号，资料互不混用。"),
            ("不接管整台电脑","内置代理只服务 Claude，不改系统代理、TUN 和 DNS。日常 Clash、浏览器和办公软件照常使用。"),
            ("地区信息对得上","时区和语言按实际出口核对；专用浏览器关闭 WebRTC 与网页定位，减少和出口不一致的痕迹。"),
            ("自建 VPS 也能用","VPS 不能直连时，用两跳中转：先经机场节点，再从你自己的 VPS 出口。两段分别选择、分别保存。"),
            ("休眠、换网络后自己恢复","网络变化时先暂停旧连接，重新核对同一个节点，通过后再恢复，不需要守着界面。")
        ]
        return VStack(alignment:.leading,spacing:14) {
            HStack(alignment:.firstTextBaseline) {
                CareEyebrow("为什么用 CC CARE")
                Spacer(minLength:12)
                Text("支持 VLESS · VMess · Trojan · AnyTLS · Shadowsocks · Hysteria2 · TUIC").font(.caption).foregroundStyle(.tertiary).lineLimit(1)
            }
            LazyVGrid(columns:[GridItem(.adaptive(minimum:250),spacing:28,alignment:.top)],alignment:.leading,spacing:22) {
                ForEach(Array(reasons.enumerated()),id:\.offset){index,reason in
                    VStack(alignment:.leading,spacing:7) {
                        Rectangle().fill(index==0 ? Color.careAccent:Color.black.opacity(0.14)).frame(height:index==0 ? 2:1)
                        Text(String(format:"%02d",index+1)).font(.system(size:11,weight:.semibold,design:.monospaced)).foregroundStyle(Color.careAccent).padding(.top,5)
                        Text(reason.0).font(.system(size:14,weight:.semibold)).foregroundStyle(Color.careInk)
                        Text(reason.1).font(.callout).lineSpacing(2).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                    }.frame(maxWidth:.infinity,alignment:.topLeading)
                }
            }
        }
    }
    var welcomeSteps:some View {
        let steps=[
            ("选一个出口节点","粘贴订阅链接、静态住宅代理（IP:端口:账号:密码），或从 Clash 导入。"),
            ("一键准备隔离环境","内置 Apple 虚拟机、Linux 版 Claude、专用 Firefox 与后台保护依次就绪。"),
            ("容器内登录即用","登录一次后，终端、Orca、Cindy 与 VSCode 可使用同一个容器登录。")
        ]
        return VStack(alignment:.leading,spacing:14) {
            CareEyebrow("三步完成")
            ViewThatFits(in:.horizontal) {
                HStack(alignment:.top,spacing:0){ForEach(Array(steps.enumerated()),id:\.offset){index,step in welcomeStep(index,step).frame(maxWidth:.infinity,alignment:.leading);if index<steps.count-1 {Image(systemName:"chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary).padding(.horizontal,14).padding(.top,6)}}}.frame(minWidth:700)
                VStack(alignment:.leading,spacing:14){ForEach(Array(steps.enumerated()),id:\.offset){index,step in welcomeStep(index,step)}}
            }.padding(18).frame(maxWidth:.infinity,alignment:.leading).careSurface()
        }
    }
    func welcomeStep(_ index:Int,_ step:(String,String))->some View {
        // Private setup steps are journey indices 1...3.
        let state=m.journeyStepState(index+1)
        return HStack(alignment:.top,spacing:12) {
            ZStack {
                if state == .done {CareStepMark(state:.done,size:24)}
                else {Circle().fill(state == .current ? Color.careInk:Color.black.opacity(0.06));Text(String(index+1)).font(.caption.weight(.bold)).foregroundStyle(state == .current ? Color.white:.secondary)}
            }.frame(width:24,height:24)
            VStack(alignment:.leading,spacing:3){Text(step.0).font(.callout.weight(.semibold)).foregroundStyle(state == .done ? Color.secondary:Color.careInk);Text(step.1).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)}
        }
    }
    var browserRecoveryCard:some View {
        CareBanner(title:m.browserProgramNeedsRecovery ? "Firefox 更新后，保护暂停了":"专用浏览器需要重新检查",detail:m.browserProgramNeedsRecovery ? "保存浏览器中未提交的内容，再点右侧按钮。CC Care 会退出专用 Firefox、重启保护并检查连接；CLI 和 VSCode 窗口保留，不用重新配置节点或登录。":"退出专用 Firefox，再点“重新启动并检查”。账号、浏览器资料和节点保留。",tone:.attention) {
            Button(m.browserProgramNeedsRecovery ? "恢复保护…":"重新启动并检查…"){m.requestBrowserProtectionRecheck()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
        }
    }
}

/// The welcome page's interactive illustration of what the app does.
/// Uses fixed sample values, labelled as such; reads no state and starts nothing.
/// Users can toggle between "正常通过" and "模拟异常" to see fail-closed circuit-breaking in action.
private struct WelcomeDiagram:View {
    @State private var stage=0
    @State private var simulateFail=false
    private var rows:[(String,String,Bool)] {
        [
            ("出口 IP","与所选节点一致",false),
            ("国家与时区",simulateFail ? "HK · 与预期 US 不符":"US · Los Angeles",simulateFail),
            ("WebRTC 与网页定位","已关闭",false)
        ]
    }
    var body:some View {
        let routeState:CareRouteState = simulateFail ? .blocked(failedHop:1) : (stage>0 ? .live:.idle)
        return VStack(alignment:.leading,spacing:16) {
            HStack(spacing:8) {
                CareEyebrow("每次打开前都会核对")
                Spacer(minLength:4)
                HStack(spacing:2) {
                    modePill("通过",active:!simulateFail){simulateFail=false;stage=rows.count+1}
                    modePill("异常",active:simulateFail){simulateFail=true;stage=rows.count+1}
                }.padding(2).background(Color.black.opacity(0.05),in:Capsule())
                Text("示意").font(.caption2).foregroundStyle(.tertiary)
            }
            CareRouteLine(hops:["本机","你选的节点","Claude"],state:routeState,emphasis:1)
            VStack(spacing:0) {
                ForEach(Array(rows.enumerated()),id:\.offset){index,row in
                    if index>0 {Rectangle().fill(Color.careHairline).frame(height:1)}
                    let rowState:CareStepState = {
                        if row.2 {return .failed}
                        if simulateFail && index>1 {return .waiting}
                        return stage>index+1 ? .done:stage==index+1 ? .running:.waiting
                    }()
                    HStack(spacing:10) {
                        CareStepMark(state:rowState,size:17)
                        Text(row.0).font(.callout).foregroundStyle(Color.careInk)
                        Spacer(minLength:8)
                        Text(row.1).font(.system(size:11.5,design:.monospaced))
                            .foregroundStyle(row.2 ? CareTone.danger.color:.secondary)
                            .opacity((stage>index+1 || row.2) ? 1:0)
                            .contentTransition(.opacity)
                    }.padding(.vertical,9)
                }
            }
            HStack(spacing:8) {
                Image(systemName:"pause.circle.fill").foregroundStyle(CareTone.danger.color)
                Text(simulateFail ? "出口国家不符：连接已在节点处暂停，不会走直连":"任何一项对不上，就暂停连接，不走直连")
                    .font(.caption).foregroundStyle(simulateFail ? CareTone.danger.color:.secondary).fixedSize(horizontal:false,vertical:true)
            }.padding(.horizontal,11).padding(.vertical,8).frame(maxWidth:.infinity,alignment:.leading)
                .background(CareTone.danger.color.opacity(simulateFail ? 0.11:0.06),in:RoundedRectangle(cornerRadius:8,style:.continuous))
                .opacity(stage>rows.count ? 1:0).offset(y:stage>rows.count ? 0:4)
        }.padding(20).careSurface(radius:16,lifted:true)
            .careAnimation(CareMotion.gentle,value:stage)
            .careAnimation(CareMotion.snappy,value:simulateFail)
            .task {
                guard stage==0 else{return}
                for next in 1...rows.count+1 {try? await Task.sleep(for:.milliseconds(next==1 ? 350:420));if Task.isCancelled {return};stage=next}
            }
            .accessibilityElement(children:.ignore).accessibilityLabel("示意：每次打开前核对出口 IP、国家与时区、WebRTC 与网页定位，任何一项对不上就暂停连接。")
    }
    private func modePill(_ title:String,active:Bool,action:@escaping()->Void)->some View {
        Button(action:action) {
            Text(title).font(.system(size:10.5,weight:active ? .semibold:.regular))
                .foregroundStyle(active ? (title=="异常" ? CareTone.danger.color:Color.careAccent):.secondary)
                .padding(.horizontal,7).padding(.vertical,2.5)
                .background(active ? Color.white:.clear,in:Capsule())
                .shadow(color:.black.opacity(active ? 0.06:0),radius:1,y:0.5)
        }.buttonStyle(.plain)
    }
}
