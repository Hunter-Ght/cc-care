import SwiftUI
import AppKit

// The single brand color: buttons, logo, links, pinned items and the verified state.
extension Color {
    // The interface is light only (owner's choice); MainView pins the light appearance.
    static let careAccent=Color(red:0.06,green:0.43,blue:0.40)
    static let careCanvas=Color(red:0.980,green:0.980,blue:0.984)
    static let careSidebar=Color(red:0.949,green:0.949,blue:0.957)
}
extension ShapeStyle where Self == Color {static var careAccent:Color {Color.careAccent}}
struct MainView: View {
    @EnvironmentObject var m:Controller
    @State private var showDetails=false
    @State var showAllProjects=false
    @State var showDNSPolicy=false
    @State var newConfiguration=false
    @State var newName=""
    @State var showEnvironmentRename=false
    @State var renameEnvironmentID=""
    @State var renameEnvironmentLabel=""
    @State var showAllBackups=false
    @State var searchText=""
    @State var paletteOpen=false
    @State var stopConfirm=false
    @State var statusCardHover=false
    @State private var dismissedErrorText=""
    @State private var refreshSpinCount=0
    @State var launchingProject:(path:String,mode:String)? = nil
    @State var vscodeFixProject:String? = nil
    @State var workbenchShortcutPopover=false
    @State var cindyPopover=false
    @State var ultraMatePopover=false
    @Namespace var tabInk
    @Namespace var sidebarNS
    @State var setupStartPending=false
    var connectionTab:String {get{m.connectionTab} nonmutating set{m.connectionTab=newValue}}
    var claudeTab:String {get{m.claudeTab} nonmutating set{m.claudeTab=newValue}}
    var settingsTab:String {get{m.settingsTab} nonmutating set{m.settingsTab=newValue}}
    let accent=Color.careAccent

