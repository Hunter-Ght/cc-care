import SwiftUI
import AppKit

// Native mixed-state checkbox: a partially selected group is visibly distinct.
struct StorageShortcut:NSViewRepresentable {
    let title:String;let state:NSControl.StateValue;let enabled:Bool;let action:(Bool)->Void
    func makeCoordinator()->Coordinator {Coordinator(action)}
    func makeNSView(context:Context)->NSButton {let button=NSButton(checkboxWithTitle:title,target:context.coordinator,action:#selector(Coordinator.click(_:)));button.allowsMixedState=true;return button}
    func updateNSView(_ button:NSButton,context:Context) {button.title=title;button.state=state;button.isEnabled=enabled;context.coordinator.action=action}
    class Coordinator:NSObject {var action:(Bool)->Void;init(_ action:@escaping (Bool)->Void){self.action=action};@objc func click(_ sender:NSButton){action(sender.state != .off)}}
}

struct CareStorageItem:Decodable,Identifiable {
    let id:String;let kind:String;let category:String;let relative:String;let environment:String;let version:String
    let bytes:Int64;let files:Int;let measured:Bool;let deletable:Bool;let reason:String
    let ordinaryDeletable:Bool?;let requiresRetirement:Bool?
    /// current / undo / stale / unknown for program files, data for backups and caches.
    let usage:String?
    var usageTitle:String? {switch usage {case "current":return "正在使用";case "undo":return "用于撤销上一步";case "stale":return "已失效";case "unknown":return "待核实";default:return nil}}
    var title:String {kind=="backup" ? "资料备份 · "+String(relative.split(separator:"/").last ?? "") : category+(version.isEmpty ? "":" · "+version)}
}
struct CareStorageUsage:Decodable {let current:Int64;let undo:Int64;let stale:Int64;let unknown:Int64;let data:Int64}
struct CareStorageReport:Decodable {let mode:String?;let retiredHistoryCount:Int?;let scannedAt:String;let totalBytes:Int64;let reclaimableBytes:Int64;let items:[CareStorageItem];let warnings:[String];let scope:String;let usageBytes:CareStorageUsage?}
struct CareStoragePreview:Decodable {let mode:String?;let retiredHistoryCount:Int?;let id:String;let items:[CareStorageItem];let bytes:Int64;let permanent:Bool}

@MainActor extension Controller {
    var storageOrdinaryItems:[CareStorageItem] {storageReport?.items.filter{$0.deletable && ($0.ordinaryDeletable ?? true) && !["backup","incident","cache","history"].contains($0.kind)} ?? []}
    func storageItems(extra:Bool)->[CareStorageItem] {
        let ordinary=Set(storageOrdinaryItems.map(\.id))
        return extra ? (storageReport?.items.filter{$0.deletable && $0.kind != "cache" && !ordinary.contains($0.id)} ?? []):storageOrdinaryItems
    }
    func storageGroupState(extra:Bool)->NSControl.StateValue {
        let rows=storageItems(extra:extra),count=rows.filter{storageSelection.contains($0.id)}.count
        return count==0 ? .off:count==rows.count ? .on:.mixed
    }
    func storageGroupSelected(extra:Bool)->Bool {let rows=storageItems(extra:extra);return !rows.isEmpty && rows.allSatisfy{storageSelection.contains($0.id)}}
    func selectStorageGroup(extra:Bool,selected:Bool) {
        guard !busy else{return}
        let rows=storageItems(extra:extra).sorted{($0.kind=="history" ? 0:1)<($1.kind=="history" ? 0:1)}
        if selected {for row in rows {setStorageItem(row,selected:true)}}
        else {for row in rows {storageSelection.remove(row.id)}}
        storagePreview=nil
    }
    func setStorageItem(_ item:CareStorageItem,selected:Bool) {
        guard !busy,item.deletable else{return}
        if selected {
            let history=storageReport?.items.first{$0.kind=="history" && $0.deletable}
            let needsHistory=item.requiresRetirement==true && history != nil && !storageSelection.contains(history!.id)
            guard storageSelection.count+(storageSelection.contains(item.id) ? 0:1)+(needsHistory ? 1:0)<=200 else {progress="每批最多选择 200 项，请先清理这一批。";return}
            if needsHistory {storageSelection.insert(history!.id)}
            storageSelection.insert(item.id)
        } else {
            storageSelection.remove(item.id)
            if item.kind=="history" {for row in storageReport?.items.filter({$0.requiresRetirement==true}) ?? [] {storageSelection.remove(row.id)}}
        }
        storagePreview=nil
    }
    var selectedStorageCount:Int {storageReport?.items.filter{$0.kind != "history" && storageSelection.contains($0.id)}.count ?? 0}
    var selectedStorageBytes:Int64 {storageReport?.items.filter{storageSelection.contains($0.id)}.reduce(Int64(0)){$0+$1.bytes} ?? 0}
    func refreshStorage() {guard !busy else{return};storagePreview=nil;run(["desktop","storage-scan","overview"])}
    func previewStorage() {
        guard !busy,!storageSelection.isEmpty else{return}
        var input:[String:Any] = ["items":Array(storageSelection).sorted()]
        if storageReport?.items.contains(where:{$0.kind=="history" && storageSelection.contains($0.id)})==true {input["mode"]="stable"}
        guard let data=try? JSONSerialization.data(withJSONObject:input),let json=String(data:data,encoding:.utf8) else{return}
        storagePreview=nil;run(["desktop","storage-plan",json])
    }
    func consumeStorageResult(_ args:[String],_ json:String)->Bool {
        guard args.first=="desktop",args.count>1,args[1].hasPrefix("storage-"),let bytes=json.data(using:.utf8) else{return false}
        switch args[1] {
        case "storage-scan":
            guard let value=try? JSONDecoder().decode(CareStorageReport.self,from:bytes) else{failed=true;progress="存储报告无法读取，请重新扫描。";return true};let previous=storageSelection
            storageReport=value;storageSelection.formIntersection(Set(value.items.filter{ $0.deletable }.map(\.id)))
            if let acknowledgement=value.items.first(where:{$0.kind=="history"}),!storageSelection.contains(acknowledgement.id) {for row in value.items where row.requiresRetirement==true {storageSelection.remove(row.id)}}
            storagePreview=nil
            if previous != storageSelection {dataReadMessages["storage-scan"]="部分文件已变化或需要保留，相关选择已取消。"}
        case "storage-plan":
            guard let value=try? JSONDecoder().decode(CareStoragePreview.self,from:bytes) else{failed=true;progress="清理预览无法读取，请重新扫描。";return true};storagePreview=value;storageSheet=true
        case "storage-apply":
            storagePreview=nil;storageSelection=[];storageReport=nil;resultSummary="所选内容已清理。账号、聊天和当前程序保留。";refreshStorage()
        default:break
        }
        return true
    }
}

extension MainView {
    func dataReadActive(_ key:String)->Bool {m.readingData.contains(key) || !(m.dataReadMessages[key] ?? "").isEmpty || m.dataReadDates[key] != nil}
    /// Read progress and last update as one padded row for the inside of a CareGroup.
    @ViewBuilder func dataReadStatus(_ key:String)->some View {
        if dataReadActive(key) {
            VStack(alignment:.leading,spacing:3) {
                if m.readingData.contains(key) {
                    HStack {ProgressView().controlSize(.small);Text(m.dataReadMessages[key] ?? "正在读取…").font(.callout);Spacer();Button("取消读取"){m.cancelDataRead(key)}.controlSize(.small)}
                } else if let message=m.dataReadMessages[key],!message.isEmpty {Text(message).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)}
                if let date=m.dataReadDates[key] {Text("上次更新："+date.formatted(date:.omitted,time:.standard)).font(.caption).foregroundStyle(.secondary)}
            }.padding(.horizontal,CareMetrics.rowInset).padding(.vertical,8).frame(maxWidth:.infinity,alignment:.leading)
        }
    }
    var storageActionBar:some View {
        HStack(spacing:12) {
            Text("已选 \(m.selectedStorageCount) 项 · "+dataSize(m.selectedStorageBytes)).font(.callout.weight(.medium)).monospacedDigit().contentTransition(.numericText())
            Spacer()
            Button("取消全部选择"){m.storageSelection=[];m.storagePreview=nil}.buttonStyle(.careQuiet).disabled(m.busy || m.storageSelection.isEmpty)
            Button("预览清理所选…"){m.previewStorage()}.buttonStyle(.carePrimary).disabled(m.busy || !m.readingData.isEmpty || m.storageSelection.isEmpty)
        }.padding(.horizontal,28).padding(.vertical,11).background(.bar).overlay(alignment:.top){Divider()}
    }
    var storagePage:some View {
        let scanning=m.readingData.contains("storage-scan")
        return VStack(alignment:.leading,spacing:CareMetrics.pageSpacing) {
            CareSubpage(back:backTitle(.settings),title:"程序与存储",lead:"扫描这台 Mac 上已有的 CC Care 目录，老版本留下的文件也会列出。不下载、不停止保护；清理前先预览。",onBack:{goBack(.settings)}) {
                CareGroup(title:"概览",trailing:{Button("重新扫描",systemImage:"arrow.clockwise"){m.refreshStorage()}.controlSize(.small).disabled(m.busy || scanning)}) {
                    if dataReadActive("storage-scan") || dataReadActive("storage-plan") {
                        dataReadStatus("storage-scan")
                        dataReadStatus("storage-plan")
                        if m.storageReport != nil {CareDivider()}
                    }
                    if !m.storageAutoPruneNote.isEmpty {CareText(m.storageAutoPruneNote);CareDivider()}
                    if let report=m.storageReport {
                        CareRow("已扫描目录",dataSize(report.totalBytes))
                        if let usage=report.usageBytes {
                            CareDivider()
                            CareUsageBar(segments:[("正在使用",usage.current,Color.careAccent),("撤销备用",usage.undo,Color.careAccent.opacity(0.45)),("其他资料",usage.data,Color.secondary.opacity(0.35)),("待核实",usage.unknown,Color.orange.opacity(0.6)),("已失效",usage.stale,Color.secondary.opacity(0.15))],format:dataSize)
                            CareDivider()
                            CareRow("正在使用",dataSize(usage.current),help:"当前环境、后台保护、打开的窗口和本 App 用到的程序")
                            CareDivider()
                            CareRow("用于撤销上一步",dataSize(usage.undo),help:"每个受管文件保留上一版，撤销最近一次修改时用到；下一次修改后自动变为已失效")
                            CareDivider()
                            CareRow("已失效",dataSize(usage.stale),help:"没有任何设置、窗口或撤销记录还会用到；准备完成后会自动清理旧程序副本")
                            if usage.unknown>0 {CareDivider();CareRow("待核实",dataSize(usage.unknown),help:"归属或使用关系暂时无法确认，保留")}
                        }
                        CareDivider()
                        CareRow("可清理",dataSize(report.reclaimableBytes),help:"可精简的程序与旧备份")
                        if !report.warnings.isEmpty {CareDivider();CareText(report.warnings.joined(separator:"\n"))}
                        if report.items.isEmpty {CareDivider();CareText("没有发现需要管理的程序文件或资料备份。")}
                    } else if !scanning {CareText("尚未扫描。点击“重新扫描”查看已有存储。")}
                }
                if let report=m.storageReport {
                    CareGroup(title:"快速选择") {
                        VStack(alignment:.leading,spacing:3) {
                            StorageShortcut(title:"勾选普通可清理项",state:m.storageGroupState(extra:false),enabled:!m.busy && !m.storageItems(extra:false).isEmpty) {m.selectStorageGroup(extra:false,selected:$0)}.frame(height:22)
                            Text("选中普通可清理的程序文件，保留近期回退。").font(.caption).foregroundStyle(.secondary).padding(.leading,20)
                        }.padding(.horizontal,CareMetrics.rowInset).padding(.vertical,8).frame(maxWidth:.infinity,alignment:.leading)
                        CareDivider()
                        VStack(alignment:.leading,spacing:3) {
                            StorageShortcut(title:"再勾选旧回退与备份",state:m.storageGroupState(extra:true),enabled:!m.busy && !m.storageItems(extra:true).isEmpty) {m.selectStorageGroup(extra:true,selected:$0)}.frame(height:22)
                            Text("再选中旧程序和资料备份；当前程序、账号和聊天保留。").font(.caption).foregroundStyle(.secondary).padding(.leading,20)
                        }.padding(.horizontal,CareMetrics.rowInset).padding(.vertical,8).frame(maxWidth:.infinity,alignment:.leading)
                        if report.items.contains(where:{$0.kind=="history" && m.storageSelection.contains($0.id)}) {CareDivider();CareText("本次选择包含旧回退所需的文件。清理后将无法使用相应旧回退，确认页会列出范围。")}
                        CareDivider()
                        CareMore("这些选项会选中什么？") {
                            note("“勾选普通可清理项”选中可清理的程序文件，保留近期回退；不选择备份或浏览器缓存。“再勾选旧回退与备份”在已有选择上增加可精简的旧程序和备份：当前程序、账号和聊天保留，选中的旧回退将无法继续使用。两个选项只帮你选择下方文件，可继续逐项调整。")
                            note("这里是文件大小。新的程序副本按 APFS 写时复制保存，相同内容共用磁盘空间，所以实际占用和清理后释放的空间通常更少。无法核实的目录会显示原因。浏览器缓存单独选择，每批最多 200 项。")
                        }
                        CareDivider()
                        Toggle("显示仍需保留和待核实的内容",isOn:$m.storageShowProtected).padding(.horizontal,CareMetrics.rowInset).padding(.vertical,10)
                    }
                    ForEach(["plugin","desktop","runtime","download","backup","incident","cache","discard","other"],id:\.self) {kind in
                        storageGroup(report,kind:kind)
                    }
                }
            }
        }.task {if m.storageReport==nil && !m.busy {m.refreshStorage()}}
        .sheet(isPresented:$m.storageSheet) {storagePreviewSheet}
    }
    @ViewBuilder private func storageGroup(_ report:CareStorageReport,kind:String)->some View {
        let all=report.items.filter{$0.kind==kind}
        let shown=all.filter{$0.deletable || m.storageShowProtected}
        if !all.isEmpty {
            CareGroup(title:(all.first?.category ?? "存储")+" · \(all.count) 项",detail:dataSize(all.reduce(Int64(0)){$0+$1.bytes})) {
                if shown.isEmpty {CareText("这些内容仍被使用或暂不能确认可删除。开启“显示仍需保留和待核实的内容”查看原因。")}
                ForEach(Array(shown.enumerated()),id:\.element.id) {index,item in
                    if index>0 {CareDivider()}
                    VStack(alignment:.leading,spacing:3) {
                        Toggle(isOn:Binding(get:{m.storageSelection.contains(item.id)},set:{m.setStorageItem(item,selected:$0)})) {
                            HStack {Text(item.title).font(.callout);Spacer();Text(item.measured ? dataSize(item.bytes):"占用未核实").font(.caption).foregroundStyle(.secondary)}
                        }.toggleStyle(.checkbox).disabled(m.busy || !item.deletable)
                        if !item.environment.isEmpty {Text("环境："+m.environmentTitle(item.environment)).font(.caption).foregroundStyle(.secondary).padding(.leading,20)}
                        if let usage=item.usageTitle {Text(usage).font(.caption.weight(.medium)).foregroundStyle(item.usage=="stale" ? Color.secondary:Color.primary).padding(.leading,20)}
                        if !item.reason.isEmpty {Text(item.reason).font(.caption).foregroundStyle(.secondary).lineLimit(2).textSelection(.enabled).padding(.leading,20)}
                        Text(item.relative).font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(2).textSelection(.enabled).padding(.leading,20)
                    }.padding(.horizontal,CareMetrics.rowInset).padding(.vertical,8).frame(maxWidth:.infinity,alignment:.leading)
                }
            }
        }
    }
    private var storagePreviewSheet:some View {
        CareSheet(title:"确认清理范围",lead:m.storagePreview.map{"共 \($0.items.filter{$0.kind != "history"}.count) 项 · "+dataSize($0.bytes)} ?? "",width:540) {
            if let preview=m.storagePreview {
                if preview.mode=="stable" {CareBanner("进一步精简：将放弃 \(preview.retiredHistoryCount ?? 0) 条旧回退记录对应的恢复能力。",detail:"当前程序和资料保留，浏览器缓存以本次勾选为准。")}
                ScrollView {VStack(alignment:.leading,spacing:10) {ForEach(preview.items.filter{$0.kind != "history"}) {item in
                    VStack(alignment:.leading,spacing:2) {Text(item.title).font(.callout);Text(item.kind=="history" ? "保留操作记录，取消旧回退":item.relative).font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(2).textSelection(.enabled)}
                }}.frame(maxWidth:.infinity,alignment:.leading)}.frame(maxHeight:300)
                note("永久删除所选内容，不创建副本。清掉的旧程序可以重新下载或重新准备。资料备份删除后不能恢复；执行前会再次检查使用关系。若备份正在使用或有未完成操作，会停止并提示。路径无法核实时不会删除。")
                note("选择缓存时需先退出专用 Firefox，不会替你关闭窗口。旧故障备份也会永久删除；已放弃的旧回退不能继续使用。")
            }
        } footer: {
            Button("取消"){m.storageSheet=false}.buttonStyle(.careQuiet).keyboardShortcut(.cancelAction)
            Spacer()
            if let preview=m.storagePreview {Button("永久清理所选内容",role:.destructive){m.storageSheet=false;m.run(["desktop","storage-apply",preview.id])}.buttonStyle(.careDanger).disabled(m.busy)}
        }
    }
}

struct LocalDataRow:Decodable,Identifiable {
    let kind:String;let rel:String;let label:String;let supported:Bool;let present:Bool;let files:Int;let bytes:Int64
    var id:String{rel}
}
struct LocalBackup:Decodable,Identifiable {
    let id:String;let kind:String;let createdAt:String;let files:Int;let bytes:Int64;let state:String
    var displayTitle:String {if state != "verified" {return "未完成的备份（只能删除）"};switch kind {case "恢复使用资料":return "恢复前的资料";case "备份使用资料":return "手动备份";case "导入的资料":return "从文件导入的资料";default:return kind+"前"}}
}
struct ExternalDataRow:Decodable,Identifiable {let label:String;let present:Bool;let scope:String;var id:String{label}}
struct PortableTemporary:Decodable {let count:Int;let needsCleanup:Bool}
struct LocalDataReport:Decodable {let temporary:PortableTemporary?;let environment:String;let rows:[LocalDataRow];let backups:[LocalBackup];let interrupted:Bool;let external:[ExternalDataRow]}
struct LocalDataTarget:Decodable,Identifiable {let rel:String;let label:String;let files:Int;let bytes:Int64;let present:Bool;let willRestore:Bool;var id:String{rel}}
struct LocalDataPreview:Decodable {let id:String;let environment:String;let kind:String;let title:String;let targets:[LocalDataTarget];let backupID:String;let recoveryAction:String?;let permanentDeletion:Bool?}

struct AuditStorage:Decodable,Identifiable {let id:String;let label:String;let path:String;let present:Bool;let status:String;let files:Int;let bytes:Int64;let truncated:Bool}
struct AuditProfile:Decodable,Identifiable {let id:String;let label:String;let path:String;let present:Bool;let status:String;let storage:[AuditStorage]}
struct AuditExternal:Decodable,Identifiable {let id:String;let label:String;let path:String;let present:Bool;let status:String;let scope:String;let profiles:[AuditProfile];let storage:[AuditStorage]}
struct AuditSource:Decodable,Identifiable {let id:String;let label:String;let present:Bool?;let status:String}
struct AuditAuthentication:Decodable {let loginState:String;let sources:[AuditSource];let notes:[String]}
struct AuditOwnership:Decodable {let settingsPinned:Bool;let inspection:String;let rows:[AuditStorage];let notes:[String]}
struct LocalDataAudit:Decodable {let environment:String;let ownership:AuditOwnership?;let external:[AuditExternal];let authentication:AuditAuthentication}

@MainActor extension Controller {
    /// Other AI tools forwarded to this environment lose their network while its protection is stopped.
    func appRoutingStopNote(_ env:String)->String {
        guard let tools=appRouting?.tools(for:env),!tools.isEmpty else{return ""}
        return "\n\n"+tools.joined(separator:"、")+" 也通过这个环境上网，停止期间会断网，不会改走真实网络。"
    }
    func confirmationText(_ args:[String])->String {
        let text=baseConfirmationText(args)
        if workbenchCanStop,args==["desktop-update"] || args==["desktop-setup"] || args==["desktop-save-restart"] || args==["desktop-transit-refresh"] || args==["desktop-dev-accel-save"] {return text+appRoutingStopNote(env)}
        return text
    }
    private func baseConfirmationText(_ args:[String])->String {
        if args.count==3,args[0]=="desktop",["tool-exit-stop","tool-exit-remove","tool-exit-discard"].contains(args[1]) {
            let name=toolExits.first{$0.exit==args[2]}?.label ?? "这个专用出口"
            let users=appRouting?.routes.filter{$0.env==args[2]}.compactMap{r in appRouting?.apps.first{$0.id==r.app}?.title} ?? []
            if args[1]=="tool-exit-stop" {return "停止“"+name+"”。"+(users.isEmpty ? "现在没有工具在用它。":users.joined(separator:"、")+" 会断网，不会改走真实网络，直到重新启动或改用别的出口。")+"不影响任何 Claude 环境。"}
            return "删除“"+name+"”：移除它的节点副本和后台服务。不影响 Claude 环境、订阅和日常 Clash。"+(users.isEmpty ? "":"\n\n"+users.joined(separator:"、")+" 还在用它，删除会被拒绝；请先改用别的出口或恢复默认。")
        }
        if args==["desktop-update"] || (args==["desktop-setup"] && dedicatedEngine) {
            return (args==["desktop-update"] ? "CC Care 更新后，“"+configurationTitle+"”的后台保护还在用旧程序。":"")+"确认后依次完成："+setupRunSteps.joined(separator:" → ")+"。通常一两分钟，出错会停在那一步并说明原因。\n\n"+(workbenchCanStop ? DesktopText.runKeepsClaudeTasks+"\n\n":"")+"节点、账号和设备身份保留；不改 Clash 和 Mac 的网络设置。"
        }
        if args==["desktop-save-restart"] {
            let stop=configured && workbenchCanStop
            let prepareLabel=isContainerBackend ? "准备浏览器与保护":"准备专用程序"
            return "确认后依次完成："+((stop ? ["停止保护"]:[])+["保存这套连接",prepareLabel,"写入后台设置","启动保护并检查连接"]).joined(separator:" → ")+"。通常一两分钟，出错会停在那一步并说明原因。\n\n"+(stop ? DesktopText.runKeepsClaudeTasks+"\n\n":"")+"账号和设备身份保留；不修改 Clash 订阅、TUN 或 Mac 的网络设置。"
        }
        if args.first=="desktop-switch-stop-all" {
            let target=args.count>1 ? environmentTitle(args[1]):configurationTitle
            return "将按安全顺序停止旧环境的隔离容器、专用 Firefox 和后台保护，再自动切换到“\(target)”。两边的账号、对话记录和节点都完整保留。"
        }
        if args.prefix(2)==["desktop","storage-apply"],let p=storagePreview,args.last==p.id {return (p.mode=="stable" ? "进一步精简：放弃 \(p.retiredHistoryCount ?? 0) 条旧回退对应的恢复能力。":"")+"将永久清理预览中的 \(p.items.count) 项内容，不再创建副本。所选资料备份删除后不能恢复；正在使用的程序、账号、聊天和设备身份保留。执行时会再次核对文件和使用关系。"}
        if args.first=="browser-protection-recheck",let name=args.last {
            if browserProgramNeedsRecovery {return "请先保存专用 Firefox 中未提交的内容。将退出“"+environmentTitle(name)+"”的专用 Firefox，确认退出后重启保护并重新检查。CLI 和 VSCode 窗口保留，专用连接会短暂中断；账号、Cookie、指纹和节点保留，不改 Clash。"}
            return "请先退出“"+environmentTitle(name)+"”的专用 Firefox。确认已退出后，重新启动这个环境的保护，再检查程序、账号和实际出口。专用连接会短暂中断；不清理账号、Cookie、指纹或节点，也不改 Clash。"
        }
        if args.prefix(2)==["desktop","private-engine-apply"],args.last==privatePreparePlanID,!privatePreparePlanID.isEmpty {return "保存刚才预览的这套连接，然后自动准备专用程序、写入后台设置，再启动保护并检查连接。通常一两分钟，出错会停在那一步并说明原因。不修改 Clash 订阅、TUN 或 Mac 的网络设置。"}
        if args.prefix(2)==["guard","stop"],let i=args.firstIndex(of:"--env"),args.indices.contains(i+1) {return "停止“"+environmentTitle(args[i+1])+"”的保护。已打开的 VSCode、终端和网页版里的 Claude 会断开。账号、节点和工作资料都保留；不会恢复系统 DNS/IPv6。其他环境不会停止。"+appRoutingStopNote(args[i+1])}
        if args.prefix(2)==["desktop","browser-close"],let name=args.last {return "退出“"+environmentTitle(name)+"”的专用 Firefox。请先确认没有未提交的内容；浏览器登录资料会保留。"}
        if args.prefix(2)==["desktop","deployment-apply"],dedicatedEngine {return "只写入刚才预览的专用启动器和后台保护设置，并保存修改记录。不会写入 Clash 脚本，也不需要重载 Clash；完成后启动保护并检查连接。"}
        if args.prefix(2)==["desktop","system-apply"] {
            return (networkPlanIsRestore ? "将恢复下面预览的 Mac 网络设置。":"将修改下面预览的 Mac 网络设置。")+"\n\n"+networkSummary+"\n\n执行前自动保存当前值；macOS 随后会要求管理员授权。这会影响所选网络上的其他应用。"
        }
        guard args.prefix(2)==["desktop","data-apply"],let p=dataPreview,p.environment==env,args.last==p.id else{return DesktopText.confirmation(args)}
        if p.permanentDeletion==true {return p.kind=="recover" ? "将继续完成上次中断的备份删除。剩余备份文件会被永久移除，无法还原；当前 Claude 资料和其他备份不会删除。":"将永久删除预览中选中的这一份备份，不创建副本。删除后无法再用它恢复资料；当前 Claude 资料和其他备份不会删除。"}
        if p.kind=="restore" {return "将先备份当前资料，再替换刚才预览中的位置。备份当时不存在的位置会还原为无资料。发现新改动时停止；钥匙串和设备身份保留。"}
        if p.kind=="backup" {return "将加密备份刚才预览的资料，验证通过后加入备份列表。正在使用的资料保留。"}
        if p.kind=="recover" {return "将按中断记录撤回未完成改动，或为已提交的操作完成收尾。发现新资料时停止，不覆盖后来新增的内容。"}
        return "将先创建并验证加密备份，再清理刚才列出的位置。资料有新改动时会停止；钥匙串和设备身份保留。"
    }
    var selectedBackupUsable:Bool {dataReport?.backups.first(where:{$0.id==dataBackup})?.state == "verified"}
    func transferData(importing:Bool) {
        guard !busy else{return}
        guard transferPassword.count>=12 && transferPassword.utf8.count<=1024 else{progress="请输入至少 12 个字符的密码。密码过长时请适当缩短。";return}
        var options:[String:Any] = ["password":transferPassword]
        if importing {let panel=NSOpenPanel();panel.canChooseDirectories=false;panel.allowsMultipleSelection=false;panel.message="选择你信任的 CC Care 加密资料包";guard panel.runModal() == .OK,let url=panel.url else{return};options["source"]=url.path}
        else {guard selectedBackupUsable else{return};let categories=[transferHistory ? "history":nil,transferSkills ? "skills":nil,transferSettings ? "settings":nil].compactMap{$0};guard !categories.isEmpty else{progress="至少选择一类要导出的资料。";return};let panel=NSSavePanel();panel.nameFieldStringValue="CC Care-资料.cacpack";panel.message="选择一个新文件；不会覆盖已有资料包";guard panel.runModal() == .OK,let url=panel.url else{return};options["destination"]=url.path;options["backupID"]=dataBackup;options["categories"]=categories}
        guard let bytes=try? JSONSerialization.data(withJSONObject:options),let input=String(data:bytes,encoding:.utf8) else{return}
        transferPassword=""
        run(["desktop",importing ? "data-import":"data-export",env],input:input)
    }
    func previewLocalData(_ kind:String? = nil) {
        dataPreview=nil
        let value=["kind":kind ?? dataChoice,"backup":dataBackup]
        guard let bytes=try? JSONSerialization.data(withJSONObject:value),let json=String(data:bytes,encoding:.utf8) else{return}
        run(["desktop","data-plan",env,json])
    }
    func consumeLocalData(_ action:String,_ json:String) {
        guard let bytes=json.data(using:.utf8) else{return}
        if action=="data-import",let value=(try? JSONSerialization.jsonObject(with:bytes)) as? [String:Any],let id=value["backupID"] as? String {dataBackup=id}
        if action=="data-audit",let value=try? JSONDecoder().decode(LocalDataAudit.self,from:bytes),value.environment==env {dataAudit=value}
        if action=="data-inventory",let value=try? JSONDecoder().decode(LocalDataReport.self,from:bytes),value.environment==env {
            dataReport=value
            if !value.backups.contains(where:{$0.id==dataBackup}) {dataBackup=""}
        }
        if action=="data-plan",let value=try? JSONDecoder().decode(LocalDataPreview.self,from:bytes),value.environment==env {dataPreview=value;dataSheet=true}
    }
}
extension MainView {
    func dataSize(_ bytes:Int64)->String {let f=ByteCountFormatter();f.countStyle = .file;f.allowsNonnumericFormatting=false;return f.string(fromByteCount:bytes)}
    func dataOperationHint(_ kind:String)->String {
        switch kind {
        case "browser":return "清除 CC Care 登录用 Firefox 的 Cookie、登录网页和辅助资料。下次网页登录需要重新验证。Claude 客户端和 macOS 钥匙串里的登录凭据会保留。"
        case "history":return "清除这个环境的 Claude 会话、输入历史和文件修改历史。技能、设置、计划和调试日志保留；VSCode 里的其他记录、云端记录和备份不在清除范围内。"
        case "logs":return "只清除当前 Claude 的 debug 调试日志。日志可能包含工作内容；聊天记录、登录和设置保留。"
        case "browser-cache":return "只清理专用 Firefox 已知的网页与启动缓存。Cookie、网站登录、书签和设置保留。"
        case "browser-sites":return "清除专用 Firefox 的 Cookie 和已知网站存储。网站通常需要重新登录；浏览器偏好、书签和已保存密码保留。完整范围以预览为准。"
        default:return "清理已知缓存、统计和用量记录。聊天、登录、技能、设置和设备身份保留。"
        }
    }
    func auditStatus(_ status:String)->String {
        switch status {case "present","available":return "已发现";case "not-inspected":return "未检查";case "unsupported":return "格式不支持";case "changed":return "检查时发生变化";case "invalid":return "格式无法解析";case "missing":return "未找到";case "unknown":return "尚未核验";case "unavailable":return "无法读取";case "skipped-link":return "链接位置，未读取";default:return status}
    }

