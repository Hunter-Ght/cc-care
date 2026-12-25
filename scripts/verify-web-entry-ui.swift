import Foundation

private final class WebEntryDefaults:UserDefaults,@unchecked Sendable {
    private var values:[String:Any]=[:]
    init(){super.init(suiteName:"local.cac.web-entry-memory."+UUID().uuidString)!}
    override func object(forKey key:String)->Any?{values[key]}
    override func dictionary(forKey key:String)->[String:Any]?{values[key] as? [String:Any]}
    override func string(forKey key:String)->String?{values[key] as? String}
    override func bool(forKey key:String)->Bool{values[key] as? Bool ?? false}
    override func set(_ value:Any?,forKey key:String){values[key]=value}
    override func set(_ value:Bool,forKey key:String){values[key]=value}
}
@main struct VerifyWebEntry {
    @MainActor static func main() throws {
        var calls:[[String]]=[]
        let m=Controller(defaults:WebEntryDefaults(),commandSink:{calls.append($0)})
        m.configured=true;m.firefox="/bin/sh";m.code="/not-installed/Code";m.binary="/bin/sh";m.project=""
        m.configurationBaseline=Dictionary(uniqueKeysWithValues:m.fields.map{($0.key,m[keyPath:$0.value])})
        m.journeyEstablished=true;m.changeFlowPhase="complete"
        m.pluginUpdatePending=true // A pending plugin update is not a browser login.
        precondition(!m.launchAvailable && !m.terminalAvailable && m.currentAccountStatus==nil)
        precondition(m.browserWebCanLaunch)
        let allowed="{\"environment\":\"work\",\"allowed\":true,\"blockers\":[]}"
        m.openClaudeWeb()
        precondition(calls.last==["desktop","environment-switch-check","work"] && m.browserWebOpening)
        _=m.consumeEnvironmentResult(["desktop","environment-switch-check","work"],allowed)
        precondition(calls.last==["desktop","ready","work"] && m.browserWebOpening)
        precondition(m.continueBrowserWebAfterReady(["desktop","ready","work"],succeeded:true))
        precondition(calls.last==["desktop","browser-web","work"])
        // The continuation is single-use and cannot silently open again.
        let count=calls.count
        precondition(!m.continueBrowserWebAfterReady(["desktop","ready","work"],succeeded:true) && calls.count==count)
        // A fresh live route goes directly to the existing browser launcher.
        let now=Date()
        m.acceptLiveStatus(["environment":"work","state":"ready","expiresAt":now.timeIntervalSince1970*1000+60000,"pid":123,"service":["loaded":true,"running":true,"pid":123],"observedAt":now.addingTimeInterval(-0.1).timeIntervalSince1970*1000],environment:"work",revision:m.statusRevision)
        precondition(m.backgroundRouteFresh(now))
        m.openClaudeWeb();_=m.consumeEnvironmentResult(["desktop","environment-switch-check","work"],allowed)
        precondition(calls.last==["desktop","browser-web","work"])
        // A blocked cross-environment admission never starts or opens anything.
        m.invalidateStatus();m.openClaudeWeb()
        let blocked=#"{"environment":"work","allowed":false,"blockers":[{"environment":"other","kind":"browser","reason":"专用 Firefox 仍在运行"}]}"#
        _=m.consumeEnvironmentResult(["desktop","environment-switch-check","work"],blocked)
        precondition(calls.last==["desktop","environment-switch-check","work"] && m.environmentSwitchBlockers.count==1)
        m.clearEnvironmentSelectionIntent()
        precondition(!m.browserWebOpening)
        // Guard failure must never continue to the web target.
        m.openClaudeWeb();_=m.consumeEnvironmentResult(["desktop","environment-switch-check","work"],allowed)
        let beforeFailure=calls.count
        precondition(!m.continueBrowserWebAfterReady(["desktop","ready","work"],succeeded:false))
        precondition(calls.count==beforeFailure && !m.browserWebOpening)
        // Cancelling while the check completes cannot launch the web target.
        let cancelled=Controller(defaults:WebEntryDefaults(),commandSink:{calls.append($0)})
        cancelled.configured=true;cancelled.firefox="/bin/sh"
        cancelled.openClaudeWeb();cancelled.cancel()
        let beforeCancel=calls.count
        _=cancelled.consumeEnvironmentResult(["desktop","environment-switch-check","work"],allowed)
        precondition(calls.count==beforeCancel && !cancelled.browserWebOpening)
        // A late preparation result cannot open a newly viewed environment.
        m.openClaudeWeb();_=m.consumeEnvironmentResult(["desktop","environment-switch-check","work"],allowed)
        m.requestEnvironmentSelection("standby",fresh:true)
        let beforeStale=calls.count
        precondition(!m.continueBrowserWebAfterReady(["desktop","ready","work"],succeeded:true) && calls.count==beforeStale)
        m.firefox="/not-installed/Firefox"
        precondition(!m.browserWebCanLaunch)
        let beforeMissing=calls.count;m.openClaudeWeb();precondition(calls.count==beforeMissing)
        print("Web entry: no project/editor/account dependency, pending plugin isolation, fresh/stopped route, blocked admission, single-use continuation, failure and stale-target refusal passed")
    }
}