    func note(_ text:String) -> some View {Text(text).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)}
    func action(_ title:String,_ args:[String],write:Bool=false) -> some View {
        Button(title){if write{m.request(args)}else{m.run(args)}}.disabled(m.busy)
    }
    func field(_ title:String,_ key:ReferenceWritableKeyPath<Controller,String>,directory:Bool=false) -> some View {
        VStack(alignment:.leading,spacing:6){Text(title).font(.callout.weight(.medium));HStack{TextField(title,text:Binding(get:{m[keyPath:key]},set:{m[keyPath:key]=$0}));Button("选择…"){m.choose(key,directory:directory)}}}
    }
    var subtitle:String {
        if m.page=="设置向导" {return m.journeyIsFirst ? "按提示完成设置，以后从工作台直接打开项目。":"修改需要调整的项目，再按提示完成。"}
        switch currentSection {case .work:return "选择项目，打开你习惯的工作方式。";case .connection:return "出口、地区与语言，以及检查结果。";case .claude:return "管理专用插件、Firefox，以及 Claude 登录。";case .recovery:return "查找备份、清理资料，或恢复之前的修改。";case .settings:return "应用级设置、整台 Mac 的网络选项，以及诊断工具。"}
    }
    func toneColor(_ tone:CareTone)->Color {tone.color}
    func statusPill(_ text:String,tone:CareTone)->some View {
        HStack(spacing:6){Circle().fill(toneColor(tone)).frame(width:7,height:7);Text(text).font(.caption.weight(.semibold)).contentTransition(.numericText())}
            .foregroundStyle(toneColor(tone)).padding(.horizontal,9).padding(.vertical,3).background(toneColor(tone).opacity(0.1),in:Capsule())
            .careAnimation(CareMotion.snappy,value:text+String(describing:tone))
    }
    var sidebar:some View {
        VStack(alignment:.leading,spacing:12) {
            HStack(spacing:9){
                CareMark(size:22)
                Text("CC Care").font(.system(size:15,weight:.semibold)).tracking(-0.2)
                Spacer(minLength:0)
                Button{
                    refreshSpinCount += 1
                    m.refreshEnvironmentCatalog()
                } label:{
                    Image(systemName:"arrow.clockwise")
                        .rotationEffect(.degrees(Double(refreshSpinCount)*360))
                        .careAnimation(CareMotion.gentle,value:refreshSpinCount)
                }.buttonStyle(.plain).foregroundStyle(.secondary).help("刷新所有环境的运行状态").disabled(m.busy)
            }.padding(.horizontal,18).padding(.top,38).padding(.bottom,6)
            CareEyebrow("环境").padding(.horizontal,20)
            ScrollView {
                VStack(spacing:4) {
                    CareNow {now in
                        VStack(spacing:4){ForEach(m.selectableEnvironments){item in sidebarEnvironment(item,date:now)}}
                            .careAnimation(CareMotion.snappy,value:m.env+(isGlobalPage ? "|g":""))
                    }
                    Button {newName="";newConfiguration=true}label:{Label("新建环境",systemImage:"plus").font(.callout).frame(maxWidth:.infinity,alignment:.leading).padding(.horizontal,10).padding(.vertical,9)}.buttonStyle(.plain).foregroundStyle(.careAccent).careHoverRow(radius:8).disabled(m.busy)
                }.padding(.horizontal,10)
            }.frame(minHeight:100,maxHeight:.infinity)
            VStack(alignment:.leading,spacing:2) {
                if m.environmentCatalog.contains(where:{$0.archived}) || m.page=="管理归档环境" {
                    sidebarLink("已归档环境",icon:"archivebox",selected:m.page=="管理归档环境"){searchText="";m.page="管理归档环境";m.refreshEnvironmentCatalog()}
                }
                sidebarLink("设置与帮助",icon:"gearshape",selected:currentSection == .settings || m.page=="应用与系统设置"){navigate(.settings)}
                if m.appUpdateAvailable,!m.appUpdateVersion.isEmpty {
                    Button{jump(.settings,tab:"程序更新")}label:{Label("有新版本 \(m.appUpdateVersion)",systemImage:"arrow.down.circle.fill").font(.caption.weight(.medium)).foregroundStyle(Color.careAccent).frame(maxWidth:.infinity,alignment:.leading).padding(.horizontal,8).padding(.vertical,5)}.buttonStyle(.plain).help("打开“程序更新”")
                }
                if !m.appUpdateFailureNotice.isEmpty {
                    Button{jump(.settings,tab:"程序更新")}label:{Label("上次更新未完成，点此查看",systemImage:"exclamationmark.triangle.fill").font(.caption.weight(.medium)).foregroundStyle(Color.orange).frame(maxWidth:.infinity,alignment:.leading)}.buttonStyle(.plain).padding(.horizontal,8)
                }
                Text("版本 \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "开发版")").font(.caption2).foregroundStyle(.tertiary).padding(.horizontal,8).padding(.top,8)
            }.padding(.horizontal,10).padding(.bottom,16)
        }.frame(width:232).frame(maxHeight:.infinity).background(Color.careSidebar.ignoresSafeArea(.container,edges:.top))
    }
    func sidebarLink(_ title:String,icon:String,selected:Bool,action:@escaping()->Void)->some View {
        Button(action:action){Label(title,systemImage:icon).font(.callout).frame(maxWidth:.infinity,alignment:.leading).padding(.vertical,8).padding(.horizontal,8).background(selected ? Color.primary.opacity(0.06):.clear,in:RoundedRectangle(cornerRadius:8)).contentShape(Rectangle())}.buttonStyle(.plain).careHoverRow(selected:selected,radius:8)
    }
    // Rows for other environments read only the bounded catalog; the viewed one
    // shares the workbench decision. Neither claims verified protection.
    func sidebarStatus(_ item:IndependentEnvironment,date:Date)->(String,CareTone?) {
        if item.environment==m.env {let status=m.workbenchStatus(date);return (status.pill,status.tone == .neutral ? nil:status.tone)}
        if item.uncertainStatus {return ("状态待核实",.attention)}
        if !item.configured {return ("待完成设置",.attention)}
        if !m.catalogIsFresh {return ("状态待刷新",nil)}
        return item.running ? ("运行中",.active):("未运行",nil)
    }
    /// Where Claude runs, from the catalog (the viewed environment uses its live dashboard value).
    func sidebarBackendTag(_ item:IndependentEnvironment)->(String,Color,String)? {
        let backend=item.environment==m.env && m.hasChecked ? m.claudeBackend:item.claudeBackend
        switch backend {
        case "container":return ("容器",.careAccent,"Claude 运行在这个环境的隔离容器里")
        case "native":return ("旧模式",.orange,"Claude 运行在本机（旧模式），新版 Claude Code 需要升级到隔离容器")
        default:return nil
        }
    }
    /// Editors and forms lock while a command runs. Overviews stay readable and
    /// navigable: their actions are disabled one by one, and Controller.run and
    /// request ignore anything started while busy.
    var lockedWhileBusy:Bool {
        // The focused first setup keeps its own stop control usable and disables everything else itself.
        if focusedSetup {return false}
        if ["设置向导","高级与修复"].contains(m.page) {return true}
        switch currentSection {
        case .connection:return connectionTab != "概览"
        case .claude:return ["程序版本","插件与设备保护","浏览器设置","运行环境"].contains(claudeTab)
        case .settings:return ["Mac 网络","ISP 来源","Clash 排查","其他 AI 工具"].contains(settingsTab)
        default:return false
        }
    }
    /// 设置与帮助 and the archive list are not about one environment.
    var isGlobalPage:Bool {currentSection == .settings || m.page=="管理归档环境" || m.page=="应用与系统设置"}
    func sidebarEnvironment(_ item:IndependentEnvironment,date:Date)->some View {
        let selected=item.environment==m.env && !isGlobalPage
        let (status,tone)=sidebarStatus(item,date:date)
        return Button {searchText="";if item.environment==m.env && isGlobalPage {navigate(.work)} else {m.requestEnvironmentSelection(item.environment,fresh:!item.configured)}}label:{
            HStack(alignment:.top,spacing:10) {
                Group {
                    if let tone {Circle().fill(toneColor(tone))} else {Circle().strokeBorder(Color.secondary.opacity(0.7),lineWidth:1.5)}
                }.frame(width:8,height:8).padding(.top,5).careAnimation(CareMotion.gentle,value:tone)
                VStack(alignment:.leading,spacing:4) {
                    HStack(spacing:6) {
                        Text(item.label).font(.callout.weight(.semibold)).lineLimit(2).fixedSize(horizontal:false,vertical:true)
                        if item.running {Text(item.usageLabel).font(.caption2).foregroundStyle(.secondary).padding(.horizontal,4).padding(.vertical,1).overlay(RoundedRectangle(cornerRadius:4).stroke(Color.secondary.opacity(0.5),lineWidth:1))}
                        if item.configured,let tag=sidebarBackendTag(item) {
                            Text(tag.0).font(.caption2).foregroundStyle(tag.1).padding(.horizontal,4).padding(.vertical,1).overlay(RoundedRectangle(cornerRadius:4).stroke(tag.1.opacity(0.45),lineWidth:1)).help(tag.2)
                        }
                    }
                    Text(status).font(.caption).foregroundStyle(tone.map(toneColor) ?? .secondary)
                    if !item.savedAccount.isEmpty {Text(item.savedAccount).font(.caption).foregroundStyle(.secondary).lineLimit(1).help("本地账号记录，供识别环境使用；不是服务器登录有效性验证。")}
                }
                Spacer(minLength:0)
            }.padding(10).frame(maxWidth:.infinity,alignment:.leading)
                .background {
                    if selected {
                        RoundedRectangle(cornerRadius:9,style:.continuous)
                            .fill(Color.white)
                            .overlay(RoundedRectangle(cornerRadius:9,style:.continuous).strokeBorder(Color.careHairline,lineWidth:1))
                            .shadow(color:.black.opacity(0.04),radius:1.5,y:1)
                            .matchedGeometryEffect(id:"envSelection",in:sidebarNS)
                    }
                }
                .careHoverRow(selected:selected,radius:9)
                .contentShape(Rectangle())
        }.buttonStyle(.plain).allowsHitTesting(!m.busy).accessibilityAddTraits(selected ? [.isSelected]:[]).help(m.busy ? "当前操作进行中，完成后可切换环境；可自由浏览当前环境的其他标签页或设置与帮助。":"查看这个环境的设置，不会停止或切换正在运行的专用窗口。")
            .contextMenu {
                Button("修改名称…"){renameEnvironmentID=item.environment;renameEnvironmentLabel=item.label;showEnvironmentRename=true}.disabled(m.busy)
                if item.running && item.serviceLoaded {
                    Button("停止保护…"){m.request(["guard","stop","--env",item.environment])}.disabled(m.busy)
                }
                Button("复制环境编号"){NSPasteboard.general.clearContents();NSPasteboard.general.setString(item.environment,forType:.string);m.showToast("已复制环境编号")}
                Divider()
                if item.archived {
                    Button("恢复环境…"){m.request(["desktop","environment-restore",item.environment])}.disabled(m.busy)
                } else if item.state != "deleting" {
                    Button("归档环境…"){m.request(["desktop","environment-archive",item.environment])}.disabled(item.running || m.busy)
                }
                Button(item.state == "deleting" ? "继续删除…":"彻底删除…",role:.destructive){m.previewEnvironmentDeletion(item.environment)}.disabled(item.running || m.busy)
            }
    }
    var environmentTabs:some View {
        HStack(spacing:24) {
            ForEach([CareSection.work,.connection,.claude,.recovery],id:\.self){section in
                Button{navigate(section)}label:{Text(section.rawValue).font(.callout.weight(currentSection==section ? .semibold:.regular)).foregroundStyle(currentSection==section ? Color.primary:.secondary).padding(.vertical,11).overlay(alignment:.bottom){if currentSection==section {Rectangle().fill(Color.careInk).frame(height:2).matchedGeometryEffect(id:"ink",in:tabInk)}}}.buttonStyle(.plain).accessibilityAddTraits(currentSection==section ? [.isSelected]:[])
            }
            Spacer(minLength:0)
        }.padding(.horizontal,28).background(Color.careCanvas).overlay(alignment:.bottom){Divider()}.careAnimation(CareMotion.snappy,value:currentSection)
    }
    var topErrorBannerText:String {
        guard m.failed,m.visibleSetupRun==nil else{return ""}
        let text=m.resultSummary
        return text==dismissedErrorText ? "":text
    }
    var showsStorageActionBar:Bool {m.page=="程序与存储" && !m.storageSelection.isEmpty}
    var contentPanel:some View {
        VStack(spacing:0){header.fixedSize(horizontal:false,vertical:true).layoutPriority(1);if !isGlobalPage && (m.configured || m.currentEnvironmentArchived) {environmentTabs} else {Divider()};ScrollViewReader{proxy in ScrollView{VStack(alignment:.leading,spacing:20){
                Color.clear.frame(height:0).id("page-top")
                if !topErrorBannerText.isEmpty {
                    CareBanner(title:topErrorBannerText,tone:.attention) {
                        Button(showDetails ? "收起记录":"查看记录"){withAnimation(CareMotion.quick){showDetails.toggle()}}.buttonStyle(.careQuiet)
                        Button("收起"){dismissedErrorText=topErrorBannerText;m.resultSummary=""}.buttonStyle(.careQuiet)
                    }
                }
                activeRunReturnBanner
                if currentSection != .work && !isGlobalPage {environmentViewingBanner}
                environmentSwitchCard
                originReturnRow
                ZStack(alignment:.topLeading) {
                    productContent.id(placeKey).transition(.asymmetric(insertion:.opacity.combined(with:.offset(y:4)),removal:.opacity))
                }.careAnimation(CareMotion.quick,value:placeKey)
            }.padding(.horizontal,28).padding(.bottom,28).frame(maxWidth:focusedSetup ? 860:1000).frame(maxWidth:.infinity).disabled(m.busy && lockedWhileBusy)}.onChange(of:m.page){_,_ in proxy.scrollTo("page-top",anchor:.top)}.onChange(of:m.env){_,_ in m.navOrigin=nil;resetTabs();dismissedErrorText="";launchingProject=nil;proxy.scrollTo("page-top",anchor:.top)}.onChange(of:m.busy){_,running in if running {dismissedErrorText=""} else {launchingProject=nil}}.onChange(of:m.journeyPageIndex){_,_ in proxy.scrollTo("page-top",anchor:.top)}.onChange(of:m.journeyStage){_,stage in if ["deploy","reload","check","complete","recover"].contains(stage) {proxy.scrollTo("page-top",anchor:.top)}}.onChange(of:m.revealSetupAdvanced){_,open in if open && m.page=="设置向导" {withAnimation(CareMotion.gentle){proxy.scrollTo("setup-advanced-drawer",anchor:.top)}}}.onChange(of:m.preparationNoticeRevision){_,_ in if m.page=="设置向导" {withAnimation{proxy.scrollTo("page-top",anchor:.top)}}}.onChange(of:m.activePreparation?.error){_,value in if m.page=="设置向导",value != nil {withAnimation{proxy.scrollTo("page-top",anchor:.top)}}}.onChange(of:m.dataPreview?.id){_,id in if id != nil {withAnimation{proxy.scrollTo("local-data-preview",anchor:.top)}}}.onChange(of:m.networkPlan){_,value in if !value.isEmpty {withAnimation{proxy.scrollTo(m.networkPlanIsRestore ? "network-restore-preview":"network-change-preview",anchor:.center)}}}}.frame(minHeight:0,maxHeight:.infinity);if showsStorageActionBar {storageActionBar.transition(.move(edge:.bottom).combined(with:.opacity))};if showsNodeChangeBar {nodeChangeBar.transition(.move(edge:.bottom).combined(with:.opacity))};taskBar.fixedSize(horizontal:false,vertical:true).layoutPriority(1)}
                .overlay(alignment:.bottom) {
                    if !m.toastMessage.isEmpty {
                        CareToast(message:m.toastMessage,icon:m.toastIcon)
                            .padding(.bottom,showsNodeChangeBar || showsStorageActionBar ? 74:44)
                            .transition(.move(edge:.bottom).combined(with:.opacity))
                    }
                }
                .careAnimation(CareMotion.snappy,value:showsNodeChangeBar)
                .careAnimation(CareMotion.snappy,value:showsStorageActionBar)
                .careAnimation(CareMotion.snappy,value:m.toastMessage)
                .background(Color.careCanvas.ignoresSafeArea(.container,edges:.top)).textFieldStyle(.roundedBorder).buttonStyle(.careQuiet).tint(accent)
    }
    /// Identity of the place shown: a page and its subpage. Steps of the setup journey share one identity.
    var placeKey:String {m.env+"\u{0}"+m.page+"\u{0}"+placeTab}
    /// The built-in proxy uses one narrow, single-task setup page for first use, updates and redos.
    /// Only external Clash mode keeps the step-by-step journey, because it needs a manual reload.
    var focusedSetup:Bool {m.page=="设置向导" && m.usesPrivateConnection}
    var observedForm:some View {
        HStack(spacing:0){sidebar;Divider();contentPanel}.frame(maxWidth:.infinity,maxHeight:.infinity)
            .task {m.startPresentationClock();m.startStatusMonitoring()}
            .onChange(of:m.deploymentInputs){_,_ in m.configurationEdited()}
            .onChange(of:m.busy){_,_ in continueSaveAndRestart()}
            .onChange(of:m.env){_,_ in setupStartPending=false}
            .onChange(of:m.profileInputs){_,_ in m.profilePlanID=""}
            .onChange(of:m.advancedTab){_,_ in syncLegacyRoute()}
            .onChange(of:m.script){_,_ in m.invalidateClashSetupIfEdited()}
            .onChange(of:m.clashSetupManual){_,_ in m.invalidateClashSetupIfEdited()}
    }
    var observedNetwork:some View {
        observedForm
            .onChange(of:m.recoveryID){_,_ in m.recoveryReady=false}
            .onChange(of:m.networkService){_,_ in if !m.networkPlanIsRestore {m.networkPlan=""}}
            .onChange(of:m.changeDNS){_,_ in if !m.networkPlanIsRestore {m.networkPlan=""}}
            .onChange(of:m.dnsServers){_,_ in if !m.networkPlanIsRestore {m.networkPlan=""}}
            .onChange(of:m.networkBackup){_,_ in if m.networkPlanIsRestore {m.networkPlan=""}}
    }
    func syncLegacyRoute() {
        guard m.page=="高级与修复" else{return}
        switch m.advancedTab {case "网络设置":settingsTab="Mac 网络";case "Claude 插件":claudeTab="插件与设备保护";case "浏览器":claudeTab="浏览器设置";case "诊断与恢复":settingsTab="排查问题";default:settingsTab="概览"}
    }
    func changedPage(_ page:String) {
        searchText=""
        setupStartPending=false
        if page != "设置向导" {m.revealSetupAdvanced=false}
        if page=="工作台" || page=="连接与保护" {m.refreshStatusNow()}
        if page=="登录帮助" {claudeTab="登录与网页版"}
        if page=="设置与帮助" && settingsTab=="概览" && !m.busy {m.refreshEnvironmentCatalog();m.refreshAppRoutingInBackground()}
        syncLegacyRoute()
        if page=="本地资料" && m.configured && m.dataReport==nil && !m.busy {m.run(["desktop","data-inventory",m.env])}
    }
    func executePending(_ args:[String]) {
        if args == ["desktop-setup"] {m.runSetupThrough()}
        else if args == ["desktop-update"] {m.startBackgroundUpdate()}
        else if args == ["desktop-save-restart"] {m.saveAndRestart()}
        else if args == ["desktop-transit-refresh"] {m.startTransitRefreshFlow()}
        else if args == ["desktop-dev-accel-save"] {m.startDevAccelerationSave()}
        else if args.first == "desktop-switch-stop-all" {m.startEnvironmentSwitchStopAll()}
        else {m.run(args)}
    }
    @ViewBuilder var structuredConfirmSheet:some View {
        if let args=m.pending {
            if args.prefix(2)==["desktop","node-certificate-trust"] {
                CareConfirmSheet(
                    icon:"exclamationmark.shield.fill",
                    tone:.attention,
                    title:"信任这个节点的服务器证书？",
                    lead:"常见于机场节点使用自签证书。只影响“\(m.configurationTitle)”这一个节点，随时可以撤销。",
                    steps:[],
                    preserved:["出口国家与链路检查","Claude 端到端 HTTPS","账号、设备身份与日常网络"],
                    cautionTitle:"安全边界提示",
                    cautionBody:"若有人冒充节点服务器，对方可看到代理协议密码并可能把流量引向其他出口；但出口国家不对时 CC Care 仍会拦住。不确定时请先运行证书诊断。",
                    compareKept:["出口国家检查与防直连","Claude 端到端 HTTPS 加密","其他所有保护与本地隔离"],
                    compareChanged:["不再核实这个节点服务器的 TLS 证书（类似 skip-cert-verify）"],
                    secondaryLabel:"先运行证书诊断…",
                    secondaryAction:{m.pending=nil;m.request(["desktop","tls-diagnose",m.env])},
                    confirmLabel:"信任此节点",
                    onCancel:{m.pending=nil},
                    onConfirm:{let current=args;m.pending=nil;executePending(current)}
                )
            } else if args.prefix(2)==["desktop","vz-prepare"] {
                let isRebuild=m.strictStatus?.vz.needsRebuild==true
                CareConfirmSheet(
                    icon:"cpu",
                    tone:.active,
                    title:m.confirmationTitle(args),
                    lead:isRebuild ? "内置 Apple 虚拟机组件有更新。本地镜像已缓存，更新通常约 2 分钟。":"准备 CC Care 内置 Apple 虚拟机（基于 macOS Virtualization.framework，所有环境共用一次），无需安装 OrbStack 或 Docker Desktop。",
                    steps:[
                        "核对或下载官方 Debian 13 (arm64) 基础镜像（支持断点续传与 SHA-512 校验）",
                        "初始化本地虚拟机磁盘与无公网网卡运行时配置",
                        "完成首次离线依赖引导并验证内置容器引擎"
                    ],
                    preserved:["现有环境配置与节点","账号登录与设备身份","日常 Clash 与 Mac 网络"],
                    cautionTitle:"首次下载说明",
                    cautionBody:"首次准备会下载约 230 MB 官方镜像并初始化本地组件（约 2–5 分钟）。准备阶段可随时点击停止（最后提交系统盘时不可中断）；已下载的镜像文件会自动缓存保留。",
                    confirmLabel:m.confirmationAction(args),
                    onCancel:{m.pending=nil},
                    onConfirm:{let current=args;m.pending=nil;executePending(current)}
                )
            } else if args.prefix(2)==["desktop","strict-prepare"] {
                CareConfirmSheet(
                    icon:"shippingbox.fill",
                    tone:.active,
                    title:m.confirmationTitle(args),
                    lead:"核对隔离容器基础镜像并下载官方 Linux 版 Claude Code（按内置 SHA-256 哈希校验，所有环境共用）。",
                    steps:[
                        "检查隔离容器引擎与基础镜像状态",
                        "下载官方 Linux 版 Claude Code 并逐字节核验 SHA-256",
                        "准备容器内时区与地区语言组件"
                    ],
                    preserved:["现有环境节点与出口设置","账号与历史对话","日常 Clash 与 Mac 网络"],
                    cautionTitle:"网络较慢时",
                    cautionBody:"Linux 版 Claude 程序约 200 MB。如果当前网络下载缓慢，也可以取消后在页面中点击“从文件导入…”导入已拷来的程序文件。",
                    confirmLabel:m.confirmationAction(args),
                    onCancel:{m.pending=nil},
                    onConfirm:{let current=args;m.pending=nil;executePending(current)}
                )
            } else if args.prefix(2)==["desktop","vz-migrate-env"] {
                CareConfirmSheet(
                    icon:"arrow.left.arrow.right.circle.fill",
                    tone:.active,
                    title:m.confirmationTitle(args),
                    lead:"把当前隔离容器环境的运行时绑定从旧引擎切换为内置 Apple 虚拟机。",
                    steps:[
                        "确认该环境没有运行中的隔离容器会话",
                        "把该环境的运行时绑定切换为内置 Apple 虚拟机",
                        "继续沿用宿主机目录中的 Linux 设备身份、.credentials.json 登录与对话记录"
                    ],
                    preserved:["Linux 设备身份（100% 保留）","宿主机 .credentials.json 登录","项目记录、历史对话与固定出口"],
                    cautionTitle:"数据范围说明",
                    cautionBody:"只切换运行时绑定，不会拷贝旧引擎容器 home 数据卷里的文件（例如你在容器内自行安装的额外工具或容器全局 Git 设置）。旧引擎中的原数据卷会原样保留，方便需要时核对；切换前请先保存并关闭这个环境的容器终端、Cindy 任务和专用 VSCode。",
                    confirmLabel:m.confirmationAction(args),
                    onCancel:{m.pending=nil},
                    onConfirm:{let current=args;m.pending=nil;executePending(current)}
                )
            } else if args.prefix(2)==["desktop","strict-cleanup"] {
                CareConfirmSheet(
                    icon:"trash.fill",
                    tone:.danger,
                    title:m.confirmationTitle(args),
                    lead:"永久删除“\(m.configurationTitle)”的隔离容器对象、内部网络与容器 home 数据卷。",
                    steps:[
                        "确认该环境没有运行中的隔离容器（内置虚拟机休眠时会先唤醒核对）",
                        "永久移除该环境的容器、内部网络与容器 home 数据卷",
                        "验证删除完成并刷新容器状态"
                    ],
                    preserved:["宿主机 .claude 登录与历史对话","设备身份、节点与本机项目源码","其他独立环境与内置虚拟机本体"],
                    cautionTitle:"清理范围说明",
                    cautionBody:"容器 home 数据卷中自行写入的缓存和文件将被永久删除且不可撤销；宿主机保存的 Claude 登录（.credentials.json）与对话记录保留。如仍存在旧版（0.34）留在卷内的历史登录，会随卷一并清除。请先退出该环境的容器终端和 Cindy 任务。",
                    confirmLabel:m.confirmationAction(args),
                    onCancel:{m.pending=nil},
                    onConfirm:{let current=args;m.pending=nil;executePending(current)}
                )
            } else if args.first=="desktop-switch-stop-all" {
                let target = args.count>1 ? m.environmentTitle(args[1]):m.configurationTitle
                CareConfirmSheet(
                    icon:"arrow.left.arrow.right.circle.fill",
                    tone:.active,
                    title:m.confirmationTitle(args),
                    lead:"将按安全顺序停止旧环境的隔离容器、专用 Firefox 与后台保护，完成后自动切换到“\(target)”。",
                    steps:m.environmentSwitchStopStepLabels,
                    preserved:["两边环境的账号与历史对话","各自的出口节点与设备身份","日常 Clash 与 Mac 网络"],
                    cautionTitle:"切换前请留意",
                    cautionBody:"不会替你强行关闭 VSCode 或终端窗口；请确认专用 Firefox 中没有未保存的网页表单。",
                    confirmLabel:m.confirmationAction(args),
                    onCancel:{m.pending=nil},
                    onConfirm:{let current=args;m.pending=nil;executePending(current)}
                )
            } else {
                let isSaveRestart = args == ["desktop-save-restart"]
                let isUpdate = args == ["desktop-update"]
                let isTransitRefresh = args == ["desktop-transit-refresh"]
                let isDevAccel = args == ["desktop-dev-accel-save"]
                let willStop = (isSaveRestart || isTransitRefresh || isDevAccel) ? (m.configured && m.workbenchCanStop) : m.workbenchCanStop
                let prepareStepLabel = m.isContainerBackend ? "准备浏览器与保护（专用 Firefox 与隔离容器启动器）":"准备专用程序（Claude、插件与 Firefox）"
                let reprepareStepLabel = m.isContainerBackend ? "重新准备浏览器与保护（同步新配置校验）":"重新准备专用程序（同步新配置校验）"
                let steps:[String] = {
                    let prefix = willStop ? ["停止当前保护"]:[]
                    if isSaveRestart {return prefix + ["保存这套连接设置",prepareStepLabel,"写入后台保护设置","启动保护并检查实际出口"]}
                    if isTransitRefresh {return prefix + ["从物理网卡查询并固定同名中转入口的公网 IPv4",reprepareStepLabel,"写入后台保护设置","启动保护并核验最终出口 IP 与国家"]}
                    if isDevAccel {return prefix + ["保存开发下载加速白名单",reprepareStepLabel,"写入后台保护设置","启动保护并核验最终出口"]}
                    return prefix + [prepareStepLabel,"写入后台保护设置","启动保护并检查实际出口"]
                }()
                let lead:String = {
                    if isUpdate {return "CC Care 更新后，“\(m.configurationTitle)”的后台保护还在用旧程序。确认一次自动完成，通常约一两分钟，出错会停在那一步并说明原因。"}
                    if isTransitRefresh {return "只更新两跳第一跳中转节点的最新入口地址，自动完成重新准备与启动；如果当前地址已是最优则无需重启。最终出口 VPS 保持不变。"}
                    if isDevAccel {
                        if m.devAccelPendingCategories.isEmpty {
                            return "将关闭开发下载加速，所有公开代码／包仓库恢复经固定出口 VPS 访问。确认后自动完成重新准备并重启保护。"
                        }
                        if m.devAccelPendingVia == "transit" && m.connectionBaseline.transit != nil {
                            return "仅所选公开代码／包仓库的精确 HTTPS(443) 域名走第一跳中转单跳；Claude、Anthropic 及其他所有流量仍严格锁定在最终出口 VPS。确认后自动完成重新准备并重启保护。"
                        }
                        return "仅所选公开代码／包仓库的精确 HTTPS(443) 域名由 Guard 经本机普通网络发出（开启日常 Clash TUN 时自动走日常分流）；Claude、Anthropic 及其他所有流量仍严格锁定在固定出口 VPS。确认后自动完成重新准备并重启保护。"
                    }
                    return "确认一次依次完成，通常约一两分钟。每一步仍由核心独立检查，出错会停在对应步骤并给出处理入口。"
                }()
                let preserved:[String] = {
                    if isSaveRestart {return ["账号与登录资料","受管设备身份","日常 Clash、TUN 与 Mac 网络"]}
                    if isTransitRefresh {return ["最终出口 VPS 与预期国家","账号与登录资料","受管设备身份","日常 Clash 与 Mac 网络"]}
                    if isDevAccel {return ["Claude 最终出口 VPS 锁定","账号与登录资料","受管设备身份","日常 Clash 与 Mac 网络"]}
                    return ["已选出口节点","账号与登录资料","受管设备身份","日常 Clash 与 Mac 网络"]
                }()
                let showCaution = willStop || isTransitRefresh || isDevAccel
                let cautionBody = DesktopText.runKeepsClaudeTasks + (willStop ? m.appRoutingStopNote(m.env):"")
                CareConfirmSheet(
                    icon:(isUpdate || isTransitRefresh) ? "arrow.triangle.2.circlepath.circle.fill":"shield.lefthalf.filled",
                    tone:.attention,
                    title:m.confirmationTitle(args),
                    lead:lead,
                    steps:steps,
                    preserved:preserved,
                    cautionTitle:showCaution ? "开始前请留意正在运行的窗口":"",
                    cautionBody:showCaution ? cautionBody:"",
                    confirmLabel:m.confirmationAction(args),
                    onCancel:{m.pending=nil},
                    onConfirm:{let current=args;m.pending=nil;executePending(current)}
                )
            }
        }
    }
    var body:some View {
        observedNetwork.onChange(of:m.page){_,page in changedPage(page)}.accentColor(.careAccent).preferredColorScheme(.light)
            .alert(m.pending.map(m.confirmationTitle) ?? "确认操作",isPresented:Binding(get:{m.pending != nil && !m.pendingUsesStructuredSheet},set:{if !$0{m.pending=nil}})) {
                Button("取消",role:.cancel){m.pending=nil}
                Button(m.pending.map(m.confirmationAction) ?? "确认继续"){guard let args=m.pending else{return};m.pending=nil;executePending(args)}
            } message:{Text(m.pending.map(m.confirmationText) ?? "")}
            .sheet(isPresented:Binding(get:{m.pending != nil && m.pendingUsesStructuredSheet},set:{if !$0{m.pending=nil}})){structuredConfirmSheet}
            .sheet(isPresented:$newConfiguration){newConfigurationSheet}
            .sheet(isPresented:$m.backendMigrationSheet){BackendMigrationSheet(openEnvironment:{m.requestEnvironmentSelection($0)}).environmentObject(m)}
            .sheet(isPresented:$m.orcaSetupSheet){OrcaSetupSheet(openRuntime:{m.orcaSetupSheet=false;jump(.claude,tab:"运行环境")},openAccount:{m.orcaSetupSheet=false;jump(.claude,tab:"账号与登录")}).environmentObject(m)}
            .sheet(isPresented:$paletteOpen,onDismiss:{searchText=""}){commandPalette}
            .sheet(isPresented:$showEnvironmentRename){environmentRenameSheet}
            .sheet(item:$m.environmentDeletion){_ in environmentDeletionSheet}
            .sheet(isPresented:Binding(get:{m.dataSheet && m.dataPreview?.environment==m.env},set:{if !$0 {m.dataSheet=false}})){dataPreviewSheet}
            .sheet(isPresented:Binding(get:{!m.transferSheet.isEmpty},set:{if !$0 {m.transferSheet=""}})){transferSheetView}
    }
    var header:some View {
        HStack(alignment:.center,spacing:12) {
            if isGlobalPage {
                VStack(alignment:.leading,spacing:3) {
                    Text(pageTitle).font(.system(size:19,weight:.semibold)).tracking(-0.3)
                    Text(m.page=="管理归档环境" ? "归档的环境保留全部资料；恢复后重新检查连接即可使用。":"这里的设置作用于整台 Mac 或所有环境。单个环境的内容，请在左侧选择环境后查看。").font(.caption).foregroundStyle(.secondary)
                }
            } else {
                Text(m.configurationTitle).font(.system(size:19,weight:.semibold)).tracking(-0.3).lineLimit(1)
                CareNow {now in let status=m.workbenchStatus(now);statusPill(status.pill,tone:status.tone)}
            }
            Spacer(minLength:12)
            // The workbench card owns stop; other pages keep a reachable one here.
            if currentSection != .work && currentSection != .settings && m.page != "管理归档环境" && m.workbenchCanStop {
                Button("停止保护…",systemImage:"stop.circle"){m.requestProtectionStop()}.disabled(m.busy).help("停止“"+m.configurationTitle+"”的保护，不停止其他环境。")
            }
            Button{paletteOpen=true}label:{HStack(spacing:8){Image(systemName:"magnifyingglass");Text("搜索功能");Spacer(minLength:16);Text("⌘K").font(.caption).foregroundStyle(.tertiary)}.frame(width:150)}
                .keyboardShortcut("k",modifiers:.command).help("按名称或用途查找功能")
            if let item=m.currentEnvironment,currentSection != .settings,m.page != "管理归档环境" {
                Menu {
                    Button("修改名称…"){renameEnvironmentID=item.environment;renameEnvironmentLabel=item.label;showEnvironmentRename=true}
                    if item.archived {Button("恢复环境…"){m.request(["desktop","environment-restore",item.environment])}}
                    else if item.state != "deleting" {Button("归档环境…"){m.request(["desktop","environment-archive",item.environment])}.disabled(item.running)}
                    Divider()
                    Button(item.state == "deleting" ? "继续删除…":"彻底删除…",role:.destructive){m.previewEnvironmentDeletion(item.environment)}.disabled(item.running)
                }label:{Image(systemName:"ellipsis")}.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().disabled(m.busy).help("改名、归档或删除这个环境")
            }
        }.padding(.horizontal,28).padding(.top,26).padding(.bottom,10)
    }
    @ViewBuilder var activeRunReturnBanner:some View {
        let hasSetupRun = m.setupRun != nil
        let hasStrictBuild = m.busy && !m.strictBuildProgress.isEmpty
        let onSetupPage = m.page == "设置向导"
        let onWorkbenchRun = currentSection == .work && !isGlobalPage && m.visibleSetupRun != nil
        let onStrictSoftwarePage = currentSection == .settings && settingsTab == "严格模式"
        if (hasSetupRun && !onSetupPage && !onWorkbenchRun) || (hasStrictBuild && !hasSetupRun && !onStrictSoftwarePage && !onSetupPage) {
            let label = !m.strictBuildProgress.isEmpty ? m.strictBuildProgress : (m.setupRun.map{setupRunText($0).0} ?? m.progress)
            let pct = (m.strictBuildFraction ?? m.pluginInstallFraction).map{" · \(Int(($0*100).rounded()))%"} ?? ""
            HStack(spacing:10) {
                CareSpinner(color:.careAccent,lineWidth:1.8).frame(width:13,height:13)
                Text(label + pct).font(.callout.weight(.medium)).foregroundStyle(Color.careInk).lineLimit(1).truncationMode(.tail)
                Spacer(minLength:8)
                Button("回到进度") {
                    if hasSetupRun {m.page="设置向导"} else {jump(.settings,tab:"严格模式")}
                }.buttonStyle(.carePrimarySmall)
            }.padding(.horizontal,14).padding(.vertical,10)
                .background(Color.careAccent.opacity(0.07),in:RoundedRectangle(cornerRadius:CareMetrics.sectionRadius,style:.continuous))
                .overlay(RoundedRectangle(cornerRadius:CareMetrics.sectionRadius,style:.continuous).strokeBorder(Color.careAccent.opacity(0.22),lineWidth:1))
                .transition(.opacity.combined(with:.offset(y:-4)))
        }
    }
    @ViewBuilder var environmentViewingBanner:some View {
        if !m.otherRunningEnvironments.isEmpty && m.requestedEnvironment.isEmpty {
            CareBanner(title:"正在查看“"+m.configurationTitle+"”，还没有切换运行环境。",detail:m.otherRunningEnvironments.map(\.label).joined(separator:"、")+(m.catalogIsFresh ? "仍有保护或专用窗口在运行。可以查看设置；切换前会重新检查。":"上次记录显示有保护或专用窗口在运行；正在刷新状态。"),tone:.active) {
                Button("切换到这个环境"){m.requestEnvironmentUse()}.disabled(m.busy)
            }
        }
    }
    var taskBar:some View {
        let hasDraftBanner = m.configured && m.hasConfigurationDraft && m.page != "设置向导" && !showsNodeChangeBar && m.visibleSetupRun==nil
        let isActive = m.busy || m.failed || showDetails || m.accountAttentionRequired || m.browserProtectionNeedsRecheck
        return VStack(alignment:.leading,spacing:0) {
            if hasDraftBanner {
                CareBanner(title:"有 \(m.configurationChanges.count) 项修改尚未生效",detail:"草稿已保留，正在使用的设置还没有更换。",tone:.attention) {
                    Button("放弃修改"){m.discardConfigurationChanges()}.buttonStyle(.careQuiet)
                    Button("查看这次改动"){perform(.reviewChanges)}.buttonStyle(.carePrimary)
                }.padding(.horizontal,28).padding(.vertical,10).disabled(m.busy)
            }
            if isActive || !showsNodeChangeBar {
                Divider()
                if m.busy && (m.strictBuildFraction != nil || m.pluginInstallFraction != nil || !m.strictBuildProgress.isEmpty) {
                    let barFraction = m.strictBuildFraction ?? m.pluginInstallFraction
                    let barTitle = !m.strictBuildProgress.isEmpty ? m.strictBuildProgress : (!m.pluginInstallProgress.isEmpty ? m.pluginInstallProgress : m.progress)
                    CareDownloadProgressBar(title:barTitle,fraction:barFraction,active:true)
                        .padding(.horizontal,28).padding(.top,8).padding(.bottom,4)
                        .transition(.opacity)
                }
                HStack(alignment:.center,spacing:10) {
                    if m.busy {CareSpinner(color:.careAccent,lineWidth:1.8).frame(width:13,height:13)}
                    else if m.failed {Image(systemName:"exclamationmark.circle.fill").foregroundStyle(CareTone.attention.color)}
                    else {Image(systemName:"checkmark.circle").font(.caption).foregroundStyle(.tertiary)}
                    Text(m.progress).font(isActive ? .callout:.caption).foregroundStyle(isActive ? Color.primary:.secondary).lineLimit(isActive ? 2:1).fixedSize(horizontal:false,vertical:true).frame(maxWidth:.infinity,alignment:.leading)
                    if m.busy {Button(m.cancellable ? "停止":"本步完成后停止"){m.cancel()}.buttonStyle(.careQuiet).controlSize(.small)}
                    if m.accountAttentionRequired && !m.busy {Button("查看账号"){m.openAccountManagement()}.buttonStyle(.careQuiet).controlSize(.small)}
                    if m.browserProtectionNeedsRecheck && !m.busy {Button(m.browserProgramNeedsRecovery ? "恢复保护…":"重新启动并检查…"){m.requestBrowserProtectionRecheck()}.buttonStyle(.carePrimary).controlSize(.small)}
                    else if m.failed && !m.lastArgs.isEmpty {Button("重试"){m.request(m.lastArgs)}.buttonStyle(.careQuiet).controlSize(.small)}
                    Button(showDetails ? "收起记录":"操作记录"){withAnimation(CareMotion.quick){showDetails.toggle()}}.buttonStyle(.plain).font(.caption).foregroundStyle(.secondary)
                }.padding(.horizontal,28).padding(.vertical,isActive ? 9:5)
                if showDetails {
                    ScrollView{Text(m.clean(m.output)).font(.system(.caption,design:.monospaced)).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading)}.frame(height:140).padding(.horizontal,28).padding(.bottom,14).transition(.opacity)
                }
            }
        }.background(Color.careCanvas).careAnimation(CareMotion.quick,value:isActive)
    }
    var softwareStep:some View {
        VStack(alignment:.leading,spacing:CareMetrics.pageSpacing) {
            if !m.usesPrivateConnection {proxyClientCard}
            CareGroup(title:"需要的软件",detail:m.usesPrivateConnection ? "不需要安装 Clash、Node 或 Homebrew":"外部兼容模式还需要所选 Clash 客户端",trailing:{
                Button(m.discoveryComplete ? "重新检查软件":"检查本机软件"){m.run(["desktop","discover"])}.controlSize(.small).disabled(m.busy)
            }) {
                if m.discoveryComplete && m.requiredSoftware.isEmpty {CareText("没有读到软件检查结果，请点右上角的“重新检查软件”。")}
                else if m.discoveryComplete {
                    ForEach(Array(m.requiredSoftware.enumerated()),id:\.element.id) {index,item in
                        if index>0 {CareDivider()}
                        CareStatusRow(item.title,item.detail,ready:item.ready,unknown:false) {softwareFix(item)}
                    }
                } else {CareText("点右上角“检查本机软件”，看看这台 Mac 已经装了哪些。只读取安装位置，不修改任何东西。")}
                CareDivider()
                CareMore("手动选择软件位置") {
                    if m.isContainerBackend {
                        manualPath("Firefox 程序（登录与网页版）",\.firefox,app:true)
                        Divider()
                        panelNote("纯容器模式下不需要 Mac 版 Claude 程序；仅在使用专用 VSCode 面板时需要下面两项：")
                        manualPath("VSCode（code，可选）",\.code)
                        manualPath("Claude 插件文件夹（可选）",\.extensionPath,directory:true)
                    } else {
                        manualPath("VSCode（code）",\.code)
                        manualPath("Claude 插件文件夹",\.extensionPath,directory:true)
                        manualPath("Claude 程序",\.binary)
                        manualPath("Firefox 程序",\.firefox,app:true)
                    }
                    panelNote("插件准备时会检查实际内容，手动选择不能跳过版本检查。")
                }
            }
            managedExtensionCard
        }
    }
    /// Only missing software gets a fix; installed items stay quiet.
    @ViewBuilder func softwareFix(_ item:SoftwareItem)->some View {
        if !item.ready {
            switch item.id {
            case "code":Button("下载 VSCode…"){m.browse("https://code.visualstudio.com/download")}
            case "firefox":Button("下载 Firefox…"){m.browse("https://www.mozilla.org/firefox/new/")}
            default:EmptyView()
            }
        }
    }
    var nodeStep:some View {
        VStack(alignment:.leading,spacing:CareMetrics.pageSpacing){
            CareGroup(title:"Claude 使用哪个节点？",detail:"由所选客户端提供",trailing:{
                HStack(spacing:8){Button("读取节点"){m.readProxyNodes()};Button("打开 "+m.proxyClientTitle){m.openProxyClient()}}.controlSize(.small)
            }){
                if !m.proxyClientConfirmed {
                    CareRow("客户端","请先选择正在使用的 Clash 客户端。"){Button("返回选择 Clash 客户端"){m.openSetupJourney();m.showJourneyStep(0)}}
                    CareDivider()
                }
                else if m.socket.isEmpty && m.controllerURL.isEmpty {
                    CareText("点击“读取节点”会重新检测 "+m.proxyClientTitle+" 的控制接口。请保持它的代理内核运行；不会修改订阅或切换节点。")
                    CareDivider()
                }
                CareRow("节点来源",""){
                    Picker("节点来源",selection:$m.nodeProviderSelection) {
                        ForEach(m.nodeSources,id:\.self){source in Text(source.isEmpty ? "普通节点":"来源："+source).tag(source)}
                        if !m.nodeSources.contains(m.nodeProvider) {Text("来源："+m.nodeProvider+"（当前不可用，请重新读取）").tag(m.nodeProvider).disabled(true)}
                    }.labelsHidden().frame(maxWidth:320)
                }
                CareDivider()
                CareRow("具体节点",""){
                    Picker("具体节点",selection:$m.nodeSelection) {
                        if m.node.isEmpty {Text("请选择这个来源里的具体节点").tag("")}
                        else if !m.nodesInSelectedSource.contains(where:{$0.id==m.nodeSelection}) {Text(m.node+"（待检查）").tag(m.nodeSelection).disabled(true)}
                        ForEach(m.nodesInSelectedSource){item in Text(item.name).tag(item.id)}
                    }.labelsHidden().frame(maxWidth:320)
                }
                if !m.node.isEmpty {CareDivider();CareRow("已选来源",m.selectedNodeSource)}
            }.careFootnote("选定后，Claude 固定使用这个出口节点。不要选“自动选择”或“负载均衡”。")
            if m.selectedSourceUnavailable {CareBanner("没有读到“"+m.nodeProvider+"”的可用节点",detail:"来源选择仍然保留，请先在 Clash 更新并重载，再重新读取；不会自动改选普通节点。",tone:.attention)}
            else if m.selectedNodeMissing {CareBanner("当前来源没有找到已选节点",detail:"请在 Clash 更新并重载后重新读取；同名的其他来源不会自动替代它。",tone:.attention)}
            CareGroup(title:"出口国家",detail:"这个节点应该从哪个国家或地区出口？"){
                CareRow("出口国家",""){
                    Picker("预期出口",selection:$m.country){Text("请选择").tag("");ForEach(["US","JP","SG","HK","TW","CA","GB","DE","KR","AU"],id:\.self){code in Text(countryName(code)).tag(code)};if !["","US","JP","SG","HK","TW","CA","GB","DE","KR","AU"].contains(m.country){Text(m.country).tag(m.country)}}.labelsHidden().frame(maxWidth:320)
                }
                CareDivider()
                CareMore("其他国家或地区"){TextField("填写两位国家代码",text:$m.country).frame(maxWidth:240)}
            }.careFootnote("国家需要你确认，CC Care 不按节点名称猜测。"+(m.configured ? "修改先保留为草稿。在当前流程预览并保存后，继续完成准备与检查。":""))
            CareGroup {
                CareMore("添加另一份节点订阅") {
                    note("先在 Clash 的当前订阅关联额外节点覆写，再重载。回来点击“读取节点”，选择标有“来源：isp_2”的实际节点；isp_2 是来源名称，不是具体节点名。")
                    note("机场分流继续使用原设置。CC Care 会为选中的节点生成自己的专用出口，不需要改 AI、Google 等日常分组的当前选择。")
                    CareMoreAction("需要先在客户端里关联并重载。"){Button("打开 "+m.proxyClientTitle){m.openProxyClient()}}
                }
                CareDivider()
                CareMore("手动输入节点、控制接口和端口") {
                    TextField("节点完整名称",text:$m.node);TextField("节点来源（普通节点留空，例如 isp_2）",text:$m.nodeProvider);note("来源填当前 Clash 的 provider 标识，不是订阅网址。手动输入也需要后续检查通过。");field("控制接口（Unix socket，与下面 URL 二选一）",\.socket);TextField("本机控制接口 URL，例如 http://127.0.0.1:9090",text:$m.controllerURL);field("控制器密钥文件；无需认证时留空",\.secret);TextField("Clash 专用入口 URL",text:$m.upstream);TextField("后台保护端口",text:$m.port);note("这些不是订阅地址。通常由检测填入，端口冲突时才需要改。")
                }
                CareDivider()
                CareMore("生成覆写脚本 / 检查旧版保护脚本（需手动导入）") {ispSourceTools}
            }
        }
    }
    func workflowProgress(_ w:SetupProgress) -> some View {
        VStack(alignment:.leading,spacing:10){
            HStack {
                Text(w.state=="completed" ? "专用程序已准备":w.next<w.steps.count ? "当前："+w.steps[w.next].label:"设置进度").font(.callout.weight(.semibold))
                Spacer()
                Text("\(w.next) / \(w.total)").font(.caption).monospacedDigit().foregroundStyle(.secondary)
            }
            ProgressView(value:Double(w.next),total:Double(max(1,w.total))).tint(accent)
            if w.state=="failed" {
                Label("这一步没有完成，原因在页面上方。已完成的步骤会保留。",systemImage:"exclamationmark.circle.fill").font(.callout).foregroundStyle(.red).fixedSize(horizontal:false,vertical:true)
                if m.canRetryPreparation {panelActions {EmptyView()} primary:{Button("重新检查并继续"){m.retryPreparation()}.buttonStyle(.carePrimary).disabled(m.busy)}}
            }
            if w.next==0 && ["pending","failed"].contains(w.state) && !w.ownerRunning && m.dedicatedEngine {
                panelNote("如果保存步骤失败，或升级后无法继续，可以检查缺少的程序设置，再从头检查保护。不用重新选择节点。")
                if let plan=m.workflowRepairPlan,plan.workflowID==w.id,plan.environment==m.env {
                    Text(plan.changes.isEmpty ? "程序设置已经一致，将重新开始检查。":"将补存："+plan.changes.map{$0=="binary" ? "Claude 程序路径":"插件位置"}.joined(separator:"、")).font(.callout)
                    Text(m.clean(plan.binary)).font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
                    panelNote("保留节点、设备身份与账号资料。不修改 Clash 或系统网络。")
                    panelActions {action("重新检查设置",["desktop","workflow-repair-plan",w.id])} primary:{action("保存设置并重新准备",["desktop","workflow-repair-apply",w.id,plan.id],write:true).buttonStyle(.carePrimary)}
                } else {
                    panelActions {EmptyView()} primary:{action("检查并修复设置",["desktop","workflow-repair-plan",w.id])}
                }
            }
            if !["completed","abandoned"].contains(w.state) {
                if w.ownerRunning {panelNote("另一个准备进程仍在运行，请等待它结束后再继续。",tone:.orange)}
                panelNote("结束流程会保留已经完成的修改。需要撤销，请到“资料与备份”的修改记录。")
                panelActions {
                    action("结束这次流程",["desktop","workflow-abandon",w.id],write:true).disabled(w.ownerRunning)
                } primary:{
                    if w.state != "failed" {action("继续上次设置",["desktop","workflow-resume",w.id],write:true).buttonStyle(.carePrimary).disabled(w.ownerRunning)}
                }
            }
            panelMore("查看每一步") {
                ForEach(Array(w.steps.enumerated()),id:\.offset){i,step in Label(step.label,systemImage:i<w.next ? "checkmark.circle.fill":"circle").font(.callout).foregroundStyle(i<w.next ? accent:.secondary)}
            }
        }
    }
    var deploymentCard:some View {
        CarePanel(highlighted:true) {
            panelHeader(m.dedicatedEngine ? "写入后台设置":"确认改动，写入 Clash",m.dedicatedEngine ? "只写入这个环境的后台保护设置，不写入 Clash 脚本，也不需要重载订阅。":"CC Care 会自动写入。原文件会保存到修改记录，需要时可恢复。")
            if m.configured {
                panelNote("写入前请先保存工作，退出这个环境打开的 Claude 终端、VSCode 和 Firefox，再停止保护。停止不会关闭 Clash，也不更改日常上网的 TUN 或系统代理；账号、节点和已完成的准备都会保留。")
                CareNow {now in
                    HStack(spacing:6) {
                        Image(systemName:m.backgroundLoaded==false ? "checkmark.circle":"info.circle").foregroundStyle(m.backgroundLoaded==false ? accent:.secondary)
                        Text(m.backgroundLoaded==false ? "后台保护未加载，可以写入；写入时仍会再次检查。":m.backgroundTitle(now)).foregroundStyle(.secondary)
                        Button("刷新"){m.run(["desktop","live-status",m.env])}.buttonStyle(.plain).foregroundStyle(.careAccent).disabled(m.busy)
                    }.font(.caption)
                }
            }
            if !m.deploymentPlanID.isEmpty {
                if m.fileChanges.isEmpty {panelNote("文件已经符合当前设置，本次无需修改。继续后仍要检查实际连接。")}
                else {
                    VStack(alignment:.leading,spacing:0) {
                        ForEach(Array(m.fileChanges.enumerated()),id:\.element.id) {index,item in
                            if index>0 {Divider()}
                            HStack(spacing:10) {Image(systemName:item.kind=="script" ? "network":"doc.text").foregroundStyle(accent).frame(width:18);Text(item.title).font(.callout);Spacer();Text(item.action=="create" ? "新增":"更新").font(.caption).foregroundStyle(.secondary)}.padding(.vertical,7)
                        }
                    }
                }
                if let reference=m.deploymentScriptPreview {
                    HStack(spacing:8) {ScriptPreviewButton(reference:reference,environment:m.env,title:"查看完整脚本",comparison:false);ScriptPreviewButton(reference:reference,environment:m.env,title:"查看修改前后",comparison:true)}.controlSize(.small)
                }
                if !m.dedicatedEngine {panelNote(m.proxyReloadInstruction)}
            }
            // The stop action stays beside the write action (0.19.2).
            panelActions {
                if m.configured {Button("停止保护…"){m.requestProtectionStop()}.disabled(m.busy)}
            } primary:{
                if m.deploymentPlanID.isEmpty {action(m.dedicatedEngine ? "查看后台设置":"查看 Clash 改动",m.deploymentArgs(false)).buttonStyle(.carePrimary).disabled(!m.canPreviewDeployment)}
                else {action(m.fileChanges.isEmpty ? "确认配置，继续检查":"备份并写入以上改动",m.deploymentArgs(true),write:true).buttonStyle(.carePrimary)}
            }
            if !m.deploymentPlanID.isEmpty {
                panelMore("文件位置与重新预览") {
                    ForEach(m.fileChanges){item in Text(m.clean(item.path)).font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)}
                    action(m.dedicatedEngine ? "重新查看后台设置":"重新查看 Clash 改动",m.deploymentArgs(false))
                    panelNote("预览后文件发生变化时会停止写入，要求重新检查。")
                }
            }
        }
    }

    @ViewBuilder var browserMeasurementCard:some View {
        if !m.browserCheckOutput.isEmpty {
            VStack(alignment:.leading,spacing:10) {
                note("这些结果来自专用浏览器实际打开的本机检查页。没有访问 Claude，没有读取 Cookie。")
                if let r=m.browserCheck {
                    CareGroup {
                        CareStatusRow("浏览器",r.observations.browser+" "+String(r.observations.browserMajor)+" · "+r.observations.platform,ready:r.checks.firefox,unknown:false)
                        CareDivider()
                        CareStatusRow("WebRTC",r.checks.webRTCDisabled ? "页面无法使用 WebRTC 接口":"页面仍可使用 WebRTC 接口，需要检查设置",ready:r.checks.webRTCDisabled,unknown:false)
                        CareDivider()
                        CareStatusRow("页面时区",r.observations.timezone+" · UTC 偏移 "+String(r.observations.utcOffsetMinutes)+" 分钟",ready:r.checks.timezoneMatchesExit==true,unknown:r.checks.timezoneMatchesExit==nil)
                        if let expected=r.expectedRegion?.timezone {CareText("出口应使用："+expected)}
                        else {CareText("这份检查没有出口时区证据。旧版 UTC / Reykjavik 读数不能当成与当前节点匹配。")}
                        CareDivider()
                        CareStatusRow("页面语言",r.observations.languages.joined(separator:"、"),ready:r.checks.languageMatchesRegion==true,unknown:r.checks.languageMatchesRegion==nil)
                        CareDivider()
                        CareStatusRow("地区格式",r.observations.intlLocale ?? "尚未取得",ready:r.checks.localeMatchesRegion==true,unknown:r.checks.localeMatchesRegion==nil)
                        CareDivider()
                        CareStatusRow("请求语言",r.observedAcceptLanguage ?? "尚未取得检查请求的语言头",ready:r.checks.acceptLanguageMatchesRegion==true,unknown:r.checks.acceptLanguageMatchesRegion==nil)
                        if let timezone=r.observations.workerTimezone {CareDivider();CareStatusRow("网页后台时区",timezone,ready:r.checks.workerTimezoneMatchesExit==true,unknown:r.checks.workerTimezoneMatchesExit==nil)}
                        if let languages=r.observations.workerLanguages {CareDivider();CareStatusRow("网页后台语言",languages.joined(separator:"、")+(r.observations.workerLocale.map{" · "+$0} ?? ""),ready:r.checks.workerLanguageMatchesRegion==true,unknown:r.checks.workerLanguageMatchesRegion==nil)}
                        CareDivider()
                        CareStatusRow("网页定位",r.checks.geolocationBlocked==true ? "检查页无法取得定位：接口不可用或权限已拒绝":"尚未证实拒绝定位 · "+(r.observations.geolocationPermission ?? "未知"),ready:r.checks.geolocationBlocked==true,unknown:r.checks.geolocationBlocked==nil)
                        CareDivider()
                        CareStatusRow("地区特征字体",regionalFontText(r),ready:r.checks.regionalFontsHidden==true,unknown:r.checks.regionalFontsHidden==nil)
                        CareDivider()
                        CareRow("Canvas 重复渲染",renderingText(r.observations.canvasConsistent))
                        CareDivider()
                        CareRow("离线音频重复渲染",renderingText(r.observations.audioConsistent))
                        CareDivider()
                        CareRow("专用资料目录",r.checks.profileStorageOwned.map{$0 ? "归属记录相符，常见存储位置没有链接到别处":"未通过：归属或存储位置异常"} ?? "未能核对")
                        CareText("只比较本页两次渲染，不保存图像、音频或哈希。结果不同可能来自隐私保护。目录检查不读取网站资料，也不能证明账号不可关联。")
                        if let c=r.configuration {CareDivider();CareStatusRow("浏览器配置",c.settingsMatch ? "设置文件与 CC Care 预期一致 · 代理端口 \(c.expectedProxyPort)":"设置文件与预期不一致，需要重新准备",ready:c.settingsMatch,unknown:false)}
                        if let c=r.configuration,let supported=c.cliHandoffSupported {CareDivider();CareStatusRow("浏览器转交",supported ? "当前 Claude 程序在已检查范围内 · "+(c.cliHandoffVersion ?? ""):"当前 Claude 程序未在已检查范围内，需要检查支持版本",ready:supported,unknown:false)}
                        if let g=r.guard {CareDivider();CareStatusRow("连接记录",g.fresh ? "后台保护当前有有效的连接检查记录；此项只来自后台保护，未测量浏览器所有请求":"连接检查记录不可用或已过期",ready:g.fresh,unknown:false)}
                    }
                    note("测量时间："+r.measuredAt+"。本页分别检查出口时区、语言与定位；浏览器文件设置正确不代替网页实际读数。")
                } else {CareBanner("检查结果无法完整解析，请查看技术详情。",tone:.attention)}
                note("网页读数不等于所有网络都通过验证。DNS、UDP、系统 IPv6、真实 OAuth 以及网页版聊天功能仍需分别验收。")
            }
        }
    }
    func renderingText(_ result:Bool?)->String {
        result.map{$0 ? "两次一致":"两次不同"} ?? "未取得有效读数"
    }
    func regionalFontText(_ r:BrowserCheckReport)->String {
        let names=(r.observations.fontsVisible ?? []).joined(separator:"、")
        switch r.checks.regionalFontsHidden {
        case true?:return "网页探测不到常见的中文办公字体"
        case false?:return "网页可以探测到 \((r.observations.fontsVisible ?? []).count) 个：\(names)。这是网页能看到的字体，美区环境很少出现；不用的可以在“字体册”里停用。"
        case nil:return "这次检查没有测量字体（旧版检查页）"
        }
    }
    @ViewBuilder var environmentSwitchCard:some View {
        if !m.requestedEnvironment.isEmpty {
            CarePanel(highlighted:true) {
                VStack(alignment:.leading,spacing:4) {
                    Text("准备切换到“"+m.environmentTitle(m.requestedEnvironment)+"”").font(.headline)
                    Text("切换会保留两边的登录和工作资料，不需要退出账号。先保存并退出旧窗口，再切换到目标环境。").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                }
                if m.environmentSwitchBlockers.isEmpty {note("切换前会检查其他环境的窗口和保护。窗口退出、保护停止后才能继续。")}
                ForEach(m.environmentSwitchBlockers){blocker in
                    CareItemRow(icon:"pause.circle",title:m.environmentTitle(blocker.environment),detail:blocker.reason,tone:.attention) {
                        if m.environmentCatalog.first(where:{$0.environment==blocker.environment})?.archived == true {
                            Button("恢复环境"){m.request(["desktop","environment-restore",blocker.environment])}
                        } else if ["guard","guard-service","private-engine","service-start"].contains(blocker.kind) {
                            Button("停止保护…"){m.request(["guard","stop","--env",blocker.environment])}
                        } else if blocker.kind=="browser" {
                            Button("退出专用 Firefox…"){m.request(["desktop","browser-close",blocker.environment])}
                        } else if blocker.kind=="strict-container" || blocker.action=="strict-stop" {
                            Button(blocker.kind=="strict-container" ? "停止隔离容器…":"唤醒虚拟机并清理遗留容器…"){m.request(["desktop","strict-stop",blocker.environment])}.buttonStyle(.careQuietSmall)
                        }
                    }
                }
                note(m.canOneClickStopAndSwitch ? "以上旧环境组件均可由 CC Care 按安全顺序依次停止并自动完成切换；两边账号、对话和节点全部保留。":"保存工作后退出列出的 VSCode 或 Claude 命令行；隔离容器、Firefox 和保护可用上面的按钮处理，完成后会自动重新检查。")
                HStack(spacing:8) {
                    Button("暂不切换"){m.clearEnvironmentSelectionIntent()}.buttonStyle(.careQuiet)
                    Spacer()
                    if m.canOneClickStopAndSwitch {
                        Button("重新检查并切换"){m.retryEnvironmentSelection()}.buttonStyle(.careQuiet)
                        Button("停止旧环境并切换…"){m.request(["desktop-switch-stop-all",m.requestedEnvironment])}.buttonStyle(.carePrimary)
                    } else {
                        if m.configured && (m.environmentSwitchBlockers.isEmpty || m.environmentSwitchBlockers.contains{$0.environment==m.env}) {Button("停止“"+m.configurationTitle+"”的保护…"){m.requestProtectionStop()}.buttonStyle(.careQuiet)}
                        Button("重新检查并切换"){m.retryEnvironmentSelection()}.buttonStyle(.carePrimary)
                    }
                }.disabled(m.busy)
            }
        }
    }
    var newConfigurationSheet:some View {
        CareSheet(title:"新建独立环境",lead:"先起个容易认的名字，再选择节点。软件安装文件可以共用，身份和登录资料不会从旧环境复制。") {
            TextField("环境名称，例如“新节点测试”",text:$newName).textFieldStyle(.roundedBorder)
            VStack(alignment:.leading,spacing:8){Label("生成一组新的受管设备身份",systemImage:"checkmark.circle");Label("新建 Claude、Firefox 和 VSCode 资料",systemImage:"checkmark.circle");Label("保留旧环境和它的全部资料",systemImage:"checkmark.circle")}.font(.callout)
            note("名称可以修改，内部编号由 CC Care 自动生成。新环境不等于换了一台 Mac，也不保证平台无法关联账号。")
        } footer: {
            Button("取消"){newConfiguration=false}.buttonStyle(.careQuiet).keyboardShortcut(.cancelAction)
            Spacer()
            Button("创建并选择节点"){newConfiguration=false;m.createEnvironment(newName)}.buttonStyle(.carePrimary).keyboardShortcut(.defaultAction).disabled(!Controller.validEnvironmentLabel(newName) || m.busy)
        }
    }
    var environmentRenameSheet:some View {
        CareSheet(title:"修改环境名称",lead:"只修改这里显示的名字。设备身份、节点、登录资料和正在运行的窗口都不会改变。",width:460) {
            TextField("环境名称",text:$renameEnvironmentLabel).textFieldStyle(.roundedBorder)
        } footer: {
            Button("取消"){showEnvironmentRename=false}.buttonStyle(.careQuiet).keyboardShortcut(.cancelAction)
            Spacer()
            Button("保存名称"){showEnvironmentRename=false;m.renameEnvironment(renameEnvironmentID,label:renameEnvironmentLabel)}.buttonStyle(.carePrimary).keyboardShortcut(.defaultAction).disabled(!Controller.validEnvironmentLabel(renameEnvironmentLabel) || m.busy)
        }
    }
    // 排查问题 points each symptom to the one place that handles it. Undo,
    // interrupted changes and deactivation belong to the environment's
    // 资料与备份 page; this page only links there.
    func symptomDetail(_ topic:String)->String {
        switch topic {
        case "打不开 VSCode":return "先选择项目文件夹。检查软件是否移动、Claude 插件是否更新，以及保护是否通过连接检查。"
        case "登录窗口没弹出":return "确认 Firefox 已安装、专用浏览器设置已保存。已有专用窗口时在原窗口继续；不要改用默认浏览器绕过错误。"
        case "换了节点":return m.usesPrivateConnection ? "到“连接与保护 › 更换节点”重新选择，或查看原来源更新。预览、保存、重新准备专用程序并写入后台设置，最后检查连接；不用重载 Clash。":"外部兼容模式：选定节点后，按顺序预览、写入、重载所选 Clash 并检查连接。"
        case "更新了 Claude 插件":return "先重新检测软件。只有已研究过的版本才能准备专用插件；未知版本不能直接跳过。"
        case "提示证书错误":return "运行证书诊断，分辨是 Mac 时间不对、当前网络在拦截 HTTPS，还是节点线路的问题。"
        case "休眠或换网络后连接暂停":return "CC Care 会在网络恢复后自动重新检查出口节点，通常几十秒内恢复，期间旧连接被关闭、不会走直连。仍显示暂停时点“重新检查连接”；不会自动换节点。"
        case "环境显示“待核实”":return "说明有一条运行记录无法确认进程是否还在，出于保守先拦住了启动。先退出这个环境的专用窗口再刷新；已经确认过期的旧浏览器记录会在下次启动时自动清理，不会误删正在运行的会话。"
        case "用不了 /usage 或订阅额度":return "默认拦截了 Claude 的非必要请求，用量查询也在其中。可以在“Claude 与账号 › 插件与设备保护”里为这个环境单独允许；改完需要重新准备专用程序并写入后台设置。"
        case "出口 IP 经常变化":return "连接页会在 48 小时内变化 3 次以上时提示。这是本地记录，不是账号风险评分；线路本身在轮换出口时，建议换成出口固定的节点。"
        case "隔离容器打不开":return "先在「设置与帮助 › 隔离容器软件」检查或准备内置 Apple 虚拟机与隔离镜像，再回到工作台点“重新检查”；容器里只能访问 HTTPS 网站，git 请用 HTTPS 地址。"
        case "日常上网断了":return "这是日常 Clash 的问题，不是 CC Care 的专用连接。先只读检查，再决定是否修复。"
        default:return m.usesPrivateConnection ? "先检查内置代理状态，以及物理网络接口是否还可用。不要为了内置代理去更改 Clash TUN 或脚本。":"外部兼容模式：检查所选 Clash 客户端和节点；写入脚本后重载，再检查连接。"
        }
    }
    var diagnostics:some View {
        let symptoms:[(String,String,()->Void)]=[
            ("Claude 连不上","去连接与保护",{jump(.connection)}),
            ("提示证书错误","去证书诊断",{jump(.connection)}),
            ("登录窗口没弹出","去登录帮助",{jump(.claude,tab:"登录与网页版")}),
            ("打不开 VSCode","去检查本机软件",{m.openSetupJourney(revealAdvanced:true);m.showJourneyStep(m.usesPrivateConnection ? 2:0)}),
            ("换了节点","去更换节点",{openRouteEditor(.exit)}),
            ("更新了 Claude 插件","去 Claude Code 版本",{jump(.claude,tab:"程序版本")}),
            ("休眠或换网络后连接暂停","去连接与保护",{jump(.connection)}),
            ("环境显示“待核实”","刷新环境状态",{m.refreshEnvironmentCatalog()}),
            ("用不了 /usage 或订阅额度","去账号与登录",{jump(.claude,tab:"账号与登录")}),
            ("出口 IP 经常变化","去连接与保护",{jump(.connection)}),
            ("隔离容器打不开","去运行环境",{jump(.claude,tab:"运行环境")}),
            ("日常上网断了","去断网排查",{jump(.settings,tab:"Clash 排查")}),
        ]
        return VStack(alignment:.leading,spacing:CareMetrics.pageSpacing) {
            CareGroup(title:"遇到了什么问题？",detail:"针对当前查看的环境“"+m.configurationTitle+"”") {
                ForEach(Array(symptoms.enumerated()),id:\.offset) {index,item in
                    if index>0 {CareDivider()}
                    CareMore(item.0,primary:true) {
                        note(symptomDetail(item.0))
                        HStack {Spacer();Button(item.1,action:item.2).disabled(m.busy)}
                    }
                }
            }
            CareGroup(title:"排查报告") {
                CareItemRow(icon:"doc.text.magnifyingglass",title:"生成排查报告",detail:"汇总当前设置和检查结果，不含密码、Cookie 和订阅地址；生成后可导出给别人帮忙") {
                    action("生成报告",["desktop","diagnostic",m.env])
                    Button("导出…"){m.export()}.disabled(m.busy)
                }
            }.careFootnote("本次操作记录在窗口底部的“操作记录”中。")
            CareGroup {
                CareNavRow(title:"撤销修改、处理中断或停用 CC Care",icon:"arrow.uturn.backward",detail:"在“资料与备份 › 修改记录与撤销”中，按环境处理"){jump(.recovery,tab:"修改记录")}
            }
        }
    }
    func countryName(_ code:String)->String {
        ["US":"美国","JP":"日本","SG":"新加坡","HK":"中国香港","TW":"中国台湾","CA":"加拿大","GB":"英国","DE":"德国","KR":"韩国","AU":"澳大利亚"][code] ?? code
    }
}

