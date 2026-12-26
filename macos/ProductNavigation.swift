import SwiftUI

enum CareSection:String,CaseIterable {
    case work="工作台", connection="连接与保护", claude="Claude 与账号", recovery="资料与备份", settings="设置与帮助"
    var icon:String {switch self {case .work:return "square.grid.2x2";case .connection:return "shield.lefthalf.filled";case .claude:return "macwindow";case .recovery:return "clock.arrow.circlepath";case .settings:return "slider.horizontal.3"}}
    static func resolve(_ page:String,tab:String)->CareSection {
        if let section=CareSection(rawValue:page) {return section}
        switch page {
        case "开始使用":return .work
        case "管理归档环境":return .recovery
        case "应用与系统设置":return .settings
        case "设置向导":return .connection
        case "登录帮助","Claude 与浏览器":return .claude
        case "本地资料","备份与恢复","环境外的残留":return .recovery
        case "程序与存储":return .settings
        default:switch tab {case "网络设置":return .settings;case "Claude 插件","浏览器":return .claude;default:return .settings}
        }
    }
}

/// One name per place: rows, subpage titles, back labels and search share it.
enum CarePlace {
    static let pages=["程序与存储":"程序与存储","环境外的残留":"环境外的残留","管理归档环境":"已归档环境"]
    static func title(_ section:CareSection,tab:String)->String {
        switch (section,tab) {
        case (.connection,"更换节点"):return "更换出口节点"
        case (.connection,"来源与网卡"):return "来源与出口网卡"
        case (.connection,"订阅管理"):return "管理订阅"
        case (.connection,"语言"):return "专用程序语言"
        case (.claude,"账号与登录"):return "账号与登录"
        case (.claude,"运行环境"):return "运行环境与设备身份"
        case (.claude,"程序版本"):return "Claude Code 版本"
        case (.claude,"插件与设备保护"):return "插件与设备信息保护"
        case (.claude,"浏览器设置"):return "专用 Firefox"
        case (.claude,"登录与网页版"):return "登录帮助"
        case (.recovery,"修改记录"):return "修改记录与撤销"
        case (.settings,"程序更新"):return "程序更新"
        case (.settings,"严格模式"):return "内置虚拟机与容器底座"
        case (.settings,"排查问题"):return "排查问题"
        case (.settings,"所有功能"):return "所有功能"
        case (.settings,"Mac 网络"):return "DNS 与 IPv6"
        case (.settings,"ISP 来源"):return "额外 ISP 来源与覆写"
        case (.settings,"Clash 排查"):return "日常 Clash 断网排查"
        case (.settings,"其他 AI 工具"):return "其他 AI 工具走固定出口"
        default:return section.rawValue
        }
    }
}
/// The place a cross-page link was pressed, and the place it led to. It is
/// only honoured while the user is still at that destination.
struct NavOrigin:Equatable {
    let page:String,connectionTab:String,claudeTab:String,recoveryTab:String,settingsTab:String,label:String
    let destPage:String,destTab:String
}

