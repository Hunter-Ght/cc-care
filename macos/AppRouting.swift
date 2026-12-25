import SwiftUI

// Other AI tools (Codex, Antigravity) through one environment's exit (runtime/app-routing.cjs).
// The tools are started by many hosts, so the daily Clash recognises them by program path and
// forwards them to that environment's Guard. This page only reads status and writes the one
// managed rule block after a preview; it never reloads Clash, starts Guard or switches nodes.

struct AppRoutingTool:Decodable,Identifiable {let id:String;let title:String;let installed:Bool;let path:String?;let version:String?;let unmatchedCli:[String]}
struct AppRoutingEnvironment:Decodable,Identifiable {
    let environment:String;let kind:String?;let label:String;let guardPort:Int?;let eligible:Bool;let country:String?;let guardState:String;let reason:String?;var id:String{environment}
    var isToolExit:Bool {kind=="exit"}
    /// Picker and status wording: tool exits first, Claude environments as "reused".
    var choiceTitle:String {(isToolExit ? "专用出口 · ":"沿用 Claude 环境 · ")+label+(country.map{" · "+countryTitle($0)} ?? "")}
    enum CodingKeys:String,CodingKey {case environment,kind,label,guardPort,eligible,country,guardState="guard",reason}
}
struct AppRoutingClient:Decodable,Identifiable {let id:String;let title:String;let live:Bool}
struct AppRoutingRoute:Decodable,Equatable {let app:String;let env:String;let port:Int}
struct AppRoutingRuntime:Decodable {let readable:Bool;let tun:Bool?;let mode:String?;let findProcessMode:String?;let loaded:Bool?}
struct AppRoutingWarning:Decodable,Identifiable {let code:String;let text:String;let app:String?;var id:String{code+(app ?? "")+text}}
struct AppRoutingStatus:Decodable {
    let apps:[AppRoutingTool];let environments:[AppRoutingEnvironment];let clients:[AppRoutingClient]
    let client:String?;let clientTitle:String?;let clientError:String?;let script:String?
    let routes:[AppRoutingRoute];let runtime:AppRoutingRuntime?;let warnings:[AppRoutingWarning];let covered:Bool
    func route(_ app:String)->AppRoutingRoute? {routes.first{$0.app==app}}
    func label(_ env:String)->String {environments.first{$0.environment==env}?.label ?? env}
    /// Tools whose traffic currently leaves through this environment.
    func tools(for env:String)->[String] {routes.filter{$0.env==env}.compactMap{r in apps.first{$0.id==r.app}?.title}}
}
struct AppRoutingPlan:Decodable,Identifiable {
    let id:String;let clientTitle:String?;let script:String?;let mode:String?;let requiresClientRestart:Bool?
    let before:[String]?;let after:[String]?;let rules:[String]?;let message:String?;let changes:[AppRoutingChange]?
}
struct AppRoutingChange:Decodable,Identifiable {let path:String;let kind:String;let action:String;var id:String{path}}

