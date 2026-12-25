import Foundation
import Combine

// The window is redrawn from the model's change notifications. A status poll that
// found nothing new must send none, and a result that only changes with time
// (an expired observation) must still reach the screen within about a second.
private final class SteadyDefaults:UserDefaults,@unchecked Sendable {
    private var values:[String:Any]=[:]
    init(){super.init(suiteName:"local.cac.steady-state-memory."+UUID().uuidString)!}
    override func object(forKey key:String)->Any?{values[key]}
    override func dictionary(forKey key:String)->[String:Any]?{values[key] as? [String:Any]}
    override func string(forKey key:String)->String?{values[key] as? String}
    override func bool(forKey key:String)->Bool{values[key] as? Bool ?? false}
    override func set(_ value:Any?,forKey key:String){values[key]=value}
    override func set(_ value:Bool,forKey key:String){values[key]=value}
}
@main struct VerifySteadyState {
    @MainActor static func main() throws {
        let m=Controller(defaults:SteadyDefaults(),commandSink:{_ in})
        m.env="steady_fixture";m.environments=["steady_fixture"]
        m.configured=true;m.firefox="/bin/sh";m.code="/bin/sh";m.binary="/bin/sh";m.project=""
        m.configurationBaseline=Dictionary(uniqueKeysWithValues:m.fields.map{($0.key,m[keyPath:$0.value])})
        m.journeyEstablished=true;m.changeFlowPhase="complete";m.savedNode="fixture-node";m.savedCountry="US"
        m.privacyReady=true;m.vscodeReady=true;m.browserReady=true
        let expires=Date().timeIntervalSince1970*1000+3_600_000
        func live(state:String="ready",observedSecondsAgo:Double=0)->[String:Any] {
            ["environment":m.env,"state":state,"expiresAt":expires,"reason":"","service":["loaded":true,"running":true,"pid":7],"guardPID":7,
             "observedAt":(Date().timeIntervalSince1970-observedSecondsAgo)*1000,
             "recovery":["phase":"ready","reasonCode":"verified-fixed-route","history":[["at":"2026-01-01T00:00:00.000Z","phase":"ready","reasonCode":"verified-fixed-route"]]],
             "region":["enabled":true,"mode":"exit-ip","state":"ready","timezone":"America/Los_Angeles","language":"en-US","locale":"en-US","expiresAt":expires],
             "protectionObservation":["state":"ready"],"exitHistory":["state":"ready","events":[["at":1.0,"maskedIP":"203.0.113.x","country":"US"]]],"certificateWarnings":[]]
        }
        let catalog:[[String:Any]]=[["environment":m.env,"label":"Fixture","state":"saved","configured":true,"running":true,"serviceLoaded":true]]
        func poll(_ value:[String:Any]) {m.acceptLiveStatus(value,environment:m.env,revision:m.statusRevision);m.consumeEnvironmentCatalog(catalog)}
        var notifications=0
        let sink=m.objectWillChange.sink {notifications += 1}
        func wait(_ seconds:Double) {RunLoop.main.run(until:Date().addingTimeInterval(seconds))}
        // One-time startup reads (the license) settle before anything is counted.
        wait(0.4)

        // The first result is news.
        poll(live())
        precondition(notifications>0 && m.workbenchStatus(Date()).pill=="保护中","the first observation must reach the screen")
        // The same result again, with only a newer observation time, is not.
        notifications=0
        for _ in 0..<5 {poll(live());wait(0.05)}
        precondition(notifications==0,"unchanged poll results published \(notifications) notifications")
        // A changed result is published, once it differs.
        poll(live(state:"blocked"))
        precondition(notifications>0 && m.workbenchStatus(Date()).tone == .danger,"a changed state must be published")
        poll(live());notifications=0
        poll(live());precondition(notifications==0)

        // Time alone: an observation that turns 15 seconds old must flip the display without any poll.
        m.startPresentationClock()
        poll(live(observedSecondsAgo:13.2))
        precondition(m.workbenchStatus(Date()).pill=="保护中")
        notifications=0;wait(0.9)
        precondition(notifications==0,"nothing changed yet, so nothing may be redrawn")
        wait(2.4)
        precondition(m.workbenchStatus(Date()).pill != "保护中","the fixture observation should be stale now")
        precondition(notifications>=1,"an expired observation must redraw the window")
        precondition(notifications<=2,"one expiry published \(notifications) notifications")
        // Once stale, it stays quiet again.
        notifications=0;wait(2.2)
        precondition(notifications==0,"a settled stale state published \(notifications) notifications")
        // And a fresh observation brings it back at once.
        poll(live())
        precondition(notifications>=1 && m.workbenchStatus(Date()).pill=="保护中")
        _ = sink
        print("verify-steady-state: ok")
    }
}
