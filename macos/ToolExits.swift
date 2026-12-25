import SwiftUI

// Tool exits (runtime/tool-exits.cjs): a fixed exit for Codex / Antigravity that is not a
// Claude environment. It has its own node, private engine and exit check, never becomes the
// environment Cindy follows, and cannot open Claude. Managed only on the 其他 AI 工具 page.

struct ToolExit:Decodable,Identifiable {
    let exit:String;let label:String;let configured:Bool?;let country:String?;let node:String?;let transit:String?
    let interfaceName:String?;let service:String?;let state:String;let reason:String?
    var id:String{exit}
    var running:Bool {service=="running" || service=="loaded"}
}
struct ToolExitList:Decodable {let exits:[ToolExit]}
struct ToolExitNode:Decodable,Identifiable,Hashable {
    let name:String;let type:String?;let supported:Bool;let reason:String?;let requiresEndpointResolution:Bool?
    var id:String{name}
}
struct ToolExitSource:Decodable,Identifiable {
    let group:String;let client:String;let name:String;let file:String;let hash:String;let nodes:[ToolExitNode];let unavailable:Bool;let reason:String?
    var id:String{file}
}
struct ToolExitSources:Decodable {let sources:[ToolExitSource];let interfaces:[String];let engine:Bool}
struct ToolExitPlan:Decodable,Identifiable {
    let id:String;let exit:String;let label:String?;let node:String?;let interfaceName:String?;let changes:[String]?;let create:Bool?
}
/// What the editor sheet is doing: creating a new exit or changing one exit's node.
struct ToolExitEditing:Identifiable,Equatable {let exit:String?;let label:String;var id:String{exit ?? "new"}}

extension Controller {
    func refreshToolExitsInBackground() {
        readInBackground(["desktop","tool-exit-list"],timeout:20) {json in
            guard let json,let data=json.data(using:.utf8),let list=try? JSONDecoder().decode(ToolExitList.self,from:data) else{return}
            self.toolExits=list.exits
        }
    }
    func openToolExitEditor(_ editing:ToolExitEditing) {
        toolExitPlan=nil;toolExitSources=nil;toolExitError="";toolExitEditing=editing
        readInBackground(["desktop","tool-exit-sources"],timeout:30) {json in
            guard let json,let data=json.data(using:.utf8),let s=try? JSONDecoder().decode(ToolExitSources.self,from:data) else {self.toolExitSourcesError="无法读取节点来源。请确认已安装 Clash Verge / Clash Party，或在某个环境里添加过订阅。";return}
            self.toolExitSourcesError="";self.toolExitSources=s
        }
    }
    /// Cancelling the confirmation of a brand-new exit removes its empty record.
    func cancelToolExitEditor() {
        if let p=toolExitPlan,p.create==true {run(["desktop","tool-exit-discard",p.exit])}
        toolExitPlan=nil;toolExitEditing=nil
    }
    func consumeToolExit(_ action:String,_ json:String) {
        guard let data=json.data(using:.utf8) else{return}
        switch action {
        case "tool-exit-plan":toolExitPlan=try? JSONDecoder().decode(ToolExitPlan.self,from:data)
        case "tool-exit-apply":toolExitPlan=nil;toolExitEditing=nil;toolExitMessage="专用出口已保存并通过出口检查。"
        case "tool-exit-start":toolExitMessage="专用出口已启动并通过出口检查。"
        case "tool-exit-stop":toolExitMessage="专用出口已停止。用它的工具现在无法联网，直到重新启动或改用别的出口。"
        case "tool-exit-remove":toolExitMessage="专用出口已删除。"
        default:break
        }
        refreshToolExitsInBackground();appRoutingReadAt=nil;refreshAppRoutingInBackground(force:true)
    }
    func toolExitStateText(_ e:ToolExit)->String {
        switch e.state {
        case "draft":return "还没有选择节点"
        case "ready":return "运行中，出口检查通过"
        case "stopped":return "已停止"
        case "blocked":return "已拦截："+(e.reason ?? "出口检查没有通过")
        case "invalid":return e.reason ?? "记录无法读取"
        case "unknown":return "状态无法确认"
        default:return e.running ? "正在检查出口…":"已停止"
        }
    }
}

