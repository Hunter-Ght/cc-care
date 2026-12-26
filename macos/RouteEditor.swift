import SwiftUI
import AppKit

// One route, one picker. The route bar shows 本机 → [中转] → 最终出口 → Claude;
// the selected hop decides which slot the shared source/node picker edits.
// Browsing a source never changes the draft: only picking a node calls the
// existing select functions, which keep every validation and hash check.
enum RouteSlot:Hashable {case exit, transit}
enum RouteSource:Hashable {case subscription(String), manual(String), client(NodeImportKind), clientFile(NodeImportKind,String), file}

@MainActor extension Controller {
    func focusRouteEditor(_ slot:RouteSlot) -> Bool {
        guard !busy,setupRun==nil else {return false}
        dismissSetupRun()
        if slot == .transit && !transitActive {setTransitEnabled(true)}
        requestedRouteSlot=slot
        return true
    }

    var transitActive:Bool {transitEditingEnabled || connectionDraft.transit != nil}
    func cachedClientSources(_ kind:NodeImportKind,slot:RouteSlot)->[CachedNodeSource] {
        switch slot {
        case .exit:return kind==nodeImportKind ? connectionSources:connectionSourceCache[env+"\u{0}"+kind.rawValue] ?? []
        case .transit:return kind==transitImportKind ? transitSources:transitSourceCache[env+"\u{0}"+kind.rawValue] ?? []
        }
    }
    // Only a hint: names are free text, so the expected country is never changed for the user.
    nonisolated static func countryHint(_ name:String)->String? {
        let table:[(String,[String])]=[("US",["美国","🇺🇸","洛杉矶","圣何塞","硅谷","纽约","西雅图","USA"]),("JP",["日本","🇯🇵","东京","大阪"]),("HK",["香港","🇭🇰"]),("SG",["新加坡","狮城","🇸🇬"]),("TW",["台湾","🇹🇼","台北"]),("KR",["韩国","🇰🇷","首尔"]),("GB",["英国","🇬🇧","伦敦"]),("DE",["德国","🇩🇪","法兰克福"]),("CA",["加拿大","🇨🇦"]),("AU",["澳大利亚","澳洲","🇦🇺"])]
        let words=Set(name.uppercased().split(whereSeparator:{!$0.isLetter}).map(String.init))
        let found=Set(table.filter{entry in entry.1.contains{name.contains($0)} || words.contains(entry.0)}.map(\.0))
        return found.count==1 ? found.first:nil
    }
}

struct ClaudeNodeSelection:View {
    @EnvironmentObject var m:Controller
    @State private var slot:RouteSlot = .exit
    @State private var browse:[RouteSlot:RouteSource]=[:]
    @State private var query=""
    @State private var addingSubscription=false
    @State private var addingStaticProxy=false
    @State private var pendingDeleteManualNode:ManualStaticProxy?=nil
    @State private var otherCountry=false
    @State private var transitHover=false
    @State private var sortByLatency=false
    @State private var showInterfacePicker=false
    private let countries=[("US","美国"),("JP","日本"),("TW","台湾"),("SG","新加坡"),("HK","香港"),("CA","加拿大"),("GB","英国"),("DE","德国"),("KR","韩国"),("AU","澳大利亚")]

