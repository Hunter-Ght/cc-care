import SwiftUI
import AppKit

@MainActor private func makeSetupPreview()->Controller {
    let client=Bundle.main.object(forInfoDictionaryKey:"CCCareFixtureClient") as? String ?? "party"
    let domain="local.cac.setup-preview."+client,defaults=UserDefaults(suiteName:domain)!
    defaults.removePersistentDomain(forName:domain)
    var model:Controller!
    model=Controller(defaults:defaults,commandSink:{args in
        if args.prefix(2)==["desktop","clash-setup-plan"] {
            let data:[String:Any]=["id":"fixture","environment":"work","proxyClient":client,"script":"/fixture/"+client+"/cccare.js","message":client=="party" ? "将为当前订阅添加独立的 CC Care 覆写，原有 ISP 覆写保留。":"已核对当前订阅的接入位置，原有内容保留；后续只追加 CC Care 配置。","requiresClientRestart":client=="party","verified":client=="verge","changes":client=="party" ? [["path":"/fixture/cccare.js","kind":"file","action":"create"],["path":"/fixture/override.yaml","kind":"client-registration","action":"update"],["path":"/fixture/profile.yaml","kind":"client-registration","action":"update"]]:[]]
            let json=String(data:try! JSONSerialization.data(withJSONObject:data),encoding:.utf8)!
            model.consumeClashSetup(args,json)
        }
    })
    model.page="设置向导";model.showJourneyStep(2);model.discoveryComplete=true;model.code="/bin/sh";model.binary="/bin/sh";model.firefox="/bin/sh";model.extensionPath="/private/tmp";model.proxyClient=client;model.proxyClientConfirmed=true
    model.software=[SoftwareItem(id:"fixture",title:"软件示例",detail:"未安装任何软件",ready:true)]
    model.node="示例普通机场节点";model.country="US";model.socket="/fixture/socket"
    model.progress="仅界面验收：虚构订阅和节点，不修改真实 Clash，也不访问网络。"
    return model
}
@main struct ClashSetupPreviewApp:App {
    @StateObject private var model=makeSetupPreview()
    var body:some Scene {WindowGroup("CC Care · 普通订阅接入验收"){MainView().environmentObject(model).frame(minWidth:900,minHeight:680)}.defaultSize(width:1100,height:900)}
}
