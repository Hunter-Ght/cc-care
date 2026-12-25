import SwiftUI

// The connection tab answers one question for the viewed environment: where its
// Claude traffic exits, how it presents itself, and whether that was checked.
// Whole-Mac DNS / IPv6 and daily-Clash tools belong to Settings; launch paths
// and program protection belong to the Claude tab; start and stop stay in the
// workbench and header. Every change opens one editor with the same frame.
extension MainView {
    func openRouteEditor(_ slot:RouteSlot) {
        guard m.focusRouteEditor(slot) else{return}
        if m.page=="设置向导" || !m.dedicatedEngine {
            if m.page != "设置向导" {m.openChangeFlow()}
            m.showJourneyStep(1)
        } else {
            jump(.connection,tab:"更换节点")
        }
    }

    var connectionHub:some View {
        VStack(alignment:.leading,spacing:22) {
            switch connectionTab {
            case "更换节点":
                connectionEditor(m.dedicatedEngine ? "更换节点":"改用内置专用代理",m.dedicatedEngine ? "在链路中选择要修改的中转或最终出口，核对后保存。":"CC Care 自带 Mihomo 为这个环境提供独立代理与 DNS，不再依赖 Clash 持续运行。",changesRuntime:true) {nodeChangeEditor}
            case "来源与网卡":
                connectionEditor("来源更新与出口网卡","对比来源里的原节点，或在换了 Wi-Fi、USB 网卡、以太网后修改出口网卡。不会自动换成其他节点。",changesRuntime:true) {BuiltInEngineMaintenance().environmentObject(m)}
            case "订阅管理":
                connectionEditor("管理订阅","更新订阅列表不会更换当前连接；需要换节点时，在“更换出口节点”里选择。",changesRuntime:false) {ClaudeSubscriptionSources(allowSelection:false).environmentObject(m)}
            case "语言":
                connectionEditor("修改专用程序语言","CLI、插件和专用 Firefox 共用这个语言设置。时区仍按实际出口 IP 查询，不会修改 Mac 的系统语言。",changesRuntime:true) {regionLanguageEditor}
            default:
                connectionAttention
                TransitHealthBanner(onOpenNodeChange:{openRouteEditor(.transit)}).environmentObject(m)
                    .onAppear {m.refreshTransitHealthInBackground()}
                    .onChange(of:m.env){_,_ in m.refreshTransitHealthInBackground()}
                ForEach(m.proxyCertificateWarnings,id:\.self){warning in CareBanner(warning,tone:.attention)}
                if m.configured {connectionTopologyCard}
                exitSection
                regionSection
                checksSection
                    .onAppear {m.refreshExitProfileInBackground()}
                deepChecksSection
                macNetworkLine
            }
        }
    }

    // MARK: Shared layout

    // Every change uses this frame. Stopping is stated once here instead of in
    // each flow; the core still refuses writes the running service forbids.
    func connectionEditor<Content:View>(_ title:String,_ lead:String,changesRuntime:Bool,@ViewBuilder content:@escaping()->Content)->some View {
        subpage(.connection,connectionTab,title:title,lead:lead) {
            if changesRuntime && m.visibleSetupRun==nil {runningChangeNotice}
            content()
        }
    }
    @ViewBuilder var runningChangeNotice:some View {
        let usesOneRun = m.dedicatedEngine && connectionTab=="更换节点"
        if m.backgroundRunning != false {
            CareBanner(title:m.backgroundRunning==true ? "这个环境正在运行":"暂时无法确认保护是否在运行",detail:"预览不需要停止。"+(usesOneRun ? DesktopText.runKeepsClaudeTasks:DesktopText.closeWindowsFirst),tone:.attention) {
                Button("停止保护…"){m.requestProtectionStop()}.buttonStyle(.careQuiet).disabled(m.busy || !m.configured)
            }
        } else {
            CareBanner("这个环境的保护没有在运行，可以直接预览和保存。",detail:"保存后按提示重新准备，再启动保护。",tone:.good)
        }
    }
    var protectionStartBlocked:Bool {
        !m.protectionCanStart
    }
    var canDirectReprepare:Bool {
        m.dedicatedEngine && m.configured && !m.hasConfigurationDraft && !m.pluginUpdatePending && !m.hasUnfinishedPreparation && m.setupEvidence?.interrupted != true && ["prepare","deploy"].contains(m.changeFlowPhase)
    }
    var directReprepareLabel:String {
        m.changeFlowPhase=="deploy" ? "写入并启动…":(m.workbenchCanStop ? "重新准备并启动…":"准备并启动…")
    }

    // MARK: Overview