extension Controller {
    func refreshAppRoutingInBackground(force:Bool=false) {
        guard !appRoutingReading,!busy else{return}
        if !force,let last=appRoutingReadAt,Date().timeIntervalSince(last)>=0,Date().timeIntervalSince(last)<30 {return}
        appRoutingReading=true
        let args=["desktop","app-routing-status"]+(appRoutingClient.isEmpty ? []:[#"{"client":"\#(appRoutingClient)"}"#])
        readInBackground(args) {json in
            self.appRoutingReading=false
            guard let json,!self.busy else{return}
            self.consumeAppRouting("app-routing-status",json)
        }
        refreshToolExitsInBackground()
    }
    func consumeAppRouting(_ action:String,_ json:String) {
        guard let data=json.data(using:.utf8) else{return}
        switch action {
        case "app-routing-status":
            guard let s=try? JSONDecoder().decode(AppRoutingStatus.self,from:data) else{return}
            appRoutingReadAt=Date()
            if appRouting==nil || appRoutingDraft.isEmpty || appRoutingDraftMatches(appRouting) {appRoutingDraft=Dictionary(uniqueKeysWithValues:s.apps.map{($0.id,s.route($0.id)?.env ?? "")})}
            appRouting=s
            // The "written, reload Clash" note describes the moment after a write; once Clash reports the rules live it is no longer true.
            if s.runtime?.loaded==true {appRoutingMessage=""}
        case "app-routing-plan":
            if let p=try? JSONDecoder().decode(AppRoutingPlan.self,from:data) {appRoutingPlan=p;appRoutingSheet=true;appRoutingMessage=""}
            // No change to write: say so plainly, never as "written, reload Clash".
            else if let v=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] {appRoutingMessage="";appRoutingNotice=v["message"] as? String ?? "";appRoutingReadAt=nil;refreshAppRoutingInBackground(force:true)}
        case "app-routing-apply":
            let v=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any]
            appRoutingPlan=nil
            appRoutingMessage=v?["reload"] as? String ?? ""
            appRoutingReadAt=nil;refreshAppRoutingInBackground(force:true)
        default:break
        }
    }
    func appRoutingDraftMatches(_ s:AppRoutingStatus?)->Bool {
        guard let s else{return false}
        return s.apps.allSatisfy{(appRoutingDraft[$0.id] ?? "")==(s.route($0.id)?.env ?? "")}
    }
    func previewAppRouting() {
        var apps:[String:String]=[:];for (k,v) in appRoutingDraft {apps[k]=v}
        var input:[String:Any]=["apps":apps];if let c=appRouting?.client {input["client"]=c}
        guard let data=try? JSONSerialization.data(withJSONObject:input,options:[.sortedKeys]),let text=String(data:data,encoding:.utf8) else{return}
        appRoutingMessage="";appRoutingNotice="";run(["desktop","app-routing-plan",text])
    }
}