struct CareDestination:Identifiable {
    let title:String, detail:String, keywords:String, page:String, tab:String
    var id:String {title}
    static let all:[CareDestination]=[
        .init(title:"设置与修改",detail:"第一次设置、修改已有设置，或继续上次未完成的步骤",keywords:"向导 安装 上手",page:"设置向导",tab:""),
        .init(title:"内置专用代理",detail:"更换节点、查看来源更新、出口网卡与运行状态",keywords:"订阅 链接 更新 下载 独立 引擎 private 修复 中转 网卡",page:"连接与保护",tab:"概览"),
        .init(title:"管理订阅",detail:"添加或更新订阅列表，不会更换当前连接",keywords:"订阅 链接 更新 下载 sub-store",page:"连接与保护",tab:"订阅管理"),
        .init(title:"添加额外 ISP 节点",detail:"为日常 Clash 生成 Sub-Store 覆写，保留 Reality 兼容修正并检查旧版保护",keywords:"来源 provider isp_2 3xui mlkem substore sub-store 脚本 覆写",page:"设置与帮助",tab:"ISP 来源"),
        .init(title:"其他 AI 工具走固定出口",detail:"给 Codex、Antigravity 单独选节点作为固定出口，或沿用某个 Claude 环境的出口",keywords:"codex antigravity chatgpt 固定 ip 出口 专用出口 节点 分流 进程 规则 tun",page:"设置与帮助",tab:"其他 AI 工具"),
        .init(title:"日常 Clash 断网排查",detail:"Party / Verge 只读检查、完整网络现场备份与 DNS 修复预览",keywords:"party verge 断网 现场 备份 修复 clash",page:"设置与帮助",tab:"Clash 排查"),
        .init(title:"修改节点或软件",detail:"预览、保存、重载与检查，按顺序完成",keywords:"代理 出口 国家 保存 更新 程序 位置",page:"设置向导",tab:""),
        .init(title:"这台 Mac 的 DNS 与 IPv6",detail:"影响所有应用，不随环境切换；修改前自动备份",keywords:"泄露 wifi 以太网 网络 dns ipv6",page:"设置与帮助",tab:"Mac 网络"),
        .init(title:"检查连接与 DNS",detail:"连接、时区、浏览器读数、专用 DNS 与 Claude 服务连通性",keywords:"检查 出口 连接 dns 泄露 连通 诊断",page:"连接与保护",tab:"概览"),
        .init(title:"时区、语言与定位",detail:"按实际出口 IP 检查地区保护，修改专用程序语言",keywords:"地区 timezone 位置 location 语言",page:"连接与保护",tab:"概览"),
        .init(title:"打开 Claude 网页版",detail:"授权从原 Claude 会话发起，使用专用 Firefox",keywords:"oauth 浏览器 授权 登录",page:"Claude 与账号",tab:"概览"),
        .init(title:"登录帮助",detail:"登录窗口没弹出、粘贴授权链接、网页检测说明",keywords:"登录 授权 链接 验证码 回调",page:"Claude 与账号",tab:"登录与网页版"),
        .init(title:"Claude Code 版本",detail:"查看、下载和切换专用插件与 CLI 的配套版本，审核官方新版本",keywords:"插件 cli 更新 升级 回退 vsix 下载 审核",page:"Claude 与账号",tab:"程序版本"),
        .init(title:"插件与设备信息保护",detail:"检查专用插件与 Git 安全防护",keywords:"uuid mac 主机名 遥测 指纹 vscode git",page:"Claude 与账号",tab:"插件与设备保护"),
        .init(title:"专用浏览器设置",detail:"Firefox 路径、独立资料、WebRTC 和浏览器检查",keywords:"firefox cookie webrtc doh",page:"Claude 与账号",tab:"浏览器设置"),
        .init(title:"环境外的残留",detail:"检查资料归属，以及普通 Claude、浏览器和桌面版的残留位置",keywords:"公共 目录 残留 账号 归属 清理 钥匙串",page:"环境外的残留",tab:""),
        .init(title:"程序与存储",detail:"扫描已有旧插件、运行快照和各环境备份，预览并清理未使用的内容",keywords:"空间 旧版本 删除 清空 缓存 存储 磁盘",page:"程序与存储",tab:""),
        .init(title:"备份、清理与恢复",detail:"清理本机资料、备份与恢复、导出或导入资料包",keywords:"删除 聊天 缓存 迁移 加密 导出 导入 资料包",page:"资料与备份",tab:""),
        .init(title:"修改记录与撤销",detail:"撤销这个环境写入的修改、处理中断，或停用 CC Care 集成",keywords:"回滚 撤销 中断 恢复 停用 卸载 rollback",page:"资料与备份",tab:"修改记录"),
        .init(title:"账号与登录",detail:"登录 Claude、重新登录，检查本地账号与 /usage 用量请求策略",keywords:"登录 重新登录 容器登录 login 账号 认证 凭据 keychain credentials Cookie usage 用量 429 非必要请求",page:"Claude 与账号",tab:"账号与登录"),
        .init(title:"接入 Cindy",detail:"安装随 CC Care 提供的 Cindy 插件，在 Cindy 原生聊天中使用受保护的 Claude",keywords:"cindy acp 安装 插件 接入 外部客户端",page:"Claude 与账号",tab:"概览"),
        .init(title:"接入 Orca",detail:"把当前隔离容器环境的专用 Claude 启动器接入 Orca 原生 Chat 与终端，含用量轮询防呆步骤",keywords:"orca 原生 chat 终端 启动器 命令 接入 外部客户端 stream-json",page:"Claude 与账号",tab:"概览"),
        .init(title:"运行环境与设备身份",detail:"Claude 运行在隔离容器还是本机（旧模式）、升级到隔离容器、容器设备身份、隔离自检与容器数据",keywords:"运行位置 隔离容器 容器 旧模式 原生 升级 迁移 主机名 mac 用户名 设备身份 自检 清理 strict",page:"Claude 与账号",tab:"运行环境"),
        .init(title:"项目共享检查",detail:"检查项目里会被多个环境读取的记忆、设置和 MCP 配置",keywords:"项目 共享 上下文 记忆 workspace claude.md mcp",page:"Claude 与账号",tab:"账号与登录"),
        .init(title:"独立环境",detail:"查看、新建、改名、归档或彻底删除独立环境",keywords:"账号 环境 多配置 新建 身份 指纹 隔离",page:"资料与备份",tab:"环境管理"),
        .init(title:"内置虚拟机与容器底座",detail:"全机共用一次：内置 Apple 虚拟机、内存与休眠、隔离容器镜像与 Linux 版 Claude",keywords:"严格模式 隔离容器软件 cli 容器隔离 容器 docker orbstack 镜像 隔离 沙箱 strict 虚拟机 vz 内存 休眠 底座",page:"设置与帮助",tab:"严格模式"),
        .init(title:"开机自动启动",detail:"登录 macOS 后自动在顶部菜单栏静默运行 CC Care，不影响后台保护",keywords:"开机 自启 自动启动 登录项 菜单栏 launchagent autostart login",page:"设置与帮助",tab:"概览"),
        .init(title:"程序更新",detail:"从 GitHub 公开仓库检查并下载经签名校验的更新",keywords:"更新 升级 新版本 release dmg update",page:"设置与帮助",tab:"程序更新"),
        .init(title:"排查问题",detail:"按症状找到要去的地方，或生成并导出排查报告",keywords:"错误 日志 诊断 修复 报告 证书",page:"设置与帮助",tab:"排查问题")
    ]
    static var available:[CareDestination] {all}
    static func matching(_ query:String)->[CareDestination] {
        let terms=query.trimmingCharacters(in:.whitespacesAndNewlines).split(whereSeparator:{$0.isWhitespace}).map(String.init)
        return available.filter {entry in terms.allSatisfy{(entry.title+entry.detail+entry.keywords).localizedCaseInsensitiveContains($0)}}
    }
}