    @ViewBuilder var connectionAttention:some View {
        if let run=m.visibleSetupRun {
            VStack(alignment:.leading,spacing:12) {
                HStack(alignment:.center,spacing:10) {
                    Text(setupRunHeadline).font(.headline)
                    Spacer(minLength:8)
                    if m.setupRun == nil {
                        Button(run.finished ? "完成":"收起"){withAnimation(CareMotion.snappy){m.dismissSetupRun()}}.buttonStyle(.careQuiet)
                    }
                }
                CareChecklist(items:setupRunItems(run),activeProgress:m.pluginInstallFraction) {item in setupRunFix(run,item)}
                if m.setupRun != nil {setupRunControls}
            }.padding(18).careSurface(radius:14,lifted:true).transition(.opacity.combined(with:.offset(y:-6)))
        }
        CareNow {now in
            let summary=m.protectionSummary(now)
            if summary.kind=="blocked" {
                CareBanner(title:summary.title,detail:summary.detail,tone:.danger) {
                    if m.browserProtectionNeedsRecheck {Button(m.browserProgramNeedsRecovery ? "恢复保护…":"重新启动并检查"){m.requestBrowserProtectionRecheck()}.buttonStyle(.carePrimarySmall)}
                    else {action("重新检查连接",["desktop","ready",m.env]).disabled(protectionStartBlocked)}
                    if m.dedicatedEngine {
                        let slot:RouteSlot=m.setupFailureKind == .outerUnreachable(isTransit:true) ? .transit:.exit
                        Button(slot == .transit ? "更换中转节点…":"更换出口节点…") {openRouteEditor(slot)}.buttonStyle(.carePrimarySmall).disabled(m.busy || m.setupRun != nil)
                    } else {
                        Button("查看并修复"){m.openChangeFlow()}
                    }
                }
            }
        }
        if m.journeyNeedsAttention && m.visibleSetupRun == nil {
            CareBanner(title:m.journeyTitle,detail:m.journeyDetail,tone:.attention) {
                if canDirectReprepare {
                    Button(directReprepareLabel){m.request(["desktop-setup"])}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                    Button("查看设置向导"){m.openSetupJourney()}.buttonStyle(.careQuietSmall).disabled(m.busy)
                } else {
                    Button("继续设置"){m.openSetupJourney()}.buttonStyle(.carePrimarySmall)
                }
            }
        }
        if let lock=m.exitIpLock,lock.drift.detected {
            CareBanner(title:"静态 IP 锁已拦截：出口 IP 发生变化",detail:"当前节点原锁定出口为 \(lock.baselineMaskedIP ?? "—")（\(lock.baselineCountry ?? "—")），本次实测为 \(lock.drift.maskedIP ?? "—")（\(lock.drift.country ?? "—")）。Guard 已暂停外网，请核对是否确认更新基准 IP。",tone:.danger) {
                Button("确认更新基准 IP…"){m.confirmExitIpLockDrift()}.buttonStyle(.carePrimarySmall).disabled(m.busy)
                Button("关闭静态 IP 锁…"){m.setExitIpLock(false)}.buttonStyle(.careQuietSmall).disabled(m.busy)
            }
        }
        if let h=m.exitHistoryReport,h.state=="recorded",(h.changes ?? 0)>=3 {
            CareBanner("48 小时内出口 IP 变化了 \(h.changes ?? 0) 次",detail:"同一条线路的出口地址在反复变化，对服务端来说网络环境不稳定。这只是本地记录，不是账号风险评分，也不影响连接；如果节点本来就是轮换出口，可以换成出口固定的节点。",tone:.attention)
        }
        if let node=m.nodeCertificateFailure {
            CareBanner(title:"节点 "+node+" 的证书校验没通过",detail:"常见原因是机场使用自签证书。信任后，专用代理不再核实这个节点的服务器身份（和 Clash 对订阅里声明不验证的节点的处理一样）；连接检查和其他保护照常执行。不确定时先运行证书诊断。",tone:.attention) {
                Button("证书诊断…"){m.request(["desktop","tls-diagnose",m.env])}.disabled(m.busy)
                Button("信任此节点…"){m.request(["desktop","node-certificate-trust",m.env])}.buttonStyle(.carePrimarySmall).disabled(m.busy)
            }
        }
        if m.dedicatedEngine && !m.privateNetworkReason.isEmpty && m.privateNetworkKind != "ready" {
            CareBanner(title:"内置代理需要注意",detail:m.privateNetworkReason,tone:.attention) {
                Button("查看来源与网卡"){connectionTab="来源与网卡"}
            }
        }
    }
    /// Live interactive topology card at the top of 连接与保护: brings the welcome diagram's visual
    /// clarity into real daily checks, with clickable hops for immediate diagnostics.
    var connectionTopologyCard:some View {
        CareNow {now in
            let summary=m.protectionSummary(now)
            let regionFresh=m.regionReport?.isFresh(now) ?? false
            let browser=browserCheckSummary
            VStack(alignment:.leading,spacing:14) {
                HStack(alignment:.center,spacing:10) {
                    CareEyebrow("当前连接链路",color:summary.passed ? .careAccent:.secondary)
                    Text("点击任意节点查看详情或处理问题").font(.caption).foregroundStyle(.tertiary)
                    Spacer(minLength:8)
                    if m.backgroundRunning==true {
                        Button("全部检查"){m.runAllChecks()}.buttonStyle(.carePrimary).controlSize(.small).disabled(m.busy || !m.configured)
                    } else if canDirectReprepare {
                        Button(directReprepareLabel){m.request(["desktop-setup"])}.buttonStyle(.carePrimary).controlSize(.small).disabled(m.busy)
                    } else {
                        Button("启动保护"){m.run(["desktop","ready",m.env])}.buttonStyle(.carePrimary).controlSize(.small).disabled(m.busy || protectionStartBlocked)
                    }
                }
                LiveRouteBar(
                    now:now,
                    onNavigateConnection:{},
                    onOpenNodeChange:{openRouteEditor($0)},
                    onOpenInterface:{connectionTab="来源与网卡"},
                    onOpenClaude:{navigate(.claude)}
                ).environmentObject(m)
                Rectangle().fill(Color.careHairline).frame(height:1)
                CareFlow(spacing:10) {
                    topologyBadge("出口",summary.title,ready:summary.passed,unknown:["unknown","checking","recovering","setup"].contains(summary.kind))
                    topologyBadge("地区与时区",m.regionReport?.timezone ?? (regionFresh ? "已匹配":"尚未检查"),ready:regionFresh,unknown:m.regionReport==nil)
                    topologyBadge("浏览器实测",browser.2 ? "尚未实测":browser.1 ? "全部符合":"有项未通过",ready:browser.1,unknown:browser.2)
                }
            }.padding(18).careSurface(radius:14,lifted:true)
        }
    }
    private func topologyBadge(_ label:String,_ value:String,ready:Bool,unknown:Bool)->some View {
        let color:Color=unknown ? .secondary:ready ? .careAccent:CareTone.attention.color
        return HStack(spacing:6) {
            Image(systemName:unknown ? "circle.dotted":ready ? "checkmark.circle.fill":"exclamationmark.circle.fill").font(.caption).foregroundStyle(color)
            Text(label).font(.caption.weight(.medium)).foregroundStyle(.secondary)
            Text(value).font(.caption).foregroundStyle(unknown ? Color.secondary:color).lineLimit(1)
        }.padding(.horizontal,10).padding(.vertical,5)
            .background(color.opacity(unknown ? 0.05:0.08),in:Capsule())
    }

