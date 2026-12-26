import SwiftUI
import Foundation

struct MacNetworkService:Decodable,Identifiable {
    let name:String
    let ipv6:String?
    let explicitDNS:[String]?
    var id:String {name}
    var ipv6Label:String {switch ipv6 {case "off":return "IPv6 已关闭";case "automatic":return "IPv6 自动开启";case "link-local only":return "IPv6 仅本地链路";default:return "IPv6 状态未确认"}}
    var dnsLabel:String {
        guard let values=explicitDNS,!values.isEmpty else {return "DNS 尚未读到"}
        if values.contains("automatic-or-unreported") {return "DNS 由网络自动提供，实际路径需检查"}
        if values.contains("private-or-link-local") {return "DNS 包含路由器或内网地址，实际路径需检查"}
        if values.contains("loopback") {return "DNS 包含本机地址，需确认本地解析服务在运行"}
        return "已手动指定 DNS，实际路径需检查"
    }
}
struct MacNetworkReport:Decodable {
    let supported:Bool?
    let services:[MacNetworkService]?
    let error:String?
}
struct NetworkSnapshot:Decodable {let ipv6:String;let dns:[String]}
struct NetworkChangePlan:Decodable {let service:String;let before:NetworkSnapshot;let after:NetworkSnapshot}
struct NetworkBackupRecord:Decodable,Identifiable {
    let id:String
    let plan:NetworkChangePlan
    let state:String
    var statusLabel:String {switch state {case "applied":return "已应用";case "needs-review":return "操作未完成，请核对";default:return "记录未完成，请核对"}}
    var label:String {DesktopText.record(id)+" · "+plan.service+" · "+statusLabel}
}

