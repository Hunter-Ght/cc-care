import SwiftUI

struct ClaudeSubscription:Decodable,Identifiable {
    let id:String;let environment:String;let name:String
    let file:String?;let hash:String?;let nodes:[PrivateNodeChoice]?;let count:Int?;let supportedCount:Int?;let updatedAt:Double?;let autoRefreshHours:Int?;let unavailable:Bool?;let changed:Bool?
    var readable:Bool {unavailable != true && file != nil && hash != nil && nodes != nil}
}
private struct SubscriptionInventory:Decodable {let environment:String;let subscriptions:[ClaudeSubscription]}

@MainActor extension Controller {
    func readSubscriptions() {
        let args=["desktop","subscription-list",env]
        if busy {if !queue.contains(args) {queue.append(args)}} else {run(args)}
    }
    func addSubscription(name:String,url:String,acknowledgeDirect:Bool,allowLocal:Bool,forTransit:Bool=false) {
        guard !busy,acknowledgeDirect,!name.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty,!url.isEmpty else {subscriptionNotice="填写名称和订阅链接，并确认下载方式后继续。";return}
        let value:[String:Any]=["env":env,"name":name.trimmingCharacters(in:.whitespacesAndNewlines),"url":url.trimmingCharacters(in:.whitespacesAndNewlines),"acknowledgeDirect":acknowledgeDirect,"allowLocal":allowLocal]
        guard let bytes=try? JSONSerialization.data(withJSONObject:value),let text=String(data:bytes,encoding:.utf8) else{return}
        subscriptionAddingForTransit=forTransit
        subscriptionNotice="正在读取订阅；当前专用连接保持原设置。"
        // URL is transient stdin: never argv, UserDefaults, transcript or lastArgs.
        run(["desktop","subscription-add",env],input:text)
    }
    func updateSubscription(_ id:String) {
        guard !busy,subscriptionSources.contains(where:{$0.id==id && $0.environment==env}) else{return}
        guard let bytes=try? JSONSerialization.data(withJSONObject:["env":env,"id":id]),let text=String(data:bytes,encoding:.utf8) else{return}
        subscriptionNotice="正在更新节点列表；不会切换正在使用的节点。"
        run(["desktop","subscription-update",env],input:text)
    }
    func selectSubscription(_ id:String,readInfo:Bool=true) {
        guard let source=subscriptionSources.first(where:{$0.id==id && $0.environment==env && $0.readable}),let file=source.file,let hash=source.hash,let nodes=source.nodes else{return}
        let same=connectionDraft.file==file
        chooseNodeImportKind(.subscription)
        connectionDraft.file=file;connectionDraft.hash=hash;connectionDraft.label=source.name;connectionDraft.client="subscription";connectionNodes=nodes
        if !same {node="";connectionDraft.mlkem=false;connectionDraft.verifyTLS=nil}
        if !node.isEmpty && nodes.filter({$0.name==node && $0.selectable}).count != 1 {node="";connectionNotice="原节点不在这份列表中或暂不支持，请明确选择；不会自动换节点。"}
        connectionSelectionEdited();connectionReadContext=nodeImportContext
        if readInfo {run(["desktop","private-engine-info"])}
    }
    func consumeSubscriptionResult(_ args:[String],_ text:String) {
        guard args.first=="desktop",args.count==3,args[2]==env,let bytes=text.data(using:.utf8) else{return}
        if args[1]=="subscription-list" {
            guard let value=try? JSONDecoder().decode(SubscriptionInventory.self,from:bytes),value.environment==env else{return}
            subscriptionSources=value.subscriptions;subscriptionsLoaded=true;return
        }
        guard ["subscription-add","subscription-update"].contains(args[1]),let value=try? JSONDecoder().decode(ClaudeSubscription.self,from:bytes),value.environment==env else{return}
        subscriptionSources.removeAll{$0.id==value.id};subscriptionSources.append(value);subscriptionsLoaded=true
        if let file=value.file,let hash=value.hash {observedImportSourceHashes[file]=hash}
        if value.file==connectionBaseline.file || value.file==connectionDraft.file {privateEngineReview=nil;privateRefreshPlan=nil;privateRefreshPlanInputs=""}
        if value.file==connectionDraft.file && value.hash != connectionDraft.hash {privateConnectionPlan=nil;privateConnectionPlanInputs=""}
        if args[1]=="subscription-add" {
            subscriptionImportSerial+=1
            // A running/saved environment is never retargeted by adding a source.
            if subscriptionAddingForTransit {selectTransitSubscription(value.id);subscriptionAddingForTransit=false}
            else if !configured && !sharedSetupRequested && nodeImportKind == .subscription {selectSubscription(value.id,readInfo:false);queue.append(["desktop","private-engine-info"])}
            subscriptionNotice="订阅已保存，共 \(value.count ?? 0) 个节点，\(value.supportedCount ?? 0) 个当前可用。选择这份列表后，再选 Claude 使用的具体节点。"
        } else {
            subscriptionNotice=value.changed==true ? "节点列表已更新。当前连接仍使用原副本；要更新原节点，请查看来源更新并预览。":"订阅读取完成，节点列表没有变化。当前连接和检查期限没有更换。"
            if dedicatedEngine && connectionBaseline.file==value.file {queue.append(["desktop","private-engine-review",env])}
        }
        if value.supportedCount == 0 {
            let reason=value.nodes?.compactMap(\.reason).first ?? "请查看列表中的不支持原因。"
            subscriptionNotice="订阅已下载，但没有可选节点；没有替换当前连接。"+reason
        }
    }
    func subscriptionCommandFailed(_ args:[String]) {
        if args.first=="desktop",["subscription-add","subscription-update","subscription-list"].contains(args.dropFirst().first ?? "") {subscriptionNotice="没有完成。请查看下方具体原因后重试；正在使用的专用节点没有切换。"}
    }
}