struct AppRoutingPanel:View {
    @EnvironmentObject var m:Controller
    private func explain(_ icon:String,_ title:String,_ detail:String)->some View {
        HStack(alignment:.top,spacing:10) {
            Image(systemName:icon).font(.callout).foregroundStyle(.secondary).frame(width:22)
            VStack(alignment:.leading,spacing:2) {Text(title).font(.callout);Text(detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)}
            Spacer(minLength:0)
        }
    }
    var body:some View {
        VStack(alignment:.leading,spacing:CareMetrics.pageSpacing) {
            if let s=m.appRouting {
                summary(s)
                ToolExitsGroup().environmentObject(m)
                tools(s)
                clash(s)
            } else {
                ToolExitsGroup().environmentObject(m)
                CareGroup(title:"状态") {CareRow("其他 AI 工具",m.appRoutingReading ? "正在读取…":"尚未读取") {Button("读取"){m.refreshAppRoutingInBackground(force:true)}.disabled(m.busy || m.appRoutingReading)}}
            }
            CareGroup(title:"它怎么工作") {
                VStack(alignment:.leading,spacing:12) {
                    explain("app.badge.checkmark","按程序识别，不管从哪里打开","Cindy、T3 Code、终端或程序坞打开的 Codex 与 Antigravity，都由日常 Clash 按 App 位置认出来，转给所选出口。")
                    explain("person.2.slash","专用出口和 Claude 分开","专用出口有自己的节点和检查，不是 Claude 环境：不会出现在侧边栏，Cindy 和 T3 不会跟过去，也不能用来打开 Claude。也可以直接沿用某个 Claude 环境的出口。")
                    explain("lock.shield","出口照常检查，出问题就断网","走的是所选出口的固定节点，国家和链路照常检查。出口停止或检查不通过时，这些工具连不上，不会改走你的真实网络。它们的 UDP（QUIC）一律拒绝，会自动退回 TCP。")
                    explain("exclamationmark.triangle","依赖日常 Clash","日常 Clash 的 TUN 关闭、不是“规则”模式，或切换到别的订阅时，规则不会生效，这些工具会直接用你的真实网络。这里会提示，但无法阻止。")
                    explain("terminal","只管工具本身","工具运行的命令（git、npm、curl 等）不在 App 里，仍按你平时的规则走。账号和资料不随环境隔离，这里只固定出口。")
                }.padding(CareMetrics.rowInset)
            }
        }
        .onAppear {m.refreshAppRoutingInBackground()}
        .sheet(isPresented:$m.appRoutingSheet) {sheet}
    }
    @ViewBuilder func summary(_ s:AppRoutingStatus)->some View {
        if !m.appRoutingNotice.isEmpty {CareBanner(m.appRoutingNotice,tone:.neutral)}
        if !m.appRoutingMessage.isEmpty {
            CareBanner("规则已写入，还需要重新加载 Clash",detail:m.appRoutingMessage+"。CC Care 不会替你重载。",tone:.active)
        }
        if s.client==nil {
            CareBanner(s.clientError ?? "请先选择日常 Clash 客户端",detail:"检测到多个或未确认的 Clash 客户端。请在下方“日常 Clash”里选择你正在使用的客户端，再预览和写入规则。",tone:.attention)
        } else if s.routes.isEmpty {
            CareBanner("还没有接管任何工具",detail:"在下面为工具选择一个环境，预览后写入规则。",tone:.neutral)
        } else if s.covered {
            CareBanner("已接管："+s.routes.compactMap{r in s.apps.first{$0.id==r.app}?.title}.joined(separator:"、"),detail:"从任何地方打开都会走所选环境的出口。",tone:.good)
        }
        ForEach(s.warnings) {w in CareBanner(w.text,tone:["guard-stopped","env-missing","hook-invalid"].contains(w.code) ? .danger:.attention)}
    }
    func tools(_ s:AppRoutingStatus)->some View {
        let eligible=s.environments.filter{$0.eligible}
        let exits=eligible.filter{$0.isToolExit},reused=eligible.filter{!$0.isToolExit}
        return CareGroup(title:"工具和出口",detail:"每个工具选一个出口；不需要的选“不接管”") {
            ForEach(Array(s.apps.enumerated()),id:\.element.id) {index,tool in
                if index>0 {CareDivider()}
                CareRow(tool.title,toolLine(s,tool),tone:tool.installed ? nil:.secondary) {
                    Picker("",selection:Binding(get:{m.appRoutingDraft[tool.id] ?? ""},set:{m.appRoutingDraft[tool.id]=$0})) {
                        Text("不接管").tag("")
                        if !exits.isEmpty {Divider();ForEach(exits) {e in Text(e.choiceTitle).tag(e.environment)}}
                        if !reused.isEmpty {Divider();ForEach(reused) {e in Text(e.choiceTitle).tag(e.environment)}}
                        // Keep a saved but no longer eligible binding visible instead of silently dropping it.
                        if let r=s.route(tool.id),!eligible.contains(where:{$0.environment==r.env}) {Text(s.label(r.env)+"（不可用）").tag(r.env)}
                    }.labelsHidden().frame(width:240).disabled(!tool.installed || m.busy)
                }
            }
            CareDivider()
            HStack(spacing:8) {
                if s.client==nil {CareText(s.clientError ?? "请先在下方选择日常 Clash 客户端")}
                else if eligible.isEmpty {CareText("还没有可选的出口：先在上面新建一个专用出口。")}
                Spacer(minLength:8)
                if !s.routes.isEmpty {
                    Button("恢复默认…"){for t in s.apps {m.appRoutingDraft[t.id]=""};m.previewAppRouting()}.buttonStyle(.careQuiet).disabled(m.busy || s.client==nil).help("全部不接管：移除 CC Care 写入的规则，Codex 和 Antigravity 回到日常 Clash 的默认代理")
                }
                Button("刷新"){m.refreshAppRoutingInBackground(force:true)}.buttonStyle(.careQuiet).disabled(m.busy || m.appRoutingReading)
                Button("预览修改…"){m.previewAppRouting()}.buttonStyle(.carePrimary).disabled(m.busy || m.appRoutingDraftMatches(s) || s.client==nil)
            }.controlSize(.small).padding(CareMetrics.rowInset)
        }
    }
    func toolLine(_ s:AppRoutingStatus,_ tool:AppRoutingTool)->String {
        guard tool.installed else {return "没有安装在“应用程序”文件夹里"}
        guard let r=s.route(tool.id) else {return "未接管"+(tool.version.map{"（版本 "+$0+"）"} ?? "")}
        let e=s.environments.first{$0.environment==r.env}
        let state=e?.guardState=="running" ? "运行中":e==nil ? "出口不存在，暂时无法联网":"已停止，暂时无法联网"
        return (e?.isToolExit==true ? "走专用出口“":"沿用 Claude 环境“")+s.label(r.env)+"” · "+state
    }
    func clash(_ s:AppRoutingStatus)->some View {
        CareGroup(title:"日常 Clash",detail:"规则写在当前订阅的扩展里，原有内容保留") {
            if s.clients.count>1 {
                CareRow("客户端",s.client==nil ? (s.clientError ?? "请先选择要写入规则的客户端"):"规则写给这个客户端",tone:s.client==nil ? CareTone.attention.color:nil) {
                    Picker("",selection:Binding(get:{m.appRoutingClient.isEmpty ? (s.client ?? ""):m.appRoutingClient},set:{guard !$0.isEmpty else{return};m.appRoutingClient=$0;m.refreshAppRoutingInBackground(force:true)})) {
                        if s.client==nil && m.appRoutingClient.isEmpty {Text("请选择客户端").tag("")}
                        ForEach(s.clients) {c in Text(c.title+(c.live ? "（运行中）":"")).tag(c.id)}
                    }.labelsHidden().frame(width:180).disabled(m.busy)
                }
            } else {
                CareRow("客户端",s.clientTitle ?? (s.clientError ?? "没有找到 Clash Verge 或 Clash Party"))
            }
            if let r=s.runtime {
                CareDivider()
                CareRow("TUN",r.tun==true ? "已打开":r.tun==false ? "未打开，工具会直接用真实网络":"无法确认",tone:r.tun==false ? CareTone.attention.color:nil)
                CareDivider()
                CareRow("模式与进程识别",(r.mode=="rule" ? "规则模式":"不是规则模式（"+(r.mode ?? "未知")+"）")+" · 进程识别 "+(r.findProcessMode ?? "未知"),tone:r.mode=="rule" && r.findProcessMode != "off" ? nil:CareTone.attention.color)
                if !s.routes.isEmpty {
                    CareDivider()
                    CareRow("规则",r.loaded==true ? "已在 Clash 中生效":r.loaded==false ? "已写入，等待重新加载订阅":"无法确认",tone:r.loaded==true ? nil:CareTone.attention.color)
                }
            }
            if let script=s.script {
                CareDivider()
                CareRow("扩展文件",(script as NSString).lastPathComponent,help:script)
            }
        }
    }
    var sheet:some View {
        let p=m.appRoutingPlan
        return CareSheet(title:"写入其他 AI 工具的出口规则",lead:p?.message ?? "",width:540) {
            if let p {
                VStack(alignment:.leading,spacing:10) {
                    CareRow("现在",(p.before ?? []).isEmpty ? "未接管":(p.before ?? []).joined(separator:"，"))
                    CareRow("改成",(p.after ?? []).isEmpty ? "全部不接管":(p.after ?? []).joined(separator:"，"))
                    if let rules=p.rules,!rules.isEmpty {
                        Text("加在规则最前面").font(.callout.weight(.medium))
                        ScrollView {Text(rules.joined(separator:"\n")).font(.caption.monospaced()).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading)}.frame(maxHeight:110)
                    }
                    ForEach(p.changes ?? []) {c in Text((c.action=="create" ? "新建 ":"修改 ")+(c.path as NSString).lastPathComponent).font(.caption).foregroundStyle(.secondary)}
                    if p.requiresClientRestart==true {CareBanner("请先从菜单栏完全退出 "+(p.clientTitle ?? "Clash"),detail:"第一次需要为当前订阅新建扩展。只关窗口不算退出；写入后重新打开它。日常网络在退出期间会断开。")}
                    CareBanner("确认后会发生什么",detail:"只写入 CC Care 自己的一段规则，扩展里的其他内容保留，修改前自动备份。不会重载 Clash、不会启动或停止保护。写入后需要你在 "+(p.clientTitle ?? "Clash")+" 里重新加载订阅才会生效。",tone:.active)
                }
            }
        } footer: {
            Button("取消"){m.appRoutingSheet=false;m.appRoutingPlan=nil}.buttonStyle(.careQuiet).keyboardShortcut(.cancelAction)
            Spacer()
            if let p {Button("写入规则"){m.appRoutingSheet=false;m.run(["desktop","app-routing-apply",p.id])}.buttonStyle(.carePrimary).disabled(m.busy)}
        }
    }
}
