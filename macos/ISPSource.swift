import SwiftUI
import AppKit

private struct ISPSourcePlan:Decodable {
    let schema:Int
    let provider:String
    let url:String
    let groups:[String]
    let mlkem:Bool
    let script:String
    let warnings:[String]
    let appliesNetworkChanges:Bool
}
private struct LegacyGuardFinding:Decodable,Identifiable {let code:String;let title:String;let detail:String;var id:String{code}}
private struct LegacyGuardAudit:Decodable {
    let readOnly:Bool
    let hasLegacyGuard:Bool
    let requiresManualMigration:Bool
    let legacyDNSReference:Bool
    let safeToAutoRemove:Bool
    let findings:[LegacyGuardFinding]
    let note:String
}

struct ISPSourceTools:View {
    @EnvironmentObject var m:Controller
    @State private var provider="isp_2"
    @State private var sourceURL="http://127.0.0.1:38324/download/isp_2"
    @State private var groups="AI\nGoogle\nYepFast-椰皮加速"
    @State private var mlkem=true
    @State private var plan:ISPSourcePlan?
    @State private var audit:LegacyGuardAudit?
    @State private var notice=""
    private var groupNames:[String] {groups.split(whereSeparator:{$0.isNewline}).map{String($0).trimmingCharacters(in:.whitespaces)}.filter{!$0.isEmpty}}
    private var exportAvailable:Bool {plan != nil && !m.busy}
    var body:some View {
        VStack(alignment:.leading,spacing:16) {
            Text("生成覆写脚本").font(.headline)
            HStack(alignment:.top,spacing:14) {
                VStack(alignment:.leading,spacing:6){Text("来源名称").font(.callout.weight(.medium));TextField("例如 isp_2",text:$provider)}.frame(maxWidth:220)
                VStack(alignment:.leading,spacing:6){Text("订阅或本机 Sub-Store 地址").font(.callout.weight(.medium));TextField("完整 HTTP / HTTPS 地址",text:$sourceURL)}
            }
            Text("38324 来自你之前的示例，不代表这台 Mac 一定使用这个端口。请先在本机 Sub-Store 确认地址。生成时不会联网读取订阅。").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            VStack(alignment:.leading,spacing:6){Text("把 ISP 加入哪些策略组的候选列表？每行一个；不会切换当前节点。留空可只供 Claude 使用。").font(.callout);TextEditor(text:$groups).font(.callout.monospaced()).frame(height:74).padding(5).background(.primary.opacity(0.03),in:RoundedRectangle(cornerRadius:8))}
            Toggle("保留 Reality 修正：support-x25519mlkem768 = true",isOn:$mlkem)
            Text("针对你确认需要此项的 3X-UI / Reality 来源；只修改这一份来源的对应字段，保留公钥、short-id 等其他 Reality 设置。").font(.caption).foregroundStyle(.secondary)
            HStack(spacing:8) {
                Button("复制完整脚本"){copyScript()}.disabled(!exportAvailable)
                Button("另存为新的脚本文件…"){exportScript()}.disabled(!exportAvailable)
                Spacer(minLength:8)
                Button("生成覆写预览"){generate()}.buttonStyle(.carePrimary).disabled(m.busy)
            }
            if let plan {
                Label("\(plan.provider) 来源脚本已生成，尚未写入 Clash。",systemImage:"doc.text").font(.callout.weight(.medium))
                Text("候选策略组："+(plan.groups.isEmpty ? "不追加策略组":plan.groups.joined(separator:"、"))).font(.caption).foregroundStyle(.secondary)
                DisclosureGroup("查看完整脚本") {ScrollView {Text(plan.script).font(.system(.caption,design:.monospaced)).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading)}.frame(height:230).padding(.top,8)}
            }
            if !notice.isEmpty {Text(notice).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)}
            Divider()
            Text("在 "+(m.proxyClient=="verge" ? "Clash Verge":"Clash Party")+" 中怎么使用？").font(.headline)
            CareSteps(steps:m.proxyClient=="verge" ? [("粘贴脚本","为正在使用的机场订阅编辑扩展脚本，粘贴生成的完整脚本。"),("保存并重载","保存后手动重载这份订阅。"),("回 CC Care 选择节点","读取节点，选中这个来源里的具体节点，再继续设置保护。")]:[("新建覆写","新建 JavaScript 覆写，粘贴生成的完整脚本。"),("关联并重载","将它关联到正在使用的机场订阅，再手动重载。"),("回 CC Care 选择节点","读取节点，选中这个来源里的具体节点，再继续设置保护。")]).modifier(ISPStepsBox())
            Text("如果目标策略组不存在，请改成你订阅里的实际组名；这里不会替你创建或猜测策略组。").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            CareBanner("不要直接用这份脚本覆盖带旧版保护 / DNS 的整份覆写",detail:"先备份原脚本并检查下面的迁移提示；新旧覆写同时保留时，也要检查实际执行顺序与同名来源冲突。")
            HStack {Button("只读检查当前关联脚本"){audit=nil;notice="";m.run(["desktop","legacy-guard-audit",m.script])}.disabled(m.script.isEmpty || m.busy);if m.script.isEmpty {Text("先完成 Clash 设置检查，再读取脚本。").font(.caption).foregroundStyle(.secondary)}}
            if let audit {
                ForEach(audit.findings){item in VStack(alignment:.leading,spacing:4){Label(item.title,systemImage:"exclamationmark.triangle").font(.callout.weight(.medium));Text(item.detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)}}
                if audit.findings.isEmpty {Text("这份脚本未发现已知旧版保护标记。它不是对旧服务状态或所有脚本逻辑的完整审计。").font(.callout).foregroundStyle(.secondary)}
                Text(audit.note).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            }
        }.padding(CareMetrics.panelInset).frame(maxWidth:.infinity,alignment:.leading).background(Color(nsColor:.controlBackgroundColor),in:RoundedRectangle(cornerRadius:CareMetrics.panelRadius)).overlay(RoundedRectangle(cornerRadius:CareMetrics.panelRadius).stroke(Color.primary.opacity(0.08),lineWidth:1))
            .onChange(of:provider){_,_ in plan=nil;notice=""}
            .onChange(of:sourceURL){_,_ in plan=nil;notice=""}
            .onChange(of:groups){_,_ in plan=nil;notice=""}
            .onChange(of:mlkem){_,_ in plan=nil;notice=""}
            .onChange(of:m.script){_,_ in audit=nil;notice=""}
            .onChange(of:m.env){_,_ in audit=nil;plan=nil;notice=""}
            .onChange(of:m.output){_,_ in consumeOutput()}
    }
    private func generate() {
        plan=nil;notice=""
        let value:[String:Any]=["provider":provider,"url":sourceURL,"groups":groupNames,"mlkem":mlkem]
        guard let data=try? JSONSerialization.data(withJSONObject:value),let json=String(data:data,encoding:.utf8) else {notice="无法生成这次来源设置。";return}
        m.run(["desktop","isp-source-plan",json])
    }
    private func consumeOutput() {
        guard m.lastArgs.prefix(2)==["desktop","isp-source-plan"] || m.lastArgs.prefix(2)==["desktop","legacy-guard-audit"] else{return}
        guard m.output.hasPrefix("退出状态：0\n"),let data=m.output.dropFirst("退出状态：0\n".count).data(using:.utf8) else {if !m.busy {notice="操作未完成，请查看底部原因后重试。"};return}
        if m.lastArgs[1]=="isp-source-plan" {
            guard let decoded=try? JSONDecoder().decode(ISPSourcePlan.self,from:data),decoded.schema==1,decoded.appliesNetworkChanges==false else {plan=nil;notice="生成结果不完整，请重新生成。";return}
            plan=decoded;notice=decoded.warnings.joined(separator:"\n")
        } else {audit=try? JSONDecoder().decode(LegacyGuardAudit.self,from:data);if audit==nil {notice="脚本检查结果无法完整读取，请重试。"}}
    }
    private func copyScript() {
        guard let plan,!m.busy else{return}
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(plan.script,forType:.string)
        notice="已复制完整脚本。请核对本机地址和策略组名称，再粘贴到 Clash 的新覆写中。"
    }
    private func exportScript() {
        guard let plan,!m.busy else{return}
        let panel=NSSavePanel();panel.nameFieldStringValue=(m.proxyClient=="verge" ? "Clash-Verge-":"Clash-Party-")+plan.provider+".js";panel.message="另存为新文件，不覆盖正在使用的 Clash 脚本。之后由你在 Clash 中关联。"
        guard panel.runModal() == .OK,let file=panel.url else{return}
        let fd=open(file.path,O_WRONLY|O_CREAT|O_EXCL,mode_t(0o600))
        guard fd>=0 else {notice="没有写入：请选择一个尚不存在的新文件名，避免覆盖原有覆写。";return}
        let handle=FileHandle(fileDescriptor:fd,closeOnDealloc:true)
        do {try handle.write(contentsOf:Data(plan.script.utf8));try handle.synchronize();try handle.close();notice="已另存为新文件。尚未关联或重载 Clash，请按上面的步骤继续。"}
        catch {try? handle.close();notice="新文件没有完整写入，请检查后换一个新文件名重试。原 Clash 脚本没有覆盖。"}
    }
}