extension MainView {
    var currentSection:CareSection {CareSection.resolve(m.page,tab:m.advancedTab)}
    var pageTitle:String {
        if m.page=="应用与系统设置" {return "应用与系统设置"}
        if m.page=="管理归档环境" {return "已归档环境"}
        if m.page=="设置向导" {return m.journeyIsFirst ? "设置 Claude":"修改与完成设置"}
        return currentSection.rawValue
    }
    var recoveryTab:String {get{m.recoveryTab} nonmutating set{m.recoveryTab=newValue}}
    func tab(of section:CareSection)->String {
        switch section {case .connection:return connectionTab;case .claude:return claudeTab;case .recovery:return recoveryTab;case .settings:return settingsTab;case .work:return "概览"}
    }
    func setTab(_ section:CareSection,_ tab:String) {
        switch section {case .connection:connectionTab=tab;case .claude:claudeTab=tab;case .recovery:recoveryTab=tab;case .settings:settingsTab=tab;case .work:break}
    }
    func resetTabs() {connectionTab="概览";claudeTab="概览";recoveryTab="概览";settingsTab="概览"}
    /// Subpage key of the current place; standalone pages and the journey have none.
    var placeTab:String {CareSection(rawValue:m.page)==nil ? "":tab(of:currentSection)}
    var placeTitle:String {
        if m.page=="设置向导" {return pageTitle}
        if let title=CarePlace.pages[m.page] {return title}
        return CarePlace.title(currentSection,tab:tab(of:currentSection))
    }
    /// Tabs, the sidebar and search always land on a section's overview.
    func navigate(_ section:CareSection) {m.navOrigin=nil;setTab(section,"概览");m.page=section.rawValue;searchText="";m.resultSummary=""}
    private func origin(to page:String,_ tab:String)->NavOrigin {
        NavOrigin(page:m.page,connectionTab:connectionTab,claudeTab:claudeTab,recoveryTab:recoveryTab,settingsTab:settingsTab,label:placeTitle,destPage:page,destTab:tab)
    }
    /// A link to another place. Its back row returns to where the link was pressed.
    func jump(_ section:CareSection,tab:String="概览") {
        let from=origin(to:section.rawValue,tab),sameOverview=m.page==section.rawValue && self.tab(of:section)=="概览"
        searchText="";m.resultSummary="";setTab(section,tab);m.page=section.rawValue
        m.navOrigin=sameOverview ? nil:from
    }
    func jump(page:String) {let from=origin(to:page,"");searchText="";m.page=page;m.navOrigin=from.page==page ? nil:from}
    var activeOrigin:NavOrigin? {
        guard let origin=m.navOrigin,origin.destPage==m.page,origin.destTab==placeTab else{return nil}
        return origin
    }
    func backTitle(_ section:CareSection)->String {activeOrigin?.label ?? section.rawValue}
    func goBack(_ section:CareSection) {
        if let origin=activeOrigin {
            m.navOrigin=nil;connectionTab=origin.connectionTab;claudeTab=origin.claudeTab;recoveryTab=origin.recoveryTab;settingsTab=origin.settingsTab;m.page=origin.page
        } else {setTab(section,"概览");m.page=section.rawValue}
    }
    /// Every subpage of a section: the back row names where it returns.
    func subpage<Content:View>(_ section:CareSection,_ tab:String,title:String="",lead:String="",@ViewBuilder content:@escaping()->Content)->some View {
        CareSubpage(back:backTitle(section),title:title.isEmpty ? CarePlace.title(section,tab:tab):title,lead:lead,onBack:{goBack(section)},content:content)
    }
    /// Shown above an overview that was reached through a cross-page link.
    @ViewBuilder var originReturnRow:some View {
        if let origin=activeOrigin,placeTab=="概览" {backRow("返回"+origin.label){goBack(currentSection)}}
    }
    func visit(_ entry:CareDestination) {
        searchText="";m.navOrigin=nil;resetTabs();m.page=entry.page
        switch entry.page {
        case "连接与保护":connectionTab=entry.tab
        case "Claude 与账号":
            claudeTab=entry.tab
            if entry.title=="接入 Orca",m.isContainerBackend,!m.currentEnvironmentArchived {m.openOrcaSetup()}
        case "设置与帮助":settingsTab=entry.tab
        case "资料与备份":recoveryTab=entry.tab.isEmpty || entry.tab=="环境管理" ? "概览":entry.tab
        case "设置向导":m.openSetupJourney()
        default:break
        }
    }
    @ViewBuilder var productContent:some View {
        if m.page=="设置向导" {configurationJourney}
        else if m.page=="应用与系统设置" {applicationSettingsHub}
        else if m.page=="管理归档环境" {archivedEnvironmentsPage}
        else if m.page=="环境外的残留" {residuePage}
        else if m.page=="程序与存储" {storagePage}
        else if m.page=="高级与修复" {
            switch m.advancedTab {
            case "网络设置":settingsHub
            case "Claude 插件","浏览器":claudeHub
            default:settingsHub
            }
        } else {
            switch currentSection {case .work:home;case .connection:connectionHub;case .claude:claudeHub;case .recovery:environmentDataHub;case .settings:settingsHub}
        }
    }
    func navGroup<Content:View>(_ title:String,_ detail:String="",@ViewBuilder content:@escaping()->Content)->some View {CareGroup(title:title,detail:detail,content:content)}
    func navRow(_ title:String,icon:String,value:String="",detail:String="",warning:Bool=false,action:@escaping()->Void)->some View {CareNavRow(title:title,icon:icon,value:value,detail:detail,warning:warning,action:action)}
    func infoRow(_ title:String,icon:String,note text:String)->some View {
        HStack(alignment:.top,spacing:10) {
            Image(systemName:icon).font(.callout).foregroundStyle(.secondary).frame(width:22)
            VStack(alignment:.leading,spacing:2) {Text(title).font(.callout);Text(text).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)}
            Spacer(minLength:0)
        }.padding(.horizontal,14).padding(.vertical,8).frame(minHeight:44,alignment:.leading)
    }
    func navFooter(_ text:String)->some View {Text(text).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true).padding(.horizontal,4)}
    func backRow(_ title:String,action:@escaping()->Void)->some View {
        Button(action:action) {HStack(spacing:4){Image(systemName:"chevron.left").font(.caption.weight(.semibold));Text(title).font(.callout)}.contentShape(Rectangle())}.buttonStyle(.plain).foregroundStyle(Color.accentColor)
    }
    func protectionEntry(_ title:String,detail:String,icon:String,action:@escaping()->Void)->some View {
        Button(action:action){HStack(spacing:12){Image(systemName:icon).foregroundStyle(.careAccent).frame(width:25);VStack(alignment:.leading,spacing:4){Text(title).font(.callout.weight(.semibold));Text(detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)};Spacer();Image(systemName:"chevron.right").font(.caption).foregroundStyle(.secondary)}.padding(.vertical,4).contentShape(Rectangle())}.buttonStyle(.plain)
    }
    var bundledCoreVersion:String {
        guard let url=Bundle.main.resourceURL?.appendingPathComponent("core/package.json"),let data=try? Data(contentsOf:url),
              let json=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any],let version=json["version"] as? String else {return ""}
        return version
    }
    var appVersionLine:String {
        let app=Bundle.main.object(forInfoDictionaryKey:"CFBundleShortVersionString") as? String ?? "开发版"
        return "CC Care "+app+(bundledCoreVersion.isEmpty ? "":" · 核心 "+bundledCoreVersion)
    }
    var settingsHub:some View {
        VStack(alignment:.leading,spacing:CareMetrics.pageSpacing) {
            switch settingsTab {
            case "程序更新":subpage(.settings,"程序更新",lead:"从 CC Care 的 GitHub 公开仓库检查并下载经签名校验的更新。安装包会先校验签名和 SHA256，不会自动停止后台保护。"){AppUpdatePanel().environmentObject(m)}
            case "严格模式":subpage(.settings,"严格模式",lead:"准备一次，所有环境共用：内置 Apple 虚拟机、隔离系统镜像和 Linux 版 Claude。每个环境的运行位置、设备身份和容器数据在“Claude 与账号 › 运行环境”。"){ContainerSoftwarePanel(openRuntime:{jump(.claude,tab:"运行环境")}).environmentObject(m)}
            case "排查问题":subpage(.settings,"排查问题",lead:"按症状找到处理它的地方。撤销修改和停用在各环境的“资料与备份”里。"){diagnostics}
            case "所有功能":subpage(.settings,"所有功能",lead:"按页面列出全部功能；也可以随时按 ⌘K 搜索。"){functionDirectory}
            case "Mac 网络":subpage(.settings,"Mac 网络",lead:"影响这台 Mac 上的所有应用，不随环境切换。修改前自动保存原值，修改记录和恢复都在这里。"){network}
            case "ISP 来源":subpage(.settings,"ISP 来源",lead:"为日常 Clash 生成 Sub-Store 覆写脚本，把机场订阅之外的 ISP / Sub-Store 节点加进来。普通用户使用已有节点时可以跳过。"){ispSourceTools}
            case "其他 AI 工具":subpage(.settings,"其他 AI 工具",lead:"给 Codex 和 Antigravity 一个固定出口：单独选节点，或沿用某个 Claude 环境。由日常 Clash 按程序识别，不管从哪里打开都生效。"){AppRoutingPanel().environmentObject(m)}
            case "Clash 排查":subpage(.settings,"Clash 排查",lead:"检查你日常使用的 "+m.proxyClientTitle+"。先只读检查；专用连接检查通过，不代表日常网络已经恢复。"){ClashNetworkRepairTools().environmentObject(m)}
            default:
                CareGroup(title:"通用") {
                    navRow("程序更新",icon:"arrow.down.app",detail:"检查并下载经签名校验的公开版本安装包"){settingsTab="程序更新"}
                    CareDivider()
                    navRow("内置虚拟机与容器底座",icon:"cpu",value:m.strictStatus.map{$0.available ? ($0.containerReady ? $0.runtimeTitle+" · 已准备":$0.runtimeTitle+" · 未准备好"):"未运行"} ?? "",detail:"全机共用一次：Apple 虚拟机、内存与休眠、隔离镜像与 Linux 版 Claude",warning:m.strictStatus.map{!$0.available || !$0.containerReady} ?? false){settingsTab="严格模式"}
                    CareDivider()
                    CareItemRow(
                        icon:"menubar.rectangle",
                        title:"开机自动启动",
                        detail:m.autoStartState.detail,
                        tone:m.autoStartState.needsAttention ? .attention:.neutral
                    ) {
                        if m.autoStartState.enabled && m.autoStartState.needsAttention && m.autoStartState.canEnable {
                            Button("更新路径"){m.setAutoStart(true)}
                        }
                        if m.autoStartState.enabled {
                            Button("登录项设置…"){m.openSystemLoginItems()}.buttonStyle(.careQuiet)
                        }
                        Toggle("",isOn:Binding(get:{m.autoStartState.enabled},set:{m.setAutoStart($0)}))
                            .labelsHidden()
                            .toggleStyle(.switch)
                            .disabled(!m.autoStartState.enabled && !m.autoStartState.canEnable)
                            .accessibilityLabel("开机自动启动")
                    }.onAppear {m.refreshAutoStartState()}
                    if !m.autoStartMessage.isEmpty {
                        CareDivider()
                        CareText(m.autoStartMessage,tone:CareTone.attention.color)
                    }
                    CareDivider()
                    CareItemRow(
                        icon:"bolt.shield",
                        title:"任务期间防止 Mac 休眠（实验）",
                        detail:m.keepawakeBatteryLow ? "电池电量低于 20%，当前已自动暂停防休眠。仅在活跃的容器或命令行任务期间调用 macOS caffeinate。":"默认关闭。开启后仅在活跃的容器或命令行任务期间调用 macOS caffeinate 防止空闲休眠，电池低于 20% 时自动暂停。",
                        tone:m.keepawakeBatteryLow ? .attention:.neutral
                    ) {
                        Toggle("",isOn:Binding(get:{m.keepawakeEnabled},set:{m.setKeepawake($0)}))
                            .labelsHidden()
                            .toggleStyle(.switch)
                            .disabled(m.busy)
                            .accessibilityLabel("任务期间防止 Mac 休眠")
                    }.onAppear {m.refreshKeepawake()}
                    CareDivider()
                    navRow("使用说明",icon:"questionmark.circle"){m.openHelp()}
                }.careFootnote("保护与菜单栏：关闭窗口会保留菜单栏；退出界面不停止已运行的保护。开机自动启动仅控制 CC Care 界面静默驻留菜单栏，不影响已部署的后台保护。需要断开专用连接时，在工作台点“停止保护…”。")
                CareGroup(title:"这台 Mac",detail:"影响所有应用和所有环境") {
                    navRow("DNS 与 IPv6",icon:"network",value:m.selectedNetworkService?.ipv6Label ?? "",detail:"修改前自动备份；修改记录和恢复都在这里"){settingsTab="Mac 网络"}
                    CareDivider()
                    navRow("程序与存储",icon:"internaldrive",detail:"所有环境留下的旧插件、运行快照和备份，预览后清理"){jump(page:"程序与存储")}
                    CareDivider()
                    navRow("检查本机软件",icon:"shippingbox",detail:"在“"+m.configurationTitle+"”的设置流程中检查 Firefox、VSCode 和 Claude 插件，也可以重新选择位置"){m.openSetupJourney(revealAdvanced:true);m.showJourneyStep(m.usesPrivateConnection ? 2:0)}
                }
                CareGroup(title:"日常 Clash",detail:"不影响 CC Care 的专用连接") {
                    navRow("额外 ISP 来源与覆写",icon:"square.and.arrow.down.on.square",detail:"为日常 Clash 生成 Sub-Store 覆写脚本"){settingsTab="ISP 来源"}
                    CareDivider()
                    navRow("断网排查",icon:"stethoscope.circle",detail:"Party / Verge 只读检查、网络现场备份与 DNS 修复预览"){settingsTab="Clash 排查"}
                    CareDivider()
                    navRow("其他 AI 工具走固定出口",icon:"arrow.triangle.branch",value:m.appRouting.map{$0.routes.isEmpty ? "未使用":$0.covered ? "已接管 \($0.routes.count) 个":"需要处理"} ?? "",detail:"给 Codex、Antigravity 单独选节点，或沿用某个 Claude 环境的出口",warning:m.appRouting.map{!$0.routes.isEmpty && !$0.covered} ?? false){settingsTab="其他 AI 工具"}
                }
                CareGroup(title:"帮助") {
                    navRow("排查问题",icon:"stethoscope",detail:"按症状找到要去的地方，或生成排查报告"){settingsTab="排查问题"}
                    CareDivider()
                    navRow("所有功能",icon:"square.grid.2x2",detail:"也可以按 ⌘K 搜索"){settingsTab="所有功能"}
                    CareDivider()
                    CareRow("版本",appVersionLine)
                }
            }
        }
    }
    var functionDirectory:some View {
        VStack(alignment:.leading,spacing:18) {
            ForEach(CareSection.allCases,id:\.self) {section in
                let entries=CareDestination.available.filter{CareSection.resolve($0.page,tab:$0.tab)==section}
                if !entries.isEmpty {
                    navGroup(section.rawValue) {
                        ForEach(entries) {entry in
                            navRow(entry.title,icon:section.icon,detail:entry.detail){visit(entry)}
                            if entry.id != entries.last?.id {CareDivider()}
                        }
                    }
                }
            }
        }
    }
}