/// The exits group at the top of the 其他 AI 工具 page.
struct ToolExitsGroup:View {
    @EnvironmentObject var m:Controller
    var body:some View {
        CareGroup(title:"专用出口",detail:"只给其他工具用，和 Claude 环境互不影响") {
            if !m.toolExitError.isEmpty && m.toolExitEditing==nil {CareBanner(m.toolExitError,tone:.danger).padding(.horizontal,CareMetrics.rowInset).padding(.top,8)}
            if !m.toolExitMessage.isEmpty {
                CareText(m.toolExitMessage).padding(.horizontal,CareMetrics.rowInset).padding(.top,8)
            }
            ForEach(Array(m.toolExits.enumerated()),id:\.element.id) {index,e in
                if index>0 || !m.toolExitMessage.isEmpty {CareDivider()}
                row(e)
            }
            if m.toolExits.isEmpty {
                CareRow("还没有专用出口","想让 Codex 或 Antigravity 用和 Claude 不同的 IP，就新建一个")
            }
            CareDivider()
            HStack {
                Spacer()
                Button("新建专用出口…"){m.toolExitMessage="";m.openToolExitEditor(ToolExitEditing(exit:nil,label:""))}.buttonStyle(.carePrimary).disabled(m.busy)
            }.controlSize(.small).padding(CareMetrics.rowInset)
        }
        .onAppear {m.refreshToolExitsInBackground()}
        .sheet(item:$m.toolExitEditing) {editing in ToolExitEditor(editing:editing).environmentObject(m)}
    }
    func row(_ e:ToolExit)->some View {
        let detail=[e.country.map{countryTitle($0)},e.transit.map{$0+" → "},e.node].compactMap{$0}.joined(separator:" · ")
        let tone:Color?=e.state=="ready" ? nil:["blocked","invalid","unknown"].contains(e.state) ? CareTone.attention.color:.secondary
        return CareRow(e.label,(detail.isEmpty ? "":detail+" · ")+m.toolExitStateText(e),tone:tone) {
            HStack(spacing:6) {
                if e.configured==true {
                    if e.running {Button("停止…"){m.request(["desktop","tool-exit-stop",e.exit])}}
                    else {Button("启动"){m.toolExitMessage="";m.run(["desktop","tool-exit-start",e.exit])}}
                }
                Menu("更多") {
                    Button(e.configured==true ? "更换节点…":"选择节点…"){m.toolExitMessage="";m.openToolExitEditor(ToolExitEditing(exit:e.exit,label:e.label))}.disabled(e.running)
                    Divider()
                    Button("删除…",role:.destructive){m.request(["desktop",e.configured==true ? "tool-exit-remove":"tool-exit-discard",e.exit])}.disabled(e.running)
                }.menuStyle(.borderlessButton).fixedSize()
            }.disabled(m.busy)
        }.help(e.running ? "更换节点或删除前，请先停止":"")
    }
}

func countryTitle(_ code:String)->String {
    ["US":"美国","JP":"日本","SG":"新加坡","HK":"中国香港","TW":"中国台湾","CA":"加拿大","GB":"英国","DE":"德国","KR":"韩国","AU":"澳大利亚"][code] ?? code
}