extension MainView {var ispSourceTools:some View {ISPSourceTools().environmentObject(m)}}
private struct ISPStepsBox:ViewModifier {func body(content:Content)->some View {content.background(Color.primary.opacity(0.025),in:RoundedRectangle(cornerRadius:CareMetrics.sectionRadius))}}

struct PrivateNodeChoice:Decodable,Identifiable {
    var canEnableTLS:Bool?=nil
    var certificateWarning:String?=nil
    var transportNotice:String?=nil
    var selectable:Bool {supported || canEnableTLS==true}
    let name:String;let type:String;let supported:Bool;let reason:String?;let reality:Bool?;let mlkem:Bool?;let transport:String?;let requiresEndpointResolution:Bool?
    var id:String{name}
    var transportLabel:String {switch transport {case "ws":return "WebSocket";case "grpc":return "gRPC";case "xhttp":return "XHTTP";case "h2":return "HTTP/2";case "http":return "HTTP";default:return "TCP"}}
    var protocolLabel:String {switch type {case "hysteria2":return "Hysteria2 · UDP／QUIC";case "tuic":return "TUIC · UDP／QUIC";case "vmess":return "VMess · "+transportLabel;case "vless":return (reality==true ? "VLESS · Reality · ":"VLESS · ")+transportLabel;case "anytls":return "AnyTLS";case "trojan":return "Trojan · "+transportLabel;case "ss":return "Shadowsocks";case "ssr":return "ShadowsocksR";case "http":return "HTTP 代理";case "socks5":return "SOCKS5";default:return type}}
}
enum NodeImportKind:String,CaseIterable {
    case subscription,verge,party,file
    var title:String {switch self {case .subscription:return "订阅链接";case .verge:return "Clash Verge";case .party:return "Clash Party";case .file:return "节点文件"}}
    var client:String? {self == .verge || self == .party ? rawValue:nil}
    var detail:String {self == .subscription ? "直接读取机场或 Sub-Store 订阅":"只导入本机保存的节点"}
}
struct CachedNodeSource:Decodable,Identifiable {let name:String;let file:String;let hash:String;let nodes:[PrivateNodeChoice];let reason:String?;var id:String{file}}
struct EndpointPin:Decodable {let domain:String;let address:String;let resolver:String}
struct PrivateConnectionPlan:Decodable {let endpoint:EndpointPin?;let id:String;let environment:String;let node:String;let interfaceName:String;let expiresAt:Double;let changes:[String]}
struct PrivateEngineReview:Decodable {
    struct Source:Decodable {let state:String;let available:Bool;let changed:Bool;let expired:Bool;let expiresAt:Double;let label:String;let client:String}
    let environment:String;let node:String;let interfaceName:String;let interfaces:[String];let source:Source;let interfaceAvailable:Bool;let canRefresh:Bool;let reason:String;let reasonCode:String;let requiresEndpointResolution:Bool?
    var sourceLabel:String {switch source.state {case "unchanged":return "来源文件未变化";case "changed":return "来源文件有更新";case "missing":return "找不到原来源文件";default:return "暂时无法检查来源"}}
}

