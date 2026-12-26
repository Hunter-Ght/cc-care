import Foundation

private final class UXMemoryDefaults:UserDefaults,@unchecked Sendable {
    private var values:[String:Any]=[:]
    init() {super.init(suiteName:"local.cac.ux-enhancements."+UUID().uuidString)!}
    override func object(forKey key:String)->Any? {values[key]}
    override func dictionary(forKey key:String)->[String:Any]? {values[key] as? [String:Any]}
    override func string(forKey key:String)->String? {values[key] as? String}
    override func bool(forKey key:String)->Bool {values[key] as? Bool ?? false}
    override func set(_ value:Any?,forKey key:String) {values[key]=value}
    override func set(_ value:Bool,forKey key:String) {values[key]=value}
}

@main struct VerifyUXEnhancements {
    @MainActor static func main() throws {
        var calls:[[String]]=[]
        let m=Controller(defaults:UXMemoryDefaults(),commandSink:{calls.append($0)})
        m.configured=true;m.dedicatedEngine=true;m.journeyEstablished=true;m.changeFlowPhase="complete"
        m.code="/bin/sh";m.binary="/bin/sh";m.firefox="/bin/sh";m.extensionPath="/private/tmp"

        // 1. SetupFailureKind classification (presentation-only)
        m.nodeCertificateFailure="Airport-AnyTLS"
        precondition(m.setupFailureKind == .certificate(node:"Airport-AnyTLS"))
        m.nodeCertificateFailure=nil

        m.privateNetworkKind="interface-unavailable"
        precondition(m.setupFailureKind == .interfaceIssue)
        m.privateNetworkKind="ready"

        m.connectionBaseline.transit=TransitSelection(verifyTLS:nil,name:"Transit-HK",source:"/a.yaml",hash:"h1",label:"Airport",client:"subscription",mlkem:false)
        m.guardReason="中转节点连不上 (CC_ENGINE_OUTER_UNREACHABLE)"
        precondition(m.setupFailureKind == .outerUnreachable(isTransit:true))
        m.guardReason="最终节点连不上 (CC_ENGINE_OUTER_UNREACHABLE)"
        precondition(m.setupFailureKind == .outerUnreachable(isTransit:false))
        m.connectionBaseline.transit=nil
        m.guardReason=""

        m.backgroundLoaded=true;m.preparationIssue="后台保护还没有停止；专用 Firefox 尚未退出"
        precondition(m.setupFailureKind == .windowsOpen(hasBrowser:true,guardLoaded:true,hasContainers:false))
        m.backgroundLoaded=false;m.preparationIssue=""
        precondition(m.setupFailureKind == .generic)

        // 2. CareRouteState topology mapping (single-hop and two-hop)
        m.configurationBaseline=Dictionary(uniqueKeysWithValues:m.fields.map{($0.key,m[keyPath:$0.value])})
        let now=Date()
        m.acceptLiveStatus(["environment":"work","state":"ready","expiresAt":now.timeIntervalSince1970*1000+60000,"pid":101,"service":["loaded":true,"running":true,"pid":101],"observedAt":now.addingTimeInterval(-0.2).timeIntervalSince1970*1000],environment:"work",revision:m.statusRevision)
        precondition(m.routeState(now,hasTransit:false) == .live)
        precondition(m.routeState(now,hasTransit:true) == .live)

        m.acceptLiveStatus(["environment":"work","state":"blocked","reason":"中转握手失败","expiresAt":0,"pid":101,"service":["loaded":true,"running":true,"pid":101],"observedAt":now.addingTimeInterval(-0.2).timeIntervalSince1970*1000],environment:"work",revision:m.statusRevision)
        precondition(m.routeState(now,hasTransit:true) == .blocked(failedHop:1))
        precondition(m.routeState(now,hasTransit:false) == .blocked(failedHop:1))

        m.privateNetworkKind="interface-unavailable"
        precondition(m.routeState(now,hasTransit:true) == .blocked(failedHop:0))
        m.privateNetworkKind="ready"

        m.setupRun = .start
        precondition(m.routeState(now,hasTransit:true) == .probing(activeHop:2))
        precondition(m.routeState(now,hasTransit:false) == .probing(activeHop:1))
        m.setupRun=nil;m.setupRunRecord=nil

        // 3. endpointDNSRequired covers BOTH exit and transit domain nodes without mutating privateNodeReady
        let exitIP=try JSONDecoder().decode(PrivateNodeChoice.self,from:Data(#"{"name":"VPS-IP","type":"vless","transport":"tcp","supported":true,"requiresEndpointResolution":false}"#.utf8))
        let transitDomain=try JSONDecoder().decode(PrivateNodeChoice.self,from:Data(#"{"name":"HK-Domain","type":"anytls","transport":"tcp","supported":true,"requiresEndpointResolution":true}"#.utf8))
        m.connectionNodes=[exitIP];m.node="VPS-IP";m.acknowledgeEndpointDNS=false
        m.connectionDraft.transit=nil
        precondition(!m.endpointDNSRequired && m.endpointDNSReady)
        m.transitNodes=[transitDomain]
        m.connectionDraft.transit=TransitSelection(verifyTLS:nil,name:"HK-Domain",source:"/a.yaml",hash:"h1",label:"Airport",client:"subscription",mlkem:false)
        precondition(m.endpointDNSRequired && !m.endpointDNSReady)
        m.acknowledgeEndpointDNS=true
        precondition(m.endpointDNSRequired && m.endpointDNSReady)

        // 4. revealSetupAdvanced opens software/paths drawer and clears on env switch
        m.openSetupJourney(revealAdvanced:true)
        precondition(m.page=="设置向导" && m.revealSetupAdvanced)
        m.selectConfiguration("other",fresh:true)
        precondition(!m.revealSetupAdvanced)

        // 5. pluginInstallFraction tracks real download events and clears on failure
        precondition(m.consumeExtensionEvent(#"CC_CARE_EVENT {"stage":"download","received":50,"total":200}"#))
        precondition(m.pluginInstallFraction == 0.25)
        m.extensionInstallDidFail("network timeout")
        precondition(m.pluginInstallFraction == nil)

        // 6. lastErrorExcerpt redacts sensitive URLs/tokens and strips exit-code noise
        m.output="退出状态：1\nConnecting https://secret.example.com/sub?token=abc123\nError: CC_ENGINE_OUTER_UNREACHABLE"
        let excerpt=m.lastErrorExcerpt
        precondition(!excerpt.contains("退出状态") && !excerpt.contains("abc123") && excerpt.contains("CC_ENGINE_OUTER_UNREACHABLE"))

        // 7. pendingUsesStructuredSheet routes high-info confirmations while keeping short ones on alert
        m.dedicatedEngine=true
        m.pending=["desktop-save-restart"];precondition(m.pendingUsesStructuredSheet)
        m.pending=["desktop-update"];precondition(m.pendingUsesStructuredSheet)
        m.pending=["desktop-setup"];precondition(m.pendingUsesStructuredSheet)
        m.pending=["desktop","node-certificate-trust","work"];precondition(m.pendingUsesStructuredSheet)
        m.pending=["guard","stop","--env","work"];precondition(!m.pendingUsesStructuredSheet)
        m.pending=nil

        // 8. showToast sets transient feedback without mutating failed/error states
        m.failed=false
        m.showToast("已复制环境编号")
        precondition(m.toastMessage=="已复制环境编号" && !m.failed)

        m.beginSetupRunRecord(stop:false,save:true)
        m.setupRunRecord?.failed = .start
        let retainedDraft=m.connectionDraft
        m.setupRun = .start
        precondition(!m.focusRouteEditor(.transit) && m.visibleSetupRun != nil)
        m.setupRun=nil
        precondition(m.focusRouteEditor(.transit) && m.requestedRouteSlot == .transit)
        precondition(m.visibleSetupRun == nil && m.connectionDraft == retainedDraft)
        precondition(m.focusRouteEditor(.exit) && m.requestedRouteSlot == .exit)

        let reportJSON="{\"environment\":\"\(m.env)\",\"hasTransit\":true,\"checkedAt\":\"fixture\",\"candidateReachable\":false,\"canRefresh\":false}"
        let completed=UUID()
        m.transitHealthRequest=completed
        m.transitHealthChecking=true
        precondition(m.acceptTransitHealth(reportJSON,environment:m.env,request:completed) != nil)
        precondition(m.transitHealthCheckedAt[m.env] != nil && m.transitHealthIssue == nil)
        let next=UUID()
        m.transitHealthRequest=next
        m.transitHealthChecking=true
        precondition(m.acceptTransitHealth(nil,environment:m.env,request:completed) == nil)
        precondition(m.transitHealthChecking && m.transitHealth != nil)
        precondition(m.acceptTransitHealth(nil,environment:m.env,request:next) == nil)
        precondition(m.transitHealth==nil && !m.transitHealthChecking && m.transitHealthIssue != nil && m.transitHealthCheckedAt[m.env]==nil)

        // 9. First-setup node screen stays on step 1 when selecting country and honors endpointDNSReady
        let setupDefaults=UXMemoryDefaults()
        let fresh=Controller(defaults:setupDefaults,commandSink:{_ in})
        precondition(fresh.acknowledgeEndpointDNS && fresh.usesPrivateConnection && !fresh.configured)
        fresh.openSetupJourney()
        precondition(fresh.journeyInspection == 1 && fresh.journeyPageIndex == 1)
        let domainExit=try JSONDecoder().decode(PrivateNodeChoice.self,from:Data(#"{"name":"US-Domain","type":"vless","transport":"tcp","supported":true,"requiresEndpointResolution":true}"#.utf8))
        fresh.connectionDraft.file="/fixture/sub.yaml";fresh.connectionDraft.hash=String(repeating:"a",count:64);fresh.connectionDraft.interfaceName="en0"
        fresh.connectionNodes=[domainExit]
        fresh.selectConnectionNode("US-Domain")
        precondition(fresh.acknowledgeEndpointDNS && fresh.endpointDNSRequired && fresh.endpointDNSReady)
        fresh.country="US"
        precondition(fresh.nodeReady && fresh.journeyPageIndex == 1,"Selecting country on first setup must not auto-jump off step 1")
        fresh.acknowledgeEndpointDNS=false
        precondition(!fresh.endpointDNSReady && fresh.journeyStage == "node","Withdrawing DNS consent keeps journeyStage at node")
        fresh.acknowledgeEndpointDNS=true
        fresh.showJourneyStep(2)
        precondition(fresh.journeyPageIndex == 2)
        fresh.selectConnectionMethod(shared:true)
        precondition(fresh.journeyInspection == nil)
        fresh.selectConnectionMethod(shared:false)
        precondition(fresh.journeyInspection == 1)

        // 10. Single-track first-setup pipeline (vzPrepare -> strictPrepare -> save -> prepare -> deploy -> start)
        var pipeCalls:[[String]]=[]
        let pipe=Controller(defaults:UXMemoryDefaults(),commandSink:{pipeCalls.append($0)})
        pipe.claudeBackend="container";pipe.configured=false;precondition(pipe.usesPrivateConnection)
        pipe.connectionDraft.file="/fixture/sub.yaml";pipe.connectionDraft.hash=String(repeating:"b",count:64);pipe.connectionDraft.interfaceName="en0"
        pipe.connectionNodes=[domainExit]
        pipe.selectConnectionNode("US-Domain");pipe.country="US";pipe.acknowledgeEndpointDNS=true
        let planJSON=#"{"id":"plan-1","environment":"work","node":"US-Domain","country":"US","interfaceName":"en0","changes":["write"],"expiresAt":9999999999999}"#
        pipe.privateConnectionPlanInputs=pipe.privateConnectionInputs
        pipe.privateConnectionPlan=try JSONDecoder().decode(PrivateConnectionPlan.self,from:Data(planJSON.utf8))
        // Container base not ready yet (VZ not prepared, image & Linux Claude missing)
        let vzUnready=StrictStatus([
            "available":false,"imageReady":false,"claudeBinaryReady":false,"backend":"container","context":"",
            "vz":["supported":true,"available":true,"prepared":false,"needsRebuild":false,"running":false,"baseImageReady":false,"hasPreviousBackup":false,"migrationReady":false]
        ])!
        pipe.strictStatus=vzUnready
        precondition(pipe.strictNeedsVZStep && pipe.strictNeedsImageStep && pipe.firstSetupNeedsContainerBase && !pipe.containerBaseFullyReady)
        pipe.saveAndRestart(includeContainerBase:true)
        precondition(pipe.setupRun == .vzPrepare)
        precondition(pipe.visibleSetupRun?.steps == [.vzPrepare,.strictPrepare,.save,.prepare,.deploy,.start])
        precondition(pipeCalls.last == ["desktop","vz-prepare"])
        // Simulate VZ prepared, Linux Claude still missing -> advances to .strictPrepare
        let vzReadyClaudeMissing=StrictStatus([
            "available":true,"imageReady":true,"claudeBinaryReady":false,"backend":"container","context":"embedded-vz",
            "vz":["supported":true,"available":true,"prepared":true,"needsRebuild":false,"running":true,"baseImageReady":true,"hasPreviousBackup":false,"migrationReady":true]
        ])!
        pipe.strictStatus=vzReadyClaudeMissing
        pipeCalls=[]
        pipe.continueSetupRun(after:["desktop","strict-status",pipe.env])
        precondition(pipe.setupRun == .strictPrepare && pipeCalls.last == ["desktop","strict-prepare",pipe.env])
        // Simulate Linux Claude ready + preview expired during download -> auto re-preview before save
        let allReady=StrictStatus([
            "available":true,"imageReady":true,"claudeBinaryReady":true,"backend":"container","context":"embedded-vz","claudeVersion":"2.1.354",
            "vz":["supported":true,"available":true,"prepared":true,"needsRebuild":false,"running":true,"baseImageReady":true,"hasPreviousBackup":false,"migrationReady":true]
        ])!
        pipe.strictStatus=allReady
        pipe.privateConnectionPlan=nil
        pipeCalls=[]
        pipe.continueSetupRun(after:["desktop","strict-status",pipe.env])
        precondition(pipe.setupResumeSaveAfterPreview && pipe.setupRun == .save && pipeCalls.last?.prefix(2) == ["desktop","private-engine-plan"])
        pipe.cancel()
        precondition(!pipe.setupResumeSaveAfterPreview && pipe.setupRun == nil)

        // When container base is already ready, single-track skips vzPrepare & strictPrepare
        pipe.strictStatus=allReady
        pipe.privateConnectionPlanInputs=pipe.privateConnectionInputs
        pipe.privateConnectionPlan=try JSONDecoder().decode(PrivateConnectionPlan.self,from:Data(planJSON.utf8))
        pipeCalls=[]
        pipe.saveAndRestart(includeContainerBase:true)
        precondition(pipe.setupRun == .save && pipe.visibleSetupRun?.steps == [.save,.prepare,.deploy,.start])
        precondition(pipeCalls.last == ["desktop","private-engine-apply",pipe.env,"plan-1"])
        pipe.cancel()

        // 11. Container-mode copy avoids legacy Mac-native wording while preserving native-mode wording
        precondition(pipe.setupRunSteps.contains("准备浏览器与保护"))
        precondition(pipe.confirmationText(["desktop-save-restart"]).contains("准备浏览器与保护"))
        pipe.claudeBackend="native"
        precondition(pipe.setupRunSteps.contains("准备专用程序"))
        precondition(pipe.confirmationText(["desktop-save-restart"]).contains("保存这套连接 → 准备专用程序"))

        // 12. Multi-environment one-click stop-and-switch ordering, safety guard & cancellation
        var swCalls:[[String]]=[]
        let sw=Controller(defaults:UXMemoryDefaults(),commandSink:{swCalls.append($0)})
        sw.requestedEnvironment="env-b"
        let bGuard=EnvironmentSwitchBlocker(["environment":"env-a","kind":"guard","reason":"后台保护仍在运行"])!
        let bBrowser=EnvironmentSwitchBlocker(["environment":"env-a","kind":"browser","reason":"专用 Firefox 仍在运行"])!
        let bStrict=EnvironmentSwitchBlocker(["environment":"env-a","kind":"strict-container","reason":"隔离容器仍在运行"])!
        let bVSCode=EnvironmentSwitchBlocker(["environment":"env-a","kind":"vscode-host","reason":"专用 VSCode 尚未退出"])!
        // Mixed with manual blocker (VSCode) -> must refuse one-click auto-stop
        sw.environmentSwitchBlockers=[bGuard,bStrict,bVSCode]
        precondition(!sw.canOneClickStopAndSwitch && sw.manualSwitchBlockers.count == 1)
        // Only auto-stoppable blockers -> ordered strict-stop -> browser-close -> guard stop (deduped)
        sw.environmentSwitchBlockers=[bGuard,bBrowser,bStrict,bGuard]
        precondition(sw.canOneClickStopAndSwitch)
        let stopSeq=sw.buildEnvironmentSwitchStopCommands()
        precondition(stopSeq == [["desktop","strict-stop","env-a"],["desktop","browser-close","env-a"],["guard","stop","--env","env-a"]])
        sw.pending=["desktop-switch-stop-all","env-b"];precondition(sw.pendingUsesStructuredSheet);sw.pending=nil
        sw.startEnvironmentSwitchStopAll()
        precondition(sw.environmentSwitchBatchActive && swCalls.last == ["desktop","strict-stop","env-a"] && sw.environmentSwitchStopQueue.count == 2)
        precondition(sw.continueEnvironmentSwitchBatch(after:["desktop","strict-status","work"]) && swCalls.last == ["desktop","browser-close","env-a"])
        precondition(sw.continueEnvironmentSwitchBatch(after:["desktop","dashboard","work"]) && swCalls.last == ["guard","stop","--env","env-a"])
        precondition(sw.continueEnvironmentSwitchBatch(after:["desktop","dashboard","work"]) && swCalls.last == ["desktop","environment-switch-check","env-b"] && !sw.environmentSwitchBatchActive)
        sw.cancel()
        precondition(sw.environmentSwitchStopQueue.isEmpty && !sw.environmentSwitchBatchActive)

        print("verify-ux-enhancements: ok")
    }
}
