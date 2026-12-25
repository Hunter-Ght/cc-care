import SwiftUI

struct ServiceTransportCheck:Decodable,Identifiable {let id:String;let host:String;let transport:String;let httpStatus:Int?;let access:String
    var label:String {switch access {case "needs-authentication":return "服务已响应，需要登录";case "access-restricted":return "服务已响应，访问受限制";case "rate-limited":return "服务已响应，请求受限";case "server-error":return "服务端出错";case "redirect-not-followed":return "收到跳转，未继续访问";case "http-response":return "收到 HTTP 响应";default:return "传输未确认"}}
}
struct ServiceTransportReport:Decodable {let checks:[ServiceTransportCheck]}
// Certificate diagnosis of the checking services (runtime/tls-diagnose.cjs).
struct TLSDiagnosisRow:Decodable,Identifiable {let host:String;let purpose:String;let path:String;let bundled:String;let mac:String;let issuer:String?;let skewSeconds:Int?
    var id:String {host+"|"+path}
    var pathLabel:String {path=="node" ? "经过节点":"直连"}
    var resultLabel:String {mac=="ok" ? (bundled=="ok" ? "正常":"正常（需要 Mac 系统证书）"):mac=="node-unavailable" ? "未检查（内置代理未运行）":mac=="timeout" ? "超时":mac=="connect-failed" ? "连接失败":"证书校验未通过（"+mac+"）"}
}
struct TLSFinding:Decodable,Identifiable {let code:String;let severity:String;let text:String;var id:String {code+text}}
struct TLSDiagnosis:Decodable {let environment:String;let checkedAt:String;let rows:[TLSDiagnosisRow];let findings:[TLSFinding]}
struct ProtectionPath:Decodable,Identifiable {let id:String;let title:String;let state:String;let detail:String;let observedAt:Double?;let expiresAt:Double?}
struct ProtectionObservation:Decodable,Equatable {let state:String;let reason:String?;let checkedAt:String?;let reasonCode:String?}
struct DNSObservation:Decodable {let state:String;let detail:String;let measuredAt:String?}
struct ExitEvent:Decodable,Equatable {let at:Double;let maskedIP:String;let country:String}
/// Last explicit exit-network lookup (ASN and category). ISP is a category, never proof of a residential IP.
struct ExitProfile:Decodable,Equatable {
    let state:String?;let asn:String?;let org:String?;let networkType:String?;let kind:String?;let label:String?;let measuredAt:String?;let ipMatchesGuard:Bool?
    static let empty=ExitProfile(state:nil,asn:nil,org:nil,networkType:nil,kind:nil,label:nil,measuredAt:nil,ipMatchesGuard:nil)
    var recorded:Bool {state=="recorded"}
    var summary:String {
        guard recorded,let asn,let label else{return "尚未查询。会通过这个环境的出口节点，向 ipinfo.io 和 PeeringDB 查询，把出口地址交给它们；平时不会自动查询。"}
        var text=asn+((org ?? "").isEmpty ? "":" "+(org ?? ""))+" · "+label
        if ipMatchesGuard==false {text+=" · 查询服务看到的地址与当前出口不一致，请重新查询"}
        if let measuredAt,let date=ISO8601DateFormatter().date(from:measuredAt) ?? { let f=ISO8601DateFormatter();f.formatOptions=[.withInternetDateTime,.withFractionalSeconds];return f.date(from:measuredAt)}() {text+=" · 查询于 "+date.formatted(date:.abbreviated,time:.shortened)}
        return text
    }
    var looksFine:Bool {recorded && kind=="isp" && ipMatchesGuard != false}
}
struct ExitHistory:Decodable,Equatable {let state:String;let changes:Int?;let distinctExits:Int?;let events:[ExitEvent];let reason:String?}
struct ExitIpDrift:Decodable,Equatable {let detected:Bool;let maskedIP:String?;let country:String?;let observedAt:Double?}
struct ExitIpLockStatus:Decodable,Equatable {let state:String?;let enabled:Bool;let hasBaseline:Bool;let baselineMaskedIP:String?;let baselineCountry:String?;let lockedAt:Double?;let drift:ExitIpDrift;let reason:String?}
struct PendingProtectionRepair:Decodable,Identifiable {let id:String;let state:String}
struct ProtectionReport:Decodable {let environment:String;let repairHistoryState:String?;let pendingRepairs:[PendingProtectionRepair]?;let paths:[ProtectionPath];let monitor:ProtectionObservation;let dns:DNSObservation;let exitHistory:ExitHistory;let boundaries:[String]}