    // MARK: Local data rows

    /// Data operations need a fresh inventory, no interrupted operation and an idle controller.
    var dataActionsBlocked:Bool {!m.configured || m.dataReport==nil || m.dataReport?.interrupted==true || m.busy}
    func dataValue(_ kinds:[String])->String {
        if m.readingData.contains("data-inventory"),m.dataReport?.rows.isEmpty != false {return "正在统计…"}
        guard let rows=m.dataReport?.rows.filter({kinds.contains($0.kind)}),!rows.isEmpty else {return ""}
        if rows.contains(where:{!$0.supported}) {return "需要人工检查"}
        let present=rows.filter(\.present)
        if present.isEmpty {return "尚无资料"}
        return "\(present.reduce(0){$0+$1.files}) 个文件 · "+dataSize(present.reduce(0){$0+$1.bytes})
    }
    var dataTotal:String {
        if m.readingData.contains("data-inventory"),m.dataReport?.rows.isEmpty != false {return "正在统计…"}
        guard let rows=m.dataReport?.rows.filter({["cache","logs","history","browser"].contains($0.kind) && $0.present}) else {return ""}
        return "共 "+dataSize(rows.reduce(0){$0+$1.bytes})
    }
    func cleanLocalData(_ kind:String) {m.dataChoice=kind;m.previewLocalData(kind)}
    private func dataBytes(_ kind:String)->Int64 {
        m.dataReport?.rows.filter{$0.kind==kind && $0.present}.reduce(Int64(0)){$0+$1.bytes} ?? 0
    }
    @ViewBuilder private var localDataBreakdownBar:some View {
        let segments:[(String,Int64,Color)]=[
            ("聊天记录",dataBytes("history"),Color.careAccent),
            ("缓存与用量",dataBytes("cache"),Color(red:0.14,green:0.45,blue:0.78)),
            ("调试日志",dataBytes("logs"),Color(red:0.78,green:0.46,blue:0.10)),
            ("专用 Firefox",dataBytes("browser"),Color(red:0.52,green:0.35,blue:0.74))
        ].filter{$0.1>0}
        let total=segments.reduce(Int64(0)){$0+$1.1}
        if total>0 {
            VStack(alignment:.leading,spacing:8) {
                GeometryReader {geo in
                    HStack(spacing:2) {
                        ForEach(Array(segments.enumerated()),id:\.offset) {_,seg in
                            let ratio=CGFloat(seg.1)/CGFloat(total)
                            RoundedRectangle(cornerRadius:3,style:.continuous)
                                .fill(seg.2)
                                .frame(width:max(6,(geo.size.width-CGFloat(max(0,segments.count-1))*2)*ratio))
                                .help(seg.0+" · "+dataSize(seg.1))
                        }
                    }
                }.frame(height:6)
                CareFlow(spacing:12) {
                    ForEach(Array(segments.enumerated()),id:\.offset) {_,seg in
                        HStack(spacing:5) {
                            Circle().fill(seg.2).frame(width:7,height:7)
                            Text(seg.0).font(.caption).foregroundStyle(.secondary)
                            Text(dataSize(seg.1)).font(.caption).foregroundStyle(.tertiary).monospacedDigit().contentTransition(.numericText())
                        }
                    }
                }
            }.padding(.horizontal,CareMetrics.rowInset).padding(.vertical,11)
        }
    }
    var localDataSection:some View {
        CareGroup(title:"这个环境的本机资料",detail:dataTotal,trailing:{
            Button(m.dataReport==nil ? "读取本机资料":"重新读取",systemImage:"arrow.clockwise"){m.run(["desktop","data-inventory",m.env])}.controlSize(.small).disabled(!m.configured || m.busy || m.readingData.contains("data-inventory"))
        }) {
            if dataReadActive("data-inventory") {dataReadStatus("data-inventory");CareDivider()}
            if m.dataReport==nil {CareText("还没有读到这个环境的本机资料。点击“读取本机资料”查看位置和占用。")}
            else {
                if dataBytes("history")+dataBytes("cache")+dataBytes("logs")+dataBytes("browser")>0 {
                    localDataBreakdownBar
                    CareDivider()
                }
                CareItemRow(icon:"bubble.left.and.text.bubble.right",title:"Claude 聊天记录",detail:"会话、输入历史和文件修改历史",value:dataValue(["history"])) {Button("清理…"){cleanLocalData("history")}.disabled(dataActionsBlocked)}
                CareDivider()
                CareItemRow(icon:"tray.full",title:"Claude 缓存与用量记录",detail:"聊天、登录、技能和设置保留",value:dataValue(["cache"])) {Button("清理…"){cleanLocalData("cache")}.disabled(dataActionsBlocked)}
                CareDivider()
                CareItemRow(icon:"ladybug",title:"调试日志",detail:"可能包含对话内容",value:dataValue(["logs"])) {Button("清理…"){cleanLocalData("logs")}.disabled(dataActionsBlocked)}
                CareDivider()
                CareItemRow(icon:"globe",title:"专用 Firefox",detail:"Cookie、网站登录和缓存",value:dataValue(["browser"])) {
                    Menu("清理") {
                        Button("只清缓存…"){cleanLocalData("browser-cache")}
                        Button("清网站登录资料…"){cleanLocalData("browser-sites")}
                        Divider()
                        Button("完全重置…",role:.destructive){cleanLocalData("browser")}
                    }.fixedSize().disabled(dataActionsBlocked)
                }
            }
            CareDivider()
            CareMore("资料位置与说明") {
                if let r=m.dataReport {
                    ForEach(r.rows){row in HStack(alignment:.top){VStack(alignment:.leading,spacing:3){Text(row.label).font(.callout);Text(row.rel).font(.caption.monospaced()).foregroundStyle(.secondary)};Spacer();Text(!row.supported ? "需要人工检查":row.present ? "\(row.files) 个文件 · \(dataSize(row.bytes))":"尚无资料").font(.caption).foregroundStyle(.secondary)}}
                }
                note("资料目录：~/.cac/envs/\(m.env)。清理前会自动生成并验证一份加密备份。先退出这个环境的 VSCode、Claude 和专用 Firefox；保护可以继续运行。")
                note("“Claude 使用资料”和“Firefox 网站资料”包含细分项目，占用不能重复相加。这里只显示位置和占用，不展示账号密码或 Cookie 内容；不会轮换设备身份，也不改代理、时区或网络设置。专用 VSCode 的资料随备份一起保存。")
            }
        }
    }