struct ClaudeSubscriptionSources:View {
    @EnvironmentObject var m:Controller
    var allowSelection=true
    var forTransit=false
    @State private var adding=false
    var body:some View {
        VStack(alignment:.leading,spacing:CareMetrics.pageSpacing) {
            CareGroup(title:"我的订阅",detail:"更新只刷新列表，不会自动换出口",trailing:{Button("刷新列表"){m.readSubscriptions()}.controlSize(.small).disabled(m.busy)}) {
                if m.subscriptionSources.isEmpty {CareText(m.subscriptionsLoaded ? "还没有添加订阅。粘贴机场的 Clash／Mihomo 订阅链接即可，不需要安装 Clash。":"正在读取订阅…")}
                ForEach(Array(m.subscriptionSources.enumerated()),id:\.element.id){index,source in
                    if index>0 {CareDivider()}
                    CareRow(source.name,(source.updatedAt.map{"\(source.count ?? 0) 个节点 · \(source.supportedCount ?? 0) 个可选 · 更新于 "+Date(timeIntervalSince1970:$0/1000).formatted(date:.abbreviated,time:.shortened)} ?? "缓存需要重新读取；重新添加原订阅可以保留现有节点连接。")+((source.autoRefreshHours ?? 0)>0 ? " · 每 \(source.autoRefreshHours ?? 0) 小时定时检查":""),tone:source.readable && source.supportedCount != 0 ? nil:.orange) {
                        HStack(spacing:6) {
                            if allowSelection && source.readable {Button((forTransit ? m.transitFile:m.connectionDraft.file)==source.file ? "重新载入这份节点列表":"使用这份订阅选择节点"){if forTransit {m.selectTransitSubscription(source.id)}else{m.selectSubscription(source.id)}}}
                            if source.readable {
                                Image(systemName:"clock").foregroundStyle(.secondary).accessibilityHidden(true)
                                CareSegmented(title:"定时检查",options:[(0,"关"),(6,"6 小时"),(12,"12 小时"),(24,"24 小时")],selected:source.autoRefreshHours ?? 0,width:240) {m.setSubscriptionAutoRefresh(source.id,hours:$0)}
                                    .help("定时只读更新订阅候选列表，绝不自动切换正在使用的出口")
                            }
                            Button("更新订阅",systemImage:"arrow.clockwise"){m.updateSubscription(source.id)}
                        }.disabled(m.busy)
                    }
                    if source.supportedCount == 0 {CareText("这份订阅没有可选节点，当前连接没有更换。"+(source.nodes?.compactMap(\.reason).first ?? "请检查节点协议和传输设置。"),tone:.orange)}
                }
                CareDivider()
                DisclosureGroup(isExpanded:$adding) {SubscriptionAddForm(forTransit:forTransit).environmentObject(m).padding(.top,10)} label:{Text("添加订阅链接").font(.callout).foregroundStyle(.secondary)}
                    .padding(.horizontal,CareMetrics.rowInset).padding(.vertical,9)
                CareDivider()
                CareMore("支持哪些节点？") {Text("支持常用 VLESS、现代 VMess、AnyTLS、Trojan、Shadowsocks、Hysteria2 和 TUIC v5，以及已适配的 WebSocket、Early Data 和 TLS gRPC。域名节点需在预览时确认解析并固定 IPv4；IPv6、XHTTP、端口跳跃和链式前置暂不支持。列表会说明具体原因。CC Care 不采用订阅里的系统代理、TUN、DNS、分流规则或脚本。").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)}
            }
            if !m.subscriptionNotice.isEmpty {CareBanner(m.subscriptionNotice,tone:.neutral)}
        }
        .onAppear {adding=m.subscriptionSources.isEmpty;m.readSubscriptions()}
        .onChange(of:m.subscriptionImportSerial){_,_ in adding=false}
        .onChange(of:m.env){_,_ in adding=true;m.readSubscriptions()}
    }
}

