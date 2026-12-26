import Foundation

// Isolated container UI: readiness for container environments, the upgrade from the
// old mode and the confirmed backend switch. No container command runs without a click.
private final class StrictMemoryDefaults:UserDefaults,@unchecked Sendable {
    private var values:[String:Any]=[:]
    init() {super.init(suiteName:"local.cac.strict-ui-memory."+UUID().uuidString)!}
    override func object(forKey key:String)->Any? {values[key]}
    override func dictionary(forKey key:String)->[String:Any]? {values[key] as? [String:Any]}
    override func string(forKey key:String)->String? {values[key] as? String}
    override func bool(forKey key:String)->Bool {values[key] as? Bool ?? false}
    override func array(forKey key:String)->[Any]? {values[key] as? [Any]}
    override func stringArray(forKey key:String)->[String]? {values[key] as? [String]}
    override func data(forKey key:String)->Data? {values[key] as? Data}
    override func set(_ value:Any?,forKey key:String) {values[key]=value}
    override func set(_ value:Bool,forKey key:String) {values[key]=value}
    override func removeObject(forKey key:String) {values[key]=nil}
}

@main struct VerifyStrictUI {
    @MainActor static func main() throws {
        var calls:[[String]]=[]
        let defaults=StrictMemoryDefaults()
        let m=Controller(defaults:defaults,commandSink:{calls.append($0)})
        m.configured=true
        precondition(Controller.commandTimeout(["desktop","vz-prepare"]) == nil)
        precondition(Controller.commandTimeout(["desktop","strict-prepare"]) == 3630)

        let shortcuts = WorkbenchShortcut.allCases
        precondition(WorkbenchShortcut.available(container: false) == [.terminal, .web])
        precondition(WorkbenchShortcut.available(container: true) == shortcuts)
        precondition(shortcuts.allSatisfy { m.isWorkbenchShortcutVisible($0) })
        for shortcut in shortcuts { m.setWorkbenchShortcutVisible(shortcut, visible: false) }
        precondition(shortcuts.allSatisfy { !m.isWorkbenchShortcutVisible($0) })
        let reopened = Controller(defaults: defaults, commandSink: { calls.append($0) })
        precondition(shortcuts.allSatisfy { !reopened.isWorkbenchShortcutVisible($0) })
        reopened.setWorkbenchShortcutVisible(.cindy, visible: true)
        precondition(reopened.isWorkbenchShortcutVisible(.cindy) && !reopened.isWorkbenchShortcutVisible(.orca))
        reopened.restoreWorkbenchShortcuts()
        precondition(shortcuts.allSatisfy { reopened.isWorkbenchShortcutVisible($0) })
        let restored = Controller(defaults: defaults, commandSink: { calls.append($0) })
        precondition(shortcuts.allSatisfy { restored.isWorkbenchShortcutVisible($0) } && calls.isEmpty)

        // The isolated container is the environment's backend, not a global switch: status reads only run
        // for container environments, and a native environment offers the upgrade instead.
        m.claudeBackend="native"
        let idle=calls.count;m.refreshStrictStatusInBackground(force:true)
        precondition(calls.count==idle && !m.strictChecking,"native environments never read container status in the background")
        m.claudeBackend="container"

        let orcaHome=FileManager.default.temporaryDirectory.appending(path:"CC Care Orca "+UUID().uuidString)
        defer {try? FileManager.default.removeItem(at:orcaHome)}
        let selected=m.env
        precondition(m.orcaLauncher(in:orcaHome)==nil)
        let orcaLauncher=orcaHome.appending(path:".cac/envs/\(selected)/bin/claude")
        try FileManager.default.createDirectory(at:orcaLauncher.deletingLastPathComponent(),withIntermediateDirectories:true)
        try Data().write(to:orcaLauncher)
        precondition(m.orcaLauncher(in:orcaHome)==nil)
        try FileManager.default.setAttributes([.posixPermissions:0o700],ofItemAtPath:orcaLauncher.path)
        precondition(m.orcaLauncher(in:orcaHome)?.path==orcaLauncher.path)
        m.env="other-env"
        precondition(m.orcaLauncher(in:orcaHome)==nil,"changing environment never copies the previous environment's launcher")
        m.env=selected;m.claudeBackend="native"
        precondition(m.orcaLauncher(in:orcaHome)==nil)
        m.openOrcaSetup()
        precondition(!m.orcaSetupSheet,"native environments never open the Orca container setup sheet")
        m.claudeBackend="container"
        precondition(Controller.shellQuotedOrcaCommand("/tmp/no-space/claude")=="/tmp/no-space/claude")
        precondition(Controller.shellQuotedOrcaCommand("/tmp/with space/claude")=="\"/tmp/with space/claude\"")
        precondition(m.orcaCommandString(in:orcaHome)=="\"\(orcaLauncher.path)\"","paths with spaces are auto-quoted for Orca")
        precondition(m.orcaActiveCommandString(in:orcaHome)=="\"\(orcaHome.appending(path:".cac/bin/claude-active").path)\"","active-follow launcher path is auto-quoted for Orca")
        let parsedOrcaStatus=OrcaIntegrationStatus([
            "environment":selected,"installed":true,"running":false,"runningPids":[],
            "pinnedCommand":"\"\(orcaLauncher.path)\"","pinnedLauncherReady":true,
            "activeCommand":"\"\(orcaHome.appending(path:".cac/bin/claude-active").path)\"","activeLauncherReady":true,
            "profileId":"local-default","schemaSupported":true,"hashValid":true,"canAutoApply":true,
            "binding":"active-follow","usagePollingDisabled":true,"permissionsSafe":true,
            "effectiveClaudePermission":"ask","configDirClean":true,"ready":true,"issues":[]
        ])
        precondition(parsedOrcaStatus?.ready==true && parsedOrcaStatus?.commandBound==true && parsedOrcaStatus?.bindingTitle=="自动跟随当前活跃环境")
        m.openOrcaSetup()
        precondition(m.orcaSetupSheet,"container environments open the guided Orca setup sheet")
        m.orcaSetupSheet=false
        precondition(Controller.commandTimeout(["desktop","environment-delete-plan",selected])==300)
        precondition(Controller.commandTimeout(["desktop","environment-delete-apply","{}"])==300)

        // Workbench bar: unknown → recheck; the background read never queues a foreground command.
        precondition(m.strictReadiness.fix == .recheck && m.strictReadiness.tone == .neutral)
        let quiet=calls.count;m.refreshStrictStatusInBackground(force:true)
        precondition(calls.count==quiet && !m.busy && !m.strictChecking,"background status read is not a foreground command")
        _=m.consumeStrictResult(["desktop","strict-status",m.env],#"{"available":false,"reason":"OrbStack 没有运行。请先打开它，CC Care 不会自动启动。"}"#)
        precondition(m.strictReadiness.fix == .recheck && m.strictReadiness.tone == .attention && m.strictReadiness.detail.contains("OrbStack"))
        _=m.consumeStrictResult(["desktop","strict-status",m.env],#"{"available":true,"imageReady":true,"context":"orbstack","sessions":[{"name":"x"}]}"#)
        precondition(m.strictReadiness.fix == .stop && m.strictReadiness.tone == .active)
        m.strictStatus=nil

        m.refreshStrictStatus();precondition(calls.last==["desktop","strict-status",m.env])
        _=m.consumeStrictResult(["desktop","strict-status",m.env],#"{"available":true,"imageReady":false,"context":"orbstack","verified":true,"reason":"严格模式镜像还没有准备。","claudeVersion":"2.1.314"}"#)
        precondition(m.strictStatus?.available==true && m.strictStatus?.imageReady==false)
        precondition(m.strictStatus?.runtimeTitle=="OrbStack")
        precondition(m.strictReadiness.fix == .prepare,"missing image offers preparation")
        _=m.consumeStrictResult(["desktop","strict-status",m.env],#"{"available":true,"imageReady":true,"context":"desktop-linux","runtimeVersion":"99.0.0-next"}"#)
        precondition(m.strictStatus?.runtimeTitle=="Docker Desktop" && m.strictStatus?.runtimeVersion=="99.0.0-next")
        precondition(m.strictReadiness.fix == .selftest && m.strictReadiness.tone == .good && m.strictReadiness.detail.contains("还没有实测"),"ready without a self-test suggests one")
        let passed=#"{"available":true,"imageReady":true,"context":"orbstack","selfTest":{"passed":true,"complete":true,"failed":[],"checkedAt":"2026-11-09T15:02:21.727Z"}}"#
        _=m.consumeStrictResult(["desktop","strict-status",m.env],passed)
        precondition(m.strictStatus?.selfTest?.passed==true && m.strictReadiness.detail.contains("隔离已实测") && m.strictReadiness.tone == .good)
        let failed=#"{"available":true,"imageReady":true,"context":"orbstack","selfTest":{"passed":false,"complete":true,"failed":["direct-udp","system-dns"],"checkedAt":"2026-11-09T15:02:21Z"}}"#
        _=m.consumeStrictResult(["desktop","strict-status",m.env],failed)
        precondition(m.strictReadiness.tone == .attention && m.strictReadiness.title.contains("2") && m.strictReadiness.detail.contains("直连 UDP"),"a failed self-test warns but never blocks opening")
        let partial=#"{"available":true,"imageReady":true,"context":"orbstack","selfTest":{"passed":false,"complete":false,"failed":[]}}"#
        _=m.consumeStrictResult(["desktop","strict-status",m.env],partial)
        precondition(m.strictReadiness.tone == .attention && m.strictReadiness.detail.contains("没有完成"))
        let selftestCalls=calls.count;m.runStrictSelfTest()
        precondition(calls.count==selftestCalls+1 && calls.last==["desktop","strict-selftest",m.env],"self-test is an ordinary read-only command")
        _=m.consumeStrictResult(["desktop","strict-status",m.env],#"{"available":true,"imageReady":true,"context":"desktop-linux","runtimeVersion":"99.0.0-next"}"#)
        m.refreshStrictStatus()

        m.prepareStrictImage()
        precondition(m.pending==["desktop","strict-prepare",m.env] && calls.last==["desktop","strict-status",m.env],"image build needs confirmation")
        m.pending=nil

        // A backend change falls through so the queue still runs: status first, then the dashboard.
        precondition(!m.consumeStrictResult(["desktop","strict-backend-set","{}"],"{}") && m.queue==[["desktop","strict-status",m.env],["desktop","dashboard",m.env]],"backend change refreshes status and dashboard")
        m.queue=[]

        // Upgrade from the old mode: the sheet is the confirmation, then one run (save = backend change).
        m.claudeBackend="native";m.dedicatedEngine=true;m.hasChecked=true
        precondition(m.legacyBannerVisible,"native environments show the upgrade banner")
        m.snoozeLegacyBanner();precondition(!m.legacyBannerVisible,"the banner can be snoozed for 30 days")
        let planJSON=#"{"environment":"ENV","backend":"native","configured":true,"runtime":{"available":true,"imageReady":false,"context":"orbstack","claudeVersion":"2.1.354"},"panel":{"version":"2.1.354","ready":false},"impacts":[{"kind":"mcp-stdio","detail":"files"},{"kind":"hooks","detail":"2"},{"kind":"ssh-remote","detail":"/p"}],"legacyVolume":true,"nativeAccount":{"state":"saved","maskedEmail":"a***@example.test"}}"#.replacingOccurrences(of:"ENV",with:m.env)
        var plan=BackendMigrationPlan(try JSONSerialization.jsonObject(with:Data(planJSON.utf8)) as! [String:Any])!
        precondition(plan.impactLines.count==3 && plan.nativeAccount=="a***@example.test")
        m.backendMigrationPlan=plan
        precondition(m.backendMigrationBlocker?.contains("镜像")==true,"the image must be prepared before the upgrade")
        let before=calls.count;m.startBackendMigration();precondition(calls.count==before && m.setupRun==nil,"blocked upgrade starts nothing")
        plan=BackendMigrationPlan(try JSONSerialization.jsonObject(with:Data(planJSON.replacingOccurrences(of:"\"imageReady\":false",with:"\"imageReady\":true").utf8)) as! [String:Any])!
        m.backendMigrationPlan=plan
        precondition(m.backendMigrationRemoveLogin,"the upgrade preview defaults to removing the old login")
        precondition(m.backendMigrationBlocker==nil)
        m.startBackendMigration()
        precondition(m.setupRun == .save && m.setupRunSaveKind == .backend && m.backendMigrationFollowUps==["login-remove","login"],"upgrade is one run with follow-ups after it")
        let set=try JSONSerialization.jsonObject(with:Data(calls.last!.last!.utf8)) as! [String:String]
        precondition(calls.last?.prefix(2)==["desktop","strict-backend-set"] && set==["env":m.env,"backend":"container"])
        precondition(!m.backendFollowUpsDue,"follow-ups wait until the run finished")
        m.setupRun=nil;m.setupRunRecord?.finished=true
        precondition(m.backendFollowUpsDue)
        m.continueBackendFollowUps();precondition(calls.last==["desktop","native-login-remove-plan",m.env])
        let removal=#"{"environment":"ENV","items":[{"service":"a","present":true},{"service":"b","present":false}],"expiresAt":1}"#.replacingOccurrences(of:"ENV",with:m.env)
        precondition(m.consumeBackendMigrationResult(["desktop","native-login-remove-plan",m.env],removal) && calls.last?.prefix(2)==["desktop","native-login-remove-apply"])
        let applied=try JSONSerialization.jsonObject(with:Data(calls.last!.last!.utf8)) as! [String:Any]
        precondition(applied["env"] as? String==m.env && (applied["plan"] as? [String:Any])?["expiresAt"] as? Int==1,"apply carries the exact preview")
        m.claudeBackend="container";m.binary="/bin/sh"
        precondition(m.consumeBackendMigrationResult(["desktop","native-login-remove-apply","{}"],"{}"))
        precondition(m.pending?.prefix(2)==["desktop","account-login-terminal"] && m.backendMigrationFollowUps.isEmpty,"the last step opens the container login")
        m.pending=nil

        m.setupRunRecord=nil;m.setupRunSaveKind = .privateConnection

        m.stopStrict();precondition(m.pending==["desktop","strict-stop",m.env]);m.pending=nil
        precondition(DesktopText.confirmation(["desktop","strict-cleanup",m.env]).contains("永久"))
        precondition(DesktopText.success(["desktop","strict-prepare"])=="容器隔离镜像已准备好。")
        precondition(m.consumeStrictEvent(#"CC_CARE_STRICT_EVENT {"stage":"locales"}"#) && m.strictBuildProgress.contains("地区语言"))
        m.cleanupStrict();precondition(m.pending==["desktop","strict-cleanup",m.env],"cleanup needs confirmation");m.pending=nil

        let withBridge=#"{"available":true,"imageReady":true,"context":"orbstack","backend":"container","hostBridge":{"enabled":true,"mode":"hybrid","allowCommands":true,"unifyHostShell":true,"commandScope":"any-non-sensitive","allowExternalRead":true,"allowExternalWrite":false,"autoFullHostForHomeCwd":true,"protectCredentialFiles":true,"mcpProxies":[{"name":"demo","enabled":true}]},"extraMounts":[{"path":"/tmp/shared-docs","readOnly":true}]}"#
        _=m.consumeStrictResult(["desktop","strict-status",m.env],withBridge)
        precondition(m.strictStatus?.hostBridge.enabled==true && m.strictStatus?.hostBridge.mode=="hybrid" && m.strictStatus?.hostBridge.tier == .hybrid && m.strictStatus?.hostBridge.unifyHostShell==true && m.strictStatus?.hostBridge.mcpProxyCount==1)
        precondition(m.strictStatus?.extraMounts.count==1 && m.strictStatus?.extraMounts.first?.readOnly==true)
        precondition(StrictHostBridgeConfig(["enabled":false,"mode":"hybrid"]).tier == .isolated)
        precondition(StrictHostBridgeConfig(["enabled":true,"mode":"full-host"]).tier == .fullHost)
        m.setStrictHostBridgeTier(.fullHost)
        precondition(m.pending?.prefix(2)==["desktop","strict-host-bridge-set"],"host bridge update needs confirmation")
        precondition(DesktopText.confirmation(m.pending ?? []).contains("全本机执行") && DesktopText.confirmation(m.pending ?? []).contains("Diff"))
        m.pending=nil
        m.setStrictHostBridgeTier(.isolated)
        precondition(DesktopText.confirmation(m.pending ?? []).contains("仅容器隔离"))
        m.pending=nil
        m.setStrictHostBridgeTier(.hybrid)
        precondition(DesktopText.confirmation(m.pending ?? []).contains("混合增强") && DesktopText.confirmation(m.pending ?? []).contains("Bash"))
        m.pending=nil
        m.addStrictExtraMount("/tmp/other-docs",readOnly:true)
        precondition(m.pending?.prefix(2)==["desktop","strict-mounts-set"],"extra mount update needs confirmation");m.pending=nil
        precondition(DesktopText.confirmation(["desktop","strict-host-bridge-set","{}"]).contains("Diff"))

        let withVZ=#"{"available":true,"imageReady":true,"context":"embedded-vz","backend":"container","vz":{"supported":true,"available":true,"prepared":true,"running":false,"baseImageReady":true,"uname":"6.12.22-arm64","settings":{"memoryGiB":2,"cpus":4,"idleTimeoutSeconds":600}}}"#
        _=m.consumeStrictResult(["desktop","strict-status",m.env],withVZ)
        precondition(m.strictStatus?.runtimeTitle=="内置 Apple 虚拟机" && m.strictStatus?.vz.prepared==true && m.strictStatus?.vz.uname=="6.12.22-arm64")
        precondition(m.consumeStrictEvent(#"CC_CARE_VZ_EVENT {"stage":"download","received":104857600,"total":209715200}"#) && m.strictBuildProgress.contains("Debian 13"))
        m.prepareEmbeddedVZ();precondition(m.pending==["desktop","vz-prepare"],"vz prepare needs confirmation");m.pending=nil
        m.migrateEnvToEmbeddedVZ();precondition(m.pending==["desktop","vz-migrate-env",m.env],"vz env migration needs confirmation");m.pending=nil
        precondition(DesktopText.confirmation(["desktop","vz-migrate-env",m.env]).contains("100%"))

        // VZ-first readiness, sparse storage parsing, progress fraction lifecycle, migration plan & structured sheets
        _=m.consumeStrictResult(["desktop","strict-status",m.env],#"{"available":false,"reason":"","vz":{"supported":true,"available":true,"prepared":false,"baseImageReady":false}}"#)
        precondition(m.strictReadiness.fix == .prepareVZ && m.strictReadiness.tone == .attention,"supported Apple Silicon Mac routes unavailable runtime directly to prepareVZ")
        _=m.consumeStrictResult(["desktop","strict-status",m.env],#"{"available":true,"imageReady":true,"context":"embedded-vz","vz":{"supported":true,"available":true,"prepared":true,"needsRebuild":true,"baseImageReady":true},"vzStorage":{"exists":true,"diskBytes":1073741824,"baseImageBytes":241172480,"totalBytes":1314914304}}"#)
        precondition(m.strictReadiness.fix == .prepareVZ && m.strictReadiness.title.contains("更新"),"embedded-vz rebuild readiness prompts prepareVZ")
        precondition(m.strictStatus?.vzStorage.diskBytes == 1073741824 && m.strictStatus?.vzStorage.totalBytes == 1314914304,"vzStorage stats parse cleanly")
        precondition(m.consumeStrictEvent(#"CC_CARE_VZ_EVENT {"stage":"download","received":100,"total":200}"#) && abs((m.strictBuildFraction ?? -1) - 0.3) < 0.001)
        precondition(m.consumeStrictEvent(#"CC_CARE_VZ_EVENT {"stage":"disk"}"#) && abs((m.strictBuildFraction ?? -1) - 0.66) < 0.001)
        precondition(m.consumeStrictEvent(#"CC_CARE_STRICT_EVENT {"stage":"claude","received":50,"total":100}"#) && abs((m.strictBuildFraction ?? -1) - 0.5) < 0.001)
        _=m.consumeStrictResult(["desktop","vz-prepare"],"{}")
        precondition(m.strictBuildFraction == nil && m.strictBuildProgress.isEmpty,"completion clears strictBuildFraction and progress text")
        let vzMigPlan=BackendMigrationPlan(["environment":m.env,"backend":"native","configured":true,"runtime":["available":true,"imageReady":true,"context":"embedded-vz"],"vz":["supported":true,"available":true,"prepared":true,"needsRebuild":false,"baseImageReady":true],"panel":["version":"2.1.354","ready":true]])
        precondition(vzMigPlan?.runtimeTitle == "内置 Apple 虚拟机" && vzMigPlan?.vzSupported == true && vzMigPlan?.vzPrepared == true,"BackendMigrationPlan recognizes embedded-vz and vz fields")
        for sheetArgs in [["desktop","vz-prepare"],["desktop","strict-prepare",m.env],["desktop","vz-migrate-env",m.env],["desktop","strict-cleanup",m.env]] {
            m.pending=sheetArgs
            precondition(m.pendingUsesStructuredSheet,"structured sheet expected for \(sheetArgs)")
        }
        m.pending=nil

        // Legacy OrbStack-bound env offline while built-in VM is ready routes to .migrateVZ ONLY when sessionCount == 0 AND core reports migrationReady
        _=m.consumeStrictResult(["desktop","strict-status",m.env],#"{"available":false,"context":"orbstack","reason":"OrbStack 没有运行","vz":{"supported":true,"available":true,"prepared":true,"needsRebuild":false,"migrationReady":true,"baseImageReady":true}}"#)
        precondition(m.strictReadiness.fix == .migrateVZ && m.strictReadiness.tone == .attention,"offline OrbStack env with migrationReady built-in VM and zero sessions routes to migrateVZ")
        _=m.consumeStrictResult(["desktop","strict-status",m.env],#"{"available":false,"context":"orbstack","reason":"OrbStack 没有运行","vz":{"supported":true,"available":true,"prepared":true,"needsRebuild":false,"migrationReady":false,"migrationReason":"内置 Apple 虚拟机的容器镜像尚未核对，请先准备内置虚拟机","baseImageReady":true}}"#)
        precondition(m.strictReadiness.fix == .prepareVZ && m.strictReadiness.detail.contains("容器镜像尚未核对"),"offline OrbStack env with missing VZ image receipt must NOT offer migrateVZ")
        _=m.consumeStrictResult(["desktop","strict-status",m.env],#"{"available":false,"context":"orbstack","reason":"OrbStack 没有运行","sessions":[{"kind":"unknown","reason":"隔离容器尚未确认退出"}],"vz":{"supported":true,"available":true,"prepared":true,"needsRebuild":false,"migrationReady":true,"baseImageReady":true}}"#)
        precondition(m.strictReadiness.fix == .recheck && m.strictReadiness.detail.contains("OrbStack"),"offline OrbStack env with unverified sessions must NOT offer migrateVZ")

        // VZ prepare commit stage switches cancellable off and shows non-interruptible progress
        m.cancellable=true
        precondition(m.consumeStrictEvent(#"CC_CARE_VZ_EVENT {"stage":"commit","detail":"正在提交新系统盘，本步不可中断…"}"#) && !m.cancellable && m.strictBuildProgress.contains("不可中断"),"commit stage disables interruptibility and updates progress")
        m.cancellable=true

        // strict-status refreshes containerImagePrepared even after invalidateStatus() cleared it
        m.invalidateStatus();precondition(!m.containerImagePrepared)
        _=m.consumeStrictResult(["desktop","strict-status",m.env],#"{"available":true,"imageReady":true,"claudeBinaryReady":true,"context":"embedded-vz","backend":"container","vz":{"supported":true,"available":true,"prepared":true,"needsRebuild":false,"migrationReady":true,"baseImageReady":true}}"#)
        precondition(m.containerImagePrepared,"strict-status keeps containerImagePrepared in sync after prepare")

        // Hibernated VM leftover session blocker preserves unknown kind + strict-stop action
        let idleBlocker=EnvironmentSwitchBlocker(["environment":"other","kind":"unknown","action":"strict-stop","reason":"内置虚拟机已休眠"])
        precondition(idleBlocker?.kind == "unknown" && idleBlocker?.action == "strict-stop","blocker parses action metadata")

        // Restoring an archived environment during a pending switch automatically re-runs environment-switch-check after environments refresh
        m.requestedEnvironment="archived-target"
        calls.removeAll()
        precondition(m.consumeEnvironmentResult(["desktop","environment-restore","archived-target"],#"{"environment":"archived-target","state":"available"}"#))
        precondition(calls.last == ["desktop","environments"],"restore refreshes environment catalog first")
        precondition(m.consumeEnvironmentResult(["desktop","environments"],"[]"))
        precondition(calls.last == ["desktop","environment-switch-check","archived-target"],"catalog refresh drains queued switch-check automatically")
        m.clearEnvironmentSelectionIntent()

        // Clicking "本步完成后停止" (cancel) clears the entire environment selection intent so neither current nor subsequent commands can resurrect switch/ready
        m.requestedEnvironment="target-env"
        m.environmentLaunchContinuation=["desktop","open-workspace","{}"]
        m.environmentSwitchBlockers=[idleBlocker!]
        m.persistEnvironmentSelectionIntent()
        m.cancel()
        precondition(m.requestedEnvironment.isEmpty && m.environmentLaunchContinuation == nil && m.environmentSwitchBlockers.isEmpty && m.operationCancelled,"cancel clears full selection intent and sets cancelRequested")
        precondition((defaults.string(forKey:"cac.environment.pending") ?? "").isEmpty,"cancel clears persisted pending switch intent")
        calls.removeAll()
        _=m.consumeStrictResult(["desktop","strict-stop","other-env"],#"{"stopped":true}"#)
        precondition(m.queue.isEmpty && calls == [["desktop","strict-status",m.env]],"cancelled strict-stop never queues environment-switch-check")

        // Identity rotation supports optional resetClaudeState and refreshes account status when cleared
        m.configured=true;calls.removeAll();m.queue=[]
        m.rotateStrictIdentity(resetVolume:true,resetClaudeState:true,confirm:false)
        precondition(calls.last?.prefix(2) == ["desktop","strict-identity-rotate"],"direct sheet confirm invokes strict-identity-rotate")
        let rotPayload=try JSONSerialization.jsonObject(with:Data((calls.last?.last ?? "").utf8)) as! [String:Any]
        precondition(rotPayload["env"] as? String == m.env && rotPayload["resetVolume"] as? Bool == true && rotPayload["resetClaudeState"] as? Bool == true)
        precondition(DesktopText.confirmation(calls.last!).contains(".credentials.json") && DesktopText.confirmation(calls.last!).contains(".claude.json"))
        calls.removeAll();m.queue=[]
        let handledRotate=m.consumeStrictResult(["desktop","strict-identity-rotate","{}"],#"{"environment":"work","hostname":"DESKTOP-NEW1234","username":"maya22","volumeReset":true,"claudeStateReset":true}"#)
        precondition(!handledRotate && m.queue == [["desktop","strict-status",m.env],["desktop","account-status",m.env],["desktop","dashboard",m.env]],"clearing Claude state queues strict-status, account-status and dashboard refresh")
        print("strict UI checks passed")
    }
}