extension Controller {
    var selectedNetworkService:MacNetworkService? {macNetwork?.services?.first{$0.name==networkService}}
    var selectedNetworkBackup:NetworkBackupRecord? {networkHistory.first{$0.id==networkBackup}}
    var networkCanCloseIPv6:Bool {
        guard macNetwork?.supported==true,macNetwork?.error==nil else {return false}
        guard let mode=selectedNetworkService?.ipv6 else {return false}
        return ["automatic","link-local only"].contains(mode) || (mode=="off" && changeDNS)
    }
    var networkReadLabel:String {macNetwork==nil ? "先读取网络设置":"重新读取网络设置"}
    var networkNextStep:String {
        if networkNeedsReview {return "上次操作没有完成。先重新读取设置，再到下方核对备份；不要直接重复修改。"}
        if macNetwork==nil {return "先读取这台 Mac 的网络设置。读取不会修改任何内容。"}
        if networkService.isEmpty {return "选择你正在使用的 Wi-Fi 或以太网，再查看是否需要关闭 IPv6。"}
        if selectedNetworkService?.ipv6=="off" {return "这个服务的 IPv6 已关闭，无需重复操作。接着核对 Clash 的 DNS 设置和实际路径。"}
        if networkCanCloseIPv6 {return "先预览要修改的内容。确认后授权，CC Care 会先自动备份原值。"}
        return "这个服务使用手动或未知 IPv6 设置，请在系统设置核对；CC Care 不会直接覆盖。"
    }
    func refreshNetworkOverview() {
        guard !busy else {return}
        queue=[["desktop","system-history"]]
        if configured {queue.append(["desktop","dashboard",env])}
        run(["network","system"])
    }
    func beginNetworkCommand(_ args:[String]) {
        if args==["network","system"] {macNetwork=nil;networkReadAt=nil;networkRows=[];networkServices=[];networkPlan=""}
        if ["guard check","network audit","dns check"].contains(args.prefix(2).joined(separator:" ")) {networkCheckMessages[args.prefix(2).joined(separator:" ")]=nil}
        if args.prefix(2)==["desktop","system-history"] {networkHistoryLoaded=false;networkHistory=[];networkBackups=[]}
        if args.prefix(2)==["desktop","system-plan"] || args.prefix(2)==["desktop","system-restore-plan"] {networkPlan="";networkPlanIsRestore=args[1]=="system-restore-plan"}
    }
    func consumeNetworkResult(_ args:[String],_ text:String) {
        guard let bytes=text.data(using:.utf8) else {return}
        if args==["network","system"] {
            let report=try? JSONDecoder().decode(MacNetworkReport.self,from:bytes)
            macNetwork=report
            networkReadAt=report?.error==nil && report?.supported==true ? Date():nil
            let services=report?.services ?? []
            networkServices=services.map(\.name)
            networkRows=services.map{SoftwareItem(id:$0.name,title:$0.name,detail:$0.ipv6Label+"；"+$0.dnsLabel,ready:$0.ipv6=="off")}
            if !networkServices.contains(networkService) {networkService=networkServices.count==1 ? networkServices[0]:""}
        }
        if let value=(try? JSONSerialization.jsonObject(with:bytes)) as? [String:Any] {
            let key=args.prefix(2).joined(separator:" ")
            if key=="guard check" {networkCheckMessages[key]=value["state"] as? String=="validated" ? "本次出口探测完成，出口国家：\(value["country"] as? String ?? "未知")。这不是 DNS 检查。":"没有取得可确认的出口结果。"}
            if key=="network audit" {networkCheckMessages[key]="Clash 核对已完成。配置与实际解析路径是两项检查，请查看详细结果。"}
            if key=="dns check" {networkCheckMessages[key]=value["passed"] as? Bool==true ? "本次所测 DNS 路径与出口一致；尚未覆盖系统和浏览器的全部路径。":"DNS 路径尚未通过检查，请查看详情；不能据此认定已防泄露。"}
        }
        if args.prefix(2)==["desktop","system-history"] {
            guard let records=try? JSONDecoder().decode([NetworkBackupRecord].self,from:bytes) else {networkHistoryLoaded=false;return}
            networkHistory=records;networkHistoryLoaded=true;networkBackups=records.map(\.id)
            if !networkBackups.contains(networkBackup) {networkBackup=networkBackups.first ?? ""}
            if records.first.map({$0.state != "applied"})==true {networkNeedsReview=true;networkNotice="最近一次网络操作未确认完成。请选择下面对应的备份，核对当前值后再恢复。"}
        }
        if args.prefix(2)==["desktop","system-plan"] || args.prefix(2)==["desktop","system-restore-plan"] {
            guard (try? JSONDecoder().decode(NetworkChangePlan.self,from:bytes)) != nil else {networkPlan="";return}
            networkPlanIsRestore=args[1]=="system-restore-plan";networkPlan=text
        }
        if args.prefix(2)==["desktop","system-apply"] {
            guard let value=(try? JSONSerialization.jsonObject(with:bytes)) as? [String:Any],value["state"] as? String=="applied",let service=value["service"] as? String,let id=value["id"] as? String else {networkCommandFailed(args);return}
            networkNotice=networkPlanIsRestore ? "已恢复 \(service) 刚才预览的设置，并保存了恢复前的值。":"\(service) 的设置已修改，系统读回值一致。修改前的备份已保存，可在下方恢复。"
            networkNeedsReview=false;networkBackup=id;networkPlan="";networkPlanIsRestore=false
            resultSummary=""
            queue=[["network","system"],["desktop","system-history"]]
            if configured {queue.append(["desktop","dashboard",env])}
        }
    }
    func networkCommandFailed(_ args:[String]) {
        let key=args.prefix(2).joined(separator:" ")
        if ["guard check","network audit","dns check"].contains(key) {networkCheckMessages[key]="本次检查没有完成。请查看底部原因，处理后再试。"}
        if args==["network","system"] {macNetwork=nil;networkRows=[];networkServices=[]}
        if args.prefix(2)==["desktop","system-plan"] || args.prefix(2)==["desktop","system-restore-plan"] {networkPlan=""}
        if args.prefix(2)==["desktop","system-apply"] {
            networkPlan="";macNetwork=nil;networkReadAt=nil;networkRows=[];networkCheckMessages=[:];networkNeedsReview=true
            networkNotice="网络操作没有完成，可能是授权取消或只应用了部分改动。先重新读取设置和备份记录，再决定是否恢复。"
        }
    }
    func previewNetworkRestore() {
        guard !busy,!networkBackup.isEmpty else {return}
        run(["desktop","system-restore-plan",networkBackup])
    }
    var networkDNSPolicyLabel:String {
        switch savedDNSMode {case "strict":return "已保存严格 DNS 策略，仍需核对 Clash 生效情况";case "fallback":return "允许备用 DNS，故障时可能通过直连解析";case "preserve":return "沿用 Clash 原有 DNS，尚未统一接管";default:return "尚未选择 CC Care 的 DNS 策略"}
    }
    func confirmationTitle(_ args:[String])->String {
        if args.first=="browser-protection-recheck" {return "重新启动保护并检查？"}
        if args==["desktop-update"] {return "更新后重新启动保护？"}
        if args==["desktop-save-restart"] {return configured ? "保存这次改动并重新启动保护？":"保存并完成设置？"}
        if args==["desktop-transit-refresh"] {return "刷新中转入口并重新启动保护？"}
        if args==["desktop-dev-accel-save"] {return "保存开发下载加速并重新启动保护？"}
        if args.first=="desktop-switch-stop-all" {return "停止旧环境并切换到“\(args.count>1 ? environmentTitle(args[1]):configurationTitle)”？"}
        if args==["desktop-setup"],dedicatedEngine {return workbenchCanStop ? "重新准备并启动保护？":"准备并启动保护？"}
        if args.prefix(2)==["desktop","system-apply"] {return networkPlanIsRestore ? "恢复网络设置":"应用网络改动"}
        return DesktopText.title(args)
    }
    func confirmationAction(_ args:[String])->String {
        if args.first=="browser-protection-recheck" {return "重新启动并检查"}
        if args.first=="desktop-switch-stop-all" {return "停止旧环境并切换"}
        if args==["desktop-update"] || args==["desktop-save-restart"] || args==["desktop-transit-refresh"] || args==["desktop-dev-accel-save"] || (args==["desktop-setup"] && dedicatedEngine) {return "开始"}
        if args.prefix(2)==["desktop","system-apply"] {return networkPlanIsRestore ? "确认恢复":"备份并应用"}
        return "确认继续"
    }
}

