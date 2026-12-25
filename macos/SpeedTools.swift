import SwiftUI

struct NodeProbeResult:Decodable,Equatable {
    let name:String
    let status:String
    let reachable:Bool?
    let medianMs:Int?
    let lossPercent:Int?
    let note:String?
}

struct NodeProbeBatch:Decodable {
    let interfaceName:String
    let checkedAt:String
    let total:Int
    let results:[NodeProbeResult]
}

struct TransitHealthReport:Decodable,Equatable {
    let environment:String
    let hasTransit:Bool
    let transitName:String?
    let interfaceName:String?
    let autoFollow:Bool?
    let isPool:Bool?
    let checkedAt:String
    let currentReachable:Bool?
    let currentMs:Int?
    let currentLossPercent:Int?
    let sourceChanged:Bool?
    let entryChanged:Bool?
    let candidateReachable:Bool?
    let candidateMs:Int?
    let candidateLossPercent:Int?
    let canRefresh:Bool?
    let recommendRefresh:Bool?
    let reason:String?

    var summaryBadge:String? {
        guard hasTransit else {return nil}
        if currentReachable == false {return isPool == true ? "TCP 抽检未连通":"中转连不上"}
        if let ms=currentMs {
            if let loss=currentLossPercent,loss > 0 {return "中转 \(ms)ms · 丢包 \(loss)%"}
            return "中转 \(ms)ms · 0% 丢包"
        }
        return nil
    }
    var hasIssue:Bool {
        hasTransit && (recommendRefresh == true || currentReachable == false || (currentLossPercent ?? 0) >= 10)
    }
}

struct TransitRefreshPlan:Decodable {
    let id:String
    let environment:String
    let transitName:String
    let finalNode:String
    let expectedCountry:String
    let interfaceName:String
    let changed:Bool
    let addressChanged:Bool
    let expiresAt:Double
    let changes:[String]
}

struct DevAccelerationCategory:Decodable,Identifiable,Equatable {
    let id:String
    let label:String
    let detail:String
    let hosts:[String]
}

struct DevAccelerationStatus:Decodable,Equatable {
    let environment:String
    let supported:Bool
    let hasTransit:Bool?
    let availableVias:[String]?
    let via:String?
    let enabled:Bool
    let categories:[String]
    let port:Int?
    let catalog:[DevAccelerationCategory]
}

@MainActor extension Controller {
    static let transitHealthInterval:TimeInterval = 600
    static let subscriptionAutoCheckInterval:TimeInterval = 1800

    func consumeSpeedDashboard(_ values:[String:Any]) {
        if let raw=values["devAcceleration"],JSONSerialization.isValidJSONObject(raw),let bytes=try? JSONSerialization.data(withJSONObject:raw),let decoded=try? JSONDecoder().decode(DevAccelerationStatus.self,from:bytes),decoded.environment==env {
            assign(\.devAcceleration,decoded)
            if !devAccelDraftDirty {
                devAccelDraftCategories=Set(decoded.categories)
                devAccelDraftVia=decoded.via ?? (decoded.hasTransit == true ? "transit":"host")
            }
        } else if !dedicatedEngine {
            assign(\.devAcceleration,nil);devAccelDraftCategories=[];devAccelDraftVia="host";devAccelDraftDirty=false
        }
        if let tp=values["transitPolicy"] as? [String:Any],let auto=tp["autoFollow"] as? Bool {
            assign(\.transitAutoFollow,auto)
        }
    }

    func resetTransitHealth() {
        transitHealthRequest=nil
        transitHealthChecking=false
        transitHealth=nil
        transitHealthIssue=nil
        transitHealthCheckedAt[env]=nil
    }

