import Foundation

@main struct VerifyNetworkPage {
    @MainActor static func main() throws {
        let domain="local.cac.network-test."+UUID().uuidString
        let defaults=UserDefaults(suiteName:domain)!
        defer{defaults.removePersistentDomain(forName:domain)}
        var calls:[[String]]=[]
        let m=Controller(defaults:defaults,commandSink:{calls.append($0)})
        precondition(!m.networkCanCloseIPv6 && m.networkNextStep.contains("先读取"))
        m.refreshNetworkOverview();precondition(calls.last==["network","system"] && m.queue==[["desktop","system-history"]])
        let report=#"{"supported":true,"services":[{"name":"Wi-Fi","ipv6":"automatic","explicitDNS":["private-or-link-local"]},{"name":"Ethernet","ipv6":"off","explicitDNS":["automatic-or-unreported"]}]}"#
        m.consumeNetworkResult(["network","system"],report)
        precondition(m.networkService.isEmpty && !m.networkCanCloseIPv6) // Multiple services are never guessed.
        m.networkService="Wi-Fi";precondition(m.networkCanCloseIPv6 && m.selectedNetworkService?.dnsLabel.contains("内网")==true)
        m.previewSystem();let raw=calls.last!.last!,planInput=try JSONSerialization.jsonObject(with:Data(raw.utf8)) as! [String:Any]
        precondition(planInput["service"] as? String=="Wi-Fi" && planInput["ipv6"] as? String=="off" && planInput["dns"]==nil)
        let plan=#"{"service":"Wi-Fi","before":{"ipv6":"automatic","dns":[]},"after":{"ipv6":"off","dns":[]}}"#
        m.consumeNetworkResult(["desktop","system-plan"],plan)
        precondition(!m.networkPlan.isEmpty && !m.networkPlanIsRestore)
        precondition(m.confirmationText(["desktop","system-apply",plan]).contains("Wi-Fi"))
        m.run(["network","system"]);precondition(m.macNetwork==nil && m.networkPlan.isEmpty && !m.networkCanCloseIPv6)
        m.networkCommandFailed(["network","system"]);precondition(m.macNetwork==nil)
        m.consumeNetworkResult(["network","system"],report);m.networkService="Ethernet";precondition(!m.networkCanCloseIPv6 && m.networkNextStep.contains("无需重复"))
        m.changeDNS=true;precondition(m.networkCanCloseIPv6)
        m.networkService="Wi-Fi";m.consumeNetworkResult(["network","system"],#"{"supported":true,"services":[{"name":"Wi-Fi","ipv6":"manual"}]}"#);precondition(!m.networkCanCloseIPv6)
        let backup=#"[{"id":"1792800000000-1234abcd","state":"needs-review","plan":{"service":"Wi-Fi","before":{"ipv6":"automatic","dns":[]},"after":{"ipv6":"off","dns":[]}}}]"#
        m.consumeNetworkResult(["desktop","system-history"],backup)
        precondition(m.networkHistoryLoaded && m.networkBackup=="1792800000000-1234abcd" && m.networkNeedsReview)
        precondition(m.selectedNetworkBackup?.label.contains("Wi-Fi")==true && m.selectedNetworkBackup?.label.contains("未完成")==true)
        m.previewNetworkRestore();precondition(calls.last==["desktop","system-restore-plan",m.networkBackup] && m.networkPlanIsRestore)
        m.consumeNetworkResult(["desktop","system-restore-plan",m.networkBackup],plan)
        precondition(m.confirmationTitle(["desktop","system-apply",plan])=="恢复网络设置" && m.confirmationAction(["desktop","system-apply",plan])=="确认恢复")
        precondition(m.networkPlanIsRestore && m.confirmationText(["desktop","system-apply",plan]).contains("恢复"))
        m.networkCommandFailed(["desktop","system-apply",plan]);precondition(m.networkPlan.isEmpty && m.networkNeedsReview && m.macNetwork==nil)
        m.consumeNetworkResult(["desktop","system-restore-plan",m.networkBackup],plan)
        m.consumeNetworkResult(["desktop","system-apply",plan],#"{"id":"1792800000001-1234abcd","state":"applied","service":"Wi-Fi","actual":{"ipv6":"automatic","dns":[]}}"#)
        precondition(!m.networkNeedsReview && m.networkNotice.contains("已恢复") && m.queue==[["network","system"],["desktop","system-history"]])
        m.consumeNetworkResult(["desktop","system-history"],"[]");precondition(m.networkHistoryLoaded && m.networkBackup.isEmpty)
        m.consumeDashboard(["configured":true,"dnsMode":"strict"]);precondition(m.networkDNSPolicyLabel.contains("严格"))
        m.consumeDashboard(["configured":true]);precondition(m.savedDNSMode.isEmpty)
        m.consumeNetworkResult(["dns","check"],#"{"passed":false}"#);precondition(m.networkCheckMessages["dns check"]?.contains("尚未通过")==true)
        m.beginNetworkCommand(["dns","check"]);precondition(m.networkCheckMessages["dns check"]==nil)
        print("Network page: safe selection, unchanged DNS default, stale-read clearing, partial-operation recovery, explicit restore and automatic refresh passed. No system network changed.")
    }
}
