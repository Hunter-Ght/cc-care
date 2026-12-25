import SwiftUI
@main struct PrivateConnectionPreview:App {
    @StateObject private var model=Controller(defaults:UserDefaults(suiteName:"local.cac.private-preview")!,commandSink:{_ in})
    var body:some Scene {WindowGroup("CC Care · 专用连接预览") {ScrollView {PrivateConnectionTools().environmentObject(model).padding(24)}.frame(minWidth:960,minHeight:800).onAppear{model.dedicatedEngine=true;model.env="preview";model.country="US"}}}
}