    var body:some View {
        VStack(alignment:.leading,spacing:14) {
            routeBar
            picker
            if slot == .exit {exitSettings} else {transitSettings}
            if needsEndpointDNS {EndpointDNSConsent().environmentObject(m)}
            ForEach(notices,id:\.self) {text in
                if m.failed {CareBanner(text,tone:.attention)}
                else {Text(text).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)}
            }
        }
        .onAppear {m.readSubscriptions();m.readManualNodes();seedBrowse();applyRequestedSlot()}
        .onChange(of:m.requestedRouteSlot){_,_ in applyRequestedSlot()}
        .onChange(of:m.env){_,_ in browse=[:];slot = .exit;query="";m.readSubscriptions();m.readManualNodes();seedBrowse()}
        .onChange(of:m.subscriptionSources.map(\.id)){_,_ in seedBrowse()}
        .onChange(of:m.manualNodes.map(\.id)){_,_ in reconcileManualBrowse();seedBrowse()}
        .onChange(of:m.manualNodeImportSerial){_,_ in if !m.lastAddedManualNodeID.isEmpty {browse[slot] = .manual(m.lastAddedManualNodeID)}}
        .onChange(of:m.connectionDraft){_,_ in m.connectionSelectionEdited()}
        .sheet(isPresented:$addingSubscription) {
            SubscriptionAddSheet(forTransit:slot == .transit,onFallbackFile:{addingSubscription=false;importFile()}){addingSubscription=false}.environmentObject(m)
        }
        .sheet(isPresented:$addingStaticProxy) {
            StaticProxyAddSheet(forTransit:slot == .transit){addingStaticProxy=false}.environmentObject(m)
        }
        .alert("删除静态代理？",isPresented:Binding(get:{pendingDeleteManualNode != nil},set:{if !$0 {pendingDeleteManualNode=nil}})) {
            Button("取消",role:.cancel){pendingDeleteManualNode=nil}
            Button("删除",role:.destructive) {
                if let target=pendingDeleteManualNode {m.removeManualStaticProxy(target.id)}
                pendingDeleteManualNode=nil
            }
        } message: {
            Text("将删除当前环境保存的「\(pendingDeleteManualNode?.name ?? "")」私有节点文件；如果当前环境正在使用它，系统会自动阻止删除。")
        }
    }

    private func applyRequestedSlot() {
        guard let requested=m.requestedRouteSlot else{return}
        slot=requested
        query=""
        m.requestedRouteSlot=nil
    }

    // MARK: Route bar

    private var exitNode:PrivateNodeChoice? {m.connectionNodes.first{$0.name==m.node}}
    private var transitNodeInfo:PrivateNodeChoice? {m.connectionDraft.transit.flatMap{t in m.transitNodes.first{$0.name==t.name}}}
    private var exitChanged:Bool {m.dedicatedEngine && (m.node != m.savedNode || m.connectionDraft.file != m.connectionBaseline.file)}
    private var transitChanged:Bool {m.dedicatedEngine && m.connectionDraft.transit != m.connectionBaseline.transit}
    private var routeBar:some View {
        HStack(alignment:.center,spacing:6) {
            fixedHop("起点","本机")
            link
            if m.transitActive {
                slotHop(.transit,caption:"中转 · 你的机场",value:m.connectionDraft.transit.map{$0.name} ?? "点此选择中转节点",detail:transitNodeInfo?.protocolLabel ?? (m.connectionDraft.transit==nil ? "支持 TCP / Hysteria2 / TUIC":m.connectionDraft.transit!.label),changed:transitChanged,removable:true)
                    .transition(.opacity.combined(with:.scale(scale:0.96)))
            } else {addTransit}
            link
            slotHop(.exit,caption:"最终出口 · 网站看到的 IP",value:m.node.isEmpty ? "点此选择出口节点":m.node,detail:[exitNode?.protocolLabel,m.country.isEmpty ? nil:"预期 "+m.country.uppercased()].compactMap{$0}.joined(separator:" · "),changed:exitChanged,removable:false)
            link
            fixedHop("目的地","Claude")
        }.padding(10).frame(maxWidth:.infinity,alignment:.leading).careSurface()
    }
    private var link:some View {Capsule().fill(Color.black.opacity(0.12)).frame(width:14,height:2)}
    /// Two-hop transit is a common setup: the entry sits in the route itself, as an empty dashed hop.
    private var addTransit:some View {
        Button {withAnimation(CareMotion.snappy){m.setTransitEnabled(true);slot = .transit};query=""} label:{
            HStack(spacing:10) {
                Image(systemName:"plus").font(.system(size:12,weight:.bold)).foregroundStyle(Color.careAccent).frame(width:24,height:24).background(Color.careAccent.opacity(0.12),in:Circle())
                VStack(alignment:.leading,spacing:2) {
                    Text("添加两跳中转").font(.callout.weight(.semibold)).foregroundStyle(Color.careAccent)
                    Text("自建 VPS 不能直连时，先经机场节点").font(.caption).foregroundStyle(.secondary).lineLimit(2).fixedSize(horizontal:false,vertical:true)
                }
                Spacer(minLength:0)
            }.padding(.horizontal,12).padding(.vertical,8).frame(maxWidth:.infinity,minHeight:62,alignment:.leading)
                .background(Color.careAccent.opacity(transitHover ? 0.08:0.035),in:RoundedRectangle(cornerRadius:10,style:.continuous))
                .overlay(RoundedRectangle(cornerRadius:10,style:.continuous).strokeBorder(style:StrokeStyle(lineWidth:1.3,dash:[5,3.5])).foregroundStyle(Color.careAccent.opacity(transitHover ? 0.9:0.55)))
                .contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(m.busy).onHover{transitHover=$0}.careAnimation(CareMotion.quick,value:transitHover)
            .help("开启后：本机 → 中转节点 → 最终出口。中转和出口分别选择，互不覆盖。")
    }
    private func fixedHop(_ caption:String,_ value:String)->some View {
        VStack(alignment:.leading,spacing:3){Text(caption).font(.caption).foregroundStyle(.secondary).lineLimit(1);Text(value).font(.callout.weight(.semibold)).lineLimit(1)}
            .padding(.horizontal,10).frame(minWidth:64,minHeight:62,alignment:.leading)
            .background(Color.black.opacity(0.03),in:RoundedRectangle(cornerRadius:10,style:.continuous))
    }
    private func slotHop(_ target:RouteSlot,caption:String,value:String,detail:String,changed:Bool,removable:Bool)->some View {
        let on=slot==target
        return Button {slot=target;query=""} label:{
            VStack(alignment:.leading,spacing:3) {
                HStack(spacing:6) {
                    Text(caption).font(.caption).foregroundStyle(.secondary)
                    if changed {Text("已修改").font(.caption.weight(.semibold)).foregroundStyle(.orange)}
                    Spacer(minLength:4)
                    if removable {Button{withAnimation(CareMotion.snappy){m.setTransitEnabled(false);slot = .exit};query=""}label:{Label("移除",systemImage:"xmark").font(.caption)}.buttonStyle(.plain).foregroundStyle(.secondary).disabled(m.busy).help("取消中转，改回直连最终出口")}
                }
                Text(value).font(.callout.weight(.semibold)).lineLimit(1).truncationMode(.middle)
                if !detail.isEmpty {Text(detail).font(.caption).foregroundStyle(.secondary).lineLimit(1)}
            }.padding(.horizontal,12).padding(.vertical,8).frame(maxWidth:.infinity,minHeight:62,alignment:.leading)
                .background(on ? Color.careAccent.opacity(0.07):Color.black.opacity(0.03),in:RoundedRectangle(cornerRadius:10,style:.continuous))
                .overlay(RoundedRectangle(cornerRadius:10,style:.continuous).strokeBorder(on ? Color.careAccent:Color.clear,lineWidth:1.5))
                .contentShape(Rectangle())
        }.buttonStyle(.plain).careAnimation(CareMotion.quick,value:on).accessibilityLabel(caption+"："+value).accessibilityAddTraits(on ? .isSelected:[])
    }

    // MARK: Picker

    private var showsEmptyOnboarding:Bool {
        subscriptions.isEmpty && manualNodes.isEmpty && m.node.isEmpty && browse[slot] == nil
            && m.cachedClientSources(.party,slot:slot).isEmpty && m.cachedClientSources(.verge,slot:slot).isEmpty
            && importedFileLabel == nil
    }
    private func hasProbeResults(for file:String?,in list:[PrivateNodeChoice])->Bool {
        guard let file,!file.isEmpty else {return false}
        return list.contains{m.nodeProbeResult(source:file,name:$0.name) != nil}
    }
    private var picker:some View {
        VStack(spacing:0) {
            HStack(alignment:.center,spacing:10) {
                Text(slot == .exit ? "为「最终出口」选择节点":"为「中转」选择节点").font(.system(size:13,weight:.semibold)).contentTransition(.opacity)
                Text(slot == .exit ? "网站看到的是这个节点的 IP":"支持 TCP 及 Hysteria2／TUIC；断线时不会自动换出口").font(.caption).foregroundStyle(.secondary).lineLimit(1)
                Spacer(minLength:8)
                if let ref=browse[slot],let f=sourceFile(ref),!f.isEmpty,!nodes(ref).isEmpty {
                    let list=nodes(ref)
                    if hasProbeResults(for:f,in:list) {
                        Button {
                            withAnimation(CareMotion.quick){sortByLatency.toggle()}
                        } label: {
                            HStack(spacing:4) {
                                Image(systemName:"arrow.up.arrow.down")
                                Text(sortByLatency ? "已按延迟":"按延迟")
                            }.font(.caption.weight(sortByLatency ? .semibold:.regular))
                                .foregroundStyle(sortByLatency ? Color.careAccent:Color.secondary)
                                .padding(.horizontal,8).padding(.vertical,3.5)
                                .background(sortByLatency ? Color.careAccent.opacity(0.11):Color.black.opacity(0.045),in:Capsule())
                        }.buttonStyle(.plain).help("按测速延迟从低到高排序")
                    }
                    Button {
                        m.probeNodes(source:f,interfaceName:m.connectionDraft.interfaceName)
                    } label: {
                        HStack(spacing:4) {
                            Image(systemName:"speedometer")
                            Text(m.nodeProbing && m.nodeProbeSource==f ? "测速中…":"测速")
                        }.font(.caption)
                    }.controlSize(.small).disabled(m.nodeProbing).help("从选定的物理网卡并发测量当前列表节点的 TCP 延迟与丢包（不走日常 Clash）")
                }
                if !showsEmptyOnboarding {
                    TextField("搜索节点名或协议",text:$query).frame(width:170)
                }
                Image(systemName:"questionmark.circle").foregroundStyle(.secondary)
                    .help("支持常用 VLESS、现代 VMess、AnyTLS、Trojan、Shadowsocks、Hysteria2、TUIC v5，以及 SOCKS5／HTTP 静态住宅／ISP 代理（可直接粘贴 IP:端口:账号:密码）。域名节点需在预览时确认解析并固定 IPv4；IPv6 和自带链式前置暂不支持。两跳中转支持 TCP 及 Hysteria2／TUIC，最终出口需为 TCP。")
            }.padding(.horizontal,14).padding(.vertical,10)
            Divider()
            if showsEmptyOnboarding {
                emptySourceOnboarding
                    .transition(.opacity)
            } else {
                HStack(alignment:.top,spacing:0) {
                    ScrollView {sourceColumn.padding(8)}.frame(width:220).background(Color.primary.opacity(0.02))
                    Divider()
                    nodeColumn.frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.top)
                }.frame(height:340)
                    .transition(.opacity)
            }
        }.clipShape(RoundedRectangle(cornerRadius:12,style:.continuous)).careSurface()
            .careAnimation(CareMotion.snappy,value:showsEmptyOnboarding)
    }
    /// Crisp first-use source picker: two main entry cards (subscription / static ISP proxy)
    /// plus quiet secondary buttons for Clash and YAML files.
    private var emptySourceOnboarding:some View {
        VStack(alignment:.leading,spacing:16) {
            Text(slot == .exit ? "先添加一份节点来源，再挑一个固定出口":"先添加一份中转节点来源")
                .font(.callout).foregroundStyle(.secondary)
            HStack(spacing:12) {
                onboardingSourceCard(
                    icon:"link.badge.plus",
                    title:"粘贴机场订阅链接",
                    detail:"支持 Clash / 常见代理订阅，自动解析可用节点并支持测速",
                    accent:true
                ) {addingSubscription=true}
                onboardingSourceCard(
                    icon:"server.rack",
                    title:"添加静态住宅 / ISP 代理",
                    detail:"直接粘贴 IP:端口:账号:密码，适合固定纯净住宅 IP",
                    accent:false
                ) {addingStaticProxy=true}
            }
            HStack(spacing:10) {
                Text("其他来源：").font(.caption).foregroundStyle(.secondary)
                Button("从本机 Clash Party 读取"){open(.client(.party));readClient(.party)}.buttonStyle(.careQuietSmall).disabled(m.busy)
                Button("从本机 Clash Verge 读取"){open(.client(.verge));readClient(.verge)}.buttonStyle(.careQuietSmall).disabled(m.busy)
                Button("导入节点文件…"){importFile()}.buttonStyle(.careQuietSmall).disabled(m.busy)
                Spacer(minLength:0)
            }
        }.padding(20).frame(maxWidth:.infinity,alignment:.leading)
    }
    private func onboardingSourceCard(icon:String,title:String,detail:String,accent:Bool,action:@escaping()->Void)->some View {
        Button(action:action) {
            VStack(alignment:.leading,spacing:8) {
                HStack(spacing:8) {
                    Image(systemName:icon).font(.system(size:14,weight:.semibold))
                        .foregroundStyle(accent ? Color.careAccent:Color.careInk)
                        .frame(width:28,height:28)
                        .background((accent ? Color.careAccent:Color.black).opacity(accent ? 0.12:0.055),in:RoundedRectangle(cornerRadius:8,style:.continuous))
                    Spacer(minLength:0)
                    Image(systemName:"plus").font(.caption.weight(.semibold)).foregroundStyle(accent ? Color.careAccent:.secondary)
                }
                Text(title).font(.callout.weight(.semibold)).foregroundStyle(Color.careInk)
                Text(detail).font(.caption).foregroundStyle(.secondary).lineSpacing(1.5).fixedSize(horizontal:false,vertical:true)
            }.padding(14).frame(maxWidth:.infinity,minHeight:104,alignment:.topLeading)
                .background(accent ? Color.careAccent.opacity(0.045):Color.black.opacity(0.02),in:RoundedRectangle(cornerRadius:10,style:.continuous))
                .overlay(RoundedRectangle(cornerRadius:10,style:.continuous).strokeBorder(accent ? Color.careAccent.opacity(0.32):Color.careHairline,lineWidth:1))
                .contentShape(Rectangle())
        }.buttonStyle(.plain).careHoverRow(radius:10).disabled(m.busy)
    }
    private func sectionLabel(_ text:String)->some View {Text(text).font(.caption.weight(.semibold)).foregroundStyle(.secondary).padding(.horizontal,8).padding(.top,8).padding(.bottom,2)}
    private var subscriptions:[ClaudeSubscription] {m.subscriptionSources.filter{$0.environment==m.env}}
    private var manualNodes:[ManualStaticProxy] {m.manualNodes.filter{$0.environment==m.env}}
    private var sourceColumn:some View {
        VStack(alignment:.leading,spacing:2) {
            sectionLabel("订阅")
            ForEach(subscriptions) {s in
                sourceRow(.subscription(s.id),title:s.name,detail:s.updatedAt.map{"\(s.count ?? 0) 个节点 · \(s.supportedCount ?? 0) 个可选 · "+Date(timeIntervalSince1970:$0/1000).formatted(date:.abbreviated,time:.omitted)} ?? "缓存需要重新读取",file:s.file,warning:!s.readable || s.supportedCount==0) {
                    Button{m.updateSubscription(s.id)}label:{Image(systemName:"arrow.clockwise")}.buttonStyle(.plain).disabled(m.busy).help("更新这份订阅的节点列表；不会换掉正在使用的节点")
                }
            }
            if subscriptions.isEmpty {Text(m.subscriptionsLoaded ? "还没有订阅。":"正在读取订阅…").font(.caption).foregroundStyle(.secondary).padding(.horizontal,8)}
            Button{addingSubscription=true}label:{Label("添加订阅…",systemImage:"plus").font(.callout)}.buttonStyle(.plain).foregroundStyle(.careAccent).padding(.horizontal,8).padding(.vertical,6).disabled(m.busy)
            sectionLabel("静态代理")
            ForEach(manualNodes) {item in
                sourceRow(.manual(item.id),title:item.name,detail:item.summaryDetail,file:item.file,warning:!item.readable) {
                    Button{pendingDeleteManualNode=item}label:{Image(systemName:"trash").font(.caption)}.buttonStyle(.plain).disabled(m.busy).help("删除这个静态代理（正在使用的无法删除）")
                }
            }
            if manualNodes.isEmpty && m.manualNodesLoaded {Text("支持 IP:端口:账号:密码（如 IPRoyal ISP）").font(.caption).foregroundStyle(.secondary).padding(.horizontal,8)}
            Button{addingStaticProxy=true}label:{Label("添加静态代理…",systemImage:"plus.square.on.square").font(.callout)}.buttonStyle(.plain).foregroundStyle(.careAccent).padding(.horizontal,8).padding(.vertical,6).disabled(m.busy)
            sectionLabel("本机 Clash（只读副本）")
            ForEach([NodeImportKind.party,.verge],id:\.rawValue) {kind in
                let files=m.cachedClientSources(kind,slot:slot)
                sourceRow(.client(kind),title:kind.title,detail:files.isEmpty ? "点击后读取本机节点":"\(files.count) 份节点列表",file:nil,warning:false){EmptyView()}
                ForEach(files) {f in sourceRow(.clientFile(kind,f.file),title:f.name,detail:"\(f.nodes.count) 个节点",file:f.file,warning:f.reason != nil,indent:true){EmptyView()}}
            }
            sectionLabel("文件")
            if let label=importedFileLabel {sourceRow(.file,title:label,detail:"已导入的节点文件",file:slot == .exit ? m.connectionDraft.file:m.transitFile,warning:false){EmptyView()}}
            Button{importFile()}label:{Label("导入节点文件…",systemImage:"doc.badge.plus").font(.callout)}.buttonStyle(.plain).foregroundStyle(.careAccent).padding(.horizontal,8).padding(.vertical,6).disabled(m.busy)
        }
    }
    private var importedFileLabel:String? {
        switch slot {
        case .exit:
            guard m.connectionDraft.client=="file",!m.connectionDraft.file.isEmpty else {return nil}
            if manualNodes.contains(where:{$0.file==m.connectionDraft.file}) {return nil}
            return m.connectionDraft.label
        case .transit:
            guard m.transitClient=="file",!m.transitFile.isEmpty else {return nil}
            if manualNodes.contains(where:{$0.file==m.transitFile}) {return nil}
            return m.transitLabel
        }
    }
    private func usage(_ file:String?)->[String] {
        guard let file,!file.isEmpty else{return []}
        var result:[String]=[]
        if m.transitActive,m.connectionDraft.transit?.source==file {result.append("中转")}
        if m.connectionDraft.file==file && !m.node.isEmpty {result.append("出口")}
        return result
    }
    private func sourceRow<Trailing:View>(_ ref:RouteSource,title:String,detail:String,file:String?,warning:Bool,indent:Bool=false,@ViewBuilder trailing:()->Trailing)->some View {
        let on=browse[slot]==ref, used=usage(file)
        return HStack(spacing:6) {
            Button {open(ref)} label:{
                VStack(alignment:.leading,spacing:2) {
                    HStack(spacing:5) {
                        Text(title).font(.callout).lineLimit(1).truncationMode(.middle)
                        ForEach(used,id:\.self){Text($0).font(.caption2.weight(.semibold)).padding(.horizontal,5).padding(.vertical,1).background((on ? Color.white:Color.careAccent).opacity(on ? 0.25:0.12),in:Capsule())}
                    }
                    Text(detail).font(.caption).foregroundStyle(on ? Color.white.opacity(0.85):warning ? .orange:.secondary).lineLimit(1)
                }.frame(maxWidth:.infinity,alignment:.leading).contentShape(Rectangle())
            }.buttonStyle(.plain).help(file.map{m.clean($0)} ?? "")
            trailing().foregroundStyle(on ? Color.white:.secondary)
        }.padding(.vertical,6).padding(.horizontal,8).padding(.leading,indent ? 14:0)
            .foregroundStyle(on ? Color.white:.primary)
            .background(on ? Color.careAccent:Color.clear,in:RoundedRectangle(cornerRadius:7))
            .careHoverRow(selected:on,radius:7)
    }
    private func open(_ ref:RouteSource) {
        browse[slot]=ref;query=""
        guard !m.busy else{return}
        if case .client(let kind)=ref {
            if slot == .exit {m.chooseNodeImportKind(kind)} else {m.chooseTransitKind(kind)}
            let files=m.cachedClientSources(kind,slot:slot)
            if files.count==1 {browse[slot] = .clientFile(kind,files[0].file)}
        }
        if case .clientFile(let kind,_)=ref {if slot == .exit {m.chooseNodeImportKind(kind)} else {m.chooseTransitKind(kind)}}
    }
    private func importFile() {
        if slot == .exit {m.chooseConnectionFile();if m.connectionDraft.client=="file" {browse[.exit] = .file}}
        else {m.chooseTransitFile();if m.transitImportKind == .file {browse[.transit] = .file}}
    }
    // Re-reading a changed file updates the observed hash; the user then
    // re-picks the node, which is what clears the stale-source blocker.
    private func reloadFile() {
        if slot == .exit {if !m.connectionDraft.file.isEmpty {m.loadConnectionFile(m.connectionDraft.file)}}
        else if !m.transitFile.isEmpty {m.loadTransitFile(m.transitFile)}
    }
    private func readClient(_ kind:NodeImportKind) {
        if slot == .exit {m.chooseNodeImportKind(kind);m.readConnectionSources()} else {m.chooseTransitKind(kind);m.readTransitSources()}
    }
    private func reconcileManualBrowse() {
        for s in [RouteSlot.exit, RouteSlot.transit] {
            if case .manual(let id) = browse[s], !manualNodes.contains(where:{$0.id==id}) {
                browse[s]=nil
            }
        }
        if case .file = browse[.exit], let entry=manualNodes.first(where:{$0.file==m.connectionDraft.file}) {
            browse[.exit] = .manual(entry.id)
        }
        if case .file = browse[.transit], let entry=manualNodes.first(where:{$0.file==m.transitFile}) {
            browse[.transit] = .manual(entry.id)
        }
    }
    private func seedBrowse() {
        if browse[.exit]==nil {
            let d=m.connectionDraft
            if d.client=="subscription",let s=subscriptions.first(where:{$0.file==d.file}) {browse[.exit] = .subscription(s.id)}
            else if d.client=="file",let entry=manualNodes.first(where:{$0.file==d.file}) {browse[.exit] = .manual(entry.id)}
            else if let kind=NodeImportKind(rawValue:d.client),kind.client != nil,!d.file.isEmpty {browse[.exit]=m.cachedClientSources(kind,slot:.exit).contains{$0.file==d.file} ? .clientFile(kind,d.file):.client(kind)}
            else if d.client=="file" && !d.file.isEmpty {browse[.exit] = .file}
            else if let first=subscriptions.first {browse[.exit] = .subscription(first.id)}
            else if let first=manualNodes.first {browse[.exit] = .manual(first.id)}
        }
        if browse[.transit]==nil {
            if let t=m.connectionDraft.transit {
                if t.client=="subscription" {
                    if let s=subscriptions.first(where:{$0.file==t.source}) {browse[.transit] = .subscription(s.id)}
                } else if t.client=="file",let entry=manualNodes.first(where:{$0.file==t.source}) {
                    browse[.transit] = .manual(entry.id)
                }
                else if let kind=NodeImportKind(rawValue:t.client),kind.client != nil {browse[.transit]=m.cachedClientSources(kind,slot:.transit).contains{$0.file==t.source} ? .clientFile(kind,t.source):.client(kind)}
                else {browse[.transit] = .file}
            } else if let first=subscriptions.first {browse[.transit] = .subscription(first.id)}
            else if let first=manualNodes.first {browse[.transit] = .manual(first.id)}
        }
        if m.transitActive && m.connectionDraft.transit==nil && slot == .exit && m.node.isEmpty {slot = .transit}
    }

    // MARK: Nodes

    private func sourceFile(_ ref:RouteSource)->String? {
        switch ref {
        case .subscription(let id):return subscriptions.first{$0.id==id}?.file
        case .manual(let id):return manualNodes.first{$0.id==id}?.file
        case .clientFile(_,let file):return file
        case .client:return nil
        case .file:return slot == .exit ? m.connectionDraft.file:m.transitFile
        }
    }
    private func nodes(_ ref:RouteSource)->[PrivateNodeChoice] {
        switch ref {
        case .subscription(let id):return subscriptions.first{$0.id==id}?.nodes ?? []
        case .manual(let id):return manualNodes.first{$0.id==id}?.nodes ?? []
        case .clientFile(let kind,let file):return m.cachedClientSources(kind,slot:slot).first{$0.file==file}?.nodes ?? []
        case .client:return []
        case .file:return slot == .exit ? (m.connectionDraft.client=="file" ? m.connectionNodes:[]):(m.transitClient=="file" ? m.transitNodes:[])
        }
    }
    private func blockedReason(_ n:PrivateNodeChoice)->String? {
        if !n.selectable {return n.reason ?? "当前内置专用代理暂不支持此节点"}
        if slot == .exit && m.connectionDraft.transit != nil && n.transport=="quic" {return "使用中转时，最终出口暂只支持 TCP 协议；Hysteria2／TUIC 可作为中转或直连出口"}
        return nil
    }
    private func isSelected(_ n:PrivateNodeChoice,file:String?)->Bool {
        guard let file else{return false}
        if slot == .exit {return m.node==n.name && m.connectionDraft.file==file}
        guard let t=m.connectionDraft.transit else{return false}
        if t.selection=="subscription" {return t.source==file && n.selectable}
        return t.containsMember(name:n.name,source:file)
    }
    private func isCurrent(_ n:PrivateNodeChoice,file:String?)->Bool {
        guard m.dedicatedEngine,let file else{return false}
        if slot == .exit {return n.name==m.savedNode && m.connectionBaseline.file==file}
        guard let t=m.connectionBaseline.transit else{return false}
        return t.containsMember(name:n.name,source:file)
    }
    @ViewBuilder private var nodeColumn:some View {
        if let ref=browse[slot] {
            switch ref {
            case .client(let kind):clientPlaceholder(kind)
            case .subscription(let id) where subscriptions.first(where:{$0.id==id})?.readable != true:
                emptyState("这份订阅的缓存需要重新读取。更新后即可选择节点；正在使用的连接不受影响。") {Button("更新订阅"){m.updateSubscription(id)}.buttonStyle(.carePrimary).disabled(m.busy)}
            case .manual(let id) where manualNodes.first(where:{$0.id==id})?.readable != true:
                emptyState("这条静态代理的本地文件已损坏或缺失。请删除后重新添加；正在使用的连接不受影响。") {
                    if let item=manualNodes.first(where:{$0.id==id}) {
                        Button("删除记录"){pendingDeleteManualNode=item}.buttonStyle(.careDanger).disabled(m.busy)
                    }
                }
            case .file where nodes(ref).isEmpty:
                emptyState(m.busy ? "正在读取节点文件…":"还没有导入节点文件。可以导入 Clash YAML 或导出的节点文件；不会改动原文件。") {Button("导入节点文件…"){importFile()}.disabled(m.busy)}
            default:nodeList(ref)
            }
        } else {
            emptyState("在左侧选择一个来源。可以粘贴机场订阅、直接添加静态代理（IP:端口:账号:密码），或从本机 Clash、节点文件导入。") {
                HStack(spacing:10) {
                    Button("添加订阅…"){addingSubscription=true}.buttonStyle(.carePrimary).disabled(m.busy)
                    Button("添加静态代理…"){addingStaticProxy=true}.buttonStyle(.careQuiet).disabled(m.busy)
                }
            }
        }
    }
    private func emptyState<Actions:View>(_ text:String,@ViewBuilder actions:()->Actions)->some View {
        VStack(spacing:14){Text(text).font(.callout).foregroundStyle(.secondary).multilineTextAlignment(.center).fixedSize(horizontal:false,vertical:true);actions()}
            .padding(30).frame(maxWidth:.infinity,maxHeight:.infinity)
    }
    private func clientPlaceholder(_ kind:NodeImportKind)->some View {
        let files=m.cachedClientSources(kind,slot:slot)
        let missing=m.discoveryComplete && !m.proxyClients.contains{$0.id==kind.rawValue && $0.installed}
        return emptyState((files.isEmpty ? "":"在左侧选择一份节点列表。")+"只读取 "+kind.title+" 保存的节点副本，不采用它的分流、DNS、TUN 或覆写脚本，也不改它的设置。保存后使用独立副本，不需要保持 "+kind.title+" 运行。"+(missing ? "\n本机暂未找到这个应用；如果仍有已保存节点，可以尝试读取，也可以导入它导出的节点文件。":"")) {
            HStack {
                Button((files.isEmpty ? "读取 ":"重新读取 ")+kind.title+" 的节点"){readClient(kind)}.buttonStyle(.carePrimary).disabled(m.busy)
                Button("重新检查软件"){m.run(["desktop","discover"])}.disabled(m.busy)
            }
        }
    }
    private func latencySortKey(_ n:PrivateNodeChoice,file:String?)->(Int,Int) {
        guard let p=m.nodeProbeResult(source:file,name:n.name) else {return (4,Int.max)}
        switch p.status {
        case "ok":return (0,p.medianMs ?? Int.max)
        case "loss":return (1,p.medianMs ?? Int.max)
        case "udp-skip":return (2,Int.max)
        default:return (3,Int.max)
        }
    }
    private func nodeList(_ ref:RouteSource)->some View {
        let file=sourceFile(ref)
        let all=nodes(ref)
        let filtered=query.isEmpty ? all:all.filter{$0.name.localizedCaseInsensitiveContains(query) || $0.protocolLabel.localizedCaseInsensitiveContains(query)}
        let shown: [PrivateNodeChoice] = (sortByLatency && hasProbeResults(for:file,in:all))
            ? filtered.sorted { latencySortKey($0,file:file) < latencySortKey($1,file:file) }
            : filtered
        let selected=all.first{isSelected($0,file:file)}
        return VStack(spacing:0) {
            sourceBar(ref)
            if let warning=sourceWarning(ref,file:file) {
                HStack(spacing:10) {
                    Image(systemName:"exclamationmark.triangle").foregroundStyle(.orange)
                    Text(warning).font(.caption).foregroundStyle(.orange).fixedSize(horizontal:false,vertical:true)
                    Spacer(minLength:6)
                    Button("重新载入这份列表"){reload(ref)}.controlSize(.small).disabled(m.busy)
                }.padding(.horizontal,14).padding(.vertical,8).background(Color.orange.opacity(0.07))
            }
            if case .clientFile(let kind,let f)=ref,!m.cachedClientSources(kind,slot:slot).contains(where:{$0.file==f}) {
                emptyState("这份列表已不在 "+kind.title+" 的本机节点中。请在左侧选择其他列表，或重新读取。"){Button("重新读取 "+kind.title){readClient(kind)}.disabled(m.busy)}
            } else if shown.isEmpty {emptyState(all.isEmpty ? "这份列表里没有节点。":"没有匹配“"+query+"”的节点。"){EmptyView()}}
            else {
                ScrollView {
                    LazyVStack(spacing:0) {ForEach(Array(shown.enumerated()),id:\.offset){_,n in nodeRow(n,ref:ref,file:file);Divider().padding(.leading,40)}}
                }
            }
            if let selected {nodeOptions(selected)}
        }
    }
    @ViewBuilder private func sourceBar(_ ref:RouteSource)->some View {
        switch ref {
        case .manual(let id):
            if let item=manualNodes.first(where:{$0.id==id}) {
                barRow("本环境私有静态代理 · \(item.summaryDetail)"+(item.hasAuth==true ? " · 含账号密码":"")) {
                    Button("删除…"){pendingDeleteManualNode=item}.buttonStyle(.careQuietSmall).disabled(m.busy)
                }
            }
        case .clientFile(let kind,_):
            barRow(kind.title+" 的本机副本 · 列表更新后需要重新读取，才会看到新节点"){Button("重新读取 "+kind.title){readClient(kind)}.controlSize(.small).disabled(m.busy)}
        case .file where sourceWarning(ref,file:sourceFile(ref))==nil:
            barRow((slot == .exit ? m.connectionDraft.label:m.transitLabel)+" · 文件改动后需要重新载入"){Button("重新载入文件"){reloadFile()}.controlSize(.small).disabled(m.busy)}
        default:EmptyView()
        }
    }
    private func barRow<Action:View>(_ text:String,@ViewBuilder action:()->Action)->some View {
        VStack(spacing:0) {
            HStack(spacing:10){Text(text).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle);Spacer(minLength:6);action()}
                .padding(.horizontal,14).padding(.vertical,6).background(Color.primary.opacity(0.025))
            Divider()
        }
    }
    private func sourceWarning(_ ref:RouteSource,file:String?)->String? {
        guard let file else{return nil}
        if slot == .exit,m.connectionDraft.file==file,m.selectedImportSourceChanged {return "这份列表已更新。请先重新载入，再核对节点和预览；正在使用的连接仍保留原副本。"}
        if slot == .transit,let t=m.connectionDraft.transit,t.source==file,let hash=m.observedImportSourceHashes[file],hash != t.hash {return "中转来源已更新，请重新载入列表并选择节点。"}
        return nil
    }
    private func reload(_ ref:RouteSource) {
        switch (slot,ref) {
        case (.exit,.subscription(let id)):m.selectSubscription(id)
        case (.exit,.manual(let id)):m.selectManualNode(id)
        case (.exit,.clientFile(let kind,let file)):m.chooseNodeImportKind(kind);m.selectConnectionSource(file)
        case (.transit,.subscription(let id)):m.selectTransitSubscription(id)
        case (.transit,.manual(let id)):m.selectTransitManualNode(id)
        case (.transit,.clientFile(let kind,let file)):m.chooseTransitKind(kind);m.selectTransitSource(file)
        case (_,.file):reloadFile()
        case (_,.client(let kind)):readClient(kind)
        }
    }
    private func nodeRow(_ n:PrivateNodeChoice,ref:RouteSource,file:String?)->some View {
        let reason=blockedReason(n), selected=isSelected(n,file:file)
        let needsTLS=n.canEnableTLS==true && !n.supported
        let isMulti = slot == .transit && m.transitPoolMode
        return Button {pick(n,ref:ref)} label:{
            HStack(alignment:.top,spacing:10) {
                Image(systemName:isMulti ? (selected ? "checkmark.square.fill":"square"):(selected ? "largecircle.fill.circle":"circle"))
                    .foregroundStyle(selected ? Color.careAccent:Color.secondary.opacity(reason==nil ? 1:0.4))
                    .padding(.top,2)
                VStack(alignment:.leading,spacing:4) {
                    HStack(alignment:.firstTextBaseline,spacing:6) {
                        Text(n.name).font(.callout.weight(selected ? .semibold:.regular)).lineLimit(1).truncationMode(.middle)
                            .frame(maxWidth:.infinity,alignment:.leading)
                        if isCurrent(n,file:file) {tag("当前",accent:true)}
                        if let p=m.nodeProbeResult(source:file,name:n.name) {probeBadge(p)}
                        if reason != nil {
                            Text("暂不支持").font(.caption2.weight(.medium)).foregroundStyle(.orange)
                                .padding(.horizontal,6).padding(.vertical,1.5)
                                .background(Color.orange.opacity(0.10),in:Capsule())
                        } else if needsTLS {
                            Text("需开启证书验证").font(.caption2.weight(.medium)).foregroundStyle(.orange)
                                .padding(.horizontal,6).padding(.vertical,1.5)
                                .background(Color.orange.opacity(0.10),in:Capsule())
                        } else {
                            Text("可用").font(.caption2.weight(.medium)).foregroundStyle(Color.careAccent)
                        }
                    }
                    HStack(spacing:6) {
                        Text(n.protocolLabel).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        if n.requiresEndpointResolution==true {tag("域名服务器",accent:false)}
                    }
                    if let reason {
                        Text(reason).font(.caption).foregroundStyle(.orange).fixedSize(horizontal:false,vertical:true)
                    }
                }
            }.padding(.horizontal,14).padding(.vertical,9).foregroundStyle(reason==nil ? Color.primary:Color.secondary)
                .background(selected ? Color.careAccent.opacity(0.08):Color.clear)
                .overlay(alignment:.leading) {
                    if selected {
                        RoundedRectangle(cornerRadius:1.5,style:.continuous)
                            .fill(Color.careAccent)
                            .frame(width:3)
                            .padding(.vertical,5)
                    }
                }
                .contentShape(Rectangle())
        }.buttonStyle(.plain).careHoverRow(selected:selected,radius:0).disabled(reason != nil || m.busy).help(reason ?? n.name)
    }
    private func tag(_ text:String,accent:Bool)->some View {
        Text(text).font(.caption2.weight(.medium)).foregroundStyle(accent ? Color.careAccent:.secondary).padding(.horizontal,5).padding(.vertical,1).background((accent ? Color.careAccent:Color.primary).opacity(0.08),in:Capsule())
    }
    @ViewBuilder private func probeBadge(_ p:NodeProbeResult)->some View {
        if p.status=="ok",let ms=p.medianMs {
            Text("\(ms)ms").font(.caption2.monospacedDigit().weight(.medium)).foregroundStyle(Color.careAccent)
                .padding(.horizontal,6).padding(.vertical,1.5)
                .background(Color.careAccent.opacity(0.10),in:Capsule())
        } else if p.status=="loss",let ms=p.medianMs {
            Text("\(ms)ms · 丢包\(p.lossPercent ?? 0)%").font(.caption2.monospacedDigit().weight(.medium)).foregroundStyle(.orange)
                .padding(.horizontal,6).padding(.vertical,1.5)
                .background(Color.orange.opacity(0.12),in:Capsule())
        } else if p.status=="unreachable" {
            Text(p.note ?? "连不上").font(.caption2.weight(.medium)).foregroundStyle(.secondary)
                .padding(.horizontal,6).padding(.vertical,1.5)
                .background(Color.primary.opacity(0.07),in:Capsule())
        } else if p.status=="udp-skip" {
            Text("QUIC").font(.caption2.weight(.medium)).foregroundStyle(.secondary)
                .padding(.horizontal,5).padding(.vertical,1.5)
                .background(Color.primary.opacity(0.06),in:Capsule())
        }
    }
    private func pick(_ n:PrivateNodeChoice,ref:RouteSource) {
        guard !m.busy else{return}
        switch slot {
        case .exit:
            switch ref {
            case .subscription(let id):
                if let s=subscriptions.first(where:{$0.id==id}),m.connectionDraft.file != s.file || m.connectionDraft.hash != s.hash || m.connectionNodes.isEmpty {m.selectSubscription(id,readInfo:m.connectionAdapters.isEmpty)}
            case .manual(let id):
                if let item=manualNodes.first(where:{$0.id==id}),m.connectionDraft.file != item.file || m.connectionDraft.hash != item.hash || m.connectionNodes.isEmpty {m.selectManualNode(id,readInfo:m.connectionAdapters.isEmpty)}
            case .clientFile(let kind,let file):
                if m.nodeImportKind != kind {m.chooseNodeImportKind(kind)}
                let hash=m.cachedClientSources(kind,slot:.exit).first{$0.file==file}?.hash
                if m.connectionDraft.file != file || m.connectionDraft.hash != hash || m.connectionNodes.isEmpty {m.selectConnectionSource(file)}
            default:break
            }
            m.selectConnectionNode(n.name)
        case .transit:
            switch ref {
            case .subscription(let id):
                if let s=subscriptions.first(where:{$0.id==id}),m.transitFile != s.file || m.transitHash != s.hash || m.transitNodes.isEmpty {m.selectTransitSubscription(id)}
            case .manual(let id):
                if let item=manualNodes.first(where:{$0.id==id}),m.transitFile != item.file || m.transitHash != item.hash || m.transitNodes.isEmpty {m.selectTransitManualNode(id)}
            case .clientFile(let kind,let file):
                if m.transitImportKind != kind {m.chooseTransitKind(kind)}
                let hash=m.cachedClientSources(kind,slot:.transit).first{$0.file==file}?.hash
                if m.transitFile != file || m.transitHash != hash || m.transitNodes.isEmpty {m.selectTransitSource(file)}
            default:break
            }
            if m.transitPoolMode {
                m.toggleTransitPoolNode(n.name)
            } else {
                m.selectTransitNode(n.name)
                if m.connectionDraft.transit?.name==n.name && m.node.isEmpty {slot = .exit;query=""}
            }
        }
    }
    @ViewBuilder private func nodeOptions(_ n:PrivateNodeChoice)->some View {
        let mlkem=slot == .exit && (n.reality==true || m.connectionDraft.mlkem)
        let needsTLS=n.canEnableTLS==true && !n.supported
        if n.certificateWarning != nil || n.transportNotice != nil || mlkem || needsTLS {
            VStack(alignment:.leading,spacing:10) {
                if let notice=n.transportNotice {Label(notice,systemImage:"info.circle").font(.caption).foregroundStyle(.secondary)}
                if let warning=n.certificateWarning {Label(warning,systemImage:"exclamationmark.shield").font(.caption).foregroundStyle(.orange).fixedSize(horizontal:false,vertical:true)}
                if needsTLS {
                    Toggle("为这个 AnyTLS 副本开启服务器证书验证",isOn:Binding(
                        get:{slot == .exit ? m.connectionDraft.verifyTLS==true:m.transitVerifyTLS},
                        set:{on in if slot == .exit {m.connectionDraft.verifyTLS=on ? true:nil;m.connectionSelectionEdited()} else {m.setTransitTLS(on)}}
                    ))
                    Text("原订阅关闭了证书验证；开启后仅修改 CC Care 的节点副本，验证服务器证书。").font(.caption).foregroundStyle(.secondary)
                }
                if mlkem {
                    Toggle("此 Reality 来源需要 MLKEM 修正（support-x25519mlkem768）",isOn:$m.connectionDraft.mlkem)
                    Text("3X-UI 来源明确要求时开启。只修改 CC Care 的节点副本。").font(.caption).foregroundStyle(.secondary)
                }
            }.padding(.horizontal,14).padding(.vertical,10).frame(maxWidth:.infinity,alignment:.leading).background(Color.primary.opacity(0.025))
        }
    }

    // MARK: Settings below the picker

    private var exitSettings:some View {
        let singleAutoAdapter = m.connectionAdapters.count == 1 && !m.connectionDraft.interfaceName.isEmpty && m.connectionAdapters.contains(m.connectionDraft.interfaceName)
        return Group {
            if m.node.isEmpty && !m.configured {
                HStack(spacing:8) {
                    Image(systemName:"globe.asia.australia").font(.caption).foregroundStyle(.secondary)
                    Text("选好出口节点后，这里会自动提示出口国家并绑定物理网卡。").font(.caption).foregroundStyle(.secondary)
                    Spacer(minLength:0)
                }.padding(.horizontal,14).padding(.vertical,11)
                    .careSurface(radius:CareMetrics.sectionRadius)
                    .transition(.opacity)
            } else {
                VStack(spacing:0) {
                    VStack(alignment:.leading,spacing:7) {
                        HStack(alignment:.firstTextBaseline,spacing:10) {
                            Text("出口国家").font(.callout.weight(m.country.isEmpty ? .semibold:.regular)).frame(width:100,alignment:.leading)
                            CareFlow(spacing:6) {
                                ForEach(countries,id:\.0){code,label in
                                    CareChip(title:label+(countrySuggestion==code ? " ？":""),selected:m.country.uppercased()==code,suggested:countrySuggestion==code){m.country=code;otherCountry=false}
                                }
                                if customCountry {CareChip(title:m.country.uppercased(),selected:true){}}
                                if otherCountry {TextField("两位代码",text:$m.country).frame(width:76).help("其他国家或地区：两位代码，例如 FR")}
                                else {CareChip(title:"其他…"){otherCountry=true}}
                            }.frame(maxWidth:.infinity,alignment:.leading)
                        }
                        Text(countryCaption.0).font(.caption).foregroundStyle(countryCaption.1 ? Color.orange:m.country.isEmpty && !m.node.isEmpty ? Color.careAccent:Color.secondary).padding(.leading,110).fixedSize(horizontal:false,vertical:true)
                    }.padding(.horizontal,14).padding(.vertical,10)
                        .background(m.country.isEmpty && !m.node.isEmpty ? Color.careAccent.opacity(0.035):Color.clear)
                        .disabled(m.busy)
                    Divider().padding(.leading,14)
                    settingRow("出口网卡") {
                        if singleAutoAdapter && !showInterfacePicker {
                            HStack(spacing:8) {
                                Image(systemName:"checkmark.circle.fill").font(.caption).foregroundStyle(Color.careAccent)
                                Text(m.connectionDraft.interfaceName).font(.callout.monospaced().weight(.medium))
                                Text("已自动绑定唯一物理网卡").font(.caption).foregroundStyle(.secondary)
                                Button("更改"){withAnimation(CareMotion.quick){showInterfacePicker=true}}.buttonStyle(.plain).font(.caption).foregroundStyle(Color.careAccent).disabled(m.busy)
                            }
                        } else if m.connectionAdapters.isEmpty && m.connectionDraft.interfaceName.isEmpty {
                            Text("还没有读取可用网卡").font(.callout).foregroundStyle(.orange)
                            Button("读取网卡"){m.connectionReadContext=m.nodeImportContext;m.run(["desktop","private-engine-info"])}.controlSize(.small).disabled(m.busy)
                        } else {
                            Picker("出口网卡",selection:$m.connectionDraft.interfaceName) {
                                Text("请选择").tag("")
                                if !m.connectionDraft.interfaceName.isEmpty && !m.connectionAdapters.contains(m.connectionDraft.interfaceName) {Text(m.connectionDraft.interfaceName+"（待核对）").tag(m.connectionDraft.interfaceName)}
                                ForEach(m.connectionAdapters,id:\.self){Text($0).tag($0)}
                            }.labelsHidden().frame(width:170)
                            Text(singleAutoAdapter ? "只有一个可用接口，已自动选好":"实际出网的 Wi-Fi／以太网").font(.caption).foregroundStyle(.secondary).help("实际出网的 Wi-Fi／以太网；宽带拨号选 ppp 接口，不选 utun；只有一个可用接口时自动填入")
                        }
                    }
                    if m.connectionDraft.client=="file" && !m.connectionDraft.file.isEmpty {
                        Divider().padding(.leading,14)
                        if let manual=manualNodes.first(where:{$0.file==m.connectionDraft.file}) {
                            settingRow("静态代理") {
                                Text(manual.summaryDetail+(manual.hasAuth==true ? " · 已保存私有凭据":"")).font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                            }
                        } else {
                            settingRow("节点文件") {Text(m.clean(m.connectionDraft.file)).font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled).lineLimit(1).truncationMode(.middle)}
                        }
                    }
                }.careSurface(radius:CareMetrics.sectionRadius)
                    .transition(.opacity.combined(with:.offset(y:-4)))
            }
        }.careAnimation(CareMotion.snappy,value:m.node.isEmpty)
    }
    // The node name only proposes a country. It becomes the setting when the user clicks it.
    private var countrySuggestion:String? {
        guard let hint=Controller.countryHint(m.node),hint != m.country.uppercased() else{return nil}
        return hint
    }
    private var customCountry:Bool {!m.country.isEmpty && !otherCountry && !countries.map(\.0).contains(m.country.uppercased())}
    private var countryCaption:(String,Bool) {
        let name:(String)->String={code in countries.first{$0.0==code}?.1 ?? code}
        if let hint=countrySuggestion {return m.country.isEmpty ? ("节点名看起来是"+name(hint)+"，点一下确认；不对就选别的。",false):("节点名看起来是"+name(hint)+"，当前选的是"+name(m.country.uppercased())+"。请确认哪个是实际出口。",true)}
        if m.country.isEmpty {return (m.node.isEmpty ? "选好节点后，在这里确认它实际出口的国家或地区。":"从节点名看不出国家，请选择它实际出口的国家或地区。",false)}
        return ("时区按实际出口 IP 自动查询。",false)
    }
    private var transitSettings:some View {
        VStack(alignment:.leading,spacing:0) {
            settingRow("中转模式") {
                if !m.transitFile.isEmpty && !m.transitHash.isEmpty {
                    Button(m.connectionDraft.transit?.selection=="subscription" && m.connectionDraft.transit?.source==m.transitFile ? "已选整份订阅":"整份订阅作为中转池") {
                        m.selectTransitWholeSubscription()
                    }.controlSize(.small).disabled(m.busy)
                }
            }
            CareOptionCards(options:[
                CareOption(id:false,title:"单节点",icon:"point.topleft.down.to.point.bottomright.curvepath",caption:"固定用一个中转节点"),
                CareOption(id:true,title:"多选中转池",icon:"square.stack.3d.up",caption:"多个中转备用，最终出口不变")
            ],selected:m.transitPoolMode) {m.setTransitPoolMode($0)}
            if m.transitPoolMode {
                Divider().padding(.leading,14)
                settingRow("切换策略") {}
                CareOptionCards(options:[
                    CareOption(id:"fallback",title:"断线顺延（fallback）",icon:"arrow.triangle.branch",caption:"主中转断了才换下一个",path:["主中转","备用中转"]),
                    CareOption(id:"url-test",title:"最低延迟（url-test）",icon:"speedometer",caption:"自动用延迟最低的中转")
                ],selected:m.transitPoolStrategy) {m.setTransitPoolStrategy($0)}
            }
            Divider().padding(.leading,14)
            Text("中转池仅作用于第一跳（最多 300 个节点），最终出口 VPS 与对外 IP 始终锁定不变；全部中转不可用时直接阻断，绝不直连回退。").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true).padding(.horizontal,14).padding(.vertical,10)
        }.careSurface(radius:CareMetrics.sectionRadius)
    }
    private func settingRow<Content:View>(_ title:String,@ViewBuilder content:()->Content)->some View {
        HStack(spacing:10){Text(title).font(.callout).frame(width:100,alignment:.leading);content();Spacer(minLength:0)}.padding(.horizontal,14).padding(.vertical,8).frame(minHeight:44)
    }
    private var needsEndpointDNS:Bool {
        if m.connectionDraft.transit != nil {return transitNodeInfo?.requiresEndpointResolution != false || exitNode?.requiresEndpointResolution==true}
        return exitNode?.requiresEndpointResolution==true
    }
    private var notices:[String] {
        [slot == .exit ? m.connectionNotice:m.transitNotice,m.subscriptionNotice,m.manualNodeNotice].filter{!$0.isEmpty}
    }
}