struct TransitMember:Codable,Equatable {
    var verifyTLS:Bool?=nil
    var name:String;var source:String;var hash:String;var label:String;var client:String;var mlkem:Bool
}
struct TransitSelection:Codable,Equatable {
    var verifyTLS:Bool?=nil
    var name:String;var source:String;var hash:String;var label:String;var client:String;var mlkem:Bool
    var group:String?=nil
    var strategy:String?=nil
    var selection:String?=nil
    var interval:Int?=nil
    var tolerance:Int?=nil
    var members:[TransitMember]?=nil
    var isPool:Bool {selection=="subscription" || (members != nil && !(members ?? []).isEmpty)}
    var poolCount:Int {members?.count ?? 1}
    var strategyLabel:String {strategy=="url-test" ? "最低延迟":"断线顺延"}
    func containsMember(name:String,source:String)->Bool {
        if let list=members {return list.contains{$0.name==name && $0.source==source}}
        return self.name==name && self.source==source
    }
}
struct ConnectionDraft:Codable,Equatable {
    var verifyTLS:Bool?=nil
    var transit:TransitSelection?=nil
    var file="";var label="";var hash="";var client="file";var interfaceName="";var mlkem=false;var refresh=false
}
private struct ConnectionForm:Codable {let selection:ConnectionDraft;let node:String;let country:String;let provider:String;let shared:Bool;let stamp:String}
private struct ConnectionOrigin:Decodable {let file:String;let label:String;let hash:String;let client:String;let mlkem:Bool;let verifyTLS:Bool?}
private struct DailyNodeChoice:Decodable,Identifiable {let name:String;let type:String;var id:String{name}}
private struct NetworkFinding:Decodable,Identifiable {let code:String;let detail:String;var id:String{code}}
private struct ClientNetworkAudit:Decodable {let client:String;let findings:[NetworkFinding];let ordinaryNodes:[DailyNodeChoice];let udpDNS:Bool;let tcpDNS:Bool}
private struct PartyRepairPreview:Decodable {let id:String;let environment:String;let node:String;let changes:[String];let warnings:[String]}