private enum PaletteItem:Identifiable {
    case environment(IndependentEnvironment)
    case destination(CareDestination)
    var id:String {switch self {case .environment(let e):return "env:"+e.environment;case .destination(let d):return "dest:"+d.id}}
    var title:String {switch self {case .environment(let e):return e.label;case .destination(let d):return d.title}}
    var detail:String {
        switch self {
        case .environment(let e):
            return (e.running ? "运行中":"未运行")+(e.savedAccount.isEmpty ? "":" · "+e.savedAccount)
        case .destination(let d):return d.detail
        }
    }
    var category:String {
        switch self {
        case .environment:return "切换环境"
        case .destination(let d):return CareSection.resolve(d.page,tab:d.tab).rawValue
        }
    }
    var icon:String {
        switch self {
        case .environment(let e):return e.running ? "circle.inset.filled":"folder"
        case .destination(let d):return CareSection.resolve(d.page,tab:d.tab).icon
        }
    }
}

/// ⌘K: auto-focused search across features and environments, unified hover/keyboard cursor, Return opens, Escape closes.
private struct CommandPalette:View {
    @Binding var text:String
    let environments:[IndependentEnvironment]
    let currentEnv:String
    let onPickDestination:(CareDestination)->Void
    let onPickEnvironment:(IndependentEnvironment)->Void
    let onClose:()->Void
    @State private var selection=0
    @FocusState private var searchFocused:Bool