    func acceptTransitHealth(_ json:String?,environment:String,request:UUID) -> TransitHealthReport? {
        guard env==environment,transitHealthRequest==request else{return nil}
        transitHealthRequest=nil
        transitHealthChecking=false
        guard let json,let bytes=json.data(using:.utf8),let report=try? JSONDecoder().decode(TransitHealthReport.self,from:bytes),report.environment==environment,report.hasTransit else {
            transitHealth=nil
            transitHealthCheckedAt[environment]=nil
            transitHealthIssue="本次未取得中转检查结果。可以重新检查，或打开中转选择器。"
            return nil
        }
        transitHealthIssue=nil
        transitHealth=report
        transitHealthCheckedAt[environment]=Date()
        if let auto=report.autoFollow {assign(\.transitAutoFollow,auto)}
        return report
    }

    func refreshTransitHealthInBackground(force:Bool=false) {
        guard dedicatedEngine,connectionBaseline.transit != nil,!busy,!transitHealthChecking,!transitRefreshPlanning,setupRun == nil,!env.isEmpty else {return}
        let target=env
        if !force,let last=transitHealthCheckedAt[target],Date().timeIntervalSince(last) >= 0,Date().timeIntervalSince(last) < Self.transitHealthInterval {return}
        let request=UUID()
        transitHealthRequest=request
        transitHealthChecking=true
        readInBackground(["desktop","transit-health",target],timeout:35) { [weak self] json in
            guard let self,let report=self.acceptTransitHealth(json,environment:target,request:request) else{return}
            // Optional opt-in auto-follow: only on severe transit loss/failure with a verified 0%-loss healthier IP,
            // when the environment is actively running, settled, and no dedicated browser window is open.
            // Runs the full SetupRun pipeline (stop -> transit-refresh-apply -> prepare -> deploy -> ready).
            if self.transitAutoFollow,
               report.isPool != true,
               report.recommendRefresh == true,
               report.canRefresh == true,
               report.candidateLossPercent == 0,
               (report.currentReachable == false || (report.currentLossPercent ?? 0) >= 15),
               self.backgroundRunning == true,
               self.changeFlowPhase == "complete",
               !self.hasConfigurationDraft,!self.pluginUpdatePending,!self.hasUnfinishedPreparation,
               self.browserState != "专用 Firefox 正在运行",
               !self.busy,self.setupRun == nil,!self.transitRefreshPlanning {
                self.startTransitRefreshFlow(automatic:true)
            }
        }
    }

    var canRequestTransitRefresh:Bool {
        dedicatedEngine && connectionBaseline.transit != nil && !busy && setupRun == nil && !transitRefreshPlanning &&
            !hasConfigurationDraft && !pluginUpdatePending && transitHealth?.canRefresh != false
    }

    func noteTransitRefreshFailure(_ output:String) {
        resetTransitHealth()
        if output.contains("连不上") || output.contains("无可用的公网 IPv4") {
            transitHealthIssue="来源里的中转入口无法连接。请更新来源，或更换中转节点。"
        } else if output.contains("环境配置已改变") || output.contains("节点来源已改变") {
            transitHealthIssue="预览期间配置或来源发生变化，请重新检查中转后再刷新。"
        } else {
            transitHealthIssue="中转刷新预览未完成。可以检查来源、重新检查中转，或更换节点。"
        }
    }