@MainActor extension Controller {
    var usesPrivateConnection:Bool {dedicatedEngine || (!configured && !sharedSetupRequested)}
    var transitConnectionInputs:String {
        guard let t=connectionDraft.transit else{return "direct"}
        let encoder=JSONEncoder();encoder.outputFormatting=[.sortedKeys]
        return (try? encoder.encode(t)).flatMap{String(data:$0,encoding:.utf8)} ?? "invalid-transit"
    }
    var needsPrivateConnectionConfirmation:Bool {usesPrivateConnection && privateConnectionNeedsSave}
    /// True when either the selected exit node or the selected transit node uses a server domain
    /// requiring explicit encrypted DNS resolution consent before previewing/pinning.
    var endpointDNSRequired:Bool {
        let exitNeeds = connectionNodes.first(where:{$0.name==node})?.requiresEndpointResolution == true
        let transitNeeds:Bool = {
            guard let t=connectionDraft.transit else{return false}
            if t.isPool {
                if t.selection=="subscription" {return transitNodes.contains{$0.selectable && $0.requiresEndpointResolution==true}}
                let names=Set((t.members ?? []).map(\.name))
                return transitNodes.contains{names.contains($0.name) && $0.requiresEndpointResolution==true}
            }
            if let info=transitNodes.first(where:{$0.name==t.name}) {return info.requiresEndpointResolution == true}
            return false
        }()
        return exitNeeds || transitNeeds
    }
    var endpointDNSReady:Bool {!endpointDNSRequired || acknowledgeEndpointDNS}
    var privateConnectionBlockers:[String] {
        var result:[String]=[]
        if transitEditingEnabled && connectionDraft.transit==nil {result.append(transitPoolMode ? "请为中转池选择至少 1 个节点，或选用整份订阅。":"请为中转选择一个具体节点。")}
        if let t=connectionDraft.transit {
            if t.isPool {
                if t.selection != "subscription",let list=t.members {
                    if list.isEmpty {result.append("中转池至少需要选择 1 个节点。")}
                    if list.contains(where:{$0.name==node}) {result.append("中转池不能包含当前最终出口节点。")}
                    if list.contains(where:{m in if let h=observedImportSourceHashes[m.source],h != m.hash {return true};return false}) {result.append("中转池来源已更新，请重新载入列表并核对节点。")}
                } else if let hash=observedImportSourceHashes[t.source],hash != t.hash {
                    result.append("中转订阅来源已更新，请重新载入列表。")
                }
            } else {
                if t.name==node {result.append("中转和最终出口不能选择同一个节点。")}
                if let hash=observedImportSourceHashes[t.source],hash != t.hash {result.append("中转来源已更新，请重新载入列表并选择节点。")}
                if let n=transitNodes.first(where:{$0.name==t.name}),!n.supported && !(n.canEnableTLS==true && t.verifyTLS==true) {result.append(n.canEnableTLS==true ? "请为中转副本开启证书验证。":"所选中转配置暂不支持，请查看节点限制。")}
            }
        }
        if node.isEmpty {result.append("请选择最终出口节点。")}
        if country.range(of:"^[A-Za-z]{2}$",options:.regularExpression)==nil {result.append("请选择最终出口的国家或地区。")}
        if selectedImportSourceChanged {result.append("最终出口来源已更新，请重新载入这份列表并核对节点。")}
        if connectionDraft.interfaceName.isEmpty {result.append("请选择出口网卡（Wi-Fi／以太网／PPPoE 拨号）。")}
        if let n=connectionNodes.first(where:{$0.name==node}),!n.supported && !(n.canEnableTLS==true && connectionDraft.verifyTLS==true) {result.append(n.canEnableTLS==true ? "请为最终出口副本开启证书验证。":"最终出口的节点配置暂不支持。")}
        if !privateNodeReady && result.isEmpty {result.append("请重新载入最终出口的节点列表，确认节点及来源。")}
        return result
    }
    var privateConnectionInputs:String {
        [env,node,country.uppercased(),connectionDraft.file,connectionDraft.hash,connectionDraft.label,connectionDraft.client,connectionDraft.interfaceName,connectionDraft.mlkem ? "true":"false",connectionDraft.verifyTLS==true ? "verified-tls":"source-tls",transitConnectionInputs,connectionDraft.refresh ? "refresh":"keep",binary,upstream,port,acknowledgeEndpointDNS ? "dns-confirmed":"dns-unconfirmed"].joined(separator:"\u{0}")
    }
    var privateConnectionNeedsSave:Bool {
        !dedicatedEngine || node != configurationBaseline["node"] || country != configurationBaseline["country"] || connectionDraft != connectionBaseline
    }
    var privateConnectionChanges:[ConfigurationChange] {
        guard dedicatedEngine,connectionDraft != connectionBaseline else{return []}
        var result:[ConfigurationChange]=[]
        if connectionDraft.refresh {result.append(.init(id:"connectionRefresh",title:"更新节点副本",before:"已保存的节点副本",after:"重新读取并准备当前节点"))}
        if connectionDraft.file != connectionBaseline.file || connectionDraft.hash != connectionBaseline.hash || connectionDraft.label != connectionBaseline.label || connectionDraft.client != connectionBaseline.client {
            result.append(.init(id:"connectionSource",title:"节点来源",before:connectionBaseline.label.isEmpty ? "原节点副本":connectionBaseline.label,after:connectionDraft.label.isEmpty ? "尚未选择":connectionDraft.label))
        }
        if connectionDraft.interfaceName != connectionBaseline.interfaceName {result.append(.init(id:"connectionInterface",title:"出口网卡",before:connectionBaseline.interfaceName,after:connectionDraft.interfaceName))}
        if connectionDraft.transit != connectionBaseline.transit {result.append(.init(id:"connectionTransit",title:"连接路径",before:connectionBaseline.transit.map{"经 "+$0.name+" 中转"} ?? "直连节点",after:connectionDraft.transit.map{"经 "+$0.name+" 中转"} ?? "直连节点"))}
        if connectionDraft.verifyTLS != connectionBaseline.verifyTLS {result.append(.init(id:"connectionTLS",title:"AnyTLS 证书验证",before:"来源设置",after:"CC Care 验证服务器证书"))}
        if connectionDraft.mlkem != connectionBaseline.mlkem {result.append(.init(id:"connectionMLKEM",title:"Reality MLKEM 修正",before:connectionBaseline.mlkem ? "开启":"关闭",after:connectionDraft.mlkem ? "开启":"关闭"))}
        return result
    }
    var privateNodeReady:Bool {
        if transitEditingEnabled && connectionDraft.transit==nil {return false}
        guard !node.isEmpty,country.range(of:"^[A-Za-z]{2}$",options:.regularExpression) != nil else{return false}
        if let transit=connectionDraft.transit {
            if transit.isPool {
                if transit.selection != "subscription" {
                    let list=transit.members ?? []
                    if list.isEmpty || list.contains(where:{$0.name==node}) {return false}
                    if list.contains(where:{m in if let h=observedImportSourceHashes[m.source],h != m.hash {return true};return false}) {return false}
                } else if let hash=observedImportSourceHashes[transit.source],hash != transit.hash {return false}
            } else {
                if transit.name==node{return false};if let n=transitNodes.first(where:{$0.name==transit.name}),!n.supported && !(n.canEnableTLS==true && transit.verifyTLS==true){return false};if let hash=observedImportSourceHashes[transit.source],hash != transit.hash{return false}
            }
        }
        if let selected=connectionNodes.first(where:{$0.name==node}),!selected.supported && !(selected.canEnableTLS==true && connectionDraft.verifyTLS==true) {return false}
        if dedicatedEngine && !privateConnectionNeedsSave {return true}
        if selectedImportSourceChanged {return false}
        return !connectionDraft.file.isEmpty && !connectionDraft.hash.isEmpty && !connectionDraft.interfaceName.isEmpty && connectionNodes.contains{$0.name==node && ($0.supported || ($0.canEnableTLS==true && connectionDraft.verifyTLS==true))}
    }
    var selectedImportSourceChanged:Bool {
        if let hash=observedImportSourceHashes[connectionDraft.file],hash != connectionDraft.hash {return true}
        if connectionDraft.client=="subscription",let source=subscriptionSources.first(where:{$0.file==connectionDraft.file && $0.readable}) {return source.hash != connectionDraft.hash}
        if let source=manualNodes.first(where:{$0.file==connectionDraft.file && $0.readable}) {return source.hash != connectionDraft.hash}
        if let source=connectionSources.first(where:{$0.file==connectionDraft.file}) {return source.hash != connectionDraft.hash}
        return false
    }
    var privatePlanIsCurrent:Bool {privateConnectionPlan?.environment==env && (privateConnectionPlan?.expiresAt ?? 0)>Date().timeIntervalSince1970*1000 && privateConnectionPlanInputs==privateConnectionInputs}
    var privateRefreshInputs:String {[env,privateRefreshInterface,privateConnectionInputs].joined(separator:"\u{0}")}
    var privateRefreshPlanIsCurrent:Bool {privateRefreshPlan?.environment==env && (privateRefreshPlan?.expiresAt ?? 0)>Date().timeIntervalSince1970*1000 && privateRefreshPlanInputs==privateRefreshInputs}
    func privateApplyPlanIsCurrent(_ id:String)->Bool {(privatePlanIsCurrent && privateConnectionPlan?.id==id) || (privateRefreshPlanIsCurrent && privateRefreshPlan?.id==id)}
    var privateEngineStateLabel:String {if !dedicatedEngine {return "内置 Mihomo 尚未设置"};if backgroundLoaded==false {return "内置 Mihomo 已暂停"};if privateEngineProcessState=="running" {return "内置 Mihomo 正在运行"};return "内置 Mihomo 尚未确认启动"}
    func reviewPrivateEngineSource() {guard !busy,dedicatedEngine else{return};privateRefreshPlan=nil;privateRefreshPlanInputs="";run(["desktop","private-engine-review",env])}
    func previewPrivateEngineRefresh() {
        guard !busy,dedicatedEngine,let review=privateEngineReview,review.environment==env,review.canRefresh else {progress="请先查看来源更新，确认原节点仍可读取。";return}
        guard !hasConfigurationDraft,!privateConnectionNeedsSave else {progress="当前还有未保存的设置，请先保存或放弃修改，再预览原节点更新。";return}
        guard let bytes=try? JSONSerialization.data(withJSONObject:["env":env,"interfaceName":privateRefreshInterface.isEmpty ? review.interfaceName:privateRefreshInterface,"acknowledgeEndpointDNS":acknowledgeEndpointDNS] as [String:Any]),let json=String(data:bytes,encoding:.utf8) else{return}
        privateRefreshPlan=nil;privateRefreshPlanInputs=privateRefreshInputs;run(["desktop","private-engine-refresh-plan",json])
    }
    func applyPrivateEngineRefresh() {guard !busy,privateRefreshPlanIsCurrent,let plan=privateRefreshPlan else{progress="更新预览已改变或过期，请重新预览。";return};privatePreparePlanID="";request(["desktop","private-engine-apply",env,plan.id])}
    func persistConnectionDraft() {
        guard !env.isEmpty else{return}
        let form=ConnectionForm(selection:connectionDraft,node:node,country:country,provider:nodeProvider,shared:sharedSetupRequested,stamp:connectionProfileStamp)
        var records=defaults.dictionary(forKey:"cccare.connectionDrafts.v1") as? [String:Data] ?? [:]
        records[env]=try? JSONEncoder().encode(form);defaults.set(records,forKey:"cccare.connectionDrafts.v1")
    }
    private func savedConnectionForm()->ConnectionForm? {
        guard let bytes=(defaults.dictionary(forKey:"cccare.connectionDrafts.v1") as? [String:Data])?[env] else{return nil}
        return try? JSONDecoder().decode(ConnectionForm.self,from:bytes)
    }
    func restoreInitialConnectionDraft() {
        defer {restoreNodeImportKind();restoreTransitImporter()}
        guard let form=savedConnectionForm() else{return}
        connectionDraft=form.selection;sharedSetupRequested=form.shared;connectionProfileStamp=form.stamp
    }
    func restoreConnectionSelection(_ values:[String:String]) {
        let firstDraft=values["backend"]==nil && (values["node"] ?? "").isEmpty && values["binary"]==""
        let stamp=firstDraft ? "":["backend","node","country","connectionOrigin","connectionTransit","connectionInterface","connectionRevision"].map{values[$0] ?? ""}.joined(separator:"\u{0}")
        let form=savedConnectionForm()
        var actual=ConnectionDraft();actual.interfaceName=values["connectionInterface"] ?? ""
        if let json=values["connectionOrigin"],let data=json.data(using:.utf8),let origin=try? JSONDecoder().decode(ConnectionOrigin.self,from:data) {
            actual.file=origin.file;actual.label=origin.label;actual.hash=origin.hash;actual.client=origin.client;actual.mlkem=origin.mlkem;actual.verifyTLS=origin.verifyTLS
        }
        if let json=values["connectionTransit"],let data=json.data(using:.utf8) {actual.transit=try? JSONDecoder().decode(TransitSelection.self,from:data)}
        if stamp != connectionProfileStamp {resetTransitHealth()}
        connectionProfileStamp=stamp;connectionBaseline=actual;connectionDraft=actual
        sharedSetupRequested=values["backend"]=="shared" || (values["backend"]==nil && !firstDraft)
        if let form,form.stamp==stamp {
            connectionDraft=form.selection;node=form.node;country=form.country;nodeProvider=form.provider
            if firstDraft {sharedSetupRequested=form.shared}
        }
        restoreNodeImportKind();restoreTransitImporter()
    }
    var nodeImportContext:String {env+"\u{0}"+nodeImportKind.rawValue}
    func restoreNodeImportKind() {
        let kinds=defaults.dictionary(forKey:"cccare.nodeImportKinds.v1") as? [String:String] ?? [:]
        nodeImportKind=kinds[env].flatMap(NodeImportKind.init(rawValue:)) ?? (connectionDraft.file.isEmpty ? .subscription:NodeImportKind(rawValue:connectionDraft.client) ?? .file)
    }
    func chooseNodeImportKind(_ kind:NodeImportKind) {
        guard !busy,kind != nodeImportKind else{return}
        connectionSourceCache[nodeImportContext]=connectionSources
        nodeImportKind=kind;connectionSources=connectionSourceCache[nodeImportContext] ?? [];connectionReadContext=""
        var kinds=defaults.dictionary(forKey:"cccare.nodeImportKinds.v1") as? [String:String] ?? [:];kinds[env]=kind.rawValue;defaults.set(kinds,forKey:"cccare.nodeImportKinds.v1")
        connectionNotice=connectionDraft.file.isEmpty ? "":"正在查看“"+kind.title+"”。已选节点保持不变；选用新的列表后才形成修改。"
    }
    func resetConnectionSelection() {
        resetTransitImporter();observedImportSourceHashes=[:]
        nodeImportKind = .subscription
        subscriptionSources=[];subscriptionsLoaded=false;subscriptionNotice=""
        manualNodes=[];manualNodesLoaded=false;manualNodeNotice="";lastAddedManualNodeID="";manualNodeAddingForTransit=false
        connectionDraft=ConnectionDraft();connectionBaseline=ConnectionDraft();connectionProfileStamp=""
        acknowledgeEndpointDNS=true;connectionSources=[];connectionNodes=[];connectionAdapters=[];privateEngineReview=nil;privateRefreshPlan=nil;privateRefreshPlanInputs="";privateRefreshInterface="";privateEngineProcessState="";privateNetworkKind="";privateNetworkReason="";privateConnectionPlan=nil;privateConnectionPlanInputs="";connectionNotice="";connectionEngineAvailable=false;privateContinueAfterSave=false;privatePreparePlanID="";connectionReadContext=""
    }
    func connectionSelectionEdited() {
        privateConnectionPlan=nil;privateConnectionPlanInputs="";privateRefreshPlan=nil;privateRefreshPlanInputs="";configurationEdited()
    }
    func selectConnectionMethod(shared:Bool) {
        guard !configured,!busy,shared != sharedSetupRequested else{return}
        sharedSetupRequested=shared;node="";nodeProvider=""
        journeyInspection = shared ? nil : 1
        connectionSelectionEdited()
    }
    func readConnectionSources() {
        guard !busy,let client=nodeImportKind.client else{return}
        connectionReadContext=nodeImportContext
        queue=[["desktop","private-engine-sources",client]]
        run(["desktop","private-engine-info"])
    }
    func selectConnectionSource(_ file:String) {
        guard let source=connectionSources.first(where:{$0.file==file && !$0.hash.isEmpty && !$0.nodes.isEmpty}) else{return}
        let same=connectionDraft.file==file
        connectionDraft.file=file;connectionDraft.label=source.name;connectionDraft.hash=source.hash;connectionDraft.client=nodeImportKind.client ?? proxyClient
        connectionNodes=source.nodes
        if !same {node="";connectionDraft.mlkem=false;connectionDraft.verifyTLS=nil}
        if !node.isEmpty && source.nodes.filter({$0.name==node && $0.selectable}).count != 1 {node=""}
        connectionSelectionEdited()
    }
    func selectConnectionNode(_ value:String) {
        guard let selected=connectionNodes.first(where:{$0.name==value && $0.selectable}) else{return}
        if node != selected.name {connectionDraft.verifyTLS=nil}
        node=selected.name
        connectionDraft.mlkem=selected.mlkem==true
        connectionSelectionEdited()
    }
    func chooseConnectionFile() {
        guard !busy else{return}
        let panel=NSOpenPanel();panel.canChooseDirectories=false;panel.allowedContentTypes=[]
        guard panel.runModal() == .OK,let url=panel.url else{return}
        loadConnectionFile(url.path)
    }
    func loadConnectionFile(_ file:String) {
        guard !busy else{return}
        chooseNodeImportKind(.file)
        connectionDraft.file=file;connectionDraft.label=URL(fileURLWithPath:file).lastPathComponent;connectionDraft.hash="";connectionDraft.client="file";node="";connectionNodes=[]
        connectionReadContext=nodeImportContext;connectionSelectionEdited()
        queue=[["desktop","private-engine-source",file]];run(["desktop","private-engine-info"])
    }
    func previewPrivateConnection() {
        guard !busy,privateNodeReady else {progress="请先读取节点，确认具体节点、国家和出口网卡。";return}
        var value:[String:Any]=["env":env,"source":connectionDraft.file,"sourceHash":connectionDraft.hash,"sourceLabel":connectionDraft.label,"sourceClient":connectionDraft.client,"binary":binary,"node":node,"interfaceName":connectionDraft.interfaceName,"country":country.uppercased(),"mlkem":connectionDraft.mlkem,"verifyTLS":connectionDraft.verifyTLS==true,"port":URL(string:upstream)?.port ?? 17899,"guardPort":Int(port) ?? 17900,"acknowledgeEndpointDNS":acknowledgeEndpointDNS]
        if let transit=connectionDraft.transit,let bytes=try? JSONEncoder().encode(transit),let object=try? JSONSerialization.jsonObject(with:bytes) {value["transit"]=object}
        guard let bytes=try? JSONSerialization.data(withJSONObject:value),let json=String(data:bytes,encoding:.utf8) else{return}
        privateConnectionPlan=nil;privateConnectionPlanInputs=privateConnectionInputs
        run(["desktop","private-engine-plan",json])
    }
    func applyPrivateConnection(prepare:Bool) {
        guard !busy,privatePlanIsCurrent,let plan=privateConnectionPlan else {progress="设置已改变，请重新预览。";return}
        privatePreparePlanID=prepare ? plan.id:""
        request(["desktop","private-engine-apply",env,plan.id])
    }
    func consumeConnectionResult(_ args:[String],_ text:String) {
        guard args.first=="desktop",let bytes=text.data(using:.utf8) else{return}
        switch args.dropFirst().first {
        case "private-transit-sources","private-transit-source":
            consumeTransitResult(args,text)
        case "private-engine-review":
            guard args.last==env,let review=try? JSONDecoder().decode(PrivateEngineReview.self,from:bytes),review.environment==env else{return}
            privateEngineReview=review;privateRefreshPlan=nil;privateRefreshPlanInputs="";privateRefreshInterface=review.interfaceName
        case "private-engine-refresh-plan":
            guard privateRefreshPlanInputs==privateRefreshInputs,let plan=try? JSONDecoder().decode(PrivateConnectionPlan.self,from:bytes),plan.environment==env else{return}
            privateRefreshPlan=plan
        case "private-engine-status":
            guard args.last==env,let value=(try? JSONSerialization.jsonObject(with:bytes)) as? [String:Any] else{return}
            privateEngineProcessState=value["state"] as? String ?? ""
        case "private-engine-info":
            guard connectionReadContext==nodeImportContext,let info=(try? JSONSerialization.jsonObject(with:bytes)) as? [String:Any] else{return}
            connectionAdapters=info["interfaces"] as? [String] ?? [];connectionEngineAvailable=info["bundled"] as? Bool==true
            if connectionDraft.interfaceName.isEmpty,connectionAdapters.count==1 {connectionDraft.interfaceName=connectionAdapters[0]}
        case "private-engine-sources":
            guard args.last==nodeImportKind.client,connectionReadContext==nodeImportContext else{return}
            connectionSources=(try? JSONDecoder().decode([CachedNodeSource].self,from:bytes)) ?? []
            connectionSourceCache[nodeImportContext]=connectionSources
            for source in connectionSources where !source.hash.isEmpty {observedImportSourceHashes[source.file]=source.hash}
            if let selected=connectionSources.first(where:{$0.file==connectionDraft.file}) {
                if selected.hash != connectionDraft.hash {connectionNotice="这份来源有新列表。当前仍保留原选择；点击“选用这份列表”后再核对节点。";privateConnectionPlan=nil;privateConnectionPlanInputs=""}
            } else if !connectionDraft.file.isEmpty && connectionDraft.client==nodeImportKind.rawValue {connectionNotice="原来源目前不在列表中。已保存的连接保持不变；可以更新来源或重新导入。"}
            if connectionSources.isEmpty {connectionNotice="没有找到可读取的节点文件。可在 Clash 更新订阅后重试，或选择本机节点 YAML。"}
        case "private-engine-source":
            guard args.last==connectionDraft.file,connectionReadContext==nodeImportContext,let source=try? JSONDecoder().decode(CachedNodeSource.self,from:bytes) else{return}
            connectionNodes=source.nodes;connectionDraft.hash=source.hash;connectionDraft.label=source.name;connectionSelectionEdited()
        case "private-engine-plan":
            guard privateConnectionPlanInputs==privateConnectionInputs,let plan=try? JSONDecoder().decode(PrivateConnectionPlan.self,from:bytes),plan.environment==env else{return}
            privateConnectionPlan=plan
        case "private-engine-apply":
            privateContinueAfterSave=args.last==privatePreparePlanID;privatePreparePlanID=""
            privateConnectionPlan=nil;privateConnectionPlanInputs="";privateEngineReview=nil;privateRefreshPlan=nil;privateRefreshPlanInputs="";connectionNotice="内置专用代理设置已保存，接下来准备专用程序并检查连接。"
            preparationSoftware=["binary":binary,"extension":extensionPath,"firefox":firefox]
            configurationBaseline=[:];journeyInspection=2;setChangeFlow("prepare");save()
        default:break
        }
    }
}

