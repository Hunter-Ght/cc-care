import Foundation
private final class ProtectionDefaults:UserDefaults,@unchecked Sendable {
 var values:[String:Any]=[:]
 init(){super.init(suiteName:"local.cac.protection-memory."+UUID().uuidString)!}
 override func object(forKey key:String)->Any? {values[key]}
 override func dictionary(forKey key:String)->[String:Any]? {values[key] as? [String:Any]}
 override func string(forKey key:String)->String? {values[key] as? String}
 override func bool(forKey key:String)->Bool {values[key] as? Bool ?? false}
 override func set(_ value:Any?,forKey key:String){values[key]=value}
 override func set(_ value:Bool,forKey key:String){values[key]=value}
}
@main struct VerifyProtectionUI {
 @MainActor static func main() throws {
  var calls:[[String]]=[];let m=Controller(defaults:ProtectionDefaults(),commandSink:{calls.append($0)})
  let current=m.env
  m.consumeProtection(["environment":current,"paths":[["id":"cli","title":"Claude 命令行","state":"prepared","detail":"尚未验证真实回复"]],"monitor":["state":"verified"],"dns":["state":"unknown","detail":"未做网络实测"],"exitHistory":["state":"empty","events":[]],"boundaries":["不是防火墙"]])
  precondition(m.protectionReport?.paths.count==1 && m.protectionReport?.dns.state=="unknown")
  precondition(m.hint("Close the dedicated login browser before launching or changing it").contains("不用停止保护"))
  precondition(!m.hint("CC_BROWSER_SESSION_UPGRADE").contains("退出 VSCode 和 Firefox"))
  precondition(calls.isEmpty,"Reading reports must never probe or start services")
  let closedRoute=m.hint("Background protection has no fresh validated route (blocked). Latest validation: Validation failed: Upstream closed before connection observation. Check the reported failure before changing settings.")
  precondition(closedRoute.contains("代理线路") && !closedRoute.contains("请先停止后台保护"))
  precondition(!m.hint("TLS connection closed unexpectedly").contains("请先停止后台保护"))
  m.connectionBaseline.transit=TransitSelection(name:"Transit",source:"/private/tmp/fixture",hash:String(repeating:"a",count:64),label:"Fixture",client:"file",mlkem:false)
  let absentChain=m.hint("Controller did not expose the actual connection; refusing unverifiable route")
  precondition(absentChain.contains("中转") && !absentChain.contains("UDP") && !absentChain.contains("请先停止后台保护"))
  m.connectionBaseline.transit=nil
  let unavailableSubscription:[String:Any]=["id":"fixture","environment":current,"name":"SS TLS fixture","file":"/private/tmp/fixture-nodes.yaml","hash":String(repeating:"a",count:64),"count":1,"supportedCount":0,"nodes":[["name":"SS TLS","type":"ss-tls","supported":false,"reason":"TLS／ECH 暂不支持"]]]
  m.configured=true
  let inventory=String(data:try JSONSerialization.data(withJSONObject:unavailableSubscription),encoding:.utf8)!
  m.consumeSubscriptionResult(["desktop","subscription-add",current],inventory)
  precondition(m.subscriptionNotice.contains("没有可选节点") && m.subscriptionNotice.contains("没有替换") && m.subscriptionNotice.contains("TLS／ECH"))
  precondition(m.connectionDraft.file != "/private/tmp/fixture-nodes.yaml","An unsupported new subscription must not replace the saved selection")
  precondition(m.hint("Background protection has no fresh validated route (blocked). Latest validation: 检测到休眠或后台检查中断").contains("不需要重新配置"))
  precondition(m.hint("Background protection has no fresh validated route (blocked). Latest validation: 本地账号核对未通过，请到“Claude 与浏览器”核对账号；无需清空环境。").contains("核对账号"))
  precondition(!m.hint("Background protection has no fresh validated route (blocked). Latest validation: 受管设置、程序或账号核对未通过").contains("脚本重载"))
  m.regionLanguageChoice="ja-JP";m.regionLanguageEdited=true;m.previewRegionLanguage()
  precondition(calls.last?.prefix(2)==["desktop","region-language-plan"])
  m.consumeProtectionCommand(["desktop","region-language-plan"],#"{"id":"reviewed-language"}"#)
  m.consumeProtectionCommand(["desktop","protection-repair-plan"],#"{"id":"reviewed-repair","changes":["保留损坏副本"]}"#)
  m.invalidateStatus();precondition(m.regionLanguagePlan=="reviewed-language" && m.regionLanguageEdited && m.protectionRepairID=="reviewed-repair","Stop/status invalidation must preserve both reviewed plans")
  precondition(!calls.contains{$0.contains("region-language-apply") || $0.contains("protection-repair-apply")})
  m.consumeProtectionLive(["protectionObservation":["state":"blocked","reason":"设置已改变"],"exitHistory":["state":"recorded","changes":1,"distinctExits":2,"events":[]]])
  precondition(m.protectionObservation?.state=="blocked" && m.exitHistoryReport?.changes==1)
  // Match the real stopped-backend JSON, including explicit null, and reject
  // malformed scalar/array values without an Objective-C JSON write exception.
  let stopped=try JSONSerialization.jsonObject(with:Data(#"{"protectionObservation":null,"exitHistory":null}"#.utf8)) as! [String:Any]
  m.consumeProtectionLive(stopped)
  precondition(m.protectionObservation==nil && m.exitHistoryReport==nil)
  let invalidValues:[Any]=[NSNull(),"unknown",false,42,[],["checkedAt":Double.nan]]
  for invalid in invalidValues {
   m.consumeProtectionLive(["protectionObservation":invalid,"exitHistory":invalid])
   precondition(m.protectionObservation==nil && m.exitHistoryReport==nil)
  }
  m.configured=true
  m.acceptLiveStatus(["environment":current,"state":"unavailable","expiresAt":0,"service":["loaded":false,"running":false],"observedAt":Date().timeIntervalSince1970*1000,"protectionObservation":NSNull(),"exitHistory":NSNull()],environment:current,revision:m.statusRevision)
  precondition(m.backgroundLoaded==false && m.guardState=="unavailable")
  m.run(["desktop","ready",current])
  precondition(calls.last==["desktop","environment-switch-check",current],"A stopped/unknown observation must leave the Start action usable")
  _=m.consumeEnvironmentResult(["desktop","environment-switch-check",current],"{\"environment\":\"\(current)\",\"allowed\":true,\"blockers\":[]}")
  precondition(calls.last==["desktop","ready",current])
  m.selectConfiguration("other",fresh:true)
  precondition(m.regionLanguagePlan.isEmpty && m.protectionRepairID.isEmpty && !m.regionLanguageEdited && m.protectionReport==nil)
  // Policy changes update the row and enter preparation; merely restarting
  // Guard cannot refresh the private extension's old sealed profile hash.
  let before=calls.count
  m.consumeChangeResult(["privacy","requests","allow","--env",m.env],#"{"changed":true,"nonessentialTraffic":"allowed","reprepareRequired":true}"#)
  precondition(m.nonessentialAllowed && m.changeFlowPhase=="prepare" && m.journeyPageIndex==2)
  precondition(m.queue==[["desktop","profile",m.env],["desktop","dashboard",m.env]] && calls.count==before)
  m.changeFlowPhase="complete";m.journeyInspection=nil
  m.consumeChangeResult(["privacy","requests","block","--env",m.env],#"{"changed":false,"nonessentialTraffic":"blocked"}"#)
  precondition(!m.nonessentialAllowed && m.changeFlowPhase=="complete")
  precondition(DesktopText.confirmation(["privacy","requests","allow","--env",m.env]).contains("停止保护"))
  precondition(DesktopText.success(["privacy","requests","allow","--env",m.env]).contains("重新准备"))
  print("Protection UI: JSON null and malformed observations safe, stopped status leaves Start usable, separate evidence, no implicit probes, reviewed plans preserved and environment switching clears them passed")
 }
}