    private var items:[PaletteItem] {
        let terms=text.trimmingCharacters(in:.whitespacesAndNewlines).split(whereSeparator:{$0.isWhitespace}).map(String.init)
        let matchedEnvs:[PaletteItem] = environments.filter {env in
            guard env.environment != currentEnv || !terms.isEmpty else{return false}
            if terms.isEmpty {return environments.count>1}
            let haystack=env.label+" "+env.environment+" "+env.savedAccount+" 环境 切换"
            return terms.allSatisfy{haystack.localizedCaseInsensitiveContains($0)}
        }.map{.environment($0)}
        let matchedDests:[PaletteItem]=CareDestination.matching(text).map{.destination($0)}
        return matchedEnvs + matchedDests
    }
    private func activate(_ item:PaletteItem) {
        switch item {
        case .environment(let env):onPickEnvironment(env)
        case .destination(let dest):onPickDestination(dest)
        }
    }

    var body:some View {
        let entries=items
        let current=min(selection,max(0,entries.count-1))
        return VStack(alignment:.leading,spacing:0) {
            HStack(spacing:10) {
                Image(systemName:"magnifyingglass").foregroundStyle(.secondary)
                TextField("搜索功能或环境，例如 节点、DNS、备份",text:$text).textFieldStyle(.plain).font(.title3)
                    .focused($searchFocused)
                    .onSubmit {if entries.indices.contains(current) {activate(entries[current])}}
                    .onKeyPress(.downArrow) {selection=min(current+1,max(0,entries.count-1));return .handled}
                    .onKeyPress(.upArrow) {selection=max(current-1,0);return .handled}
                    .onKeyPress(.escape) {onClose();return .handled}
                if !text.isEmpty {
                    Button{text=""}label:{Image(systemName:"xmark.circle.fill").foregroundStyle(.tertiary)}.buttonStyle(.plain)
                }
            }.padding(16)
            Divider()
            ScrollViewReader {proxy in
                ScrollView {
                    VStack(alignment:.leading,spacing:2) {
                        if entries.isEmpty {Text("没有找到匹配的功能或环境。试试“节点”“时区”“备份”或环境名称。").font(.callout).foregroundStyle(.secondary).padding(12)}
                        ForEach(Array(entries.enumerated()),id:\.element.id) {index,entry in
                            Button {activate(entry)} label:{
                                HStack(alignment:.center,spacing:10) {
                                    Image(systemName:entry.icon).font(.callout).foregroundStyle(index==current ? Color.careAccent:.secondary).frame(width:20)
                                    VStack(alignment:.leading,spacing:2){Text(entry.title).font(.callout.weight(.medium));Text(entry.detail).font(.caption).foregroundStyle(.secondary).lineLimit(1)}
                                    Spacer(minLength:8)
                                    Text(entry.category).font(.caption).foregroundStyle(.secondary)
                                }.padding(.horizontal,12).padding(.vertical,9).frame(maxWidth:.infinity,alignment:.leading)
                                    .background(index==current ? Color.careAccent.opacity(0.09):.clear,in:RoundedRectangle(cornerRadius:8,style:.continuous))
                                    .contentShape(Rectangle())
                            }.buttonStyle(.plain).id(entry.id)
                                .onHover{over in if over {selection=index}}
                        }
                    }.padding(6)
                }.frame(height:340).onChange(of:current){_,value in if entries.indices.contains(value) {proxy.scrollTo(entries[value].id)}}
            }
            Divider()
            HStack(spacing:14) {
                shortcutHint("↑↓","选择")
                shortcutHint("⏎","打开")
                shortcutHint("Esc","关闭")
                Spacer(minLength:0)
                Text("\(entries.count) 项结果").font(.caption2).foregroundStyle(.tertiary).contentTransition(.numericText())
            }.padding(.horizontal,16).padding(.vertical,8).background(Color.black.opacity(0.02))
        }.frame(width:560).onAppear {searchFocused=true}.onExitCommand {onClose()}.onChange(of:text){_,_ in selection=0}
    }
    private func shortcutHint(_ key:String,_ label:String)->some View {
        HStack(spacing:4) {
            Text(key).font(.system(size:10.5,weight:.medium,design:.monospaced)).foregroundStyle(.secondary)
                .padding(.horizontal,5).padding(.vertical,1.5)
                .background(Color.white,in:RoundedRectangle(cornerRadius:4,style:.continuous))
                .overlay(RoundedRectangle(cornerRadius:4,style:.continuous).strokeBorder(Color.black.opacity(0.12),lineWidth:1))
            Text(label).font(.caption2).foregroundStyle(.tertiary)
        }
    }
}

