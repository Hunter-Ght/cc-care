import Foundation

@main struct VerifyProgramVersionUI {
    @MainActor static func main() throws {
        let name="local.cac.version-test."+UUID().uuidString,defaults=UserDefaults(suiteName:name)!
        defer{defaults.removePersistentDomain(forName:name)}
        var calls:[[String]]=[]
        let m=Controller(defaults:defaults,commandSink:{calls.append($0)})
        m.env="work";m.consumeProfile(["env":"work","binary":"/old/claude","extension":"/old/extension"]);m.configured=true
        let raw=#"{"environment":"work","recommended":"2.1.314","current":{"extensionVersion":"2.1.304","cliVersion":"2.1.304","paired":true},"available":[{"version":"2.1.304","ready":true},{"version":"2.1.314","ready":false,"recommended":true}],"rollback":[{"id":"1-0123456789abcdef","version":"2.1.296"}],"blockers":[{"reason":"专用窗口仍在运行"}],"serviceLoaded":true}"#
        m.consumeProgramVersionResult(["desktop","program-versions","work"],raw)
        precondition(m.programVersions?.extensionVersion=="2.1.304" && m.programVersions?.cliVersion=="2.1.304")
        precondition(m.programVersions?.choices.count==2 && m.programVersions?.rollback.first?.version=="2.1.296")
        precondition(m.programVersions?.blockers==["专用窗口仍在运行"])
        precondition(ManagedExtension(["version":"2.1.314","extension":"/cache/extension","binary":"/cache/extension/resources/native-binary/claude","ready":true])?.ready==true)
        precondition(ManagedExtension(["version":"latest"])==nil)
        m.workflow=SetupProgress(id:"failed",environment:"work",state:"failed",ownerRunning:false,next:1,total:7,steps:[],error:"fixture")
        precondition(!m.programVersionCanChange && m.programVersionCanRollback)
        m.workflow=nil
        m.previewProgramVersion("2.1.314")
        precondition(calls.last?.prefix(2)==["desktop","program-version-plan"])
        m.consumeProgramVersionResult(["desktop","program-version-plan","work"],#"{"id":"2-0123456789abcdef","environment":"work","fromVersion":"2.1.304","toVersion":"2.1.314","direction":"update"}"#)
        precondition(m.programVersionPlan?.from=="2.1.304" && m.programVersionPlan?.to=="2.1.314")
        m.applyProgramVersion();precondition(m.pending==["desktop","program-version-apply","work","2-0123456789abcdef"])
        m.consumeProgramVersionResult(["desktop","program-version-apply","work"],#"{"id":"2-0123456789abcdef","environment":"work","saved":true,"ready":false}"#)
        precondition(m.programPreparationAfterSave && m.programVersionPlan==nil && m.changeFlowPhase=="prepare")
        precondition(m.queue==[["desktop","profile","work"],["desktop","program-versions","work"]])
        precondition(m.page=="设置向导" && !m.pluginUpdatePending)
        m.consumeProgramVersionResult(["desktop","program-versions","other"],#"{"environment":"other","recommended":"9.9.9"}"#)
        precondition(m.programVersions==nil)
        m.selectConfiguration("other",fresh:true);precondition(!m.programPreparationAfterSave && m.programVersionPlan==nil)
        precondition(DesktopText.title(["desktop","program-version-apply"])=="保存配套程序版本")
        print("Program version UI: actual versions, pair selection, explicit apply, fresh preparation, rollback display and environment isolation passed.")
    }
}