    // MARK: Backups

    func backupDate(_ value:String,fallback:String)->String {
        let parser=ISO8601DateFormatter();parser.formatOptions=[.withInternetDateTime,.withFractionalSeconds]
        let date=parser.date(from:value) ?? ISO8601DateFormatter().date(from:value)
        return date?.formatted(date:.abbreviated,time:.shortened) ?? DesktopText.record(fallback)
    }
    var backupsSection:some View {
        let backups=m.dataReport?.backups ?? []
        let shown=showAllBackups ? backups:Array(backups.prefix(4))
        return CareGroup(title:"备份",detail:"只保存在这台 Mac，用本机密钥加密",trailing:{
            HStack(spacing:8) {
                Button("从资料包导入…"){m.transferPassword="";m.transferSheet="import"}.buttonStyle(.careQuiet)
                Button("立即备份"){m.previewLocalData("backup")}.buttonStyle(.carePrimary)
            }.controlSize(.small).disabled(dataActionsBlocked || m.dataReport?.temporary?.needsCleanup==true)
        }) {
            if backups.isEmpty {CareText(m.dataReport==nil ? "读取本机资料后，这里会列出已有备份。":"还没有备份。清理前会暂存并验证一份可恢复副本；操作完成后每类只保留最近一份，完整备份需要你主动点击。")}
            ForEach(Array(shown.enumerated()),id:\.element.id) {index,backup in
                if index>0 {CareDivider()}
                let usable=backup.state=="verified"
                CareItemRow(icon:usable ? "archivebox":"archivebox.circle",title:backup.displayTitle,detail:backupDate(backup.createdAt,fallback:backup.id)+" · "+(usable ? dataSize(backup.bytes):"只能删除"),tone:usable ? .neutral:.attention) {
                    if usable {Button("恢复…"){m.dataBackup=backup.id;m.previewLocalData("restore")}.disabled(dataActionsBlocked)}
                    Menu {
                        if usable {Button("导出资料包…"){m.dataBackup=backup.id;m.transferPassword="";m.transferSheet="export"}.disabled(m.dataReport?.temporary?.needsCleanup==true)}
                        Divider()
                        Button("删除这份备份…",role:.destructive){m.dataBackup=backup.id;m.previewLocalData("purge")}
                    } label:{Image(systemName:"ellipsis")}.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().disabled(m.busy || m.dataReport?.interrupted==true).help("导出或删除这份备份")
                }
            }
            if backups.count>4 {CareDivider();Button(showAllBackups ? "只显示最近 4 份":"显示全部 \(backups.count) 份备份"){showAllBackups.toggle()}.buttonStyle(.plain).foregroundStyle(.careAccent).padding(.horizontal,CareMetrics.rowInset).padding(.vertical,10)}
            CareDivider()
            CareMore("备份怎么保护、包含什么") {
                note("备份用 AES-256-GCM 加密。密钥保存在这台 Mac 的 CC Care 资料目录，权限只给当前用户；它防止单独拿到备份文件的人直接读取，不能防住已控制当前用户的程序。")
                note("目录备份可能含网页登录资料或本地凭据文件；不包含 macOS 钥匙串、系统时区、其他浏览器、代理密码、CC Care 设备身份和后台设置。本地密钥丢失后无法解密。恢复前会先备份当前内容。")
                note("要带到另一台 Mac 或存到别处，在备份右侧的 ⋯ 里选择“导出资料包…”。资料包用你设置的密码保护，不包含账号登录、浏览器、设备身份和后台设置。")
            }
        }
    }