extension MainView {
    var network:some View {
        VStack(alignment:.leading,spacing:CareMetrics.pageSpacing) {
            if !m.networkNotice.isEmpty {CareBanner(m.networkNotice,tone:m.networkNeedsReview ? .attention:.good)}
            CareGroup(title:"当前网络",detail:m.networkReadAt.map{"读取于 "+$0.formatted(date:.omitted,time:.standard)+" · 换网络后请重新读取"} ?? "只读取，不改设置",trailing:{
                if m.macNetwork==nil {Button(m.networkReadLabel,systemImage:"arrow.clockwise"){m.refreshNetworkOverview()}.buttonStyle(.carePrimarySmall).disabled(m.busy)}
                else {Button(m.networkReadLabel,systemImage:"arrow.clockwise"){m.refreshNetworkOverview()}.disabled(m.busy)}
            }) {
                if let report=m.macNetwork {
                    if report.supported != true || report.error != nil {CareText("没有完整读到系统设置，请重新读取。",tone:.orange)}
                    else if (report.services ?? []).isEmpty {CareText("没有读到可用的网络服务，请检查系统网络设置。")}
                    HStack(spacing:12) {
                        Text("正在使用的网络").font(.callout).frame(width:CareMetrics.labelWidth,alignment:.leading)
                        Picker("正在使用的网络",selection:$m.networkService){Text("请选择，例如 Wi-Fi").tag("");ForEach(m.networkServices,id:\.self){Text($0).tag($0)}}.labelsHidden().fixedSize()
                        Spacer(minLength:0)
                    }.padding(.horizontal,CareMetrics.rowInset).padding(.vertical,8).frame(minHeight:44)
                    CareText("多块网卡或 VPN 同时运行时，请自己确认正在使用哪一个，不会自动替你选。")
                    if let service=m.selectedNetworkService {
                        CareDivider()
                        CareStatusRow("IPv6",service.ipv6=="off" ? service.ipv6Label+" · 只代表 "+service.name:service.ipv6Label,ready:service.ipv6=="off",unknown:service.ipv6==nil || service.ipv6=="unknown") {
                            Button(m.changeDNS ? "预览这次网络改动":"预览关闭 IPv6"){m.previewSystem()}.disabled(!m.networkCanCloseIPv6 || m.busy)
                        }
                        CareDivider()
                        CareStatusRow("系统 DNS",service.dnsLabel,ready:false,unknown:true)
                        CareText(m.networkNextStep,tone:.careAccent)
                        CareMore("手动指定系统 DNS（高级）") {
                            Toggle("同时修改这个网络的 DNS",isOn:$m.changeDNS)
                            if m.changeDNS {TextField("DNS IP，用逗号分隔；留空恢复自动获取",text:$m.dnsServers)}
                            note("填公共 DNS 不等于防泄露。只有确定解析路径时才修改；普通使用先保持原值。")
                        }
                    }
                } else {CareText(m.networkNextStep)}
            }.careFootnote("关闭 IPv6 会影响所选网络上的其他应用；DNS 默认保持原样。每个环境的出口和专用 DNS 检查在各自的“连接与保护”中。")
            if !m.networkPlan.isEmpty && !m.networkPlanIsRestore {CarePanel(highlighted:true){networkPreview(restore:false)}.id("network-change-preview")}
            CareGroup(title:"修改记录",detail:"改动前的原值由 CC Care 自动保存",trailing:{Button("刷新",systemImage:"arrow.clockwise"){m.run(["desktop","system-history"])}.controlSize(.small).disabled(m.busy)}) {
                if !m.networkHistoryLoaded {CareText("修改记录尚未读到。点击“刷新”读取后，选择一次记录预览恢复。")}
                else if m.networkHistory.isEmpty {CareText("还没有网络修改记录。首次授权应用改动前，会自动创建备份。")}
                ForEach(Array(m.networkHistory.enumerated()),id:\.element.id) {index,record in
                    if index>0 {CareDivider()}
                    CareItemRow(icon:record.state=="applied" ? "arrow.uturn.backward":"exclamationmark.triangle",title:record.plan.service+" · "+record.statusLabel,detail:DesktopText.record(record.id)+" · "+recoveryNetworkChange(record.plan)+(record.state=="applied" ? "":"。恢复前会核对当前值，允许处理只改成功一部分的情况"),tone:record.state=="applied" ? .neutral:.attention) {
                        Button("恢复…"){m.networkBackup=record.id;m.previewNetworkRestore()}.disabled(m.busy)
                    }
                }
                CareMore("备份与恢复的范围") {
                    note("保存的是选中服务的 IPv6 模式和 DNS 设置，不是整台 Mac 的完整网络备份。原来自动获取的 DNS，恢复时仍为自动获取。")
                    note("恢复也会先保存当时的值，再请求 macOS 管理员授权。其他软件后来改过的设置不会被直接覆盖；遇到冲突请核对。")
                    note("后台启动器和 Clash 脚本的修改按环境恢复，在各环境的“资料与备份 › 修改记录与撤销”中；恢复 Clash 脚本后需要重载对应客户端。")
                    Button("查看当前环境的修改记录"){jump(.recovery,tab:"修改记录")}
                }
            }
            if !m.networkPlan.isEmpty && m.networkPlanIsRestore {CarePanel(highlighted:true){networkPreview(restore:true)}.id("network-restore-preview")}
        }
    }
    func networkPreview(restore:Bool)->some View {
        VStack(alignment:.leading,spacing:12) {
            Text(restore ? "确认要恢复的内容":"确认这次修改").font(.headline)
            Text(m.networkSummary).font(.callout).textSelection(.enabled)
            note(restore ? "恢复前也会自动保存当前值。确认后，macOS 会要求管理员授权。":"确认后先自动备份，再请求管理员授权。没有授权就不会执行系统改动。")
            HStack {Spacer();action(restore ? "授权恢复这些设置":"备份并授权应用",["desktop","system-apply",m.networkPlan],write:true).buttonStyle(.carePrimary)}
        }
    }
}
