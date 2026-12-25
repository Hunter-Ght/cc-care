import Foundation
import SwiftUI
import AppKit

private final class BrowserRecheckDefaults:UserDefaults,@unchecked Sendable {
    private var values:[String:Any]=[:]
    init(){super.init(suiteName:"local.cac.browser-recheck-memory."+UUID().uuidString)!}
    override func object(forKey key:String)->Any?{values[key]}
    override func dictionary(forKey key:String)->[String:Any]?{values[key] as? [String:Any]}
    override func string(forKey key:String)->String?{values[key] as? String}
    override func bool(forKey key:String)->Bool{values[key] as? Bool ?? false}
    override func set(_ value:Any?,forKey key:String){values[key]=value}
    override func set(_ value:Bool,forKey key:String){values[key]=value}
}
@main struct VerifyBrowserRecheck {
    @MainActor static func main() throws {
        func snapshot(_ change:[String:Any]=[:])->[String:Any] {
            var value:[String:Any]=["schema":1,"environment":"work","observedAt":Date().timeIntervalSince1970*1000,"state":"blocked","pid":123,"expiresAt":0,"service":["loaded":true,"running":true,"pid":123],"protectionObservation":["state":"blocked","reasonCode":"CC_PROTECTION_FIREFOX","reason":"fixture"]]
            for (key,item) in change {value[key]=item};return value
        }
        func json(_ value:[String:Any])->String {String(data:try! JSONSerialization.data(withJSONObject:value),encoding:.utf8)!}
        var calls:[[String]]=[]
        func model()->Controller {
            let m=Controller(defaults:BrowserRecheckDefaults(),commandSink:{calls.append($0)})
            m.configured=true;m.binary="/bin/sh";m.firefox="/bin/sh";m.code="/bin/sh";m.node="saved node";m.country="US"
            m.journeyEstablished=true;m.changeFlowPhase="complete"
            m.configurationBaseline=Dictionary(uniqueKeysWithValues:m.fields.map{($0.key,m[keyPath:$0.value])})
            m.acceptLiveStatus(snapshot(),environment:"work",revision:m.statusRevision)
            return m
        }
        let m=model()
        precondition(m.browserProtectionNeedsRecheck && m.workbenchStatus(Date()).action == .recheckBrowser)
        m.requestEnvironmentUse()
        precondition(m.pending==["browser-protection-recheck","work"] && calls.isEmpty)
        precondition(m.confirmationText(m.pending!).contains("短暂中断"))
        // Dismissing confirmation performs no command.
        m.pending=nil;precondition(calls.isEmpty)
        m.run(["browser-protection-recheck","work"])
        precondition(calls.last==["desktop","live-status","work"])
        precondition(m.consumeBrowserProtectionRecheck(calls.last!,json(snapshot()),succeeded:true))
        precondition(calls.last==["desktop","browser-status","work"])
        _=m.consumeBrowserProtectionRecheck(calls.last!,#"{"state":"stopped"}"#,succeeded:true)
        precondition(calls.last==["guard","stop","--env","work"])
        _=m.consumeBrowserProtectionRecheck(calls.last!,"{}",succeeded:true)
        precondition(calls.last==["desktop","environment-switch-check","work"])
        precondition(m.guardState != "ready" && m.browserRecheckTarget==nil)
        _=m.consumeEnvironmentResult(calls.last!,#"{"environment":"work","allowed":true,"blockers":[]}"#)
        precondition(calls.last==["desktop","ready","work"])
        precondition(m.env=="work" && m.node=="saved node" && m.country=="US")
        precondition(!calls.contains{$0.contains("browser-close") || $0.contains("apply") || $0.contains("configure")})
        for state in ["running","region-stale","closing","unverified-process","unknown",""] {
            calls=[];let item=model();item.beginBrowserProtectionRecheck("work")
            _=item.consumeBrowserProtectionRecheck(calls.last!,json(snapshot()),succeeded:true)
            _=item.consumeBrowserProtectionRecheck(calls.last!,json(["state":state]),succeeded:true)
            precondition(!calls.contains{$0.contains("stop")} && item.browserRecheckTarget==nil && item.failed)
        }
        let mutations:[[String:Any]]=[
            ["environment":"other"],["observedAt":Date().addingTimeInterval(-30).timeIntervalSince1970*1000],
            ["observedAt":Date().addingTimeInterval(30).timeIntervalSince1970*1000],
            ["service":["loaded":true,"running":true,"pid":999]],
            ["protectionObservation":["state":"blocked","reasonCode":"CC_PROTECTION_PRIVACY"]],
            ["protectionObservation":["state":"blocked","reason":"Firefox"]],
            ["state":"ready"],["pid":0],["service":["loaded":true,"running":false,"pid":123]]
        ]
        for change in mutations {
            calls=[];let item=model();item.beginBrowserProtectionRecheck("work")
            _=item.consumeBrowserProtectionRecheck(calls.last!,json(snapshot(change)),succeeded:true)
            precondition(calls.count==1 && item.browserRecheckTarget==nil && item.failed)
        }
        for step in ["status","browser","stopping"] {
            calls=[];let item=model();item.beginBrowserProtectionRecheck("work")
            if step != "status" {_=item.consumeBrowserProtectionRecheck(calls.last!,json(snapshot()),succeeded:true)}
            if step=="stopping" {_=item.consumeBrowserProtectionRecheck(calls.last!,#"{"state":"stopped"}"#,succeeded:true)}
            let count=calls.count
            _=item.consumeBrowserProtectionRecheck(calls.last!,"failed fixture",succeeded:false)
            precondition(calls.count==count && item.browserRecheckTarget==nil && item.failed)
        }
        calls=[];let changed=model();changed.beginBrowserProtectionRecheck("work");changed.env="other"
        _=changed.consumeBrowserProtectionRecheck(calls.last!,json(snapshot()),succeeded:true)
        precondition(calls.count==1 && changed.browserRecheckTarget==nil)
        calls=[];let cancelled=model();cancelled.beginBrowserProtectionRecheck("work");cancelled.cancel()
        _=cancelled.consumeBrowserProtectionRecheck(calls.last!,json(snapshot()),succeeded:true)
        precondition(calls.count==1 && cancelled.browserRecheckTarget==nil)
        calls=[];let malformed=model();malformed.beginBrowserProtectionRecheck("work")
        _=malformed.consumeBrowserProtectionRecheck(calls.last!,"null",succeeded:true)
        precondition(calls.count==1 && malformed.failed)
        calls=[];let delayed=model();delayed.beginBrowserProtectionRecheck("work")
        _=delayed.consumeBrowserProtectionRecheck(calls.last!,json(snapshot()),succeeded:true)
        delayed.browserRecheckObservedAt=Date().addingTimeInterval(-30)
        _=delayed.consumeBrowserProtectionRecheck(calls.last!,#"{"state":"stopped"}"#,succeeded:true)
        precondition(calls.count==2 && delayed.failed && delayed.browserRecheckTarget==nil)
        calls=[];let busy=model();busy.busy=true;busy.beginBrowserProtectionRecheck("work")
        precondition(calls.isEmpty)
        let program=snapshot(["protectionObservation":["state":"blocked","reasonCode":"CC_PROTECTION_BROWSER_PROGRAM","reason":"Firefox 程序发生变化"]])
        calls=[];let updated=model();updated.acceptLiveStatus(program,environment:"work",revision:updated.statusRevision)
        precondition(updated.browserProgramNeedsRecovery && updated.workbenchStatus(Date()).actionTitle=="恢复保护…")
        precondition(updated.confirmationText(["browser-protection-recheck","work"]).contains("CLI 和 VSCode 窗口保留"))
        updated.beginBrowserProtectionRecheck("work")
        _=updated.consumeBrowserProtectionRecheck(calls.last!,json(program),succeeded:true)
        _=updated.consumeBrowserProtectionRecheck(calls.last!,#"{"state":"region-stale","canClose":true}"#,succeeded:true)
        precondition(calls.last==["desktop","browser-close","work"])
        _=updated.consumeBrowserProtectionRecheck(calls.last!,#"{"state":"stopped"}"#,succeeded:true)
        precondition(calls.last==["guard","stop","--env","work"])
        _=updated.consumeBrowserProtectionRecheck(calls.last!,"{}",succeeded:true)
        precondition(!calls.contains{$0.contains("apply") || $0.contains("configure") || $0.contains("terminal-close")})
        calls=[];let unknown=model();unknown.beginBrowserProtectionRecheck("work")
        _=unknown.consumeBrowserProtectionRecheck(calls.last!,json(program),succeeded:true)
        _=unknown.consumeBrowserProtectionRecheck(calls.last!,#"{"state":"unverified-process","canClose":false}"#,succeeded:true)
        precondition(unknown.failed && !calls.contains{$0.contains("stop") || $0.contains("browser-close")})
        print("Browser recheck: explicit confirmation, current typed failure, stopped browser, fresh PID evidence, admission, failure/cancel/target-change refusal passed")
        if CommandLine.arguments.contains("--preview") {
            let preview=model();preview.acceptLiveStatus(program,environment:"work",revision:preview.statusRevision)
            preview.progress="Firefox 程序发生变化，保护已暂停。";preview.page="工作台"
            let app=NSApplication.shared;app.setActivationPolicy(.regular)
            let window=NSWindow(contentRect:NSRect(x:100,y:100,width:1100,height:820),styleMask:[.titled,.closable,.miniaturizable,.resizable],backing:.buffered,defer:false)
            window.title="CC Care · 浏览器更新恢复演示"
            window.contentView=NSHostingView(rootView:MainView().environmentObject(preview))
            window.makeKeyAndOrderFront(nil);app.activate(ignoringOtherApps:true);app.run()
        }
    }
}