    func refreshDueSubscriptionsInBackground() {
        guard configured,dedicatedEngine,!busy,!subscriptionDueChecking,!env.isEmpty else {return}
        let target=env
        if let last=subscriptionDueCheckedAt[target],Date().timeIntervalSince(last) >= 0,Date().timeIntervalSince(last) < Self.subscriptionAutoCheckInterval {return}
        subscriptionDueChecking=true
        subscriptionDueCheckedAt[target]=Date()
        readInBackground(["desktop","subscription-refresh-due",target],timeout:45) { [weak self] json in
            guard let self else {return}
            self.subscriptionDueChecking=false
            guard self.env==target,let json,let data=json.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] else {return}
            let updated=value["updated"] as? Int ?? 0
            let changedIds=value["changedIds"] as? [String] ?? []
            if updated > 0 {
                self.readSubscriptions()
                if !changedIds.isEmpty && self.connectionBaseline.transit != nil {
                    self.refreshTransitHealthInBackground(force:true)
                }
            }
        }
    }

    func probeNodes(source:String,interfaceName:String) {
        guard !source.isEmpty,!nodeProbing else {return}
        let iface=interfaceName.isEmpty ? (connectionAdapters.first ?? ""):interfaceName
        guard !iface.isEmpty else {connectionNotice="请先选择物理网卡，再点击测速。";return}
        guard let bytes=try? JSONSerialization.data(withJSONObject:["env":env,"source":source,"interfaceName":iface] as [String:Any]),let json=String(data:bytes,encoding:.utf8) else {return}
        nodeProbing=true
        nodeProbeSource=source
        readInBackground(["desktop","private-node-probe",json],timeout:35) { [weak self] out in
            guard let self else {return}
            self.nodeProbing=false
            guard let out,let data=out.data(using:.utf8),let batch=try? JSONDecoder().decode(NodeProbeBatch.self,from:data) else {return}
            for item in batch.results {
                self.nodeProbeResults[source+"\u{0}"+item.name]=item
            }
        }
    }

    func nodeProbeResult(source:String?,name:String)->NodeProbeResult? {
        guard let source,!source.isEmpty else {return nil}
        return nodeProbeResults[source+"\u{0}"+name]
    }

    func setSubscriptionAutoRefresh(_ id:String,hours:Int) {
        guard !busy else {return}
        guard let bytes=try? JSONSerialization.data(withJSONObject:["env":env,"id":id,"autoRefreshHours":hours] as [String:Any]),let json=String(data:bytes,encoding:.utf8) else {return}
        run(["desktop","subscription-policy",json])
    }

    func setTransitAutoFollow(_ enabled:Bool) {
        guard !busy,dedicatedEngine,connectionBaseline.transit != nil else {return}
        guard let bytes=try? JSONSerialization.data(withJSONObject:["env":env,"autoFollow":enabled] as [String:Any]),let json=String(data:bytes,encoding:.utf8) else {return}
        transitAutoFollow=enabled
        run(["desktop","transit-policy-set",json])
    }

    func requestTransitRefresh() {
        guard !busy,dedicatedEngine,connectionBaseline.transit != nil,setupRun == nil else {return}
        guard !hasConfigurationDraft,!pluginUpdatePending else {progress="请先保存或放弃当前未生效的修改，再刷新中转入口。";return}
        guard canRequestTransitRefresh else{return}
        request(["desktop-transit-refresh"])
    }

    func startTransitRefreshFlow(automatic:Bool=false) {
        guard !busy,dedicatedEngine,connectionBaseline.transit != nil,setupRun == nil else {return}
        guard let bytes=try? JSONSerialization.data(withJSONObject:["env":env,"acknowledgeEndpointDNS":true] as [String:Any]),let json=String(data:bytes,encoding:.utf8) else {return}
        transitRefreshPlanning=true
        transitRefreshAutomatic=automatic
        transitRefreshPlanID=""
        transitRefreshPlanChanged=false
        if automatic {showToast("中转入口异常，正在自动跟进更稳入口…",icon:"arrow.triangle.2.circlepath")}
        run(["desktop","transit-refresh-plan",json])
    }

    func applyTransitRefreshInRun() {
        guard !transitRefreshPlanID.isEmpty else {progress="中转刷新预览已失效，请重新尝试。";setupRun=nil;setupRunRecord?.failed = .save;return}
        let id=transitRefreshPlanID
        transitRefreshPlanID="";transitRefreshPlanChanged=false
        setupRun = .save
        run(["desktop","transit-refresh-apply",env,id])
    }

    func requestDevAccelerationSave(_ categories:[String],via:String) {
        guard !busy,dedicatedEngine,setupRun == nil else {return}
        guard !hasConfigurationDraft,!pluginUpdatePending else {progress="请先保存或放弃当前未生效的修改，再保存开发下载加速设置。";return}
        let chosenVia = (via == "transit" && connectionBaseline.transit != nil) ? "transit" : "host"
        devAccelPendingCategories=categories.sorted()
        devAccelPendingVia=chosenVia
        request(["desktop-dev-accel-save"])
    }

    func startDevAccelerationSave() {
        guard !busy,dedicatedEngine else {return}
        let stop=configured && workbenchCanStop
        setupRunSaveKind = .devAcceleration
        beginSetupRunRecord(stop:stop,save:true)
        if stop {
            setupRun = .stop
            run(["guard","stop","--env",env])
        } else {
            applyDevAccelerationInRun()
        }
    }

    func applyDevAccelerationInRun() {
        let via = (devAccelPendingVia == "transit" && connectionBaseline.transit != nil) ? "transit" : "host"
        guard let bytes=try? JSONSerialization.data(withJSONObject:["env":env,"categories":devAccelPendingCategories,"via":via] as [String:Any]),let json=String(data:bytes,encoding:.utf8) else {setupRun=nil;setupRunRecord?.failed = .save;return}
        setupRun = .save
        run(["desktop","dev-acceleration-apply",json])
    }

    func finishSpeedSetupRunIfNeeded() {
        switch setupRunSaveKind {
        case .transitRefresh:
            transitHealthCheckedAt[env]=nil
            refreshTransitHealthInBackground(force:true)
            showToast("中转入口已刷新，最终出口验证通过")
        case .devAcceleration:
            showToast("开发下载加速设置已生效")
        case .backend:
            showToast("已改为隔离容器，保护已重新启动",icon:"shippingbox.fill")
        case .privateConnection:
            break
        }
    }

    func consumeSpeedResult(_ args:[String],_ text:String) {
        guard args.first=="desktop",let action=args.dropFirst().first,let data=text.data(using:.utf8) else {return}
        switch action {
        case "subscription-policy":
            if let value=try? JSONDecoder().decode(ClaudeSubscription.self,from:data),value.environment==env {
                subscriptionSources.removeAll{$0.id==value.id};subscriptionSources.append(value)
                showToast(value.autoRefreshHours ?? 0 > 0 ? "已开启每 \(value.autoRefreshHours ?? 0) 小时定时检查订阅":"已关闭定时检查订阅")
            }
        case "transit-policy-set":
            if let obj=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any],let auto=obj["autoFollow"] as? Bool {
                transitAutoFollow=auto
                showToast(auto ? "已开启中转入口自动跟进（最终出口不变）":"已关闭中转入口自动跟进")
            }
        case "transit-health":
            if let report=try? JSONDecoder().decode(TransitHealthReport.self,from:data),report.environment==env {
                transitHealth=report
                if let auto=report.autoFollow {transitAutoFollow=auto}
            }
        case "transit-refresh-plan":
            if let plan=try? JSONDecoder().decode(TransitRefreshPlan.self,from:data),plan.environment==env {
                transitRefreshPlanID=plan.id
                transitRefreshPlanChanged=plan.changed
            }
        case "transit-refresh-apply":
            // Updating managed.json changes cfg.fingerprint(c), which requires re-hardening VSCode & redeploying.
            deploymentChanged();setChangeFlow("prepare")
            queue=[["desktop","profile",env],["desktop","dashboard",env]]
        case "dev-acceleration-apply":
            if let obj=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any],let raw=obj["devAcceleration"],JSONSerialization.isValidJSONObject(raw),let bytes=try? JSONSerialization.data(withJSONObject:raw),let status=try? JSONDecoder().decode(DevAccelerationStatus.self,from:bytes) {
                devAcceleration=status
                devAccelDraftCategories=Set(status.categories)
                devAccelDraftVia=status.via ?? (status.hasTransit == true ? "transit":"host")
                devAccelDraftDirty=false
            }
            // Updating managed.json changes cfg.fingerprint(c), which requires re-hardening VSCode & redeploying.
            deploymentChanged();setChangeFlow("prepare")
            queue=[["desktop","profile",env],["desktop","dashboard",env]]
        default:break
        }
    }

    func continueSpeedFlows(after args:[String])->Bool {
        guard transitRefreshPlanning,args.prefix(2)==["desktop","transit-refresh-plan"] else {return false}
        transitRefreshPlanning=false
        let automatic=transitRefreshAutomatic
        transitRefreshAutomatic=false
        guard !transitRefreshPlanID.isEmpty else {return false}
        if !transitRefreshPlanChanged {
            transitRefreshPlanID=""
            transitHealthCheckedAt[env]=nil
            refreshTransitHealthInBackground(force:true)
            if !automatic {
                progress="当前中转来源和入口地址没有变化，无需重启保护。"
                resultSummary=progress
            }
            showToast("中转入口没有变化，无需重启")
            return true
        }
        if automatic && (changeFlowPhase != "complete" || hasConfigurationDraft || pluginUpdatePending || hasUnfinishedPreparation || browserState == "专用 Firefox 正在运行") {
            transitRefreshPlanID="";transitRefreshPlanChanged=false
            return true
        }
        let stop=configured && workbenchCanStop
        setupRunSaveKind = .transitRefresh
        beginSetupRunRecord(stop:stop,save:true)
        setupRunAutomatic=automatic
        if stop {
            setupRun = .stop
            run(["guard","stop","--env",env])
        } else {
            applyTransitRefreshInRun()
        }
        return true
    }
}

