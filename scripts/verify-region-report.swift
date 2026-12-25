import Foundation
@main struct RegionUIModelCheck {
 @MainActor static func main() throws {
  let domain="cac.region.ui."+UUID().uuidString
  let defaults=UserDefaults(suiteName:domain)!
  defer{defaults.removePersistentDomain(forName:domain)}
  var commands:[[String]]=[]
  let m=Controller(defaults:defaults,commandSink:{commands.append($0)})
  let now=Date()
  m.consumeDashboard(["configured":true,"region":["enabled":true,"state":"ready","mode":"exit-ip","timezone":"America/Los_Angeles","language":"en-US","locale":"en-US","country":"US","expiresAt":(now.timeIntervalSince1970+60)*1000]])
  precondition(m.regionReport?.isFresh(now)==true)
  precondition(m.regionReport?.isFresh(now.addingTimeInterval(61))==false)
  m.run(["desktop","region-check","work"])
  precondition(m.regionReport==nil && commands.last==["desktop","region-check","work"])
  m.consumeDashboard(["configured":true,"region":["enabled":true,"state":"ready","timezone":"America/New_York","language":"en-US"]])
  precondition(m.regionReport?.isFresh(now)==false)
  m.consumeDashboard(["region":["enabled":true,"state":"unavailable"]])
  precondition(m.regionReport?.isFresh(now)==false)
  m.consumeDashboard(["configured":true])
  precondition(m.regionReport==nil)
  m.consumeRegion(["enabled":true,"state":"ready","mode":"exit-ip","timezone":"Asia/Tokyo","language":"ja-JP","expiresAt":"2099-01-01T00:00:00Z"])
  precondition(m.regionReport?.isFresh(now)==false)
  m.consumeRegion(["enabled":true,"state":"ready","mode":"exit-ip","timezone":"Asia/Tokyo","language":"en-US","locale":"en-US","expiresAt":"2099-01-01T00:00:00Z"])
  precondition(m.regionReport?.isFresh(now)==true)
  m.invalidateStatus();precondition(m.regionReport==nil)
  let old=try JSONDecoder().decode(BrowserCheckReport.self,from:Data(#"{"browserMeasured":true,"measuredAt":"2026-10-24T00:00:00Z","observations":{"timezone":"Atlantic/Reykjavik","utcOffsetMinutes":0,"languages":["en-US"],"browser":"Firefox","browserMajor":158,"platform":"Mac","hardwareConcurrency":8,"canvasAvailable":true,"webRTCAvailable":false},"checks":{"firefox":true,"webRTCDisabled":true,"timezoneUTC":true}}"#.utf8))
  precondition(old.checks.timezoneUTC==true && old.checks.timezoneMatchesExit==nil && old.checks.geolocationBlocked==nil)
  m.consumeRegion(["processProbe":["timezone":"Asia/Tokyo","language":"en-US","locale":"en-US","timezoneMatches":true,"languageMatches":true,"geolocationDenied":true,"source":"local-managed-node-probe"]])
  precondition(m.regionReport?.processProbe?.timezoneMatches==true && m.regionReport?.processProbe?.source=="local-managed-node-probe" && m.regionReport?.isFresh(now)==false)
  print("Region UI: live expiry, missing report/expiry, failed-refresh clearing, legacy UTC unknown, profile invalidation passed")
 }
}