// The subscription form is shared by the route editor sheet and the
// subscription manager. The link is kept in view state only and is sent on stdin.
struct SubscriptionAddForm:View {
    @EnvironmentObject var m:Controller
    var forTransit=false
    var onSubmit:()->Void={}
    @State private var name=""
    @State private var link=""
    @State private var showLink=false
    @State private var acknowledge=false
    @State private var allowLocal=false
    var body:some View {
        VStack(alignment:.leading,spacing:12) {
            TextField("订阅名称，例如“工作专用”",text:$name)
            HStack {Group{if showLink {TextField("粘贴 HTTPS 订阅链接",text:$link)}else{SecureField("粘贴 HTTPS 订阅链接",text:$link)}};Button{showLink.toggle()}label:{Image(systemName:showLink ? "eye.slash":"eye")}.buttonStyle(.plain).help(showLink ? "隐藏订阅链接":"显示订阅链接")}
            Text("链接通常含有令牌，只保存在当前环境的私有文件里，不写入操作记录。").font(.caption).foregroundStyle(.secondary)
            Toggle("通过当前网络直接读取订阅",isOn:$acknowledge)
            Text("下载订阅时，订阅网站及其域名解析使用当前网络。Claude 连接仍走专用节点；不会读取系统代理来绕过下载失败。链接打不开时，可改用节点文件导入。").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            DisclosureGroup("本机 Sub-Store") {Toggle("允许读取 127.0.0.1 的 HTTP 本机订阅",isOn:$allowLocal).padding(.top,6);Text("需要完整端口，例如 http://127.0.0.1:38324/download/isp_2。远程 HTTP 和局域网地址不支持。").font(.caption).foregroundStyle(.secondary)}
            HStack(spacing:10) {
                Button {
                    onSubmit()
                    m.addSubscription(name:name,url:link,acknowledgeDirect:acknowledge,allowLocal:allowLocal,forTransit:forTransit)
                } label:{
                    HStack(spacing:6) {
                        if m.busy {CareSpinner(color:.white,lineWidth:1.8).frame(width:13,height:13)}
                        else {Image(systemName:"arrow.down.doc")}
                        Text(m.busy ? "正在读取订阅…":"读取并保存订阅")
                    }
                }.buttonStyle(.carePrimary).disabled(m.busy || name.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || link.isEmpty || !acknowledge)
                Spacer(minLength:0)
            }
        }
        .onChange(of:m.subscriptionImportSerial){_,_ in link="";showLink=false}
        .onChange(of:m.env){_,_ in link="";name="";showLink=false;acknowledge=false;allowLocal=false}
        .onDisappear {link="";showLink=false}
    }
}