// Daily-Clash troubleshooting changes the user's own Clash, not an environment,
// so it lives in Settings. The viewed environment's nodes are still excluded.
struct ClashNetworkRepairTools:View {
    @EnvironmentObject var m:Controller
    @State private var audit:ClientNetworkAudit?
    @State private var dailyNode=""
    @State private var repair:PartyRepairPreview?
    var body:some View {
        VStack(alignment:.leading,spacing:16) {
            Text("实际修复需要完全退出 Party；修复前会备份并给出预览。").font(.callout).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            HStack(spacing:8) {
                Button("检查当前 Clash 配置"){m.run(["desktop","client-network-audit",m.proxyClient])}
                Button("保存完整网络现场"){m.run(["desktop","client-snapshot",m.proxyClient])}
                Button("查看现场备份记录"){m.run(["desktop","client-snapshot-history"])}
                Spacer(minLength:0)
            }.disabled(m.busy)
            if let audit {
                ForEach(audit.findings){Text($0.detail).font(.callout).fixedSize(horizontal:false,vertical:true)}
                if audit.client=="party" {
                    Picker("修复日常 DNS 使用的机场节点",selection:$dailyNode){Text("请选择机场节点").tag("");ForEach(audit.ordinaryNodes){Text($0.name).tag($0.name)}}
                    Button("预览 Party DNS 修复"){let value=["env":m.env,"node":dailyNode];if let data=try? JSONSerialization.data(withJSONObject:value),let text=String(data:data,encoding:.utf8){m.run(["desktop","party-repair-plan",text])}}.disabled(m.busy || dailyNode.isEmpty)
                }
            }
            if let repair {
                Text("日常 DNS 固定使用："+repair.node)
                ForEach(repair.changes,id:\.self){Text("• "+$0)}
                ForEach(repair.warnings,id:\.self){Label($0,systemImage:"exclamationmark.triangle").font(.callout).foregroundStyle(.orange).fixedSize(horizontal:false,vertical:true)}
                Button("完全退出 Party 后，备份并写入修复"){m.request(["desktop","party-repair-apply",m.env,repair.id])}.disabled(m.busy)
            }
            Text("现场备份含私有节点和订阅资料，请勿上传公开报告。").font(.caption).foregroundStyle(.secondary)
        }.padding(CareMetrics.panelInset).frame(maxWidth:.infinity,alignment:.leading).background(Color(nsColor:.controlBackgroundColor),in:RoundedRectangle(cornerRadius:CareMetrics.panelRadius)).overlay(RoundedRectangle(cornerRadius:CareMetrics.panelRadius).stroke(Color.primary.opacity(0.08),lineWidth:1))
        .onChange(of:m.output){_,_ in
            guard m.lastArgs.first=="desktop",m.output.hasPrefix("退出状态：0\n"),let data=m.output.dropFirst("退出状态：0\n".count).data(using:.utf8) else{return}
            switch m.lastArgs.dropFirst().first {
            case "client-network-audit":audit=try? JSONDecoder().decode(ClientNetworkAudit.self,from:data);repair=nil;dailyNode=""
            case "party-repair-plan":repair=try? JSONDecoder().decode(PartyRepairPreview.self,from:data)
            case "party-repair-apply":repair=nil
            default:break
            }
        }
        .onChange(of:dailyNode){_,_ in repair=nil}
        .onChange(of:m.env){_,_ in audit=nil;repair=nil;dailyNode=""}
    }
}