extension MainView {
    var proxyClientCard:some View {
        CarePanel {
            panelHeader(m.usesPrivateConnection ? "从哪个 Clash 导入节点？（可选）":"你用哪个外部 Clash 客户端？",m.usesPrivateConnection ? "这里只选择读取来源，不接管这个客户端，也不会修改日常代理。没有 Clash 可以直接选择本机节点文件。":"兼容模式依赖这个客户端持续运行。选择后只读取设置，不自动切换系统代理。")
            if !m.discoveryComplete {
                panelNote(m.usesPrivateConnection ? "如需从 Clash 导入，先检查软件并选择已安装的来源。否则直接跳过这里。":"先检查本机软件，再选择正在使用的 Clash。")
                panelActions {EmptyView()} primary:{action("检查本机软件",["desktop","discover"]).buttonStyle(.carePrimary)}
            }
            HStack(spacing:12) {
                ForEach(["verge","party"],id:\.self){id in
                    let item=m.proxyClients.first{$0.id==id},selected=m.proxyClientConfirmed && m.proxyClient==id
                    Button{m.chooseProxyClient(id)}label:{
                        VStack(alignment:.leading,spacing:8){HStack{Text(id=="party" ? "Clash Party":"Clash Verge").font(.headline);Spacer();Image(systemName:selected ? "checkmark.circle.fill":"circle").foregroundStyle(selected ? Color.careAccent:.secondary)};Text(item?.installed==true ? "已安装":"尚未找到，检查安装位置后重试").font(.caption).foregroundStyle(.secondary)}.padding(16).frame(maxWidth:.infinity,alignment:.leading).background(selected ? Color.careAccent.opacity(0.08):Color.primary.opacity(0.025),in:RoundedRectangle(cornerRadius:12)).overlay(RoundedRectangle(cornerRadius:12).stroke(selected ? Color.careAccent.opacity(0.5):Color.clear))
                    }.buttonStyle(.plain).disabled(!m.discoveryComplete)
                }
            }
            if m.proxySelectionRequired {CareBanner("两款都装了时，请明确选择本次使用哪一款",detail:"不会把两边的节点、控制接口或脚本混用。",tone:.attention)}
            if m.proxyClientChangePending {CareBanner("客户端选择尚未保存",detail:"先退出这个环境打开的 Claude 终端、VSCode 和 Firefox，再停止保护，重新选节点，然后预览保存并检查接入配置。",tone:.attention)}
            if m.proxyClientConfirmed {panelActions {Button("打开 "+m.proxyClientTitle){m.openProxyClient()}} primary:{Button("查看选择节点步骤"){m.openSetupJourney();m.showJourneyStep(1)}}}
        }
    }
}

