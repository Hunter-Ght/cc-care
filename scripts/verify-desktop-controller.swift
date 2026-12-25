import Foundation

@main struct VerifyDesktopController {
    @MainActor static func main() async throws {
        let domain="local.cac.controller-test."+UUID().uuidString
        let defaults=UserDefaults(suiteName:domain)!
        defer{defaults.removePersistentDomain(forName:domain)}
        defaults.set(["b":["script":"/b/script.js","extension":"/b/plugin","policy":"/b/policy.json","project":"/b/project","code":"/b/code"]],forKey:"cac.forms.v2")
        var commands:[[String]]=[]
        let m=Controller(defaults:defaults,commandSink:{commands.append($0)})
        m.env="a";m.node="node-a";m.script="/a/script.js";m.policy="/a/policy.json";m.extensionPath="/a/plugin";m.configured=true;m.hasChecked=true;m.privacyReady=true;m.vscodeReady=true;m.browserReady=true;m.loginURL="https://example.invalid/private"
        m.selectConfiguration("b")
        precondition(commands.last==["desktop","profile","b"])
        precondition(m.env=="b" && m.node.isEmpty && m.script.isEmpty && m.policy.isEmpty && m.extensionPath.isEmpty)
        precondition(m.project=="/b/project" && m.code=="/b/code")
        precondition(!m.configured && !m.hasChecked && !m.launchAvailable && m.loginURL.isEmpty)
        m.consumeProfile(["env":"b","node":"node-b","country":"JP","socket":"/b/socket","secret":"","upstream":"http://127.0.0.1:18000","port":"18001","binary":"/b/claude","firefox":"/b/firefox","script":"","extension":"","policy":""])
        precondition(m.node=="node-b" && m.script=="/b/script.js" && m.extensionPath=="/b/plugin" && m.policy=="/b/policy.json")
        precondition((defaults.dictionary(forKey:"cac.forms.v2") as? [String:[String:String]])?["a"]?["script"]=="/a/script.js")
        m.selectConfiguration("fresh",fresh:true)
        precondition(commands.last==["desktop","draft","fresh"] && m.script.isEmpty && m.project.isEmpty)
        m.consumeProfile(["env":"fresh","node":"","country":"","socket":"","secret":"","upstream":"http://127.0.0.1:18002","port":"18003","binary":"","firefox":"","script":"","extension":"","policy":""])
        precondition(m.script.isEmpty && m.policy.isEmpty && m.extensionPath.isEmpty)
        m.deploymentPlanID="old-preview";m.deploymentReviewed=true;m.deploymentChanged()
        precondition(m.deploymentPlanID.isEmpty && !m.deploymentReviewed)
        m.consumeLocalData("data-plan",#"{"id":"fixture","environment":"fresh","kind":"backup","title":"备份","targets":[],"backupID":""}"#)
        precondition(m.dataPreview?.id=="fixture")
        m.consumeLocalData("data-plan",#"{"id":"wrong-profile","environment":"other","kind":"backup","title":"备份","targets":[],"backupID":""}"#)
        precondition(m.dataPreview?.id=="fixture")
        m.consumeLocalData("data-plan",#"{"id":"purge-resume","environment":"fresh","kind":"recover","title":"处理中断","targets":[],"backupID":"old","permanentDeletion":true,"recoveryAction":"complete-backup-deletion"}"#)
        precondition(m.dataPreview?.permanentDeletion==true && m.dataPreview?.recoveryAction=="complete-backup-deletion")
        precondition(m.confirmationText(["desktop","data-apply","fresh","purge-resume"]).contains("永久"))
        m.consumeLocalData("data-inventory",#"{"environment":"fresh","rows":[],"backups":[{"id":"partial","kind":"未完成","createdAt":"2026-10-24T00:00:00Z","files":0,"bytes":0,"state":"incomplete"}],"interrupted":false,"external":[],"temporary":{"count":1,"needsCleanup":true}}"#)
        m.dataBackup="partial";precondition(!m.selectedBackupUsable && m.dataReport?.temporary?.needsCleanup==true)
        m.consumeLocalData("data-import",#"{"backupID":"newly-imported","applied":false}"#)
        precondition(m.dataBackup=="newly-imported")
        m.consumeLocalData("data-audit",#"{"environment":"fresh","external":[],"authentication":{"loginState":"unknown","sources":[{"id":"keychain","label":"钥匙串","present":null,"status":"not-inspected"}],"notes":[]}}"#)
        precondition(m.dataAudit?.authentication.sources.first?.present==nil)
        let measured = #"{"browserMeasured":true,"measuredAt":"2026-10-24T00:00:00Z","observations":{"timezone":"Atlantic/Reykjavik","utcOffsetMinutes":0,"languages":["en-US"],"browser":"Firefox","browserMajor":158,"platform":"Mac","hardwareConcurrency":8,"canvasAvailable":true,"webRTCAvailable":false},"checks":{"firefox":true,"webRTCDisabled":true,"timezoneUTC":true},"configuration":{"settingsMatch":true,"process":"running","expectedProxyPort":17900,"cliHandoffSupported":true,"cliHandoffVersion":"2.1.304"},"guard":{"state":"ready","fresh":true}}"#
        m.browserCheck=try JSONDecoder().decode(BrowserCheckReport.self,from:Data(measured.utf8));m.browserCheckOutput=measured
        precondition(m.browserCheck?.checks.webRTCDisabled==true && m.browserCheck?.guard?.fresh==true)
        m.invalidateStatus();precondition(m.browserCheck==nil && m.browserCheckOutput.isEmpty)
        m.transferPassword="must-clear-on-switch"
        m.dataBackup="old-backup";m.dataChoice="history"
        m.selectConfiguration("fresh2",fresh:true)
        precondition(m.dataPreview==nil && m.dataReport==nil && m.dataBackup.isEmpty && m.dataChoice=="cache" && m.dataAudit==nil && m.transferPassword.isEmpty)
        m.previewLocalData("browser")
        precondition(commands.last?.prefix(3)==["desktop","data-plan","fresh2"])
        let input=try JSONSerialization.jsonObject(with:Data(commands.last!.last!.utf8)) as! [String:String]
        precondition(input["kind"]=="browser" && input["backup"]=="")
        precondition(m.hint("Local data operation was interrupted").contains("本地资料"))
        m.rememberResult(["desktop","deployment-apply","fresh","fixture"])
        let summary=m.resultSummary
        m.rememberResult(["desktop","dashboard","fresh"])
        precondition(summary.contains("重载") && m.resultSummary==summary)
        precondition(m.hint("Guard service could not be loaded by launchd").contains("macOS"))
        precondition(m.hint("Guard service startup has no status response").contains("没有返回状态"))
        // Selection is not an opening; each entry has its own software gate.
        let folder=FileManager.default.temporaryDirectory.appendingPathComponent("CAC 项目 ' "+UUID().uuidString)
        try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:true)
        defer{try? FileManager.default.removeItem(at:folder)}
        m.configured=true;m.binary="/bin/sh";m.code="/missing/code";m.consumeProfile(["env":m.env,"binary":"/bin/sh"])
        m.selectProject(folder.path)
        precondition(m.projectAvailable && m.terminalAvailable && !m.launchAvailable)
        precondition(m.projects.count==1 && m.projects[0].lastOpened==nil)
        m.openProjectTerminal()
        precondition(commands.last==["desktop","environment-switch-check",m.env])
        _=m.consumeEnvironmentResult(["desktop","environment-switch-check",m.env],"{\"environment\":\"\(m.env)\",\"allowed\":true,\"blockers\":[]}")
        precondition(commands.last?.prefix(2)==["desktop","terminal-open"])
        let terminal=try JSONSerialization.jsonObject(with:Data(commands.last!.last!.utf8)) as! [String:String]
        precondition(terminal["project"]==folder.path && terminal["env"]==m.env)
        m.code="/bin/sh";m.hasChecked=false;m.guardState="expired"
        precondition(m.launchAvailable && m.terminalAvailable) // Core always revalidates on click.
        m.recordProject(folder.path,mode:.cli)
        precondition(m.projects.count==1 && m.projects[0].preferredMode == .cli)
        m.pinProject(folder.path);precondition(m.currentProjectPinned)
        m.forgetProject(folder.path);m.reloadProjects();precondition(m.projects.isEmpty)
        precondition(FileManager.default.fileExists(atPath:folder.path))
        let prepared=PreparedTerminal(commandFile:"unused",requestId:"fixture",environment:m.env,project:folder.path,handoffOnly:true,purpose:nil)
        m.busy=true;m.finishTerminalHandoff(prepared,error:nil)
        precondition(!m.busy && commands.last==["desktop","dashboard",m.env])
        precondition(m.projects.count==1 && m.projects[0].preferredMode == .cli && m.resultSummary.contains("请求打开"))
        let count=commands.count
        m.busy=true;m.finishTerminalHandoff(prepared,error:NSError(domain:"fixture",code:1))
        precondition(!m.busy && m.failed && commands.count==count && m.progress.contains("终端没有打开"))
        m.openPreparedTerminal(#"{"commandFile":"/tmp/unsafe.command","requestId":"x","environment":"fresh2","project":"/tmp","handoffOnly":true}"#)
        precondition(m.failed && m.progress.contains("已停止"))
        // Two installed clients require a choice; reading discovery cannot silently select one.
        let freshDefaults=UserDefaults(suiteName:domain+".fresh")!
        defer{freshDefaults.removePersistentDomain(forName:domain+".fresh")}
        let freshModel=Controller(defaults:freshDefaults,commandSink:{_ in})
        let both:[[String:Any]]=[
            ["id":"verge","title":"Clash Verge","installed":true,"appPath":"/Applications/Clash Verge.app","sockets":["/verge.sock"],"scripts":["/verge.js"],"scriptAssociation":["path":"/verge.js"]],
            ["id":"party","title":"Clash Party","installed":true,"appPath":"/Applications/Clash Party.app","sockets":["/party.sock"],"scripts":["/party.js"],"scriptAssociation":["path":"/party.js"]]]
        freshModel.selectConnectionMethod(shared:true)
        freshModel.consumeDiscovery(["proxyClients":both])
        precondition(freshModel.proxySelectionRequired && freshModel.socket.isEmpty && freshModel.script.isEmpty)
        freshModel.showJourneyStep(1);freshModel.readProxyNodes()
        precondition(freshModel.journeyPageIndex==0 && freshModel.progress.contains("选择正在使用"))
        precondition((freshDefaults.dictionary(forKey:"cac.fields") as? [String:String])?["proxyClient"]==nil)
        freshModel.chooseProxyClient("verge")
        precondition(!freshModel.proxySelectionRequired && freshModel.socket=="/verge.sock" && freshModel.script=="/verge.js")
        freshModel.configured=true;freshModel.savedProxyClient="verge";freshModel.node="old";freshModel.country="US";freshModel.secret="/old-secret";freshModel.controllerURL="http://127.0.0.1:9999";freshModel.loginURL="https://example.invalid/private";freshModel.profilePlanID="old";freshModel.scriptConfirmed=true;freshModel.deploymentPlanID="old";freshModel.deploymentReviewed=true
        freshModel.chooseProxyClient("party")
        precondition(freshModel.socket=="/party.sock" && freshModel.controllerURL.isEmpty && freshModel.secret.isEmpty && freshModel.node.isEmpty && freshModel.country.isEmpty)
        precondition(freshModel.script=="/party.js" && !freshModel.scriptConfirmed && freshModel.loginURL.isEmpty && freshModel.profilePlanID.isEmpty && freshModel.deploymentPlanID.isEmpty && !freshModel.deploymentReviewed)
        precondition(freshModel.proxyClientChangePending && freshModel.env=="work" && freshModel.binary.isEmpty)
        freshModel.consumeDashboard(["configured":true,"serviceLoaded":true,"guard":"ready","expiresAt":Date().timeIntervalSince1970*1000+10000,"proxyClient":"verge"])
        precondition(!freshModel.backgroundFresh(Date().addingTimeInterval(1)) && freshModel.backgroundTitle(Date()).contains("尚未保存") && freshModel.backgroundDetail(Date()).contains("Clash Verge"))
        let reopened=Controller(defaults:freshDefaults,commandSink:{_ in})
        precondition(reopened.proxyClient=="party" && reopened.proxyClientConfirmed)
        // First use with both old and current Party sockets must remain actionable.
        var nodeReadCalls:[[String]]=[]
        let nodeRead=Controller(defaults:UserDefaults(suiteName:domain+".nodes")!,commandSink:{nodeReadCalls.append($0)})
        defer{UserDefaults(suiteName:domain+".nodes")!.removePersistentDomain(forName:domain+".nodes")}
        nodeRead.selectConnectionMethod(shared:true)
        nodeRead.consumeDiscovery(["proxyClients":[["id":"party","installed":true,"sockets":["/old-party.sock","/current-party.sock"]]]])
        precondition(nodeRead.proxyClientConfirmed && nodeRead.socket.isEmpty)
        nodeRead.readProxyNodes()
        precondition(nodeReadCalls.last?.prefix(2)==["desktop","nodes"])
        let nodeInput=try JSONSerialization.jsonObject(with:Data(nodeReadCalls.last!.last!.utf8)) as! [String:Any]
        precondition(nodeInput["autoDetect"] as? Bool==true && nodeInput["proxyClient"] as? String=="party")
        nodeRead.consumeProxyNodes(#"{"proxyClient":"party","socket":"/current-party.sock","controllerURL":"","nodes":[{"name":"ISP fixture","type":"Vless","provider":"isp_2"}]}"#)
        precondition(nodeRead.socket=="/current-party.sock" && nodeRead.nodeChoicesLoaded && nodeRead.nodes==["ISP fixture"] && nodeRead.node.isEmpty)
        nodeRead.consumeProxyNodes(#"{"proxyClient":"verge","socket":"/wrong.sock","nodes":[]}"#)
        precondition(nodeRead.socket=="/current-party.sock")
        precondition(nodeRead.hint("Error: 检测到多个 Clash 控制接口，请重新打开所选 Clash\n    at read")=="检测到多个 Clash 控制接口，请重新打开所选 Clash")
        // An existing ISP script is not the automatic connection target; first use
        // previews client registration and trusts only the verified apply result.
        nodeRead.script="/existing-isp.js";nodeRead.previewClashSetup()
        let setupArgs=nodeReadCalls.last!
        let setupInput=try JSONSerialization.jsonObject(with:Data(setupArgs.last!.utf8)) as! [String:String]
        precondition(setupArgs.prefix(2)==["desktop","clash-setup-plan"] && setupInput["script"]=="")
        let preview=#"{"id":"fixture","environment":"work","proxyClient":"party","script":"/cccare.js","message":"将添加独立配置","requiresClientRestart":true,"changes":[{"path":"/cccare.js","kind":"file","action":"create"}]}"#
        nodeRead.consumeClashSetup(setupArgs,preview)
        precondition(nodeRead.clashSetupPreviewCurrent && !nodeRead.clashSetupReady && nodeRead.script=="/existing-isp.js")
        nodeRead.applyClashSetup();precondition(nodeRead.pending==["desktop","clash-setup-apply","work","fixture"])
        let verified=preview.dropLast()+#", "verified":true, "routeReady":false}"#
        nodeRead.consumeClashSetup(["desktop","clash-setup-apply","work","fixture"],String(verified))
        precondition(nodeRead.clashSetupReady && nodeRead.script=="/cccare.js" && nodeRead.progress.contains("重新打开"))
        precondition(nodeRead.guardState != "ready")
        nodeRead.script="/edited.js";nodeRead.invalidateClashSetupIfEdited()
        precondition(!nodeRead.clashSetupReady && !nodeRead.clashSetupPreviewCurrent)
        nodeRead.clashSetupManual=true;nodeRead.previewClashSetup()
        let manualInput=try JSONSerialization.jsonObject(with:Data(nodeReadCalls.last!.last!.utf8)) as! [String:String]
        precondition(manualInput["script"]=="/edited.js")
        precondition(nodeRead.hint(#"{"error":"首次关联接入配置前，请完全退出所选 Clash"}"#).contains("完全退出"))
        // A legacy saved profile remains Verge, rather than adopting a previously viewed Party draft.
        freshModel.consumeProfile(["env":"work","node":"legacy","country":"JP","socket":"/legacy.sock"])
        precondition(freshModel.proxyClient=="verge" && freshModel.proxyClientConfirmed && freshModel.savedProxyClient=="verge" && !freshModel.proxyClientChangePending)
        // Loaded service alone is not proof of readiness. Expiry, unknown service and stale UI all fail closed.
        let now=Date()
        freshModel.consumeDashboard(["configured":true,"serviceLoaded":true,"service":["loaded":true,"running":true,"pid":12345],"guardPID":12345,"guard":"ready","expiresAt":now.timeIntervalSince1970*1000+10000])
        precondition(freshModel.backgroundFresh(now.addingTimeInterval(1)))
        precondition(!freshModel.backgroundFresh(now.addingTimeInterval(11)))
        freshModel.guardExpires=now.timeIntervalSince1970*1000+60000
        precondition(!freshModel.backgroundFresh(now.addingTimeInterval(16)))
        freshModel.guardState="blocked"
        precondition(!freshModel.backgroundFresh(now.addingTimeInterval(1)))
        freshModel.guardState="ready";freshModel.consumeBackground(["serviceLoaded":false])
        precondition(!freshModel.backgroundFresh(now.addingTimeInterval(1)))
        freshModel.consumeBackground(["state":"ready"])
        precondition(!freshModel.backgroundFresh(now.addingTimeInterval(1)))
        freshModel.consumeBackground(["serviceLoaded":true])
        precondition(!freshModel.backgroundFresh(Date())) // Old boolean-only reports are informational.
        freshModel.consumeBackground(["service":["loaded":true,"running":false,"pid":12345],"pid":12345])
        precondition(!freshModel.backgroundFresh(Date()) && freshModel.backgroundTitle(Date()).contains("没有运行")) // launchd crash loop.
        freshModel.consumeBackground(["service":["loaded":true,"running":true,"pid":12345],"pid":23456])
        precondition(!freshModel.backgroundFresh(Date()) && freshModel.backgroundDetail(Date()).contains("后台保护进程")) // A manual Guard answered instead.
        freshModel.consumeBackground(["service":["loaded":true,"running":true,"pid":0],"pid":0])
        precondition(!freshModel.backgroundFresh(Date()))
        freshModel.consumeBackground(["service":["loaded":true,"running":true,"pid":12345],"pid":12345])
        precondition(freshModel.backgroundFresh(Date().addingTimeInterval(1))) // Guard status uses top-level pid.
        freshModel.consumeBackground(nil)
        precondition(freshModel.backgroundLoaded==nil && freshModel.backgroundRunning==nil && freshModel.backgroundPID==nil && freshModel.observedGuardPID==nil && freshModel.backgroundObservedAt==nil)
        // Managed cache and profile state are separate. Unsupported daily plugin does not block a known pair.
        let pluginDefaults=UserDefaults(suiteName:domain+".plugin")!
        defer{pluginDefaults.removePersistentDomain(forName:domain+".plugin")}
        var pluginCommands:[[String]]=[]
        let plugin=Controller(defaults:pluginDefaults,commandSink:{pluginCommands.append($0)})
        let managed:[String:Any]=["version":"2.1.304","extension":"/managed/extension","binary":"/managed/extension/resources/claude","ready":true,"cached":true,"source":"marketplace"]
        plugin.consumeDiscovery(["managedExtension":managed,"extensions":[["version":"2.1.309","supported":false,"path":"/daily/plugin","binary":"/daily/claude"]]])
        precondition(plugin.extensionPath=="/managed/extension" && plugin.binary=="/managed/extension/resources/claude")
        precondition(plugin.managedExtension?.ready==true && !plugin.vscodeReady && !plugin.privacyReady && !plugin.pluginUpdatePending)
        plugin.configured=true;plugin.extensionPath="/current/plugin";plugin.binary="/current/claude";plugin.consumeDiscovery(["managedExtension":managed])
        precondition(plugin.extensionPath=="/current/plugin" && plugin.binary=="/current/claude")
        plugin.vscodeReady=true;plugin.privacyReady=true;plugin.profilePlanID="old";plugin.deploymentPlanID="old";plugin.deploymentReviewed=true
        plugin.consumeManagedExtension(managed,stage:true)
        precondition(plugin.pluginUpdatePending && !plugin.vscodeReady && !plugin.privacyReady && plugin.profilePlanID.isEmpty && plugin.deploymentPlanID.isEmpty && !plugin.deploymentReviewed)
        precondition(plugin.configured && pluginCommands.isEmpty && plugin.resultSummary.contains("预览保存"))
        precondition(plugin.extensionPath=="/managed/extension" && plugin.binary=="/managed/extension/resources/claude")
        let restoredPlugin=Controller(defaults:pluginDefaults,commandSink:{_ in})
        restoredPlugin.configured=true
        restoredPlugin.consumeProfile(["env":"work","binary":"/current/claude","extension":"/current/plugin"])
        precondition(restoredPlugin.pluginUpdatePending && restoredPlugin.binary=="/managed/extension/resources/claude" && restoredPlugin.extensionPath=="/managed/extension")
        restoredPlugin.consumeDashboard(["configured":true,"privacyReady":true,"vscodeReady":true,"guard":"ready","expiresAt":Date().timeIntervalSince1970*1000+60000,"service":["loaded":true,"running":true,"pid":12345],"guardPID":12345])
        precondition(restoredPlugin.pluginUpdatePending && !restoredPlugin.backgroundFresh(Date()) && restoredPlugin.backgroundTitle(Date()).contains("新插件尚未保存") && restoredPlugin.backgroundDetail(Date()).contains("重新准备"))
        restoredPlugin.consumeProfile(["env":"work","binary":"/managed/extension/resources/claude","extension":"/managed/extension"])
        precondition(!restoredPlugin.pluginUpdatePending && (pluginDefaults.dictionary(forKey:"cac.pluginDrafts.v1") as? [String:[String:String]])?["work"]==nil)
        // A ready report is staged without a download; only a missing one installs.
        plugin.managedExtension=nil
        plugin.prepareManagedExtension()
        precondition(pluginCommands.last==["desktop","extension-install"])
        precondition(plugin.consumeExtensionEvent(#"CC_CARE_EVENT {"stage":"download","received":25,"total":100}"#) && plugin.pluginInstallProgress.contains("25%"))
        precondition(plugin.consumeExtensionEvent(#"CC_CARE_EVENT {"stage":"retry","attempt":2,"maximumAttempts":2}"#) && plugin.pluginInstallProgress.contains("重新下载") && !plugin.pluginInstallProgress.contains("25%"))
        plugin.extensionInstallDidFail(#"{"error":"unable to get local issuer certificate"}"#)
        precondition(plugin.pluginInstallProgress.contains("证书验证失败") && plugin.pluginInstallProgress.contains("没有安装"))
        precondition(plugin.consumeExtensionEvent(#"CC_CARE_EVENT {"stage":"extract"}"#) && plugin.pluginInstallProgress.contains("解压"))
        let beforeEvent=plugin.pluginInstallProgress
        precondition(plugin.consumeExtensionEvent("CC_CARE_EVENT invalid-json") && plugin.pluginInstallProgress==beforeEvent)
        precondition(!plugin.consumeExtensionEvent("download failed"))
        precondition(ManagedExtension(["version":"2.1.309","ready":true])?.ready==false)
        precondition(ManagedExtension(["version":"2.1.304","ready":true,"extension":"/managed/extension","binary":"/outside/claude"])?.ready==false)
        plugin.extensionPath="/kept/plugin";plugin.binary="/kept/claude";plugin.consumeManagedExtension(managed,stage:false)
        precondition(plugin.extensionPath=="/kept/plugin" && plugin.binary=="/kept/claude")
        plugin.extensionInstallDidFail("SHA256 checksum mismatch");precondition(plugin.pluginInstallProgress.contains("校验失败") && plugin.managedExtension==nil)
        plugin.extensionInstallDidFail("managed cache corrupt");precondition(plugin.pluginInstallProgress.contains("缓存损坏"))
        plugin.extensionInstallDidFail("缓存检查未通过，现有文件已保留");precondition(plugin.pluginInstallProgress.contains("缓存损坏") && plugin.pluginInstallProgress.contains("重新下载"))
        plugin.extensionInstallDidFail("插件完整性检查失败，已停止安装，请重试");precondition(plugin.pluginInstallProgress.contains("校验失败"))
        plugin.extensionInstallDidFail("插件后端程序校验失败");precondition(plugin.pluginInstallProgress.contains("校验失败"))
        plugin.extensionInstallDidFail("插件下载超时，请重试");precondition(plugin.pluginInstallProgress.contains("下载没有完成"))
        plugin.extensionInstallDidFail("插件正在准备中，请稍候");precondition(plugin.pluginInstallProgress.contains("另一次"))
        plugin.extensionInstallDidFail("上次插件展开进程尚未结束，请稍候重试");precondition(plugin.pluginInstallProgress.contains("另一次"))
        let invalidCache=ManagedExtension(["version":"2.1.304","ready":false,"cached":true,"preparing":true,"reason":"缓存检查未通过"])
        precondition(invalidCache?.cached==true && invalidCache?.ready==false && invalidCache?.preparing==true && invalidCache?.reason=="缓存检查未通过")
        plugin.extensionInstallDidFail("extension download HTTP 503");precondition(plugin.pluginInstallProgress.contains("下载没有完成"))
        plugin.extensionInstallDidFail("another preparation lock is active");precondition(plugin.pluginInstallProgress.contains("另一次"))
        plugin.extensionInstallDidFail();precondition(plugin.pluginInstallFailed && plugin.resultSummary.contains("没有更换"))
        plugin.extensionInstallDidFail(cancelled:true);precondition(!plugin.failed && plugin.pluginInstallProgress.contains("已取消"))
        // Real local child writes fragmented progress to stderr and final JSON to stdout.
        // The UI must display progress before completion and still parse the final result.
        let transportRoot=FileManager.default.temporaryDirectory.appendingPathComponent("cccare-plugin-transport-"+UUID().uuidString)
        try FileManager.default.createDirectory(at:transportRoot.appendingPathComponent("core/bin"),withIntermediateDirectories:true)
        defer{try? FileManager.default.removeItem(at:transportRoot)}
        let nodePath=ProcessInfo.processInfo.environment["CAC_TEST_NODE"] ?? "/opt/homebrew/opt/node@22/bin/node"
        precondition(FileManager.default.isExecutableFile(atPath:nodePath))
        try FileManager.default.createSymbolicLink(atPath:transportRoot.appendingPathComponent("node").path,withDestinationPath:nodePath)
        let fakeProcess = #"""
        process.stderr.write('CC_CARE_EVENT {"stage":"down');
        setTimeout(()=>process.stderr.write('load","received":25,"total":100}\n'),40);
        setTimeout(()=>{process.stdout.write(JSON.stringify({version:'2.1.304',extension:'/fixture/extension',binary:'/fixture/extension/claude',ready:true,cached:false,source:'fixture'}));},1800);
        """#
        try fakeProcess.write(to:transportRoot.appendingPathComponent("core/bin/desktop.cjs"),atomically:true,encoding:.utf8)
        let transport=Controller(defaults:pluginDefaults)
        transport.configured=false;transport.busy=true
        transport.launch(["desktop","extension-install"],input:nil,resource:transportRoot)
        for _ in 0..<40 {if transport.pluginInstallProgress.contains("25%") || !transport.busy {break};try await Task.sleep(for:.milliseconds(100))}
        precondition(transport.busy && transport.pluginInstallProgress.contains("25%"))
        for _ in 0..<30 {if !transport.busy {break};try await Task.sleep(for:.milliseconds(100))}
        precondition(!transport.busy && !transport.failed && transport.managedExtension?.ready==true && transport.binary=="/fixture/extension/claude")
        precondition(!transport.vscodeReady && transport.output.contains("退出状态：0"))
        // Durable change flow keeps drafts, review, preparation, deployment and runtime
        // acceptance distinct. These are controller fixtures, not real network acceptance.
        let flowDefaults=UserDefaults(suiteName:domain+".flow")!
        defer{flowDefaults.removePersistentDomain(forName:domain+".flow")}
        var flowCommands:[[String]]=[]
        let flow=Controller(defaults:flowDefaults,commandSink:{flowCommands.append($0)})
        let base:[String:String]=["env":"work","node":"original","country":"US","proxyClient":"verge","binary":"/bin/sh","extension":"/fixture/extension","firefox":"/old/firefox","script":"/fixture/script.js","socket":"/fixture/socket"]
        flow.consumeProfile(base);flow.configured=true;flow.node="replacement";flow.configurationEdited()
        precondition(flow.hasConfigurationDraft && flow.configurationChanges.count==1 && flow.changeFlowPhase=="draft")
        flow.beginChangeFlow();precondition(flow.page=="设置向导")
        flow.previewChanges();precondition(flowCommands.last?.prefix(2)==["desktop","profile-update-plan"] && flow.changeFlowPhase=="review")
        let resumed=Controller(defaults:flowDefaults,commandSink:{_ in})
        resumed.consumeProfile(base);resumed.configured=true
        precondition(resumed.node=="replacement" && resumed.hasConfigurationDraft && resumed.changeFlowPhase=="draft" && resumed.profilePlanID.isEmpty)
        resumed.consumeProfile(base);resumed.configured=true
        precondition(resumed.node=="replacement") // Repeated reads cannot discard the draft.
        resumed.discardConfigurationChanges()
        precondition(resumed.node=="original" && !resumed.hasConfigurationDraft && resumed.changeFlowPhase.isEmpty)
        flow.firefox="/new/firefox";flow.configurationEdited()
        flow.consumeChangeResult(["desktop","profile-update-apply","work","fixture"],"{}")
        precondition(!flow.hasConfigurationDraft && flow.changeFlowPhase=="prepare" && flow.changeFlowBlocksLaunch)
        let preparedResume=Controller(defaults:flowDefaults,commandSink:{_ in})
        var applied=base;applied["node"]="replacement"
        preparedResume.consumeProfile(applied);preparedResume.configured=true
        precondition(preparedResume.changeFlowPhase=="prepare" && preparedResume.firefox=="/new/firefox" && !preparedResume.hasConfigurationDraft)
        preparedResume.consumeChangeResult(["desktop","deployment-plan","fixture"],"{}")
        precondition(preparedResume.changeFlowPhase=="deploy")
        preparedResume.consumeChangeResult(["desktop","deployment-apply","work","fixture"],"{}")
        precondition(preparedResume.changeFlowPhase=="reload" && preparedResume.needsClashReload)
        preparedResume.node="mistyped";preparedResume.configurationEdited();preparedResume.discardConfigurationChanges()
        precondition(preparedResume.node=="replacement" && preparedResume.changeFlowPhase=="reload" && preparedResume.needsClashReload)
        let reloadResume=Controller(defaults:flowDefaults,commandSink:{_ in})
        reloadResume.consumeProfile(applied);reloadResume.configured=true
        precondition(reloadResume.changeFlowPhase=="reload" && reloadResume.needsClashReload)
        reloadResume.acknowledgeClashReload()
        precondition(reloadResume.changeFlowPhase=="check" && !reloadResume.needsClashReload && reloadResume.guardState != "ready")
        reloadResume.consumeChangeResult(["desktop","ready","work"],"{}")
        let freshExpiry=Date().timeIntervalSince1970*1000+60000
        reloadResume.consumeDashboard(["configured":true,"privacyReady":true,"vscodeReady":true,"browserReady":true,"guard":"ready","expiresAt":freshExpiry,"service":["loaded":true,"running":true,"pid":123],"guardPID":456])
        precondition(reloadResume.changeFlowPhase=="check") // A different process cannot complete the flow.
        reloadResume.consumeChangeResult(["desktop","ready","work"],"{}")
        reloadResume.consumeDashboard(["configured":true,"privacyReady":true,"vscodeReady":true,"browserReady":true,"guard":"ready","expiresAt":freshExpiry,"service":["loaded":true,"running":true,"pid":123],"guardPID":123])
        precondition(reloadResume.changeFlowPhase=="complete" && !reloadResume.changeFlowBlocksLaunch)
        reloadResume.guardExpires=0
        precondition(!reloadResume.backgroundFresh(Date())) // Historical completion is not current freshness.
        let remembered=Controller(defaults:flowDefaults,commandSink:{_ in})
        remembered.showJourneyStep(2);precondition(remembered.journeyPageIndex==2) // viewing a step is not progress
        remembered.selectConfiguration("other",fresh:true);precondition(remembered.journeyInspection==nil && remembered.changeFlowPhase.isEmpty)
        // Provider-backed nodes preserve source identity, even when names collide.
        let providerDefaults=UserDefaults(suiteName:domain+".provider")!
        defer{providerDefaults.removePersistentDomain(forName:domain+".provider")}
        var providerCommands:[[String]]=[]
        let provider=Controller(defaults:providerDefaults,commandSink:{providerCommands.append($0)})
        let providerBase:[String:String]=["env":"work","node":"Same Name","nodeProvider":"","country":"US","proxyClient":"party","binary":"/bin/sh","extension":"/fixture/extension","firefox":"/bin/sh","script":"/fixture/script.js","socket":"/fixture/socket"]
        provider.consumeProfile(providerBase);provider.configured=true
        provider.consumeNodeChoices([["name":"Same Name","type":"Vless"],["name":"Same Name","type":"Vless","provider":"isp_2"],["name":"Same Name","type":"Vless","provider":"another-provider"]])
        precondition(provider.nodeChoices.count==3 && provider.nodes==["Same Name"] && provider.nodeProvider.isEmpty)
        precondition(Set(provider.nodeChoices.map(\.id)).count==3)
        precondition(provider.nodeSources==["","another-provider","isp_2"])
        provider.nodeProviderSelection="isp_2"
        precondition(provider.nodeProvider=="isp_2" && provider.node.isEmpty && provider.nodesInSelectedSource.count==1)
        provider.nodeSelection=provider.nodesInSelectedSource[0].id
        provider.nodeProviderSelection=""
        precondition(provider.node.isEmpty && provider.nodeProvider.isEmpty)
        provider.nodeSelection=provider.nodesInSelectedSource[0].id
        precondition(provider.node=="Same Name")
        let isp=provider.nodeChoices.first{$0.provider=="isp_2"}!
        let originalInputs=provider.profileInputs
        provider.deploymentPlanID="stale-provider-plan";provider.profilePlanID="stale-profile-plan"
        provider.nodeSelection=isp.id
        precondition(provider.node=="Same Name" && provider.nodeProvider=="isp_2" && provider.profileInputs != originalInputs)
        precondition(provider.deploymentPlanID.isEmpty && provider.profilePlanID.isEmpty && provider.hasConfigurationDraft)
        precondition(provider.configurationChanges.count==1 && provider.configurationChanges.first?.id=="nodeProvider")
        provider.previewChanges()
        let providerInput=try JSONSerialization.jsonObject(with:Data(providerCommands.last!.last!.utf8)) as! [String:String]
        precondition(providerInput["nodeProvider"]=="isp_2")
        let providerResume=Controller(defaults:providerDefaults,commandSink:{_ in})
        providerResume.consumeProfile(providerBase);providerResume.configured=true
        precondition(providerResume.nodeProvider=="isp_2" && providerResume.node=="Same Name" && providerResume.hasConfigurationDraft)
        providerResume.consumeNodeChoices([["name":"Same Name","provider":"another-provider","type":"Vless"]])
        precondition(providerResume.selectedNodeMissing && providerResume.selectedSourceUnavailable && !providerResume.nodeReady && providerResume.nodeProvider=="isp_2")
        providerResume.discardConfigurationChanges()
        precondition(providerResume.nodeProvider.isEmpty && !providerResume.hasConfigurationDraft)
        providerResume.consumeNodeChoices([["name":"Same Name","provider":"isp_2"],["name":"Same Name","provider":"isp_2"]])
        precondition(providerResume.nodeChoices.isEmpty && providerResume.progress.contains("重名"))
        providerResume.node="";providerResume.nodeProvider="";providerResume.consumeNodeChoices([["name":"Only ISP","provider":"isp_2"]])
        precondition(providerResume.node.isEmpty && providerResume.nodeProvider.isEmpty) // Never guess a source or node.
        providerResume.nodeSelection="not-a-candidate"
        precondition(providerResume.node.isEmpty)
        providerResume.nodeSelection=providerResume.nodeChoices[0].id
        precondition(providerResume.node=="Only ISP" && providerResume.nodeProvider=="isp_2")
        providerResume.chooseProxyClient("verge")
        precondition(providerResume.node.isEmpty && providerResume.nodeProvider.isEmpty && providerResume.nodeChoices.isEmpty && !providerResume.nodeChoicesLoaded)
        providerResume.selectConfiguration("new-provider-profile",fresh:true)
        precondition(providerResume.nodeProvider.isEmpty && providerResume.nodeChoices.isEmpty)
        providerResume.nodeProvider="stale-source"
        providerResume.consumeProfile(["env":"new-provider-profile","node":"Ordinary","country":"US"])
        precondition(providerResume.nodeProvider.isEmpty) // Old ordinary profiles cannot inherit another provider.
        precondition(ProxyNodeItem.selectionID(provider:"a|b",name:"c") != ProxyNodeItem.selectionID(provider:"a",name:"b|c"))
        precondition(ProxyNodeItem(["name":"bad\nnode","provider":"isp_2"])==nil)
        precondition(providerResume.hint("Provider selector has an unsafe empty fallback").contains("备用出口"))
        precondition(providerResume.hint("Provider node name conflicts with another source").contains("同名"))
        precondition(providerResume.hint("Legacy Guard migration required").contains("迁移"))
        precondition(providerResume.hint("Expected provider is missing").contains("重新读取"))
        print("Controller: profile switching clears old inputs, preserves per-profile drafts, clears login links and invalidates previews; local data previews are profile-scoped and reset on switch; passed.")
    }
}
