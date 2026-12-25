import SwiftUI
import AppKit

@MainActor extension Controller {
    var transitImportContext:String {env+"\u{0}"+transitImportKind.rawValue}
    func resetTransitImporter() {
        transitEditingEnabled=false;transitPoolMode=false;transitPoolStrategy="fallback";transitImportKind = .party;transitSources=[];transitNodes=[];transitFile="";transitLabel="";transitHash="";transitClient="file";transitNode="";transitNotice="";transitReadContext="";transitVerifyTLS=false;subscriptionAddingForTransit=false
    }
    func restoreTransitImporter() {
        resetTransitImporter()
        if let t=connectionDraft.transit {
            transitEditingEnabled=true;transitPoolMode=t.isPool;transitPoolStrategy=t.strategy ?? "fallback"
            transitImportKind=NodeImportKind(rawValue:t.client) ?? .file;transitFile=t.source;transitLabel=t.label;transitHash=t.hash;transitClient=t.client;transitNode=t.name;transitVerifyTLS=t.verifyTLS==true;transitSources=transitSourceCache[transitImportContext] ?? []
        }
    }
    func chooseTransitKind(_ kind:NodeImportKind) {
        guard !busy else{return};transitSourceCache[transitImportContext]=transitSources;transitImportKind=kind;transitSources=transitSourceCache[transitImportContext] ?? [];transitReadContext=""
    }
    func setTransitEnabled(_ enabled:Bool) {
        guard !busy else{return};transitEditingEnabled=enabled
        if !enabled {connectionDraft.transit=nil;transitNode="";transitVerifyTLS=false;transitPoolMode=false}
        connectionSelectionEdited()
    }
    func setTransitPoolMode(_ enabled:Bool) {
        guard !busy else{return}
        transitPoolMode=enabled
        if enabled {
            if let existing=connectionDraft.transit,!existing.isPool {
                let first=TransitMember(verifyTLS:existing.verifyTLS,name:existing.name,source:existing.source,hash:existing.hash,label:existing.label,client:existing.client,mlkem:existing.mlkem)
                let label=transitPoolStrategy=="url-test" ? "最低延迟":"断线顺延"
                connectionDraft.transit=TransitSelection(verifyTLS:existing.verifyTLS,name:"中转池（1 个节点，\(label)）",source:existing.source,hash:existing.hash,label:existing.label,client:existing.client,mlkem:false,group:"cac-\(env)-transit",strategy:transitPoolStrategy,selection:"nodes",members:[first])
            }
        } else if let existing=connectionDraft.transit,existing.isPool {
            if let first=existing.members?.first {
                connectionDraft.transit=TransitSelection(verifyTLS:first.verifyTLS,name:first.name,source:first.source,hash:first.hash,label:first.label,client:first.client,mlkem:first.mlkem)
                transitNode=first.name
            } else {
                connectionDraft.transit=nil;transitNode=""
            }
        }
        connectionSelectionEdited()
    }
    func setTransitPoolStrategy(_ strategy:String) {
        guard !busy,["fallback","url-test"].contains(strategy) else{return}
        transitPoolStrategy=strategy
        if var t=connectionDraft.transit,t.isPool {
            t.strategy=strategy
            let label=strategy=="url-test" ? "最低延迟":"断线顺延"
            if t.selection=="subscription" {t.name="中转池·\(t.label)（整份订阅，\(label)）"}
            else {t.name="中转池（\(t.members?.count ?? 0) 个节点，\(label)）"}
            connectionDraft.transit=t
            connectionSelectionEdited()
        }
    }
    func toggleTransitPoolNode(_ name:String) {
        guard let n=transitNodes.first(where:{$0.name==name && $0.selectable}),!transitFile.isEmpty,!transitHash.isEmpty else{return}
        var members=connectionDraft.transit?.selection=="nodes" ? (connectionDraft.transit?.members ?? []):[]
        if let idx=members.firstIndex(where:{$0.name==name && $0.source==transitFile}) {
            members.remove(at:idx)
        } else {
            guard members.count < 300 else {transitNotice="中转池最多支持 300 个节点。";return}
            members.removeAll{$0.name==name}
            members.append(TransitMember(verifyTLS:transitVerifyTLS ? true:nil,name:name,source:transitFile,hash:transitHash,label:transitLabel,client:transitClient,mlkem:n.mlkem==true))
        }
        if members.isEmpty {
            connectionDraft.transit=nil;transitNode=""
        } else {
            let first=members[0],label=transitPoolStrategy=="url-test" ? "最低延迟":"断线顺延"
            let title="中转池（\(members.count) 个节点，\(label)）"
            transitNode=title
            connectionDraft.transit=TransitSelection(verifyTLS:transitVerifyTLS ? true:nil,name:title,source:first.source,hash:first.hash,label:first.label,client:first.client,mlkem:false,group:"cac-\(env)-transit",strategy:transitPoolStrategy,selection:"nodes",members:members)
        }
        connectionSelectionEdited()
    }
    func selectTransitWholeSubscription() {
        guard !busy,!transitFile.isEmpty,!transitHash.isEmpty else{return}
        transitPoolMode=true
        let label=transitPoolStrategy=="url-test" ? "最低延迟":"断线顺延"
        let title="中转池·\(transitLabel)（整份订阅，\(label)）"
        transitNode=title
        connectionDraft.transit=TransitSelection(verifyTLS:transitVerifyTLS ? true:nil,name:title,source:transitFile,hash:transitHash,label:transitLabel,client:transitClient,mlkem:false,group:"cac-\(env)-transit",strategy:transitPoolStrategy,selection:"subscription",members:nil)
        transitNotice="已将整份列表设为中转池（最多纳入 300 个可用节点，自动跳过信息占位节点与最终出口）；下方最终出口保持锁定不变。"
        connectionSelectionEdited()
    }
    func readTransitSources() {
        guard !busy,let client=transitImportKind.client else{return}
        transitReadContext=transitImportContext;connectionReadContext=nodeImportContext
        let value=["env":env,"client":client]
        guard let data=try? JSONSerialization.data(withJSONObject:value),let json=String(data:data,encoding:.utf8) else{return}
        queue=[["desktop","private-transit-sources",json]];run(["desktop","private-engine-info"])
    }
    func useTransitList(_ source:CachedNodeSource,client:String) {
        transitFile=source.file;transitLabel=source.name;transitHash=source.hash;transitClient=client;transitNodes=source.nodes
        let prior=connectionDraft.transit
        transitNode=prior?.source==source.file ? prior?.name ?? "":"";transitVerifyTLS=prior?.source==source.file && prior?.verifyTLS==true
        transitNotice="这份列表只供中转选择，不会更换下方 VPS。选择具体节点后才形成修改。"
    }
    func selectTransitSource(_ file:String) {guard let source=transitSources.first(where:{$0.file==file && !$0.hash.isEmpty}) else{return};useTransitList(source,client:transitImportKind.rawValue)}
    func selectTransitSubscription(_ id:String) {
        guard let s=subscriptionSources.first(where:{$0.id==id && $0.environment==env && $0.readable}),let file=s.file,let hash=s.hash,let nodes=s.nodes else{return}
        transitImportKind = .subscription;useTransitList(CachedNodeSource(name:s.name,file:file,hash:hash,nodes:nodes,reason:nil),client:"subscription")
    }
    func selectTransitNode(_ name:String) {
        guard let n=transitNodes.first(where:{$0.name==name && $0.selectable}) else{return}
        if transitNode != name {transitVerifyTLS=false}
        transitNode=name
        connectionDraft.transit=TransitSelection(verifyTLS:transitVerifyTLS ? true:nil,name:name,source:transitFile,hash:transitHash,label:transitLabel,client:transitClient,mlkem:n.mlkem==true)
        connectionSelectionEdited()
    }
    func setTransitTLS(_ enabled:Bool) {
        transitVerifyTLS=enabled
        if connectionDraft.transit?.source==transitFile && connectionDraft.transit?.name==transitNode {connectionDraft.transit?.verifyTLS=enabled ? true:nil;connectionSelectionEdited()}
    }
    func chooseTransitFile() {
        guard !busy else{return};let p=NSOpenPanel();p.canChooseDirectories=false
        guard p.runModal() == .OK,let url=p.url else{return};loadTransitFile(url.path)
    }
    func loadTransitFile(_ file:String) {
        chooseTransitKind(.file);transitReadContext=transitImportContext
        guard let data=try? JSONSerialization.data(withJSONObject:["env":env,"file":file]),let json=String(data:data,encoding:.utf8) else{return}
        run(["desktop","private-transit-source",json])
    }
    func consumeTransitResult(_ args:[String],_ text:String) {
        guard transitReadContext==transitImportContext,let data=text.data(using:.utf8),let value=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any],value["environment"] as? String==env else{return}
        if args[1]=="private-transit-sources" {
            guard value["client"] as? String==transitImportKind.rawValue,let rows=value["sources"],let bytes=try? JSONSerialization.data(withJSONObject:rows),let sources=try? JSONDecoder().decode([CachedNodeSource].self,from:bytes) else{return}
            transitSources=sources;transitSourceCache[transitImportContext]=sources
            for s in sources where !s.hash.isEmpty {observedImportSourceHashes[s.file]=s.hash}
            transitNotice=sources.isEmpty ? "没有找到节点列表，可以导入节点文件。":"请选择一份列表，再选择中转节点。下方最终出口不受影响。"
        } else if args[1]=="private-transit-source",let source=try? JSONDecoder().decode(CachedNodeSource.self,from:data) {observedImportSourceHashes[source.file]=source.hash;useTransitList(source,client:"file")}
    }
}
