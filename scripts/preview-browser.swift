// Read-only native UI rendering of the actual local Firefox fixture report.
import SwiftUI
import AppKit
@MainActor private func browserModel()->Controller {
    let m=Controller(defaults:UserDefaults(suiteName:"local.cac.browser-preview."+UUID().uuidString)!,commandSink:{_ in})
    m.env="browser_fixture";m.page="登录帮助";m.configured=true
    let file=Bundle.main.resourceURL!.appendingPathComponent("browser-report.json")
    if let bytes=try? Data(contentsOf:file){m.browserCheck=try? JSONDecoder().decode(BrowserCheckReport.self,from:bytes);m.browserCheckOutput=String(data:bytes,encoding:.utf8) ?? ""}
    return m
}
@main struct BrowserPreviewApp:App {
    @StateObject private var model=browserModel()
    var body:some Scene {WindowGroup("CAC · 浏览器检查界面") {MainView().environmentObject(model).frame(minWidth:900,minHeight:680)}.defaultSize(width:1100,height:800)}
}