    var exitNodeSummary:String {
        if m.savedNode.isEmpty {return m.node.isEmpty ? "还没有读取节点设置":m.node+"（尚未保存）"}
        return m.savedNode+(m.savedCountry.isEmpty ? "":" · 预期 "+m.savedCountry)+(m.savedNodeProvider.isEmpty ? "":" · 来源："+m.savedNodeProvider)
    }
    var currentEngineReview:PrivateEngineReview? {m.privateEngineReview.flatMap{$0.environment==m.env ? $0:nil}}
    var exitSection:some View {
        CareGroup(title:"出口",detail:"这个环境的 Claude 从哪里连出去") {
            if m.dedicatedEngine {
                CareNavRow(title:"出口节点",icon:"arrow.triangle.branch",value:exitNodeSummary,detail:m.connectionDraft.transit.map{"两跳中转："+$0.name+($0.label.isEmpty ? "":"（"+$0.label+"）")} ?? "未使用两跳中转"){connectionTab="更换节点"}
                CareDivider()
                CareNavRow(title:"来源与出口网卡",icon:"network",value:currentEngineReview?.interfaceName ?? (m.connectionDraft.interfaceName.isEmpty ? "尚未读取":m.connectionDraft.interfaceName),detail:currentEngineReview.map{($0.source.label.isEmpty ? "原导入文件":$0.source.label)+" · "+$0.sourceLabel} ?? "只用于导入和检查；CC Care 不会在后台自动更新节点"){connectionTab="来源与网卡"}
                CareDivider()
                CareNavRow(title:"订阅",icon:"list.bullet.rectangle",detail:"更新订阅列表不会更换当前连接"){connectionTab="订阅管理"}
                CareDivider()
                CareRow("运行状态",m.privateEngineStateLabel,help:"进程正在运行不代表连接检查已通过；检查结果在下方“检查”中。") {Button("读取状态"){m.run(["desktop","private-engine-status",m.env])}.disabled(m.busy)}
                CareDivider()
                if let trust=m.nodeCertificateTrust {
                    CareRow("节点证书","已信任 "+trust.node+"，不核实机场服务器身份"+(trust.automatic ? "（旧版自动记录）":""),tone:.orange) {Button("撤销信任…"){m.request(["desktop","node-certificate-untrust",m.env])}.disabled(m.busy)}
                    CareDivider()
                }
                CareMore(m.connectionBaseline.transit != nil ? "加速与中转策略":"开发下载加速") {
                    SpeedAndTransitSettingsView(onOpenTransit:{openRouteEditor(.transit)}).environmentObject(m)
                }
                CareDivider()
                CareMore("更多") {
                    CareMoreAction("检查上次写入是否完整，必要时恢复") {Button("检查中断记录…"){m.request(["desktop","private-engine-recover",m.env])}.disabled(m.busy)}
                    CareMoreAction("保存连接后，继续准备专用程序、写入后台设置并检查连接") {Button("继续完成保护设置"){m.openSetupJourney();m.showJourneyStep(2)}}
                    CareMoreAction("修改软件、程序位置，或重新准备专用程序") {Button("检查软件与程序路径…"){m.openSetupJourney(revealAdvanced:true);m.showJourneyStep(2)}}
                    note("运行方式：CC Care 内置代理。CC Care 自带 Mihomo，只为这个环境的 Claude 提供代理与 DNS；不改 Clash 脚本，不创建第二个 TUN，日常 Clash 可以继续使用 TUN。")
                }
            } else {
                CareNavRow(title:"节点",icon:"arrow.triangle.branch",value:exitNodeSummary){m.openChangeFlow();m.showJourneyStep(1)}
                CareDivider()
                CareRow("运行方式",m.proxyClientTitle+"（外部 Clash 兼容模式）",help:"外部兼容模式依赖 Clash 持续运行，写入接入配置后需要在 Clash 中重载。") {Button("打开 "+m.proxyClientTitle){m.openProxyClient()}}
                CareDivider()
                CareNavRow(title:"Clash DNS 策略",icon:"globe",value:m.networkDNSPolicyLabel){showDNSPolicy=true;m.openSetupJourney(edit:true);m.showJourneyStep(1)}
                CareDivider()
                CareMore("更多：改用内置专用代理、修改节点或软件") {
                    CareMoreAction("改用 CC Care 内置专用代理（推荐）：导入节点后不再依赖 Clash 运行") {Button("导入节点"){connectionTab="更换节点"}}
                    CareMoreAction("修改软件、程序位置，或重新准备专用程序") {Button("检查软件与程序路径…"){m.openSetupJourney(revealAdvanced:true);m.showJourneyStep(2)}}
                }
            }
        }
    }
    var savedLanguagePolicy:String {m.regionReport?.languagePolicy ?? "en-US"}
    func languageTitle(_ code:String)->String {
        switch code {case "auto":return "按出口国家选择";case "ja-JP":return "日本語";case "zh-TW":return "繁體中文（台灣）";case "zh-HK":return "繁體中文（香港）";case "en-US":return "英文（en-US，默认）";default:return code}
    }
    var regionSection:some View {
        CareNow {now in
            let r=m.regionReport, fresh=r?.isFresh(now) ?? false
            CareGroup(title:"地区与语言",detail:"专用程序对外显示的时区、语言和定位") {
                CareRow("出口地区",r?.label(now) ?? "尚未检查；国家设置不能代替 IP 时区检查",tone:fresh ? accent:nil) {
                    if r?.enabled != true {action("启用出口地区保护",["desktop","region-enable",m.env],write:true).disabled(!m.configured)}
                }
                CareDivider()
                CareRow("时区","按出口 IP 自动查询"+(r?.timezone.map{" → "+$0} ?? "，尚未取得"),help:"美国不会只按 US 随便选一个城市；具体时区来自实际出口 IP。")
                CareDivider()
                CareNavRow(title:"语言",icon:"character.bubble",value:languageTitle(savedLanguagePolicy),detail:"CLI、插件和专用 Firefox 共用"){connectionTab="语言"}.disabled(!m.configured)
                CareDivider()
                CareRow("网页定位",webLocationSummary,tone:m.browserCheck?.checks.geolocationBlocked==true ? accent:nil,help:"浏览器拒绝定位不等于 macOS 原生定位已全面隔离；普通应用和日常浏览器不在保护范围。")
            }
        }
    }
    var webLocationSummary:String {
        if let blocked=m.browserCheck?.checks.geolocationBlocked {return blocked ? "专用 Firefox 拒绝定位（浏览器检查已确认）":"浏览器检查没有确认拒绝定位，见下方“浏览器读数”"}
        let r=m.regionReport
        return r?.browserPolicy=="denied" || r?.geolocation=="browser-policy-denied" ? "已设置为拒绝，尚未用浏览器检查确认":"尚未确认"
    }
    var regionLanguageEditor:some View {
        VStack(alignment:.leading,spacing:CareMetrics.pageSpacing) {
            CareGroup(title:"专用程序语言",detail:"当前："+languageTitle(savedLanguagePolicy)) {
                HStack(spacing:12) {
                    Text("改为").font(.callout).frame(width:CareMetrics.labelWidth,alignment:.leading)
                    Picker("专用程序语言",selection:Binding(get:{m.regionLanguageChoice},set:{m.regionLanguageChoice=$0;m.regionLanguageEdited=true;m.regionLanguagePlan=""})) {
                        Text("保持英文（默认）").tag("en-US")
                        Text("按出口国家选择（先验证）").tag("auto")
                        Text("日本語").tag("ja-JP")
                        Text("繁體中文（台灣）").tag("zh-TW")
                        Text("繁體中文（香港）").tag("zh-HK")
                    }.labelsHidden().frame(width:240).disabled(m.busy)
                    Spacer(minLength:0)
                }.padding(.horizontal,CareMetrics.rowInset).padding(.vertical,8).frame(minHeight:44)
                CareText("非英文选项会先用本机 Firefox 的空白资料验证语言和日期格式；不一致就保留原设置。已经打开的专用窗口不会自动换语言；保存后退出并重新准备、打开。")
            }
            CarePanel(highlighted:!m.regionLanguagePlan.isEmpty) {
                HStack(alignment:.center,spacing:12) {
                    Text(m.regionLanguagePlan.isEmpty ? (m.regionLanguageChoice==savedLanguagePolicy ? "和已保存的语言相同，没有改动。":"先预览，再确认保存。"):"将保存当前语言策略，保留节点和账号。保存后需要重新准备专用程序并写入后台设置。").font(.callout).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                    Spacer(minLength:8)
                    if m.regionLanguagePlan.isEmpty {Button("预览语言修改"){m.previewRegionLanguage()}.buttonStyle(.carePrimary).disabled(m.busy || !m.configured)}
                    else {Button("保存这次语言修改"){m.request(["desktop","region-language-apply",m.env,m.regionLanguagePlan])}.buttonStyle(.carePrimary).disabled(m.busy)}
                }
            }
        }
    }

