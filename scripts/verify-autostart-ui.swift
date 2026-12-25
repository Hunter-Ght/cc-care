import Foundation
import AppKit

private func makeFixtureApp(at appURL:URL,identifier:String="local.cac.desktop",executable:String="CCCare") throws {
    let fm=FileManager.default
    let macOSDir=appURL.appendingPathComponent("Contents/MacOS",isDirectory:true)
    try fm.createDirectory(at:macOSDir,withIntermediateDirectories:true)
    let info:[String:Any]=[
        "CFBundleIdentifier":identifier,
        "CFBundleExecutable":executable,
        "CFBundleName":"CC Care"
    ]
    let plistData=try PropertyListSerialization.data(fromPropertyList:info,format:.xml,options:0)
    try plistData.write(to:appURL.appendingPathComponent("Contents/Info.plist"))
    let execURL=macOSDir.appendingPathComponent(executable)
    try "#!/bin/sh\nexit 0\n".write(to:execURL,atomically:true,encoding:.utf8)
    try fm.setAttributes([.posixPermissions:0o755],ofItemAtPath:execURL.path)
}

@main struct VerifyAutoStartUI {
    @MainActor static func main() async throws {
        let fm=FileManager.default
        let tempHome=fm.temporaryDirectory.appendingPathComponent("cccare-autostart-test-"+UUID().uuidString,isDirectory:true)
        try fm.createDirectory(at:tempHome,withIntermediateDirectories:true)
        defer {try? fm.removeItem(at:tempHome)}

        let appURL=tempHome.appendingPathComponent("Applications/CC Care.app",isDirectory:true)
        try makeFixtureApp(at:appURL)

        // Seed a sibling Guard plist to prove auto-start never touches Guard LaunchAgents.
        let launchAgentsDir=tempHome.appendingPathComponent("Library/LaunchAgents",isDirectory:true)
        try fm.createDirectory(at:launchAgentsDir,withIntermediateDirectories:true)
        let guardPlistURL=launchAgentsDir.appendingPathComponent("local.cac.guard.work.plist")
        try "guard-untouched".write(to:guardPlistURL,atomically:true,encoding:.utf8)

        // 1. Valid Applications install: inspect -> enable -> inspect -> disable
        let manager=CareAutoStart(homeDirectory:tempHome,bundlePath:appURL.path,runLaunchctl:false)
        let initial=manager.inspect()
        precondition(!initial.enabled && initial.canEnable && initial.issue == .none,"Expected clean disabled initial state")

        let domain="local.cac.autostart-test."+UUID().uuidString,defaults=UserDefaults(suiteName:domain)!
        defer {defaults.removePersistentDomain(forName:domain)}
        var commands:[[String]]=[]
        let m=Controller(defaults:defaults,commandSink:{commands.append($0)},autoStart:manager)
        precondition(!m.autoStartState.enabled && m.autoStartState.canEnable)

        m.setAutoStart(true)
        precondition(m.autoStartState.enabled && m.autoStartMessage.isEmpty && !m.autoStartState.needsAttention)
        precondition(m.autoStartState.configuredPath == appURL.standardizedFileURL.path)
        precondition(commands.isEmpty,"Auto-start must not issue Guard/backend commands")

        // Verify generated plist content and permissions
        let plistData=try Data(contentsOf:manager.plistURL)
        let parsed=try PropertyListSerialization.propertyList(from:plistData,options:[],format:nil) as? [String:Any]
        precondition(parsed?["Label"] as? String == "local.cac.desktop.autostart")
        precondition(parsed?["AssociatedBundleIdentifiers"] as? String == "local.cac.desktop")
        precondition(parsed?["LimitLoadToSessionType"] as? String == "Aqua")
        precondition(parsed?["RunAtLoad"] as? Bool == true)
        precondition(parsed?["KeepAlive"] as? Bool == false)
        precondition(parsed?["ProgramArguments"] as? [String] == ["/usr/bin/open","-g",appURL.standardizedFileURL.path,"--args","--background"])
        let attrs=try fm.attributesOfItem(atPath:manager.plistURL.path)
        precondition(((attrs[.posixPermissions] as? NSNumber)?.intValue ?? 0) & 0o777 == 0o644)

        // 2. Path mismatch detection and update
        let secondAppURL=tempHome.appendingPathComponent("Applications/CC Care Beta.app",isDirectory:true)
        try makeFixtureApp(at:secondAppURL)
        let secondManager=CareAutoStart(homeDirectory:tempHome,bundlePath:secondAppURL.path,runLaunchctl:false)
        let mismatched=secondManager.inspect()
        precondition(mismatched.enabled && mismatched.needsAttention)
        if case .pathMismatch(let path)=mismatched.issue {precondition(path == appURL.standardizedFileURL.path)} else {preconditionFailure("Expected pathMismatch")}
        let updated=try secondManager.enable()
        precondition(updated.enabled && !updated.needsAttention && updated.configuredPath == secondAppURL.standardizedFileURL.path)

        // 3. Target missing detection
        try fm.removeItem(at:secondAppURL)
        let missingState=manager.inspect()
        precondition(missingState.enabled && missingState.needsAttention)
        if case .targetMissing=missingState.issue {} else {preconditionFailure("Expected targetMissing")}

        // 4. Disable removes only desktop autostart plist and preserves Guard plist
        m.setAutoStart(false)
        precondition(!m.autoStartState.enabled && m.autoStartMessage.isEmpty)
        precondition(!fm.fileExists(atPath:manager.plistURL.path))
        let guardContent=try String(contentsOf:guardPlistURL,encoding:.utf8)
        precondition(guardContent == "guard-untouched")

        // 5. Refuse DMG / non-Applications / symlink bundle paths
        let dmgManager=CareAutoStart(homeDirectory:tempHome,bundlePath:"/Volumes/CC Care/CC Care.app",runLaunchctl:false)
        precondition(!dmgManager.inspect().canEnable && dmgManager.inspect().detail.contains("应用程序"))
        let downloadsApp=tempHome.appendingPathComponent("Downloads/CC Care.app",isDirectory:true)
        try makeFixtureApp(at:downloadsApp)
        let downloadsManager=CareAutoStart(homeDirectory:tempHome,bundlePath:downloadsApp.path,runLaunchctl:false)
        precondition(!downloadsManager.inspect().canEnable)
        do {try downloadsManager.enable();preconditionFailure("Downloads path must be refused")} catch {}
        let symlinkApp=tempHome.appendingPathComponent("Applications/CC Care Link.app")
        try fm.createSymbolicLink(at:symlinkApp,withDestinationURL:appURL)
        let symlinkManager=CareAutoStart(homeDirectory:tempHome,bundlePath:symlinkApp.path,runLaunchctl:false)
        precondition(!symlinkManager.inspect().canEnable)

        // 6. Refuse malformed plist and symlink plist (never overwrite or delete)
        try "not-a-plist".write(to:manager.plistURL,atomically:true,encoding:.utf8)
        let malformedState=manager.inspect()
        precondition(malformedState.enabled && malformedState.needsAttention && !malformedState.canEnable)
        do {try manager.enable();preconditionFailure("Malformed plist must not be overwritten")} catch {}
        do {try manager.disable();preconditionFailure("Malformed plist must not be deleted")} catch {}
        try fm.removeItem(at:manager.plistURL)

        let decoy=tempHome.appendingPathComponent("decoy.plist")
        try "keep".write(to:decoy,atomically:true,encoding:.utf8)
        try fm.createSymbolicLink(at:manager.plistURL,withDestinationURL:decoy)
        do {try manager.enable();preconditionFailure("Symlink plist must not be overwritten")} catch {}
        do {try manager.disable();preconditionFailure("Symlink plist must not be deleted")} catch {}
        let decoyContent=try String(contentsOf:decoy,encoding:.utf8)
        precondition(decoyContent == "keep")
        try fm.removeItem(at:manager.plistURL)

        // 7. Silent launch lifecycle (--background -> hidden accessory -> reopen / show restores regular)
        precondition(CareAppLifecycle.shouldStartInBackground(arguments:["/Applications/CC Care.app/Contents/MacOS/CCCare","--background"]))
        precondition(!CareAppLifecycle.shouldStartInBackground(arguments:["/Applications/CC Care.app/Contents/MacOS/CCCare"]))

        let app=NSApplication.shared
        let bgLifecycle=CareAppLifecycle(launchInBackground:true)
        bgLifecycle.model=m
        bgLifecycle.applicationWillFinishLaunching(Notification(name:NSApplication.willFinishLaunchingNotification))
        precondition(app.activationPolicy() == .accessory)

        let win=NSWindow(contentRect:NSRect(x:0,y:0,width:240,height:160),styleMask:[.titled,.closable],backing:.buffered,defer:false)
        win.isReleasedWhenClosed=false
        win.makeKeyAndOrderFront(nil)
        bgLifecycle.attach(win)
        precondition(!win.isVisible && win.alphaValue == 0 && app.activationPolicy() == .accessory,"Background launch must suppress initial main window")
        await Task.yield();try await Task.sleep(for:.milliseconds(50))
        precondition(!win.isVisible && app.activationPolicy() == .accessory)

        let reopened=bgLifecycle.applicationShouldHandleReopen(app,hasVisibleWindows:false)
        precondition(reopened && app.activationPolicy() == .regular && win.alphaValue == 1 && win.isVisible,"Reopen must restore regular window")
        win.close()

        // 8. Command palette search finds auto-start entry
        precondition(CareDestination.matching("开机").contains{$0.title == "开机自动启动"})
        precondition(CareDestination.matching("登录项").contains{$0.title == "开机自动启动"})

        print("verify-autostart-ui: ok")
    }
}
