import Foundation
import AppKit

@main struct VerifyStatusLifecycle {
    @MainActor static func main() async throws {
        let domain="local.cac.status-test."+UUID().uuidString,defaults=UserDefaults(suiteName:domain)!
        defer{defaults.removePersistentDomain(forName:domain)}
        var commands:[[String]]=[]
        let m=Controller(defaults:defaults,commandSink:{commands.append($0)})
        m.configured=true;m.changeFlowPhase="complete";m.journeyEstablished=true
        let now=Date(),ready:[String:Any]=["environment":m.env,"state":"ready","observedAt":now.addingTimeInterval(-0.1).timeIntervalSince1970*1000,"expiresAt":now.timeIntervalSince1970*1000+60000,"pid":123,"service":["loaded":true,"running":true,"pid":123]]
        m.acceptLiveStatus(ready,environment:m.env,revision:m.statusRevision)
        precondition(m.protectionSummary(now).passed && m.guardLabel(now)==m.protectionSummary(now).title)
        m.page="连接与保护";m.page="工作台"
        precondition(m.protectionSummary(now).passed && commands.isEmpty)
        let revision=m.statusRevision;m.statusRevision += 1
        m.acceptLiveStatus(ready.merging(["state":"blocked","reason":"old poll"]){_,new in new},environment:m.env,revision:revision)
        precondition(m.guardState=="ready") // A slower old poll cannot overwrite a completed action.
        m.acceptLiveStatus(ready,environment:"other",revision:m.statusRevision);precondition(m.guardState=="ready")
        let failed=ready.merging(["state":"blocked","reason":"Validation failed: Exit probe timeout","expiresAt":0]){_,new in new}
        m.acceptLiveStatus(failed,environment:m.env,revision:m.statusRevision)
        precondition(m.protectionSummary(now).kind=="blocked" && m.protectionSummary(now).detail.contains("保护会继续检查"))
        m.acceptLiveStatus(failed.merging(["protectionObservation":["state":"blocked","reason":"专用 Firefox 的身份核对未通过"]]){_,new in new},environment:m.env,revision:m.statusRevision)
        precondition(m.protectionSummary(now).title=="程序保护检查未通过" && m.protectionSummary(now).detail.contains("Firefox"))
        precondition(!m.protectionSummary(now).title.contains("出口"))
        precondition(m.protectionSummary(now.addingTimeInterval(16)).kind=="unknown") // Stale red is not a current failure.
        m.acceptLiveStatus(ready,environment:m.env,revision:m.statusRevision)
        precondition(m.protectionSummary(now).passed)
        m.acceptLiveStatus(ready.merging(["pid":999]){_,new in new},environment:m.env,revision:m.statusRevision)
        precondition(!m.protectionSummary(now).passed && m.protectionSummary(now).kind=="unknown")
        m.acceptLiveStatus(ready.merging(["expiresAt":now.timeIntervalSince1970*1000-1]){_,new in new},environment:m.env,revision:m.statusRevision)
        precondition(m.protectionSummary(now).kind=="expired")
        m.acceptLiveStatus(nil,environment:m.env,revision:m.statusRevision)
        precondition(m.protectionSummary(now).kind=="unknown")
        // Native window lifecycle in an isolated process. No real service commands.
        let app=NSApplication.shared,lifecycle=CareAppLifecycle();lifecycle.model=m
        let first=NSWindow(contentRect:NSRect(x:0,y:0,width:200,height:150),styleMask:[.titled,.closable],backing:.buffered,defer:false),second=NSWindow(contentRect:NSRect(x:0,y:0,width:200,height:150),styleMask:[.titled,.closable],backing:.buffered,defer:false)
        first.isReleasedWhenClosed=false;second.isReleasedWhenClosed=false
        lifecycle.attach(first);lifecycle.attach(second);precondition(lifecycle.attachedMainWindowCount==2)
        lifecycle.showMainWindow();precondition(app.activationPolicy() == .regular)
        lifecycle.hideToMenuBar();precondition(app.activationPolicy() == .accessory && !first.isVisible && !second.isVisible)
        lifecycle.showMainWindow();precondition(app.activationPolicy() == .regular)
        first.close();await Task.yield();try await Task.sleep(for:.milliseconds(50));precondition(lifecycle.attachedMainWindowCount==1 && app.activationPolicy() == .regular)
        second.close();await Task.yield();try await Task.sleep(for:.milliseconds(50));precondition(lifecycle.attachedMainWindowCount==0 && app.activationPolicy() == .accessory)
        precondition(!lifecycle.applicationShouldTerminateAfterLastWindowClosed(app))
        m.busy=true;precondition(lifecycle.applicationShouldTerminate(app) == .terminateCancel)
        m.busy=false;precondition(lifecycle.applicationShouldTerminate(app) == .terminateNow)
        precondition(commands.isEmpty)
        m.acceptLiveStatus(ready,environment:m.env,revision:m.statusRevision)
        let statusMenu=CareStatusMenu(model:m,lifecycle:lifecycle,showAction:{})
        statusMenu.install();precondition(statusMenu.installed && statusMenu.menuItemCount>10)
        let statusTitle=statusMenu.snapshotRouteTitle
        statusMenu.menuWillOpen(statusMenu.nativeMenuForVerification)
        m.acceptLiveStatus(failed,environment:m.env,revision:m.statusRevision);statusMenu.refreshSnapshot()
        precondition(statusMenu.snapshotRouteTitle==statusTitle)
        statusMenu.menuDidClose(statusMenu.nativeMenuForVerification)
        await Task.yield();try await Task.sleep(for:.milliseconds(50))
        precondition(statusMenu.snapshotRouteTitle==m.protectionSummary(Date()).title)
        m.busy=true;statusMenu.invokeStopForVerification();precondition(m.pending==nil && commands.isEmpty)
        m.busy=false;statusMenu.invokeStopForVerification();precondition(m.pending==["guard","stop","--env",m.env] && commands.isEmpty)
        m.pending=nil;m.busy=true;m.requestProtectionStop();precondition(m.pending==nil && commands.isEmpty)
        m.busy=false;m.configured=false;m.requestProtectionStop();precondition(m.pending==nil)
        m.configured=true;m.deploymentPlanID="kept-plan";m.changeFlowPhase="deploy"
        m.requestProtectionStop()
        precondition(m.pending==["guard","stop","--env",m.env] && commands.isEmpty)
        precondition(m.deploymentPlanID=="kept-plan" && m.changeFlowPhase=="deploy")
        precondition(m.hint("Stop the Guard service before changing its definition or network policy").contains("本页点击"))
        precondition(DesktopText.confirmation(m.pending!).contains("不会关闭 Clash"))
        // Recent projects use fixed menu slots: shown only for opened, existing folders.
        let folder=FileManager.default.temporaryDirectory.appendingPathComponent("cccare-menu-"+UUID().uuidString,isDirectory:true)
        try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:true);defer{try? FileManager.default.removeItem(at:folder)}
        let count=statusMenu.menuItemCount
        m.projects=[ProjectRecord(path:folder.path,lastOpened:Date(),pinned:false,preferredMode:.cli),ProjectRecord(path:"/nonexistent-cccare-menu",lastOpened:Date(),pinned:true,preferredMode:.vscode)]
        statusMenu.refreshSnapshot()
        let visible=statusMenu.nativeMenuForVerification.items.filter{!$0.isHidden && $0.title.hasPrefix("打开 ") && $0.title.hasSuffix("）")}
        precondition(visible.map(\.title)==["打开 "+folder.lastPathComponent+"（终端）"] && statusMenu.menuItemCount==count,"one recent slot shown, missing folder hidden, no items added")
        m.projects=[];statusMenu.refreshSnapshot()
        precondition(statusMenu.nativeMenuForVerification.items.filter{!$0.isHidden && $0.title.hasSuffix("（终端）")}.isEmpty && commands.isEmpty)
        statusMenu.remove();precondition(!statusMenu.installed)
        print("Read-only state recovery, expiry, PID and stale-poll gates passed; native last-window close hides Dock, reopen restores it, Guard commands never issued.")
    }
}
