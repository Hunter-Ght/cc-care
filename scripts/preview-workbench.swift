import SwiftUI
import AppKit
@MainActor private func workbenchModel()->Controller {
    let defaults=UserDefaults(suiteName:"local.cac.workbench-preview")!
    defaults.removePersistentDomain(forName:"local.cac.workbench-preview")
    let m=Controller(defaults:defaults,commandSink:{_ in})
    m.proxyClient="party";m.proxyClientConfirmed=true;m.proxyClients=[ProxyClientItem(["id":"verge","title":"Clash Verge","installed":true,"appPath":"/Applications/Clash Verge.app"])!,ProxyClientItem(["id":"party","title":"Clash Party","installed":true,"appPath":"/Applications/Clash Party.app"])!];m.discoveryComplete=true;m.savedProxyClient="party";m.backgroundLoaded=true;m.backgroundRunning=true;m.backgroundPID=12345;m.observedGuardPID=12345;m.backgroundObservedAt=Date();m.guardState="ready";m.guardExpires=Date().timeIntervalSince1970*1000+3600000;
    m.env="ui_fixture";m.page="开始使用";m.configured=true;m.hasChecked=true
    m.code="/bin/sh";m.binary="/bin/sh";m.environments=["ui_fixture"]
    m.savedNode="示例节点 · 仅界面演示";m.savedCountry="US"
    m.privacyReady=true;m.vscodeReady=true;m.browserReady=true
    m.privacyState="已准备，打开时重新核对程序";m.vscodeState="专用插件已准备";m.browserState="专用 Firefox 已配置"
    let folder=Bundle.main.resourceURL!.appendingPathComponent("projects-path.txt")
    let root=(try? String(contentsOf:folder,encoding:.utf8)) ?? "/tmp"
    for name in ["数据分析","我的网站","CAC"]{m.recordProject(root+"/"+name,mode:.vscode)}
    m.pinProject(root+"/CAC");m.selectProject(root+"/CAC")
    m.consumeProfile(["env":"ui_fixture","node":"示例节点 · 仅界面演示","country":"US","proxyClient":"party","socket":"/tmp/cccare-ui-fixture.sock","controllerURL":"","secret":"","upstream":"http://127.0.0.1:17899","port":"17900","binary":"/bin/sh","extension":"/private/tmp","firefox":"/bin/sh","script":"/tmp/cccare-ui-fixture.js","policy":"","code":"/bin/sh"])
    m.journeyEstablished=true;
    let mode=Bundle.main.object(forInfoDictionaryKey:"CACExperiencePreview") as? String ?? "daily"
    if mode=="first" {m.configured=false;m.hasChecked=false;m.page="开始使用";m.journeyEstablished=false;m.discoveryComplete=false;m.node="";m.binary="";m.extensionPath=""}
    else if mode=="fresh-mac" {
        let clean=UserDefaults(suiteName:"local.cac.fresh-mac-preview")!
        clean.removePersistentDomain(forName:"local.cac.fresh-mac-preview")
        let fresh=Controller(defaults:clean,commandSink:{_ in})
        fresh.progress="全新 Mac 界面演示：不读取本机账号，不启动程序或访问网络。"
        return fresh
    }
    else if mode=="draft" {m.node="另一个示例节点";m.configurationEdited();m.openChangeFlow()}
    else if mode=="reload" || mode=="first-reload" {m.changeFlowPhase="reload";m.page="设置向导";if mode=="first-reload" {m.journeyEstablished=false;}}
    else if mode=="first-prepared" {m.changeFlowPhase="deploy";m.page="设置向导";m.journeyEstablished=false;}
    else if mode=="blocked" {m.guardState="blocked";m.guardExpires=0}
    else if mode=="browser-blocked" {m.guardState="blocked";m.guardExpires=0;m.consumeProtectionLive(["protectionObservation":["state":"blocked","reasonCode":"CC_PROTECTION_FIREFOX","reason":"专用 Firefox 的身份、地区或关键设置核对未通过，请先退出专用浏览器后重新检查。"]])}
    if mode=="update" {m.setupEvidence=try! JSONDecoder().decode(SetupEvidence.self,from:Data(#"{"schema":1,"deploymentCurrent":true,"interrupted":false,"preparationCurrent":true,"backgroundRuntimeCurrent":false}"#.utf8))}
    m.progress="界面演示：不会启动 Claude、浏览器或访问网络。"
    return m
}
@main struct WorkbenchPreviewApp:App {
    @StateObject private var model=workbenchModel()
    var body:some Scene {WindowGroup("CC Care · 项目工作台预览"){MainView().environmentObject(model).frame(minWidth:900,minHeight:680).task {while !Task.isCancelled {model.backgroundObservedAt=Date();try? await Task.sleep(for:.seconds(3))}}}.windowResizability(.contentMinSize).defaultSize(width:Bundle.main.object(forInfoDictionaryKey:"CACCompactPreview") as? Bool == true ? 900:1100,height:Bundle.main.object(forInfoDictionaryKey:"CACCompactPreview") as? Bool == true ? 680:900)}
}