extension MainView {
    // ⌘K replaces the old sidebar search; entries cover features and selectable environments.
    var commandPalette:some View {
        CommandPalette(
            text:$searchText,
            environments:m.selectableEnvironments,
            currentEnv:m.env,
            onPickDestination:{entry in paletteOpen=false;visit(entry)},
            onPickEnvironment:{env in paletteOpen=false;searchText="";if env.environment==m.env && isGlobalPage {navigate(.work)} else {m.requestEnvironmentSelection(env.environment,fresh:!env.configured)}},
            onClose:{paletteOpen=false}
        )
    }
    var archivedEnvironmentsPage:some View {
        let archived=m.environmentCatalog.filter(\.archived)
        return CareGroup(detail:archived.isEmpty ? "":"共 \(archived.count) 个，资料全部保留",trailing:{
            Button("刷新列表",systemImage:"arrow.clockwise"){m.refreshEnvironmentCatalog()}.controlSize(.small)
        }) {
            if archived.isEmpty {CareText("还没有归档的环境。")}
            ForEach(Array(archived.enumerated()),id:\.element.id) {index,item in
                if index>0 {CareDivider()}
                CareItemRow(icon:"archivebox",title:item.label,detail:"已归档 · 所有资料保留"+(item.savedAccount.isEmpty ? "":" · 账号记录："+item.savedAccount)) {
                    Button("恢复…"){m.request(["desktop","environment-restore",item.environment])}
                    Menu {
                        Button("修改名称…"){renameEnvironmentID=item.environment;renameEnvironmentLabel=item.label;showEnvironmentRename=true}
                        Button(item.state=="deleting" ? "继续删除…":"彻底删除…",role:.destructive){m.previewEnvironmentDeletion(item.environment)}.disabled(item.running)
                        Divider()
                        Button("复制环境编号"){NSPasteboard.general.clearContents();NSPasteboard.general.setString(item.environment,forType:.string);m.showToast("已复制环境编号")}
                    }label:{Image(systemName:"ellipsis")}.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().help("归档保留资料；彻底删除会先展示删除范围。")
                }.disabled(m.busy)
                if item.running {
                    ForEach(Array(item.sessionReasons.enumerated()),id:\.offset){_,reason in CareText(reason)}
                    CareText(item.uncertainStatus ? "暂时不能确认它已停止，因此不能删除。请检查这个环境后刷新列表。":"删除前请先保存工作，退出这个环境打开的 Claude 终端、VSCode 和 Firefox，再停止保护。")
                }
            }
        }
    }
}

extension MainView {
    var applicationSettingsHub:some View {settingsHub}
}
