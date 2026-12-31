import Foundation

private final class StatusDefaults:UserDefaults,@unchecked Sendable {
    private var values:[String:Any]=[:]
    init(){super.init(suiteName:"local.cac.workbench-status-memory."+UUID().uuidString)!}
    override func object(forKey key:String)->Any?{values[key]}
    override func dictionary(forKey key:String)->[String:Any]?{values[key] as? [String:Any]}
    override func string(forKey key:String)->String?{values[key] as? String}
    override func bool(forKey key:String)->Bool{values[key] as? Bool ?? false}
    override func set(_ value:Any?,forKey key:String){values[key]=value}
    override func set(_ value:Bool,forKey key:String){values[key]=value}
}
@main struct VerifyWorkbenchStatus {
    @MainActor static func main() throws {
        var calls:[[String]]=[]
        let m=Controller(defaults:StatusDefaults(),commandSink:{calls.append($0)})
        // An unconfigured environment only offers setup, never stop or web.
        precondition(m.workbenchStatus(Date()).action == .continueSetup && !m.workbenchCanStop && !m.workbenchShowsWeb)
        m.configured=true;m.firefox="/bin/sh";m.code="/bin/sh";m.binary="/bin/sh";m.project=""
        m.configurationBaseline=Dictionary(uniqueKeysWithValues:m.fields.map{($0.key,m[keyPath:$0.value])})
        m.journeyEstablished=true;m.changeFlowPhase="complete";m.savedNode="fixture-node";m.savedCountry="US"
        // A stopped background offers enable; it is neutral, not a failure.
        m.acceptLiveStatus(["environment":"work","state":"unavailable","expiresAt":0,"service":["loaded":false,"running":false],"observedAt":Date().timeIntervalSince1970*1000],environment:"work",revision:m.statusRevision)
        var status=m.workbenchStatus(Date())
        precondition(status.action == .enable && status.tone == .neutral && !m.workbenchCanStop && m.workbenchShowsWeb)
        // A fresh route is the only good state, and stop becomes available.
        let now=Date()
        m.acceptLiveStatus(["environment":"work","state":"ready","expiresAt":now.timeIntervalSince1970*1000+60000,"pid":123,"service":["loaded":true,"running":true,"pid":123],"observedAt":now.addingTimeInterval(-0.1).timeIntervalSince1970*1000],environment:"work",revision:m.statusRevision)
        status=m.workbenchStatus(now)
        precondition(status.tone == .good && status.action == nil && m.workbenchCanStop)
        // An expired observation drops back to unknown rather than keeping "保护中".
        precondition(m.workbenchStatus(now.addingTimeInterval(120)).tone != .good)
        // A retrying route on a running Guard exposes a direct immediate-recheck action.
        m.acceptLiveStatus(["environment":"work","state":"blocked","reason":"Validation failed: upstream timeout","recovery":["phase":"retrying","reasonCode":"connection-check","nextRecheckAt":Date().timeIntervalSince1970*1000+25000],"expiresAt":0,"pid":123,"service":["loaded":true,"running":true,"pid":123],"observedAt":Date().timeIntervalSince1970*1000],environment:"work",revision:m.statusRevision)
        status=m.workbenchStatus(Date())
        precondition(status.tone == .active && status.action == .recheckGuard && status.actionTitle == "立即重试")
        // Waiting for the physical network keeps recovery active without a manual retry button.
        m.acceptLiveStatus(["environment":"work","state":"blocked","reason":"interface down","recovery":["phase":"waiting-network","reasonCode":"network-unavailable"],"expiresAt":0,"pid":123,"service":["loaded":true,"running":true,"pid":123],"observedAt":Date().timeIntervalSince1970*1000],environment:"work",revision:m.statusRevision)
        status=m.workbenchStatus(Date())
        precondition(status.tone == .active && status.action == nil)
        // A blocked route is danger with a reason action, never a silent retry.
        m.acceptLiveStatus(["environment":"work","state":"blocked","reason":"country mismatch","recovery":["phase":"blocked","reasonCode":"wrong-country"],"expiresAt":0,"pid":123,"service":["loaded":true,"running":true,"pid":123],"observedAt":Date().timeIntervalSince1970*1000],environment:"work",revision:m.statusRevision)
        status=m.workbenchStatus(Date())
        precondition(status.tone == .danger && status.action == .viewProtection)
        // Pending maintenance outranks live route state.
        m.setupEvidence=try JSONDecoder().decode(SetupEvidence.self,from:Data(#"{"schema":1,"deploymentCurrent":true,"interrupted":false,"preparationCurrent":true,"backgroundRuntimeCurrent":false}"#.utf8))
        precondition(m.workbenchStatus(Date()).action == .reviewBackgroundUpdate)
        m.setupEvidence=nil
        // The inline confirmation stops only the viewed environment.
        let before=calls.count
        m.confirmProtectionStop()
        precondition(calls.count==before+1 && calls.last==["guard","stop","--env",m.env])
        // A newly selected folder has its own visible actions before first launch.
        m.projects=[];m.selectProject("/private/tmp")
        precondition(m.workbenchProjectRecords.count==1 && m.workbenchProjectRecords[0].path == (try! ProjectStore.normalizedPath("/private/tmp")))
        precondition(m.workbenchProjectRecords[0].lastOpened==nil && m.projects.count==1)
        m.selectProject("/System")
        precondition(m.projects.count==2 && m.projects.allSatisfy{$0.lastOpened==nil})
        m.reloadProjects()
        precondition(m.projects.count==2)
        let selected=m.project,count=calls.count
        m.openProject("relative/invalid",terminal:true)
        precondition(m.project==selected && calls.count==count)
        m.forgetProject("/System")
        m.forgetProject("/private/tmp")
        precondition(m.project.isEmpty && m.workbenchProjectRecords.isEmpty)
        // Row launch uses the selected project and the unchanged admission path.
        m.setupEvidence=nil;m.configurationBaseline=Dictionary(uniqueKeysWithValues:m.fields.map{($0.key,m[keyPath:$0.value])})
        m.openProject("/private/tmp",terminal:true)
        precondition(calls.last==["desktop","environment-switch-check",m.env])
        print("verify-workbench-status: ok")
    }
}