// MARK: - Manual static proxy nodes (SOCKS5 / HTTP, e.g. IPRoyal ISP IP:port:user:pass)

struct ManualStaticProxy:Decodable,Identifiable {
    let id:String;let environment:String;let name:String
    let type:String?;let server:String?;let port:Int?;let hasAuth:Bool?;let createdAt:Double?
    let file:String?;let hash:String?;let nodes:[PrivateNodeChoice]?;let unavailable:Bool?
    var readable:Bool {unavailable != true && file != nil && hash != nil && nodes != nil && !(nodes?.isEmpty ?? true)}
    var summaryDetail:String {
        guard readable else {return "记录异常，请删除后重新添加"}
        let proto = type == "http" ? "HTTP" : "SOCKS5"
        if let server,!server.isEmpty,let port,port > 0 {return "\(proto) · \(server):\(port)"}
        return proto
    }
}
private struct ManualNodeInventory:Decodable {let environment:String;let nodes:[ManualStaticProxy]}
private struct ManualNodeRemoval:Decodable {let id:String;let environment:String;let removed:Bool;let file:String?}

enum StaticProxyPreview:Equatable {
    case empty
    case valid(protocolKind:String,server:String,port:Int,hasAuth:Bool,detectedScheme:String?)
    case warning(String)
    case hint(String)
}

/// Non-secret local parser preview for the static proxy sheet.
/// Never stores or returns usernames or passwords.
enum StaticProxyParser {
    private static let airportSchemes:Set<String> = ["vless","vmess","trojan","ss","ssr","hysteria2","hy2","tuic","anytls","ssh"]

    static func preview(_ raw:String,protocolKind:String)->StaticProxyPreview {
        let trimmed=raw.trimmingCharacters(in:.whitespacesAndNewlines)
        guard !trimmed.isEmpty else {return .empty}
        if trimmed.contains("\n") || trimmed.contains("\r") || trimmed.contains(" ") || trimmed.contains("\t") {
            return .warning("请只粘贴单条静态代理，不要包含空格或换行。")
        }
        if let range=trimmed.range(of:"://") {
            let scheme=String(trimmed[..<range.lowerBound]).lowercased()
            if scheme=="https" {
                return .warning("商业 ISP 标注的 HTTP|HTTPS 指 HTTP CONNECT，并非代理端口外层 TLS；请去掉 https:// 或改用 http://／SOCKS5。")
            }
            if airportSchemes.contains(scheme) {
                return .warning("这是节点分享链接，请改用左侧「添加订阅…」或「导入节点文件…」。")
            }
            guard scheme=="socks5" || scheme=="socks5h" || scheme=="http" else {
                return .warning("仅支持 SOCKS5 和 HTTP 静态代理。")
            }
            let normalized = scheme=="socks5h" ? "socks5://"+trimmed[range.upperBound...] : trimmed
            guard let comps=URLComponents(string:normalized),let host=comps.host?.lowercased(),!host.isEmpty,let port=comps.port,(1...65535).contains(port),isValidHost(host) else {
                return .hint("请确认链接包含有效主机与端口号，例如 socks5://账号:密码@IP:端口。")
            }
            if (!comps.path.isEmpty && comps.path != "/") || comps.query != nil {
                return .warning("静态代理链接不应包含路径或额外查询参数，请只保留主机、端口与账号密码。")
            }
            if !(comps.password ?? "").isEmpty && (comps.user ?? "").isEmpty {
                return .warning("代理缺少账号，请核对格式。")
            }
            let proto = scheme=="http" ? "http" : "socks5"
            let hasAuth = !(comps.user ?? "").isEmpty || !(comps.password ?? "").isEmpty
            return .valid(protocolKind:proto,server:host,port:port,hasAuth:hasAuth,detectedScheme:proto)
        }

        let proto = protocolKind=="http" ? "http" : "socks5"
        // 1. host:port:username:password
        let parts=trimmed.split(separator:":",maxSplits:3,omittingEmptySubsequences:false)
        if parts.count==4 {
            let host=String(parts[0]).lowercased(), portStr=String(parts[1]), user=String(parts[2]), pass=String(parts[3])
            if !host.contains("@"),isValidHost(host),let port=parsePort(portStr),!user.isEmpty,!pass.isEmpty {
                return .valid(protocolKind:proto,server:host,port:port,hasAuth:true,detectedScheme:nil)
            }
        }
        // 2. username:password@host:port
        if let at=trimmed.lastIndex(of:"@"),at > trimmed.startIndex {
            let left=String(trimmed[..<at])
            let right=String(trimmed[trimmed.index(after:at)...])
            let hp=right.split(separator:":",omittingEmptySubsequences:false)
            if hp.count==2,let colon=left.firstIndex(of:":"),colon > left.startIndex,left.index(after:colon) < left.endIndex {
                let host=String(hp[0]).lowercased()
                if isValidHost(host),let port=parsePort(String(hp[1])) {
                    return .valid(protocolKind:proto,server:host,port:port,hasAuth:true,detectedScheme:nil)
                }
            }
        }
        // 3. host:port
        let hp=trimmed.split(separator:":",omittingEmptySubsequences:false)
        if hp.count==2 {
            let host=String(hp[0]).lowercased()
            if !host.contains("@"),isValidHost(host),let port=parsePort(String(hp[1])) {
                return .valid(protocolKind:proto,server:host,port:port,hasAuth:false,detectedScheme:nil)
            }
        }
        return .hint("支持格式：IP:端口:账号:密码、账号:密码@IP:端口、socks5://… 或 http://…")
    }

