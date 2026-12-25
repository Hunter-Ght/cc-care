import SwiftUI
import AppKit

@main struct CACApp: App {
    @NSApplicationDelegateAdaptor(CareAppLifecycle.self) private var lifecycle
    @StateObject var model:Controller
    init() {let controller=Controller();_model=StateObject(wrappedValue:controller);lifecycle.model=controller}
    var body: some Scene {
        WindowGroup("CC Care",id:"main") {
            CareMainWindow(model:model,lifecycle:lifecycle)
        }.windowStyle(.hiddenTitleBar).windowResizability(.contentMinSize).defaultSize(width:1100,height:800)
        // Native AppKit owns the status item and menu. SwiftUI menu TimelineView
        // caused recursive updates on macOS 15; no live SwiftUI command graph.
        Settings {
            VStack(alignment:.leading,spacing:16) {
                Text("关闭窗口：保留菜单栏图标，Dock 图标隐藏。\n退出应用：菜单栏图标消失，已启动的后台保护继续运行。\n停止保护：Claude 的连接中断；DNS 和 IPv6 不会自动恢复。")
                Button("打开使用说明"){model.openHelp()}
            }.padding(24).frame(width:440)
        }
    }
}
struct CareMainWindow:View {
    let model:Controller
    let lifecycle:CareAppLifecycle
    @Environment(\.openWindow) private var openWindow
    var body:some View {
        MainView().environmentObject(model).frame(minWidth:900,minHeight:680)
            .background(CareWindowObserver(lifecycle:lifecycle).frame(width:0,height:0))
            .onAppear {lifecycle.openMainAction={openWindow(id:"main")}}
    }
}