extension Controller {
    var browserProtectionNeedsRecheck:Bool {
        guardState=="blocked" && protectionObservation?.state=="blocked" && ["CC_PROTECTION_FIREFOX","CC_PROTECTION_BROWSER_PROGRAM"].contains(protectionObservation?.reasonCode ?? "")
    }
    var browserProgramNeedsRecovery:Bool {browserProtectionNeedsRecheck && protectionObservation?.reasonCode=="CC_PROTECTION_BROWSER_PROGRAM"}
    /// The connection page's "全部检查": the exit probe, the region lookup and the
    /// local browser page, one after another; the queue stops at the first failure.
    /// Lookups that reach third-party services keep their own confirmation.
    func runAllChecks() {
        guard !busy,configured,backgroundRunning==true else{return}
        run(["guard","check","--env",env])
        guard busy else{return}
        queue=[["desktop","region-check",env],["desktop","browser-check",env]]
    }
    func requestBrowserProtectionRecheck() {
        guard !busy,canContinueEnvironmentLaunch(["desktop","ready",env]) else{return}
        clearEnvironmentSelectionIntent()
        request(["browser-protection-recheck",env])
    }
    func beginBrowserProtectionRecheck(_ target:String) {
        guard !busy,target==env,canContinueEnvironmentLaunch(["desktop","ready",target]) else{return}
        queue=[];browserRecheckTarget=target;browserRecheckStage="status";browserRecheckObservedAt=nil;browserRecheckProgram=false
        run(["desktop","live-status",target])
    }
    func clearBrowserProtectionRecheck() {browserRecheckTarget=nil;browserRecheckStage="";browserRecheckObservedAt=nil;browserRecheckProgram=false}
    // This is an explicit restart, never automatic failure recovery. Read-only
    // polling cannot clear a latch. A current typed failure and positive browser
    // exit are required before stopping this environment's existing service.
    @discardableResult func consumeBrowserProtectionRecheck(_ args:[String],_ text:String,succeeded:Bool)->Bool {
        guard let target=browserRecheckTarget else{return false}
        let expected=browserRecheckStage=="status" ? ["desktop","live-status",target]:browserRecheckStage=="closing" ? ["desktop","browser-close",target]:["browser","waiting"].contains(browserRecheckStage) ? ["desktop","browser-status",target]:["guard","stop","--env",target]
        guard args==expected else{return false}
        func refuse(_ message:String) {clearBrowserProtectionRecheck();queue=[];failed=true;progress=message;resultSummary=message}
        guard target==env,!operationCancelled else {clearBrowserProtectionRecheck();queue=[];return true}
        guard succeeded else {refuse(hint(text));return true}
        if browserRecheckStage=="stopping" {
            clearBrowserProtectionRecheck();invalidateStatus()
            // The ordinary launcher repeats environment admission, program,
            // account and fresh-route checks. A stop acknowledgment grants none.
            run(["desktop","ready",target]);return true
        }
        guard let data=text.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] else {refuse("没有取得有效的检查结果，保护未重启。请重新读取保护详情。");return true}
        if browserRecheckStage=="status" {
            guard value["environment"] as? String==target,let at=value["observedAt"] as? Double,Date().timeIntervalSince1970*1000-at >= 0,Date().timeIntervalSince1970*1000-at < 10000 else {refuse("保护记录已变化或过期，保护未重启。请重新读取保护详情。");return true}
            acceptLiveStatus(value,environment:target,revision:statusRevision)
            let service=value["service"] as? [String:Any],observation=value["protectionObservation"] as? [String:Any]
            guard value["state"] as? String=="blocked",observation?["state"] as? String=="blocked",["CC_PROTECTION_FIREFOX","CC_PROTECTION_BROWSER_PROGRAM"].contains(observation?["reasonCode"] as? String ?? ""),service?["loaded"] as? Bool==true,service?["running"] as? Bool==true,let pid=value["pid"] as? Int,pid>0,service?["pid"] as? Int==pid else {refuse("当前保护状态已变化，已重新读取。请按最新提示操作；没有重启保护。");return true}
            browserRecheckProgram=observation?["reasonCode"] as? String=="CC_PROTECTION_BROWSER_PROGRAM"
            browserRecheckObservedAt=Date(timeIntervalSince1970:at/1000);browserRecheckStage="browser";run(["desktop","browser-status",target]);return true
        }
        guard let at=browserRecheckObservedAt,Date().timeIntervalSince(at)>=0,Date().timeIntervalSince(at)<10 else {refuse("检查用时较长，保护未重启。请重新点击“重新启动并检查”。");return true}
        if browserRecheckProgram && browserRecheckStage=="browser",value["canClose"] as? Bool==true,["running","region-stale"].contains(value["state"] as? String ?? "") {
            browserRecheckStage="closing";run(["desktop","browser-close",target]);return true
        }
        if browserRecheckProgram && (browserRecheckStage=="closing" || browserRecheckStage=="waiting") && value["state"] as? String=="closing" {
            browserRecheckStage="waiting"
            Task {try? await Task.sleep(for:.milliseconds(250));if browserRecheckTarget==target && browserRecheckStage=="waiting" && !operationCancelled {run(["desktop","browser-status",target])}}
            return true
        }
        guard value["state"] as? String=="stopped" else {refuse("专用 Firefox 尚未确认退出。关闭窗口可能仍会留在后台，请在这个专用 Firefox 中按 ⌘Q 退出，再点“重新启动并检查”。没有重启保护。");return true}
        browserRecheckStage="stopping";run(["guard","stop","--env",target]);return true
    }
    /// Local read of the last stored exit-network lookup; never queries the network.
    func refreshExitProfileInBackground() {
        guard configured,exitProfile==nil,!busy else{return}
        let target=env
        readInBackground(["desktop","exit-profile",target]) {json in
            guard let json,self.env==target,!self.busy,self.exitProfile==nil else{return}
            self.consumeProtectionCommand(["desktop","exit-profile",target],json)
        }
    }
    func consumeProtection(_ value:Any?) {
        guard let value,JSONSerialization.isValidJSONObject(value),let data=try? JSONSerialization.data(withJSONObject:value),let report=try? JSONDecoder().decode(ProtectionReport.self,from:data),report.environment==env else {protectionReport=nil;return}
        protectionReport=report;protectionObservation=report.monitor;exitHistoryReport=report.exitHistory
    }
    func consumeProtectionLive(_ value:[String:Any]) {
        assign(\.proxyCertificateWarnings,value["certificateWarnings"] as? [String] ?? [])
        // Stopped backends return JSON null. Foundation raises an Objective-C
        // exception for scalar top-level writes; Swift try? cannot catch that.
        func decode<T:Decodable>(_ key:String,_ type:T.Type)->T? {
            guard let raw=value[key] as? [String:Any],JSONSerialization.isValidJSONObject(raw),let data=try? JSONSerialization.data(withJSONObject:raw) else{return nil}
            return try? JSONDecoder().decode(type,from:data)
        }
        assign(\.protectionObservation,decode("protectionObservation",ProtectionObservation.self))
        assign(\.exitHistoryReport,decode("exitHistory",ExitHistory.self))
        assign(\.exitIpLock,decode("exitIpLock",ExitIpLockStatus.self))
    }
    func setExitIpLock(_ enabled:Bool) {
        guard !busy,configured else{return}
        guard let data=try? JSONSerialization.data(withJSONObject:["env":env,"enabled":enabled]),let json=String(data:data,encoding:.utf8) else{return}
        request(["desktop","exit-ip-lock-set",json])
    }
    func confirmExitIpLockDrift() {
        guard !busy,configured else{return}
        request(["desktop","exit-ip-lock-confirm",env])
    }
    func previewRegionLanguage() {
        guard let data=try? JSONSerialization.data(withJSONObject:["env":env,"language":regionLanguageChoice]),let text=String(data:data,encoding:.utf8) else{return}
        regionLanguagePlan="";run(["desktop","region-language-plan",text])
    }
    func consumeProtectionCommand(_ args:[String],_ text:String) {
        guard args.first=="desktop",let action=args.dropFirst().first else{return}
        if ["exit-profile","exit-profile-check"].contains(action),let data=text.data(using:.utf8),let profile=try? JSONDecoder().decode(ExitProfile.self,from:data) {
            exitProfile=profile.state==nil ? ExitProfile(state:"recorded",asn:profile.asn,org:profile.org,networkType:profile.networkType,kind:profile.kind,label:profile.label,measuredAt:profile.measuredAt,ipMatchesGuard:profile.ipMatchesGuard):profile
        }
        if action=="protection-repair-plan",let data=text.data(using:.utf8),let v=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] {protectionRepairID=v["id"] as? String ?? "";protectionRepairChanges=v["changes"] as? [String] ?? []}
        if action=="protection-repair-apply" {protectionRepairID="";protectionRepairChanges=[];deploymentChanged();setChangeFlow("prepare");resultSummary="修复准备已完成，原资料保留。请继续重新准备专用程序，再写入后台设置并启动保护。";queue=[["desktop","dashboard",env]]}
        if action=="node-certificate-trust" {resultSummary="已信任这个节点。专用代理不再核实它的服务器证书；连接检查和其他保护照常执行。";queue=[["desktop","dashboard",env]]}
        if action=="node-certificate-untrust" {resultSummary="已撤销信任。这个节点重新核实服务器证书；校验不通过时会再次请你决定。";queue=[["desktop","dashboard",env]]}
        if action=="tls-diagnose",let data=text.data(using:.utf8),let report=try? JSONDecoder().decode(TLSDiagnosis.self,from:data),report.environment==env {tlsDiagnosis=report;resultSummary=report.findings.first?.text ?? "证书诊断已完成。"}
        if action=="service-transport-check",let data=text.data(using:.utf8),let report=try? JSONDecoder().decode(ServiceTransportReport.self,from:data) {serviceChecks=report.checks;resultSummary="传输结果已更新。HTTP 响应不代表账号已登录或可以正常聊天。"}
        if action=="region-language-plan",let data=text.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] {regionLanguagePlan=value["id"] as? String ?? ""}
        if action=="region-language-apply" {regionLanguagePlan="";regionLanguageEdited=false;deploymentChanged();setChangeFlow("prepare");resultSummary="语言设置已保存。请重新准备专用程序，再写入后台设置并启动保护。节点和账号保留。";queue=[["desktop","profile",env],["desktop","dashboard",env]]}
        if action=="protection-dns-check" {resultSummary="这次检查只覆盖所选专用 DNS 入口。浏览器、系统及所有应用路径仍需分别验证。";queue=[["desktop","dashboard",env]]}
        if ["exit-ip-lock-status","exit-ip-lock-set","exit-ip-lock-confirm"].contains(action),let data=text.data(using:.utf8),let lock=try? JSONDecoder().decode(ExitIpLockStatus.self,from:data) {
            exitIpLock=lock
            if action=="exit-ip-lock-confirm" {
                resultSummary="已确认新出口 IP 基准（\(lock.baselineMaskedIP ?? "—")），正在重新检查连接。"
                queue = backgroundRunning==true ? [["guard","check","--env",env],["desktop","live-status",env]]:[["desktop","dashboard",env]]
            } else if action=="exit-ip-lock-set" {
                resultSummary = lock.enabled ? "已为当前节点开启静态 IP 锁（默认关闭，仅保存 HMAC 与脱敏 IP）。":"已为当前节点关闭静态 IP 锁。"
                queue = backgroundRunning==true ? [["guard","check","--env",env],["desktop","live-status",env]]:[["desktop","dashboard",env]]
            }
        }
    }
}