    private static func parsePort(_ s:String)->Int? {
        guard !s.isEmpty,s.count<=5,s.allSatisfy(\.isASCII),s.allSatisfy(\.isNumber),let n=Int(s),(1...65535).contains(n) else {return nil}
        return n
    }

    private static func isValidHost(_ host:String)->Bool {
        if host.contains("/") || host.contains("[") || host.contains("]") || host.hasSuffix(".local") {return false}
        let octets=host.split(separator:".",omittingEmptySubsequences:false)
        if octets.count==4 && octets.allSatisfy({!$0.isEmpty && $0.count<=3 && $0.allSatisfy(\.isNumber) && (Int($0) ?? 999)<=255}) {
            if let first=Int(octets[0]),let second=Int(octets[1]) {
                if first==0 || first==127 || first>=224 {return false}
                if first==169 && second==254 {return false}
                if first==198 && (second==18 || second==19) {return false}
            }
            return true
        }
        guard host.count<=253,host.contains("."),octets.count>=2 else {return false}
        return octets.allSatisfy {label in
            guard !label.isEmpty,label.count<=63,let first=label.first,let last=label.last else {return false}
            guard (first.isASCII && (first.isLetter || first.isNumber)) && (last.isASCII && (last.isLetter || last.isNumber)) else {return false}
            return label.allSatisfy{$0.isASCII && ($0.isLetter || $0.isNumber || $0=="-")}
        }
    }
}