struct SubscriptionAddSheet:View {
    @EnvironmentObject var m:Controller
    var forTransit=false
    var onFallbackFile:(()->Void)? = nil
    var dismiss:()->Void
    @State private var submitting=false
    @State private var errorMessage=""
    var body:some View {
        VStack(alignment:.leading,spacing:14) {
            Text(forTransit ? "为中转添加订阅":"添加订阅").font(.title3.weight(.semibold))
            Text("粘贴机场的 Clash／Mihomo 订阅链接，不需要安装 Clash。保存后在左侧选择这份订阅，再选具体节点；不会自动更换正在使用的连接。").font(.callout).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            if !errorMessage.isEmpty {
                CareBanner(title:"订阅没有读取成功",detail:errorMessage,tone:.danger) {
                    if let onFallbackFile {Button("改用节点文件…"){onFallbackFile()}.buttonStyle(.careQuiet)}
                }
            }
            SubscriptionAddForm(forTransit:forTransit,onSubmit:{submitting=true;errorMessage=""}).environmentObject(m)
            HStack {
                if submitting && m.busy {Text("正在连接订阅地址并校验节点列表…").font(.caption).foregroundStyle(.secondary)}
                Spacer()
                Button(submitting && m.busy ? "取消读取":"取消"){
                    if submitting && m.busy {m.cancel()}
                    submitting=false;dismiss()
                }.buttonStyle(.careQuiet).keyboardShortcut(.cancelAction)
            }
        }.padding(24).frame(width:500).textFieldStyle(.roundedBorder).tint(.careAccent)
            .onChange(of:m.subscriptionImportSerial) {_,_ in
                if submitting {submitting=false;errorMessage="";dismiss()}
            }
            .onChange(of:m.busy) {_,running in
                if !running && submitting {
                    submitting=false
                    if m.failed {errorMessage=m.progress.isEmpty ? "无法读取订阅地址，请检查网络或改用本机节点文件导入。":m.progress}
                }
            }
    }
}