    // MARK: Preview and transfer sheets

    var dataPreviewSheet:some View {
        let p=m.dataPreview,valid=p?.environment==m.env
        return CareSheet(title:valid ? (p?.title ?? ""):"",lead:valid ? "这是这次预览的范围。文件或配置变化后，必须重新预览。":"",width:540) {
            if valid,let p {
                ScrollView {
                    VStack(alignment:.leading,spacing:0) {
                        ForEach(Array(p.targets.enumerated()),id:\.offset){index,t in
                            if index>0 {Divider()}
                            HStack(alignment:.top){VStack(alignment:.leading,spacing:3){Text(t.label).font(.callout);Text(t.rel).font(.caption.monospaced()).foregroundStyle(.secondary)};Spacer();Text(p.kind=="restore" ? (t.willRestore ? "还原备份中的资料":"还原为无资料") : t.present ? "\(t.files) 个文件 · \(dataSize(t.bytes))":"尚无资料").font(.caption).foregroundStyle(.secondary)}.padding(.vertical,7)
                        }
                    }
                }.frame(maxHeight:240)
                if ["cache","history","logs","browser","browser-cache","browser-sites"].contains(p.kind) {note(dataOperationHint(p.kind))}
                CareBanner("确认后会发生什么",detail:m.confirmationText(["desktop","data-apply",m.env,p.id]),tone:p.permanentDeletion==true ? .attention:.active)
            }
        } footer: {
            Button("取消"){m.dataSheet=false;m.dataPreview=nil}.buttonStyle(.careQuiet).keyboardShortcut(.cancelAction)
            Spacer()
            if valid,let p {
                let finishing=p.recoveryAction=="complete-backup-deletion"
                let label=finishing ? "继续完成备份删除":p.kind=="purge" ? "永久删除这份备份":p.kind=="backup" ? "创建这份备份":p.kind=="restore" ? "按预览恢复":p.kind=="recover" ? "恢复中断的操作":"备份后清理"
                if p.permanentDeletion==true {
                    Button(label){m.dataSheet=false;m.run(["desktop","data-apply",m.env,p.id])}.buttonStyle(.careDanger).disabled(m.busy)
                } else {
                    Button(label){m.dataSheet=false;m.run(["desktop","data-apply",m.env,p.id])}.buttonStyle(.carePrimary).disabled(m.busy)
                }
            }
        }
    }
    var transferSheetView:some View {
        let exporting=m.transferSheet=="export"
        let backup=m.dataReport?.backups.first{$0.id==m.dataBackup}
        return CareSheet(title:exporting ? "导出“"+(backup?.displayTitle ?? "所选备份")+"”为资料包":"从资料包导入",lead:exporting ? "文件可能包含聊天、代码和技能中的私人信息。只有勾选的资料会导出；登录凭据、浏览器、设备身份和代理配置不包含在内。设置只保留受支持的普通偏好。":"只导入你信任的资料。技能是给 Claude 的指令，恢复后可能影响它的行为。导入只新增一份备份，不会覆盖当前资料；之后还需单独预览恢复。",width:500) {
            if exporting {
                VStack(alignment:.leading,spacing:6) {Toggle("聊天记录",isOn:$m.transferHistory);Toggle("技能",isOn:$m.transferSkills);Toggle("普通设置",isOn:$m.transferSettings)}
                note("设置会过滤 hooks、环境变量、MCP 等执行或认证配置；恢复设置会替换该文件，务必先看预览。导出原文件合计最多 32 MiB，编码后的资料包最多 64 MiB。")
            }
            SecureField("资料包密码（至少 12 个字符）",text:$m.transferPassword).textFieldStyle(.roundedBorder)
            note("密码不保存，忘记后无法找回。")
        } footer: {
            Button("取消"){m.transferSheet="";m.transferPassword=""}.buttonStyle(.careQuiet).keyboardShortcut(.cancelAction)
            Spacer()
            Button(exporting ? "选择保存位置…":"选择资料包…"){m.transferSheet="";DispatchQueue.main.asyncAfter(deadline:.now()+0.3){m.transferData(importing:!exporting)}}
                .buttonStyle(.carePrimary).disabled(m.transferPassword.count<12 || m.busy || (exporting && (backup?.state != "verified" || !(m.transferHistory || m.transferSkills || m.transferSettings))))
        }
    }

