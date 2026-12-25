import Foundation

@main struct VerifyPreparationRecoveryUI {
    @MainActor static func main() throws {
        let domain="local.cac.preparation-recovery-test."+UUID().uuidString
        let defaults=UserDefaults(suiteName:domain)!
        defer{defaults.removePersistentDomain(forName:domain)}
        var calls:[[String]]=[]
        let m=Controller(defaults:defaults,commandSink:{calls.append($0)})
        m.env="work";m.configured=true;m.page="设置向导";m.journeyInspection=2
        let resume=["desktop","workflow-resume","123456-aaaaaaaa"]
        let check=["desktop","environments"]
        let loaded=#"[{"environment":"work","label":"测试","configured":true,"serviceLoaded":true,"busy":true,"sessions":[{"kind":"guard-service","reason":"后台仍已加载"}]}]"#
        let stopped=#"[{"environment":"work","label":"测试","configured":true,"serviceLoaded":false,"busy":false,"sessions":[]}]"#
        let browser=#"[{"environment":"work","label":"测试","configured":true,"serviceLoaded":false,"busy":true,"sessions":[{"kind":"browser","reason":"专用 Firefox 尚未退出"}]}]"#
        let cindy=#"[{"environment":"work","label":"测试","configured":true,"serviceLoaded":false,"busy":true,"sessions":[{"kind":"cli","reason":"Cindy 中仍有使用此环境的 Claude 任务","pid":41},{"kind":"cli-child","reason":"Cindy 中仍有使用此环境的 Claude 任务","pid":42},{"kind":"claude","reason":"Cindy 中仍有使用此环境的 Claude 任务","pid":41},{"kind":"claude-child","reason":"Cindy 中仍有使用此环境的 Claude 任务","pid":42},{"kind":"privacy-process","reason":"Cindy 中仍有使用此环境的 Claude 任务","pid":42},{"kind":"privacy-process","reason":"此环境仍有受管会话运行","pid":49}]}]"#
        let cindyAndEditor=#"[{"environment":"work","label":"测试","configured":true,"serviceLoaded":false,"busy":true,"sessions":[{"kind":"cli","reason":"Cindy","pid":41},{"kind":"claude-child","reason":"Cindy","pid":42},{"kind":"privacy-process","reason":"Cindy","pid":42},{"kind":"vscode-host","reason":"此环境的专用 VSCode 尚未退出","pid":43}]}]"#
        let strictContainer=#"[{"environment":"work","label":"测试","configured":true,"serviceLoaded":false,"busy":true,"sessions":[{"kind":"cli","reason":"Cindy","pid":41},{"kind":"strict-container","reason":"这个环境仍有隔离容器","pid":44}]}]"#
        // A cleared/unknown UI status cannot hide the local Stop action or
        // authorize a preparation write. The first command is read-only.
        m.invalidateStatus();precondition(m.backgroundLoaded==nil)
        m.requestProtectionStop();precondition(m.pending==["guard","stop","--env","work"]);m.pending=nil
        m.run(resume);precondition(calls.last==check)
        var before=calls.count
        precondition(m.consumePreparationCheck(check,loaded,succeeded:true))
        precondition(calls.count==before && m.preparationIssue.contains("停止保护") && m.canRetryPreparation && m.journeyPageIndex==2)
        precondition(m.preparationNoticeRevision>0 && !m.preparationFailureText.isEmpty)
        // Stopping or refreshing does not lose the failed task or auto-retry it.
        m.run(["guard","stop","--env","work"])
        precondition(!m.consumePreparationCheck(["guard","stop","--env","work"],"{}",succeeded:true))
        precondition(m.canRetryPreparation && !m.preparationFailureText.isEmpty)
        m.retryPreparation();precondition(calls.last==check);before=calls.count
        precondition(m.consumePreparationCheck(check,browser,succeeded:true))
        precondition(calls.count==before && m.preparationIssue.contains("Firefox"))
        // Only an explicit retry, after a new clean observation, resumes the
        // exact original workflow. No stop, close or ready is auto-issued.
        m.retryPreparation();before=calls.count
        precondition(m.consumePreparationCheck(check,stopped,succeeded:true))
        precondition(calls.count==before+1 && calls.last==resume && m.preparationIssue.isEmpty)
        m.run(resume);precondition(calls.last==check,"Approval must be single use")
        // Claude in a terminal or Cindy (including exit-IP region/privacy leases) does not stop preparation; an editor or strict container next to it still does.
        before=calls.count
        precondition(m.consumePreparationCheck(check,cindyAndEditor,succeeded:true))
        precondition(calls.count==before && m.preparationIssue.contains("VSCode") && !m.preparationIssue.contains("Claude 终端"))
        m.retryPreparation();before=calls.count
        precondition(m.consumePreparationCheck(check,strictContainer,succeeded:true))
        precondition(calls.count==before && m.preparationIssue.contains("隔离容器"))
        m.retryPreparation();before=calls.count
        precondition(m.consumePreparationCheck(check,cindy,succeeded:true))
        precondition(calls.count==before+1 && calls.last==resume && m.preparationIssue.isEmpty,"CLI/region-only sessions must not block preparation")
        m.run(resume);precondition(calls.last==check,"Approval must be single use")
        precondition(m.consumePreparationCheck(check,"not JSON",succeeded:true) && !m.preparationIssue.isEmpty)
        before=calls.count;m.retryPreparation();precondition(calls.count==before+1 && calls.last==check)
        precondition(m.consumePreparationCheck(check,"",succeeded:false))
        precondition(!m.preparationIssue.isEmpty && calls.last==check)
        // Cancel and environment changes discard the continuation. A late
        // result must not prepare another environment or restart the old one.
        m.retryPreparation();m.cancel();before=calls.count
        precondition(!m.consumePreparationCheck(check,stopped,succeeded:true) && calls.count==before && !m.canRetryPreparation)
        m.run(resume);m.selectConfiguration("other",fresh:true);before=calls.count
        precondition(!m.consumePreparationCheck(check,stopped,succeeded:true) && calls.count==before && m.preparationIssue.isEmpty)
        // A saved workflow error remains visible after unrelated status reads
        // reset the generic task bar, including after reopening the App.
        m.workflow=SetupProgress(id:"123456-bbbbbbbb",environment:"other",state:"failed",ownerRunning:false,next:1,total:2,steps:[SetupStep(label:"保存设置",state:"completed"),SetupStep(label:"设置登录用 Firefox",state:"failed")],error:"请先停止后台保护")
        m.failed=false;m.progress="状态已刷新"
        precondition(m.preparationFailureTitle.contains("Firefox") && m.preparationFailureText.contains("停止") && m.canRetryPreparation)
        print("Preparation recovery UI: read-only preflight, inline stop/retry, persistent errors, single-use continuation, cancellation and environment isolation passed")
    }
}