@MainActor extension Controller {
    func readManualNodes() {
        let args=["desktop","private-manual-node-list",env]
        if busy {if !queue.contains(args) {queue.append(args)}} else {run(args)}
    }
    func addManualStaticProxy(raw:String,protocolKind:String="socks5",name:String="",forTransit:Bool=false) {
        let trimmedRaw=raw.trimmingCharacters(in:.whitespacesAndNewlines)
        let trimmedName=name.trimmingCharacters(in:.whitespacesAndNewlines)
        guard !busy,!trimmedRaw.isEmpty else {manualNodeNotice="请先粘贴静态代理地址（例如 IP:端口:账号:密码）。";return}
        let value:[String:Any]=["env":env,"raw":trimmedRaw,"protocol":protocolKind,"name":trimmedName]
        guard let bytes=try? JSONSerialization.data(withJSONObject:value),let text=String(data:bytes,encoding:.utf8) else{return}
        manualNodeAddingForTransit=forTransit
        manualNodeNotice="正在校验并保存静态代理；正在使用的连接保持不变。"
        // Proxy string & password travel only over stdin: never argv, UserDefaults, transcript or lastArgs.
        run(["desktop","private-manual-node-add",env],input:text)
    }
    func removeManualStaticProxy(_ id:String) {
        guard !busy,manualNodes.contains(where:{$0.id==id && $0.environment==env}) else{return}
        guard let bytes=try? JSONSerialization.data(withJSONObject:["env":env,"id":id]),let json=String(data:bytes,encoding:.utf8) else{return}
        manualNodeNotice=""
        run(["desktop","private-manual-node-remove",json])
    }
    func selectManualNode(_ id:String,pickNode:Bool=false,readInfo:Bool=true) {
        guard let source=manualNodes.first(where:{$0.id==id && $0.environment==env && $0.readable}),let file=source.file,let hash=source.hash,let nodes=source.nodes else{return}
        let same=connectionDraft.file==file
        chooseNodeImportKind(.file)
        connectionDraft.file=file;connectionDraft.hash=hash;connectionDraft.label=source.name;connectionDraft.client="file";connectionNodes=nodes
        if !same {node="";connectionDraft.mlkem=false;connectionDraft.verifyTLS=nil}
        if pickNode,let first=nodes.first(where:\.selectable) {selectConnectionNode(first.name)}
        else if !node.isEmpty && nodes.filter({$0.name==node && $0.selectable}).count != 1 {node=""}
        connectionSelectionEdited();connectionReadContext=nodeImportContext
        if readInfo {run(["desktop","private-engine-info"])}
    }
    func selectTransitManualNode(_ id:String,pickNode:Bool=false) {
        guard let source=manualNodes.first(where:{$0.id==id && $0.environment==env && $0.readable}),let file=source.file,let hash=source.hash,let nodes=source.nodes else{return}
        transitImportKind = .file
        useTransitList(CachedNodeSource(name:source.name,file:file,hash:hash,nodes:nodes,reason:nil),client:"file")
        if pickNode,let first=nodes.first(where:\.selectable) {
            if transitPoolMode {toggleTransitPoolNode(first.name)} else {selectTransitNode(first.name)}
        }
    }
    func consumeManualNodeResult(_ args:[String],_ text:String) {
        guard args.first=="desktop",args.count==3,let bytes=text.data(using:.utf8) else{return}
        switch args[1] {
        case "private-manual-node-list":
            guard args[2]==env,let value=try? JSONDecoder().decode(ManualNodeInventory.self,from:bytes),value.environment==env else{return}
            manualNodes=value.nodes;manualNodesLoaded=true
            for item in value.nodes where item.readable {
                if let file=item.file,let hash=item.hash {observedImportSourceHashes[file]=hash}
            }
        case "private-manual-node-add":
            guard args[2]==env,let value=try? JSONDecoder().decode(ManualStaticProxy.self,from:bytes),value.environment==env else{return}
            manualNodes.removeAll{$0.id==value.id};manualNodes.append(value);manualNodesLoaded=true
            if let file=value.file,let hash=value.hash {observedImportSourceHashes[file]=hash}
            lastAddedManualNodeID=value.id
            manualNodeImportSerial+=1
            let forTransit=manualNodeAddingForTransit;manualNodeAddingForTransit=false
            if forTransit {
                selectTransitManualNode(value.id,pickNode:true)
            } else {
                selectManualNode(value.id,pickNode:true,readInfo:false)
                if connectionAdapters.isEmpty {queue.append(["desktop","private-engine-info"])}
            }
            manualNodeNotice="静态代理「\(value.name)」已保存并填入当前草稿；确认出口国家与物理网卡后，预览并保存才会生效。"
        case "private-manual-node-remove":
            guard let value=try? JSONDecoder().decode(ManualNodeRemoval.self,from:bytes),value.environment==env else{return}
            manualNodes.removeAll{$0.id==value.id}
            if let file=value.file {
                observedImportSourceHashes.removeValue(forKey:file)
                if connectionDraft.file==file && connectionBaseline.file != file {
                    connectionDraft.file="";connectionDraft.hash="";connectionDraft.label="";node="";connectionNodes=[];connectionSelectionEdited()
                }
                if transitFile==file {
                    transitFile="";transitHash="";transitLabel="";transitNodes=[]
                    if connectionDraft.transit?.source==file && connectionBaseline.transit?.source != file {
                        connectionDraft.transit=nil;transitNode="";connectionSelectionEdited()
                    }
                }
            }
            manualNodeNotice="已删除静态代理记录；不会影响已保存的其他节点。"
        default:break
        }
    }
    func manualNodeCommandFailed(_ args:[String]) {
        guard args.first=="desktop",["private-manual-node-list","private-manual-node-add","private-manual-node-remove"].contains(args.dropFirst().first ?? "") else{return}
        manualNodeAddingForTransit=false
        manualNodeNotice="没有完成。请查看下方具体原因后重试；正在使用的专用连接没有切换。"
    }
}