extension MainView {
}


extension MainView {
    // Lives under Claude 与账号 › 账号与登录: it is about what Claude reads from a shared project.
    var projectIsolationCard:some View {
        CareGroup(title:"项目共享检查",detail:"同一个项目文件夹会被多个环境读取") {
            CareItemRow(icon:"folder",title:m.project.isEmpty ? "还没有选择项目":m.selectedProjectName,detail:m.project.isEmpty ? "在工作台选择项目后，就能检查它的共享设置":m.project) {
                Button("检查共享设置",systemImage:"doc.text.magnifyingglass"){m.inspectProjectIsolation()}.disabled(m.busy || !m.configured || m.project.isEmpty)
            }
            if m.isolationChecked && m.isolationCheckedProject==m.project {
                CareDivider()
                CareText(m.isolationSummary,tone:.primary)
                ForEach(m.isolationFindings){finding in
                    CareDivider()
                    CareItemRow(icon:"exclamationmark.triangle",title:finding.label,detail:finding.detail+(finding.path.isEmpty ? "":"\n"+finding.path),tone:.attention)
                }
            }
            CareMore("哪些东西不会自动隔开？") {
                note("Claude 对话、历史、默认记忆和专用 VSCode 工作区资料按环境保存；打开同一个项目文件夹，里面的源码和配置仍然共用。")
                note("项目里的 CLAUDE.md、.claude、.vscode、构建缓存和 MCP 配置，可能被多个环境读取。系统 Git、SSH 或云服务登录也不自动隔开。需要连项目文件都分开时，使用另一份项目副本；Git worktree 仍会共享部分 Git 资料。")
                note("这是受支持配置路径的检查，不是整台 Mac 文件访问隔离，也不会自动改写或删除项目设置。")
            }
        }
    }
}