    // MARK: Checks

    var browserCheckSummary:(String,Bool,Bool) {
        guard let r=m.browserCheck else {return (m.browserCheckOutput.isEmpty ? "尚未实测":"结果无法完整解析，展开下方查看",false,m.browserCheckOutput.isEmpty)}
        let passed=r.checks.webRTCDisabled && r.checks.timezoneMatchesExit==true && r.checks.languageMatchesRegion==true && r.checks.geolocationBlocked==true
        return ((passed ? "时区、语言、定位与 WebRTC 读数符合设置":"部分读数未通过或未确认，展开下方查看")+" · "+r.measuredAt,passed,false)
    }
    var tlsDiagnosisSummary:(String,Bool) {
        guard let report=m.tlsDiagnosis else {return ("尚未诊断；检测服务的证书出问题时用它判断原因",false)}
        if let error=report.findings.first(where:{$0.severity=="error"}) {return (error.text,false)}
        return (report.findings.first?.text ?? "已完成",report.findings.contains{$0.code=="ok"})
    }
    /// Every service answered at the HTTP level; 403/429/5xx stay visible as attention.
    var serviceCheckPassed:Bool {!m.serviceChecks.isEmpty && m.serviceChecks.allSatisfy{["needs-authentication","http-response","redirect-not-followed"].contains($0.access)}}
    var serviceCheckSummary:String {
        m.serviceChecks.isEmpty ? "尚未检查；会访问 claude.ai 和 api.anthropic.com，不发送账号凭据":m.serviceChecks.map{$0.host+"："+$0.label+($0.httpStatus.map{"（HTTP \($0)）"} ?? "")}.joined(separator:"\n")
    }
    var checksSection:some View {
        CareGroup(title:"检查",detail:"只读检查，不改设置",trailing:{
            Button("全部检查"){m.runAllChecks()}.buttonStyle(.carePrimarySmall).disabled(m.busy || !m.configured || m.backgroundRunning != true)
                .help(m.backgroundRunning==true ? "依次检查连接、时区与语言和浏览器读数（会打开专用 Firefox 的本机检查页）。带“…”的检查会访问第三方服务，需要单独确认。":"先启动保护：点下方“出口”一行的“启动保护”")
        }) {
            CareNow {now in VStack(spacing:0) {
                let summary=m.protectionSummary(now)
                CareStatusRow("出口",summary.title+(summary.passed ? (m.guardCheckedAt.map{" · 检查于 "+$0.formatted(date:.omitted,time:.shortened)} ?? "")+(m.exitProbeFallbackHost.map{" · 主检测网站证书校验未通过，已用备用检测网站 "+$0} ?? ""):"："+summary.detail),ready:summary.passed,unknown:["unknown","checking","recovering","setup"].contains(summary.kind)) {
                    if m.backgroundRunning==true {action("检查",["guard","check","--env",m.env]).disabled(!m.configured)}
                    else if canDirectReprepare {Button(directReprepareLabel){m.request(["desktop-setup"])}.buttonStyle(.carePrimarySmall).disabled(m.busy)}
                    else {action("启动保护",["desktop","ready",m.env]).disabled(protectionStartBlocked)}
                }
                if let message=m.networkCheckMessages["guard check"] {note(message).padding(.horizontal,14).padding(.bottom,6)}
                CareDivider()
                let region=m.regionReport
                CareStatusRow("时区与语言",region?.label(now) ?? "尚未检查",ready:region?.isFresh(now) ?? false,unknown:region==nil) {action("检查",["desktop","region-check",m.env]).disabled(!m.configured)}
            }}
            CareDivider()
            let browser=browserCheckSummary
            CareStatusRow("浏览器读数",browser.0,ready:browser.1,unknown:browser.2) {action("检查",["desktop","browser-check",m.env]).disabled(!m.configured)}
            CareDivider()
            CareMore("最近动态："+recentActivityTitle) {
                recentActivity
                CareMoreAction("重新读取已保存的检查结果，不发起新的检查") {Button("重新读取"){m.run(["desktop","dashboard",m.env])}.disabled(m.busy || !m.configured)}
            }
            CareDivider()
            CareMore("地区检查详情与本地自测") {regionDetails}
            if !m.browserCheckOutput.isEmpty {
                CareDivider()
                CareMore("最近一次浏览器实测") {browserMeasurementCard}
            }
        }
    }
    var deepChecksSection:some View {
        CareGroup(title:"深入诊断",detail:"会访问第三方检测服务，逐项确认后才运行") {
            CareStatusRow("出口网络",m.exitProfile?.summary ?? ExitProfile.empty.summary,ready:m.exitProfile?.looksFine==true,unknown:m.exitProfile?.recorded != true) {
                Button("检查…"){
                    guard let data=try? JSONSerialization.data(withJSONObject:["env":m.env,"acknowledge":true]),let text=String(data:data,encoding:.utf8) else{return}
                    m.request(["desktop","exit-profile-check",text])
                }.disabled(m.busy || !m.configured)
            }
            CareDivider()
            let dns=m.protectionReport?.dns
            CareStatusRow("专用 DNS",(dns?.detail ?? "尚无当前连接的专用 DNS 实测")+(dns?.measuredAt.map{" · 实测于 "+$0} ?? ""),ready:dns?.state=="passed",unknown:dns?.state != "passed" && dns?.measuredAt==nil) {Button("检查…"){m.request(["desktop","protection-dns-check",m.env])}.disabled(m.busy || !m.configured)}
            CareDivider()
            CareStatusRow("Claude 服务",serviceCheckSummary,ready:serviceCheckPassed,unknown:m.serviceChecks.isEmpty) {
                Button("检查…") {
                    guard let data=try? JSONSerialization.data(withJSONObject:["env":m.env,"acknowledge":true]),let text=String(data:data,encoding:.utf8) else{return}
                    m.request(["desktop","service-transport-check",text])
                }.disabled(m.busy || !m.configured)
            }
            CareDivider()
            CareStatusRow("证书诊断",tlsDiagnosisSummary.0,ready:tlsDiagnosisSummary.1,unknown:m.tlsDiagnosis==nil) {
                Button("检查…"){m.request(["desktop","tls-diagnose",m.env])}.disabled(m.busy || !m.configured)
            }
            if let report=m.tlsDiagnosis {
                CareDivider()
                CareMore("证书诊断详情：直连与经过节点") {
                    ForEach(report.findings){f in Label(f.text,systemImage:f.severity=="error" ? "exclamationmark.triangle.fill":f.severity=="ok" ? "checkmark.circle":"info.circle").font(.callout).foregroundStyle(f.severity=="error" ? Color.orange:Color.secondary).fixedSize(horizontal:false,vertical:true)}
                    ForEach(report.rows){r in CareMoreAction(r.host+" · "+r.pathLabel+"："+r.resultLabel+(r.issuer.map{"（签发者 "+$0+"）"} ?? "")){EmptyView()}}
                    note("诊断时间："+report.checkedAt+"。证书校验不通过的连接没有发送任何请求。")
                }
            }
            if !m.dedicatedEngine {
                CareDivider()
                CareStatusRow("Clash 配置",m.networkCheckMessages["network audit"] ?? "检查 Clash 当前配置与 CC Care 接入",ready:false,unknown:true) {action("检查",["network","audit","--env",m.env,"--live"]).disabled(!m.configured)}
                CareDivider()
                CareStatusRow("DNS 路径",m.networkCheckMessages["dns check"] ?? (["strict","fallback"].contains(m.savedDNSMode) ? "尚未检查":"需要先在 Clash DNS 策略中选择严格或备用模式"),ready:false,unknown:true) {action("检查",["dns","check","--env",m.env]).disabled(!m.configured || !["strict","fallback"].contains(m.savedDNSMode))}
            }
            CareDivider()
            CareMore("检查范围：能证明什么、不能证明什么") {checkBoundaries}
        }
    }
    var recentActivityTitle:String {
        guard let history=m.exitHistoryReport,history.state=="recorded" else {return m.recoveryEvents.isEmpty ? "暂无记录":"自动恢复 \(m.recoveryEvents.count) 次"}
        return "出口变化 \(history.changes ?? 0) 次 · \(history.distinctExits ?? 0) 个出口"+(m.recoveryEvents.isEmpty ? "":" · 自动恢复 \(m.recoveryEvents.count) 次")
    }
    @ViewBuilder var recentActivity:some View {
        if let time=m.guardCheckedAt {note("保护最近检查："+time.formatted(date:.abbreviated,time:.standard))}
        if !m.guardReason.isEmpty {DisclosureGroup("最近一次检查的原因") {Text(m.clean(m.guardReason)).font(.caption).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading)}.font(.callout)}
        if !m.recoveryEvents.isEmpty {
            Text("恢复过程").font(.callout.weight(.semibold))
            ForEach(Array(m.recoveryEvents.reversed())){event in
                HStack(alignment:.top){Text(m.parseStatusDate(event.at)?.formatted(date:.omitted,time:.standard) ?? "时间待确认").font(.caption.monospaced()).foregroundStyle(.secondary);Text(event.label).font(.callout)}
            }
            note("只记录最近的状态变化，不包含网址、账号或完整 IP。")
        }
        exitHistoryDetails
    }
    @ViewBuilder var regionDetails:some View {
        if let r=m.regionReport {
            CareRow("出口国家",r.country ?? "尚未取得")
            CareRow("出口时区",r.timezone ?? "尚未取得")
            CareRow("语言和地区",[r.language,r.locale].compactMap{$0}.joined(separator:" · ").isEmpty ? "尚未取得":[r.language,r.locale].compactMap{$0}.joined(separator:" · "))
            if let ip=r.ipMasked {CareRow("脱敏 IP",ip)}
            if let checked=r.checkedAt?.date {CareRow("最近查询",checked.formatted(date:.abbreviated,time:.standard))}
        } else {note("尚未检查。点击上方“时区与语言”的“检查”。")}
        if let p=m.regionReport?.processProbe {
            Text("本地启动链路自测").font(.callout.weight(.semibold))
            CareStatusRow("Node 时区",p.timezone ?? "尚未取得",ready:p.timezoneMatches==true,unknown:p.timezoneMatches==nil)
            CareStatusRow("Node 语言",[p.language,p.locale].compactMap{$0}.joined(separator:" · "),ready:p.languageMatches==true,unknown:p.languageMatches==nil)
            CareStatusRow("定位接口",p.geolocationDenied==true ? "自测接口拒绝定位":"尚未确认拒绝定位",ready:p.geolocationDenied==true,unknown:p.geolocationDenied==nil)
            note("这次只运行了本地受管 Node 自测，没有运行真实 Claude CLI 或插件，也没有验证原生定位接口。")
        }
    }
    @ViewBuilder var checkBoundaries:some View {
        note("连接检查通过只说明：经过 CC Care 的 Claude 连接，最近一次连接检查通过，节点和国家与设置一致。不说明账号在服务器端仍有效、整台 Mac 的流量都受保护或网页版已经登录。")
        note("专用 DNS 检查访问 Cloudflare 的出口与 DNS 诊断地址，不访问 Claude，不改系统 DNS；未完成或结果未知时，不会仅因此停止保护。")
        note("Claude 服务检查只看 HTTP 响应，不代表已登录或可以正常聊天；不会自动运行。")
        note("这里不会修改整台 Mac 的时区或系统语言。浏览器拒绝定位不等于 macOS 原生定位已全面隔离；普通应用和日常浏览器不在这里的保护范围。")
        if let report=m.protectionReport {ForEach(report.boundaries,id:\.self){note($0)}}
    }
    var macNetworkLine:some View {
        CareGroup {
            CareNavRow(title:"这台 Mac 的 DNS 与 IPv6",icon:"desktopcomputer",value:m.selectedNetworkService?.ipv6Label ?? "",detail:"影响所有应用，不随环境切换；在“设置与帮助”中管理"){jump(.settings,tab:"Mac 网络")}
        }
    }

    // MARK: Editors

    var routeSummary:String {
        "本机 → "+(m.connectionDraft.transit.map{$0.name+" → "} ?? (m.transitActive ? "（待选中转） → ":""))+(m.node.isEmpty ? "（待选出口）":m.node)+(m.country.isEmpty ? "":" · "+m.country.uppercased())+(m.connectionDraft.interfaceName.isEmpty ? "":" · "+m.connectionDraft.interfaceName)
    }
    var nodeChangeEditor:some View {
        VStack(alignment:.leading,spacing:16) {
            if let record=m.visibleSetupRun {
                // A saved change runs here; the node list returns when the run is put away.
                VStack(alignment:.leading,spacing:12) {
                    Text(setupRunHeadline).font(.title3.weight(.semibold)).contentTransition(.opacity)
                    CareChecklist(items:setupRunItems(record),activeProgress:m.pluginInstallFraction) {item in setupRunFix(record,item)}
                    if m.setupRun != nil {setupRunControls}
                    else {HStack {Spacer();Button(record.finished ? "完成":"收起"){withAnimation(CareMotion.snappy){m.dismissSetupRun()}}.buttonStyle(.careQuiet)}}
                }.transition(.opacity.combined(with:.offset(y:-6)))
            } else {
                ClaudeNodeSelection().environmentObject(m)
                if m.dedicatedEngine {
                    if m.privatePlanIsCurrent,let plan=m.privateConnectionPlan {
                        CareMore("将要改动什么？") {
                            if let endpoint=plan.endpoint {note("服务器："+endpoint.domain+" → "+endpoint.address+"（固定地址；预览 10 分钟内有效）")}
                            ForEach(plan.changes,id:\.self){note("• "+$0)}
                        }
                    }
                } else {
                    CarePanel(highlighted:m.privatePlanIsCurrent) {
                        HStack(alignment:.center,spacing:12) {
                            VStack(alignment:.leading,spacing:4) {
                                Text(routeSummary).font(.callout.weight(.semibold)).lineLimit(2).textSelection(.enabled)
                                if !m.privateNodeReady {Text(m.privateConnectionBlockers.joined(separator:" ")).font(.caption).foregroundStyle(.orange).fixedSize(horizontal:false,vertical:true)}
                                else if !m.endpointDNSReady {Text("请先勾选上方的域名解析确认。").font(.caption).foregroundStyle(CareTone.attention.color).fixedSize(horizontal:false,vertical:true)}
                                else {Text("先预览，再确认保存。不会修改 Clash 订阅、TUN 或 Mac 网络设置。").font(.caption).foregroundStyle(.secondary)}
                            }
                            Spacer(minLength:8)
                            if m.hasConfigurationDraft {Button("放弃修改"){m.discardConfigurationChanges()}.disabled(m.busy)}
                            if m.privatePlanIsCurrent {Button("重新预览"){m.previewPrivateConnection()}.disabled(m.busy || !m.privateNodeReady || !m.endpointDNSReady)}
                            else {Button("预览改动"){m.previewPrivateConnection()}.buttonStyle(.carePrimary).disabled(m.busy || !m.privateNodeReady || !m.endpointDNSReady)}
                        }
                        if m.privatePlanIsCurrent,let plan=m.privateConnectionPlan {
                            Divider()
                            Text("确认这次改动").font(.headline)
                            Text("将使用："+plan.node+" · "+plan.interfaceName).font(.callout)
                            if let endpoint=plan.endpoint {Text("服务器："+endpoint.domain+" → "+endpoint.address+"（固定地址；预览 10 分钟内有效）").font(.caption).textSelection(.enabled)}
                            ForEach(plan.changes,id:\.self){Text("• "+$0).font(.callout)}
                            note("保存后还需要准备专用程序、写入后台设置，再检查连接。已保存节点持续可用，不需要定期确认。")
                            HStack {Spacer();Button("保存连接，继续准备保护"){m.applyPrivateConnection(prepare:false)}.buttonStyle(.carePrimary).disabled(m.busy)}
                        }
                    }
                }
                if m.dedicatedEngine && m.journeyNeedsAttention && !m.hasConfigurationDraft {
                    CareBanner(title:m.journeyTitle,detail:m.journeyDetail,tone:.attention){Button("继续："+m.journeyTitle){m.continueJourney()}.buttonStyle(.carePrimarySmall)}
                }
            }
        }.careAnimation(CareMotion.gentle,value:m.visibleSetupRun==nil)
    }
    /// Built-in proxy, node page, something changed: one bar at the bottom saves it and restarts.
    var showsNodeChangeBar:Bool {
        currentSection == .connection && connectionTab=="更换节点" && m.dedicatedEngine && m.configured && m.visibleSetupRun==nil && m.privateConnectionNeedsSave
    }
    var nodeChangeBar:some View {
        let before=m.savedNode.isEmpty ? "原来的节点":m.savedNode+(m.savedCountry.isEmpty ? "":" · "+m.savedCountry.uppercased())
        let after=(m.connectionDraft.transit.map{$0.name+" → "} ?? "")+(m.node.isEmpty ? "尚未选择":m.node)+(m.country.isEmpty ? "":" · "+m.country.uppercased())
        let canSave = m.privateNodeReady && m.endpointDNSReady
        let caption:String = {
            if !m.privateNodeReady {return m.privateConnectionBlockers.joined(separator:" ")}
            if !m.endpointDNSReady {return "请先勾选上方的域名解析确认，再保存并重启。"}
            return "保存前一直使用原来的节点。"+(m.workbenchCanStop ? "保存时会先停止保护：请先退出专用 VSCode 和 Firefox，终端与 Cindy 里的 Claude 任务不用退出。":"")
        }()
        return HStack(spacing:12) {
            VStack(alignment:.leading,spacing:3) {
                HStack(spacing:6) {
                    Text(before).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                    Image(systemName:"arrow.right").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                    Text(after).fontWeight(.semibold).lineLimit(1).truncationMode(.middle)
                }.font(.callout)
                Text(caption).font(.caption).foregroundStyle(canSave ? Color.secondary:CareTone.attention.color).lineLimit(2)
            }
            Spacer(minLength:12)
            Button("放弃"){m.discardConfigurationChanges()}.buttonStyle(.careQuiet).disabled(m.busy || !m.hasConfigurationDraft)
            Button("保存并重新启动…"){startSaveAndRestart()}.buttonStyle(.carePrimary).disabled(m.busy || !canSave)
        }.padding(.horizontal,28).padding(.vertical,12).background(.bar).overlay(alignment:.top){Divider()}
    }
}