/// Pick a node for a tool exit, preview, then save and start it.
struct ToolExitEditor:View {
    @EnvironmentObject var m:Controller
    let editing:ToolExitEditing
    @State private var label=""
    @State private var sourceFile=""
    @State private var node=""
    @State private var country=""
    @State private var interface=""
    @State private var allowDNS=true
    private var sources:[ToolExitSource] {m.toolExitSources?.sources.filter{!$0.unavailable} ?? []}
    private var source:ToolExitSource? {sources.first{$0.file==sourceFile}}
    private var selected:ToolExitNode? {source?.nodes.first{$0.name==node}}
    private let countries=["US","JP","SG","HK","TW","CA","GB","DE","KR","AU"]
    var body:some View {
        if let plan=m.toolExitPlan,plan.exit==editing.exit || (editing.exit==nil && plan.create==true) {confirm(plan)} else {form}
    }
    var form:some View {
        CareSheet(title:editing.exit==nil ? "新建专用出口":"为“"+editing.label+"”选择节点",lead:"只给 Codex、Antigravity 这类工具用。不会创建 Claude 环境，不影响 Cindy 和正在用的 Claude。",width:560) {
            VStack(alignment:.leading,spacing:12) {
                if !m.toolExitError.isEmpty && !m.busy {CareBanner(m.toolExitError,tone:.danger)}
                if editing.exit==nil {
                    LabeledContent("名称") {TextField("例如：Codex 日本",text:$label).textFieldStyle(.roundedBorder)}
                }
                if let s=m.toolExitSources {
                    if !s.engine {CareBanner("安装包缺少专用引擎，无法新建出口",tone:.danger)}
                    LabeledContent("节点来源") {
                        Picker("",selection:$sourceFile) {
                            Text("请选择").tag("")
                            ForEach(sources) {src in Text(src.group+" · "+src.name+"（\(src.nodes.filter{$0.supported}.count) 个可用）").tag(src.file)}
                        }.labelsHidden().frame(width:320,alignment:.leading)
                    }
                    LabeledContent("节点") {
                        Picker("",selection:$node) {
                            Text("请选择").tag("")
                            ForEach(source?.nodes.filter{$0.supported} ?? []) {n in Text(n.name).tag(n.name)}
                        }.labelsHidden().frame(width:320,alignment:.leading).disabled(source==nil)
                    }
                    LabeledContent("出口国家") {
                        Picker("",selection:$country) {
                            Text("请选择").tag("")
                            ForEach(countries,id:\.self) {code in Text(countryTitle(code)).tag(code)}
                        }.labelsHidden().frame(width:320,alignment:.leading)
                    }
                    LabeledContent("出口网卡") {
                        Picker("",selection:$interface) {ForEach(s.interfaces,id:\.self) {i in Text(i).tag(i)}}.labelsHidden().frame(width:320,alignment:.leading).frame(width:320,alignment:.leading)
                    }
                    if selected?.requiresEndpointResolution==true {
                        Toggle("允许通过加密 DNS 查询这个节点的服务器地址（域名节点需要；不使用系统 DNS）",isOn:$allowDNS).font(.callout)
                    }
                    CareText("出口国家不符、链路异常或节点断开时，用这个出口的工具会直接断网，不会改走你的真实网络。")
                } else if !m.toolExitSourcesError.isEmpty {
                    CareBanner(m.toolExitSourcesError,tone:.attention)
                } else {
                    HStack(spacing:8) {ProgressView().controlSize(.small);CareText("正在读取节点来源…")}
                }
            }
        } footer: {
            Button("取消"){m.cancelToolExitEditor()}.buttonStyle(.careQuiet).keyboardShortcut(.cancelAction)
            Spacer()
            Button("预览…"){preview()}.buttonStyle(.carePrimary).disabled(m.busy || !ready)
        }
        .onChange(of:node) {_,name in if country.isEmpty,let hint=Controller.countryHint(name) {country=hint}}
        .onChange(of:m.toolExitSources?.interfaces ?? []) {_,list in pickInterface(list)}
        .onAppear {pickInterface(m.toolExitSources?.interfaces ?? [])}
    }
    func pickInterface(_ list:[String]) {if interface.isEmpty || !list.contains(interface) {interface=list.contains("en0") ? "en0":(list.first ?? "")}}
    var ready:Bool {
        (editing.exit != nil || !label.trimmingCharacters(in:.whitespaces).isEmpty) && source != nil && selected?.supported==true && !country.isEmpty && !interface.isEmpty && (selected?.requiresEndpointResolution != true || allowDNS) && m.toolExitSources?.engine==true
    }
    func preview() {
        guard let source else{return}
        var input:[String:Any]=["source":source.file,"sourceHash":source.hash,"sourceClient":source.client,"sourceLabel":source.name,"node":node,"country":country,"interfaceName":interface,"acknowledgeEndpointDNS":allowDNS]
        if let exit=editing.exit {input["exit"]=exit} else {input["label"]=label.trimmingCharacters(in:.whitespaces)}
        guard let data=try? JSONSerialization.data(withJSONObject:input,options:[.sortedKeys]),let text=String(data:data,encoding:.utf8) else{return}
        m.run(["desktop","tool-exit-plan",text])
    }
    func confirm(_ p:ToolExitPlan)->some View {
        CareSheet(title:"保存并启动“"+(p.label ?? editing.label)+"”",lead:"确认后保存节点、写入这个出口的后台服务并启动，再等待出口检查通过（通常半分钟内）。",width:560) {
            VStack(alignment:.leading,spacing:8) {
                if !m.toolExitError.isEmpty && !m.busy {CareBanner(m.toolExitError,tone:.danger)}
                if m.busy {HStack(spacing:8) {ProgressView().controlSize(.small);CareText("正在保存并等待出口检查…")}}
                CareRow("节点",p.node ?? node)
                CareRow("出口国家",countryTitle(country))
                CareRow("出口网卡",p.interfaceName ?? interface)
                if let changes=p.changes,!changes.isEmpty {CareText(changes.joined(separator:" · "))}
                CareBanner("确认后会发生什么",detail:"只为这个出口启动一条独立通道。不会创建 Claude 环境，不会改变 Cindy 跟随的环境，不修改日常 Clash 和系统网络。要让工具用它，再到下面“工具和出口”里选择。",tone:.active)
            }
        } footer: {
            Button("取消"){m.cancelToolExitEditor()}.buttonStyle(.careQuiet).keyboardShortcut(.cancelAction)
            Spacer()
            Button("保存并启动"){m.run(["desktop","tool-exit-apply",#"{"exit":"\#(p.exit)","id":"\#(p.id)"}"#])}.buttonStyle(.carePrimary).disabled(m.busy)
        }
    }
}