struct StaticProxyAddSheet:View {
    @EnvironmentObject var m:Controller
    var forTransit=false
    var dismiss:()->Void
    @State private var raw=""
    @State private var showRaw=false
    @State private var protocolKind="socks5"
    @State private var name=""
    @State private var submitting=false
    @State private var errorMessage=""

    private var preview:StaticProxyPreview {
        StaticProxyParser.preview(raw,protocolKind:protocolKind)
    }
    private var hasExplicitScheme:Bool {
        let lower=raw.trimmingCharacters(in:.whitespacesAndNewlines).lowercased()
        return lower.hasPrefix("socks5://") || lower.hasPrefix("socks5h://") || lower.hasPrefix("http://")
    }
    private var canSubmit:Bool {
        if m.busy {return false}
        if case .valid = preview {return true}
        return false
    }

    var body:some View {
        VStack(alignment:.leading,spacing:14) {
            Text(forTransit ? "为中转添加静态代理":"添加静态代理").font(.title3.weight(.semibold))
            Text("支持 IPRoyal 等静态住宅／ISP 代理，直接粘贴 IP:端口:账号:密码、账号:密码@IP:端口 或 socks5://／http:// 链接。账号密码仅保存在当前环境的私有文件（0600），不写入操作记录。")
                .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)

            if !errorMessage.isEmpty {
                CareBanner(title:"静态代理没有保存成功",detail:errorMessage,tone:.danger) {EmptyView()}
            }

            VStack(alignment:.leading,spacing:6) {
                Text("代理地址").font(.callout.weight(.medium))
                HStack(spacing:8) {
                    Group {
                        if showRaw {TextField("粘贴 IP:端口:账号:密码（或 socks5://…）",text:$raw)}
                        else {SecureField("粘贴 IP:端口:账号:密码（或 socks5://…）",text:$raw)}
                    }
                    Button{showRaw.toggle()}label:{Image(systemName:showRaw ? "eye.slash":"eye")}.buttonStyle(.plain).help(showRaw ? "隐藏代理地址与密码":"显示代理地址与密码")
                }
            }

            VStack(alignment:.leading,spacing:6) {
                HStack(spacing:10) {
                    Text("代理协议").font(.callout.weight(.medium))
                    CareSegmented(title:"代理协议",options:[("socks5","SOCKS5（推荐）"),("http","HTTP")],selected:protocolKind,disabled:m.busy || hasExplicitScheme,width:220) {
                        protocolKind=$0
                    }
                    Spacer(minLength:0)
                }
                Text(hasExplicitScheme ? "已按粘贴的链接协议自动识别；如需更换协议，请改写前缀或直接粘贴 IP:端口:账号:密码。":"在 IPRoyal 后台切换 SOCKS5 与 HTTP|HTTPS 时端口号会变化（常见 12324／12323），请保持一致。")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            }

            VStack(alignment:.leading,spacing:6) {
                Text("节点名称（选填）").font(.callout.weight(.medium))
                TextField("例如 IPRoyal-US-ISP（带上 US／JP 等可自动预选国家）",text:$name)
            }

            previewCard

            Label("SOCKS5／HTTP 外层未加密，建议搭配「两跳中转」：第一跳用机场订阅或中转池，第二跳固定用此静态代理落地。",systemImage:"info.circle")
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)