struct TransitHealthBanner:View {
    @EnvironmentObject var m:Controller
    let onOpenNodeChange:()->Void
    var body:some View {
        if m.dedicatedEngine,m.connectionBaseline.transit?.isPool==true,m.setupRun==nil,m.backgroundRunning==true,
           m.guardState != "ready",let phase=m.transitRecoveryPhase {
            let progress=phase=="looking" || phase=="verifying" || phase=="applied"
            let detail=switch phase {
            case "looking": "正在检查新的中转候选。旧路线若通过检查，会优先恢复。"
            case "verifying","applied": "正在核对新中转到固定出口的整条路线。通过后会自动恢复。"
            case "restored": "新中转未通过验证，已恢复原来的中转配置。"
            case "restore-failed": "新中转未通过验证。请停止后台保护，再重新启动。"
            default: "暂时没有通过验证的新中转。可以刷新中转来源，或选择其他中转节点。"
            }
            CareBanner(title:progress ? "正在自动恢复中转":"中转暂未恢复",detail:detail,tone:.attention) {
                if !progress {
                    Button("刷新中转入口…"){m.requestTransitRefresh()}.buttonStyle(.careQuiet).disabled(!m.canRequestTransitRefresh)
                    Button("更换中转节点"){onOpenNodeChange()}.buttonStyle(.carePrimary).disabled(m.busy)
                    Button("重检固定出口"){m.run(["guard","check","--env",m.env])}.buttonStyle(.careQuiet).disabled(m.busy)
                }
            }
        } else if m.dedicatedEngine,m.connectionBaseline.transit != nil,m.setupRun==nil,let issue=m.transitHealthIssue {
            CareBanner(title:"中转检查未完成",detail:issue,tone:.attention) {
                Button(m.transitHealthChecking ? "正在检查…" : "重新检查中转"){m.refreshTransitHealthInBackground(force:true)}.buttonStyle(.carePrimary).disabled(m.busy || m.transitHealthChecking || m.transitRefreshPlanning)
                Button("更换中转节点"){onOpenNodeChange()}.buttonStyle(.careQuiet).disabled(m.busy)
            }
        } else if m.dedicatedEngine,let h=m.transitHealth,h.environment==m.env,h.hasIssue,m.setupRun==nil {
            CareBanner(
                title:h.recommendRefresh == true ? "中转入口「\(h.transitName ?? "")」有更稳地址":"中转入口「\(h.transitName ?? "")」质量异常",
                detail:h.reason ?? "当前中转入口丢包偏高或不可达，出口仍由后台保护核对。",
                tone:h.currentReachable == false ? .danger:.attention
            ) {
                if h.canRefresh == true {
                    Button("刷新中转入口…"){m.requestTransitRefresh()}.buttonStyle(.careQuiet).disabled(!m.canRequestTransitRefresh)
                }
                Button("更换中转节点"){onOpenNodeChange()}.buttonStyle(.carePrimary).disabled(m.busy)
                Button(m.transitHealthChecking ? "正在检查…" : "重新检查中转"){m.refreshTransitHealthInBackground(force:true)}.buttonStyle(.careQuiet).disabled(m.busy || m.transitHealthChecking || m.transitRefreshPlanning)
            }
        }
    }
}