// Source update and interface change are separate tasks for the user, but the
// core applies both through one refresh plan. Review is local (source file and
// interfaces only), so it runs when the page opens.
struct BuiltInEngineMaintenance:View {
    @EnvironmentObject var m:Controller
    private var review:PrivateEngineReview? {m.privateEngineReview.flatMap{$0.environment==m.env ? $0:nil}}
    var body:some View {
        VStack(alignment:.leading,spacing:14) {
            section("来源更新","对比来源里的同名节点和已保存的副本") {
                row("已保存节点",m.savedNode.isEmpty ? m.node:m.savedNode)
                if let review {
                    row("导入来源",review.source.label.isEmpty ? "原导入文件":review.source.label)
                    row("来源状态",review.sourceLabel,tone:review.source.changed ? .orange:nil)
                    row("节点副本","持续使用已保存副本，不设定期检查期限")
                    Text(review.reason).font(.callout).foregroundStyle(review.canRefresh ? Color.secondary:Color.orange).fixedSize(horizontal:false,vertical:true)
                }
                HStack {
                    Button(review==nil ? "检查来源更新":"重新检查来源",systemImage:"arrow.clockwise"){m.reviewPrivateEngineSource()}.disabled(m.busy)
                    Text("只对比本机保存的来源文件；需要最新列表时，先在订阅中更新。不会后台自动更新，也不会因为 Clash 改了选择就跟着切换。").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                }
            }
            section("出口网卡","换了 Wi-Fi、USB 网卡或以太网后修改") {
                if let review {
                    Picker("物理接口",selection:$m.privateRefreshInterface) {
                        if !review.interfaces.contains(m.privateRefreshInterface),!m.privateRefreshInterface.isEmpty {Text(m.privateRefreshInterface+"（当前不可用）").tag(m.privateRefreshInterface)}
                        ForEach(review.interfaces,id:\.self){Text($0+($0==review.interfaceName ? "（当前使用）":"")).tag($0)}
                    }.pickerStyle(.radioGroup).labelsHidden()
                    Text("选择实际出网接口，不选 utun。只换网卡，不会自动换节点；账号、身份和预期国家保留。").font(.caption).foregroundStyle(.secondary)
                } else {
                    Text(m.busy ? "正在读取可用网卡…":"读取来源状态后列出可用网卡。").font(.callout).foregroundStyle(.secondary)
                }
            }
            if let review {
                let interfaceChanged=m.privateRefreshInterface != review.interfaceName
                section("确认更新",interfaceChanged || review.source.changed ? "预览后保存；保存后需要重新准备专用程序并检查连接":"来源没有变化，网卡也没有修改") {
                    if review.source.changed {row("节点副本","按来源更新原节点 "+review.node)}
                    if interfaceChanged {row("出口网卡",review.interfaceName+" → "+m.privateRefreshInterface)}
                    if review.requiresEndpointResolution==true {EndpointDNSConsent().environmentObject(m)}
                    Button("预览更新"){m.previewPrivateEngineRefresh()}.buttonStyle(.carePrimary).disabled(m.busy || !review.canRefresh || !review.interfaces.contains(m.privateRefreshInterface))
                    if let plan=m.privateRefreshPlan,plan.environment==m.env {
                        VStack(alignment:.leading,spacing:10) {
                            Text("本次更新预览").font(.headline)
                            Text("仍使用："+plan.node+" · "+plan.interfaceName).font(.callout)
                            if let endpoint=plan.endpoint {Text("服务器："+endpoint.domain+" → "+endpoint.address+"（固定地址；预览 10 分钟内有效）").font(.caption).textSelection(.enabled)}
                            ForEach(plan.changes,id:\.self){Text("• "+$0).font(.callout)}
                            Text("保存后继续准备专用程序、写入后台设置，再启动保护。不会写入 Clash，也不会自动替换成其他节点。").font(.caption).foregroundStyle(.secondary)
                            Button("保存更新，继续准备保护…"){m.applyPrivateEngineRefresh()}.buttonStyle(.carePrimary).disabled(m.busy || !m.privateRefreshPlanIsCurrent)
                            if !m.privateRefreshPlanIsCurrent {Text("设置改变或预览到期，请重新预览。").font(.caption).foregroundStyle(.orange)}
                        }.padding(15).frame(maxWidth:.infinity,alignment:.leading).background(Color.careAccent.opacity(0.045),in:RoundedRectangle(cornerRadius:12))
                    }
                }
            }
            section("内置代理","进程正在运行不代表连接检查已通过；最新检查在“检查”中") {
                HStack {
                    Image(systemName:m.privateEngineProcessState=="running" ? "network.badge.shield.half.filled":"pause.circle").foregroundStyle(m.privateEngineProcessState=="running" ? Color.careAccent:Color.secondary)
                    Text(m.privateEngineStateLabel).font(.callout)
                    Spacer()
                    Button("读取状态"){m.run(["desktop","private-engine-status",m.env])}.disabled(m.busy)
                    Button("检查中断记录…"){m.request(["desktop","private-engine-recover",m.env])}.disabled(m.busy)
                }
                if !m.privateNetworkReason.isEmpty {
                    Label(m.privateNetworkReason,systemImage:["network-changed","interface-unavailable","source-expired","source-unavailable"].contains(m.privateNetworkKind) ? "exclamationmark.triangle":"network").font(.callout).foregroundStyle(m.privateNetworkKind=="ready" ? Color.secondary:Color.orange).fixedSize(horizontal:false,vertical:true)
                }
            }
        }
        .onAppear {if review==nil && m.dedicatedEngine && !m.busy {m.reviewPrivateEngineSource()}}
        .onChange(of:m.privateRefreshInterface){_,_ in m.privateRefreshPlan=nil;m.privateRefreshPlanInputs=""}
    }
    private func section<Content:View>(_ title:String,_ detail:String,@ViewBuilder content:@escaping()->Content)->some View {
        CareGroup(title:title,detail:detail) {VStack(alignment:.leading,spacing:12,content:content).padding(CareMetrics.panelInset)}
    }
    private func row(_ title:String,_ value:String,tone:Color?=nil)->some View {
        HStack(alignment:.firstTextBaseline,spacing:12){Text(title).font(.callout).foregroundStyle(.secondary).frame(width:90,alignment:.leading);Text(value).font(.callout).foregroundStyle(tone ?? .primary).textSelection(.enabled).fixedSize(horizontal:false,vertical:true)}
    }
}

