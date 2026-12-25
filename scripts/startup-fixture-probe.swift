import Foundation
import AppKit
@MainActor enum StartupFixture {
    static var activity:NSObjectProtocol?
    static var timer:Timer?
    static weak var model:Controller?
    static weak var lifecycle:CareAppLifecycle?
    static var ticks=0
    static var appearances=0
    static var actions:[String:Bool]=[:]
    static var commandCount=0
    static func makeModel()->Controller {
        let domain="local.cac.startup-fixture."+UUID().uuidString,defaults=UserDefaults(suiteName:domain)!
        defaults.removePersistentDomain(forName:domain)
        activity=ProcessInfo.processInfo.beginActivity(options:[.userInitiated,.latencyCritical],reason:"Isolated UI startup verification")
        let m=Controller(defaults:defaults,commandSink:{_ in commandCount += 1});model=m
        timer=Timer(timeInterval:0.5,repeats:true){_ in Task {@MainActor in tick()}}
        RunLoop.main.add(timer!,forMode:.common)
        return m
    }
    static func didAppear(model:Controller,lifecycle:CareAppLifecycle) {self.model=model;self.lifecycle=lifecycle;appearances += 1;write()}
    static func write() {
        guard let resources=Bundle.main.resourceURL else{return}
        let report:[String:Any]=["ticks":ticks,"appearances":appearances,"menuInstalled":lifecycle?.menuInstalled ?? false,"attachedWindows":lifecycle?.attachedMainWindowCount ?? 0,"actions":actions,"commandCount":commandCount,"actualNetworkModified":false]
        if let data=try? JSONSerialization.data(withJSONObject:report,options:[.prettyPrinted,.sortedKeys]) {try? data.write(to:resources.appendingPathComponent("startup-result.json"),options:.atomic)}
    }
    static func tick() {
        ticks += 1
        guard let lifecycle,let menu=lifecycle.statusMenu,let model else {write();return}
        if ticks==4 {menu.invokeHideForVerification();actions["hideKeepsMenuAndHidesDock"]=menu.installed && NSApp.activationPolicy() == .accessory}
        if ticks==6 {menu.invokeOpenForVerification();actions["openRestoresDock"]=NSApp.activationPolicy() == .regular}
        if ticks==8 {
            let own=NSApp.windows.filter{$0.title=="CC Care"};for window in own {window.performClose(nil)}
        }
        if ticks==10 {actions["lastCloseKeepsMenu"]=menu.installed && lifecycle.attachedMainWindowCount==0 && NSApp.activationPolicy() == .accessory;menu.invokeOpenForVerification()}
        if ticks==12 {actions["reopenAfterLastClose"]=lifecycle.attachedMainWindowCount>0 && appearances>=2}
        if ticks==14 {
            // Exercise real NSMenu tracking, then cancel through its own run loop.
            let cancel=Timer(timeInterval:0.2,repeats:false){_ in menu.nativeMenuForVerification.cancelTracking()}
            RunLoop.main.add(cancel,forMode:.common)
            menu.nativeMenuForVerification.popUp(positioning:nil,at:NSPoint(x:80,y:80),in:nil)
            actions["nativeMenuTrackingReturned"]=true
        }
        if ticks>=16 {actions["mainRunLoopResponsiveAfterMenu"]=true;actions["noBackendCommands"]=commandCount==0;model.busy=false}
        write()
    }
}
