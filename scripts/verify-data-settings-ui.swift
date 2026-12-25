import Foundation

// 资料与备份 holds what belongs to one environment; 设置与帮助 holds what
// affects the whole Mac. Each function keeps exactly one reachable home.
@main struct VerifyDataSettingsUI {
    @MainActor static func main() throws {
        precondition(CareSection.resolve("环境外的残留",tab:"") == .recovery)
        precondition(CareSection.resolve("本地资料",tab:"") == .recovery && CareSection.resolve("备份与恢复",tab:"") == .recovery)
        precondition(CareDestination.matching("项目共享").allSatisfy{$0.page=="Claude 与账号" && $0.tab=="账号与登录"})
        precondition(CareDestination.matching("残留").first?.page=="环境外的残留")
        precondition(CareDestination.matching("回滚").first?.page=="资料与备份")
        precondition(CareDestination.matching("资料包").first?.page=="资料与备份")
        precondition(CareDestination.matching("证书").contains{$0.page=="设置与帮助" && $0.tab=="排查问题"})
        // Every search entry must resolve to a section that exists.
        for entry in CareDestination.all {_=CareSection.resolve(entry.page,tab:entry.tab)}
        precondition(!CareDestination.all.contains{["本地资料","备份与恢复"].contains($0.page)})

        let domain="local.cac.data-settings-test."+UUID().uuidString
        let defaults=UserDefaults(suiteName:domain)!
        defer{defaults.removePersistentDomain(forName:domain)}
        var calls:[[String]]=[]
        let m=Controller(defaults:defaults,commandSink:{calls.append($0)})
        m.env="fixture";m.configured=true
        // A preview opens the sheet only for the viewed environment.
        m.consumeLocalData("data-plan",#"{"id":"other","environment":"elsewhere","kind":"backup","title":"备份","targets":[],"backupID":""}"#)
        precondition(m.dataPreview==nil && !m.dataSheet)
        m.consumeLocalData("data-plan",#"{"id":"p1","environment":"fixture","kind":"restore","title":"恢复使用资料","targets":[],"backupID":"b1"}"#)
        precondition(m.dataPreview?.id=="p1" && m.dataSheet)
        // The confirmation text still describes the previewed restore after the sheet closes.
        m.dataSheet=false
        precondition(m.confirmationText(["desktop","data-apply","fixture","p1"]).contains("先备份当前资料"))
        // Switching environments drops previews and sheets.
        m.transferSheet="export"
        m.selectConfiguration("fresh",fresh:true)
        precondition(m.dataPreview==nil && !m.dataSheet && m.transferSheet.isEmpty)
        print("data and settings UI checks passed")
    }
}