            HStack(spacing:10) {
                Button {
                    submitting=true;errorMessage=""
                    m.addManualStaticProxy(raw:raw,protocolKind:protocolKind,name:name,forTransit:forTransit)
                } label:{
                    HStack(spacing:6) {
                        if submitting && m.busy {CareSpinner(color:.white,lineWidth:1.8).frame(width:13,height:13)}
                        else {Image(systemName:"checkmark.shield")}
                        Text(submitting && m.busy ? "正在保存…":"保存并填入草稿")
                    }
                }.buttonStyle(.carePrimary).disabled(!canSubmit)
                Spacer(minLength:0)
                Button("取消") {
                    raw="";showRaw=false;submitting=false;dismiss()
                }.buttonStyle(.careQuiet).keyboardShortcut(.cancelAction)
            }
        }
        .padding(24).frame(width:520).textFieldStyle(.roundedBorder).tint(.careAccent)
        .onChange(of:raw) {_,newValue in
            errorMessage=""
            if case .valid(_,_,_,_,let detected) = StaticProxyParser.preview(newValue,protocolKind:protocolKind),let detected,detected != protocolKind {
                protocolKind=detected
            }
        }
        .onChange(of:m.manualNodeImportSerial) {_,_ in
            raw="";showRaw=false;name=""
            if submitting {submitting=false;errorMessage="";dismiss()}
        }
        .onChange(of:m.env) {_,_ in raw="";showRaw=false;name=""}
        .onDisappear {raw="";showRaw=false}
        .onChange(of:m.busy) {_,running in
            if !running && submitting {
                submitting=false
                if m.failed {errorMessage=m.progress.isEmpty ? "静态代理校验未通过，请核对格式和端口后重试。":m.progress}
            }
        }
    }

    @ViewBuilder private var previewCard:some View {
        switch preview {
        case .empty:
            EmptyView()
        case .valid(let proto,let server,let port,let hasAuth,_):
            HStack(spacing:8) {
                Image(systemName:"checkmark.circle.fill").foregroundStyle(Color.careAccent)
                Text("将保存：\(proto == "http" ? "HTTP" : "SOCKS5") · \(server):\(port) · \(hasAuth ? "含账号密码认证" : "不含账号密码")")
                    .font(.caption.monospaced()).foregroundStyle(.primary).lineLimit(1).truncationMode(.middle)
                Spacer(minLength:0)
            }
            .padding(.horizontal,10).padding(.vertical,7)
            .background(Color.careAccent.opacity(0.08),in:RoundedRectangle(cornerRadius:8,style:.continuous))
        case .warning(let text):
            HStack(alignment:.top,spacing:8) {
                Image(systemName:"exclamationmark.triangle.fill").foregroundStyle(.orange)
                Text(text).font(.caption).foregroundStyle(.orange).fixedSize(horizontal:false,vertical:true)
                Spacer(minLength:0)
            }
            .padding(.horizontal,10).padding(.vertical,7)
            .background(Color.orange.opacity(0.08),in:RoundedRectangle(cornerRadius:8,style:.continuous))
        case .hint(let text):
            HStack(alignment:.top,spacing:8) {
                Image(systemName:"text.badge.checkmark").foregroundStyle(.secondary)
                Text(text).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                Spacer(minLength:0)
            }
            .padding(.horizontal,10).padding(.vertical,7)
            .background(Color.primary.opacity(0.04),in:RoundedRectangle(cornerRadius:8,style:.continuous))
        }
    }
}
