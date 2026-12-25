import Foundation

// No command leaves the empty sink; this checks the production controller's
// first-use navigation, preview and confirmation behavior without user data.
@main struct VerifyStorageUI {
    @MainActor static func main() throws {
        let name="local.cac.storage-ui."+UUID().uuidString,defaults=UserDefaults(suiteName:name)!
        defer {defaults.removePersistentDomain(forName:name)}
        var calls:[[String]]=[]
        let m=Controller(defaults:defaults,commandSink:{calls.append($0)})
        precondition(!m.configured)
        precondition(Controller.commandTimeout(["desktop","extension-install"])==nil)
        precondition(Controller.commandTimeout(["desktop","extension-install","2.1.321"])==nil)
        precondition(Controller.commandTimeout(["desktop","program-review-run","2.1.400"])==nil)
        precondition(Controller.commandTimeout(["desktop","strict-prepare"])==3630)
        precondition(Controller.commandTimeout(["desktop","dashboard"])==120)
        precondition(CareSection.resolve("程序与存储",tab:"") == .settings)
        precondition(CareDestination.matching("存储").contains{$0.page=="程序与存储"})
        m.storageSelection=["old"];m.refreshStorage()
        precondition(calls.last==["desktop","storage-scan","overview"] && m.storageSelection==["old"])
        let item=#"{"id":"fixture","kind":"backup","category":"资料备份","relative":"envs/legacy/local-data/backups/1700000000000-1234567890abcdef","environment":"legacy","version":"","bytes":123,"files":1,"measured":true,"deletable":true,"reason":"由你选择删除；不可恢复"}"#
        precondition(m.consumeStorageResult(["desktop","storage-scan","overview"],"{\"scannedAt\":\"fixture\",\"totalBytes\":123,\"reclaimableBytes\":0,\"items\":["+item+"],\"warnings\":[],\"scope\":\"fixture\"}"))
        precondition(m.storageReport?.items.first?.environment=="legacy" && m.storageSelection.isEmpty)
        m.storageSelection=["fixture"];m.refreshStorage();precondition(m.storageSelection==["fixture"])
        precondition(m.consumeStorageResult(["desktop","storage-scan","overview"],"{\"scannedAt\":\"fixture\",\"totalBytes\":123,\"reclaimableBytes\":0,\"items\":["+item+"],\"warnings\":[],\"scope\":\"fixture\"}"))
        precondition(m.storageSelection==["fixture"]);m.storageSelection=[]
        calls.removeLast()
        // Backup rows are never implicitly selected by inventory or refresh.
        m.previewStorage();precondition(calls.count==1)
        m.storageSelection=["fixture"];m.previewStorage()
        precondition(calls.last?.prefix(2)==["desktop","storage-plan"])
        let input=try JSONSerialization.jsonObject(with:Data(calls.last!.last!.utf8)) as! [String:[String]]
        precondition(input["items"]==["fixture"])
        precondition(m.consumeStorageResult(["desktop","storage-plan"],"{\"id\":\"preview\",\"items\":["+item+"],\"bytes\":123,\"permanent\":true}"))
        precondition(m.storageSheet && m.storagePreview?.id=="preview")
        m.storageSheet=false;m.request(["desktop","storage-apply","preview"])
        precondition(m.pending==["desktop","storage-apply","preview"])
        precondition(m.confirmationText(m.pending!).contains("永久") && m.confirmationText(m.pending!).contains("不能恢复"))
        m.busy=true;let count=calls.count;m.refreshStorage();m.previewStorage();precondition(calls.count==count)
        m.busy=false
        precondition(m.consumeStorageResult(["desktop","storage-apply"],"{\"completed\":1}"))
        precondition(m.storagePreview==nil && m.storageSelection.isEmpty && calls.last==["desktop","storage-scan","overview"])
        precondition(DesktopText.title(["desktop","storage-apply"])=="清理所选存储")
        precondition(m.consumeStorageResult(["desktop","storage-scan","overview"],"{}") && m.failed)
        m.failed=false;m.refreshStorage();precondition(calls.last==["desktop","storage-scan","overview"])
        func row(_ id:String,_ kind:String,_ ordinary:Bool,_ retirement:Bool=false)->String {
            "{\"id\":\""+id+"\",\"kind\":\""+kind+"\",\"category\":\"fixture\",\"relative\":\"fixture/"+id+"\",\"environment\":\"work\",\"version\":\"\",\"bytes\":100,\"files\":1,\"measured\":true,\"deletable\":true,\"ordinaryDeletable\":"+String(ordinary)+",\"requiresRetirement\":"+String(retirement)+",\"reason\":\"fixture\"}"
        }
        let rows=[row("ordinary","runtime",true),row("old","plugin",false,true),row("history","history",false),row("backup","backup",true),row("incident","incident",true),row("cache","cache",true)].joined(separator:",")
        _=m.consumeStorageResult(["desktop","storage-scan","overview"],"{\"mode\":\"overview\",\"retiredHistoryCount\":3,\"scannedAt\":\"fixture\",\"totalBytes\":500,\"reclaimableBytes\":400,\"items\":["+rows+"],\"warnings\":[],\"scope\":\"fixture\"}")
        precondition(m.storageSelection.isEmpty)
        m.selectStorageGroup(extra:false,selected:true);precondition(m.storageSelection==["ordinary"])
        m.previewStorage();let normalInput=try JSONSerialization.jsonObject(with:Data(calls.last!.last!.utf8)) as! [String:Any];precondition(normalInput["mode"]==nil)
        let scanCount=calls.filter{$0.prefix(2)==["desktop","storage-scan"]}.count
        m.selectStorageGroup(extra:true,selected:true);precondition(m.storageSelection==["ordinary","old","history","backup","incident"])
        precondition(m.storageGroupSelected(extra:false) && m.storageGroupSelected(extra:true) && m.selectedStorageBytes==500)
        precondition(calls.filter{$0.prefix(2)==["desktop","storage-scan"]}.count==scanCount)
        m.previewStorage();let stableInput=try JSONSerialization.jsonObject(with:Data(calls.last!.last!.utf8)) as! [String:Any];precondition(stableInput["mode"] as? String == "stable")
        m.selectStorageGroup(extra:true,selected:false);precondition(m.storageSelection==["ordinary"])
        let old=m.storageReport!.items.first{$0.id=="old"}!,history=m.storageReport!.items.first{$0.id=="history"}!,cache=m.storageReport!.items.first{$0.id=="cache"}!
        m.setStorageItem(cache,selected:true);m.setStorageItem(old,selected:true)
        precondition(m.storageSelection==["ordinary","cache","old","history"])
        m.setStorageItem(history,selected:false);precondition(m.storageSelection==["ordinary","cache"])
        m.selectStorageGroup(extra:true,selected:true);m.selectStorageGroup(extra:false,selected:false)
        precondition(m.storageSelection==["cache","old","history","backup","incident"])
        m.setStorageItem(old,selected:false);precondition(!m.storageGroupSelected(extra:true))
        m.busy=true;let selected=m.storageSelection;m.selectStorageGroup(extra:false,selected:true);m.setStorageItem(cache,selected:false);precondition(m.storageSelection==selected);m.busy=false
        precondition(m.storageGroupState(extra:true) == .mixed)
        let ticket=UUID(),revision=m.statusRevision
        m.dataReadTickets["storage-scan"]=ticket;m.readingData.insert("storage-scan")
        precondition(!m.busy && m.dataReadIsCurrent("storage-scan",ticket:ticket,environment:m.env,revision:revision))
        precondition(!m.dataReadIsCurrent("storage-scan",ticket:UUID(),environment:m.env,revision:revision))
        precondition(!m.dataReadIsCurrent("storage-scan",ticket:ticket,environment:"other",revision:revision))
        precondition(!m.dataReadIsCurrent("storage-scan",ticket:ticket,environment:m.env,revision:revision+1))
        m.cancelDataRead("storage-scan");precondition(!m.readingData.contains("storage-scan") && m.dataReadTickets["storage-scan"]==nil && !m.busy)
        print("Storage UI: first-use and searchable entry, old backup display, opt-in selection, preview, confirmation, busy gate and rescan passed.")
    }
}
