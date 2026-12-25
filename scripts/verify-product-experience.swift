import Foundation

@main struct VerifyProductExperience {
    @MainActor static func main() throws {
        // Existing deep links must still reach the new section that owns the tool.
        precondition(CareSection.resolve("开始使用",tab:"") == .work)
        precondition(CareSection.resolve("设置向导",tab:"") == .connection)
        precondition(CareSection.resolve("高级与修复",tab:"网络设置") == .settings)
        precondition(CareSection.resolve("高级与修复",tab:"浏览器") == .claude)
        precondition(CareSection.resolve("登录帮助",tab:"") == .claude)
        precondition(CareSection.resolve("本地资料",tab:"") == .recovery)
        for section in CareSection.allCases {precondition(CareSection.resolve(section.rawValue,tab:"") == section)}
        precondition(CareDestination.matching("IPv6").contains{$0.title=="这台 Mac 的 DNS 与 IPv6" && $0.page=="设置与帮助"})
        precondition(CareDestination.matching("isp_2").first?.tab=="ISP 来源")
        precondition(CareDestination.matching("OAuth").first?.page=="Claude 与账号")
        precondition(CareDestination.matching("MAC").contains{$0.title=="插件与设备信息保护"})
        precondition(CareDestination.matching("时区 语言").count==1)
        precondition(CareDestination.matching("not-a-feature-1234").isEmpty)
        precondition(CareDestination.matching("   ").count==CareDestination.available.count)
        let domain="local.cac.product-test."+UUID().uuidString
        let defaults=UserDefaults(suiteName:domain)!
        defer{defaults.removePersistentDomain(forName:domain)}
        var calls:[[String]]=[]
        let m=Controller(defaults:defaults,commandSink:{calls.append($0)})
        m.configured=true;m.project="/private/tmp";m.code="/bin/sh";m.binary="/bin/sh"
        precondition(m.launchAvailable && m.terminalAvailable)
        for phase in ["prepare","deploy","reload","check"] {
            m.changeFlowPhase=phase
            precondition(!m.launchAvailable && !m.terminalAvailable)
            let before=calls.count;m.openProjectTerminal()
            precondition(calls.count==before && m.page=="设置向导")
        }
        m.changeFlowPhase="complete"
        precondition(m.launchAvailable && m.terminalAvailable)
        m.refreshRecoveryRecords()
        precondition(Array(calls.suffix(3))==[["desktop","data-inventory",m.env],["desktop","history"],["desktop","system-history"]] && m.queue.isEmpty)
        m.configured=false;m.queue=[];m.refreshRecoveryRecords()
        precondition(Array(calls.suffix(2))==[["desktop","history"],["desktop","system-history"]] && m.queue.isEmpty)
        // First-use progress and later edits share durable phases. Merely
        // creating managed.json never makes a fresh installation usable.
        let journeyDefaults=UserDefaults(suiteName:domain+".journey")!
        defer{journeyDefaults.removePersistentDomain(forName:domain+".journey")}
        let journey=Controller(defaults:journeyDefaults,commandSink:{calls.append($0)})
        let profile=["env":"work","node":"first node","country":"US","proxyClient":"party","binary":"/bin/sh","extension":"/private/tmp","firefox":"/bin/sh","script":"/fixture/cccare.js","socket":"/fixture/controller.sock"]
        journey.consumeProfile(profile)
        journey.consumeDashboard(["configured":true,"setupEvidence":["schema":1,"deploymentCurrent":false,"interrupted":false],"privacyReady":false,"vscodeReady":false,"browserReady":false])
        precondition(journey.journeyIsFirst && journey.journeyStage=="prepare" && journey.journeyPageIndex==2)
        precondition(journey.journeyNeedsAttention && !journey.configurationCanLaunch)
        // A completed durable preparation can recover after the UI crashes,
        // but a newly selected Firefox cannot be skipped using the old proof.
        journey.firefox="/new/firefox"
        let prepared:[String:Any]=["schema":1,"deploymentCurrent":false,"interrupted":false,"preparationCurrent":true,"preparedBrowser":"/bin/sh","preparedExtension":"/private/tmp"]
        journey.consumeDashboard(["configured":true,"privacyReady":true,"vscodeReady":true,"browserReady":true,"setupEvidence":prepared])
        precondition(journey.changeFlowPhase=="prepare" && journey.hasConfigurationDraft && !journey.configurationCanLaunch)
        journey.firefox="/bin/sh"
        journey.consumeDashboard(["configured":true,"privacyReady":true,"vscodeReady":true,"browserReady":true,"setupEvidence":prepared])
        precondition(journey.journeyStage=="deploy" && journey.journeyIsFirst)
        journey.openSetupJourney();precondition(journey.page=="设置向导")
        journey.consumeChangeResult(["desktop","deployment-apply","work","fixture"],"{}")
        let savedEvidence:[String:Any]=["schema":1,"deploymentCurrent":true,"interrupted":false]
        journey.consumeDashboard(["configured":true,"privacyReady":true,"vscodeReady":true,"browserReady":true,"setupEvidence":savedEvidence])
        precondition(journey.journeyIsFirst && journey.journeyStage=="reload" && !journey.configurationCanLaunch)
        let resumed=Controller(defaults:journeyDefaults,commandSink:{calls.append($0)})
        resumed.consumeProfile(profile)
        resumed.consumeDashboard(["configured":true,"privacyReady":true,"vscodeReady":true,"browserReady":true,"setupEvidence":savedEvidence])
        precondition(resumed.journeyIsFirst && resumed.journeyStage=="reload" && resumed.needsClashReload)
        resumed.showJourneyStep(0)
        precondition(resumed.journeyPageIndex==0 && resumed.journeyStage=="reload" && !resumed.configurationCanLaunch)
        resumed.continueJourney();precondition(resumed.journeyPageIndex==3)
        resumed.acknowledgeClashReload()
        precondition(resumed.journeyStage=="check" && !resumed.journeyEstablished)
        resumed.consumeChangeResult(["desktop","ready","work"],"{}")
        resumed.consumeDashboard(["configured":true,"privacyReady":true,"vscodeReady":true,"browserReady":true,"guard":"ready","expiresAt":Date().timeIntervalSince1970*1000+60000,"service":["loaded":true,"running":true,"pid":123],"guardPID":456,"setupEvidence":savedEvidence])
        precondition(resumed.journeyStage=="check" && !resumed.journeyEstablished)
        resumed.consumeChangeResult(["desktop","ready","work"],"{}")
        resumed.consumeDashboard(["configured":true,"privacyReady":true,"vscodeReady":true,"browserReady":true,"guard":"ready","expiresAt":Date().timeIntervalSince1970*1000+60000,"service":["loaded":true,"running":true,"pid":123],"guardPID":123,"setupEvidence":savedEvidence])
        precondition(resumed.journeyEstablished && !resumed.journeyIsFirst && !resumed.journeyNeedsAttention && resumed.configurationCanLaunch)
        // A later connectivity failure is a runtime problem, not first setup.
        resumed.guardState="blocked"
        precondition(!resumed.journeyNeedsAttention && resumed.journeyEstablished)
        resumed.openChangeFlow();precondition(resumed.page=="设置向导" && resumed.journeyPageIndex==1)
        resumed.node="second node";resumed.configurationEdited()
        precondition(resumed.hasConfigurationDraft && resumed.journeyStage=="edit" && !resumed.configurationCanLaunch)
        resumed.discardConfigurationChanges()
        precondition(resumed.node=="first node" && !resumed.hasConfigurationDraft && resumed.journeyEstablished)
        // Disk changes and interrupted writes supersede a remembered completion.
        resumed.consumeDashboard(["configured":true,"privacyReady":true,"vscodeReady":true,"browserReady":true,"setupEvidence":["schema":1,"deploymentCurrent":false,"interrupted":false]])
        precondition(resumed.journeyStage=="deploy" && !resumed.configurationCanLaunch)
        resumed.consumeDashboard(["configured":true,"setupEvidence":["schema":1,"deploymentCurrent":true,"interrupted":true]])
        precondition(resumed.journeyStage=="recover" && !resumed.configurationCanLaunch)
        resumed.selectConfiguration("other",fresh:true)
        precondition(resumed.setupEvidence==nil && !resumed.journeyEstablished && resumed.journeyIsFirst)
        // A preparation that crashed before profile creation remains resumable.
        resumed.workflow=SetupProgress(id:"123456-1111aaaa",environment:"other",state:"failed",ownerRunning:false,next:0,total:2,steps:[SetupStep(label:"保存设置",state:"failed"),SetupStep(label:"检查程序",state:"pending")],error:"fixture")
        precondition(resumed.hasUnfinishedPreparation && resumed.journeyStage=="prepare" && !resumed.configurationCanLaunch)
        m.proxyClient="party"
        precondition(m.proxyReloadInstruction.contains("重启内核") && m.proxyReloadInstruction.contains("全局启用") && m.proxyReloadInstruction.contains("保持关闭"))
        m.proxyClient="verge"
        precondition(m.proxyReloadInstruction.contains("订阅") && m.proxyReloadInstruction.contains("使用") && !m.proxyReloadInstruction.contains("全局启用"))
        precondition(m.hint("CC Care 覆写被改成了全局启用").contains("只关闭"))
        // One selection is shared by the wizard, advanced editor and preview.
        let nodeDefaults=UserDefaults(suiteName:domain+".one-node")!
        defer{nodeDefaults.removePersistentDomain(forName:domain+".one-node")}
        var nodeCalls:[[String]]=[]
        let one=Controller(defaults:nodeDefaults,commandSink:{nodeCalls.append($0)})
        let draft=["env":"work","node":"","country":"","binary":"","firefox":"","extension":"","socket":"","upstream":"http://127.0.0.1:17899","port":"17900"]
        one.consumeProfile(draft)
        one.proxyClient="party";one.proxyClientConfirmed=true;one.discoveryComplete=true;one.code="/bin/sh";one.binary="/bin/sh";one.firefox="/bin/sh";one.extensionPath="/private/tmp"
        let digest=String(repeating:"a",count:64)
        let sourceJSON="""
        [{"name":"isp_2","file":"/fixture/isp_2.yaml","hash":"\(digest)","nodes":[{"name":"ISP chosen once","type":"vless","supported":true,"reason":"","reality":true,"mlkem":false},{"name":"unsupported","type":"anytls","supported":false,"reason":"unverified"}]}]
        """
        one.chooseNodeImportKind(.party);one.readConnectionSources()
        precondition(nodeCalls.last==["desktop","private-engine-info"])
        one.consumeConnectionResult(["desktop","private-engine-info"],#"{"interfaces":["en0"],"bundled":true}"#)
        one.consumeConnectionResult(["desktop","private-engine-sources","party"],sourceJSON)
        one.selectConnectionSource("/fixture/isp_2.yaml");one.selectConnectionNode("ISP chosen once");one.country="US";one.connectionDraft.mlkem=true;one.connectionSelectionEdited()
        precondition(one.nodeReady && one.socket.isEmpty && one.controllerURL.isEmpty && one.usesPrivateConnection)
        one.showJourneyStep(1);one.showJourneyStep(2)
        precondition(one.node=="ISP chosen once" && one.connectionDraft.label=="isp_2" && one.connectionDraft.mlkem)
        one.previewPrivateConnection()
        let request=try JSONSerialization.jsonObject(with:Data(nodeCalls.last!.last!.utf8)) as! [String:Any]
        precondition(request["node"] as? String==one.node && request["sourceHash"] as? String==digest && request["mlkem"] as? Bool==true && request["binary"] as? String==one.binary)
        let planJSON=#"{"id":"123456-1111aaaa","environment":"work","node":"ISP chosen once","interfaceName":"en0","expiresAt":9999999999999,"changes":["独立连接"]}"#
        one.consumeConnectionResult(["desktop","private-engine-plan",nodeCalls.last!.last!],planJSON)
        precondition(one.privatePlanIsCurrent)
        one.connectionDraft.mlkem=false
        precondition(!one.privatePlanIsCurrent)
        one.connectionDraft.mlkem=true;one.save()
        let reopened=Controller(defaults:nodeDefaults,commandSink:{nodeCalls.append($0)})
        reopened.consumeProfile(draft)
        precondition(reopened.node==one.node && reopened.country=="US" && reopened.connectionDraft==one.connectionDraft && reopened.binary=="/bin/sh")
        // Another profile never inherits this profile's source, node or preview.
        reopened.selectConfiguration("other-private",fresh:true)
        reopened.consumeProfile(["env":"other-private"])
        precondition(reopened.node.isEmpty && reopened.connectionDraft.file.isEmpty && reopened.privateConnectionPlan==nil)
        // Accepting a private plan records preparation, not completion. Restore
        // the saved profile without replaying stale old controller/provider data.
        one.privateConnectionPlanInputs=one.privateConnectionInputs
        one.consumeConnectionResult(["desktop","private-engine-plan"],planJSON)
        // “保存并完成设置” saves inside the confirmed run: nothing runs until confirmed, then save comes first.
        precondition(one.canSaveAndRestart && one.confirmationText(["desktop-save-restart"]).contains("保存这套连接 → 准备专用程序"))
        let savedCalls=nodeCalls.count;one.saveAndRestart()
        precondition(nodeCalls.count==savedCalls+1 && nodeCalls.last==["desktop","private-engine-apply","work",one.privateConnectionPlan!.id] && one.setupRun == .save)
        precondition(one.visibleSetupRun?.steps==[.save,.prepare,.deploy,.start])
        one.setupRun=nil;precondition(one.visibleSetupRun?.failed == .save);one.setupRunRecord=nil
        one.applyPrivateConnection(prepare:true)
        precondition(!one.privateContinueAfterSave && one.pending?.prefix(2)==["desktop","private-engine-apply"])
        one.consumeConnectionResult(["desktop","private-engine-apply","work","123456-1111aaaa"],"{}")
        precondition(one.privateContinueAfterSave && one.changeFlowPhase=="prepare")
        let origin="{\"client\":\"party\",\"file\":\"/fixture/isp_2.yaml\",\"hash\":\"\(digest)\",\"label\":\"isp_2\",\"mlkem\":true}"
        let privateProfile=["backend":"private","env":"work","proxyClient":"party","node":"ISP chosen once","nodeProvider":"cccare-private","country":"US","binary":"/bin/sh","firefox":"/old/firefox","extension":"/old/extension","socket":"/fixture/private-control.sock","connectionInterface":"en0","connectionOrigin":origin,"connectionRevision":"1"]
        one.consumeProfile(privateProfile);one.consumeDashboard(["configured":true,"backend":"private","node":"ISP chosen once","country":"US","setupEvidence":["schema":1,"deploymentCurrent":false,"interrupted":false]])
        precondition(one.dedicatedEngine && !one.privateConnectionNeedsSave && !one.hasConfigurationDraft && one.nodeReady)
        precondition(one.socket=="/fixture/private-control.sock" && one.nodeProvider=="cccare-private" && one.firefox=="/bin/sh" && one.extensionPath=="/private/tmp")
        precondition(one.journeyStage=="prepare" && !one.configurationCanLaunch)
        one.setup()
        precondition(nodeCalls.last==["desktop","environments"])
        precondition(one.consumePreparationCheck(["desktop","environments"],#"[{"environment":"work","configured":true,"serviceLoaded":false,"busy":false,"sessions":[]}]"#,succeeded:true))
        precondition(nodeCalls.last?.prefix(2)==["desktop","workflow-start"])
        // Same node names in other sources do not replace the source binding.
        one.selectConnectionSource("/fixture/isp_2.yaml");one.selectConnectionNode("unsupported")
        precondition(one.node=="ISP chosen once")
        one.connectionDraft.refresh=true;one.connectionSelectionEdited()
        precondition(one.privateConnectionNeedsSave && one.hasConfigurationDraft && !one.configurationCanLaunch)
        let resumedPrivate=Controller(defaults:nodeDefaults,commandSink:{nodeCalls.append($0)})
        resumedPrivate.consumeProfile(privateProfile);resumedPrivate.consumeDashboard(["configured":true,"backend":"private"])
        precondition(resumedPrivate.connectionDraft.refresh && resumedPrivate.hasConfigurationDraft)
        resumedPrivate.discardConfigurationChanges()
        precondition(!resumedPrivate.connectionDraft.refresh && !resumedPrivate.hasConfigurationDraft)
        one.save();one.selectConfiguration("work",fresh:false)
        one.consumeProfile(privateProfile.merging(["connectionRevision":"2"]){_,new in new})
        precondition(!one.connectionDraft.refresh)
        precondition(!one.canPreviewDeployment)
        one.consumeDashboard(["configured":true,"backend":"private"])
        precondition(one.script.isEmpty && one.canPreviewDeployment)
        precondition(one.hint("Existing environment differs: binary").contains("本页") && !one.hint("Existing environment differs: binary").contains("高级设置"))
        // A cached or staged program path is not evidence that it was saved.
        let missingDefaults=UserDefaults(suiteName:domain+".missing-binary")!
        defer{missingDefaults.removePersistentDomain(forName:domain+".missing-binary")}
        let missing=Controller(defaults:missingDefaults,commandSink:{_ in})
        missing.binary="/bin/sh";missing.save()
        missingDefaults.set(["work":["phase":"prepare","preparationSoftware":["binary":"/bin/sh"]]],forKey:"cac.changeFlows.v1")
        missing.consumeProfile(privateProfile.merging(["binary":""]){_,new in new})
        missing.consumeDashboard(["configured":true,"backend":"private"])
        precondition(missing.binary=="/bin/sh" && missing.hasConfigurationDraft && missing.configurationChanges.contains{$0.id=="binary"})
        // Stopping after a write must not auto-start the next preparation.
        let cancelled=Controller(defaults:UserDefaults(suiteName:domain+".cancelled")!,commandSink:{_ in})
        defer{cancelled.defaults.removePersistentDomain(forName:domain+".cancelled")}
        cancelled.privatePreparePlanID="123456-1111aaaa";cancelled.cancel()
        cancelled.consumeConnectionResult(["desktop","private-engine-apply","work","123456-1111aaaa"],"{}")
        precondition(!cancelled.privateContinueAfterSave)
        // Compatibility mode still needs its own live client interface.
        let shared=Controller(defaults:UserDefaults(suiteName:domain+".shared")!,commandSink:{_ in})
        defer{shared.defaults.removePersistentDomain(forName:domain+".shared")}
        shared.selectConnectionMethod(shared:true);shared.node="ordinary";shared.country="US";shared.proxyClientConfirmed=true
        precondition(!shared.nodeReady);shared.socket="/fixture/socket";precondition(shared.nodeReady)

        // Updating the UI cannot silently stop/redeploy an old pinned backend.
        let updateDefaults=UserDefaults(suiteName:domain+".update")!
        defer{updateDefaults.removePersistentDomain(forName:domain+".update")}
        var updateCalls:[[String]]=[]
        let update=Controller(defaults:updateDefaults,commandSink:{updateCalls.append($0)})
        update.consumeProfile(profile);update.configured=true
        update.privacyReady=true;update.vscodeReady=true;update.browserReady=true
        update.reviewBackgroundUpdate()
        precondition(update.changeFlowPhase=="prepare" && update.journeyPageIndex==2)
        precondition(updateCalls.isEmpty) // Never deploy before synchronizing the sealed plugin wrapper.
        precondition(update.pending==nil && update.node==profile["node"] && update.country==profile["country"])
        updateCalls=[];update.node="unsaved node";update.reviewBackgroundUpdate()
        precondition(updateCalls.isEmpty && update.hasConfigurationDraft)
        update.node=profile["node"]!;update.privacyReady=false;update.reviewBackgroundUpdate()
        precondition(updateCalls.isEmpty && update.changeFlowPhase=="prepare")
        let writeArgs=["desktop","deployment-apply","work","fixture"]
        precondition(DesktopText.success(writeArgs,dedicated:true).contains("无需重载 Clash"))
        precondition(DesktopText.success(writeArgs,dedicated:false).contains("请在 Clash 重载"))
        update.dedicatedEngine=true
        precondition(update.confirmationText(writeArgs).contains("不需要重载 Clash"))
        // One explicit confirmation covers stop, prepare, write and start. Every step waits for the
        // previous result; nothing runs before the confirmation and a failure ends the run.
        updateCalls=[];update.privacyReady=true
        update.request(["desktop-update"]);precondition(updateCalls.isEmpty && update.setupRun==nil)
        update.pending=nil;update.backgroundLoaded=true
        precondition(update.confirmationText(["desktop-update"]).contains("不会替你关闭"))
        // Before stopping protection the run reads session records; an open dedicated window
        // refuses the run and Guard keeps running.
        update.page="工作台";update.startBackgroundUpdate()
        precondition(update.setupRun == .stop && updateCalls==[["desktop","environments"]])
        func sessionRows(_ kinds:[String])->String {
            let rows:[[String:Any]]=[["environment":update.env,"busy":!kinds.isEmpty,"serviceLoaded":true,"sessions":kinds.map{["kind":$0,"reason":"fixture "+$0]}]]
            return String(data:try! JSONSerialization.data(withJSONObject:rows),encoding:.utf8)!
        }
        updateCalls=[];precondition(update.consumeRunStopCheck(["desktop","environments"],sessionRows(["guard","vscode-window"]),succeeded:true))
        precondition(updateCalls.isEmpty && update.setupRun==nil && update.visibleSetupRun?.failed == .stop) // Guard not stopped
        update.dismissSetupRun();update.startBackgroundUpdate();updateCalls=[]
        precondition(update.consumeRunStopCheck(["desktop","environments"],"not json",succeeded:true) && updateCalls.isEmpty && update.setupRun==nil)
        update.dismissSetupRun();update.startBackgroundUpdate();updateCalls=[]
        // Guard's own records and CLI hosts (a terminal, Cindy) do not block.
        precondition(update.consumeRunStopCheck(["desktop","environments"],sessionRows(["guard","guard-service","private-engine","cli","claude"]),succeeded:true))
        precondition(update.setupRun == .stop && updateCalls==[["guard","stop","--env",update.env]])
        // An automatic transit follow that meets an open window leaves no failed run behind.
        let auto=Controller(defaults:updateDefaults,commandSink:{_ in})
        auto.consumeProfile(profile);auto.configured=true;auto.dedicatedEngine=true;auto.backgroundLoaded=true
        auto.beginSetupRunRecord(stop:true,save:true);auto.setupRunAutomatic=true;auto.setupRun = .stop
        auto.run(["guard","stop","--env",auto.env])
        precondition(auto.consumeRunStopCheck(["desktop","environments"],String(data:try! JSONSerialization.data(withJSONObject:[["environment":auto.env,"busy":true,"sessions":[["kind":"browser","reason":"Firefox"]]]]),encoding:.utf8)!,succeeded:true))
        precondition(auto.setupRun==nil && auto.visibleSetupRun==nil && !auto.failed)
        // The run stays where it was started and is shown there as one checklist.
        precondition(update.page=="工作台" && update.visibleSetupRun?.steps==[.stop,.prepare,.deploy,.start] && update.visibleSetupRun?.failed==nil)
        updateCalls=[];update.continueSetupRun(after:["desktop","live-status",update.env]);precondition(updateCalls.isEmpty)
        update.backgroundLoaded=false;update.continueSetupRun(after:["desktop","dashboard",update.env])
        precondition(update.setupRun == .prepare && updateCalls==[["desktop","environments"]]) // the window check comes first
        updateCalls=[];update.continueSetupRun(after:["desktop","dashboard",update.env])
        precondition(updateCalls.isEmpty) // not prepared yet: nothing is written
        update.clearPreparationCheck();update.changeFlowPhase="deploy";update.deploymentPlanID="plan-1"
        update.continueSetupRun(after:["desktop","dashboard",update.env])
        precondition(update.setupRun == .deploy && updateCalls==[["desktop","deployment-apply",update.env,"plan-1"]])
        updateCalls=[];update.changeFlowPhase="check";update.continueSetupRun(after:["desktop","dashboard",update.env])
        precondition(update.setupRun == .start && updateCalls==[["desktop","environment-switch-check",update.env]]) // starting keeps its own admission check
        // Only a passed connection check finishes the run; the window check alone does not.
        update.setupRunRecord?.readyPassed=true;update.continueSetupRun(after:["network","system"])
        precondition(update.setupRun==nil && update.visibleSetupRun?.finished==true && update.visibleSetupRun?.failed==nil)
        update.dismissSetupRun();precondition(update.visibleSetupRun==nil)
        // A draft or a cancelled run never continues.
        updateCalls=[];update.setupRun = .prepare;update.changeFlowPhase="deploy";update.deploymentPlanID="plan-2";update.cancel()
        update.continueSetupRun(after:["desktop","dashboard",update.env]);precondition(updateCalls.isEmpty && update.setupRun==nil)
        // Stopping a run marks the step it stopped at; the record belongs to its environment only.
        update.beginSetupRunRecord(stop:false);update.setupRun = .deploy;update.cancel()
        precondition(update.visibleSetupRun?.failed == .deploy && update.visibleSetupRun?.finished==false)
        update.setupRunRecord=SetupRunRecord(environment:"other",steps:[.prepare]);precondition(update.visibleSetupRun==nil)
        update.setupRunRecord=nil
        // Backend evidence places a change that is in flight; it never restarts a settled installation.
        let ev={(pending:Bool?,confirmed:Bool,runtime:Bool?,prepared:Bool)->[String:Any] in
            var e:[String:Any]=["schema":1,"deploymentCurrent":true,"interrupted":false,"preparationCurrent":prepared,"preparedBrowser":update.firefox,"preparedExtension":update.extensionPath,"routeConfirmed":confirmed]
            if let pending {e["deploymentPending"]=pending};if let runtime {e["preparationRuntimeCurrent"]=runtime};return e}
        let board={(e:[String:Any]) in update.consumeDashboard(["configured":true,"backend":"private","privacyReady":true,"vscodeReady":true,"browserReady":true,"setupEvidence":e])}
        update.failed=false;update.setupRun=nil;update.reviewBackgroundUpdate();precondition(update.changeFlowPhase=="prepare")
        board(ev(true,false,false,true));precondition(update.changeFlowPhase=="prepare") // prepared by the old CC Care: prepare again first
        board(ev(true,false,nil,true));precondition(update.changeFlowPhase=="deploy")
        update.changeFlowPhase="check";board(ev(true,true,true,true));precondition(update.changeFlowPhase=="deploy") // the files are not written yet
        update.changeFlowPhase="check";board(ev(false,false,true,true));precondition(update.changeFlowPhase=="check")
        board(ev(nil,true,true,true));precondition(update.changeFlowPhase=="check") // unknown files are not a finished write
        board(ev(false,true,true,true));precondition(update.changeFlowPhase=="complete" && update.journeyEstablished && update.configurationCanLaunch)
        board(ev(true,false,false,false));precondition(update.changeFlowPhase=="complete" && update.configurationCanLaunch) // an App update alone never blocks a working environment
        // A successful live check cannot erase a pending or unobservable write.
        // The existing Guard may still be healthy after a CLI launcher was removed.
        let checkedBoard={(pending:Bool?)->Void in
            update.changeFlowPhase="check"
            update.consumeChangeResult(["desktop","ready",update.env],"{}")
            update.consumeDashboard(["configured":true,"backend":"private","privacyReady":true,"vscodeReady":true,"browserReady":true,"guard":"ready","expiresAt":Date().timeIntervalSince1970*1000+60000,"service":["loaded":true,"running":true,"pid":123],"guardPID":123,"setupEvidence":ev(pending,false,true,true)])
        }
        checkedBoard(true);precondition(update.changeFlowPhase=="deploy" && !update.configurationCanLaunch)
        checkedBoard(nil);precondition(update.changeFlowPhase=="check" && !update.configurationCanLaunch)
        checkedBoard(false);precondition(update.changeFlowPhase=="complete" && update.configurationCanLaunch)
        update.failed=true;update.output="Protected VSCode backend wrapper changed; redeploy and harden again"
        precondition(update.needsPluginPreparationRepair && update.hint(update.output).contains("重新准备专用程序"))

        // Backend-reported VSCode/privacy drift moves a settled environment out of "complete"
        // back to "prepare" so the workbench offers reprepare instead of a doomed "启动保护".
        update.failed=false;update.changeFlowPhase="complete";update.journeyEstablished=true;update.setupRun=nil;update.setupRunRecord=nil
        update.consumeDashboard(["configured":true,"backend":"private","privacyReady":true,"vscodeReady":false,"browserReady":true,"service":["loaded":false,"running":false],"setupEvidence":ev(false,true,true,false)])
        precondition(update.changeFlowPhase=="prepare" && !update.protectionCanStart)
        let driftedStatus=update.workbenchStatus(Date())
        precondition(driftedStatus.action == .reprepareAndStart && driftedStatus.actionTitle.contains("准备并启动"))
        // A newer App alone is not drift: the deployed launcher keeps its pinned release, so the
        // environment stays settled and the workbench offers the one-click update instead.
        update.changeFlowPhase="complete"
        update.consumeDashboard(["configured":true,"backend":"private","privacyReady":false,"vscodeReady":true,"browserReady":true,"service":["loaded":false,"running":false],"setupEvidence":{var e=ev(false,true,false,false);e["backgroundRuntimeCurrent"]=false;return e}()])
        precondition(update.changeFlowPhase=="complete" && update.backgroundNeedsUpdate)

        // Transit refresh and dev-acceleration writes must flow through SetupRun (stop -> save -> prepare -> deploy -> start),
        // never jumping straight from apply to `desktop ready` while VSCode hardening is stale.
        updateCalls=[];update.changeFlowPhase="complete";update.privacyReady=true;update.vscodeReady=true;update.browserReady=true
        let transitFixture=TransitSelection(verifyTLS:false,name:"JP Transit",source:"/fixture/transit.yaml",hash:"h1",label:"Airport",client:"file",mlkem:false)
        update.backgroundLoaded=true;update.connectionBaseline.transit=transitFixture;update.connectionDraft.transit=transitFixture
        update.startTransitRefreshFlow()
        precondition(update.transitRefreshPlanning && updateCalls.last?.prefix(2)==["desktop","transit-refresh-plan"])
        // Unchanged transit plan finishes without stopping Guard or opening SetupRun.
        updateCalls=[]
        update.consumeSpeedResult(["desktop","transit-refresh-plan","{}"],#"{"id":"100-aaaa1111","environment":"work","transitName":"JP Transit","finalNode":"ISP","expectedCountry":"US","interfaceName":"en0","changed":false,"addressChanged":false,"expiresAt":9999999999999,"changes":[]}"#)
        precondition(update.continueSpeedFlows(after:["desktop","transit-refresh-plan","{}"]) && update.setupRun==nil && updateCalls.isEmpty)
        // Changed transit plan enters SetupRun: stop -> transit-refresh-apply -> prepare -> deploy -> start.
        update.startTransitRefreshFlow()
        updateCalls=[]
        update.consumeSpeedResult(["desktop","transit-refresh-plan","{}"],#"{"id":"100-bbbb2222","environment":"work","transitName":"JP Transit","finalNode":"ISP","expectedCountry":"US","interfaceName":"en0","changed":true,"addressChanged":true,"expiresAt":9999999999999,"changes":["update"]}"#)
        precondition(update.continueSpeedFlows(after:["desktop","transit-refresh-plan","{}"]) && update.setupRun == .stop && update.setupRunSaveKind == .transitRefresh && updateCalls==[["desktop","environments"]])
        updateCalls=[];precondition(update.consumeRunStopCheck(["desktop","environments"],sessionRows(["guard"]),succeeded:true) && updateCalls==[["guard","stop","--env",update.env]])
        updateCalls=[];update.backgroundLoaded=false
        update.continueSetupRun(after:["desktop","dashboard",update.env])
        precondition(update.setupRun == .save && updateCalls==[["desktop","transit-refresh-apply",update.env,"100-bbbb2222"]])
        updateCalls=[]
        update.consumeSpeedResult(["desktop","transit-refresh-apply",update.env,"100-bbbb2222"],"{}")
        precondition(update.changeFlowPhase=="prepare")
        update.queue=[]
        update.continueSetupRun(after:["desktop","dashboard",update.env])
        precondition(update.setupRun == .prepare && updateCalls==[["desktop","environments"]])
        update.clearPreparationCheck();update.changeFlowPhase="deploy";update.deploymentPlanID="plan-tr";updateCalls=[]
        update.continueSetupRun(after:["desktop","dashboard",update.env])
        precondition(update.setupRun == .deploy && updateCalls==[["desktop","deployment-apply",update.env,"plan-tr"]])
        update.changeFlowPhase="check";updateCalls=[]
        update.continueSetupRun(after:["desktop","dashboard",update.env])
        precondition(update.setupRun == .start && updateCalls==[["desktop","environment-switch-check",update.env]])
        update.setupRunRecord?.readyPassed=true;update.continueSetupRun(after:["network","system"])
        precondition(update.setupRun==nil && update.visibleSetupRun?.finished==true)
        update.dismissSetupRun()

        // Dev acceleration save also runs stop -> dev-acceleration-apply -> prepare -> deploy -> start.
        updateCalls=[];update.backgroundLoaded=true;update.devAccelPendingCategories=["github"]
        update.startDevAccelerationSave()
        precondition(update.setupRun == .stop && update.setupRunSaveKind == .devAcceleration && updateCalls==[["desktop","environments"]])
        updateCalls=[];precondition(update.consumeRunStopCheck(["desktop","environments"],sessionRows([]),succeeded:true) && updateCalls==[["guard","stop","--env",update.env]])
        updateCalls=[];update.backgroundLoaded=false
        update.continueSetupRun(after:["desktop","dashboard",update.env])
        precondition(update.setupRun == .save && updateCalls.last?.prefix(2)==["desktop","dev-acceleration-apply"])
        updateCalls=[]
        update.consumeSpeedResult(["desktop","dev-acceleration-apply","{}"],"{}")
        precondition(update.changeFlowPhase=="prepare")
        update.queue=[]
        update.continueSetupRun(after:["desktop","dashboard",update.env])
        precondition(update.setupRun == .prepare && updateCalls==[["desktop","environments"]])
        update.clearPreparationCheck();update.cancel()

        // Single-hop direct VPS (transit == nil) can request & save host-network dev acceleration.
        update.connectionBaseline.transit=nil;update.connectionDraft.transit=nil;update.pending=nil;updateCalls=[]
        update.requestDevAccelerationSave(["github"],via:"host")
        precondition(update.pending==["desktop-dev-accel-save"] && update.devAccelPendingVia=="host" && update.devAccelPendingCategories==["github"])
        update.pending=nil;update.backgroundLoaded=false
        update.startDevAccelerationSave()
        precondition(update.setupRun == .save && updateCalls.last?.prefix(2)==["desktop","dev-acceleration-apply"])
        precondition((updateCalls.last?.last ?? "").contains("\"via\":\"host\""))
        update.cancel()

        print("Product navigation, search, CLI/VSCode flow gates and read-only recovery routing passed")
    }
}
