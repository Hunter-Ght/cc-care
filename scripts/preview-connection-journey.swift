import SwiftUI
import AppKit

@MainActor private func journeyFixture()->Controller {
    let domain="local.cac.one-node-preview",defaults=UserDefaults(suiteName:domain)!
    defaults.removePersistentDomain(forName:domain)
    let model=Controller(defaults:defaults,commandSink:{_ in})
    model.consumeProfile(["env":"preview","node":"","country":"","binary":"","firefox":"","extension":"","upstream":"http://127.0.0.1:17899","port":"17900"])
    model.page="设置向导";model.proxyClient="party";model.proxyClientConfirmed=true;model.discoveryComplete=true;model.code="/bin/sh";model.binary="/bin/sh";model.firefox="/bin/sh";model.extensionPath="/private/tmp"
    let hash=String(repeating:"a",count:64)
    model.chooseNodeImportKind(.party);model.connectionReadContext=model.nodeImportContext
    model.consumeConnectionResult(["desktop","private-engine-info"],#"{"interfaces":["en0"],"bundled":true}"#)
    model.consumeConnectionResult(["desktop","private-engine-sources","party"],"""
    [{"name":"isp_2","file":"/fixture/isp_2.yaml","hash":"\(hash)","nodes":[{"name":"ISP · 美国独立出口","type":"vless","supported":true,"reason":"","reality":true,"mlkem":false},{"name":"机场 · 暂不支持的传输","type":"anytls","supported":false,"reason":"此传输尚未验收，不会忽略未知字段强行连接"}]}]
    """)
    model.selectConnectionSource("/fixture/isp_2.yaml");model.selectConnectionNode("ISP · 美国独立出口");model.country="US";model.connectionDraft.mlkem=true
    model.showJourneyStep(1)
    model.progress="仅界面验收：虚构节点，所有操作连接到空命令接收器，不修改真实配置。"
    return model
}
@main struct ConnectionJourneyPreview:App {
    @StateObject private var model=journeyFixture()
    var body:some Scene {WindowGroup("CC Care · 节点选择流程验收") {MainView().environmentObject(model).frame(minWidth:960,minHeight:740)}.defaultSize(width:1140,height:920)}
}