struct SpeedAndTransitSettingsView:View {
    @EnvironmentObject var m:Controller
    let onOpenTransit:()->Void
    private var hasTransit:Bool {m.connectionBaseline.transit != nil}
    private var transitName:String {m.connectionBaseline.transit?.name ?? "当前中转"}
    private var availableVias:[String] {
        if let vias=m.devAcceleration?.availableVias,!vias.isEmpty {return vias}
        return hasTransit ? ["transit","host"] : ["host"]
    }
    private var effectiveVia:String {
        availableVias.contains(m.devAccelDraftVia) ? m.devAccelDraftVia : (availableVias.first ?? "host")
    }
    private var savedVia:String {
        m.devAcceleration?.via ?? (hasTransit ? "transit" : "host")
    }
    private var devChanged:Bool {
        let saved=Set(m.devAcceleration?.categories ?? [])
        if m.devAccelDraftCategories != saved {return true}
        if !m.devAccelDraftCategories.isEmpty && effectiveVia != savedVia {return true}
        return false
    }
    var body:some View {
        VStack(alignment:.leading,spacing:14) {
            if hasTransit {
                // 1. Transit health & one-click entry refresh
                VStack(alignment:.leading,spacing:6) {
                    HStack(spacing:10) {
                        VStack(alignment:.leading,spacing:2) {
                            Text("中转入口健康：\(transitName)").font(.callout.weight(.medium))
                            Text(m.transitHealthIssue ?? m.transitHealth?.reason ?? "点击“检查延迟”从绑定物理网卡实测当前中转入口延迟与丢包。").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                        }
                        Spacer(minLength:8)
                        Button(m.transitHealthChecking ? "检测中…":"检查延迟"){m.refreshTransitHealthInBackground(force:true)}.buttonStyle(.careQuietSmall).disabled(m.busy || m.transitHealthChecking || m.setupRun != nil)
                        if m.transitHealth?.canRefresh == false {
                            Button("更换中转节点"){onOpenTransit()}.buttonStyle(.carePrimarySmall).disabled(m.busy || m.setupRun != nil)
                        } else {
                            Button("刷新入口…"){m.requestTransitRefresh()}.buttonStyle(.carePrimarySmall).disabled(!m.canRequestTransitRefresh)
                        }
                    }
                }
                Divider()
                // 2. Opt-in transit auto-follow
                VStack(alignment:.leading,spacing:4) {
                    Toggle(m.connectionBaseline.transit?.isPool == true ? "中转池无法恢复时，自动尝试更新中转":"中转失效或高丢包时，自动跟进同名新入口",isOn:Binding(
                        get:{m.transitAutoFollow},
                        set:{m.setTransitAutoFollow($0)}
                    )).disabled(m.busy)
                    if m.connectionBaseline.transit?.isPool == true {
                        Text("已保存的候选会在池内顺延。自动更新只在固定路线恢复失败时尝试，按已启用的订阅权限读取来源。")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    Text("默认关闭。仅更新两跳的第一跳中转地址（拒绝证书验证降级或明文降级），最终出口 VPS、国家、账号与身份永不变更。").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                }
                Divider()
            }
            // 3. Controlled developer download acceleration
            VStack(alignment:.leading,spacing:8) {
                Text("开发下载加速（实验，默认关闭）").font(.callout.weight(.medium))
                if effectiveVia == "transit" && hasTransit {
                    Text("勾选后，仅所选公开代码／包仓库的精确 HTTPS(443) 域名在私有内核内走第一跳中转单跳（减少绕道美国 VPS 带来的两跳掉速）；Claude、Anthropic 及所有其他流量仍严格锁定在最终出口 VPS，不经日常 Clash。").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                } else {
                    Text("勾选后，仅所选公开代码／包仓库的精确 HTTPS(443) 域名由 Guard 经本机普通网络发出（你日常开启 Clash TUN 时会自动由日常 Clash 按规则分流加速），无需额外配置中转；Claude、Anthropic、OAuth、地区探测及所有未列入域名仍严格锁定在固定 VPS。兼容 CLI 严控网络沙箱；仅作用于 HTTPS 443，git SSH(22) 不经 HTTP 代理。").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                }
                if let status=m.devAcceleration,!status.supported {
                    Text("这个环境没有使用 CC Care 内置代理，不提供这项加速。GitHub 和包仓库照常经当前出口访问。").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                } else {
                    if availableVias.count > 1 {
                        VStack(alignment:.leading,spacing:0) {
                            Text("加速通道").font(.callout)
                            CareOptionCards(options:[
                                CareOption(id:"transit",title:"第一跳中转",icon:"arrow.triangle.branch",caption:"走私有内核",path:["Guard","中转"]),
                                CareOption(id:"host",title:"本机网络",icon:"desktopcomputer",caption:"走日常 Clash TUN",path:["Guard","日常网络"])
                            ],selected:effectiveVia,disabled:m.busy || m.setupRun != nil) {v in m.devAccelDraftDirty=true;m.devAccelDraftVia=v}
                                .padding(.horizontal,-CareMetrics.rowInset)
                        }
                    }
                    let catalog=m.devAcceleration?.catalog ?? [
                        DevAccelerationCategory(id:"github",label:"GitHub 代码与 Release 下载",detail:"github.com、api.github.com、codeload.github.com、objects.githubusercontent.com 等",hosts:[]),
                        DevAccelerationCategory(id:"packages",label:"npm / PyPI / Cargo / Go 包仓库",detail:"registry.npmjs.org、pypi.org、files.pythonhosted.org、crates.io、proxy.golang.org 等",hosts:[])
                    ]
                    ForEach(catalog) {cat in
                        Toggle(isOn:Binding(
                            get:{m.devAccelDraftCategories.contains(cat.id)},
                            set:{on in m.devAccelDraftDirty=true;if on {m.devAccelDraftCategories.insert(cat.id)} else {m.devAccelDraftCategories.remove(cat.id)}}
                        )) {
                            VStack(alignment:.leading,spacing:2) {
                                Text(cat.label).font(.callout)
                                Text(cat.detail).font(.caption).foregroundStyle(.secondary)
                            }
                        }.disabled(m.busy || m.setupRun != nil)
                    }
                    if devChanged {
                        HStack(spacing:8) {
                            Button("放弃"){
                                m.devAccelDraftCategories=Set(m.devAcceleration?.categories ?? [])
                                m.devAccelDraftVia=savedVia
                                m.devAccelDraftDirty=false
                            }.buttonStyle(.careQuietSmall).disabled(m.busy)
                            Button("保存并重新准备启动…"){m.requestDevAccelerationSave(Array(m.devAccelDraftCategories),via:effectiveVia)}.buttonStyle(.carePrimarySmall).disabled(m.busy || m.setupRun != nil || m.hasConfigurationDraft || m.pluginUpdatePending)
                        }.padding(.top,4)
                    }
                }
            }
        }
    }
}
