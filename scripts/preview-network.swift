// Test-only UI fixture. Every network operation is simulated in memory.
import SwiftUI
import AppKit

private final class NetworkModelBox {weak var model:Controller?;var ipv6="automatic";var records:[[String:Any]]=[]}
@MainActor private func networkModel()->Controller {
    let domain="local.cac.network-preview"
    let defaults=UserDefaults(suiteName:domain)!
    defaults.removePersistentDomain(forName:domain)
    let box=NetworkModelBox()
    func json(_ value:Any)->String {String(data:try! JSONSerialization.data(withJSONObject:value),encoding:.utf8)!}
    func report()->String {json(["supported":true,"services":[["name":"Wi-Fi","ipv6":box.ipv6,"explicitDNS":["automatic-or-unreported"]],["name":"Ethernet","ipv6":"off","explicitDNS":["private-or-link-local"]]]])}
    let original:[String:Any] = ["service":"Wi-Fi","before":["ipv6":"automatic","dns":[]],"after":["ipv6":"off","dns":[]]]
    box.records=[["id":"1792800000000-1234abcd","state":"applied","plan":original]]
    let m=Controller(defaults:defaults,commandSink:{args in
        guard let m=box.model else {return}
        let key=args.prefix(2).joined(separator:" ")
        switch key {
        case "network system":m.consumeNetworkResult(args,report());m.consumeNetworkResult(["desktop","system-history"],json(box.records));m.queue=[]
        case "desktop system-history":m.consumeNetworkResult(args,json(box.records))
        case "desktop system-plan":
            let input=try! JSONSerialization.jsonObject(with:Data(args.last!.utf8)) as! [String:Any]
            m.consumeNetworkResult(args,json(["service":input["service"]!,"before":["ipv6":box.ipv6,"dns":[]],"after":["ipv6":"off","dns":input["dns"] ?? []]]))
        case "desktop system-restore-plan":
            let record=box.records.first{$0["id"] as? String==args.last}!,plan=record["plan"] as! [String:Any]
            m.consumeNetworkResult(args,json(["service":plan["service"]!,"before":["ipv6":box.ipv6,"dns":[]],"after":plan["before"]!]))
        case "desktop system-apply":
            let plan=try! JSONSerialization.jsonObject(with:Data(args.last!.utf8)) as! [String:Any],after=plan["after"] as! [String:Any],id=String(Int(Date().timeIntervalSince1970*1000))+"-1234abcd"
            box.ipv6=after["ipv6"] as! String;box.records.insert(["id":id,"state":"applied","plan":plan],at:0)
            m.consumeNetworkResult(args,json(["id":id,"state":"applied","service":plan["service"]!,"actual":after]))
            m.consumeNetworkResult(["network","system"],report());m.consumeNetworkResult(["desktop","system-history"],json(box.records));m.queue=[]
        default:break
        }
        m.progress="界面演示 · 所有网络操作都在内存中模拟，没有修改系统设置。"
    })
    box.model=m;m.page="高级与修复";m.advancedTab="网络设置";m.configured=false
    m.progress="界面演示 · 不访问外网，不修改系统网络。"
    return m
}
@main struct NetworkPreviewApp:App {
    @StateObject private var model=networkModel()
    var body:some Scene {WindowGroup("CAC · 网络页演示"){MainView().environmentObject(model).frame(minWidth:900,minHeight:680)}.defaultSize(width:1000,height:850)}
}