struct EndpointDNSConsent:View {
    @EnvironmentObject var m:Controller
    var body:some View {
        let needsAttention = !m.acknowledgeEndpointDNS
        VStack(alignment:.leading,spacing:7) {
            HStack(spacing:6) {
                Image(systemName:needsAttention ? "exclamationmark.circle.fill":"checkmark.circle.fill")
                    .foregroundStyle(needsAttention ? CareTone.attention.color:Color.careAccent)
                Text("这个节点使用服务器域名").font(.callout.weight(.semibold))
            }
            Text("预览时从选定的物理网卡查询节点服务器域名。中转优先用订阅指定的解析器，可能使用明文 TCP 或 UDP DNS。最终出口只使用加密 DNS。两者只接受公网 IPv4，且不会回退到系统 DNS。Claude 的域名解析仍经由出口节点。").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            Toggle("允许查询节点服务器地址，并在确认后固定使用这个 IP",isOn:$m.acknowledgeEndpointDNS)
            Text("保存后不自动换地址。以后连不上时，重新预览这个节点即可重新查询并核对。").font(.caption).foregroundStyle(.secondary)
        }.padding(12).frame(maxWidth:.infinity,alignment:.leading)
            .background((needsAttention ? CareTone.attention.color:Color.careAccent).opacity(0.06),in:RoundedRectangle(cornerRadius:10,style:.continuous))
            .overlay(RoundedRectangle(cornerRadius:10,style:.continuous).strokeBorder((needsAttention ? CareTone.attention.color:Color.careAccent).opacity(needsAttention ? 0.45:0.2),lineWidth:1))
            .careAnimation(CareMotion.quick,value:needsAttention)
    }
}