    // MARK: Data outside this environment

    var residuePage:some View {
        CareSubpage(back:backTitle(.recovery),title:"环境外的残留",lead:"检查这个环境自己的资料目录，以及普通 Claude、浏览器和桌面版的公共位置。只读取，不清理文件，也不改变连接状态。",onBack:{goBack(.recovery)}) {
            CareGroup(title:"资料归属检查",detail:"公共目录存在，不代表当前环境使用了它",trailing:{action(m.dataAudit==nil ? "开始检查":"重新检查归属",["desktop","data-audit",m.env]).controlSize(.small).disabled(!m.configured)}) {
                if let report=m.dataAudit {
                    if let own=report.ownership {
                        CareItemRow(icon:own.settingsPinned ? "checkmark.circle":"exclamationmark.triangle",title:own.settingsPinned ? "配置指向此环境自己的 Claude 登录目录":"当前配置未使用受管独立登录目录",tone:own.settingsPinned ? .good:.attention)
                        ForEach(own.rows){entry in CareDivider();CareItemRow(icon:"folder",title:entry.label,detail:entry.path,value:auditStatus(entry.status)+(entry.truncated ? " · 只统计部分":""))}
                        ForEach(own.notes,id:\.self){CareText($0)}
                        CareDivider()
                    }
                    ForEach(report.authentication.sources){source in CareItemRow(icon:"key",title:source.label,value:auditStatus(source.status));CareDivider()}
                    ForEach(report.authentication.notes,id:\.self){CareText($0)}
                } else {CareText(m.configured ? "点击“开始检查”，检查这个环境的独立资料目录和登录来源。":"完成这个环境的设置后才能检查。")}
            }
            CareGroup(title:"环境外的 Claude 资料",detail:"只作提醒，不会阻止启动或断开保护") {
                if let report=m.dataAudit {
                    ForEach(Array(report.external.enumerated()),id:\.offset){index,item in
                        if index>0 {CareDivider()}
                        CareMore(item.label+" · "+auditStatus(item.status)) {
                            Text(item.path).font(.caption.monospaced()).textSelection(.enabled)
                            note(item.scope)
                            ForEach(item.profiles){profile in VStack(alignment:.leading,spacing:6){Text(profile.label+" · "+auditStatus(profile.status)).font(.callout.weight(.medium));Text(profile.path).font(.caption.monospaced());ForEach(profile.storage){entry in HStack{Text(entry.label);Spacer();Text(entry.status=="available" ? dataSize(entry.bytes)+(entry.truncated ? "（部分）":"") : auditStatus(entry.status)).foregroundStyle(.secondary)}}}.padding(.vertical,6)}
                            ForEach(item.storage){entry in HStack{Text(entry.label);Spacer();Text(entry.status=="available" ? dataSize(entry.bytes)+(entry.truncated ? "（部分）":"") : auditStatus(entry.status)).foregroundStyle(.secondary)}}
                        }
                    }
                } else if let r=m.dataReport {
                    ForEach(Array(r.external.enumerated()),id:\.offset){index,item in
                        if index>0 {CareDivider()}
                        CareItemRow(icon:item.present ? "smallcircle.filled.circle":"circle",title:item.label,value:item.present ? "找到常见目录":"未找到常见目录")
                    }
                } else {CareText("开始检查后，这里会列出普通 Claude Code、Claude 桌面版、Chrome、Edge、普通 Firefox 和 CC Switch 的常见位置。")}
                CareDivider()
                CareMore("这些资料怎么处理？") {
                    note("CC Care 只检查常见目录是否存在，不会打开数据库，也不会清空你日常使用的软件。")
                    note("Chrome、Edge 或普通 Firefox：在浏览器设置里搜索 claude.ai、claude.com、anthropic.com，核对后只删除相关网站数据。OAuth 还可能使用第三方身份提供商；这里没有进行完整网站数据审计。CC Switch 和 Claude 桌面版的账号数据库、钥匙串项需要按实际版本另行核对。")
                }
                CareDivider()
                CareMore("想保留账号切换，还是放弃整套资料？") {
                    note("日常换账号：在左侧选择原有环境，再打开专用 Claude。登录和记录保留，不需要先清理。要放弃某个账号的全部本地资料：回到“资料与备份 › 这个环境”预览彻底删除，确认后连内部备份一并删除。")
                    note("删除本地资料不能撤销服务端记录或账号封禁，也不能保证新旧账号无法关联。")
                }
            }
        }
    }
}
