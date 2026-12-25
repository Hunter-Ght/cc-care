import Foundation

private final class RecoveryDefaults:UserDefaults,@unchecked Sendable {
 private var values:[String:Any]=[:]
 init(){super.init(suiteName:"local.cac.recovery-memory."+UUID().uuidString)!}
 override func object(forKey key:String)->Any?{values[key]}
 override func dictionary(forKey key:String)->[String:Any]?{values[key] as? [String:Any]}
 override func string(forKey key:String)->String?{values[key] as? String}
 override func bool(forKey key:String)->Bool{values[key] as? Bool ?? false}
 override func set(_ value:Any?,forKey key:String){values[key]=value}
 override func set(_ value:Bool,forKey key:String){values[key]=value}
}
@main struct VerifyRecoveryUI {
 @MainActor static func main() throws {
  var commands:[[String]]=[];let m=Controller(defaults:RecoveryDefaults(),commandSink:{commands.append($0)})
  m.configured=true
  let now=Date(),fresh:[String:Any]=["environment":"work","state":"ready","expiresAt":now.timeIntervalSince1970*1000+30000,"pid":123,"service":["loaded":true,"running":true,"pid":123],"observedAt":now.addingTimeInterval(-0.1).timeIntervalSince1970*1000]
  m.acceptLiveStatus(fresh,environment:"work",revision:m.statusRevision)
  precondition(m.protectionSummary(now).passed)
  m.refreshAfterForeground()
  precondition(!m.protectionSummary(now).passed && m.protectionSummary(now).title=="正在更新保护状态")
  // Foreground reads the account hint in the background (0.33): no foreground
  // command, no busy UI, and the status read is not rejected by a revision bump.
  precondition(commands.isEmpty && !m.busy,"Foreground refresh must not run a blocking command or restart Guard")
  let revision=m.statusRevision
  m.refreshAfterForeground()
  precondition(m.statusRevision==revision && !m.busy,"Repeated foreground refresh keeps the pending status read valid")
  m.acceptLiveStatus(fresh,environment:"work",revision:m.statusRevision)
  precondition(m.protectionSummary(now).passed && !m.foregroundRefreshPending)
  let blocked=fresh.merging(["state":"blocked","expiresAt":0,"reason":"检测到休眠或后台检查中断"]){_,new in new}
  for (phase,code,title) in [("rechecking","observation-gap","休眠后正在重新检查"),("waiting-network","network-unavailable","网络暂时不可用，等待恢复"),("retrying","connection-check","连接暂时中断，保护正在等待重试"),("rechecking","transit-refresh","正在验证中转和固定出口")] {
   m.acceptLiveStatus(blocked.merging(["reason":"fixture","recovery":["phase":phase,"reasonCode":code]]){_,new in new},environment:"work",revision:m.statusRevision)
   precondition(m.protectionSummary(now).kind=="recovering" && m.protectionSummary(now).title==title)
   precondition(!m.protectionSummary(now).passed)
  }
  let restored=fresh.merging(["transitRecovery":["phase":"verified","at":now.timeIntervalSince1970*1000]]){_,new in new}
  m.acceptLiveStatus(restored,environment:"work",revision:m.statusRevision)
  precondition(m.toastMessage=="已更新中转池，固定出口 IP 验证通过")
  m.toastMessage=""
  m.acceptLiveStatus(restored,environment:"work",revision:m.statusRevision)
  precondition(m.toastMessage.isEmpty,"Repeated status reads must not repeat the notification")
  m.acceptLiveStatus(blocked.merging(["reason":"Wrong exit country","recovery":["phase":"blocked","reasonCode":"wrong-country"]]){_,new in new},environment:"work",revision:m.statusRevision)
  precondition(m.protectionSummary(now).kind=="blocked")
  m.consumeProtectionLive(["protectionObservation":["state":"blocked","reason":"受管设置已改变"]])
  precondition(m.protectionSummary(now).title=="程序保护检查未通过")
  precondition(m.protectionSummary(now.addingTimeInterval(16)).kind=="unknown","An old failure must not remain a current red state")
  m.acceptLiveStatus(fresh.merging(["service":["loaded":false,"running":false]]){_,new in new},environment:"work",revision:m.statusRevision)
  precondition(m.protectionSummary(now).kind=="stopped")
  precondition(m.protectionSummary(now.addingTimeInterval(16)).kind=="unknown","Stale stopped state is also unknown")
  m.consumeBackground(["recovery":["phase":"rechecking","reasonCode":"network-changed","history":[["at":"fixture","phase":"ready","reasonCode":"verified-fixed-route"],["at":"fixture","phase":"ready","reasonCode":"secret-url"]]]])
  precondition(m.recoveryEvents.count==1)
  m.consumeBackground(["recovery":NSNull()]);precondition(m.recoveryEvents.isEmpty && m.recoveryPhase.isEmpty)
  precondition(commands.allSatisfy{$0.prefix(2)==["desktop","account-status"]})
  print("Recovery UI: foreground stale-state invalidation, idle reads, retry/wait/check classification, strict integrity/country failure, bounded safe history and stale stopped state passed")
 }
}