extension MainView {
    // Rows of the Claude overview's 程序与打开方式 group. Launch paths and program
    // protection belong with the programs; network checks (DNS, service
    // reachability) live in the connection tab. Blocked and repair states are
    // banners at the top of the Claude overview.
    @ViewBuilder var launchPathRows:some View {
        CareText("VSCode、终端和网页版分别准备；出口通过不代表已经登录。")
        if let report=m.protectionReport {
            if report.repairHistoryState=="unavailable" {CareText("修复记录暂时无法确认。请先在“资料与备份”查看修改记录，不要重复覆盖插件目录。",tone:.orange)}
            ForEach(report.pendingRepairs ?? []){item in
                CareRow("上次修复中断","原副本保留。"+DesktopText.closeWindowsFirst,tone:.orange) {
                    HStack {Button("停止保护…"){m.requestProtectionStop()}.disabled(m.busy);Button("继续上次修复"){m.request(["desktop","protection-repair-apply",m.env,item.id])}}
                }
                CareDivider()
            }
            ForEach(Array(report.paths.enumerated()),id:\.offset){index,row in
                let blocked=m.protectionObservation?.state=="blocked" || !m.backgroundRouteFresh(Date())
                if index>0 {CareDivider()}
                CareStatusRow(row.title,blocked ? (m.protectionObservation?.reason ?? "连接暂停：请先恢复当前专用连接，再打开项目。"):(row.state=="prepared" ? "已准备 · ":"需要准备 · ")+row.detail,ready:!blocked && row.state=="prepared",unknown:false)
            }
        } else {
            CareRow("检查结果","尚未读取这三条路径的检查结果")
        }
        CareDivider()
        CareMore("检查详情与修复") {
            note(m.protectionObservation?.state=="verified" ? "保护正在检查受管文件和启动账号证据；不代表能读取浏览器全部内存设置。":m.protectionObservation?.reason ?? "持续检查尚未确认，请检查后台版本和后台设置。")
            CareMoreAction("修复插件或程序准备时，先预览修复方案") {Button("预览修复方案"){m.run(["desktop","protection-repair-plan",m.env])}.disabled(m.busy)}
            CareMoreAction("重新检查并准备专用程序") {Button("继续准备专用程序"){m.openChangeFlow()}}
            note("出口、DNS 和 Claude 服务的检查在“连接与保护”。")
        }
    }
    @ViewBuilder var exitHistoryDetails:some View {
        let lock=m.exitIpLock
        HStack(alignment:.top,spacing:10) {
            VStack(alignment:.leading,spacing:3) {
                Text("当前节点静态 IP 锁（可选）").font(.callout.weight(.semibold))
                Text(lock?.enabled == true
                    ? (lock?.hasBaseline == true
                        ? "已开启 · 基准出口 \(lock?.baselineMaskedIP ?? "—")（\(lock?.baselineCountry ?? "—")）。切换节点会自动恢复各自规则；若同节点 IP 变化，Guard 会暂停外网等你确认。"
                        : "已开启 · 等待下一次连接检查通过后自动记住当前节点的基准出口 IP（仅保存 HMAC 与脱敏 IP）。")
                    : "默认关闭。按最终出口节点单独记住；开启后若同节点出口 IP 变化（即使同国家），Guard 会拦截并提示你确认。").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            }
            Spacer(minLength:8)
            Toggle("",isOn:Binding(get:{m.exitIpLock?.enabled == true},set:{m.setExitIpLock($0)}))
                .labelsHidden().toggleStyle(.switch).disabled(m.busy || !m.configured || m.savedNode.isEmpty)
                .accessibilityLabel("当前节点静态 IP 锁")
        }.padding(.vertical,4)
        Divider()
        Text("出口变化").font(.callout.weight(.semibold))
        if let history=m.exitHistoryReport,history.state=="recorded" {
            Text("\(history.changes ?? 0) 次变化 · \(history.distinctExits ?? 0) 个出口").font(.callout)
            ForEach(Array(history.events.enumerated()),id:\.offset){_,event in HStack {Text(Date(timeIntervalSince1970:event.at/1000).formatted(date:.abbreviated,time:.shortened));Spacer();Text(event.maskedIP+" · "+event.country)}.font(.caption).padding(.vertical,2)}
        } else {note(m.exitHistoryReport?.reason ?? (m.exitHistoryReport==nil ? "尚未读取记录。":"还没有出口变化记录。检查出口节点通过后开始记录；不会为此额外联网。"))}
        note("仅供参考，不会因为变化次数多或记录读取失败就断开连接。记录保留 48 小时，IP 已脱敏，不据此判断账号是否会被限制。")
    }
}
