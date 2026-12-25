import SwiftUI
import AppKit
@MainActor private func providerPreview()->Controller {
    let domain="local.cac.provider-preview"
    let defaults=UserDefaults(suiteName:domain)!
    defaults.removePersistentDomain(forName:domain)
    let m=Controller(defaults:defaults,commandSink:{_ in})
    m.page="设置向导";m.proxyClient="party";m.proxyClientConfirmed=true
    m.socket="/private/tmp/fixture-only.sock";m.country="US";m.discoveryComplete=true
    m.consumeNodeChoices([["name":"机场节点 A","type":"Vless","provider":""],["name":"ISP2 [US] · 示例 A","type":"Vless","provider":"isp_2"],["name":"ISP2 [US] · 示例 B","type":"Vless","provider":"isp_2"]])
    m.progress="仅界面验收：节点为虚构示例，不访问网络，不修改 Clash。"
    return m
}
@main struct ProviderPreviewApp:App {
    @StateObject private var model=providerPreview()
    var body:some Scene {WindowGroup("CC Care · ISP 来源选择验收"){MainView().environmentObject(model).frame(minWidth:900,minHeight:680)}.defaultSize(width:1000,height:850)}
}
